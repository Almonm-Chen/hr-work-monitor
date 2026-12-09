import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.mjs';
import { quickReminder } from '../server/quick.mjs';
import { renderReminder } from '../../hrdemo-feishu-mcp/src/recruiting-monitor.mjs';
import { pendingRecruitmentTasks, notificationBody, notificationBatch, longTermScreening } from '../server/recruitment-tasks.mjs';
import { ingestBotEvent, processBotQueue } from '../server/bot.mjs';
import { workHours } from '../server/schedule.mjs';
import { notifiedByLegacy } from '../server/legacy.mjs';
import { createHash } from 'node:crypto';
import { requestWithSession } from '../src/session-api.mjs';
import { recruitmentKey, migrateLegacyWaitingTask, recordRecruitmentStage } from '../server/recruitment.mjs';

test('verified stage advancement is history and closes generic change reminders while keeping concrete work',()=>{
  const f=fixture();try{
    const row={applicationId:'a1',businessCode:'AR1',stage:'终面'};
    const source={applicationId:'a1',businessCode:'AR1',rule:'actionable_change'};
    const old=f.store.upsertTask({sourceKey:'change:a1',kind:'recruitment',title:'核对下一步',source}).task;
    const other=f.store.upsertTask({sourceKey:'change:a2',kind:'recruitment',title:'同名人选',source:{...source,applicationId:'a2'}}).task;
    const real=f.store.upsertTask({sourceKey:'schedule:a1',kind:'recruitment',title:'终面待约面',source:{...source,rule:'waiting_schedule'}}).task;
    recordRecruitmentStage(f.store,row,{stage:'二面'},{stage:'终面'});
    assert.equal(f.store.get(old.id).status,'completed');assert.equal(f.store.get(other.id).status,'open');assert.equal(f.store.get(real.id).status,'open');
    assert.equal(f.store.tasks().length,3);
    const events=()=>f.store.db.prepare("SELECT * FROM events WHERE event='recruitment_stage_changed'").all();
    assert.equal(events().length,1);assert.equal(JSON.parse(events()[0].detail_json).to,'终面');
    recordRecruitmentStage(f.store,row,{stage:'终面'},{stage:'终面'});
    assert.equal(events().length,1);assert.equal(f.store.get(old.id).status,'completed');
  }finally{f.cleanup();}
});
import { interviewCardApplicationId, routeInterviewCard, reconcileInterviewCardTasks, schedulingNote } from '../server/recruitment-message.mjs';

test('scheduling note time is an interview time, never an automatic task deadline',()=>{
  const f=fixture();try{
    const at='2026-10-29T08:41:00Z';
    const body='<card title="备注@提醒">\n**候选人**：甲\n**备注内容**：@HR 请安排在周五下午三点\n[详情](https://example.feishu.cn/atsx/talent/123?application_id=456&note_id=789)\n</card>';
    assert.equal(schedulingNote(body,at).start,'2026-10-30T07:00:00.000Z');
    assert.equal(schedulingNote('请记得提醒我\n'+body,at),null);
    const m={id:'note1',chatId:'test',senderId:'app',at,body};f.store.saveMessage(m);
    routeInterviewCard(f.store,m);
    const task=f.store.bySourceKey('message:note1');
    assert.equal(task.status,'pending');assert.equal(task.due_at,null);assert.equal(task.remind_at,null);
    const save=(start,status='ok',verifiedAt=new Date().toISOString())=>f.store.saveCandidateState('456',{applicationId:'456',active:true,interviews:[{id:'i1',start}]},{status,interviewVerifiedAt:verifiedAt});
    save('2026-10-29T02:00:00Z');reconcileInterviewCardTasks(f.store);
    assert.equal(f.store.get(task.id).status,'pending');
    save('2026-10-30T07:00:00Z','error');reconcileInterviewCardTasks(f.store);
    assert.equal(f.store.get(task.id).status,'pending');
    save('2026-10-30T07:00:00Z','ok','2026-10-28T00:00:00Z');reconcileInterviewCardTasks(f.store);
    assert.equal(f.store.get(task.id).status,'pending');
    save('2026-10-30T07:00:00Z');reconcileInterviewCardTasks(f.store);
    assert.equal(f.store.get(task.id).status,'completed');assert.equal(reconcileInterviewCardTasks(f.store),0);
  }finally{f.cleanup();}
});

