import React, { useEffect, useMemo, useRef, useState } from 'react';
import { STAGES, buildRecruitmentBoard, candidateProgress, intensity, recruitmentFreshness, matrixCellDisplay, cellCoverage } from './recruitment-board.mjs';
import { isPausedRecruitment } from '../server/paused-jobs.mjs';
import './recruitment-board.css';
import './recruitment-editorial.css';
const stageName = s => s === '简历初筛' ? '初筛' : s === 'Offer沟通' ? 'Offer' : s;
const fmt = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}) : '未记录';
export default function RecruitmentBoard({candidates, status, loaded, actions, recovery, onOpenStatus}) {
  const [selected,setSelected]=useState(null), [search,setSearch]=useState(''), [page,setPage]=useState(1), [jobSearch,setJobSearch]=useState(''), [populated,setPopulated]=useState(false);
  const summary=status?.summary?.recruitment;
  const board=useMemo(()=>{
    const closed=new Set((summary?.coverage??[]).filter(j=>j.closed).map(j=>j.jobCode));
    const visible=j=>!closed.has(j.feishuJobCode) && !isPausedRecruitment(j,status?.pausedRecruitmentJobs??[]);
    return buildRecruitmentBoard(candidates.filter(visible),[
      ...(status?.additionalJobs??[]),...(summary?.coverage??[]).map(j=>({...j,feishuJobCode:j.jobCode}))
    ].filter(visible));
  },[candidates,status?.additionalJobs,status?.pausedRecruitmentJobs,summary?.coverage]);
  const jobs=board.jobs.filter(j=>`${j.code} ${j.name}`.toLowerCase().includes(jobSearch.trim().toLowerCase()) && (!populated || j.furthest >= 0));
  const job=selected && board.jobs.find(j=>j.key===selected.jobKey);
  const group=job?.stages[selected?.stage] ?? [];
  const filtered=group.filter(c=>`${c.candidateName} ${c.businessCode}`.toLowerCase().includes(search.trim().toLowerCase())).slice().sort((a,b)=>Math.max(0,...(b.interviews||[]).map(i=>Date.parse(i.start)||0))-Math.max(0,...(a.interviews||[]).map(i=>Date.parse(i.start)||0)));
  const freshness=recruitmentFreshness(status);
  const incomplete=!freshness.complete || board.uncertain.length>0 || board.unclassified.length>0;
  const trigger=useRef(null), drawerRef=useRef(null);
  const open=(j,i,event)=>{trigger.current=event.currentTarget;setSelected({jobKey:j.key,stage:i});setSearch('');setPage(1);};
  useEffect(()=>{
    if(!selected || !job) return;
    const drawer=drawerRef.current;
    const opener=trigger.current;
    drawer?.querySelector('button')?.focus();
    function handleKeys(event){
      if(event.key==='Escape'){event.preventDefault();setSelected(null);return;}
      if(event.key!=='Tab' || !drawer) return;
      const controls=[...drawer.querySelectorAll('a[href],button:not(:disabled),input')];
      const first=controls[0],last=controls.at(-1);
      if(!first) return;
      if(event.shiftKey && (document.activeElement===first || !drawer.contains(document.activeElement))){event.preventDefault();last.focus();}
      else if(!event.shiftKey && (document.activeElement===last || !drawer.contains(document.activeElement))){event.preventDefault();first.focus();}
    }
    document.addEventListener('keydown',handleKeys);
    return ()=>{document.removeEventListener('keydown',handleKeys);if(opener?.isConnected) opener.focus();};
  },[job?.key]);
  return <section className="recruitBoard">
    <div className="boardIntro"><div><h2>岗位看板</h2><p>按岗位查看当前环节，点击对应位置查看候选人。</p></div><div className="boardIntroSide">{actions}<div className="boardUpdate">最近招聘接口核验<strong>{fmt(status?.summary?.recruitment?.hireVerifiedAt)}</strong><span>{!loaded?"正在读取":freshness.complete && incomplete?"部分记录待核验":freshness.label}</span></div></div></div>
    <div className={incomplete||recovery?"boardNotice isPartial":"boardNotice"}><div>{incomplete ? '空白表示待核验，不代表无人，0 表示该岗位和环节已核验无人。' : '仅统计仍在跟进的投递；0 表示本次完整核验未发现人选。'}{board.uncertain.length>0 && ` 另有 ${board.uncertain.length} 条投递状态待核实，暂不纳入人数。`}{board.unclassified.length>0 && ` ${board.unclassified.length} 条环节或岗位未识别，暂不纳入矩阵。`}</div>{recovery && <div className="boardRecovery"><span>{recovery}</span><button type="button" className="boardStatusLink" onClick={onOpenStatus}>查看运行状态 ↗</button></div>}</div>
    <div className="boardToolbar"><div className="boardFilters"><label><span>查找岗位</span><input value={jobSearch} onChange={e=>setJobSearch(e.target.value)} placeholder="岗位编号或名称" /></label><label className="boardCheck"><input type="checkbox" checked={populated} onChange={e=>setPopulated(e.target.checked)} />仅看有已核验人选的岗位</label></div><div className="boardLegend"><span>人数</span><i className="legendTone t1"/><i className="legendTone t2"/><i className="legendTone t3"/><i className="legendTone t4"/><span>1 · 2–3 · 4–7 · 8+</span><span className="legendLine">◆ 最远已核验环节</span>{!incomplete && <span className="legendLine">0 已核验无人</span>}</div></div>
    {!loaded ? <div className="boardBlank">正在读取招聘数据…</div> : !jobs.length ? <div className="boardBlank">{jobSearch || populated ? '没有符合当前筛选的岗位。' : '暂无可展示的已核验岗位，请检查招聘来源。'}</div> : <div className="matrixScroll" tabIndex={0} role="region" aria-label="招聘进度表，可横向滚动"><div className="matrix" role="table" aria-label="各岗位招聘进度">
      <div className="matrixHead" role="row"><div role="columnheader">岗位 <small>{jobs.length} 个</small></div>{STAGES.map(s=><div role="columnheader" key={s}>{stageName(s)}</div>)}</div>
      {jobs.map(j=> <div className="matrixRow" role="row" key={j.key}><div className="jobLabel" role="rowheader"><strong>{j.code}</strong><small title={j.name}>{j.name || '岗位名称未提供'}</small></div>{j.stages.map((people,i)=> { const cell=matrixCellDisplay(people.length,!cellCoverage(status,j,i,board)); return <div className={'matrixCell phase'+i+(i===j.furthest?' lastPath':'')} role="cell" key={STAGES[i]}>{people.length ? <button className={'stageBubble shade'+intensity(people.length)} onClick={event=>open(j,i,event)} title={`${j.code} ${STAGES[i]}：${cellCoverage(status,j,i,board)?"":"已读取 "}${people.length} 人，点击查看`} aria-label={`${j.code} ${STAGES[i]} ${people.length} 人，查看候选人`}><strong>{people.length}</strong></button> : <span className={"stageEmpty "+cell.kind} title={cell.label}>{cell.kind==='zero' && <span aria-hidden="true">{cell.text}</span>}<span className="boardSrOnly">{cell.label}</span></span>}{i===j.furthest && <span className="pathEnd" aria-hidden="true"/>}</div>;})}</div>)}
    </div></div>}
    <div className="boardFoot">已提交面评明确不通过的人选已从跟进中排除；结论未核实或意见不一致时继续保留。菱形表示当前已记录人选最靠后的环节。初筛包含已读取的历史存量，默认不展开名单。</div>
    {board.rejected.length>0 && <details className="boardUncertain"><summary>查看因面评不通过而暂停跟进的人选（{board.rejected.length}）</summary>{board.rejected.map(c=><p key={c.applicationId}>{c.businessCode} · {c.candidateName} · {c.stage} · 结论核验 {fmt(c.monitorConclusion?.verifiedAt)}{c.monitorConclusion?.reason==='last_verified_interview_read_failed'?'（最近读取失败，沿用上次核验）':''}</p>)}</details>}
    {(board.uncertain.length>0||board.unclassified.length>0) && <details className="boardUncertain"><summary>查看未计入的待核实记录（{board.uncertain.length+board.unclassified.length}）</summary>{[...board.uncertain,...board.unclassified].map(c=><p key={c.applicationId}>{c.businessCode || '岗位待核实'} · {c.candidateName || '姓名待核实'} · {c.stage || '环节待核实'} · 核验 {fmt(c.liveVerifiedAt)}</p>)}</details>}
    {selected && job && <div className="boardOverlay" onClick={()=>setSelected(null)}><div className="boardDrawer" ref={drawerRef} role="dialog" aria-modal="true" aria-label={`${job.code} ${STAGES[selected.stage]}候选人`} onClick={e=>e.stopPropagation()}><div className="drawerHeader"><div><p className="boardEyebrow">{job.code} · {STAGES[selected.stage]}</p><h2>当前候选人 <span>{group.length}</span></h2><p>{job.name || '岗位名称未提供'}</p></div><button aria-label="关闭候选人列表" onClick={()=>setSelected(null)}>×</button></div><div className="stageSwitch" aria-label="切换岗位环节">{STAGES.map((stage,i)=><button type="button" key={stage} disabled={!job.stages[i].length} aria-pressed={selected.stage===i} onClick={()=>{setSelected({...selected,stage:i});setSearch('');setPage(1);}}>{stageName(stage)}</button>)}</div><label className="drawerSearch"><span>搜索候选人</span><input value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} placeholder="输入姓名" /></label><p className="drawerHint">按最近面试时间排序 · 当前环节与面试信息分别核验</p><div className="personList">{filtered.slice((page-1)*20,page*20).map(c=>{const progress=selected.stage>=1&&selected.stage<=3?candidateProgress(c):null;return <article key={c.applicationId}><div className="personTop"><strong>{c.candidateName || '姓名待核实'}</strong><span>{progress?.label || c.stage}</span></div><p>{progress?.interview ? `面试时间：${fmt(progress.interview.start)}` : `当前环节：${c.stage}`}</p><small>环节核验：{fmt(c.liveVerifiedAt)}{selected.stage>=1&&selected.stage<=3 && ` · 面试记录核验：${fmt(c.interviewVerifiedAt)}`}</small>{c.sourceStatus!=='ok' && <small>面试来源不完整，状态待核实</small>}{c.sourceUrl && <a href={c.sourceUrl} target="_blank" rel="noreferrer">打开来源 ↗</a>}</article>})}{!filtered.length && <p className="drawerHint">没有匹配的候选人。</p>}</div>{filtered.length>20 && <div className="boardPager"><button disabled={page<=1} onClick={()=>setPage(page-1)}>上一页</button><span>第 {page} / {Math.ceil(filtered.length/20)} 页</span><button disabled={page>=Math.ceil(filtered.length/20)} onClick={()=>setPage(page+1)}>下一页</button></div>}</div></div>}
  </section>;
}
