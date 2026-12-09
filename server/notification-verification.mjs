import { parallel } from '../../hrdemo-feishu-mcp/src/recruitment-live-source.mjs';
import { latestEndedInterview, interviewConclusion, monitoringConclusion } from './interview-conclusion.mjs';

// Read-only preflight; only confirmed completion can close a local task.
export async function verifyNotificationTasks(tasks,{request,candidateState,complete=()=>{},now=()=>new Date().toISOString()}){
  const allowed=new Set(tasks.filter(t=>t.kind!=='recruitment').map(t=>t.id));const results=[];
  const groups=new Map();
  for(const t of tasks.filter(t=>t.kind==='recruitment')){const id=t.source?.applicationId;if(!id){results.push({id:t.id,status:'blocked',reason:'application_id_missing'});continue;}groups.set(id,[...(groups.get(id)??[]),t]);}
  await parallel([...groups],3,async([id,group])=>{
    try{
      const raw=await request(`/hire/v1/applications/${encodeURIComponent(id)}`),app=raw.application??raw;
      const old=candidateState(id);
      if(String(app.id)!==String(id)||!old||String(app.job_id)!==String(old.jobId)||app.active_status==null||!app.stage)throw new Error('application_identity_or_state_incomplete');
      if(Number(app.active_status)!==1){for(const t of group){complete(t,'application_inactive_verified_before_send');results.push({id:t.id,status:'completed',verifiedAt:now()});}return;}
      if(!old.stageId||String(app.stage.id)!==String(old.stageId))throw new Error('stage_changed_recollect_before_send');
      const needsInterview=group.some(t=>!['prescreen_pending','resume_review_pending'].includes(t.source?.rule));
      const interviews=needsInterview?await request(`/hire/v1/applications/${encodeURIComponent(id)}/interviews?page_size=20`):null;
      if(interviews&&(!Array.isArray(interviews.items)||interviews.has_more))throw new Error('interview_preflight_incomplete');
      if(interviews){
        const latest=latestEndedInterview(interviews.items,new Date(now()));
        if(latest){
          const stage=app.stage?.zh_name??app.stage?.name?.zh_cn??app.stage?.name;
          const preliminary=monitoringConclusion(interviews.items,stage,new Date(now()));
          if(preliminary.reason==='latest_current_stage'){
            latest._monitorConclusion=await interviewConclusion(latest,request);
            if(monitoringConclusion(interviews.items,stage,new Date(now())).value==='reject'){
              for(const t of group)results.push({id:t.id,status:'blocked',reason:'interview_rejected_stop_monitoring'});
              return;
            }
          }
        }
      }
      for(const t of group){
        const rule=t.source?.rule;const interview=interviews?.items.find(i=>String(i.id)===String(t.source?.interviewId));
        if(rule==='evaluation_overdue'){
          const record=interview?.interview_record_list?.find(r=>String(r.id)===String(t.source?.recordId));
          if(record&&String(record.commit_status)==='1'){complete(t,'evaluation_submitted_verified_before_send');results.push({id:t.id,status:'completed',verifiedAt:now()});continue;}
          if(!record||!['0','2'].includes(String(record.commit_status))){results.push({id:t.id,status:'blocked',reason:'evaluation_state_unknown'});continue;}
        }else if(rule==='interview_reminder'){
          const start=Number(interview?.begin_time);const time=Number.isFinite(start)?start*(start<1e12?1000:1):Date.parse(interview?.begin_time);
          if(!interview||!Number.isFinite(time)||time<=Date.parse(now())||Math.abs(time-Date.parse(t.due_at))>1000){results.push({id:t.id,status:'blocked',reason:'interview_changed_or_ended'});continue;}
        }else if(!['prescreen_pending','resume_review_pending'].includes(rule)){
          // Re-run task derivation for waiting/progression/removal alerts.
          if(!interviews){results.push({id:t.id,status:'blocked',reason:'interviews_not_verified'});continue;}
          if(['waiting_schedule','progression_stalled'].includes(rule)){
            const latest=latestEndedInterview(interviews.items,new Date(now()));
            if(latest){
              const outcome=await interviewConclusion(latest,request);
              if(outcome==='reject'){complete(t,'interview_conclusion_rejected_verified_before_send');results.push({id:t.id,status:'completed',verifiedAt:now()});continue;}
              if(outcome!=='pass'){results.push({id:t.id,status:'blocked',reason:'interview_conclusion_unknown'});continue;}
            }else if(rule==='progression_stalled'){results.push({id:t.id,status:'blocked',reason:'interview_conclusion_unknown'});continue;}
          }
          const fingerprint=JSON.stringify(interviews.items.map(i=>[String(i.id),i.begin_time,i.end_time,(i.interview_record_list??[]).map(r=>[String(r.id),String(r.commit_status)])]).sort());
          if(old.notificationInterviewFingerprint!==fingerprint){results.push({id:t.id,status:'blocked',reason:'interviews_changed_recollect_before_send'});continue;}
        }
        allowed.add(t.id);results.push({id:t.id,status:'verified',verifiedAt:now(),source:'feishu-hire'});
      }
    }catch(e){for(const t of group)results.push({id:t.id,status:'blocked',reason:e.message});}
  });
  return {tasks:tasks.filter(t=>allowed.has(t.id)),results,checkedAt:now()};
}
