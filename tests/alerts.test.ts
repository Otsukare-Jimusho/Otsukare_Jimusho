// public/alerts.js — 알림 집계(기획서 6.1)와 `확인 필요` 순환 순서 (AC9c)
import test from 'node:test';
import assert from 'node:assert/strict';
import { countAlerts, cycleTargets, nextTarget } from '../public/alerts.js';

const rooms = [
  { id: 'lobby', name: null, order: 0 },
  { id: 'r2', name: '콘텐츠', order: 2 },
  { id: 'r1', name: '개발', order: 1 },
  { id: 'gone', name: '지운 방', order: 3, deletedAt: 1 },
];
const agent = (id: string, status: string, roomId?: string) => ({ id, status, roomId });
const task = (id: string, agentId: string, result = 'review') => ({ id, agentId, result });

test('확인 필요 = 승인 대기 동료 수, 결과 검토 = 지금 있는 동료의 review 과업 수', () => {
  const agents = new Map([['a', agent('a', 'waiting')], ['b', agent('b', 'idle')]]);
  const r = countAlerts({ agents, doneTasks: [task('t1', 'a'), task('t2', 'b', 'done'), task('t3', 'fired')], rooms: [] });
  assert.equal(r.needsYou, 1);
  assert.equal(r.review, 1, '해고된 동료의 과업은 세지 않는다');
  assert.deepEqual(r.reviewTasks.map((x) => x.id), ['t1']);
  assert.deepEqual(countAlerts(), { needsYou: 0, review: 0, reviewTasks: [] });
  assert.equal(countAlerts({ agents: null, doneTasks: {} }).needsYou, 0, '이상한 모양에도 던지지 않는다');
  assert.deepEqual(countAlerts({ agents: [null, 3, agent('x', 'waiting')], doneTasks: [null, task('y', 'x')] }), { needsYou: 1, review: 1, reviewTasks: [task('y', 'x')] });
  assert.deepEqual(cycleTargets({}), []);
});

test('확인 필요 순환: 방 순서(로비 먼저) → 같은 방 안에서 동료, 대상 수 = 확인 필요 숫자', () => {
  const state = {
    rooms,
    agents: new Map([
      ['a2', agent('a2', 'waiting', 'r2')],
      ['a1', agent('a1', 'waiting', 'r1')],
      ['a0', agent('a0', 'waiting')],
      ['ag', agent('ag', 'waiting', 'gone')], // 지운 방 → 로비
      ['ai', agent('ai', 'idle', 'r1')],
    ]),
  };
  const seq = cycleTargets(state).map((x) => `${x.kind}:${x.id}`);
  assert.deepEqual(seq, ['agent:a0', 'agent:ag', 'agent:a1', 'agent:a2']);
  assert.equal(seq.length, countAlerts(state).needsYou, '순환 대상 수 = 확인 필요 숫자');
  const targets = cycleTargets(state);
  assert.equal(nextTarget(targets, null)?.id, 'a0');
  assert.equal(nextTarget(targets, { kind: 'agent', id: 'a1' })?.id, 'a2');
  assert.equal(nextTarget(targets, { kind: 'agent', id: 'a2' })?.id, 'a0', '끝이면 처음으로');
  assert.equal(nextTarget(targets, { kind: 'agent', id: 'nope' })?.id, 'a0', '목록에 없으면 처음');
  assert.equal(nextTarget([], null), null);
});
