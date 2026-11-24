import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickQueueIndex, cancelMatch, summonAllowed, heldPersonal, questOnlyIdleDue, questIdleMs, QUEST_IDLE_MS, onMembershipChange,
} from '../server/quest-runtime.js';
import * as F from './quest-dev6-fakes.js';
import type { ObsAgent, ObsQuest, ObsSub } from '../server/quest-observe.js';
import type { QuestRuntime, MemberStore } from '../server/quest-runtime.js';

// dev6 가짜(JS)의 추론 타입은 null·[] 그대로라 좁다. 테스트가 쓰는 모양으로 넓힌다
type TSub = ObsSub & { cancelReason?: string | null };
type TQuest = Omit<ObsQuest, 'subs'> & { subs: TSub[]; participants: string[] };
type TAgent = ObsAgent & { queue: NonNullable<ObsAgent['queue']> };
const makeAgent = (id: string, over: Partial<TAgent> = {}) => F.makeAgent(id, over) as TAgent;
const makeSub = (over: Partial<TSub> = {}) => F.makeSub(over) as TSub;
const makeQuest = (over: Partial<TQuest> = {}) => F.makeQuest(over) as TQuest;
const { makeWorld, makeStore } = F;

const P = (id: string) => ({ id, text: '개인 ' + id });
const S = (id: string) => ({ id, text: '[퀘스트 …]', questRef: { questId: 'q_1', subId: 's_' + id, nonce: 'n_00000000' } });

test('pickQueueIndex: 평소엔 맨 앞(0), 큐가 비면 -1', () => {
  assert.equal(pickQueueIndex(makeAgent('a', { queue: [P('1'), S('2')] }), {}), 0);
  assert.equal(pickQueueIndex(makeAgent('a', { queue: [] }), {}), -1);
  assert.equal(pickQueueIndex(makeAgent('a', { queue: [P('1')] }), null), 0, 'rt 없음');
});

test('AC10b-02 취소 중단 대기 중(rt.cancelSub)이면 -1 (flush 보류)', () => {
  assert.equal(pickQueueIndex(makeAgent('a', { queue: [P('1')] }), { cancelSub: { subId: 's', taskId: 't' } }), -1);
  assert.equal(pickQueueIndex(makeAgent('a', { queue: [S('1')] }), { cancelSub: { subId: 's', taskId: 't' }, questOnly: true }), -1);
});

test('AC19-03 questOnly: 큐 [개인 P, 하위 S] → S의 인덱스, 하위가 없으면 -1 / heldPersonal=1', () => {
  const a = makeAgent('a', { queue: [P('1'), S('2'), P('3')] });
  assert.equal(pickQueueIndex(a, { questOnly: true }), 1);
  assert.equal(heldPersonal(a, { questOnly: true }), 2);
  assert.equal(heldPersonal(makeAgent('a', { queue: [P('1'), S('2')] }), { questOnly: true }), 1);
  assert.equal(heldPersonal(a, {}), 0, 'questOnly가 아니면 보류 없음');
  assert.equal(pickQueueIndex(makeAgent('a', { queue: [P('1')] }), { questOnly: true }), -1);
});

test('AC10b-01·AC10b-03 cancelMatch: currentTask.id === taskId일 때만 일치, 다르면 플래그만 지울 대상', () => {
  const rt = { cancelSub: { subId: 's_1', taskId: 't1' } };
  assert.deepEqual(cancelMatch(makeAgent('a', { currentTask: { id: 't1' } }), rt), { match: true, subId: 's_1', taskId: 't1' });
  assert.deepEqual(cancelMatch(makeAgent('a', { currentTask: { id: 'tP' } }), rt), { match: false, subId: 's_1', taskId: 't1' }, 'Esc가 늦게 와 이미 다음 과업 P');
  assert.equal(cancelMatch(makeAgent('a', { currentTask: null }), rt)!.match, false);
  assert.equal(cancelMatch(makeAgent('a', { currentTask: { id: 't1' } }), {}), null);
  assert.equal(cancelMatch(makeAgent('a', { currentTask: { id: undefined } }), { cancelSub: { subId: 's' } })!.match, false, 'taskId가 없으면 일치로 보지 않는다');
});

