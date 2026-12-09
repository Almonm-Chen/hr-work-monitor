import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../server/store.mjs';
import {createBackground} from '../server/background.mjs';
import {createRequestHandler} from '../server/http-handler.mjs';
import {createNotificationRunner} from '../server/notification-runner.mjs';

test('extracted HTTP handler keeps recovery status, session checks and sync delegation',async t=>{
  const store=new Store(':memory:'); t.after(()=>store.close());
  const background=createBackground({store,recoveryOnly:true,notify:()=>assert.fail('HTTP test must not schedule reminders')});
  let syncs=0;
  const root=os.tmpdir(), csrf='fixture-csrf', coverage=[{jobCode:'fake',applications:true,interviews:false}];
  store.setSetting('last:recruitment',{coverage});
  const server=http.createServer();
  server.listen(0,'127.0.0.1');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await once(server,'listening');const {port}=server.address();
  server.on('request',createRequestHandler({store,root,port,csrf,calendarConfig:{calendar:{}},overrides:{},recoveryOnly:true,summaryFlag:path.join(root,'unused-monitor-test.flag'),background:{...background,collect:async()=>{syncs++}}}));
  const base='http://127.0.0.1:'+port;
  let res=await fetch(base+'/api/status');
  assert.equal(res.status,200);
  const status=await res.json();
  assert.equal(status.runtimeMode,'recovery');
  assert.deepEqual(status.summary.recruitment.coverage,coverage);
  assert.equal(status.notificationStatus.recruitmentEnabled,false);
  assert.equal(status.collecting,false);
  res=await fetch(base+'/api/available-chats');assert.equal(res.status,400);
  const post=(url,token,body={})=>fetch(base+url,{method:'POST',headers:{'x-monitor-token':token,'content-type':'application/json'},body:JSON.stringify(body)});
  res=await post('/api/sync','wrong-token');assert.equal(res.status,403);assert.equal(syncs,0);
  res=await post('/api/sync',csrf);assert.equal(res.status,202);assert.equal(syncs,1);
  res=await post('/api/tasks',csrf,{title:'Fixture',remindAt:'2026-12-07 08:00'});assert.equal(res.status,201);
  res=await fetch(base+'/api/tasks');assert.equal((await res.json()).tasks.length,1);
});

test('extracted notification runner prevents overlap and duplicate deliveries',async t=>{
  const store=new Store(':memory:'); t.after(()=>store.close());
  const {task}=store.upsertTask({kind:'manual',title:'Fixture',remindAt:new Date(Date.now()-60000).toISOString(),explicitReminder:true});
  let sends=0, deliveries=[];let release;
  const notify=createNotificationRunner({store,root:os.tmpdir(),port:18766,calendar:{},overrides:{},preflight:async(_store,tasks)=>tasks,send:async (body,id)=>{sends++;deliveries.push({body,id});await new Promise(r=>{release=r});return 'fixture-receipt';}});
  const first=notify();
  for(let i=0;!release&&i<100;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(sends,1);
  try {await notify(); assert.equal(sends,1);} finally {release();}
  await first;
  await notify();
  assert.equal(sends,1);
  assert.equal(store.notifications()[0].remote_id,'fixture-receipt');
  assert.deepEqual(store.notifications()[0].taskIds,[task.id]);
  assert.equal(store.db.prepare("SELECT id FROM notification_outbox WHERE status='sent'").get().id,deliveries[0].id);
  assert.equal(store.setting('last:notificationTick').state,'skipped');
});
