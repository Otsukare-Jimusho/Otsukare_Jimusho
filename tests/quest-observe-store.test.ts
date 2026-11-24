// dev6 판정을 가짜가 아닌 실제 dev2 저장소(server/quests.js)와 함께 돌린다 — 두 모듈의 약속(재판정·이벤트 중복)이 맞는지
import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuestStore } from '../server/quests.js';
import { createObserver, makeStoreHooks } from '../server/quest-observe.js';
import { onMembershipChange } from '../server/quest-runtime.js';
import type { ObsAgent, QueueItem, ObserveCtx, Finished } from '../server/quest-observe.js';

type WAgent = ObsAgent & { queue: QueueItem[] };
function world(ids = ['a', 'b', 'c']) {
  const agents = new Map<string, WAgent>(ids.map((id) => [id, { id, name: id.toUpperCase(), job: '개발자', roomId: 'r1', status: 'idle', waitingKind: null, queue: [], queuePaused: null, currentTask: null }]));
  const scheduled = new Set<string>();
  return { agents, scheduled, agent: (id: string) => agents.get(id) || null };
}
function setup({ ids, keys = ['k1', 'k2'], assignees }: { ids?: string[]; keys?: string[]; assignees?: string[] } = {}) {
  const w = world(ids);
  let t = 1_000_000;
  let hooks: ReturnType<typeof makeStoreHooks>;
  const store = createQuestStore({
    now: () => t, setTimeout: () => 0, clearTimeout: () => {},
    world: { lobbyId: 'lobby', roomExists: () => true, roomName: () => '방', roomMembers: () => [...w.agents.keys()], agent: w.agent },
    deriveSub: (s) => hooks.deriveSub(s), deriveBlocked: (q) => hooks.deriveBlocked(q), deriveWarnings: (q) => hooks.deriveWarnings(q),
  });
  hooks = makeStoreHooks({ agent: w.agent, scheduled: (id) => w.scheduled.has(id), failCounts: (q, k) => store.failCounts(q, k) });
  const posted = store.command('postQuest', { roomId: 'r1', text: '일', planFirst: false, participants: [...w.agents.keys()], requestId: 'p1' });
  assert.equal(posted.ok, true, JSON.stringify(posted.error));
  const qid = posted.questId ?? (posted as { quest?: { id: string } }).quest?.id ?? store.byRoom('r1')[0].id;
  const q = () => store.get(qid)!;
  const items = keys.map((key, i) => ({ key, title: key, text: key, assignee: (assignees || [...w.agents.keys()])[i % w.agents.size], deps: [] }));
  const ap = store.applyPlan(qid, items, { rev: q().rev });
  assert.equal(ap.ok, true, JSON.stringify(ap.error));
  const subOf: Record<string, string> = {};
  const assign = (key: string) => {
    const it = q().plan.items.find((x) => x.key === key)!;
    const r = store.createSub(qid, { planKey: key, agentId: it.assignee, text: key, rev: q().rev });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    subOf[key] = r.subId!;
    const a = w.agents.get(it.assignee!)!;
    a.queue.push({ id: 'i_' + r.subId, text: key, questRef: { questId: qid, subId: r.subId } });
    return r.subId!;
  };
  const obs = createObserver();
  const ctx = (over: ObserveCtx = {}): ObserveCtx => ({ agent: w.agent, scheduled: (id) => w.scheduled.has(id), ...over });
  const finish = (key: string, f: Finished & { again?: string }) => {
    const s = q().subs.find((x) => x.id === subOf[key])!;
    const a = w.agents.get(s.agentId!)!;
    a.queue = a.queue.filter((x) => x.questRef?.subId !== s.id);
    return obs.observe(a, store, ctx({ finished: { taskId: 't_' + s.id + (f.again || ''), questRef: { questId: qid, subId: s.id }, ...f } }));
  };
  return { w, store, qid, q, assign, obs, ctx, finish, subOf };
}

test('실제 저장소: 남은 sub 전부 일시정지 → memberPaused, 한 명 재개 → 해제(blockedFrom in_progress)', () => {
  const { w, store, q, assign, obs, ctx } = setup({ ids: ['a', 'b'] });
  assign('k1'); assign('k2');
  assert.equal(q().status, 'in_progress');
  for (const id of ['a', 'b']) w.agents.get(id)!.queuePaused = { reason: 'x', at: 1 };
  obs.observe(w.agents.get('a')!, store, ctx());
  assert.equal(q().blockedReason, 'memberPaused');
  assert.deepEqual(q().blockedInfo, { paused: ['a', 'b'], offline: [] });
  assert.deepEqual(store.publicQuest(q()).warnings, [], 'blockedInfo로 간 동료는 warnings에 없다');
  w.agents.get('a')!.queuePaused = null;
  obs.observe(w.agents.get('a')!, store, ctx());
  assert.equal(q().status, 'in_progress');
  assert.deepEqual(store.publicQuest(q()).warnings.map((x) => x.kind), ['memberPaused'], 'b만 남아 카드 ❗');
});

