import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyNotificationTasks} from '../server/notification-verification.mjs';
import {interviewConclusion} from '../server/interview-conclusion.mjs';
const task={id:'t1',kind:'recruitment',source_key:'evaluation:a1:i1:r1',source:{applicationId:'a1',rule:'evaluation_overdue',interviewId:'i1',recordId:'r1'}};
const app={id:'a1',job_id:'j1',stage:{id:'s1'},active_status:1};
const state=()=>({jobId:'j1',stageId:'s1'});
test('submitted evaluation is closed before send, without sending or changing Hire',async()=>{
  const completed=[];const requests=[];
  const result=await verifyNotificationTasks([task],{candidateState:state,complete:(t,r)=>completed.push([t.id,r]),request:async p=>{requests.push(p);return p.includes('/interviews')?{items:[{id:'i1',interview_record_list:[{id:'r1',commit_status:1}]}],has_more:false}:{application:app};}});
  assert.equal(result.tasks.length,0);assert.equal(completed.length,1);assert(requests.every(p=>p.startsWith('/hire/v1/applications/')));
});
test('API failure and changed stage suppress reminders without closing tasks',async()=>{
  for(const request of [async()=>{throw Error('offline');},async()=>({application:{...app,stage:{id:'s2'}}})]){
    let completed=0;const result=await verifyNotificationTasks([task],{candidateState:state,complete:()=>completed++,request});
    assert.equal(result.tasks.length,0);assert.equal(completed,0);assert.equal(result.results[0].status,'blocked');
  }
});
test('unsubmitted evaluation passes; incomplete interview paging does not',async()=>{
  for(const has_more of [false,true]){
    const result=await verifyNotificationTasks([task],{candidateState:state,request:async p=>p.includes('/interviews')?{items:[{id:'i1',interview_record_list:[{id:'r1',commit_status:0}]}],has_more}:{application:app}});
    assert.equal(result.tasks.length,has_more?0:1);
  }
});
test('manual reminders do not need recruitment API, stage or credentials',async()=>{
  const manual={id:'manual',kind:'manual'};const result=await verifyNotificationTasks([manual],{candidateState:state,request:async()=>{throw Error('must_not_call');}});
  assert.deepEqual(result.tasks,[manual]);
});
test('formal interview conclusions are checked per submitted interviewer and uncertainty blocks scheduling',async()=>{
  const interview={id:'i1',end_time:'2026-11-17T07:45:00Z',interview_record_list:[{id:'r1',commit_status:1},{id:'r2',commit_status:1}]};
  const detail=(id,name)=>({interview_record:{id,commit_status:1,module_assessments:[{module_name:{zh_cn:'面试结论'},dimension_assessments:[{dimension_name:{en_us:'Conclusion',zh_cn:'结论'},dimension_option:{name:{en_us:'Result',zh_cn:name}}}]}]}});
  for(const [names,want] of [[['通过','通过'],'pass'],[['不通过','不通过'],'reject'],[['通过','不通过'],'unknown'],[['通过',''],'unknown']]){
    assert.equal(await interviewConclusion(interview,async p=>detail(p.endsWith('r1')?'r1':'r2',names[p.endsWith('r1')?0:1])),want);
  }
  assert.equal(await interviewConclusion(interview,async()=>{throw Error('offline');}),'unknown');
  const scheduling={id:'schedule',kind:'recruitment',source:{applicationId:'a1',rule:'progression_stalled',interviewId:'i1'}};
  for(const [name,expected] of [['不通过','completed'],['','blocked']]){
    const completed=[];
    const result=await verifyNotificationTasks([scheduling],{candidateState:state,now:()=> '2026-11-19T01:00:00Z',complete:(t,r)=>completed.push(r),request:async p=>p.includes('/interview_records/')?detail(p.endsWith('r1')?'r1':'r2',name):p.includes('/interviews')?{items:[interview],has_more:false}:{application:app}});
    assert.equal(result.tasks.length,0);assert.equal(result.results[0].status,expected);assert.equal(completed.length,expected==='completed'?1:0);
  }
});
