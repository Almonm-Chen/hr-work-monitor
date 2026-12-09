import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { recruitmentFreshness, matrixCellDisplay } from '../src/recruitment-board.mjs';

const now = Date.now();
const status = (liveComplete, date = now, source = 'ok') => ({
  summary:{recruitment:{hireVerifiedAt:new Date(date).toISOString(),liveComplete}},
  sources:[{source:'recruitment',status:source}],
  additionalJobs:[{businessCode:'AR22235',feishuJobCode:'A2',jobName:'测试空岗位'}],
});
test('unknown, verified zero, stale and partial are distinct',()=>{
  assert.equal(recruitmentFreshness(null,now).label,'尚未核验');
  assert.equal(recruitmentFreshness(status(true,now-600001),now).label,'快照已过期');
  assert.equal(recruitmentFreshness(status(true,now,'degraded'),now).label,'来源部分核验');
  assert.equal(recruitmentFreshness(status(true),now).complete,true);
  assert.equal(matrixCellDisplay(0,true).text,'');
  assert.equal(matrixCellDisplay(0,false).text,'0');
});
test('production board component renders clickable counts and no placeholder question marks',async()=>{
  const vite = await createServer({root:process.cwd(), server:{middlewareMode:true,ws:false}, optimizeDeps:{noDiscovery:true}, appType:'custom'});
  try {
    const {default:Board} = await vite.ssrLoadModule('/src/RecruitmentBoard.jsx');
    const candidates=[{applicationId:'x',jobId:'j',feishuJobCode:'A1',businessCode:'AR30241',jobName:'测试岗位',active:true,stage:'初面',sourceStatus:'ok',liveVerifiedAt:new Date(now).toISOString()}];
    const render = (data, people=candidates) => renderToStaticMarkup(React.createElement(Board,{loaded:true,status:data,candidates:people}));
    const partial=render(status(false));
    assert.match(partial,/来源部分核验/);
    assert.match(partial,/空白表示待核验/);assert.match(partial,/class="stageEmpty unknown"[^>]*><span class="boardSrOnly">人数待核验<\/span>/);assert.doesNotMatch(partial,/>—<\/span>/);
    assert.match(partial,/<button[^>]*查看候选人[^>]*><strong>1<\/strong>/);
    assert.doesNotMatch(partial,/>\?<\/span>/);
    const full=render(status(true));
    assert.match(full,/已完整核验/);
    assert.match(full,/class="stageEmpty zero"[^>]*><span aria-hidden="true">0/);
    const unresolved=render(status(true),[...candidates,{...candidates[0],applicationId:'y',sourceStatus:'error'}]);
    assert.match(unresolved,/部分记录待核验/);
    assert.doesNotMatch(unresolved,/class="stageEmpty zero"/);
    const mixed=status(false,now,'degraded');
    mixed.summary.recruitment.coverage=[
      {jobCode:'A1',businessCode:'AR30241',applications:true,interviews:false},
      {jobCode:'A2',businessCode:'AR22235',applications:true,interviews:true},
      {jobCode:'A3',businessCode:'PAUSED-ROLE',applications:true,interviews:true},
    ];
    mixed.pausedRecruitmentJobs=[{feishuJobCode:'A3'}];
    const html=render(mixed);
    assert.match(html,/stageEmpty unknown/);
    assert.match(html,/stageEmpty zero/);
    assert.doesNotMatch(html,/PAUSED-ROLE/);
  } finally { await vite.close(); }
});