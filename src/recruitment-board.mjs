export const STAGES = ['简历初筛', '初面', '二面', '终面', 'Offer沟通', '待入职'];
export function stageIndex(stage) {
  const s = String(stage || '').trim();
  if (/简历初筛|筛选|初筛/.test(s)) return 0;
  if (s === '初面' || s === '一面') return 1;
  if (s === '二面') return 2;
  if (s === '终面' || s === '三面') return 3;
  if (/offer/i.test(s)) return 4;
  if (/待入职/.test(s)) return 5;
  return -1;
}
export function candidateProgress(c, now = Date.now()) {
  if (c.sourceStatus !== 'ok' || !c.interviewVerifiedAt) return {label:'待核实', interview:null};
  const interviews = (c.interviews || []).filter(i => stageIndex(i.stage) === stageIndex(c.stage) && stageIndex(c.stage) >= 1 && stageIndex(c.stage) <= 3)
    .sort((a,b) => (Date.parse(b.start) || 0) - (Date.parse(a.start) || 0));
  if (!interviews.length) return {label:'尚无该环节面试记录',interview:null};
  const current = interviews[0];
  const start=Date.parse(current.start), end=Date.parse(current.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return {label:'时间待核实',interview:current};
  if (now < start) return {label:'待面试',interview:current};
  if (now < end) return {label:'面试中（按排期）',interview:current};
  if (!current.evaluations?.length || current.evaluations.some(e => e.status === 'unknown')) return {label:'面评状态待核实',interview:current};
  if (current.evaluations.some(e => e.status === 'pending')) return {label:'待面评（按排期）',interview:current};
  if (current.evaluations.every(e => e.status === 'submitted')) return {label:'面评已提交 · 下一步待核实',interview:current};
  return {label:'待核实',interview:current};
}
export function buildRecruitmentBoard(candidates, configuredJobs = []) {
  const jobs=new Map(), uncertain=[], unclassified=[], rejected=[];
  for (const c of candidates) {
    if (c.active !== true) continue;
    if (c.monitorConclusion?.value === 'reject') { rejected.push(c); continue; }
    if (c.sourceStatus === 'error' || !c.liveVerifiedAt) { uncertain.push(c); continue; }
    const index=stageIndex(c.stage);
    if (index < 0 || !c.applicationId || !c.businessCode || (!c.feishuJobCode && !c.jobId)) { unclassified.push(c); continue; }
    const key=c.feishuJobCode ? `code:${c.feishuJobCode}` : `id:${c.jobId}`;
    if (!jobs.has(key)) jobs.set(key,{key,code:c.businessCode,name:c.jobName||'',stages:STAGES.map(()=>[])});
    const job=jobs.get(key);
    if (!job.stages.some(group=>group.some(person=>person.applicationId===c.applicationId))) job.stages[index].push(c);
  }
  for (const c of configuredJobs) {
    if (!c.feishuJobCode || !c.businessCode) continue;
    const key = `code:${c.feishuJobCode}`;
    if (!jobs.has(key)) jobs.set(key,{key,code:c.businessCode,name:c.jobName||'',stages:STAGES.map(()=>[])});
  }
  return {jobs:[...jobs.values()].map(job=>({...job,furthest:job.stages.reduce((last,group,i)=>group.length?i:last,-1)})).sort((a,b)=>a.code.localeCompare(b.code,'zh-CN',{numeric:true})||a.key.localeCompare(b.key)),uncertain,unclassified,rejected};
}
export const intensity = count => count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 7 ? 3 : 4;

// Both cells share the same interpolated colour at their boundary.
export function pathStops(counts, index) {
  const alpha = count => [0.08, 0.12, 0.23, 0.36, 0.5][intensity(count)];
  const center = alpha(counts[index]);
  const previous = alpha(counts[index - 1] ?? counts[index]);
  const next = alpha(counts[index + 1] ?? counts[index]);
  return [(previous + center) / 2, center, (center + next) / 2];
}

export function recruitmentFreshness(status, now = Date.now()) {
  const summary = status?.summary?.recruitment;
  const verifiedAt = Date.parse(summary?.hireVerifiedAt);
  if (!Number.isFinite(verifiedAt)) return {complete:false,label:'尚未核验'};
  if (now - verifiedAt > 600000) return {complete:false,label:'快照已过期'};
  const source = status.sources?.find(s => s.source === 'recruitment');
  if (summary.liveComplete !== true || ['error','degraded'].includes(source?.status)) return {complete:false,label:'来源部分核验'};
  return {complete:true,label:'已完整核验'};
}
export function matrixCellDisplay(count, incomplete) {
  if (count > 0) return {kind:'count',text:String(count),label:String(count)+' 人'};
  return incomplete ? {kind:'unknown',text:'',label:'人数待核验'} : {kind:'zero',text:'0',label:'已核验无人'};
}
export function cellCoverage(status, job, stage, board, now=Date.now()) {
  const summary=status?.summary?.recruitment;
  const age=now-Date.parse(summary?.hireVerifiedAt);
  if (!Number.isFinite(age) || age<0 || age>600000 || status.sources?.some(s=>s.source==='recruitment' && s.status==='error')) return false;
  const unresolved=[...board.uncertain,...board.unclassified];
  if (unresolved.some(c=>!c.feishuJobCode || job.key==='code:'+c.feishuJobCode)) return false;
  if (!Array.isArray(summary.coverage)) return !unresolved.length && recruitmentFreshness(status,now).complete;
  const entry=summary.coverage.find(c=>job.key==='code:'+c.jobCode);
  return entry?.applications===true && (stage<1 || stage>3 || entry.interviews===true);
}
