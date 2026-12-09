import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../server/store.mjs';
import {collectRecruitment,recruitmentKey} from '../server/recruitment.mjs';
import {deliverScheduledBatch,notificationStatus,recordNotificationTick} from '../server/notification-status.mjs';
import {cellCoverage} from '../src/recruitment-board.mjs';
import {statusSummary,notificationTickLabel} from '../src/dashboard.mjs';

async function fixture(fn){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'monitor-p0-')), store=new Store(path.join(dir,'data.sqlite'));
  try {await fn(store,dir);} finally {store.close();await fs.rm(dir,{recursive:true,force:true});}
}
const page=items=>({items,has_more:false});
const now=new Date('2026-12-07T01:00:00Z');
const jobs=[1,2,3,4,5,6,7,8].map(n=>({jobId:'j'+n,feishuJobCode:'A'+n,businessCode:'AR'+n}));
test('coverage separates verified empty, missing list/cursor, wrong job, unreadable interviews and absent jobs',()=>fixture(async(store,dir)=>{
  const s=await collectRecruitment(store,now,{config:{appToken:'stub',tableId:'stub',jobs,calendar:{}},credentials:{recipient:'self'},overrides:{},snapshotWorkspace:dir,request:async url=>{
    const {pathname:p,searchParams:q}=new URL(url);
    if(p.includes('/bitable/'))return page([]);
    if(p.endsWith('/jobs'))return page(jobs.filter(j=>j.jobId!=='j6').map(j=>({id:j.jobId,code:j.feishuJobCode,active_status:j.jobId==='j7'?2:1})));
    if(p.endsWith('/applications'))return ({j1:page(['closed']),j2:{has_more:false},j3:{items:[],has_more:true},j4:page(['wrong']),j5:page(['a5']),j8:page([])})[q.get('job_id')];
    if(p.endsWith('/closed'))return {id:'closed',job_id:'j1',talent_id:'t1',active_status:2,stage:{id:'s',zh_name:'初面'}};
    if(p.endsWith('/talents/t1'))return {name:'已终止的测试样例'};
    if(p.endsWith('/wrong'))return {id:'wrong',job_id:'j1'};
    if(p.endsWith('/a5'))return {id:'a5',job_id:'j5',talent_id:'t5',active_status:1,stage:{id:'s',zh_name:'初面'}};
    if(p.endsWith('/talents/t5'))return {name:'测试样例'};
    if(p.endsWith('/interviews'))return {has_more:false};
    throw Error(p);
  }});
  assert.equal(s.liveComplete,false);
  assert.deepEqual(s.coverage.map(x=>[x.applications,x.interviews,x.closed]),[
    [true,true,false],[false,false,false],[false,false,false],[false,false,false],[true,false,false],[false,false,false],[true,true,true],[true,true,false],
  ]);
  assert.equal(s.discoveryErrors['application:wrong'],'application_job_mismatch');
  assert.equal(store.candidateState('wrong'),null);
  assert.equal(store.candidateState('closed'),null);
  const status={summary:{recruitment:s},sources:[{source:'recruitment',status:'degraded'}]};
  const board={uncertain:[],unclassified:[]};
  const cell=(code,i)=>cellCoverage(status,{key:'code:'+code},i,board,Date.parse(s.hireVerifiedAt));
  assert.equal(cell('A1',1),true);
  assert.equal(cell('A8',1),true);
  assert.equal(cell('A2',0),false);
  assert.equal(cell('A5',0),true);
  assert.equal(cell('A5',1),false);
  assert.equal(cellCoverage(status,{key:'code:A1'},1,board,Date.parse(s.hireVerifiedAt)+600001),false);
}));

