const explicitAbsent=new Set(['否','未到场','未出席','候选人未到场','爽约']);
export const explicitNoShow=value=>typeof value==='string' && explicitAbsent.has(value.trim());
export const visibleAttendanceTask=task=>task?.source?.rule!=='arrival_anomaly'||explicitNoShow(task.source.arrivalStatus);
export const visibleDataIssues=(issues=[])=>issues.filter(i=>i?.reason!=='已结束面试的到场状态为空');
export function visibleRecruitmentSummary(summary){
  return Array.isArray(summary?.dataIssues)?{...summary,dataIssues:visibleDataIssues(summary.dataIssues)}:summary;
}