test('legacy scheduling deadline is removed without changing a personal postponement',()=>{
  const f=fixture();try{
    const body='<card title="备注@提醒">\n**备注内容**：请安排在周五下午三点\n[详情](https://example.feishu.cn/atsx/talent/123?application_id=456)\n</card>';
    for(const id of ['legacy','personal']){
      f.store.saveMessage({id,chatId:'test',senderId:'app',at:'2026-10-29T08:41:00Z',body});
      f.store.upsertTask({sourceKey:`message:${id}`,kind:'message',title:'安排面试',dueAt:'2026-10-30T07:00:00Z',remindAt:'2026-10-30T07:00:00Z',source:{messageId:id}});
    }
    const personal=f.store.bySourceKey('message:personal');f.store.updateTask(personal.id,'postpone',{remindAt:'2026-10-31 10:00'});
    reconcileInterviewCardTasks(f.store);
    assert.equal(f.store.bySourceKey('message:legacy').status,'pending');assert.equal(f.store.bySourceKey('message:legacy').due_at,null);
    assert.equal(f.store.get(personal.id).status,'open');assert.equal(f.store.get(personal.id).remind_at,'2026-10-31T02:00:00.000Z');
  }finally{f.cleanup();}
});

test('recruitment cards use stable application IDs and cannot keep stale message reminders alive',()=>{
  const f=fixture();try{
    const card='<card title="面试官接受了面试邀请">\n候选人：测试人\n面试时间：2026-10-30 14:00\n[候选人详情](https://example.feishu.cn/atsx/talent/123?application_id=456)\n</card>';
    assert.equal(interviewCardApplicationId(card),'456');
    assert.equal(interviewCardApplicationId('请提醒我确认这次安排\n'+card),null);
    const m={id:'card1',chatId:'test',senderId:'app',at:new Date().toISOString(),body:card};f.store.saveMessage(m);
    assert.equal(routeInterviewCard(f.store,m),false);
    f.store.saveCandidateState('456',{applicationId:'456',candidateName:'测试人'},{status:'ok'});
    const stale=f.store.upsertTask({sourceKey:'message:card1',kind:'message',title:'参加面试',remindAt:'2026-10-30T06:00:00Z',source:{messageId:'card1'}}).task;
    const official=f.store.upsertTask({sourceKey:'hire:interview1',kind:'recruitment',title:'面试准备',remindAt:'2026-10-31T00:50:00Z'}).task;
    assert.equal(reconcileInterviewCardTasks(f.store),1);
    assert.equal(f.store.get(stale.id).status,'completed');
    assert.equal(f.store.get(official.id).status,'open');
    assert.equal(f.store.message('card1').state,'ignored_recruitment_card');
    assert.equal(reconcileInterviewCardTasks(f.store),0);
    assert.equal(routeInterviewCard(f.store,m),true);
  }finally{f.cleanup();}
});

