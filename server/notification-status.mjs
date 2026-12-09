export function recordNotificationTick(store,state,reasons=[],at=new Date()) {
  store.setSetting('last:notificationTick',{at:at.toISOString(),state,reasons:[...new Set(reasons)]});
}

export function notificationStatus(store) {
  // A channel test has no task IDs; it is not a scheduled delivery.
  const lastDelivery=store.db.prepare(`SELECT at,status FROM notifications
    WHERE (status='failed' OR (status='sent' AND remote_id IS NOT NULL AND trim(remote_id)!=''))
      AND json_array_length(task_ids_json)>0 ORDER BY at DESC,rowid DESC LIMIT 1`).get() ?? null;
  return {
    recruitmentEnabled:store.setting('notificationMode','shadow')==='live',
    lastDelivery,
    lastTick:store.setting('last:notificationTick')??null,
  };
}

export async function deliverScheduledBatch(store,pending,send) {
  const ids=JSON.parse(pending.task_ids_json), body=pending.body;
  let remote;
  try{
    remote=await send(body,pending.id);
    if(typeof remote!=='string' || !remote.trim())throw new Error('message_id_missing');
  }catch(e){
    const error=String(e.message).slice(0,200);
    store.db.prepare('UPDATE notification_outbox SET error=? WHERE id=?').run(error,pending.id);
    store.notification(ids,body,'failed',null,error);
    return false;
  }
  // Preserve the same UUID for retries; commit the receipt and outbox together.
  store.db.exec('BEGIN IMMEDIATE');
  try{
    store.notification(ids,body,'sent',remote);
    store.db.prepare("UPDATE notification_outbox SET status='sent',remote_id=?,error=NULL WHERE id=?").run(remote,pending.id);
    store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
  return true;
}
