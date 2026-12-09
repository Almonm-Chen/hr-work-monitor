import { collectRecruitment } from './recruitment.mjs';
import { collectMessages, processPendingMessages } from './messages.mjs';
import { catchupBotHistory, processBotQueue, startBotEvents } from './bot.mjs';
import { createMessagePilot } from './message-pilot.mjs';
import { recordNotificationTick } from './notification-status.mjs';

export function createBackground({store,recoveryOnly,notify}){
let collecting=false,analyzing=false,botProcessing=false,botHistoryBusy=false,botSocket;
const busy={recruitment:false,messages:false};
const personalPilot=createMessagePilot({store});

function failSource(name,error){store.setState(name,{last_attempt:new Date().toISOString(),status:'error',error:String(error.message).slice(0,300)});}

async function analyzePending(){
  if(analyzing||personalPilot.configured())return;
  if(recoveryOnly){store.setState('message_analysis',{last_attempt:new Date().toISOString(),status:'error',error:'系统恢复模式暂停原有会话消息识别，待用户交互会话恢复'});return;}
  analyzing=true;
  try{
    store.setState('message_analysis',{last_attempt:new Date().toISOString(),status:'running',error:null});
    const summary=await processPendingMessages(store);store.setSetting('last:message_analysis',summary);
    store.setState('message_analysis',{last_success:new Date().toISOString(),status:summary.remaining?'pending':'ok',error:null});
  }catch(e){failSource('message_analysis',e);}finally{analyzing=false;}
}
async function collectSource(name){
  if(busy[name])return;
  if(name==='messages'&&personalPilot.configured())return personalPilot.run();
  if(name==='messages'&&recoveryOnly){store.setState('messages',{last_attempt:new Date().toISOString(),status:'error',error:'系统恢复模式无法访问当前用户的飞书会话授权；需在用户交互会话中恢复服务'});return;}
  busy[name]=true;collecting=true;
  try{
    store.setState(name,{last_attempt:new Date().toISOString(),status:'running',error:null});
    const summary=await (name==='recruitment'?collectRecruitment(store):collectMessages(store));
    store.setState(name,{last_success:summary.skipped?null:summary.degraded?(store.state(name)?.last_success??null):new Date().toISOString(),status:summary.skipped?'not_configured':summary.degraded?'degraded':'ok',error:summary.skipped??(summary.degraded?'partial_source_failure':null)});
    store.setSetting(`last:${name}`,summary);
    if(name==='messages')analyzePending().catch(()=>{});
  }catch(e){failSource(name,e);}finally{busy[name]=false;collecting=Object.values(busy).some(Boolean);}
}
async function collect(){
  await Promise.all([collectSource('recruitment'),collectSource('messages')]);
}
async function botQueue(){
  if(botProcessing)return;botProcessing=true;
  try{const result=await processBotQueue(store);const error=result.failed||result.inputErrors?`机器人有 ${result.failed} 条回复待重试、${result.inputErrors} 条输入处理失败`:null;store.setState('bot_processing',{last_attempt:new Date().toISOString(),...(error?{}:{last_success:new Date().toISOString()}),status:error?'error':'ok',error});}
  catch(e){failSource('bot_processing',e);}finally{botProcessing=false;}
}
async function botHistory(){
  if(botHistoryBusy)return;botHistoryBusy=true;
  try{const summary=await catchupBotHistory(store);store.setState('bot_history',{last_attempt:new Date().toISOString(),last_success:summary.skipped?null:new Date().toISOString(),status:summary.skipped?'not_configured':'ok',error:summary.skipped??null});}
  catch(e){failSource('bot_history',e);}finally{botHistoryBusy=false;}
}
let timers=null;
function start(){
  if(timers)return;
  collect().catch(e=>failSource('startup',e));
  analyzePending().catch(()=>{});
  startBotEvents(store).then(ws=>{if(timers)botSocket=ws;else ws?.close();}).catch(e=>failSource('bot_events',e));
  botHistory().catch(()=>{});
  timers=[
    setInterval(()=>collect().catch(e=>failSource('scheduler',e)),5*60*1000).unref(),
    setInterval(()=>analyzePending().catch(()=>{}),60*1000).unref(),
    setInterval(()=>notify().catch(e=>{failSource('notifications',e);recordNotificationTick(store,'error',['cycle_error']);}),60*1000).unref(),
    setInterval(()=>botQueue().catch(()=>{}),5000).unref(),
    setInterval(()=>botHistory().catch(()=>{}),5*60*1000).unref(),
  ];
}
function stop(){
  for(const timer of timers??[])clearInterval(timer);
  timers=null;botSocket?.close();botSocket=null;
}
return {collect,collectSource,failSource,start,stop,get collecting(){return collecting;}};
}
