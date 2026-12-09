import {createHash} from 'node:crypto';
import {readPersonalWindow, classifyPersonalMessage} from './messages.mjs';

const setting='personalMessagePilot';
const proofSetting='personalMessagePilotVerification';
const iso=ms=>new Date(ms).toISOString();
const policy=db=>db.setting(setting,null);
const idHash=id=>createHash('sha256').update(id).digest('hex');
const getEligible=store=>store.setting('chats',[]).filter(c=>c.enabled && c.id!==store.setting('botChatId') && /^oc_[\w-]+$/.test(c.id));
const pilotSource=id=>'message-pilot:'+idHash(id);
const verified=(store,id)=>{
  const p=store.setting(proofSetting,null);
  return Boolean(p && p.chatFingerprint===idHash(id) && p.distinct>0 &&
    p.reconfirmed===p.distinct && p.cursorUnchanged===true && Number.isFinite(Date.parse(p.checkedAt)));
};

export function messagePilotStatus(store){
  const current=policy(store);
  return {managed:current!==null, chats:getEligible(store).map(({id,name})=>{
    const selected=current?.chatId===id;
    return {id,name,mode:selected?current.mode:'paused',startsAt:selected?current.startsAt:null,
      reviewReady:verified(store,id),tick:selected?store.setting('last:'+pilotSource(id),null):null};
  })};
}

export function configureMessagePilot(store,{chatId,mode},now=()=>Date.now()){
  if(!['paused','readonly','review'].includes(mode) || !getEligible(store).some(c=>c.id===chatId))throw Error('invalid_pilot_selection');
  const old=policy(store);
  if(!old && ['messages','message_analysis'].some(name=>store.state(name)?.status==='running'))throw Error('wait_for_legacy_message_cycle');
  if(old && old.mode!=='paused' && old.chatId!==chatId && getEligible(store).some(c=>c.id===old.chatId))throw Error('pause_previous_pilot_first');
  if(mode==='review' && !verified(store,chatId))throw Error('pilot_real_replay_not_verified');
  if(old?.chatId===chatId && old.mode===mode)return old;
  // Re-enabling or switching mode starts at this moment, never at the legacy cursor.
  const next={chatId,mode,startsAt:iso(now())};
  store.setSetting(setting,next);
  return next;
}

export function createMessagePilot({store,read=readPersonalWindow,classify=classifyPersonalMessage,now=()=>Date.now()}){
  let busy=false;
  const configured=()=>policy(store)!==null;
  return {configured,run:async()=>{
    if(busy)return;
    const p=policy(store);
    if(!p || p.mode==='paused' || !['readonly','review'].includes(p.mode))return;
    if(!getEligible(store).some(c=>c.id===p.chatId) || (p.mode==='review' && !verified(store,p.chatId)))return;
    const source=pilotSource(p.chatId);
    const same=()=>{const q=policy(store);return q?.chatId===p.chatId && q?.mode===p.mode && q?.startsAt===p.startsAt &&
      getEligible(store).some(c=>c.id===p.chatId) && (p.mode!=='review'||verified(store,p.chatId));};
    const active=Date.parse(p.startsAt), previous=store.state(source), before=previous?.cursor;
    const boundary=Math.floor(now()/1000)*1000;
    const start=Math.max(active,Date.parse(before)||active);
    if(!Number.isFinite(start)||boundary<=start)return;
    const end=Math.min(boundary,Math.ceil(start/1000)*1000+5*60000);
    // Never silently jump ahead after downtime; long gaps require deliberately re-enabling.
    if(boundary-start>30*60000){
      store.setSetting('last:'+source,{state:'stale',at:iso(now()),reason:'pause_and_restart_to_skip_gap'});
      return;
    }
    busy=true;
    try{
      const rows=await read(p.chatId,iso(Math.floor(start/1000)*1000),iso(end),{metadataOnly:p.mode==='readonly'});
      if(!same())return;
      const seen=new Set();let reviews=0, eligible=0;
      for(const m of rows){
        if(!m?.id||!Number.isFinite(Date.parse(m.at)))throw Error('pilot_invalid_message_metadata');
        const at=Date.parse(m.at);
        if(at<start||at>=end||seen.has(m.id))continue;
        seen.add(m.id);eligible++;
        if(p.mode!=='review'||!m.body)continue;
        const key='message:'+m.id;
        if(store.bySourceKey(key)||store.message(m.id))continue;
        const match=await classify(m);
        if(!same())return;
        if(!match||match.classification==='none')continue;
        store.upsertTask({sourceKey:key,kind:'message',status:'pending',title:match.title||'核对消息待办',subject:match.subject||'',
          dueAt:match.dueAt??null,remindAt:null,details:match.reason,source:{type:'feishu-message-pilot',noPush:true,messageId:m.id,chatId:p.chatId,quote:match.quote}});
        reviews++;
      }
      if(!same())return;
      // Next window begins at end (exclusive here, inclusive there).
      const stamp=iso(now());
      store.setState(source,{cursor:iso(end),last_attempt:stamp,last_success:stamp,status:'ok',error:null});
      store.setSetting('last:'+source,{state:'ok',count:eligible,reviews,at:stamp,cursor:iso(end)});
    }catch(e){
      if(same())store.setSetting('last:'+source,{state:'error',at:iso(now()),reason:'pilot_read_or_classification_failed'});
    }finally{busy=false;}
  }};
}
