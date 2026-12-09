import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import './settings.css';
import './workbench-ui.css';
import './editorial.css';
import { Sheet, Glyph, Masthead, useWorkspaceSpotlight } from './WorkspaceUI.jsx';
import { requestWithSession } from './session-api.mjs';
import RecruitmentBoard from './RecruitmentBoard.jsx';
import { todayGroups, statusSummary, queueView, notificationTickLabel } from './dashboard.mjs';

const TABS = ['今天', '招聘进展', '等待回复', '待确认', '全部任务', '来源与运行状态'];
const PAGE_COPY = {'今天':['今日工作','TODAY'], '招聘进展':['招聘进展','PIPELINE'], '等待回复':['等待回复','FOLLOW-UPS'], '待确认':['待确认','INBOX'], '全部任务':['全部任务','ALL TASKS'], '来源与运行状态':['运行与设置','SYSTEM']};
const KIND = { recruitment:'招聘', message:'消息', wechat:'微信', manual:'手动' };
const fmt = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '未设置';
const newDraft = () => ({ title: '', subject: '', dueAt: '', remindAt: '', details: '', kind: 'manual' });
const defaultPolicy = { waitingScheduleBusinessDays: 2, progressionBusinessDays: 2, evaluationSla: { 初面: 1, 二面: 2, 终面: 2 } };

