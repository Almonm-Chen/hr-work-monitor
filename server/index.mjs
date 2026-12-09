import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Store } from './store.mjs';
import { createBackground } from './background.mjs';
import { createRequestHandler } from './http-handler.mjs';
import { createNotificationRunner } from './notification-runner.mjs';
import { monitorPaths } from './paths.mjs';

const {root}=monitorPaths;
const port=Number(process.env.HR_MONITOR_PORT||18766);
const recoveryOnly=process.env.HR_MONITOR_RECOVERY_ONLY==='1';
const store=new Store(path.join(root,'data','monitor.sqlite'));
const csrf=randomBytes(32).toString('hex');
const calendarConfig=JSON.parse(await fs.readFile(monitorPaths.config,'utf8'));
const overrides=JSON.parse(await fs.readFile(monitorPaths.overrides,'utf8').catch(()=>'{}'));
const summaryFlag=path.join(root,'data','summary-only.flag');
if(!store.setting('shadowStartedAt'))store.setSetting('shadowStartedAt',new Date().toISOString());
if(!store.setting('baselineNotificationMigration')){
  store.db.exec('BEGIN IMMEDIATE');
  try{
    store.db.exec(`UPDATE tasks SET notified_at=NULL,next_notify_at=NULL
      WHERE kind='recruitment' AND EXISTS (SELECT 1 FROM events e WHERE e.task_id=tasks.id AND e.event='created' AND json_extract(e.detail_json,'$.baseline')=1)
      AND NOT EXISTS (SELECT 1 FROM notifications n, json_each(n.task_ids_json) j WHERE n.status='sent' AND j.value=tasks.id)`);
    store.setSetting('baselineNotificationMigration',new Date().toISOString());store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
}
try{
  if(store.setting('notificationMode','shadow')==='live')await fs.writeFile(summaryFlag,'enabled\n');
  else await fs.rm(summaryFlag,{force:true});
}catch(e){store.setSetting('notificationMode','shadow');store.setState('legacy_coordination',{last_attempt:new Date().toISOString(),status:'error',error:String(e.message).slice(0,200)});}
const notify=createNotificationRunner({store,root,port,calendar:calendarConfig.calendar,overrides});
const background=createBackground({store,recoveryOnly,notify});
const server=http.createServer(createRequestHandler({store,root,port,csrf,calendarConfig,overrides,recoveryOnly,summaryFlag,background}));
server.listen(port,'127.0.0.1',()=>{
  console.log(`HR Work Monitor http://127.0.0.1:${port} (${store.setting('notificationMode','shadow')})`);
  background.start();
});
process.on('SIGINT',()=>{background.stop();server.close();store.close();});
