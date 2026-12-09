import fs from 'node:fs/promises';
import { saveLiveSnapshot, readHirePages } from '../../hrdemo-feishu-mcp/src/recruitment-live-source.mjs';
import { explicitNoShow, visibleDataIssues } from './attendance-display.mjs';
import { monitorPaths } from './paths.mjs';
import { verifyNotificationTasks } from './notification-verification.mjs';
import os from 'node:os';
import path from 'node:path';
import { buildMonitorResult, businessDaysElapsed, displayText, normalizeRecord, parseFeishuDate } from '../../hrdemo-feishu-mcp/src/recruiting-monitor.mjs';
import { longTermScreening, pendingRecruitmentTasks } from './recruitment-tasks.mjs';
import { isPausedRecruitment } from './paused-jobs.mjs';
import { latestEndedInterview, interviewConclusion, monitoringConclusion } from './interview-conclusion.mjs';

const {workspace,config:configPath,overrides:overridePath}=monitorPaths;
const baseUrl='https://open.feishu.cn/open-apis';

export function recordRecruitmentStage(store,row,previous,current){
  // A verified stage transition is history. Concrete outstanding work is derived separately.
  if(previous && previous.stage!==current.stage){
    store.event(null,'recruitment_stage_changed',{applicationId:row.applicationId,businessCode:row.businessCode,from:previous.stage,to:current.stage});
  }
  for(const task of store.tasks().filter(t=>t.kind==='recruitment' && t.source?.rule==='actionable_change'
    && t.source.applicationId===row.applicationId && t.source.businessCode===row.businessCode
    && ['open','waiting','pending'].includes(t.status))){
    store.systemComplete(task.source_key,'stage_change_is_history_not_action');
  }
}

