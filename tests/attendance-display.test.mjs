import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../server/store.mjs';
import {collectRecruitment} from '../server/recruitment.mjs';
import {explicitNoShow,visibleAttendanceTask,visibleRecruitmentSummary} from '../server/attendance-display.mjs';

test('blank legacy summaries are hidden without hiding unrelated problems or known absences',()=>{
 const sample={dataIssues:[{reason:'已结束面试的到场状态为空'},{reason:'面试资料缺失'}]};
 assert.deepEqual(visibleRecruitmentSummary(sample).dataIssues,[{reason:'面试资料缺失'}]);
 assert.equal(sample.dataIssues.length,2);
 for(const status of ['',null,'--','未确认','到场待核验','是','已到场']){
  assert.equal(explicitNoShow(status),false);
  assert.equal(visibleAttendanceTask({source:{rule:'arrival_anomaly',arrivalStatus:status}}),false);
 }
 assert.equal(visibleAttendanceTask({source:{rule:'arrival_anomaly',arrivalStatus:'未到场'}}),true);
 assert.equal(visibleAttendanceTask({source:{rule:'evaluation_overdue'}}),true);
});

test('collector retains raw attendance but only surfaces explicit absence',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arrival-policy-'));const store=new Store(path.join(dir,'db.sqlite'));
 const now=new Date('2026-12-07T03:00:00Z');
 let attendance='', reportStage='初面', multiple=false;
 const config={appToken:'base',tableId:'table',jobs:[{feishuJobCode:'A1',businessCode:'AR1',jobId:'j1'}],calendar:{}};
 const request=async url=>{
  const p=new URL(url).pathname;
  if(p.includes('/bitable/'))return {items:[{record_id:'b1',fields:{'候选人到场状态':attendance,'当前阶段':reportStage,'职位编号':'A1','职位 ID':'j1','投递编号':'a1','候选人':'Fixture'}}],has_more:false};
  if(p.endsWith('/jobs'))return {items:[{id:'j1',code:'A1',active_status:1}],has_more:false};
  if(p.endsWith('/applications'))return {items:['a1'],has_more:false};
  if(p.endsWith('/applications/a1'))return {id:'a1',job_id:'j1',active_status:1,stage:{id:'s1',zh_name:'初面'}};
  if(p.endsWith('/interviews'))return {items:[{id:'i1',stage:{zh_name:'初面'},begin_time:'2026-12-04T01:00:00Z',end_time:'2026-12-04T01:30:00Z',interview_record_list:[{id:'r1',commit_status:0,interviewer:{id:'self'}}]},...(multiple?[{id:'i2',stage:{zh_name:'初面'},begin_time:'2026-12-08T01:00:00Z',end_time:'2026-12-08T01:30:00Z'}]:[])],has_more:false};
  throw Error(p);
 };
 const current=()=>collectRecruitment(store,now,{config,request,credentials:{recipient:'self'},overrides:{},snapshotWorkspace:dir});
 const tasks=()=>store.tasks().filter(t=>t.source?.rule==='arrival_anomaly');
 try{
  assert.equal((await current()).dataIssues.some(i=>i.reason==='已结束面试的到场状态为空'),false);
  assert.equal(tasks().length,0);
  attendance='待确认';await current();assert.equal(tasks().length,0);
  attendance='否';reportStage='终面';await current();assert.equal(tasks().length,0);
  reportStage='初面';multiple=true;await current();assert.equal(tasks().length,0);
  multiple=false;await current();assert.equal(tasks().length,1);
  assert.equal(tasks()[0].source.arrivalStatus,'否');assert.match(tasks()[0].title,/报表标记未到场/);
  const snapshot=JSON.parse(await fs.readFile(path.join(dir,'runner-data','recruiting-monitor','live-snapshot.json'),'utf8'));
  assert.equal(snapshot.records[0].fields['候选人到场状态'],'否');
 }finally{store.close();await fs.rm(dir,{recursive:true,force:true});}
});
