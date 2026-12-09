import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isPausedRecruitment } from './paused-jobs.mjs';
import { excludedByInterview } from './task-visibility.mjs';
import { quickReminder } from './quick.mjs';
import { sendSelfMessageDetails } from './recruitment.mjs';
import { availableChats, extractMessage, userAuthDiagnostic } from './messages.mjs';
import {configureMessagePilot,messagePilotStatus} from './message-pilot.mjs';
import { visibleRecruitmentSummary, visibleAttendanceTask } from './attendance-display.mjs';
import { notificationStatus } from './notification-status.mjs';
import { businessDaysElapsed } from '../../hrdemo-feishu-mcp/src/recruiting-monitor.mjs';

function respond(res,code,body){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));}
function parseDateInput(value){if(!value)return null;const raw=String(value).trim().replace(' ','T');const withZone=/[zZ]|[+-]\d\d:\d\d$/.test(raw)?raw:`${raw}+08:00`;if(!Number.isFinite(Date.parse(withZone)))throw new Error('invalid_datetime');return new Date(withZone).toISOString();}
async function bodyOf(req){let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>200000)throw new Error('request_too_large');}return raw?JSON.parse(raw):{};}
export function createRequestHandler({store,root,port,csrf,calendarConfig,overrides,recoveryOnly,summaryFlag,background}){
const {collect,collectSource,failSource}=background;
function safeTaskInput(data){
  const title=String(data.title??'').trim();if(!title||title.length>200)throw new Error('title_required');
  const inferred=(!data.dueAt&&!data.remindAt)?quickReminder(title):null;
  return {kind:data.kind==='wechat'?'wechat':'manual',title,subject:String(data.subject??'').slice(0,100),details:String(data.details??'').slice(0,5000),dueAt:parseDateInput(data.dueAt)??inferred,remindAt:parseDateInput(data.remindAt)??inferred,explicitReminder:Boolean(data.remindAt||inferred),source:data.kind==='wechat'?{type:'wechat-paste',quote:String(data.details??'').slice(0,5000)}:{type:'manual'}};
}
async function handle(req,res){
  const url=new URL(req.url,`http://127.0.0.1:${port}`);
  if(url.pathname.startsWith('/api/')){
    if(req.method!=='GET'){
      const origin=req.headers.origin;
      if((origin && origin!==`http://127.0.0.1:${port}`) || req.headers['x-monitor-token']!==csrf)return respond(res,403,{error:'forbidden'});
      if(!String(req.headers['content-type']??'').startsWith('application/json'))return respond(res,415,{error:'json_required'});
    }
    try{
      if(req.method==='GET' && url.pathname==='/api/bootstrap')return respond(res,200,{token:csrf,mode:store.setting('notificationMode','shadow'),port});
      if(req.method==='POST' && url.pathname==='/api/diagnostics/lark')return respond(res,200,await userAuthDiagnostic());
      if(req.method==='GET' && url.pathname==='/api/tasks')return respond(res,200,{tasks:store.tasks().filter(t=>visibleAttendanceTask(t) && t.status!=='excluded' && !isPausedRecruitment(t,store.setting('pausedRecruitmentJobs',[])) && !excludedByInterview(store,t))});
      if(req.method==='GET' && url.pathname==='/api/candidates')return respond(res,200,{candidates:store.candidateStates().filter(c=>!isPausedRecruitment(c,store.setting('pausedRecruitmentJobs',[])))});
      if(req.method==='GET' && url.pathname==='/api/status')return respond(res,200,{runtimeMode:recoveryOnly?'recovery':'interactive',sources:store.states(),summary:{recruitment:visibleRecruitmentSummary(store.setting('last:recruitment')),messages:store.setting('last:messages')},comparison:store.setting('comparison'),comparisonHistory:store.setting('comparisonHistory',[]),discoveredJobs:store.setting('discoveredJobs',[]),additionalJobs:store.setting('additionalJobs',[]).filter(j=>!isPausedRecruitment(j,store.setting('pausedRecruitmentJobs',[]))),pausedRecruitmentJobs:store.setting('pausedRecruitmentJobs',[]),mode:store.setting('notificationMode','shadow'),notificationChannelVerified:store.setting('notificationChannelVerified'),notificationStatus:notificationStatus(store),personalMessagePilot:messagePilotStatus(store),shadowStartedAt:store.setting('shadowStartedAt'),shadowBusinessDays:businessDaysElapsed(store.setting('shadowStartedAt'),new Date(),calendarConfig.calendar,overrides),chats:store.setting('chats',[]),meetingReminderMinutes:store.setting('meetingReminderMinutes',30),repeatHours:store.setting('repeatHours',24),monitorPolicy:store.setting('monitorPolicy',{}),collecting:background.collecting});
      if(req.method==='GET' && url.pathname==='/api/notifications')return respond(res,200,{notifications:store.notifications()});
      if(req.method==='POST' && url.pathname==='/api/message-pilot'){
        configureMessagePilot(store,await bodyOf(req));return respond(res,200,messagePilotStatus(store));
      }
      if(req.method==='GET' && url.pathname==='/api/messages')return respond(res,200,{messages:store.messages()});
      if(req.method==='GET' && url.pathname==='/api/available-chats'){if(recoveryOnly)throw new Error('系统恢复模式无法读取飞书用户会话');return respond(res,200,{chats:await availableChats()});}
      const taskRoute=url.pathname.match(/^\/api\/tasks\/([a-f0-9-]+)(?:\/events)?$/);
      if(req.method==='GET' && taskRoute && url.pathname.endsWith('/events'))return respond(res,200,{events:store.events(taskRoute[1])});
      if(req.method==='POST' && url.pathname==='/api/tasks'){const t=store.upsertTask(safeTaskInput(await bodyOf(req)));return respond(res,201,{task:t.task});}
      if(req.method==='POST' && taskRoute){const input=await bodyOf(req);const task=store.updateTask(taskRoute[1],input.action,input);return respond(res,task?200:404,task?{task}:{error:'not_found'});}
      if(req.method==='POST' && url.pathname==='/api/chats'){
        const input=await bodyOf(req);if(!Array.isArray(input.chats)||input.chats.length>30||input.chats.some(c=>!/^oc_[\w-]+$/.test(c.id)||typeof c.name!=='string'))throw new Error('invalid_chat_selection');
        const previous=new Set(store.setting('chats',[]).filter(c=>c.enabled).map(c=>c.id));
        const selected=input.chats.map(c=>({id:c.id,name:c.name.slice(0,100),enabled:Boolean(c.enabled)}));
        const start=new Date(Date.now()-5*60*1000).toISOString();
        for(const chat of selected.filter(c=>c.enabled && !previous.has(c.id) && !store.state(`chat:${c.id}`)?.cursor))store.setState(`chat:${chat.id}`,{cursor:start,status:'pending',last_attempt:null,error:null});
        store.setSetting('chats',selected);collectSource('messages').catch(e=>failSource('messages',e));return respond(res,200,{ok:true});
      }
      if(req.method==='POST' && url.pathname==='/api/jobs'){
        const input=await bodyOf(req),discovered=store.setting('discoveredJobs',[]),found=discovered.find(j=>j.feishuJobCode===input.feishuJobCode);
        if(!found || !/^AR\d+[A-Z]?$/i.test(String(input.businessCode??'')))throw new Error('job_mapping_invalid');
        const jobs=store.setting('additionalJobs',[]);
        if(!jobs.some(j=>j.feishuJobCode===found.feishuJobCode))jobs.push({businessCode:input.businessCode.toUpperCase(),feishuJobCode:found.feishuJobCode,jobId:found.jobId,jobName:found.name});
        store.setSetting('additionalJobs',jobs);return respond(res,200,{jobs});
      }
      if(req.method==='POST' && url.pathname==='/api/settings'){
        const input=await bodyOf(req);
        if(input.meetingReminderMinutes!==undefined){const v=Number(input.meetingReminderMinutes);if(!Number.isInteger(v)||v<0||v>1440)throw new Error('invalid_meeting_reminder');store.setSetting('meetingReminderMinutes',v);}
        if(input.repeatHours!==undefined){const v=Number(input.repeatHours);if(!Number.isInteger(v)||v<1||v>168)throw new Error('invalid_repeat_hours');store.setSetting('repeatHours',v);}
        if(input.monitorPolicy!==undefined){const p=input.monitorPolicy;if(typeof p!=='object'||!p)throw new Error('invalid_monitor_policy');for(const v of [p.waitingScheduleBusinessDays,p.progressionBusinessDays,...Object.values(p.evaluationSla??{})])if(v!==undefined&&(!Number.isInteger(v)||v<0||v>30))throw new Error('invalid_monitor_policy');store.setSetting('monitorPolicy',{waitingScheduleBusinessDays:p.waitingScheduleBusinessDays??2,progressionBusinessDays:p.progressionBusinessDays??2,evaluationSla:{初面:p.evaluationSla?.初面??1,二面:p.evaluationSla?.二面??2,终面:p.evaluationSla?.终面??2}});}
        return respond(res,200,{ok:true});
      }
      if(req.method==='POST' && url.pathname==='/api/mode'){
        const input=await bodyOf(req);if(!['shadow','live'].includes(input.mode))throw new Error('invalid_mode');
        if(input.mode==='live' && !store.state('recruitment')?.last_success)throw new Error('recruitment_baseline_required');
        if(input.mode==='live' && (store.state('recruitment')?.status!=='ok' || Date.now()-Date.parse(store.state('recruitment')?.last_success??0)>10*60000))throw new Error('fresh_recruitment_sync_required');
        if(input.mode==='live' && !store.setting('notificationChannelVerified'))throw new Error('notification_test_required');
        if(input.mode==='live')await fs.writeFile(summaryFlag,'enabled\n');else await fs.rm(summaryFlag,{force:true});
        store.setSetting('notificationMode',input.mode);return respond(res,200,{mode:input.mode});
      }
      if(req.method==='POST' && url.pathname==='/api/notifications/test'){
        const body='【工作进展监控台】提醒通道测试成功。招聘提醒将在核对通过后启用。';
        try{const sent=await sendSelfMessageDetails(body,randomUUID());if(!sent.messageId)throw new Error('message_id_missing');store.notification([],body,'sent',sent.messageId);const now=new Date().toISOString();store.setSetting('notificationChannelVerified',now);if(sent.chatId&&!store.setting('botChatId')){store.setSetting('botChatId',sent.chatId);store.setSetting('botHistoryCursor',now);}return respond(res,200,{ok:true,botChatIdentified:Boolean(sent.chatId)});}
        catch(e){store.notification([],body,'failed',null,String(e.message).slice(0,200));throw e;}
      }
      if(req.method==='POST' && url.pathname==='/api/sync'){collect().catch(()=>{});return respond(res,202,{started:true});}
      if(req.method==='POST' && url.pathname==='/api/messages/retry'){
        const input=await bodyOf(req),m=store.message(input.id);if(!m)return respond(res,404,{error:'not_found'});
        const result=await extractMessage(store,{id:m.id,chatId:m.chat_id,senderId:m.sender_id,at:m.at,body:m.body});return respond(res,200,{task:result});
      }
      return respond(res,404,{error:'not_found'});
    }catch(e){return respond(res,400,{error:e.message});}
  }
  const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
  const target=path.resolve(root,'dist',file);
  if(!target.startsWith(path.resolve(root,'dist')+path.sep) && target!==path.resolve(root,'dist/index.html')){res.writeHead(403);return res.end();}
  try{const contents=await fs.readFile(target);const ext=path.extname(target);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'}[ext]??'application/octet-stream'),'Cache-Control':'no-store'});res.end(contents);}
  catch{res.writeHead(404);res.end('Build the UI first: pnpm build');}
}
return (req,res)=>handle(req,res).catch(e=>respond(res,500,{error:e.message}));
}