function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hr-monitor-test-'));const store=new Store(path.join(dir,'monitor.sqlite'));return {store,cleanup(){store.close();fs.rmSync(dir,{recursive:true,force:true});}};}
test('same recruitment source creates one task and source completion stops reminders',()=>{
  const f=fixture();try{
    const input={sourceKey:'hire:A1:app1:evaluation:i1:r1',kind:'recruitment',title:'面评待提交',remindAt:new Date(Date.now()-1000).toISOString(),source:{applicationId:'app1'}};
    const first=f.store.upsertTask(input),again=f.store.upsertTask(input);
    assert.equal(first.task.id,again.task.id);assert.equal(f.store.tasks().length,1);
    assert.equal(f.store.candidatesForNotification(new Date().toISOString()).length,1);
    f.store.systemComplete(input.sourceKey,'submitted');
    assert.equal(f.store.candidatesForNotification(new Date().toISOString()).length,0);
    assert.equal(f.store.get(first.task.id).status,'completed');
  }finally{f.cleanup();}
});
test('baseline, postponement and successful notification preserve cadence',()=>{
  const f=fixture();try{
    const input={sourceKey:'hire:A1:app2:waiting_schedule',title:'约面',remindAt:new Date(Date.now()-1000).toISOString()};
    const t=f.store.upsertTask(input,{baseline:true}).task;
    assert.equal(f.store.candidatesForNotification(new Date().toISOString()).length,0);
    const future=new Date(Date.now()+600000).toISOString();f.store.updateTask(t.id,'postpone',{remindAt:future});
    assert.equal(f.store.candidatesForNotification(new Date().toISOString()).length,0);
    assert.equal(f.store.candidatesForNotification(new Date(Date.now()+700000).toISOString()).length,1);
    f.store.notification([t.id],'hello','failed',null,'network');
    assert.equal(f.store.candidatesForNotification(new Date(Date.now()+700000).toISOString()).length,1);
    f.store.notification([t.id],'hello','sent','om_1');
    assert.equal(f.store.candidatesForNotification(new Date().toISOString()).length,0);
  }finally{f.cleanup();}
});
test('pending message needs approval and manual completion does not alter source',()=>{
  const f=fixture();try{
    const t=f.store.upsertTask({sourceKey:'message:om_1',kind:'message',title:'确认需求',status:'pending',source:{messageId:'om_1'}}).task;
    assert.equal(t.status,'pending');assert.equal(f.store.updateTask(t.id,'approve').status,'open');
    assert.equal(f.store.updateTask(t.id,'complete').status,'completed');
    assert.deepEqual(f.store.get(t.id).source,{messageId:'om_1'});
  }finally{f.cleanup();}
});
test('one-line reminder uses Shanghai date and does not invent ambiguous time',()=>{
  assert.equal(quickReminder('今早10点提醒我联系候选人',new Date('2026-10-26T00:00:00Z')),'2026-10-26T02:00:00.000Z');
  assert.equal(quickReminder('明天下午三点半',new Date('2026-10-26T00:00:00Z')),'2026-10-27T07:30:00.000Z');
  assert.equal(quickReminder('明早联系候选人',new Date('2026-10-26T00:00:00Z')),null);
  assert.equal(quickReminder('明天下午3点联系候选人',new Date('2026-10-26T04:00:00Z')),'2026-10-27T07:00:00.000Z');
  assert.equal(quickReminder('周三上午10点半跟进约面',new Date('2026-10-26T04:00:00Z')),'2026-10-28T02:30:00.000Z');
  assert.equal(quickReminder('10月29日 15:00提交面评',new Date('2026-10-26T04:00:00Z')),'2026-10-29T07:00:00.000Z');
  assert.equal(quickReminder('跟进候选人',new Date('2026-10-26T04:00:00Z')),null);
});

