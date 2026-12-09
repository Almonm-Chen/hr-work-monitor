import test from 'node:test';
import assert from 'node:assert/strict';
import { todayGroups, statusSummary, queueView } from '../src/dashboard.mjs';

test('today groups include overdue and Beijing today without confusing reminders with deadlines', () => {
  const now = Date.parse('2026-12-01T04:00:00Z');
  const tasks = [
    {id:'reminder',status:'open',remind_at:'2026-11-30T04:00:00Z'},
    {id:'due',status:'open',due_at:'2026-12-01T03:00:00Z'},
    {id:'later',status:'open',remind_at:'2026-12-01T15:59:00Z'},
    {id:'tomorrow',status:'open',remind_at:'2026-12-01T16:00:00Z'},
    {id:'waiting',status:'waiting',remind_at:'2026-12-01T05:00:00Z'},
    {id:'done',status:'completed',due_at:'2026-12-01T03:00:00Z'}
  ];
  assert.deepEqual(todayGroups(tasks, now).map(g => g.items.map(t => t.id)), [['due'],['waiting'],['reminder'],['later']]);
});

test('status distinguishes enabled switch, failed channel, recovery and fresh recruitment', () => {
  const status = { mode:'live', runtimeMode:'recovery', summary:{recruitment:{hireVerifiedAt:'2026-12-01T04:00:00Z'}}, sources:[{source:'recruitment',status:'ok'},{source:'messages',status:'error'},{source:'notifications',status:'error'}] };
  const result = statusSummary(status, [], Date.parse('2026-12-01T04:05:00Z'));
  assert.equal(result[0].label, '已核验');
  assert.equal(result[1].label, '读取暂停');
  assert.equal(result[2].label, '发送异常');
  assert.match(result[2].detail, /开关开启/);
  assert.equal(statusSummary(null)[0].label, '读取中');
});

test('queue filters separate Beijing today and earlier reminders without dropping waiting tasks', () => {
  const now = Date.parse('2026-12-01T04:00:00Z');
  const tasks = [{id:'old',status:'open',remind_at:'2026-11-30T04:00:00Z'}, {id:'today',status:'waiting',remind_at:'2026-12-01T05:00:00Z'}];
  const view = queueView(tasks, 'all', now);
  assert.deepEqual(view.counts, {all:2,today:1,earlier:1,waiting:1});
  assert.deepEqual(view.sections.map(s => s.items.map(t => t.id)), [['today'],['old']]);
  assert.deepEqual(queueView(tasks, 'waiting', now).items.map(t => t.id), ['today']);
});
