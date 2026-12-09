import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {Store} from '../server/store.mjs';
import {configureMessagePilot,messagePilotStatus,createMessagePilot} from '../server/message-pilot.mjs';
import {recruitmentReminderHealth} from '../server/recruitment-reminder-health.mjs';
import {createNotificationRunner} from '../server/notification-runner.mjs';

const start=Date.parse('2026-12-07T01:00:00Z'), at=n=>new Date(start+n*1000).toISOString();
function setup(t){
  const store=new Store(':memory:');t.after(()=>store.close());
  store.setSetting('chats',[{id:'oc_sample',name:'sample',enabled:true},{id:'oc_other',name:'other',enabled:true},{id:'oc_bot',name:'bot',enabled:true}]);
  store.setSetting('botChatId','oc_bot');
  store.setState('chat:oc_sample',{cursor:'2026-11-11T10:47:28Z'});
  return store;
}

test('read-only pilot starts at its own activation time, never reads other chats or writes tasks/messages',async t=>{
 const store=setup(t);let clock=start, calls=0;
 const run=createMessagePilot({store,now:()=>clock,read:async(id,from,to,{metadataOnly})=>{
   calls++;assert.equal(id,'oc_sample');assert.equal(from,calls===1?at(0):at(12));assert.ok(metadataOnly);
   return [{id:'old',at:at(-1)},{id:'new',at:at(4)},{id:'new',at:at(4)},{id:'later',at:to}];
 },classify:()=>assert.fail('readonly classified a message')});
 assert.throws(()=>configureMessagePilot(store,{chatId:'oc_sample',mode:'review'}),/not_verified/);
 assert.throws(()=>configureMessagePilot(store,{chatId:'oc_bot',mode:'readonly'}),/invalid/);
 configureMessagePilot(store,{chatId:'oc_sample',mode:'readonly'},()=>clock);
 assert.throws(()=>configureMessagePilot(store,{chatId:'oc_other',mode:'readonly'}),/pause_previous/);
 clock=start+12000;await run.run();
 assert.equal(messagePilotStatus(store).chats[0].tick.count,1);
 clock=start+24000;await run.run();assert.equal(calls,2);
 assert.equal(messagePilotStatus(store).chats[0].tick.count,0);
 assert.equal(store.tasks().length,0);assert.equal(store.messages().length,0);
 assert.equal(store.state('chat:oc_sample').cursor,'2026-11-11T10:47:28Z');
 assert.equal(store.state('chat:oc_other'),null);
 configureMessagePilot(store,{chatId:'oc_sample',mode:'paused'},()=>clock);await run.run();assert.equal(calls,2);
});

test('review requires positive replay of the same chat and creates only silent, pending entries',async t=>{
 const store=setup(t);let clock=start;
 const hash=createHash('sha256').update('oc_sample').digest('hex');
 const proof={chatFingerprint:hash,checkedAt:at(0),distinct:0,reconfirmed:0,cursorUnchanged:true};
 store.setSetting('personalMessagePilotVerification',proof);
 assert.throws(()=>configureMessagePilot(store,{chatId:'oc_sample',mode:'review'}),/not_verified/);
 store.setSetting('personalMessagePilotVerification',{...proof,distinct:1,reconfirmed:1});
 assert.throws(()=>configureMessagePilot(store,{chatId:'oc_other',mode:'review'}),/not_verified/);
 configureMessagePilot(store,{chatId:'oc_sample',mode:'review'},()=>clock);
 const run=createMessagePilot({store,now:()=>clock,read:async(id,from,to,{metadataOnly})=>{
   assert.equal(metadataOnly,false);return [{id:'sample',at:at(1),body:'fixture',chatId:id},{id:'sample',at:at(1),body:'fixture',chatId:id}];
 },classify:async()=>({classification:'explicit_task',quote:'fixture',title:'sample',dueAt:at(3)})});
 clock=start+3000;await run.run();
 clock=start+6000;await run.run();
 const tasks=store.tasks();assert.equal(tasks.length,1);assert.equal(tasks[0].status,'pending');assert.equal(tasks[0].source.noPush,true);
 store.updateTask(tasks[0].id,'approve');
 const notify=createNotificationRunner({store,root:os.tmpdir(),port:18766,calendar:{},overrides:{},send:()=>assert.fail('pilot item sent a reminder'),preflight:async(_store,items)=>items});
 await notify();assert.equal(store.notifications().length,0);
});