test('bot accepts natural confirmation with time and avoids duplicate tasks',async()=>{
  const f=fixture();try{
    const event=(id,body)=>({sender:{sender_type:'user',sender_id:{open_id:'ou_self'}},message:{message_id:id,chat_id:'oc_test',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:body}),create_time:String(Date.now())}});
    const send=async()=> 'om_ok';
    ingestBotEvent(f.store,event('n1','联系获取候选人的微信'),'ou_self');await processBotQueue(f.store,send);
    ingestBotEvent(f.store,event('n2','确认，明天下午三点'),'ou_self');await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,1);assert.equal(f.store.db.prepare('select count(*) n from bot_drafts').get().n,1);
    ingestBotEvent(f.store,event('n3','联系获取候选人的微信'),'ou_self');await processBotQueue(f.store,send);
    ingestBotEvent(f.store,event('n4','确认，明天下午三点'),'ou_self');await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,1);
  }finally{f.cleanup();}
});
test('legacy daily summary mode omits candidate reminders and calendar',()=>{
  const text=renderReminder({prescreen:{jobs:[]},pipelineHealth:{enabled:false,jobs:[]},aiReview:{status:'disabled'},calendarEvents:{status:'ok',events:[{summary:'面试'}]},pendingPrescreenReview:{total:0,jobs:[]},reminders:[{rule:'evaluation_overdue',businessCode:'AR1'}],dataIssues:[]},{jobs:[]},new Date('2026-10-26T01:00:00Z'),{summaryOnly:true});
  assert.match(text,/初筛概览/);
  assert.doesNotMatch(text,/面评超期|今日面试日程/);
});
test('current recruitment stages create tasks before they become overdue',()=>{
  const at=new Date('2026-10-26T10:00:00Z');
  const base={businessCode:'AR1',feishuJobCode:'J1',candidateName:'候选人',elapsedBusinessDays:0};
  const rows=[
    {...base,applicationId:'a1',stage:'简历初筛'},
    {...base,applicationId:'a2',stage:'简历评估'},
    {...base,applicationId:'a3',stage:'初面'},
    {...base,applicationId:'a4',stage:'二面'},
    {...base,applicationId:'a5',stage:'终面',evaluationCompletedAt:'2026-10-25T10:00:00Z'},
  ];
  const interviews={items:{
    a4:[{id:'i4',stage:'二面',end_time:'2026-10-25T10:00:00Z',interview_record_list:[{id:'r4',commit_status:0}]}],
    a5:[{id:'i5',stage:'终面',end_time:'2026-10-25T10:00:00Z',_monitorConclusion:'pass',interview_record_list:[{id:'r5',commit_status:1}]}],
  },errors:{}};
  const tasks=pendingRecruitmentTasks(rows,interviews,at);
  assert.deepEqual(tasks.map(t=>t.rule),['prescreen_pending','resume_review_pending','waiting_schedule','evaluation_overdue','progression_stalled']);
  assert.equal(tasks[0].overdue,false);
  assert.equal(tasks[3].recordId,'r4');
});
test('notification groups prescreen backlog and clears stale reminder',()=>{
  const f=fixture();try{
    const at=new Date(Date.now()-1000).toISOString();
    const one=f.store.upsertTask({sourceKey:'a1',kind:'recruitment',title:'待初筛 A',remindAt:at,source:{rule:'prescreen_pending',businessCode:'AR1'}}).task;
    const two=f.store.upsertTask({sourceKey:'a2',kind:'recruitment',title:'待初筛 B',remindAt:at,source:{rule:'prescreen_pending',businessCode:'AR1'}}).task;
    assert.match(notificationBody([one,two],18766),/AR1 待初筛 2 人/);
    f.store.upsertTask({sourceKey:'a1',remindAt:null});
    assert.equal(f.store.candidatesForNotification(new Date().toISOString()).length,1);
  }finally{f.cleanup();}
});
test('long term screening stock is absent from tasks and reminders',()=>{
  const at=new Date('2026-10-26T10:00:00Z');
  const recent={businessCode:'AR1',feishuJobCode:'J1',applicationId:'new',candidateName:'近期',stage:'简历初筛',applicationDate:'2026-10-23T03:00:00Z',elapsedBusinessDays:1};
  const old={...recent,applicationId:'old',candidateName:'历史',applicationDate:'2026-09-01T03:00:00Z',elapsedBusinessDays:30};
  assert.equal(longTermScreening(recent,at),false);
  assert.equal(longTermScreening(old,at),true);
  assert.deepEqual(pendingRecruitmentTasks([recent,old],{items:{},errors:{}},at).map(t=>t.row.applicationId),['new']);
  const f=fixture();try{
    const t=f.store.upsertTask({sourceKey:'old',kind:'recruitment',title:'历史待初筛',remindAt:new Date(Date.now()-1000).toISOString()}).task;
    f.store.systemExclude('old','long_term_screening_stock');
    assert.equal(f.store.get(t.id).status,'excluded');
    assert.equal(f.store.candidatesForNotification(new Date().toISOString()).length,0);
  }finally{f.cleanup();}
});
test('a stale page refreshes its local session and retries a rejected save once',async()=>{
  const calls=[];let refreshed='';
  const fakeFetch=async (url,options)=>{
    calls.push({url,options});
    if(url==='/api/bootstrap')return {ok:true,json:async()=>({token:'new-token'})};
    return calls.length===1?{status:403}:{status:200,ok:true};
  };
  const result=await requestWithSession('/api/settings','POST',{repeatHours:24},'old-token',value=>{refreshed=value;},fakeFetch);
  assert.equal(result.status,200);
  assert.equal(refreshed,'new-token');
  assert.equal(calls.length,3);
  assert.equal(calls[2].options.headers['X-Monitor-Token'],'new-token');
  assert.equal(calls[2].options.body,'{"repeatHours":24}');
});
test('ended interview schedules each unsubmitted evaluation at end plus one hour',()=>{
  const row={businessCode:'AR1',feishuJobCode:'J1',applicationId:'a',candidateName:'甲',stage:'初面'};
  const interview={id:'i',stage:'初面',end_time:'2026-10-29T09:30:00+08:00',interview_record_list:[{id:'r1',commit_status:1},{id:'r2',commit_status:2,interviewer:{id:'ou_self'}}]};
  const tasks=pendingRecruitmentTasks([row],{items:{a:[interview]},errors:{}},new Date('2026-10-29T10:00:00+08:00'),{},{},new Date('2026-10-26T00:00:00Z'),{selfOpenId:'ou_self'});
  assert.equal(tasks.length,1);assert.equal(tasks[0].recordId,'r2');assert.equal(tasks[0].remindAt,'2026-10-29T02:30:00.000Z');
  assert.equal(workHours(new Date('2026-10-29T18:05:00+08:00')),false);
  assert.equal(workHours(new Date('2026-10-30T09:00:00+08:00')),true);
});
test('completed interview needs next-step confirmation without assuming a pass or scheduling a final round',()=>{
  const row={businessCode:'AR1',feishuJobCode:'J1',applicationId:'a',stage:'二面'};
  const interview={id:'i',stage:'二面',end_time:'2026-10-29T09:30:00+08:00',_monitorConclusion:'pass',interview_record_list:[{id:'r',commit_status:1}]};
  const at=new Date('2026-10-29T10:00:00+08:00');
  const tasks=pendingRecruitmentTasks([row],{items:{a:[interview]},errors:{}},at);
  assert.equal(tasks.length,1);assert.equal(tasks[0].rule,'progression_stalled');assert.match(tasks[0].label,/确认下一步／约面/);assert.match(tasks[0].details,/确认是否继续/);
  const future={id:'i2',stage:'二面',begin_time:'2026-10-30T09:30:00+08:00'};
  assert.equal(pendingRecruitmentTasks([row],{items:{a:[interview,future]},errors:{}},at).length,0);
});
test('a rejected or uncertain interview does not create an appointment reminder',()=>{
  const row={businessCode:'AR1',feishuJobCode:'J1',applicationId:'a',stage:'初面'};
  const base={id:'i',stage:'初面',end_time:'2026-11-17T07:45:00Z',interview_record_list:[{id:'r',commit_status:1}]};
  const at=new Date('2026-11-19T01:00:00Z');
  for(const [conclusion,want] of [['reject',[]],['unknown',['conclusion_review']],['pass',['progression_stalled']]]){
    const tasks=pendingRecruitmentTasks([row],{items:{a:[{...base,_monitorConclusion:conclusion}]},errors:{}},at);
    assert.deepEqual(tasks.map(t=>t.rule),want);
  }
  const next={...row,stage:'二面'};
  assert.deepEqual(pendingRecruitmentTasks([next],{items:{a:[{...base,_monitorConclusion:'reject'}]},errors:{}},at),[]);
});
test('evaluation tasks distinguish self and other interviewers using stable IDs',()=>{
  const row={businessCode:'AR1',feishuJobCode:'J1',applicationId:'a',stage:'初面'};
  const interview={id:'i',stage:'初面',end_time:'2026-10-29T09:30:00+08:00',interview_record_list:[{id:'r1',commit_status:2,interviewer:{id:'ou_self'}},{id:'r2',commit_status:2,interviewer:{id:'ou_other'}}]};
  const tasks=pendingRecruitmentTasks([row],{items:{a:[interview]},errors:{}},new Date('2026-10-29T10:00:00+08:00'),{},{},new Date('2026-10-26T00:00:00Z'),{selfOpenId:'ou_self'});
  assert.deepEqual(tasks.map(t=>t.interviewerRole),['self','other']);
  assert.equal(tasks[0].remindAt,'2026-10-29T02:30:00.000Z');assert.equal(tasks[1].remindAt,tasks[0].remindAt);
});
test('unknown evaluation status cannot trigger a message',()=>{
  const row={businessCode:'AR1',feishuJobCode:'J1',applicationId:'a',stage:'初面'};
  const interview={id:'i',stage:'初面',end_time:'2026-10-29T09:30:00+08:00',interview_record_list:[{id:'r1'},{id:'r2',commit_status:2}]};
  const tasks=pendingRecruitmentTasks([row],{items:{a:[interview]},errors:{}},new Date('2026-10-29T10:00:00+08:00'));
  assert.equal(tasks.length,1);assert.equal(tasks[0].recordId,'r2');assert.equal(tasks[0].remindAt,null);
});
test('postponement survives source refresh and notification batches do not mark omitted tasks',()=>{
  const f=fixture();try{
    const t=f.store.upsertTask({sourceKey:'hire:a:e',kind:'recruitment',title:'面评',remindAt:'2026-10-29T02:00:00Z'}).task;
    f.store.updateTask(t.id,'postpone',{remindAt:'2026-10-30 15:00'});
    f.store.upsertTask({sourceKey:'hire:a:e',title:'面评',remindAt:'2026-10-29T02:00:00Z'});
    assert.equal(f.store.get(t.id).remind_at,'2026-10-30T07:00:00.000Z');
    assert.equal(notificationBatch(Array.from({length:20},(_,i)=>({id:i,source:{rule:'evaluation_overdue'}}))).length,15);
    assert.deepEqual(notificationBatch([{id:'r',kind:'recruitment',source:{rule:'evaluation_overdue'}},{id:'m',kind:'manual',source:{type:'manual'}}]).map(x=>x.id),['m']);
  }finally{f.cleanup();}
});
test('waiting-to-schedule task is bound to the stage and preserves an existing postponement during migration',()=>{
  const f=fixture();try{
    const row={feishuJobCode:'J1',applicationId:'a1',stage:'初面',stageId:'stage1'};
    const original=f.store.upsertTask({sourceKey:'hire:J1:a1:waiting_schedule::',kind:'recruitment',title:'待约面',details:'初面｜待安排',remindAt:'2026-10-29T02:00:00Z'}).task;
    f.store.updateTask(original.id,'postpone',{remindAt:'2026-10-30 15:00'});migrateLegacyWaitingTask(f.store,row);
    const migrated=f.store.bySourceKey(recruitmentKey(row,'waiting_schedule'));
    assert.equal(migrated.id,original.id);assert.equal(migrated.remind_at,'2026-10-30T07:00:00.000Z');
    assert.notEqual(recruitmentKey(row,'waiting_schedule'),recruitmentKey({...row,stage:'二面',stageId:'stage2'},'waiting_schedule'));
  }finally{f.cleanup();}
});
test('legacy fallback suppresses only the matching already-sent recruitment incident on that date',()=>{
  const task={kind:'recruitment',source:{feishuJobCode:'J1',applicationId:'a1',rule:'evaluation_overdue',interviewId:'i1',recordId:'r1'}};
  const key=createHash('sha256').update(['J1','a1','evaluation_overdue','i1','r1'].join('\0')).digest('hex');
  const state={incidents:{[key]:{lastNotifiedWorkDate:'2026-10-29'}}},fallback={at:'2026-10-29T00:40:00Z'};
  assert.equal(notifiedByLegacy(task,fallback,state,new Date('2026-10-29T03:00:00Z')),true);
  assert.equal(notifiedByLegacy({...task,source:{...task.source,recordId:'other'}},fallback,state,new Date('2026-10-29T03:00:00Z')),false);
  assert.equal(notifiedByLegacy(task,fallback,state,new Date('2026-10-30T03:00:00Z')),false);
});
test('screening cutoff is fixed at baseline and later re-entry is tracked',()=>{
  const baseline=new Date('2026-10-26T04:00:00Z');
  const row={stage:'简历初筛',applicationDate:'2026-10-23T03:00:00Z'};
  assert.equal(longTermScreening(row,baseline),false);
  assert.equal(longTermScreening({...row,applicationDate:'2026-09-01T03:00:00Z',stageEnteredAt:'2026-10-28T03:00:00Z'},baseline),false);
});
test('bot requires private self message and confirmation; delivery duplicates do not create extra tasks',async()=>{
  const f=fixture();try{
    const event=(id,body,sender='ou_self')=>({sender:{sender_type:'user',sender_id:{open_id:sender}},message:{message_id:id,chat_id:'oc_test',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:body}),create_time:String(Date.now())}});
    assert.equal(ingestBotEvent(f.store,event('other','明天下午3点跟进','ou_other'),'ou_self'),false);
    assert.equal(ingestBotEvent(f.store,event('m1','明天下午3点跟进候选人'),'ou_self'),true);
    ingestBotEvent(f.store,event('m1','明天下午3点跟进候选人'),'ou_self');
    const sent=[];const send=async text=>{sent.push(text);return `om_${sent.length}`;};
    await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,0);assert.equal(f.store.db.prepare('select count(*) n from bot_drafts').get().n,1);
    const id=f.store.db.prepare('select id from bot_drafts').get().id;
    ingestBotEvent(f.store,event('m2',`确认 ${id}`),'ou_self');await processBotQueue(f.store,send);
    ingestBotEvent(f.store,event('m2',`确认 ${id}`),'ou_self');await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,1);assert.match(sent[0],/待确认/);assert.match(sent[1],/已创建任务/);
  }finally{f.cleanup();}
});
test('bot does not guess a missing time or create a task without explicit confirmation',async()=>{
  const f=fixture();try{
    const event=(id,body)=>({sender:{sender_type:'user',sender_id:{open_id:'ou_self'}},message:{message_id:id,chat_id:'oc_test',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:body}),create_time:String(Date.now())}});
    const sent=[];const send=async body=>{sent.push(body);return 'om_ok';};
    ingestBotEvent(f.store,event('m1','跟进候选人'),'ou_self');await processBotQueue(f.store,send);
    const id=f.store.db.prepare('select id from bot_drafts').get().id;
    ingestBotEvent(f.store,event('m2',`确认 ${id}`),'ou_self');await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,0);assert.match(sent[1],/请先补充时间/);
    ingestBotEvent(f.store,event('m3',`无时间 ${id}`),'ou_self');await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,0);
    ingestBotEvent(f.store,event('m4',`确认 ${id}`),'ou_self');await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,1);assert.equal(f.store.tasks()[0].remind_at,null);
  }finally{f.cleanup();}
});
test('bot requires an identifier for multiple drafts and cancellation cannot create a task',async()=>{
  const f=fixture();try{
    const event=(id,body)=>({sender:{sender_type:'user',sender_id:{open_id:'ou_self'}},message:{message_id:id,chat_id:'oc_test',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:body}),create_time:String(Date.now())}});
    const sent=[];const send=async body=>{sent.push(body);return `om_${sent.length}`;};
    ingestBotEvent(f.store,event('m1','明天下午3点跟进候选人'),'ou_self');
    ingestBotEvent(f.store,event('m2','明天下午4点准备会议'),'ou_self');
    await processBotQueue(f.store,send);
    const drafts=f.store.db.prepare('select id from bot_drafts order by message_id').all();
    ingestBotEvent(f.store,event('m3','确认'),'ou_self');await processBotQueue(f.store,send);
    assert.match(sent.at(-1),/多项待确认/);assert.equal(f.store.tasks().length,0);
    ingestBotEvent(f.store,event('m4',`取消 ${drafts[0].id}`),'ou_self');await processBotQueue(f.store,send);
    ingestBotEvent(f.store,event('m5',`确认 ${drafts[1].id}`),'ou_self');await processBotQueue(f.store,send);
    ingestBotEvent(f.store,event('m5',`确认 ${drafts[1].id}`),'ou_self');await processBotQueue(f.store,send);
    assert.equal(f.store.tasks().length,1);
    assert.equal(f.store.db.prepare('select status from bot_drafts where id=?').get(drafts[0].id).status,'cancelled');
  }finally{f.cleanup();}
});

