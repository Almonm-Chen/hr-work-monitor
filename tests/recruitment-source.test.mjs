import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../server/store.mjs';
import {collectRecruitment} from '../server/recruitment.mjs';

test('a failed report does not block discovery and verification through Hire',async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'monitor-source-'));
  const store=new Store(path.join(temp,'test.sqlite'));const calls=[];
  try{
    const summary=await collectRecruitment(store,new Date(),{
      config:{appToken:'base',tableId:'table',jobs:[{feishuJobCode:'A1',businessCode:'AR1',jobId:'j1'}],calendar:{}},
      credentials:{id:'test',recipient:'self'},overrides:{},snapshotWorkspace:temp,
      request:async url=>{
        const p=new URL(url).pathname;calls.push(p);
        if(p.includes('/bitable/'))throw Error('report offline');
        if(p.endsWith('/jobs'))return {items:[{id:'j1',code:'A1',title:'Test',active_status:1}],has_more:false};
        if(p.endsWith('/applications'))return {items:['a1'],has_more:false};
        if(p.endsWith('/applications/a1'))return {application:{id:'a1',job_id:'j1',talent_id:'t1',active_status:1,stage:{id:'s1',zh_name:'简历初筛'},create_time:String(Math.floor(Date.now()/1000))}};
        if(p.endsWith('/talents/t1'))return {talent:{basic_info:{name:'测试'}}};
        throw Error(p);
      }
    });
    assert.equal(summary.reportError,'report offline');assert.equal(summary.liveComplete,true);
    assert.equal(summary.activeApplications,1);assert.equal(summary.discoveredApplications,1);
    assert.equal(store.candidateState('a1').stage,'简历初筛');
    assert.equal(store.candidateState('a1').sourceFreshness.reportReadAt,null);
    const snapshot=JSON.parse(await fs.readFile(path.join(temp,'runner-data/recruiting-monitor/live-snapshot.json'),'utf8'));
    assert(snapshot.coverage[0].complete);assert.equal(snapshot.source,'feishu-hire');assert(snapshot.records[0].sourceFreshness.hireVerifiedAt);
    assert(calls.every(p=>p.includes('/hire/')||p.includes('/bitable/')));
  }finally{store.close();await fs.rm(temp,{recursive:true,force:true});}
});
