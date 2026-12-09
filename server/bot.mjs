import { randomUUID } from 'node:crypto';
import { quickReminder } from './quick.mjs';
import { credentials, readBotHistory, sendSelfMessage } from './recruitment.mjs';

function reply(store,messageId,body){
  store.db.prepare("INSERT OR IGNORE INTO bot_outbox(id,message_id,body,status,created_at) VALUES(?,?,?,'pending',?)").run(randomUUID(),messageId,body,new Date().toISOString());
}
function pendingDrafts(store,chatId){return store.db.prepare("SELECT * FROM bot_drafts WHERE chat_id=? AND status='pending' ORDER BY created_at").all(chatId);}
function chooseDraft(store,chatId,id){
  const rows=pendingDrafts(store,chatId);
  if(id)return rows.find(r=>r.id.toLowerCase()===id.toLowerCase())??null;
  return rows.length===1?rows[0]:null;
}
function preview(d){return `待确认 ${d.id}\n事项：${d.title}\n提醒：${d.remind_at?new Date(d.remind_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'未设置'}\n回复“确认”创建，或直接回复“改到明天下午3点”。${!d.remind_at&&!d.time_confirmed?'时间不明确或已过，请补充具体时间，或回复“无时间”。':''}`;}

export function ingestBotEvent(store,event,selfId,{source='event'}={}){
  const m=event?.message,s=event?.sender;
  const sender=s?.sender_id?.open_id??s?.sender_id?.id;
  if(!selfId || sender!==selfId || s?.sender_type!=='user' || m?.chat_type!=='p2p' || m?.message_type!=='text' || !m.message_id || !m.chat_id)return false;
  let text='';try{text=JSON.parse(m.content??'{}').text??'';}catch{return false;}
  if(typeof text!=='string'||!text.trim()||text.length>2000)return false;
  const ms=Number(m.create_time);const at=Number.isFinite(ms)&&ms>0?new Date(ms<1e12?ms*1000:ms).toISOString():new Date().toISOString();
  store.db.prepare("INSERT OR IGNORE INTO bot_inbox(message_id,chat_id,body,at,status) VALUES(?,?,?,?,'pending')").run(m.message_id,m.chat_id,text.trim(),at);
  if(!store.setting('botHistoryCursor'))store.setSetting('botHistoryCursor',at);
  store.setSetting('botChatId',m.chat_id);
  if(source==='event')store.setState('bot_events',{last_success:new Date().toISOString(),last_attempt:new Date().toISOString(),status:'ok',error:null});
  return true;
}

export async function catchupBotHistory(store){
  const chatId=store.setting('botChatId'),start=store.setting('botHistoryCursor');
  if(!chatId||!start)return {skipped:'等待首次机器人私聊以确定会话'};
  const end=new Date().toISOString(),result=await readBotHistory(chatId,start,end);
  for(const m of result.items){
    ingestBotEvent(store,{sender:{sender_type:m.sender?.sender_type,sender_id:{open_id:m.sender?.id}},message:{message_id:m.message_id,chat_id:chatId,chat_type:'p2p',message_type:m.msg_type??m.message_type,content:m.body?.content??m.content,create_time:m.create_time}},result.recipient,{source:'history'});
  }
  store.setSetting('botHistoryCursor',end);
  return {count:result.items.length,from:start,to:end};
}

