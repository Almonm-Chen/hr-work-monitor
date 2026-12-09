import { createHash } from 'node:crypto';

function day(value){
  const at=new Date(value);if(!Number.isFinite(at.getTime()))return '';
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
}
export function notifiedByLegacy(task,fallback,state,at){
  const today=day(at);
  if(task.kind!=='recruitment'||!today||day(fallback?.at)!==today)return false;
  const rule=task.source?.rule;
  if(['prescreen_pending','resume_review_pending'].includes(rule))return Boolean(task.created_at && Date.parse(task.created_at)<=Date.parse(fallback.at));
  if(!['waiting_schedule','evaluation_overdue','progression_stalled','arrival_anomaly'].includes(rule))return false;
  const job=task.source?.feishuJobCode??task.source_key?.split(':')[1];
  const parts=[job,task.source?.applicationId,rule,task.source?.interviewId,task.source?.recordId].map(x=>String(x??''));
  if(!parts[0]||!parts[1])return false;
  const key=createHash('sha256').update(parts.join('\0')).digest('hex');
  return state?.incidents?.[key]?.lastNotifiedWorkDate===today;
}