test('pilot read failure or disabling during read leaves its progress unchanged',async t=>{
 const store=setup(t);let clock=start, disable=false;
 configureMessagePilot(store,{chatId:'oc_sample',mode:'readonly'},()=>clock);
 const run=createMessagePilot({store,now:()=>clock,read:async()=>{
   if(!disable)throw Error('network error');
   configureMessagePilot(store,{chatId:'oc_sample',mode:'paused'},()=>clock);
   return [{id:'never',at:at(2)}];
 }});
 clock=start+5000;await run.run();
 let state=messagePilotStatus(store).chats[0].tick;
 assert.equal(state.state,'error');assert.equal(state.cursor,undefined);
 disable=true;await run.run();
 assert.equal(messagePilotStatus(store).chats[0].mode,'paused');
 assert.equal(store.tasks().length,0);
});

test('running sync permits fresh job-and-type coverage but rejects incomplete, expired or uncertain data',()=>{
 const task={source:{businessCode:'AR1',feishuJobCode:'A1',applicationId:'app',rule:'evaluation_overdue'}};
 const src={status:'running'}, now=start+60*1000;
 const complete={jobCode:'A1',businessCode:'AR1',applications:true,interviews:true};
 const snapshot={hireVerifiedAt:at(0),coverage:[complete]};
 assert.equal(recruitmentReminderHealth(task,src,snapshot,now),null);
 assert.equal(recruitmentReminderHealth(task,src,snapshot,start+600000),'recruitment_not_fresh');
 assert.equal(recruitmentReminderHealth(task,{status:'error'},snapshot,now),'recruitment_not_fresh');
 assert.equal(recruitmentReminderHealth(task,src,{...snapshot,coverage:[{...complete,businessCode:'AR2'}]},now),'recruitment_job_unverified');
 const partial={...snapshot,coverage:[{...complete,interviews:false}]};
 assert.equal(recruitmentReminderHealth(task,src,partial,now),'recruitment_interviews_unverified');
 assert.equal(recruitmentReminderHealth({source:{...task.source,rule:'prescreen_pending'}},src,partial,now),null);
 assert.equal(recruitmentReminderHealth(task,src,{...snapshot,uncertainApplications:['app']},now),'recruitment_unverified');
});

test('notification runner still requires preflight when a new sync is underway',async t=>{
 const store=setup(t);
 store.setSetting('notificationMode','live');
 const task=store.upsertTask({kind:'recruitment',title:'synthetic',remindAt:new Date(Date.now()-10000).toISOString(),explicitReminder:true,
   source:{businessCode:'AR1',feishuJobCode:'A1',applicationId:'a',rule:'prescreen_pending'}}).task;
 const coverage=[{jobCode:'A1',businessCode:'AR1',applications:true,interviews:false}];
 store.setState('recruitment',{status:'running'});
 store.setSetting('last:recruitment',{coverage,hireVerifiedAt:new Date(Date.now()-30000).toISOString()});
 let seen=[], sends=0;
 const notify=createNotificationRunner({store,root:os.tmpdir(),port:18766,calendar:{},overrides:{},
   preflight:async(_s,items)=>{seen=items.map(t=>t.id);return [];},send:()=>{sends++;}});
 await notify();
 assert.deepEqual(seen,[task.id]);assert.equal(sends,0);
 assert.ok(store.setting('last:notificationTick').reasons.includes('preflight_not_eligible'));
 store.setSetting('last:recruitment',{coverage,hireVerifiedAt:new Date(Date.now()-11*60000).toISOString()});
 await notify();assert.deepEqual(seen,[]);assert.equal(sends,0);
 assert.ok(store.setting('last:notificationTick').reasons.includes('recruitment_not_fresh'));
});