function App() {
  const spotlightRef=useWorkspaceSpotlight();
  const [tab, setTab] = useState(TABS[0]);
  const [token, setToken] = useState('');
  const [tasks, setTasks] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [status, setStatus] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [messages, setMessages] = useState([]);
  const [availableChats, setAvailableChats] = useState([]);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(newDraft());
  const [composer, setComposer] = useState(false);
  const [savingTask, setSavingTask] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [taskEdit, setTaskEdit] = useState(null);
  const [todayFilter, setTodayFilter] = useState('all');
  const [loaded, setLoaded] = useState(false);
  const [chats, setChats] = useState([]);
  const chatsDirty = useRef(false);
  const settingsDirty = useRef(false);
  const [saved, setSaved] = useState('');
  const [reminder, setReminder] = useState(30);
  const [repeatHours, setRepeatHours] = useState(24);
  const [policy, setPolicy] = useState(defaultPolicy);

  async function api(url, method = 'GET', data) {
    const response = await requestWithSession(url, method, data, token, setToken);
    const value = await response.json();
    if (!response.ok) throw Error(value.error || '请求失败');
    return value;
  }
  async function refresh() {
    try {
      const [t, s, n, m, c] = await Promise.all(['/api/tasks', '/api/status', '/api/notifications', '/api/messages', '/api/candidates'].map(url => api(url)));
      setTasks(t.tasks); setStatus(s); setNotifications(n.notifications); setMessages(m.messages); setCandidates(c.candidates); setLoaded(true);
      if (!chatsDirty.current) setChats(s.chats);
      if (!settingsDirty.current) {
        setReminder(s.meetingReminderMinutes); setRepeatHours(s.repeatHours);
        setPolicy({ ...defaultPolicy, ...s.monitorPolicy, evaluationSla: { ...defaultPolicy.evaluationSla, ...s.monitorPolicy?.evaluationSla } });
      }
      setError('');
    } catch (e) { setError(e.message); }
  }
  useEffect(() => { fetch('/api/bootstrap').then(r => r.json()).then(x => setToken(x.token)).catch(e => setError(e.message)); }, []);
  useEffect(() => { if (!token) return; refresh(); const id = setInterval(refresh, 30000); return () => clearInterval(id); }, [token]);
  async function mutate(url, data) { try { await api(url, 'POST', data); await refresh(); return true; } catch (e) { setError(e.message); return false; } }
  async function loadChats() { try { setAvailableChats((await api('/api/available-chats')).chats); } catch (e) { setError(`会话读取失败：${e.message}`); } }
  function taskStatus(t) { return t.due_at && Date.parse(t.due_at) < Date.now() && ['open', 'waiting'].includes(t.status) ? '已到期' : ({ completed: '已完成', cancelled: '已取消', waiting: '等待回复', pending: '待确认', open: '进行中' }[t.status] || t.status); }
  function visible(t) {
    if (tab === '招聘进展') return t.kind === 'recruitment' && !['completed','cancelled'].includes(t.status);
    if (tab === '等待回复') return t.status === 'waiting';
    if (tab === '待确认') return t.status === 'pending';
    if (tab === '今天') return todayIds.has(t.id);
    return true;
  }
  const groups = todayGroups(tasks);
  const todayIds = new Set(groups.flatMap(g => g.items.map(t => t.id)));
  const shown = tasks.filter(visible);
  const { counts: queueCounts, items: queueItems, sections: queueSections } = queueView(shown, todayFilter);
  const health = statusSummary(status, notifications);
  const taskRow = t => <button type="button" key={t.id} className="task" onClick={() => { setSelected(t); setTaskEdit(null); setSaveError(''); }}><span className={'kind ' + t.kind}>{KIND[t.kind] || t.kind}</span><span className="taskBody"><strong>{t.title}</strong><small>{t.subject || '无对象'} · 提醒 {fmt(t.remind_at)} · 截止 {fmt(t.due_at)}</small></span><span className={'state ' + (taskStatus(t) === '已到期' ? 'late' : '')}>{taskStatus(t)}</span><span className="rowArrow" aria-hidden="true">›</span></button>;
  const counts = { 今天: todayIds.size, 招聘进展: tasks.filter(t => t.kind === 'recruitment' && !['completed','cancelled'].includes(t.status)).length, 等待回复: tasks.filter(t => t.status === 'waiting').length, 待确认: tasks.filter(t => t.status === 'pending').length };
  async function saveTask(url, payload, done) {
    if (savingTask) return;
    setSavingTask(true); setSaveError('');
    try {
      await api(url, 'POST', payload);
      done();
      await refresh();
    } catch (e) { setSaveError(e.message); }
    finally { setSavingTask(false); }
  }
  const act = (action, extra = {}) => saveTask(`/api/tasks/${selected.id}`, { action, ...extra }, () => setSelected(null));
  const editTime = (action, label) => setTaskEdit({ action, label, time:'' });
  function addTask(e) {
    e.preventDefault();
    if (!draft.title.trim()) { setSaveError('请填写事项'); return; }
    return saveTask('/api/tasks', draft, () => {setDraft(newDraft()); setComposer(false); setSaved('待办已添加');});
  }
  async function addJob(job) { const businessCode = prompt(`请填写 ${job.feishuJobCode} 的业务编码，例如 AR36912`); if (businessCode) await mutate('/api/jobs', { feishuJobCode: job.feishuJobCode, businessCode }); }
  function checkChat(chat, enabled) { chatsDirty.current = true; setSaved(''); setChats(enabled ? [...chats.filter(c => c.id !== chat.id), { ...chat, enabled: true }] : chats.filter(c => c.id !== chat.id)); }
  async function saveChats() { if (await mutate('/api/chats', { chats })) { chatsDirty.current = false; setSaved(`已保存 ${chats.filter(c=>c.enabled).length} 个监控会话`); } }
  function editSettings(update) { settingsDirty.current = true; setSaved(''); update(); }
  async function saveSettings() { if (await mutate('/api/settings', { meetingReminderMinutes: reminder, repeatHours, monitorPolicy: policy })) { settingsDirty.current = false; setSaved('提醒设置已保存'); } }

  const navigate = name => { setTab(name); setSelected(null); setSaved(''); };
  const openComposer = () => { setSaveError(''); setComposer(true); };
  const inRecovery = status?.runtimeMode === 'recovery';
  const recoveryCopy = '系统恢复模式：已选飞书会话读取与识别暂停，近期消息可能遗漏。';
  const pageActions = <div className="mastActions" role="group" aria-label="工作台操作"><button className="outline" type="button" disabled={!loaded || status?.collecting} onClick={()=>mutate('/api/sync',{})}>{status?.collecting?'检查中…':'立即检查'}</button><button className="primary" type="button" disabled={!loaded} onClick={openComposer}>＋ 新建待办</button></div>;
  return <div className="shell editorial" ref={spotlightRef}>
    <div className="pageSpotlight" aria-hidden="true" />
    <div className="topbar">
      <button className="brand" type="button" aria-label="招聘工作台首页" onClick={()=>navigate(TABS[0])}><div className="brandMark" aria-hidden="true"><i></i><i></i><i></i></div><strong>招聘工作台</strong></button>
      <nav aria-label="工作台导航">{TABS.map(name=><button key={name} type="button" aria-current={tab===name?'page':undefined} className={tab===name?'active':''} onClick={()=>navigate(name)}><Glyph name={name}/><span>{name==='来源与运行状态'?'运行与设置':name}</span>{loaded && counts[name]>0 && name!=='招聘进展' && <em>{counts[name]}</em>}</button>)}</nav>
      <button className="asideFoot" type="button" onClick={()=>navigate(TABS[5])}><span className={'dot '+(status?.mode==='live'?'green':'amber')}></span>{status ? (status.mode==='live'?'通知开关已开启':'通知开关已关闭'):'读取通知开关'}<span aria-hidden="true">↗</span></button>
    </div>
    <main>
      <header className="deskHeader">
      <Masthead title={PAGE_COPY[tab][0]} secondary={PAGE_COPY[tab][1]} theme={tab===TABS[5]?'system':tab===TABS[1]?'pipeline':tab===TABS[0]?'today':'queue'} subtitle={tab==='今天' ? new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'long'}).format(new Date())+' · 北京时间' : tab===TABS[5]?'数据来源、提醒规则与运行记录':tab===TABS[1]?'按岗位查看候选人分布与待跟进事项':loaded?`共 ${shown.length} 项`:'正在读取…'} /></header>
      {error && <div className="error" role="alert">{error}<button type="button" aria-label="关闭错误提示" onClick={() => setError('')}>×</button></div>}
      {saved && <div className="notice saveNotice" role="status">{saved}</div>}
      {tab === TABS[5] && <section className="healthStrip" aria-label="运行状态概览">
        {health.map(item => <button key={item.name} type="button" className={'healthCard ' + item.level} onClick={() => setTab('来源与运行状态')}><span>{item.name}</span><strong>{item.label}</strong><small>{item.detail}</small></button>)}
      </section>}
      {inRecovery && tab !== TABS[1] && <div className="error">{recoveryCopy}<button type="button" onClick={() => navigate(TABS[5])}>查看运行状态</button></div>}
      {error && loaded && <div className="notice">以上为上次成功读取的内容，最新状态未能刷新。</div>}
      {tab !== TABS[0] && tab !== TABS[1] && <div className="subpageActions">{pageActions}</div>}
      {tab === '今天' ? <>
        <div className="deskIndex" aria-label="工作概览">
          {[['今日待办',queueCounts.today,'today'],['历史提醒',queueCounts.earlier,'earlier'],['等待回复',counts['等待回复'],TABS[2]],['待确认',counts['待确认'],TABS[3]]].map(([label,count,destination],i)=>
            <button type="button" key={label} className={'indexTile tile'+i} disabled={!loaded} onClick={()=>TABS.includes(destination)?navigate(destination):setTodayFilter(destination)}><span>{label}</span><strong>{loaded?count:'读取中'}</strong><i aria-hidden="true">↗</i><b aria-hidden="true">0{i+1}</b></button>)}
        </div>
        <div className="homeLayout">
          <section className="deskCommands" aria-label="快捷操作"><h2>快捷操作</h2>{pageActions}
            <button className="deskLink" type="button" onClick={()=>navigate(TABS[1])}><span>查看岗位进展</span><span aria-hidden="true">↗</span></button>
          </section>
          <section className="workQueue" aria-label="待办清单">
            <div className="queueHeader"><div><h2>待办清单</h2><p>按提醒与截止时间整理</p></div></div>
            <div className="queueFilters" aria-label="筛选待办">
              {[['all','全部'],['today','今天'],['earlier','历史提醒'],['waiting','等待回复']].map(([id,label])=><button key={id} type="button" aria-pressed={todayFilter===id} className={todayFilter===id?'selected':''} onClick={()=>setTodayFilter(id)}>{label}{loaded&&<span>{queueCounts[id]}</span>}</button>)}
            </div>
            {!loaded ? <div className="queueEmpty">{error?'读取失败，暂时无法确认待办。':'正在读取事项和运行状态…'}</div> : queueItems.length ? <div className="queueSections">{queueSections.filter(g=>g.items.length).map(g=><div className="queueGroup" key={g.key}><div className="queueGroupHead"><h3>{g.label}</h3><span>{g.items.length} 项</span></div><div>{g.items.map(taskRow)}</div></div>)}</div> : <div className="queueEmpty">{error?'最新状态未能刷新。':'这个分类暂时没有事项。'}<small>数据覆盖范围可在运行与设置中查看。</small></div>}
          </section>
          <section className="railPanel homeStatus" aria-label="运行状态"><div className="railHead"><h2>运行状态</h2><button type="button" onClick={()=>navigate(TABS[5])}>查看详情 →</button></div><div className="railHealth">{health.map(item=><button type="button" className={'railHealthItem '+item.level} key={item.name} onClick={()=>navigate(TABS[5])}><span className="healthDot" aria-hidden="true"></span><span><b>{item.name}</b><small>{item.detail}</small></span><strong>{item.label}</strong></button>)}</div></section>

        </div>
      </> : tab !== TABS[5] ? <>
        {tab===TABS[1] && <RecruitmentBoard candidates={candidates} status={status} loaded={loaded} actions={pageActions} recovery={inRecovery ? recoveryCopy : null} onOpenStatus={()=>navigate(TABS[5])} />}
        <section className="taskSection"><div className="sectionHead"><h2>{tab===TABS[1]?'招聘待办':'事项列表'}</h2>{loaded && <span>{shown.length} 项</span>}</div>
          {!loaded ? <div className="empty">{error?'读取失败，暂时无法确认待办。':'正在读取事项和运行状态…'}</div> : shown.length ? <div className="taskList">{shown.map(taskRow)}</div> : <div className="empty">当前没有这类待办。数据覆盖范围可在运行与设置中查看。</div>}
        </section>
      </> : <>
        <section className="panel"><div className="sectionHead"><h2>采集来源</h2><span>只读取已选会话</span></div>
          <p>招聘接口核验：{fmt(status?.summary?.recruitment?.hireVerifiedAt)} · 报表读取：{fmt(status?.summary?.recruitment?.reportReadAt)} · 上游报表同步时间：未知</p>
          {status?.summary?.recruitment?.coverage?.some(c=>!c.complete&&!c.closed) && <div className="notice">
            招聘覆盖待核验：{status.summary.recruitment.coverage.filter(c=>!c.complete&&!c.closed).map(c=>
              [c.businessCode||c.jobCode,!c.applications?'投递未核验':null,!c.interviews?'面试未核验':null].filter(Boolean).join(' · ')
            ).join('；')}
          </div>}
          {status?.personalMessagePilot?.chats?.length>0 && <details className="notice"><summary>个人飞书会话试点（每次只开一个）</summary>
            <p>开启才从当下开始读，不续跑旧记录。「待确认」不自动入账，也不发送提醒。</p>
            {status.personalMessagePilot.chats.map(c=><div className="row" key={c.id}>
              <span>{c.name} · {({paused:'暂停',readonly:'只读',review:'待确认'})[c.mode]}</span>
              <span>{c.startsAt&&c.mode!=='paused'?'起点：'+fmt(c.startsAt):'尚未开启'}{c.tick?.at&&c.mode!=='paused'?' · 最近检查：'+fmt(c.tick.at):''}{c.tick?.state==='stale'&&c.mode!=='paused'?' · 间隔过久，需先暂停再开启':''}{c.tick?.state==='error'&&c.mode!=='paused'?' · 读取或识别失败，起点未推进':''}</span>
              <div className="actions">
                <button type="button" disabled={c.mode==='paused'} onClick={()=>mutate('/api/message-pilot',{chatId:c.id,mode:'paused'})}>暂停</button>
                <button type="button" disabled={c.mode==='readonly'} onClick={()=>mutate('/api/message-pilot',{chatId:c.id,mode:'readonly'})}>只读</button>
                <button type="button" disabled={!c.reviewReady||c.mode==='review'} title={!c.reviewReady?'需要真实新消息复读验证':'只产生待确认，不推送'} onClick={()=>mutate('/api/message-pilot',{chatId:c.id,mode:'review'})}>待确认</button>
              </div>
            </div>)}
          </details>}
          {status?.summary?.recruitment?.reportError && <div className="notice">报表读取失败，招聘接口继续核验已知投递；报表辅助字段可能缺失。</div>}
          <details className="sourceDetails"><summary>查看各来源和技术详情</summary><div className="sourceGrid">{(status?.sources || []).filter(s => s.source!=='notifications' || !status?.notificationStatus).map(s => <div className="source" key={s.source}><b>{s.source}</b><span className={s.status === 'ok' ? 'ok' : 'bad'}>{s.status || '尚未运行'}</span><small>最近成功：{fmt(s.last_success)}{s.error && <> · 错误：{s.error}</>}</small></div>)}</div></details>
          {status?.sources?.find(s => s.source === 'bot_events')?.status === 'waiting_event' && <div className="notice">机器人长连接已连接，但还没有收到本人私聊事件。可在接收工作台通知的飞书机器人会话中发送一句待办验证。</div>}
          {status?.summary?.recruitment?.dataIssues?.length > 0 && <div className="notice">招聘来源有 {status.summary.recruitment.dataIssues.length} 项资料缺失或状态待核实。{status.summary.recruitment.dataIssues.slice(0, 10).map((issue,i) => <div className="row" key={i}><span>{issue.businessCode} {issue.candidateName}</span><span>{issue.reason}</span></div>)}</div>}
          {status?.summary?.recruitment?.excludedScreening > 0 && <div className="notice">初始基线中超过 7 个工作日的历史筛选投递 {status.summary.recruitment.excludedScreening} 条已排除；基线后的新投递持续跟踪。</div>}
          {status?.comparison && <div className="notice">与原提醒对照（{fmt(status.comparison.at)}）：原模块 {status.comparison.legacyCount} 项，新模块 {status.comparison.currentCount} 项；原有未覆盖 {status.comparison.missing.length} 项，新增 {status.comparison.extra.length} 项。</div>}
          {status?.discoveredJobs?.length > 0 && <details className="notice"><summary>发现 {status.discoveredJobs.length} 个归属未确认的在招岗位，点击核对</summary>{status.discoveredJobs.map(job => <div className="row" key={job.jobId}><span>{job.feishuJobCode}</span><span>{job.name || '未命名岗位'}</span><button onClick={() => addJob(job)}>加入监控</button></div>)}</details>}
          <div className="actions"><button className="outline" onClick={loadChats}>读取可选飞书会话</button><button className="primary" onClick={saveChats}>保存选定会话</button></div>
          {availableChats.length > 0 && <div className="chatList">{availableChats.map(chat => <label key={chat.id}><input type="checkbox" checked={Boolean(chats.find(c => c.id === chat.id && c.enabled))} onChange={e => checkChat(chat, e.target.checked)} />{chat.name}</label>)}</div>}
        </section>
        <section className="panel"><div className="sectionHead"><h2>提醒设置</h2><span>常规提醒：工作日 9:00—18:00</span></div>
          <div className="settingsGrid">
            <label>面试前提醒（分钟）<input type="number" min="0" max="1440" value={reminder} onChange={e => editSettings(() => setReminder(Number(e.target.value)))} /></label>
            <label>重复提醒间隔（小时）<input type="number" min="1" max="168" value={repeatHours} onChange={e => editSettings(() => setRepeatHours(Number(e.target.value)))} /></label>
            <label>待约面超期（工作日）<input type="number" min="0" max="30" value={policy.waitingScheduleBusinessDays} onChange={e => editSettings(() => setPolicy({ ...policy, waitingScheduleBusinessDays: Number(e.target.value) }))} /></label>
            <label>面后待推进（工作日）<input type="number" min="0" max="30" value={policy.progressionBusinessDays} onChange={e => editSettings(() => setPolicy({ ...policy, progressionBusinessDays: Number(e.target.value) }))} /></label>
            <label>面评提醒<p>面试结束后 60 分钟；非工作时段顺延</p></label>
          </div>
          <button className="outline" onClick={saveSettings}>保存设置</button>
          <div className="mode"><div><b>招聘通知：{status?.mode === 'live' ? '已启用' : '未启用'}</b><p>启用前需招聘数据同步成功并测试本人提醒通道。个人定时任务可单独发送。</p></div><div className="actions"><button className="outline" onClick={() => mutate('/api/notifications/test', {})}>测试本人提醒</button><button className="primary" onClick={() => mutate('/api/mode', { mode: status?.mode === 'live' ? 'shadow' : 'live' })}>{status?.mode === 'live' ? '暂停招聘通知' : '启用招聘通知'}</button></div></div>
        </section>
        <section className="panel"><div className="sectionHead"><h2>最近消息识别</h2><span>{messages.length} 条</span></div>{messages.slice(0, 20).map(m => <div className="row" key={m.id}><span>{fmt(m.at)}</span><span>{m.body.slice(0, 120) || '非文本消息'}</span><b>{m.state}</b>{m.state === 'model_error' && <button onClick={() => mutate('/api/messages/retry', { id: m.id })}>重试</button>}</div>)}</section>
        <section className="panel"><div className="sectionHead"><h2>通知记录</h2></div>{status?.notificationStatus && <div className="notice">
          <div>最近例行发送：{status.notificationStatus.lastDelivery ? (status.notificationStatus.lastDelivery.status==='sent'?'成功':'失败')+' · '+fmt(status.notificationStatus.lastDelivery.at) : '尚无记录'}</div>
          <div>最近一轮：{notificationTickLabel(status.notificationStatus.lastTick)}</div>
        </div>}{notifications.slice(0, 20).map(n => <div className="row" key={n.id}><span>{fmt(n.at)}</span><span>{n.body.slice(0, 100)}</span><b>{n.status}</b></div>)}</section>
      </>}
    </main>
    {composer && <Sheet title="新建待办" kicker="工作台 / 记录" close={()=>{if(!savingTask)setComposer(false);}}>
      <form className="composeForm" onSubmit={addTask}>
        <label>事项 <input required data-initial-focus placeholder="例如：跟进二面反馈" value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
        <label>对象或候选人 <input value={draft.subject} onChange={e=>setDraft({...draft,subject:e.target.value})}/></label>
        <div className="composeDates"><label>截止时间 <input type="datetime-local" value={draft.dueAt} onChange={e=>setDraft({...draft,dueAt:e.target.value})}/></label>
        <label>提醒时间 <input type="datetime-local" value={draft.remindAt} onChange={e=>setDraft({...draft,remindAt:e.target.value})}/></label></div>
        <label>来源 <select value={draft.kind} onChange={e=>setDraft({...draft,kind:e.target.value})}><option value="manual">手动添加</option><option value="wechat">微信消息粘贴</option></select></label>
        <label>说明 <textarea rows={4} placeholder="补充说明或粘贴消息原文" value={draft.details} onChange={e=>setDraft({...draft,details:e.target.value})}/></label>
        <p className="sub">填写明确时间才能自动提醒。</p>
        {saveError && <p role="alert" className="error">{saveError}</p>}
        <button type="submit" className="primary" disabled={savingTask}>{savingTask?'保存中…':'添加待办'}</button>
      </form>
    </Sheet>}
    {selected && <Sheet title={selected.title} kicker={`${KIND[selected.kind]||selected.kind} / ${taskStatus(selected)}`} close={()=>{if(!savingTask)setSelected(null);}}>
      <p className="taskDescription">{selected.details || '无补充说明'}</p>
      {selected.kind==='recruitment' && <p className="notice">在此完成任务只改变工作台记录，不会提交面评或改变飞书招聘状态。</p>}
      <dl className="sheetMeta"><dt>对象</dt><dd>{selected.subject||'未设置'}</dd><dt>提醒</dt><dd>{fmt(selected.remind_at)}</dd><dt>截止</dt><dd>{fmt(selected.due_at)}</dd><dt>来源</dt><dd>{selected.source?.type||'手动'}{selected.source?.quote&&<blockquote>{selected.source.quote}</blockquote>}{selected.source?.url&&<a href={selected.source.url} target="_blank" rel="noreferrer">打开来源记录 ↗</a>}</dd></dl>
      <div className="drawerActions">{selected.status==='pending'&&<button disabled={savingTask} onClick={()=>act('approve')}>确认入账</button>}<button disabled={savingTask} onClick={()=>act('complete')}>完成</button><button disabled={savingTask} onClick={()=>act('reopen')}>重新打开</button><button disabled={savingTask} onClick={()=>act('cancel')}>取消任务</button><button disabled={savingTask} onClick={()=>editTime('wait','下次检查时间')}>等待回复</button><button disabled={savingTask} onClick={()=>editTime('postpone','延期到')}>延期</button><button disabled={savingTask} onClick={()=>editTime('set_reminder','提醒时间')}>改提醒</button></div>
      {taskEdit && <form className="composeForm timeEditor" onSubmit={e=>{e.preventDefault();act(taskEdit.action,{remindAt:taskEdit.time});}}><label>{taskEdit.label}<input key={taskEdit.action} required type="datetime-local" value={taskEdit.time} onChange={e=>setTaskEdit({...taskEdit,time:e.target.value})}/></label><button className="primary" disabled={savingTask}>确认时间</button></form>}
      {saveError&&<p role="alert" className="error">{saveError}</p>}
    </Sheet>}
  </div>;
}
createRoot(document.getElementById('root')).render(<App />);
