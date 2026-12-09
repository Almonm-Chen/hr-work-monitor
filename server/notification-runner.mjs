import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isPausedRecruitment } from './paused-jobs.mjs';
import { excludedByInterview } from './task-visibility.mjs';
import { reconcileInterviewCardTasks } from './recruitment-message.mjs';
import { preflightRecruitmentNotifications, sendSelfMessage } from './recruitment.mjs';
import { notificationBody, notificationBatch } from './recruitment-tasks.mjs';
import { deliverScheduledBatch, recordNotificationTick } from './notification-status.mjs';
import { workHours } from './schedule.mjs';
import { notifiedByLegacy } from './legacy.mjs';
import { visibleAttendanceTask } from './attendance-display.mjs';
import { recruitmentReminderHealth } from './recruitment-reminder-health.mjs';
import { monitorPaths } from './paths.mjs';

export function createNotificationRunner({store,root,port,calendar,overrides,send=sendSelfMessage,preflight=preflightRecruitmentNotifications}){
let notifying=false;
return async function notify(){
  if(notifying)return;notifying=true;
  try{
    reconcileInterviewCardTasks(store);
    const at=new Date(),mode=store.setting('notificationMode','shadow');
    const fallback=await fs.readFile(path.join(root,'data','legacy-fallback.json'),'utf8').then(JSON.parse).catch(()=>null);
    const legacyState=fallback?await fs.readFile(monitorPaths.legacyState,'utf8').then(JSON.parse).catch(()=>null):null;
    const source=store.state('recruitment');
    const recruitment=store.setting('last:recruitment');
    const skipped=new Set();
    const skip=reason=>{skipped.add(reason);return false;};
    const tick=(state,reason)=>recordNotificationTick(store,state,reason?[...skipped,reason]:[...skipped]);
    let tasks=store.candidatesForNotification(at.toISOString()).filter(t=>{
      if(!visibleAttendanceTask(t) || t.source?.noPush || isPausedRecruitment(t,store.setting('pausedRecruitmentJobs',[])) || excludedByInterview(store,t))return skip('task_not_monitorable');
      if(t.source?.rule==='interview_change' && t.notified_at && !t.user_reminder_override)return skip('already_notified');
      if(mode==='shadow')return (t.explicitReminder && ['manual','wechat'].includes(t.kind)) || skip('recruitment_disabled');
      if(t.kind==='recruitment'){
        const reason=recruitmentReminderHealth(t,source,recruitment,at.getTime());
        if(reason)return skip(reason);
      }
      if(notifiedByLegacy(t,fallback,legacyState,at))return skip('already_notified');
      if(t.source?.rule==='evaluation_overdue')return workHours(at,calendar,overrides) || skip('outside_work_hours');
      return t.explicitReminder || workHours(at,calendar,overrides) || skip('outside_work_hours');
    });
    const beforePreflight=tasks.length;
    tasks=await preflight(store,tasks);
    if(tasks.length<beforePreflight)skip('preflight_not_eligible');
    if(Date.parse(store.setting('notificationRetryAt')??0)>at.getTime()){tick('skipped','retry_backoff');return;}
    let pending=null;const reserved=new Set();
    for(const item of store.db.prepare("SELECT * FROM notification_outbox WHERE status='pending' ORDER BY created_at").all()){
      const ids=JSON.parse(item.task_ids_json),current=ids.map(id=>store.get(id));
      if(current.some(t=>!t || !visibleAttendanceTask(t) || t.source?.noPush || (isPausedRecruitment(t,store.setting('pausedRecruitmentJobs',[])) || excludedByInterview(store,t)) || !['open','waiting'].includes(t.status) || (!t.remind_at && !t.due_at)) || (current.every(Boolean) && notificationBody(current,port)!==item.body)){
        store.db.prepare("UPDATE notification_outbox SET status='cancelled',error='source_state_changed' WHERE id=?").run(item.id);continue;
      }
      ids.forEach(id=>reserved.add(id));
      if(!pending && ids.every(id=>tasks.some(t=>t.id===id)))pending=item;
    }
    if(!pending){
      const available=tasks.filter(t=>!reserved.has(t.id));if(!available.length){tick('skipped',tasks.length?'reserved_batch_waiting':skipped.size?null:'no_due_tasks');return;}
      const batch=notificationBatch(available),body=notificationBody(batch,port),ids=batch.map(t=>t.id),id=randomUUID();
      store.db.prepare("INSERT INTO notification_outbox(id,task_ids_json,body,status,created_at) VALUES(?,?,?,'pending',?)").run(id,JSON.stringify(ids),body,at.toISOString());
      pending=store.db.prepare('SELECT * FROM notification_outbox WHERE id=?').get(id);
    }
    const ids=JSON.parse(pending.task_ids_json);
    if(ids.some(id=>!visibleAttendanceTask(store.get(id)) || store.get(id)?.source?.noPush || isPausedRecruitment(store.get(id),store.setting('pausedRecruitmentJobs',[])) || excludedByInterview(store,store.get(id)))){tick('skipped','task_not_monitorable');return;}
    if(await deliverScheduledBatch(store,pending,send)){
      store.setSetting('notificationFailures',0);store.setSetting('notificationRetryAt',null);
      tick('sent');
    }else{
      const failures=store.setting('notificationFailures',0)+1;store.setSetting('notificationRetryAt',new Date(Date.now()+Math.min(60,5*2**(failures-1))*60000).toISOString());
      tick('failed');
    }
  }finally{notifying=false;}
};
}
