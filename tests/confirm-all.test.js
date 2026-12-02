// 결과 검토의 '모두 확인'(confirmTasks): 여러 동료의 확인 대기 결과를 한 번에 의뢰 완료 처리한다
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { startServer } from './helpers/server-harness.js';

const CWD = resolve(import.meta.dirname, '..');
const agent = (id, name, extra = {}) => ({ id, name, job: { preset: 'developer' }, role: '', cwd: CWD, sessionId: `s-${id}`, hasHistory: true, xp: 0, createdAt: 1, queue: [], ...extra });
const task = (id, agentId, endedAt, result = 'review') => ({ id, agentId, text: `과업 ${id}`, result, startedAt: endedAt - 1000, endedAt, files: [] });

test('confirmTasks: 고른 확인 대기 결과만 완료하고, 경험치는 과업당 한 번, 해고된 동료·이미 완료한 과업은 건너뛴다', { timeout: 60000 }, async () => {
  const h = await startServer({ data: {
    'agents.json': [agent('a1', '하나', { rewardedTasks: ['t2'], xp: 5 }), agent('a2', '둘')],
    'tasks.json': [task('t1', 'a1', 4000), task('t2', 'a1', 3000), task('t3', 'a2', 2000), task('t4', 'a2', 1000), task('t5', 'gone', 900), task('t6', 'a1', 800, 'done')],
  } });
  try {
    await h.snapshot();
    const from = h.messages.length;
    h.send({ type: 'confirmTasks', taskIds: ['t1', 't2', 't3', 't5', 't6', 'nope'] });
    const done = await h.wait((m) => m.type === 'doneTasks', from);
    const result = Object.fromEntries(done.doneTasks.map((d) => [d.id, d.result]));
    assert.deepEqual(result, { t1: 'done', t2: 'done', t3: 'done', t4: 'review', t5: 'review', t6: 'done' });
    // 방송은 한 번만
    assert.equal(h.messages.slice(from).filter((m) => m.type === 'doneTasks').length, 1);
    const saved = await h.readData('agents.json');
    const xp = Object.fromEntries(saved.map((a) => [a.id, a.xp]));
    assert.deepEqual(xp, { a1: 10, a2: 5 }, 't2는 이미 보상을 받았다 → a1은 t1만 +5');
    const tasks = await h.readData('tasks.json');
    assert.equal(tasks.find((d) => d.id === 't4').result, 'review');
    assert.ok(tasks.find((d) => d.id === 't1').confirmedAt);
    // 로그는 동료마다 한 번: 여러 건이면 confirmedMany, 한 건이면 confirmed
    const logs = h.messages.slice(from).filter((m) => m.type === 'log' && String(m.entry.text?.k).startsWith('log.confirmed'));
    assert.deepEqual(logs.map((m) => [m.entry.agentId, m.entry.text.k]).sort(), [['a1', 'log.confirmedMany'], ['a2', 'log.confirmed']]);
    assert.equal(logs.find((m) => m.entry.agentId === 'a1').entry.text.p.xp, 5);

    // 다시 보내도 바뀌는 것이 없다 (모두 이미 완료) → 방송도 없다
    const again = h.messages.length;
    h.send({ type: 'confirmTasks', taskIds: ['t1', 't3'] });
    h.send({ type: 'confirmTasks', taskIds: ['t4'] });
    await h.wait((m) => m.type === 'doneTasks', again);
    assert.deepEqual((await h.readData('agents.json')).map((a) => a.xp), [10, 10]);
  } finally {
    await h.close();
  }
});