test('실제 저장소: x, x 실패 → repeatedFailure(info에 planKey·subId), sub.failed는 sub마다 한 건', () => {
  const { store, q, assign, finish } = setup({ ids: ['a'], keys: ['k1'] });
  assign('k1');
  const r1 = finish('k1', { result: 'failed', error: 'x' });
  assert.equal(r1.events.filter((e) => e.type === 'sub.failed').length, 1);
  assert.deepEqual(store.failCounts(q().id, 'k1'), { attempts: 1, total: 1 });
  assign('k1');
  const r2 = finish('k1', { result: 'failed', error: 'x' });
  assert.equal(r2.events.filter((e) => e.type === 'sub.failed').length, 1);
  assert.equal(q().blockedReason, 'repeatedFailure');
  assert.equal(q().blockedInfo!.planKey, 'k1');
});

test('실제 저장소 AC9a-12: memberPaused 중 실패 한도 → 사유 유지, 재개로 풀면 repeatedFailure', () => {
  const { w, store, q, assign, obs, ctx } = setup({ ids: ['a', 'b'], keys: ['k1', 'k2', 'k3'], assignees: ['a', 'a', 'b'] });
  assign('k1'); assign('k2');
  w.agents.get('a')!.queuePaused = { reason: 'x', at: 1 };
  obs.observe(w.agents.get('a')!, store, ctx());
  assert.equal(q().blockedReason, 'memberPaused');
  for (let i = 0; i < 2; i++) {
    const r = store.createSub(q().id, { planKey: 'k3', agentId: 'b', text: 'k3', rev: q().rev });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    const s = q().subs.find((x) => x.id === r.subId)!;
    obs.observe(w.agents.get('b')!, store, ctx({ finished: { taskId: 't' + i, result: 'failed', error: 'x', questRef: { questId: q().id, subId: s.id } } }));
  }
  assert.equal(q().blockedReason, 'memberPaused');
  w.agents.get('a')!.queuePaused = null;
  obs.observe(w.agents.get('a')!, store, ctx());
  assert.equal(q().blockedReason, 'repeatedFailure');
});

test('실제 저장소 AC5-06·07: 보고 sub.completed 1건, 다시 열린 뒤 보고 sub.updated 정확히 1건(taskRev 2)', () => {
  const { store, q, assign, finish, w } = setup({ ids: ['a'], keys: ['k1'] });
  const sid = assign('k1');
  const r1 = finish('k1', { result: 'review', summary: '1차' });
  assert.deepEqual(r1.events.map((e) => e.type), ['sub.completed']);
  const a = w.agents.get('a')!;
  a.status = 'working'; a.currentTask = { id: 't_' + sid, questRef: { questId: q().id, subId: sid } };
  assert.equal(store.publicQuest(q()).subs[0].status, 'working', '다시 열리면 working으로 보인다');
  a.status = 'idle'; a.currentTask = null;
  const r2 = finish('k1', { result: 'review', summary: '2차' });
  assert.deepEqual(r2.events.map((e) => e.type), ['sub.updated']);
  assert.equal(q().subs[0].taskRev, 2);
  assert.equal(q().subs[0].summary, '2차');
});

test('실제 저장소 AC10d: 취소한 퀘스트의 늦은 Stop → 보고·파일 저장, cancelled(quest), 이벤트 0', () => {
  const { store, q, assign, finish } = setup({ ids: ['a'], keys: ['k1'] });
  assign('k1');
  const s = q().subs[0];
  store.markDispatched(s.id);
  const c = store.command('cancelQuest', { questId: q().id, rev: q().rev, requestId: 'c1' });
  assert.equal(c.ok, true, JSON.stringify(c.error));
  const r = finish('k1', { result: 'review', summary: '끝', files: ['a.md'] });
  assert.deepEqual(r.events, []);
  assert.equal(q().subs[0].summary, '끝');
  assert.equal(q().status, 'cancelled');
});

test('실제 저장소 AC19-19: 이동 → dropMember 결과 그대로(roster.changed 1건, dev6가 중복으로 만들지 않음), 미시작 sub cancelled(moved)', () => {
  const { w, store, q, assign } = setup({ ids: ['a', 'b'] });
  assign('k1'); assign('k2');
  const r = onMembershipChange(['a'], new Map([['a', 'r1']]), new Map([['a', 'r2']]), store, { agent: w.agent, cause: 'move' });
  assert.equal(r.events.filter((e) => e.type === 'roster.changed').length, 1);
  const s = q().subs.find((x) => x.agentId === 'a')!;
  assert.equal(s.status, 'cancelled');
  assert.equal(s.cancelReason, 'moved');
  assert.ok(r.effects.some((f) => f.t === 'dequeue' && f.subId === s.id));
});
