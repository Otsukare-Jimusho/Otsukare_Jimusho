// 테스트 하네스 spawnRetry (qa, 11-20): Windows 일시 오류 EPERM·EBUSY만 짧게 재시도한다
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnRetry } from './helpers/server-harness.js';

// 가짜 spawn: plan[i]가 'spawn'이면 띄우기 성공, 'throw:<code>'면 동기 throw, 'error:<code>'면 'error' 이벤트
function fakeSpawn(plan) {
  const calls = [];
  const fn = (cmd, args, opts) => {
    const step = plan[calls.length] ?? 'spawn';
    calls.push({ cmd, args, opts });
    const [kind, code] = step.split(':');
    if (kind === 'throw') throw Object.assign(new Error(`spawn ${code}`), { code });
    const child = new EventEmitter();
    setImmediate(() => (kind === 'error' ? child.emit('error', Object.assign(new Error(`spawn ${code}`), { code })) : child.emit('spawn')));
    return child;
  };
  return { fn, calls };
}

test('spawnRetry: 바로 뜨면 한 번만 부른다', async () => {
  const s = fakeSpawn(['spawn']);
  const child = await spawnRetry('node', ['a.js'], { cwd: 'x' }, { spawnFn: s.fn, delays: [1, 1] });
  assert.ok(child);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.calls[0], { cmd: 'node', args: ['a.js'], opts: { cwd: 'x' } });
});

test('spawnRetry: EPERM(동기 throw)·EBUSY(error 이벤트)는 기다렸다가 다시 띄운다', async () => {
  const s = fakeSpawn(['throw:EPERM', 'error:EBUSY', 'spawn']);
  const started = Date.now();
  const child = await spawnRetry('node', [], {}, { spawnFn: s.fn, delays: [20, 40] });
  assert.ok(child);
  assert.equal(s.calls.length, 3);
  assert.ok(Date.now() - started >= 55, '두 번 기다림');
});

test('spawnRetry: 재시도 횟수(delays 길이)를 넘으면 마지막 오류를 던진다', async () => {
  const s = fakeSpawn(['error:EPERM', 'error:EPERM', 'error:EPERM', 'spawn']);
  await assert.rejects(spawnRetry('node', [], {}, { spawnFn: s.fn, delays: [1, 1] }), { code: 'EPERM' });
  assert.equal(s.calls.length, 3, '처음 + 재시도 2번');
});

test('spawnRetry: 다른 오류(ENOENT 등)는 재시도하지 않고 바로 던진다', async () => {
  for (const step of ['throw:ENOENT', 'error:EACCES']) {
    const s = fakeSpawn([step, 'spawn']);
    await assert.rejects(spawnRetry('node', [], {}, { spawnFn: s.fn, delays: [1, 1] }), { code: step.split(':')[1] });
    assert.equal(s.calls.length, 1, step);
  }
});
