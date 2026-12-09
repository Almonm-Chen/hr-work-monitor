export function isPausedRecruitment(item, pausedJobs = []) {
  if (!item || (item.kind && item.kind !== 'recruitment')) return false;
  const data = item.source ?? item;
  return pausedJobs.some(p => (p.feishuJobCode && data.feishuJobCode === p.feishuJobCode) || (p.businessCode && data.businessCode === p.businessCode));
}
