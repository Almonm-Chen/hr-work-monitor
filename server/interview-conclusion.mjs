import { parseFeishuDate, displayText } from '../../hrdemo-feishu-mcp/src/recruiting-monitor.mjs';

export function latestEndedInterview(interviews,now){
  return [...(interviews??[])].filter(i=>{const end=parseFeishuDate(i.actual_end_time??i.end_time);return end && end<=now;})
    .sort((a,b)=>parseFeishuDate(b.actual_end_time??b.end_time)-parseFeishuDate(a.actual_end_time??a.end_time))[0]??null;
}
export function conclusionOf(data,id){
  const r=data?.interview_record??data;
  if(!r || String(r.id)!==String(id) || String(r.commit_status)!=='1')return 'unknown';
  const zh=v=>displayText(v?.zh_cn??v);
  const dims=(r.module_assessments??[]).flatMap(m=>zh(m.module_name)==='面试结论'?(m.dimension_assessments??[]):[])
    .filter(d=>zh(d.dimension_name)==='结论');
  if(dims.length!==1)return 'unknown';
  const name=zh(dims[0].dimension_option?.name);
  return name==='通过'?'pass':name==='不通过'?'reject':'unknown';
}
export async function interviewConclusion(interview,request){
  const records=interview?.interview_record_list;
  if(!Array.isArray(records)||!records.length||records.some(r=>!r.id||String(r.commit_status)!=='1'))return 'unknown';
  try{
    const values=await Promise.all(records.map(async r=>conclusionOf(await request(`/hire/v2/interview_records/${encodeURIComponent(r.id)}`),r.id)));
    return values.every(x=>x==='pass')?'pass':values.every(x=>x==='reject')?'reject':'unknown';
  }catch{return 'unknown';}
}

// A later schedule or a different current stage may indicate a new decision; do not hide it as a rejection.
export function monitoringConclusion(interviews, currentStage, now) {
  const ended=latestEndedInterview(interviews,now);
  if (!ended) return {value:'unknown',reason:'no_ended_interview'};
  const stage=displayText(ended.stage?.name?.zh_cn ?? ended.stage?.zh_name ?? ended.stage);
  if (!stage || !currentStage || stage!==currentStage) return {value:'unknown',reason:'stage_unverified_or_changed'};
  const end=parseFeishuDate(ended.actual_end_time??ended.end_time);
  const later=(interviews??[]).some(i=>{if(i===ended)return false;const start=parseFeishuDate(i.begin_time);return start && end && start>end;});
  if (later) return {value:'unknown',reason:'later_interview'};
  return {value:ended._monitorConclusion??'unknown',interviewId:String(ended.id??''),reason:'latest_current_stage'};
}
export function rejectedForMonitoring(candidate) { return candidate?.monitorConclusion?.value==='reject'; }