export async function credentials(){
  if(process.env.FEISHU_APP_ID && (process.env.FEISHU_APP_SECRET || process.env.FEISHU_APP_SECRET_FILE)) return {
    id:process.env.FEISHU_APP_ID,
    secret:process.env.FEISHU_APP_SECRET || (await fs.readFile(process.env.FEISHU_APP_SECRET_FILE,'utf8')).trim(),
    recipient:process.env.FEISHU_RECRUITING_REMINDER_OPEN_ID || process.env.FEISHU_DEFAULT_CREATOR_ID
  };
  const raw=await fs.readFile(path.join(os.homedir(),'.codex/config.toml'),'utf8');
  const read=(key)=>raw.match(new RegExp(`^${key}\\s*=\\s*["']([^"']+)["']`,'m'))?.[1];
  const id=read('FEISHU_APP_ID'), file=read('FEISHU_APP_SECRET_FILE');
  if(!id || !file) throw new Error('feishu_credentials_missing');
  return {id,secret:(await fs.readFile(file,'utf8')).trim(),recipient:process.env.FEISHU_RECRUITING_REMINDER_OPEN_ID || read('FEISHU_DEFAULT_CREATOR_ID')};
}
async function api(url,token,options={}){
  let last;
  for(let n=0;n<4;n++){
    let response,body;
    try{response=await fetch(url,{...options,headers:{...(options.headers??{}),...(token?{Authorization:`Bearer ${token}`}:{})},signal:AbortSignal.timeout(25000)});body=await response.json().catch(()=>({}));}
    catch(e){last=new Error(`feishu_network:${new URL(url).pathname}:${e.name}`);if(n<3)await new Promise(resolve=>setTimeout(resolve,Math.min(8000,500*2**n)));continue;}
    if(response.ok && body.code===0) return body.data ?? body;
    last=new Error(`feishu_api:${new URL(url).pathname}:${response.status}:${body.code ?? 'unknown'}:${String(body.msg??'').slice(0,100)}`);
    if(![429,500,502,503,504].includes(response.status) && Number(body.code)!==99991400) break;
    await new Promise(resolve=>setTimeout(resolve,Math.min(8000,500*2**n)));
  }
  throw last;
}
async function tenantToken(creds){const d=await api(`${baseUrl}/auth/v3/tenant_access_token/internal`,null,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({app_id:creds.id,app_secret:creds.secret})});if(!d.tenant_access_token) throw new Error('feishu_token_missing');return d.tenant_access_token;}
export async function sendSelfMessageDetails(body,uuid){
  const c=await credentials(); if(!c.recipient) throw new Error('recipient_missing');
  const token=await tenantToken(c);
  const data=await api(`${baseUrl}/im/v1/messages?receive_id_type=open_id`,token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({receive_id:c.recipient,msg_type:'text',content:JSON.stringify({text:body}),...(uuid?{uuid}:{} )})});
  return {messageId:data.message_id??null,chatId:data.chat_id??null};
}
export async function sendSelfMessage(body,uuid){return (await sendSelfMessageDetails(body,uuid)).messageId;}
export async function readBotHistory(chatId,start,end){
  if(!/^oc_[\w-]+$/.test(chatId))throw new Error('invalid_bot_chat');
  const c=await credentials(),token=await tenantToken(c),items=[];let cursor='';
  for(let n=0;n<100;n++){
    const u=new URL(`${baseUrl}/im/v1/messages`);
    u.searchParams.set('container_id_type','chat');u.searchParams.set('container_id',chatId);
    u.searchParams.set('start_time',String(Math.floor(Date.parse(start)/1000)));u.searchParams.set('end_time',String(Math.floor(Date.parse(end)/1000)));
    u.searchParams.set('sort_type','ByCreateTimeAsc');u.searchParams.set('page_size','50');if(cursor)u.searchParams.set('page_token',cursor);
    const d=await api(u.toString(),token);items.push(...(d.items??[]));
    if(!d.has_more)return {items,recipient:c.recipient};
    if(!d.page_token||d.page_token===cursor)throw new Error('bot_history_pagination_incomplete');
    cursor=d.page_token;
  }
  throw new Error('bot_history_pagination_limit');
}
async function listPages(pathname,token,{pageSize=100,maxPages=100}={}){
  let cursor='',out=[];
  for(let n=0;n<maxPages;n++){
    const u=new URL(`${baseUrl}${pathname}`);u.searchParams.set('page_size',String(pageSize));if(cursor)u.searchParams.set('page_token',cursor);
    const data=await api(u.toString(),token);out.push(...(data.items??[]));
    if(!data.has_more)return out;
    if(!data.page_token || data.page_token===cursor)throw new Error('pagination_cursor_missing');
    cursor=data.page_token;
  }
  throw new Error('pagination_limit_reached');
}
async function mapLimit(items,limit,fn){
  let next=0;const result=new Array(items.length);
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while(next<items.length){const i=next++;result[i]=await fn(items[i]);}
  }));return result;
}
export function recruitmentKey(row,kind,interviewId='',recordId=''){
  const identity=kind==='waiting_schedule'&&!interviewId?`stage-${row.stageId||row.stage}`:interviewId;
  return `hire:${row.feishuJobCode}:${row.applicationId}:${kind}:${identity}:${recordId}`;
}
const key=recruitmentKey;
export function migrateLegacyWaitingTask(store,row){
  const oldKey=`hire:${row.feishuJobCode}:${row.applicationId}:waiting_schedule::`,newKey=key(row,'waiting_schedule');
  const old=store.bySourceKey(oldKey);
  if(old && ['open','waiting'].includes(old.status) && old.details?.startsWith(`${row.stage}｜`) && !store.bySourceKey(newKey)){
    store.db.prepare('UPDATE tasks SET source_key=? WHERE id=?').run(newKey,old.id);
    store.event(old.id,'source_identity_migrated',{reason:'bind_waiting_task_to_stage'});
  }
}
function source(row,config,extra={}){return {type:'feishu-hire',businessCode:row.businessCode,feishuJobCode:row.feishuJobCode,applicationId:row.applicationId,jobId:row.jobId,url:row.origin==='hire'?null:config.tableUrl,hireVerifiedAt:row.sourceFreshness?.hireVerifiedAt,reportReadAt:row.sourceFreshness?.reportReadAt,reportSyncedAt:null,...extra};}
export async function collectRecruitment(store,at=new Date(),options={}){
  const config=options.config?structuredClone(options.config):JSON.parse(await fs.readFile(configPath,'utf8'));
  config.jobs=[...config.jobs,...store.setting('additionalJobs',[])].filter(j=>!isPausedRecruitment(j,store.setting('pausedRecruitmentJobs',[]))); 
  config.monitorPolicy=store.setting('monitorPolicy',{});
  const overrides=options.overrides??JSON.parse(await fs.readFile(overridePath,'utf8').catch(()=>'{}'));
  const creds=options.credentials??await credentials(), token=options.request?null:await tenantToken(creds);
  const readApi=options.request??(url=>api(url,token));
  const readLivePages=async(endpoint,_token,limits)=>{const result=await readHirePages(p=>readApi(baseUrl+p),endpoint,limits);if(!result.complete)throw new Error('pagination_limit_reached');return result.items;};
  const allowed=new Map(config.jobs.map(j=>[j.feishuJobCode,j]));
  // The indexed Base is the existing recruitment source. Its pagination must complete before any state is closed.
  let cursor='',records=[],reportError=null,reportReadAt=null;
  try { for(let page=0;page<100;page++){
    const u=new URL(`${baseUrl}/bitable/v1/apps/${encodeURIComponent(config.appToken)}/tables/${encodeURIComponent(config.tableId)}/records`);
    u.searchParams.set('page_size','500');if(cursor)u.searchParams.set('page_token',cursor);
    const d=await readApi(u.toString());records.push(...(d.items??[]));
    if(!d.has_more)break;
    if(!d.page_token || d.page_token===cursor)throw new Error('bitable_pagination_cursor_missing');
    cursor=d.page_token;
    if(page===99)throw new Error('bitable_pagination_limit');
  }
  reportReadAt=new Date().toISOString();
  } catch(e){ reportError=e.message;records=[]; }
  const jobs=await readLivePages('/hire/v1/jobs',token,{pageSize:20,maxPages:100});
  const discoveryErrors={}, applicationGaps=new Set(), interviewGaps=new Set(), jobStates=new Map();
  for(const job of config.jobs){
    const matches=jobs.filter(j=>displayText(j.code)===job.feishuJobCode);
    const raw=matches[0], id=displayText(raw?.id);
    const valid=matches.length===1 && id && (!job.jobId || String(job.jobId)===id) && ['1','2'].includes(String(raw.active_status));
    if(!valid){discoveryErrors[job.businessCode]='job_identity_or_status_unverified';applicationGaps.add(job.feishuJobCode);}
    else jobStates.set(job.feishuJobCode,{id,closed:Number(raw.active_status)===2});
  }
  const activeJobs=jobs.filter(j=>Number(j.active_status)===1);
  const activeCodes=new Set([...jobStates].filter(([,state])=>!state.closed).map(([code])=>code));
  const unknown=activeJobs.filter(j=>!allowed.has(displayText(j.code))).map(j=>({feishuJobCode:displayText(j.code),jobId:displayText(j.id),name:displayText(j.title?.zh_cn ?? j.title ?? j.name?.zh_cn ?? j.name)}));
  store.setSetting('discoveredJobs',unknown);
  const baseRecordCount=records.length;
  const pair=(code,id)=>JSON.stringify([code,id]);
  const knownIds=new Set(records.map(r=>pair(displayText(r.fields?.['职位编号']),displayText(r.fields?.['投递编号']))));
  const configured=config.jobs.filter(j=>activeCodes.has(j.feishuJobCode));
  const listings=await mapLimit(configured,3,async job=>{
    try{
      const jobId=jobStates.get(job.feishuJobCode).id;
      const ids=await readLivePages(`/hire/v1/applications?job_id=${encodeURIComponent(jobId)}&active_status=1`,token,{pageSize:20,maxPages:100});
      const idsByJob=ids.map(x=>displayText(typeof x==='object'?x?.id??x?.application_id:x));
      if(idsByJob.some(id=>!id))throw new Error('application_list_identity_missing');
      return {job,jobId,ids:idsByJob};
    }catch(e){applicationGaps.add(job.feishuJobCode);discoveryErrors[job.businessCode]=e.message;return {job,ids:[]};}
  });
  const missing=[];
  for(const entry of listings)for(const id of entry.ids){
    const key=pair(entry.job.feishuJobCode,id);
    if(!knownIds.has(key)){knownIds.add(key);missing.push({id,job:entry.job,jobId:entry.jobId});}
  }
  for(const old of store.candidateStates())if(old.feishuJobCode && activeCodes.has(old.feishuJobCode) && !knownIds.has(pair(old.feishuJobCode,old.applicationId))){
    knownIds.add(pair(old.feishuJobCode,old.applicationId));missing.push({id:old.applicationId,job:allowed.get(old.feishuJobCode),jobId:jobStates.get(old.feishuJobCode).id,old});
  }
  const supplements=await mapLimit(missing,4,async item=>{
    try{
      const data=await readApi(`${baseUrl}/hire/v1/applications/${encodeURIComponent(item.id)}`),app=data.application??data;
      if(String(app.id)!==item.id||!app.job_id||String(app.job_id)!==String(item.jobId))throw new Error('application_job_mismatch');
      let name=item.old?.candidateName;
      if(!name){const td=await readApi(`${baseUrl}/hire/v1/talents/${encodeURIComponent(app.talent_id)}`);const talent=td.talent??td;name=displayText(talent.basic_info?.name??talent.name);}
      if(!name)throw new Error('candidate_name_unavailable');
      return {fields:{'职位编号':item.job.feishuJobCode,'职位名称':item.job.jobName??'','投递编号':item.id,'职位 ID':app.job_id,'人才 ID':app.talent_id,'候选人':name,'当前阶段':displayText(app.stage?.zh_name??app.stage?.name?.zh_cn??app.stage?.name),'投递日期':app.create_time,'投递是否终止':'否',_monitor_origin:'hire'}};
    }catch(e){applicationGaps.add(item.job.feishuJobCode);discoveryErrors[`application:${item.id}`]=e.message;return null;}
  });
  records.push(...supplements.filter(Boolean));
  const indexed=records.map(r=>({record:r,row:normalizeRecord(r,allowed,at,config.calendar,overrides)})).filter(x=>x.row && activeCodes.has(x.row.feishuJobCode));
  const applicationErrors={},inactive=new Set(),liveRecords=[];
  const read=await mapLimit(indexed,4,async({record,row})=>{
    try{
      const data=await readApi(`${baseUrl}/hire/v1/applications/${encodeURIComponent(row.applicationId)}`);
      const app=data.application??data, jobId=jobStates.get(row.feishuJobCode).id;
      if(String(app.id)!==String(row.applicationId)||String(app.job_id)!==jobId||!app.stage || (row.jobId && row.jobId!==jobId) || !['1','2'].includes(String(app.active_status)))throw new Error('application_identity_or_state_incomplete');
      const stage=displayText(app.stage?.zh_name??app.stage?.name?.zh_cn??app.stage?.name??app.stage?.en_name);
      if(!stage)throw new Error('application_stage_missing');
      if(Number(app.active_status)!==1 || ['已终止','已入职'].includes(stage)){inactive.add(row.applicationId);return null;}
      const fields={...record.fields,'职位 ID':jobId,_hire_verified_at:new Date().toISOString(),'当前阶段':stage,'投递是否终止':'否',_monitor_stage_id:app.stage?.id??'',_monitor_index_stage:row.stage,_monitor_modified_at:app.modify_time??null};
      if(['已终止','已入职'].includes(displayText(fields['行动状态'])))fields['行动状态']='';
      const entries=(app.stage_time_list??[]).filter(x=>String(x.stage_id)===String(app.stage?.id)).map(x=>parseFeishuDate(x.enter_time)).filter(Boolean).sort((a,b)=>b-a);
      if(entries.length)fields['阶段进入时间']=entries[0].toISOString();else fields['阶段进入时间']=null;
      if(stage!==row.stage)fields['面评完成时间']=null;
      return {...record,fields,sourceFreshness:{source:'feishu-hire',hireVerifiedAt:fields._hire_verified_at,reportReadAt,reportSyncedAt:null,auxiliarySource:record.record_id?'report':'none'}};
    }catch(e){applicationGaps.add(row.feishuJobCode);applicationErrors[row.applicationId]=e.message;return null;}
  });
  liveRecords.push(...read.filter(Boolean));
  const rows=liveRecords.map(r=>({...normalizeRecord(r,allowed,at,config.calendar,overrides),stageId:displayText(r.fields?._monitor_stage_id),indexStage:r.fields?._monitor_origin==='hire'?'':displayText(r.fields?._monitor_index_stage),origin:r.fields?._monitor_origin??'index',sourceFreshness:r.sourceFreshness,liveModifiedAt:parseFeishuDate(r.fields?._monitor_modified_at)?.toISOString()??null})).filter(r=>r.applicationId && !r.terminated && !r.hired);
  const byApp={items:{},errors:{}};
  const priorInterviewApps=new Set(store.tasks().filter(t=>t.kind==='recruitment' && ['evaluation_overdue','interview_reminder'].includes(t.source?.rule) && ['open','waiting'].includes(t.status)).map(t=>t.source?.applicationId));
  await mapLimit(rows.filter(r=>['初面','二面','终面'].includes(r.stage)||priorInterviewApps.has(r.applicationId)),4,async row=>{
    try {
      const interviews=await readLivePages(`/hire/v1/applications/${encodeURIComponent(row.applicationId)}/interviews`,token,{pageSize:20,maxPages:30});
      if(interviews.some(i=>!i?.id || (i.interview_record_list!=null && (!Array.isArray(i.interview_record_list) || i.interview_record_list.some(r=>!r || typeof r!=='object')))))throw new Error('interview_identity_or_records_invalid');
      byApp.items[row.applicationId]=interviews;
    }catch(e){interviewGaps.add(row.feishuJobCode);byApp.errors[row.applicationId]=e.message;}
  });
  await mapLimit(rows,4,async row=>{
    const latest=latestEndedInterview(byApp.items[row.applicationId],at);
    if(latest)latest._monitorConclusion=await interviewConclusion(latest,p=>readApi(baseUrl+p));
  });
  const completionTimes={},previousSnapshots=Object.fromEntries(rows.map(row=>[row.applicationId,store.snapshot(row.applicationId)]));
  for(const row of rows){
    const previous=previousSnapshots[row.applicationId],times={};
    for(const interview of byApp.items[row.applicationId]??[]){
      const end=parseFeishuDate(interview.actual_end_time??interview.end_time),list=interview.interview_record_list??[];
      if(!end || end>at || !list.length || !list.every(r=>String(r.commit_status)==='1'))continue;
      const indexed=parseFeishuDate(row.evaluationCompletedAt);
      const since=previous?.completionTimes?.[interview.id] ?? (indexed && indexed>=end && indexed<=at?indexed.toISOString():at.toISOString());
      interview._monitorCompletedAt=since;times[interview.id]=since;
    }
    completionTimes[row.applicationId]=times;
  }
  function reportAttendanceMatches(row,interviewId){
    if(row.origin==='hire'||row.indexStage!==row.stage||!interviewId)return false;
    // The Base field has no interview ID. Never attribute it when a round has multiple schedules.
    const current=(byApp.items[row.applicationId]??[]).filter(i=>displayText(i.stage?.name?.zh_cn??i.stage?.zh_name??i.stage??i.stage_id)===row.stage);
    return current.length===1 && String(current[0].id)===String(interviewId);
  }
  const result=buildMonitorResult({records:liveRecords,interviewsByApplication:byApp,previousState:null,config:{...config,jobs:config.jobs.filter(j=>activeCodes.has(j.feishuJobCode))},now:at,calendarOverrides:overrides,recordNotifications:false});
  const uncertain=[],uncertainApps=new Set();
  for(const row of rows)for(const interview of byApp.items[row.applicationId]??[]){
    const end=parseFeishuDate(interview.actual_end_time??interview.end_time);
    if(!end || end>at)continue;
    if(!(interview.interview_record_list??[]).length)uncertainApps.add(row.applicationId);
    for(const record of interview.interview_record_list??[]){
      if(!interview.id||!record.id||!['0','1','2'].includes(String(record.commit_status??''))){uncertainApps.add(row.applicationId);uncertain.push({businessCode:row.businessCode,candidateName:row.candidateName,reason:'面试或面评记录缺少稳定 ID 或提交状态，需核实'});}
      else if(String(record.commit_status)!=='1'&&!record.interviewer?.id){uncertainApps.add(row.applicationId);uncertain.push({businessCode:row.businessCode,candidateName:row.candidateName,reason:'面评提交人身份缺失，暂不自动催办'});}
    }
  }
  for(const task of store.tasks().filter(t=>t.kind==='recruitment'&&t.source?.rule==='evaluation_overdue'&&['open','waiting'].includes(t.status))){
    const interviews=byApp.items[task.source.applicationId];if(!interviews)continue;
    const interview=interviews.find(i=>String(i.id)===String(task.source.interviewId));
    if(interview && !(interview.interview_record_list??[]).some(r=>String(r.id)===String(task.source.recordId)))uncertainApps.add(task.source.applicationId);
  }
  const legacy=JSON.parse(await fs.readFile(monitorPaths.legacyLatest,'utf8').catch(()=>'{}'));
  if(Array.isArray(legacy.incidents) && Math.abs(at.getTime()-Date.parse(legacy.generatedAt))<=15*60*1000){
    const sig=i=>[i.businessCode,i.applicationId,i.rule,i.interviewId??'',i.recordId??''].join(':');
    const oldSet=new Set(legacy.incidents.map(sig)),newSet=new Set(result.incidents.map(sig));
    const comparison={at:at.toISOString(),legacyAt:legacy.generatedAt,legacyCount:oldSet.size,currentCount:newSet.size,missing:[...oldSet].filter(k=>!newSet.has(k)),extra:[...newSet].filter(k=>!oldSet.has(k))};
    store.setSetting('comparison',comparison);
    const history=store.setting('comparisonHistory',[]).filter(row=>row.legacyAt.slice(0,10)!==legacy.generatedAt.slice(0,10));
    store.setSetting('comparisonHistory',[...history,comparison].slice(-14));
  }
  const first=!store.state('recruitment')?.last_success;
  const observed=new Set(), created=[];
  const screeningBaseline=new Date(store.setting('shadowStartedAt')??at.toISOString());
  for(const row of rows){
    const old=store.candidateState(row.applicationId),hasInterviews=Object.hasOwn(byApp.items,row.applicationId),failure=byApp.errors[row.applicationId];
    const decision=hasInterviews ? monitoringConclusion(byApp.items[row.applicationId],row.stage,at) : ((row.stageId && old?.stageId===row.stageId && old?.monitorConclusion?.value==='reject') ? {...old.monitorConclusion, reason:'last_verified_interview_read_failed'} : {value:'unknown',reason:failure?'interview_read_failed':'not_checked'});
    const interviews=hasInterviews?byApp.items[row.applicationId].map(i=>({
      id:i.id,round:i.round??null,stage:displayText(i.stage?.name?.zh_cn??i.stage?.zh_name??i.stage),
      start:parseFeishuDate(i.begin_time)?.toISOString()??null,end:parseFeishuDate(i.actual_end_time??i.end_time)?.toISOString()??null,
      evaluations:(i.interview_record_list??[]).map(r=>({id:r.id,status:String(r.commit_status)==='1'?'submitted':['0','2'].includes(String(r.commit_status??''))?'pending':'unknown',interviewer:displayText(r.interviewer?.name?.zh_cn??r.interviewer?.name),role:!r.interviewer?.id||!creds.recipient?'unknown':r.interviewer.id===creds.recipient?'self':'other'}))
    })):(old?.interviews??[]);
    store.saveCandidateState(row.applicationId,{applicationId:row.applicationId,jobId:row.jobId,businessCode:row.businessCode,feishuJobCode:row.feishuJobCode,candidateName:row.candidateName,jobName:row.jobName,stage:row.stage,stageId:row.stageId,active:true,indexStage:row.indexStage,origin:row.origin,liveModifiedAt:row.liveModifiedAt,sourceFreshness:row.sourceFreshness,notificationInterviewFingerprint:JSON.stringify((byApp.items[row.applicationId]??[]).map(i=>[String(i.id),i.begin_time,i.end_time,(i.interview_record_list??[]).map(r=>[String(r.id),String(r.commit_status)])]).sort()),excludedScreening:longTermScreening(row,screeningBaseline,config.calendar,overrides),sourceUrl:row.origin==='hire'?null:config.tableUrl,monitorConclusion:{...decision,verifiedAt:hasInterviews?at.toISOString():old?.monitorConclusion?.verifiedAt??null},interviews},
      {liveVerifiedAt:at.toISOString(),interviewVerifiedAt:hasInterviews?at.toISOString():old?.interviewVerifiedAt??null,status:failure?'partial':'ok',error:failure??null});
  }
  for(const [id,error] of Object.entries(applicationErrors)){
    const old=store.candidateState(id);if(old && !rows.some(r=>r.applicationId===id && r.jobId===old.jobId))store.saveCandidateState(id,old,{liveVerifiedAt:old.liveVerifiedAt,interviewVerifiedAt:old.interviewVerifiedAt,status:'error',error});
  }
  for(const id of inactive){const old=store.candidateState(id);if(old)store.saveCandidateState(id,{...old,active:false},{liveVerifiedAt:at.toISOString(),interviewVerifiedAt:old.interviewVerifiedAt,status:'ok'});}
  const monitoredRows=rows.filter(row=>store.candidateState(row.applicationId)?.monitorConclusion?.value!=='reject');
  for(const pending of pendingRecruitmentTasks(monitoredRows,byApp,at,config.calendar,overrides,screeningBaseline,{...config.monitorPolicy,selfOpenId:creds.recipient})){
    const {row,rule,interviewId,recordId,interviewerId,interviewerRole,label,details,overdue,remindAt,review}=pending;
    if(rule==='waiting_schedule')migrateLegacyWaitingTask(store,row);
    const k=key(row,rule,interviewId,recordId);observed.add(k);
    const t=store.upsertTask({sourceKey:k,kind:'recruitment',status:review?'pending':'open',title:`${label}｜${row.businessCode} ${row.candidateName}`,subject:row.candidateName,remindAt:remindAt??(overdue?at.toISOString():null),details,source:source(row,config,{interviewId,recordId,interviewerId,interviewerRole,rule})},{baseline:review?false:first});
    if(t.created)created.push(t.task.id);
  }
  for(const incident of result.incidents){
    if(['evaluation_overdue','progression_stalled'].includes(incident.rule))continue;
    if(incident.rule==='arrival_anomaly'&&!explicitNoShow(incident.arrivalStatus))continue;
    const row=rows.find(r=>r.applicationId===incident.applicationId && r.businessCode===incident.businessCode);
    if(!row || store.candidateState(row.applicationId)?.monitorConclusion?.value==='reject')continue;
    if(incident.rule==='arrival_anomaly' && !reportAttendanceMatches(row,incident.interviewId))continue;
    if(incident.rule==='waiting_schedule'){
      const prior=latestEndedInterview(byApp.items[row.applicationId],at);
      if(prior && prior._monitorConclusion!=='pass')continue;
    }
    const k=key(row,incident.rule,incident.interviewId,incident.recordId);observed.add(k);
    const label={evaluation_overdue:'面评待提交',waiting_schedule:'待约面',progression_stalled:'面评已完成，待推进',arrival_anomaly:'报表标记未到场'}[incident.rule]??'招聘跟进';
    const t=store.upsertTask({sourceKey:k,kind:'recruitment',title:`${label}｜${row.businessCode} ${row.candidateName}`,subject:row.candidateName,remindAt:at.toISOString(),details:`${row.stage}｜${incident.interviewerName??''}`,source:source(row,config,{interviewId:incident.interviewId,recordId:incident.recordId,rule:incident.rule,...(incident.rule==='arrival_anomaly'?{arrivalStatus:incident.arrivalStatus}:{} )})},{baseline:first});
    if(t.created)created.push(t.task.id);
  }
  for(const row of monitoredRows){
    const previous=previousSnapshots[row.applicationId];
    const interviewTimes=Object.fromEntries((byApp.items[row.applicationId]??[]).map(i=>[i.id,{start:parseFeishuDate(i.begin_time)?.toISOString()??null,end:parseFeishuDate(i.end_time)?.toISOString()??null}]));
    const current={stage:row.stage,evaluationCompletedAt:row.evaluationCompletedAt,actionStatus:row.actionStatus,jobCode:row.businessCode,interviews:interviewTimes,completionTimes:completionTimes[row.applicationId]};
    recordRecruitmentStage(store,row,previous,current);
    if(previous && Object.hasOwn(byApp.items,row.applicationId) && !byApp.errors[row.applicationId]){
      for(const [interviewId,before] of Object.entries(previous.interviews??{})){
        const after=interviewTimes[interviewId];
        if(before.start && Date.parse(before.start)>at.getTime() && (!after || after.start!==before.start)){
          const k=key(row,'interview_change',interviewId,after?.start??'removed');observed.add(k);
          const t=store.upsertTask({sourceKey:k,kind:'recruitment',title:`${after?'面试时间变更':'面试安排移除'}｜${row.businessCode} ${row.candidateName}`,subject:row.candidateName,remindAt:at.toISOString(),details:after?`${before.start} → ${after.start}`:`原定 ${before.start}`,source:source(row,config,{interviewId,rule:'interview_change'})});
          if(t.created)created.push(t.task.id);
        }
      }
    }
    if(Object.hasOwn(byApp.items,row.applicationId) && !byApp.errors[row.applicationId])store.saveSnapshot(row.applicationId,current);
    else if(!byApp.errors[row.applicationId])store.saveSnapshot(row.applicationId,{...current,interviews:previous?.interviews??{}});
    for(const interview of byApp.items[row.applicationId]??[]){
      const start=parseFeishuDate(interview.begin_time), end=parseFeishuDate(interview.actual_end_time??interview.end_time);
      if(start && start>at){
        const k=key(row,'interview_reminder',interview.id);observed.add(k);
        const remindAt=new Date(start.getTime()-(store.setting('meetingReminderMinutes',30)*60000)).toISOString();
        store.upsertTask({sourceKey:k,kind:'recruitment',title:`面试准备｜${row.businessCode} ${row.candidateName}`,subject:row.candidateName,dueAt:start.toISOString(),remindAt,details:`${row.stage}｜${start.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}`,source:source(row,config,{interviewId:interview.id,rule:'interview_reminder'})},{baseline:first});
      }
      if(end && end<=at){store.systemComplete(key(row,'interview_reminder',interview.id),'interview_ended');}
    }
  }
  // Resolve only rows with a healthy interview read. A temporary API failure cannot close their tasks.
  for(const task of store.tasks().filter(t=>t.kind==='recruitment' && t.source_key && !observed.has(t.source_key))){
    const appId=task.source?.applicationId;
    if(store.candidateState(appId)?.monitorConclusion?.value==='reject')continue;
    if(applicationErrors[appId]||byApp.errors[appId]||discoveryErrors[`application:${appId}`])continue;
    const interviewDependent=['evaluation_overdue','waiting_schedule','progression_stalled','conclusion_review','arrival_anomaly','interview_reminder'].includes(task.source?.rule);
    if(inactive.has(appId) && task.source?.jobId && store.candidateState(appId)?.jobId===task.source.jobId){store.systemComplete(task.source_key,'application_inactive_verified');continue;}
    const row=rows.find(r=>r.applicationId===task.source?.applicationId && r.businessCode===task.source?.businessCode);
    if(!row || (task.source?.jobId && task.source.jobId!==row.jobId))continue;
    if(interviewDependent && (!Object.hasOwn(byApp.items,appId) || uncertainApps.has(appId)))continue;
    if(task.source?.rule==='actionable_change'){
      store.systemComplete(task.source_key,'stage_change_is_history_not_action');
      continue;
    }
    if(task.source?.rule==='interview_change')continue;
    if(task.source?.rule==='arrival_anomaly' && (!reportAttendanceMatches(row,task.source.interviewId)||!['是','已到场','到场','已出席'].includes(row.arrivalStatus)))continue;
    if(task.source?.rule==='evaluation_overdue'){
      const interview=(byApp.items[appId]??[]).find(i=>String(i.id)===String(task.source?.interviewId));
      if(!interview && Object.hasOwn(previousSnapshots[appId]?.interviews??{},task.source?.interviewId??'')){
        store.systemComplete(task.source_key,'interview_removed_verified');continue;
      }
      const record=(interview?.interview_record_list??[]).find(r=>String(r.id)===String(task.source?.recordId));
      if(!record || String(record.commit_status)!=='1')continue;
    }
    if(['prescreen_pending','resume_review_pending'].includes(task.source?.rule) && longTermScreening(row,screeningBaseline,config.calendar,overrides)){
      store.systemExclude(task.source_key,'long_term_screening_stock');
      continue;
    }
    store.systemComplete(task.source_key,'source_state_changed');
  }
  const prescreenAge={within3:0,days4to7:0,days8to14:0,olderThan14:0,unknown:0};
  for(const row of rows.filter(r=>r.stage==='简历初筛')){
    const age=businessDaysElapsed(row.applicationDate,at,config.calendar,overrides);
    if(age==null)prescreenAge.unknown++;
    else if(age<=3)prescreenAge.within3++;
    else if(age<=7)prescreenAge.days4to7++;
    else if(age<=14)prescreenAge.days8to14++;
    else prescreenAge.olderThan14++;
  }
  const excludedScreening=rows.filter(r=>longTermScreening(r,screeningBaseline,config.calendar,overrides)).length;
  const hireVerifiedAt=new Date().toISOString();
  for(const row of rows)if(uncertainApps.has(row.applicationId))interviewGaps.add(row.feishuJobCode);
  const coverage=config.jobs.map(j=>{
    const jobCode=j.feishuJobCode, closed=jobStates.get(jobCode)?.closed===true;
    const applications=!applicationGaps.has(jobCode);
    const interviews=applications && !interviewGaps.has(jobCode);
    return {jobCode,businessCode:j.businessCode,jobName:j.jobName??'',applications,interviews,complete:applications&&interviews,closed};
  });
  const liveComplete=coverage.every(j=>j.complete);
  await saveLiveSnapshot(options.snapshotWorkspace??workspace,{verifiedAt:hireVerifiedAt,coverage,records:liveRecords,interviewsByApplication:byApp,reportReadAt,reportSyncedAt:null,reportError});
  return {hireVerifiedAt,liveComplete,coverage,reportReadAt,reportSyncedAt:null,reportError,recordCount:baseRecordCount,discoveredApplications:supplements.filter(Boolean).length,activeApplications:rows.length,activeJobs:activeJobs.length,unmappedJobs:unknown.length,discoveryErrors,applicationErrors,interviewErrors:byApp.errors,uncertainApplications:[...uncertainApps],dataIssues:[...visibleDataIssues(result.dataIssues),...uncertain],prescreenAge,excludedScreening,created:created.length,baseline:first,degraded:Boolean(reportError||!liveComplete)};
}

export async function preflightRecruitmentNotifications(store,tasks){
  if(!tasks.some(t=>t.kind==='recruitment'))return tasks;
  const c=await credentials(),token=await tenantToken(c);
  const checked=await verifyNotificationTasks(tasks,{request:p=>api(baseUrl+p,token),candidateState:id=>store.candidateState(id),complete:(t,reason)=>store.systemComplete(t.source_key,reason)});
  store.setSetting('last:notificationVerification',{checkedAt:checked.checkedAt,results:checked.results});
  return checked.tasks;
}
