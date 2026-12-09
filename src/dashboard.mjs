const time = value => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const display = value => value && time(value) !== null ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '无记录';

export function todayGroups(tasks, now = Date.now()) {
  // Beijing has a fixed UTC+8 offset. Include the entire local day without changing task data.
  const end = (Math.floor((now + 8 * 3600000) / 86400000) + 1) * 86400000 - 8 * 3600000;
  const groups = [
    { key: 'due', label: '截止已过', items: [] },
    { key: 'waiting', label: '等待回复 · 已到时间或今天', items: [] },
    { key: 'reminded', label: '提醒时间已到', items: [] },
    { key: 'upcoming', label: '今天稍后', items: [] },
  ];
  for (const task of tasks) {
    if (!['open', 'waiting'].includes(task.status)) continue;
    const due = time(task.due_at), reminder = time(task.remind_at);
    if (!((due !== null && due < end) || (reminder !== null && reminder < end))) continue;
    let group = due !== null && due <= now ? groups[0] : task.status === 'waiting' ? groups[1] : reminder !== null && reminder <= now ? groups[2] : groups[3];
    group.items.push(task);
  }
  for (const group of groups) group.items.sort ( (a, b) => Math.min(time(a.remind_at) ?? Infinity, time(a.due_at) ?? Infinity) - Math.min(time(b.remind_at) ?? Infinity, time(b.due_at) ?? Infinity));
  return groups;
}

const tickText={
  task_not_monitorable:'任务已暂停或不再跟进',already_notified:'已有提醒记录',recruitment_disabled:'招聘通知未开启',
  recruitment_not_fresh:'没有可用的近期招聘核验',recruitment_job_unverified:'岗位投递覆盖待核验',recruitment_interviews_unverified:'岗位面试覆盖待核验',recruitment_unverified:'相关记录待核验',
  outside_work_hours:'不在工作时段',preflight_not_eligible:'发送前复核未通过',retry_backoff:'等待下次重试',
  reserved_batch_waiting:'已有一批在等待处理',no_due_tasks:'没有到点的待办',cycle_error:'本轮检查出错'
};
export function notificationTickLabel(tick) {
  if(!tick)return '尚未检查';
  const states={sent:'已发送',failed:'发送失败',skipped:'未发送',error:'检查失败'};
  const detail=tick.reasons?.map(r=>tickText[r]).filter(Boolean).join('、');
  return [states[tick.state]??'待核实',detail,display(tick.at)].filter(Boolean).join(' · ');
}

export function statusSummary(status, notifications = [], now = Date.now()) {
  if (!status) return ['招聘数据', '飞书消息', '提醒发送'].map(name => ({ name, label: '读取中', detail: '尚未取得运行状态', level: 'unknown' }));
  const find = name => status.sources?.find(s => s.source === name);
  const recruit = find('recruitment'), messages = find('messages'), channel = find('notifications');
  const verified = status.summary?.recruitment?.hireVerifiedAt ?? recruit?.last_success;
  const fresh = time(verified) !== null && now - time(verified) <= 600000;
  const recruitmentLabel = recruit?.status === 'error' || recruit?.status === 'degraded' ? '部分不可用' : !fresh ? '状态待核实' : recruit?.status === 'running' ? '检查中' : recruit?.status === 'ok' ? '已核验' : '状态待核实';
  const pilot = status.personalMessagePilot?.managed ? status.personalMessagePilot.chats?.find(c=>c.mode!=='paused') : null;
  const messageLabel = pilot ? (pilot.tick?.state==='error'?'试点读取异常':pilot.tick?.state==='stale'?'试点续读待确认':pilot.mode==='review'?'单会话待确认':'单会话只读') : status.runtimeMode === 'recovery' ? '读取暂停' : messages?.status === 'error' || messages?.status === 'degraded' ? '读取异常' : messages?.status === 'not_configured' ? '未配置' : messages?.status === 'ok' ? '读取正常' : messages?.status === 'running' ? '检查中' : '状态待核实';
  const send = status.notificationStatus;
  const last = send ? send.lastDelivery : notifications[0];
  const result = last ? (last.status === 'sent' ? '最近记录：已发送' : last.status === 'error' || last.status === 'failed' ? '最近记录：发送失败' : `最近记录：${last.status}`) + ` ${display(last.at)}` : '暂无发送记录';
  const failed = last?.status === 'error' || last?.status === 'failed';
  const cycleError = send ? send.lastTick?.state==='error' : channel?.status==='error';
  const sendLabel = cycleError ? (send?'本轮检查异常':'发送异常') : failed ? '最近发送失败' : last?.status==='sent' ? '最近发送成功' : '暂无发送结果';
  return [
    { name:'招聘数据', label: recruitmentLabel, detail:`接口核验：${display(verified)}${status.summary?.recruitment?.dataIssues?.length ? ` · ${status.summary.recruitment.dataIssues.length} 项待核实` : ''}`, level: recruitmentLabel === '已核验' ? 'good' : 'attention' },
    { name:'飞书消息', label: messageLabel, detail:`最近成功：${display(pilot ? (pilot.tick?.state==='ok'?pilot.tick.at:null) : messages?.last_success)}`, level: messageLabel === '读取正常' ? 'good' : 'attention' },
    { name:'提醒发送', label: sendLabel, detail:`招聘通知开关${status.mode === 'live' ? '开启' : '关闭'} · ${result}`, level: cycleError || failed ? 'attention' : last?.status==='sent' ? 'good' : 'unknown' },
  ];
}

export function queueView(tasks, filter = 'all', now = Date.now()) {
  const start = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
  const isToday = t => [t.remind_at, t.due_at].some(v => { const n = time(v); return n !== null && n >= start && n < start + 86400000; });
  const counts = { all: tasks.length, today: tasks.filter(isToday).length, earlier: tasks.filter(t => !isToday(t)).length, waiting: tasks.filter(t => t.status === 'waiting').length };
  const items = tasks.filter(t => filter === 'all' || (filter === 'today' && isToday(t)) || (filter === 'earlier' && !isToday(t)) || (filter === 'waiting' && t.status === 'waiting'));
  return { counts, items, sections: [{key:'today',label:'今天安排',items:items.filter(isToday)}, {key:'earlier',label:'之前的提醒',items:items.filter(t => !isToday(t))}] };
}