export function processBotInput(store,m){
  const raw=m.body.trim();
  const command=raw.match(/^(确认|取消|无时间|补充|改到|改成|对)(?:\s*([a-fA-F0-9]{6})(?=$|[\s，,]))?[\s，,]*(.*?)$/);
  store.db.exec('BEGIN IMMEDIATE');
  try{
    if(command){
      const [,action,id,extra]=command;
      const rows=pendingDrafts(store,m.chat_id);
      const ordinal=extra.match(/^第([一二三四五六七八九1-9])条$/);
      const indexes={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
      const named=!id && !ordinal && extra && !quickReminder(extra,new Date(m.at)) ? rows.filter(r=>r.title.includes(extra.replace(/^关于/,''))) : [];
      const d=id?chooseDraft(store,m.chat_id,id):ordinal?rows[(indexes[ordinal[1]]??Number(ordinal[1]))-1]:(named.length===1?named[0]:chooseDraft(store,m.chat_id));
      if(!d){reply(store,m.message_id,rows.length>1?`有多项待确认，请指定编号或序号：\n${rows.map((r,i)=>`${i+1}. ${r.title}（${r.id}）`).join('\n')}`:'没有找到对应的待确认事项。');}
      else if(action==='取消'){store.db.prepare("UPDATE bot_drafts SET status='cancelled' WHERE id=?").run(d.id);reply(store,m.message_id,`已取消待确认事项 ${d.id}。`);}
      else if(action==='无时间'){store.db.prepare('UPDATE bot_drafts SET remind_at=NULL,time_confirmed=1 WHERE id=?').run(d.id);reply(store,m.message_id,preview({...d,remind_at:null,time_confirmed:1}));}
      else if(['补充','改到','改成'].includes(action)){
        const time=quickReminder((action==='改到'||action==='改成'?extra:extra)??'',new Date(m.at));
        if(!time)reply(store,m.message_id,`未识别具体时间，请回复“补充 ${d.id} 明天下午3点”。`);
        else{store.db.prepare('UPDATE bot_drafts SET remind_at=?,time_confirmed=1 WHERE id=?').run(time,d.id);reply(store,m.message_id,preview({...d,remind_at:time,time_confirmed:1}));}
      }else if((action==='确认'||action==='对') && extra && !ordinal && named.length===0 && !quickReminder(extra,new Date(m.at)))reply(store,m.message_id,'没有识别出有效的未来时间，请重新说明。');
      else if(!d.remind_at&&!d.time_confirmed && !quickReminder(extra??'',new Date(m.at)))reply(store,m.message_id,`请先补充时间，或回复“无时间 ${d.id}”，再确认。`);
      else{
        const time=quickReminder(extra??'',new Date(m.at))??d.remind_at;
        if(time && Date.parse(time)<=Date.now()){reply(store,m.message_id,'提醒时间已过，请重新指定未来时间。');}
        else{
        const duplicate=store.tasks().find(t=>t.kind==='manual'&&['open','waiting'].includes(t.status)&&t.title===d.title&&t.remind_at===time);
        if(duplicate){store.db.prepare("UPDATE bot_drafts SET status='duplicate' WHERE id=?").run(d.id);reply(store,m.message_id,`已有相同的任务和提醒时间：${duplicate.title}。未重复创建。`);}
        else{
        const t=store.upsertTask({sourceKey:`bot:${d.message_id}`,kind:'manual',title:d.title,subject:d.subject,dueAt:time,remindAt:time,explicitReminder:Boolean(time),source:{type:'feishu-bot',messageId:d.message_id,chatId:d.chat_id,quote:d.title}}).task;
        store.db.prepare("UPDATE bot_drafts SET status='confirmed' WHERE id=?").run(d.id);
        reply(store,m.message_id,`已创建任务：${t.title}${t.remind_at?`\n提醒：${new Date(t.remind_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}`:'\n未设置提醒时间'}`);
        }}
      }
    }else{
      const id=randomUUID().replaceAll('-','').slice(0,6).toUpperCase();
      const time=quickReminder(m.body,new Date(m.at));
      const subject=m.body.match(/对象\s*[:：]\s*([^\s，。；;]+)/)?.[1]??'';
      store.db.prepare("INSERT INTO bot_drafts VALUES(?,?,?,?,?,?,?,'pending',?)").run(id,m.message_id,m.chat_id,m.body,subject,time,time?1:0,new Date().toISOString());
      reply(store,m.message_id,preview({id,title:m.body,subject,remind_at:time,time_confirmed:time?1:0}));
    }
    store.db.prepare("UPDATE bot_inbox SET status='processed',error=NULL WHERE message_id=?").run(m.message_id);
    store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
}

export async function processBotQueue(store,send=sendSelfMessage){
  for(const m of store.db.prepare("SELECT * FROM bot_inbox WHERE status='pending' ORDER BY at LIMIT 30").all()){
    try{processBotInput(store,m);}catch(e){store.db.prepare("UPDATE bot_inbox SET status='error',error=? WHERE message_id=?").run(String(e.message).slice(0,200),m.message_id);}
  }
  for(const item of store.db.prepare("SELECT * FROM bot_outbox WHERE status='pending' ORDER BY created_at LIMIT 30").all()){
    try{const remote=await send(item.body,item.id);if(!remote)throw new Error('message_id_missing');store.db.prepare("UPDATE bot_outbox SET status='sent',remote_id=?,error=NULL WHERE id=?").run(remote,item.id);}
    catch(e){store.db.prepare('UPDATE bot_outbox SET error=? WHERE id=?').run(String(e.message).slice(0,200),item.id);break;}
  }
  const failed=store.db.prepare("SELECT count(*) n FROM bot_outbox WHERE status='pending' AND error IS NOT NULL").get().n;
  const inputErrors=store.db.prepare("SELECT count(*) n FROM bot_inbox WHERE status='error'").get().n;
  return {failed,inputErrors};
}

export async function startBotEvents(store){
  let ws;
  try{
    const c=await credentials();if(!c.recipient)throw new Error('self_recipient_missing');
    const Lark=await import('@larksuiteoapi/node-sdk');
    const onConnected=()=>store.setState('bot_events',{last_attempt:new Date().toISOString(),status:'waiting_event',error:'长连接已连接；等待本人私聊验证事件订阅'});
    ws=new Lark.WSClient({appId:c.id,appSecret:c.secret,domain:Lark.Domain.Feishu,loggerLevel:Lark.LoggerLevel.error,handshakeTimeoutMs:20000,onReady:onConnected,onReconnected:onConnected,onReconnecting:()=>store.setState('bot_events',{status:'reconnecting',error:'连接中断，正在重连'}),onError:e=>store.setState('bot_events',{last_attempt:new Date().toISOString(),status:'error',error:`机器人长连接失败：${String(e.message).slice(0,180)}`})});
    const dispatcher=new Lark.EventDispatcher({}).register({'im.message.receive_v1':async event=>{ingestBotEvent(store,event,c.recipient);}});
    store.setState('bot_events',{last_attempt:new Date().toISOString(),status:'connecting',error:null});
    ws.start({eventDispatcher:dispatcher}).catch(e=>store.setState('bot_events',{status:'error',error:`机器人连接失败：${String(e.message).slice(0,180)}`}));
  }catch(e){store.setState('bot_events',{last_attempt:new Date().toISOString(),status:'error',error:`机器人接入失败：${String(e.message).slice(0,180)}`});}
  return ws;
}
