export function recruitmentReminderHealth(task, source, summary, nowMs){
  const verified=Date.parse(summary?.hireVerifiedAt);
  const age=nowMs-verified;
  if(!['ok','degraded','running'].includes(source?.status)||!Number.isFinite(age)||age<0||age>=10*60000)return 'recruitment_not_fresh';
  const row=summary?.coverage?.find(c=>c.jobCode===task.source?.feishuJobCode &&
    (!task.source?.businessCode||c.businessCode===task.source.businessCode));
  if(!row || row.closed || !row.applications)return 'recruitment_job_unverified';
  // Interviews, evaluations, scheduling and all other non-screening actions require interview coverage.
  if(!['prescreen_pending','resume_review_pending'].includes(task.source?.rule)&&!row.interviews)return 'recruitment_interviews_unverified';
  if((summary.uncertainApplications??[]).includes(task.source?.applicationId))return 'recruitment_unverified';
  return null;
}
