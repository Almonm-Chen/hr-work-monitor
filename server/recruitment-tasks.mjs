import { businessDaysElapsed, DEFAULT_STAGE_SLA, displayText, parseFeishuDate } from '../../hrdemo-feishu-mcp/src/recruiting-monitor.mjs';
import { latestEndedInterview } from './interview-conclusion.mjs';

const interviewStages=new Set(['初面','二面','终面']);
const stageOf=i=>displayText(i?.stage?.name?.zh_cn ?? i?.stage?.zh_name ?? i?.stage ?? i?.stage_id);
const recordsOf=i=>Array.isArray(i?.interview_record_list)?i.interview_record_list:[];
export const SCREENING_WINDOW_BUSINESS_DAYS=7;
export function longTermScreening(row,at,calendar={},overrides={}){
  if(!['简历初筛','简历评估'].includes(row.stage))return false;
  const entered=parseFeishuDate(row.stageEnteredAt);
  if(entered && entered>at)return false;
  const age=businessDaysElapsed(row.applicationDate,at,calendar,overrides);
  return age!=null && age>SCREENING_WINDOW_BUSINESS_DAYS;
}

// Describe every current action. The legacy incident rules decide when it becomes a reminder.
export function pendingRecruitmentTasks(rows,interviewsByApplication,at,calendar={},overrides={},screeningBaseline=at,policy={}){
  const tasks=[];
  for(const row of rows){
    if(row.stage==='简历初筛' || row.stage==='简历评估'){
      if(longTermScreening(row,screeningBaseline,calendar,overrides))continue;
      tasks.push({row,rule:row.stage==='简历初筛'?'prescreen_pending':'resume_review_pending',label:row.stage==='简历初筛'?'待初筛':'待简历评估',details:`${row.stage}｜进入阶段 ${row.elapsedBusinessDays??'未知'} 个工作日`,overdue:row.elapsedBusinessDays!=null && row.elapsedBusinessDays>(DEFAULT_STAGE_SLA[row.stage]??2)});
      continue;
    }
    if(!interviewStages.has(row.stage) || interviewsByApplication.errors[row.applicationId])continue;
    const current=(interviewsByApplication.items[row.applicationId]??[]).filter(i=>stageOf(i)===row.stage);
    if(!current.length){
      const prior=latestEndedInterview(interviewsByApplication.items[row.applicationId],at);
      if(prior && prior._monitorConclusion!=='pass'){
        if(prior._monitorConclusion!=='reject')tasks.push({row,rule:'conclusion_review',interviewId:prior.id,label:'面评结论待核实',details:'上一轮面评结论缺失、读取失败或意见不一致，暂不催约面',review:true});
        continue;
      }
      tasks.push({row,rule:'waiting_schedule',label:'待约面',details:`${row.stage}｜进入阶段 ${row.elapsedBusinessDays??'未知'} 个工作日`});
      continue;
    }
    const ended=current.filter(i=>{const end=parseFeishuDate(i.actual_end_time??i.end_time);return end && end<=at;});
    const future=current.some(i=>{const start=parseFeishuDate(i.begin_time);return start && start>at;});
    for(const interview of ended){
      for(const record of recordsOf(interview).filter(r=>['0','2'].includes(String(r.commit_status??'')))){
        if(!interview.id || !record.id)continue;
        const end=parseFeishuDate(interview.actual_end_time??interview.end_time);
        const interviewer=displayText(record.interviewer?.name?.zh_cn??record.interviewer?.name??'面试官');
        const interviewerId=displayText(record.interviewer?.id),role=!interviewerId||!policy.selfOpenId?'unknown':interviewerId===policy.selfOpenId?'self':'other';
        const label=role==='self'?'本人面评待提交':role==='other'?'跟进面试官面评':'面评提交人待核实';
        tasks.push({row,rule:'evaluation_overdue',interviewId:interview.id,recordId:record.id,interviewerId,interviewerRole:role,label,remindAt:role==='unknown'?null:new Date(end.getTime()+60*60000).toISOString(),details:`${row.stage}｜${interviewer}｜${role==='unknown'?'提交人待核实':`${interview.actual_end_time?'按实际结束':'按排期结束'}后一小时提醒`}`});
      }
    }
    const latest=[...ended].sort((a,b)=>(parseFeishuDate(b.end_time)?.getTime()??0)-(parseFeishuDate(a.end_time)?.getTime()??0))[0];
    const allSubmitted=latest && recordsOf(latest).length>0 && recordsOf(latest).every(r=>String(r.commit_status??'')==='1');
    if(!future && allSubmitted && !['pass','reject'].includes(latest._monitorConclusion))tasks.push({row,rule:'conclusion_review',interviewId:latest.id,label:'面评结论待核实',details:'面评结论缺失、读取失败或意见不一致，暂不催约面',review:true});
    if(!future && allSubmitted && latest._monitorConclusion==='pass'){
      const days=businessDaysElapsed(latest._monitorCompletedAt,at,calendar,overrides);
      const label=row.stage==='终面'?'面评已完成，待推进':'待确认下一步／约面';
      const next=row.stage==='终面'?'确认后续处理':'确认是否继续及下一轮安排';
      tasks.push({row,rule:'progression_stalled',interviewId:latest.id,label,details:`${row.stage}面评已完成｜${next}｜面评完成后 ${days??'未知'} 个工作日`,overdue:days!=null && days>(policy.progressionBusinessDays??2)});
    }
  }
  return tasks;
}

export function notificationBody(tasks,port){
  const prescreen=new Map(),other=[];
  for(const task of tasks){
    if(task.source?.rule==='prescreen_pending' || task.source?.rule==='resume_review_pending'){
      const code=task.source.businessCode??'未映射岗位',rule=task.source.rule,k=`${code}:${rule}`;
      prescreen.set(k,{code,rule,count:(prescreen.get(k)?.count??0)+1});
    }else other.push(task);
  }
  const lines=[...prescreen.values()].map(g=>`• ${g.code} ${g.rule==='prescreen_pending'?'待初筛':'待简历评估'} ${g.count} 人`);
  lines.push(...other.map(t=>`• ${t.title}${t.details?`｜${t.details}`:''}`));
  return `【工作进展提醒】\n${lines.join('\n')}\n工作台（本机）：http://127.0.0.1:${port}`;
}

export function notificationBatch(tasks){
  const personal=tasks.filter(t=>t.kind!=='recruitment');
  if(personal.length)return personal.slice(0,15);
  const grouped=tasks.filter(t=>['prescreen_pending','resume_review_pending'].includes(t.source?.rule));
  const other=tasks.filter(t=>!['prescreen_pending','resume_review_pending'].includes(t.source?.rule));
  return [...grouped,...other.slice(0,15)];
}