test('AC4-06·AC19-02·AC19-04·AC19-12 summonAllowed: 참여 동료 && !dismissedByUser && !queuePaused', () => {
  const q = makeQuest({ participants: ['a', 'd', 'p'] });
  assert.equal(summonAllowed(makeAgent('a'), q), true);
  assert.equal(summonAllowed(makeAgent('d', { dismissedByUser: true }), q), false);
  assert.equal(summonAllowed(makeAgent('p', { queuePaused: { reason: 'x' } }), q), false);
  assert.equal(summonAllowed(makeAgent('z'), q), false, '비참여');
  assert.equal(summonAllowed(null, q), false);
});

test('A-12 questOnly 유휴 퇴근: 퀘스트 항목 0 + idle이 idleMs 이어지면 true, 중간에 일하면 다시 센다', () => {
  const a = makeAgent('a', { status: 'idle', queue: [P('1')] });
  const rt: QuestRuntime = { questOnly: true };
  assert.equal(questOnlyIdleDue(a, rt, 1000, 600), false);
  assert.equal(rt.questIdleSince, 1000);
  assert.equal(questOnlyIdleDue(a, rt, 1599, 600), false);
  a.status = 'working';
  assert.equal(questOnlyIdleDue(a, rt, 1600, 600), false);
  assert.equal(rt.questIdleSince, undefined, '쉬지 않으면 초기화');
  a.status = 'idle';
  questOnlyIdleDue(a, rt, 2000, 600);
  assert.equal(questOnlyIdleDue(a, rt, 2600, 600), true);
  a.queue.push(S('2'));
  assert.equal(questOnlyIdleDue(a, rt, 9000, 600), false, '퀘스트 항목이 남으면 퇴근하지 않는다');
  assert.equal(questOnlyIdleDue(makeAgent('b'), {}, 9e9), false, 'questOnly가 아니면 늘 false');
  assert.equal(questIdleMs({ JIMUSHO_QUEST_IDLE_MS: '50' }), 50);
  assert.equal(questIdleMs({}), QUEST_IDLE_MS);
  assert.equal(QUEST_IDLE_MS, 600000);
});

// ───────── 소속 변경 (11.1 #11, E2, AC13e, AC19-19) ─────────
function memberWorld() {
  const a = makeAgent('a', { status: 'working' });
  const b = makeAgent('b');
  const world = makeWorld([a, b]);
  const q = makeQuest({ participants: ['a', 'b'], plan: { items: [{ key: 'k1' }, { key: 'k2' }, { key: 'k3' }] }, subs: [
    makeSub({ id: 's_run', agentId: 'a', planKey: 'k1', dispatchedAt: 1, taskId: 't1' }),
    makeSub({ id: 's_wait', agentId: 'a', planKey: 'k2' }),
    makeSub({ id: 's_b', agentId: 'b', planKey: 'k3' }),
  ] });
  a.currentTask = { id: 't1', questRef: { questId: 'q_1', subId: 's_run' } };
  const store = makeStore([q], world);
  return { a, b, world, q, store };
}

test('AC19-19·AC13e 이동·복원 → 미시작 sub cancelled(moved) + dequeue, 진행 중 sub는 그대로, roster.changed', () => {
  for (const cause of ['move', 'restore']) {
    const { world, q, store } = memberWorld();
    const r = onMembershipChange(['a'], new Map([['a', 'r1']]), new Map([['a', 'r2']]), store, { agent: world.agent, cause });
    assert.deepEqual(store.calls.filter((c) => c[0] === 'dropMember'), [['dropMember', 'a', 'r1', 'moved']], cause);
    assert.equal(q.subs.find((s) => s.id === 's_wait')!.cancelReason, 'moved');
    assert.equal(q.subs.find((s) => s.id === 's_run')!.status, 'queued', '진행 중은 끝까지');
    assert.deepEqual(r.effects.filter((f) => f.t === 'dequeue'), [{ t: 'dequeue', agentId: 'a', questId: 'q_1', subId: 's_wait' }]);
    assert.deepEqual(r.events, [{ type: 'roster.changed', origin: 'human', roomId: 'r1', questId: 'q_1' }]);
    assert.deepEqual(q.participants, ['b']);
  }
});