test('an open evaluation survives a missing list and missing record; a verified submitted record closes it',()=>fixture(async(store,dir)=>{
  let interviewResult={has_more:false};
  const job=jobs[0], row={...job,applicationId:'app',stage:'初面'};
  const key=recruitmentKey(row,'evaluation_overdue','interview','review');
  const interview={id:'interview',stage:{zh_name:'初面'},begin_time:'2026-12-06T01:00:00Z',end_time:'2026-12-06T02:00:00Z'};
  store.upsertTask({sourceKey:key,kind:'recruitment',title:'测试待交面评',source:{...row,rule:'evaluation_overdue',interviewId:'interview',recordId:'review'}});
  store.saveSnapshot('app',{stage:'初面',interviews:{interview:{start:interview.begin_time,end:interview.end_time}}});
  const fetch=()=>collectRecruitment(store,now,{config:{appToken:'stub',tableId:'stub',jobs:[job],calendar:{}},credentials:{recipient:'self'},overrides:{},snapshotWorkspace:dir,request:async url=>{
    const p=new URL(url).pathname;
    if(p.includes('/bitable/'))return page([]);
    if(p.endsWith('/jobs'))return page([{id:'j1',code:'A1',active_status:1}]);
    if(p.endsWith('/applications'))return page(['app']);
    if(p.endsWith('/applications/app'))return {id:'app',job_id:'j1',talent_id:'talent',active_status:1,stage:{id:'s',zh_name:'初面'}};
    if(p.endsWith('/talents/talent'))return {name:'测试样例'};
    if(p.endsWith('/interviews'))return interviewResult;
    if(p.endsWith('/interview_records/review'))return {id:'review',commit_status:1,module_assessments:[]};
    throw Error(p);
  }});
  assert.equal((await fetch()).coverage[0].interviews,false);
  assert.equal(store.bySourceKey(key).status,'open');
  interviewResult=page([{...interview,interview_record_list:[]}]);
  assert.equal((await fetch()).coverage[0].interviews,false);
  assert.equal(store.bySourceKey(key).status,'open');
  interviewResult=page([{...interview,interview_record_list:[{id:'review',commit_status:1,interviewer:{id:'self'}}]}]);
  assert.equal((await fetch()).coverage[0].interviews,true);
  assert.equal(store.bySourceKey(key).status,'completed');
}));

test('a mocked send failure, retry, confirmed receipt and idle tick remain separate and retain history',()=>fixture(async store=>{
  const t=store.upsertTask({kind:'manual',title:'模拟提醒'}).task;
  const pending={id:'batch',task_ids_json:JSON.stringify([t.id]),body:'模拟'};
  store.db.prepare("INSERT INTO notification_outbox(id,task_ids_json,body,status,created_at) VALUES(?,?,?,'pending',?)").run(pending.id,pending.task_ids_json,pending.body,now.toISOString());
  store.setSetting('notificationMode','live');
  store.setState('notifications',{status:'error',error:'stale'});
  assert.equal(await deliverScheduledBatch(store,pending,async()=>null),false);
  recordNotificationTick(store,'failed',[],now);
  assert.equal(notificationStatus(store).lastDelivery.status,'failed');
  assert.equal(await deliverScheduledBatch(store,pending,async(body,id)=>{assert.equal(id,'batch');return 'fake-receipt';}),true);
  store.notification([], 'channel diagnostic', 'failed');
  recordNotificationTick(store,'skipped',['no_due_tasks'],now);
  const send=notificationStatus(store);
  assert.equal(send.recruitmentEnabled,true);
  assert.equal(send.lastDelivery.status,'sent');
  assert.equal(send.lastTick.state,'skipped');
  assert.match(notificationTickLabel(send.lastTick),/没有到点的待办/);
  const status={mode:'live',notificationStatus:send,sources:store.states()};
  assert.equal(statusSummary(status).find(s=>s.name==='提醒发送').label,'最近发送成功');
  assert.equal(store.db.prepare('SELECT status FROM notification_outbox WHERE id=?').get('batch').status,'sent');
  assert.equal(store.notifications().length,3);
}));
