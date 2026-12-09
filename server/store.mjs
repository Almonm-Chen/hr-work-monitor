import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const now = () => new Date().toISOString();
const json = (value) => JSON.stringify(value ?? null);
const parse = (value, fallback = null) => { try { return JSON.parse(value); } catch { return fallback; } };

export class Store {
  constructor(filename) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, source_key TEXT UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL,
        subject TEXT, status TEXT NOT NULL, due_at TEXT, remind_at TEXT, details TEXT,
        source_json TEXT, source_hash TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        notified_at TEXT, next_notify_at TEXT, explicit_reminder INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS tasks_due ON tasks(status,remind_at,due_at);
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, task_id TEXT, at TEXT, event TEXT, detail_json TEXT);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS source_state (source TEXT PRIMARY KEY, cursor TEXT, last_success TEXT, last_attempt TEXT, status TEXT, error TEXT);
      CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, at TEXT, task_ids_json TEXT, body TEXT, status TEXT, remote_id TEXT, error TEXT);
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, chat_id TEXT, sender_id TEXT, at TEXT, body TEXT, state TEXT, error TEXT);
      CREATE TABLE IF NOT EXISTS recruitment_snapshots (application_id TEXT PRIMARY KEY, value_json TEXT NOT NULL, seen_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS candidate_states (application_id TEXT PRIMARY KEY, value_json TEXT NOT NULL, live_verified_at TEXT, interview_verified_at TEXT, status TEXT NOT NULL, error TEXT);
      CREATE TABLE IF NOT EXISTS bot_inbox (message_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL, error TEXT);
      CREATE TABLE IF NOT EXISTS bot_drafts (id TEXT PRIMARY KEY, message_id TEXT UNIQUE NOT NULL, chat_id TEXT NOT NULL, title TEXT NOT NULL, subject TEXT NOT NULL, remind_at TEXT, time_confirmed INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bot_outbox (id TEXT PRIMARY KEY, message_id TEXT UNIQUE NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, remote_id TEXT, error TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_outbox (id TEXT PRIMARY KEY, task_ids_json TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, remote_id TEXT, error TEXT, created_at TEXT NOT NULL);
    `);
    if(!this.db.prepare('PRAGMA table_info(tasks)').all().some(c=>c.name==='user_reminder_override')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN user_reminder_override INTEGER DEFAULT 0');
      this.db.exec("UPDATE tasks SET user_reminder_override=1 WHERE id IN (SELECT task_id FROM events WHERE event IN ('postpone','wait','set_reminder')) AND status IN ('open','waiting')");
    }
  }
  setting(key, fallback = null) { const row = this.db.prepare('SELECT value_json FROM settings WHERE key=?').get(key); return row ? parse(row.value_json, fallback) : fallback; }
  setSetting(key, value) { this.db.prepare('INSERT INTO settings(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key,json(value)); }
  state(source) { return this.db.prepare('SELECT * FROM source_state WHERE source=?').get(source) ?? null; }
  setState(source, fields) {
    const old = this.state(source) ?? {};
    const next = { ...old, ...fields };
    this.db.prepare(`INSERT INTO source_state(source,cursor,last_success,last_attempt,status,error) VALUES(?,?,?,?,?,?)
      ON CONFLICT(source) DO UPDATE SET cursor=excluded.cursor,last_success=excluded.last_success,last_attempt=excluded.last_attempt,status=excluded.status,error=excluded.error`)
      .run(source,next.cursor ?? null,next.last_success ?? null,next.last_attempt ?? null,next.status ?? null,next.error ?? null);
  }
  states() { return this.db.prepare('SELECT * FROM source_state ORDER BY source').all(); }
  task(row) { return row ? { ...row, source:parse(row.source_json), explicitReminder:Boolean(row.explicit_reminder) } : null; }
  tasks() { return this.db.prepare('SELECT * FROM tasks ORDER BY COALESCE(remind_at,due_at,updated_at),created_at DESC').all().map(row=>this.task(row)); }
  get(id) { return this.task(this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id)); }
  bySourceKey(key) { return this.task(this.db.prepare('SELECT * FROM tasks WHERE source_key=?').get(key)); }
  event(taskId,event,detail={}) { this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(randomUUID(),taskId,now(),event,json(detail)); }
  events(taskId) { return this.db.prepare('SELECT * FROM events WHERE task_id=? ORDER BY at DESC LIMIT 50').all(taskId).map(r=>({...r,detail:parse(r.detail_json)})); }
  upsertTask(input, { baseline = false } = {}) {
    const key = input.sourceKey ?? null;
    const old = key ? this.bySourceKey(key) : null;
    if (old) {
      if(old.status==='cancelled')return {task:old,created:false};
      if(old.status==='completed'){
        const last=this.db.prepare('SELECT event FROM events WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(old.id);
        if(last?.event!=='source_completed')return {task:old,created:false};
        this.db.prepare("UPDATE tasks SET status='open',notified_at=NULL,next_notify_at=NULL,user_reminder_override=0 WHERE id=?").run(old.id);
        old.user_reminder_override=0;
        this.event(old.id,'source_reopened');
      }
      if(old.status==='excluded'){
        this.db.prepare("UPDATE tasks SET status='open',notified_at=NULL,next_notify_at=NULL WHERE id=?").run(old.id);
        this.event(old.id,'source_reincluded');
      }
      const fields = [input.title ?? old.title,input.subject ?? old.subject,Object.hasOwn(input,'dueAt')?input.dueAt:old.due_at,old.user_reminder_override?old.remind_at:(Object.hasOwn(input,'remindAt')?input.remindAt:old.remind_at),input.details ?? old.details,json(input.source ?? old.source),input.sourceHash ?? old.source_hash,now(),old.id];
      this.db.prepare('UPDATE tasks SET title=?,subject=?,due_at=?,remind_at=?,details=?,source_json=?,source_hash=?,updated_at=? WHERE id=?').run(...fields);
      return { task:this.get(old.id),created:false };
    }
    const id=randomUUID(), time=now();
    this.db.prepare(`INSERT INTO tasks(id,source_key,kind,title,subject,status,due_at,remind_at,details,source_json,source_hash,created_at,updated_at,notified_at,next_notify_at,explicit_reminder)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,key,input.kind ?? 'manual',input.title,input.subject ?? '',baseline ? 'open' : input.status ?? 'open',input.dueAt ?? null,input.remindAt ?? null,input.details ?? '',json(input.source ?? null),input.sourceHash ?? null,time,time,baseline ? time : null,baseline ? new Date(Date.now()+24*60*60*1000).toISOString() : null,input.explicitReminder ? 1 : 0);
    this.event(id,'created',{baseline});
    return {task:this.get(id),created:true};
  }
  updateTask(id, action, value={}) {
    const task=this.get(id); if(!task) return null;
    const statusMap={complete:'completed',cancel:'cancelled',reopen:'open',approve:'open',wait:'waiting',postpone:'open',set_reminder:task.status};
    if(!statusMap[action]) throw new Error('invalid_action');
    const raw=String(value.remindAt??'').trim().replace(' ','T');
    const withZone=/[zZ]|[+-]\d\d:\d\d$/.test(raw)?raw:`${raw}+08:00`;
    if(['wait','postpone','set_reminder'].includes(action) && !Number.isFinite(Date.parse(withZone))) throw new Error('remind_at_required');
    const remindAt=['wait','postpone','set_reminder'].includes(action) ? new Date(withZone).toISOString() : task.remind_at;
    this.db.prepare('UPDATE tasks SET status=?,remind_at=?,notified_at=?,next_notify_at=?,updated_at=?,explicit_reminder=?,user_reminder_override=? WHERE id=?').run(statusMap[action],remindAt,action==='reopen'?null:task.notified_at,null,now(),action==='set_reminder'?1:task.explicit_reminder,['wait','postpone','set_reminder'].includes(action)?1:task.user_reminder_override,id);
    this.event(id,action,{remindAt}); return this.get(id);
  }
  systemComplete(sourceKey,reason) {
    const t=this.bySourceKey(sourceKey);
    if(!t || ['completed','cancelled'].includes(t.status)) return;
    this.db.prepare("UPDATE tasks SET status='completed',updated_at=? WHERE id=?").run(now(),t.id);
    this.event(t.id,'source_completed',{reason});
  }
  systemExclude(sourceKey,reason) {
    const t=this.bySourceKey(sourceKey);
    if(!t || ['excluded','completed','cancelled'].includes(t.status))return;
    this.db.prepare("UPDATE tasks SET status='excluded',remind_at=NULL,next_notify_at=NULL,updated_at=? WHERE id=?").run(now(),t.id);
    this.event(t.id,'source_excluded',{reason});
  }
  candidatesForNotification(at) {
    return this.tasks().filter(t=>['open','waiting'].includes(t.status) && (t.remind_at || t.due_at) && Date.parse(t.next_notify_at ?? t.notified_at ?? 0) <= Date.parse(at) && Date.parse(t.remind_at ?? t.due_at) <= Date.parse(at));
  }
  notification(ids,body,status,remoteId=null,error=null) {
    const id=randomUUID();
    this.db.prepare('INSERT INTO notifications VALUES(?,?,?,?,?,?,?)').run(id,now(),json(ids),body,status,remoteId,error);
    if(status==='sent') for(const taskId of ids) this.db.prepare('UPDATE tasks SET notified_at=?,next_notify_at=? WHERE id=?').run(now(),new Date(Date.now()+(this.setting('repeatHours',24)*60*60*1000)).toISOString(),taskId);
    return id;
  }
  notifications() { return this.db.prepare('SELECT * FROM notifications ORDER BY at DESC LIMIT 100').all().map(r=>({...r,taskIds:parse(r.task_ids_json,[])})); }
  message(id){return this.db.prepare('SELECT * FROM messages WHERE id=?').get(id)??null;}
  saveMessage(row){this.db.prepare('INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?,?,?)').run(row.id,row.chatId,row.senderId,row.at,row.body,'pending',null);}
  setMessageState(id,state,error=null){this.db.prepare('UPDATE messages SET state=?,error=? WHERE id=?').run(state,error,id);}
  messages(){return this.db.prepare('SELECT * FROM messages ORDER BY at DESC LIMIT 100').all();}
  snapshot(id){const row=this.db.prepare('SELECT * FROM recruitment_snapshots WHERE application_id=?').get(id);return row?parse(row.value_json):null;}
  saveSnapshot(id,value){this.db.prepare('INSERT INTO recruitment_snapshots VALUES(?,?,?) ON CONFLICT(application_id) DO UPDATE SET value_json=excluded.value_json,seen_at=excluded.seen_at').run(id,json(value),now());}
  candidateState(id){const r=this.db.prepare('SELECT * FROM candidate_states WHERE application_id=?').get(id);return r?{...parse(r.value_json,{}),liveVerifiedAt:r.live_verified_at,interviewVerifiedAt:r.interview_verified_at,sourceStatus:r.status,sourceError:r.error}:null;}
  candidateStates(){return this.db.prepare('SELECT * FROM candidate_states ORDER BY live_verified_at DESC').all().map(r=>({...parse(r.value_json,{}),liveVerifiedAt:r.live_verified_at,interviewVerifiedAt:r.interview_verified_at,sourceStatus:r.status,sourceError:r.error}));}
  saveCandidateState(id,value,{liveVerifiedAt=null,interviewVerifiedAt=null,status='ok',error=null}={}){
    this.db.prepare('INSERT INTO candidate_states VALUES(?,?,?,?,?,?) ON CONFLICT(application_id) DO UPDATE SET value_json=excluded.value_json,live_verified_at=excluded.live_verified_at,interview_verified_at=excluded.interview_verified_at,status=excluded.status,error=excluded.error').run(id,json(value),liveVerifiedAt,interviewVerifiedAt,status,error);
  }
  close(){this.db.close();}
}