test('AC19-19 해고·영구 삭제 → cancelled(fired)', () => {
  for (const cause of ['fire', 'purge']) {
    const { world, q, store } = memberWorld();
    onMembershipChange(['a'], new Map([['a', 'r1']]), new Map(), store, { agent: world.agent, cause });
    assert.equal(q.subs.find((s) => s.id === 's_wait')!.cancelReason, 'fired', cause);
  }
});

test('AC10-05·AC19-19 [D-Z14] 방 삭제 → store.roomDeleted 한 번(퀘스트 cancelled(roomDeleted), 미시작 sub cancelled(quest)), dropMember 없음', () => {
  const { world, q, store } = memberWorld();
  const r = onMembershipChange(['a', 'b'], new Map([['a', 'r1'], ['b', 'r1']]), new Map([['a', 'lobby'], ['b', 'lobby']]), store, { agent: world.agent, cause: 'deleteRoom', roomId: 'r1' });
  assert.deepEqual(store.calls.map((c) => c[0]), ['roomDeleted']);
  assert.equal(q.status, 'cancelled');
  assert.equal(q.subs.find((s) => s.id === 's_wait')!.cancelReason, 'quest');
  assert.equal(q.subs.find((s) => s.id === 's_run')!.status, 'queued', '진행 중 sub는 건드리지 않음');
  assert.equal(r.effects.filter((f) => f.t === 'dequeue').length, 2);
});

test('소속이 그대로인 동료·이전 방이 없는 동료는 아무것도 하지 않는다', () => {
  const { world, store } = memberWorld();
  const r = onMembershipChange(['a', 'x'], new Map([['a', 'r1']]), new Map([['a', 'r1'], ['x', 'r1']]), store, { agent: world.agent, cause: 'move' });
  assert.deepEqual(r, { events: [], effects: [] });
  assert.equal(store.calls.length, 0);
});

test('AC8-09·E1 마지막 참여 동료가 이동: 진행 중 sub가 남아 있으면 noAdventurer는 그 sub가 끝난 뒤', () => {
  const a = makeAgent('a', { status: 'working' });
  const world = makeWorld([a]);
  const q = makeQuest({ participants: ['a'], subs: [makeSub({ id: 's_run', agentId: 'a', dispatchedAt: 1, taskId: 't1' })] });
  a.currentTask = { id: 't1', questRef: { questId: 'q_1', subId: 's_run' } };
  const store = makeStore([q], world);
  onMembershipChange(['a'], new Map([['a', 'r1']]), new Map([['a', 'r2']]), store, { agent: world.agent, cause: 'move' });
  assert.deepEqual(q.participants, []);
  assert.equal(q.status, 'in_progress');
  // 진행 중 sub가 없으면 바로
  const q2 = makeQuest({ id: 'q_2', participants: ['b'], subs: [makeSub({ agentId: 'b' })] });
  const store2 = makeStore([q2], makeWorld([makeAgent('b')]));
  onMembershipChange(['b'], new Map([['b', 'r1']]), new Map([['b', 'r2']]), store2, { agent: () => makeAgent('b'), cause: 'move' });
  assert.equal(q2.blockedReason, 'noAdventurer');
});

test('AC8-04·AC19-09 noAdventurer 방으로 옮겨 온 동료는 자동 참여하지 않는다(새 방 퀘스트를 건드리지 않음)', () => {
  const c = makeAgent('c', { roomId: 'r1' });
  const q = makeQuest({ participants: [], subs: [] });
  const store = makeStore([q], makeWorld([c]));
  (store as MemberStore).block(q.id, 'noAdventurer', {}); // 가짜의 JS 추론은 info를 null로만 본다
  onMembershipChange(['c'], new Map([['c', 'r2']]), new Map([['c', 'r1']]), store, { agent: () => c, cause: 'move' });
  assert.deepEqual(q.participants, []);
  assert.equal(q.blockedReason, 'noAdventurer');
});
