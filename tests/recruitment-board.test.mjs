import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecruitmentBoard, candidateProgress, intensity, pathStops } from '../src/recruitment-board.mjs';
const base={applicationId:'1',jobId:'j1',feishuJobCode:'A1',businessCode:'AR1',active:true,stage:'初面',sourceStatus:'ok',liveVerifiedAt:'2026-12-01T04:00:00Z',interviewVerifiedAt:'2026-12-01T04:00:00Z'};
test('board counts only active known applications once and preserves unknown states',()=>{
 const b=buildRecruitmentBoard([base,{...base},{...base,applicationId:'2',active:false,stage:'终面'},{...base,applicationId:'3',stage:'Offer沟通'},{...base,applicationId:'4',sourceStatus:'error'},{...base,applicationId:'5',stage:'未知'}]);
 assert.equal(b.jobs[0].stages[1].length,1); assert.equal(b.jobs[0].furthest,4); assert.equal(b.uncertain.length,1); assert.equal(b.unclassified.length,1);
 assert.deepEqual([0,1,2,4,8].map(intensity),[0,1,2,3,4]);
});
test('interview progress preserves uncertainty and does not infer decision',()=>{
 const now=Date.parse('2026-12-01T04:00:00Z');
 const i={stage:'初面',start:'2026-12-01T02:00:00Z',end:'2026-12-01T03:00:00Z',evaluations:[{status:'submitted'}]};
 assert.equal(candidateProgress({...base,interviews:[i]},now).label,'面评已提交 · 下一步待核实');
 assert.equal(candidateProgress({...base,interviews:[{...i,evaluations:[]}]},now).label,'面评状态待核实');
 assert.equal(candidateProgress({...base,sourceStatus:'partial',interviews:[i]},now).label,'待核实');
 assert.equal(candidateProgress({...base,interviews:[{...i,stage:'二面'}]},now).label,'尚无该环节面试记录');
});

test('configured Feishu job code groups records when numeric job id is missing',()=>{const board=buildRecruitmentBoard([base,{...base,applicationId:'6',jobId:''}]); assert.equal(board.jobs.length,1); assert.equal(board.jobs[0].stages[1].length,2);});

test('adjacent path gradients share a continuous boundary',()=>{const counts=[9,1,0,3]; for(let i=0;i<counts.length-1;i++) assert.equal(pathStops(counts,i)[2],pathStops(counts,i+1)[0]);});

test('configured position without candidates remains visible with no inferred progress',()=>{const b=buildRecruitmentBoard([],[{businessCode:'AR22235',feishuJobCode:'A66886'}]);assert.equal(b.jobs[0].code,'AR22235');assert.equal(b.jobs[0].furthest,-1);});
