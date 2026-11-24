// dev3 board-api.js × 실제 dev2 quests.js 통합 단위 테스트 (가짜 store 대신 createQuestStore, boards만 가짜)
// 시나리오 id는 workspace/pm-quest/qa2-ac-matrix.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuestStore } from '../server/quests.js';
import { createBoardApi } from '../server/board-api.js';
import type { ApiResponse, RosterAgent } from '../server/board-api.js';
import type { QuestAgent, Effect } from '../server/quests.js';

function setup({ rooms = { R: ['a', 'b', 'c'], R2: ['x'] }, cfg, humanOnly = false }: { rooms?: Record<string, string[]>; cfg?: unknown; humanOnly?: boolean } = {}) {
  let t = 1_000_000;
  const agents: Record<string, QuestAgent & RosterAgent> = {};
  for (const ids of Object.values(rooms)) for (const id of ids) agents[id] = { id, name: id.toUpperCase(), job: 'dev', status: 'idle', queuePaused: false, dismissedByUser: false, queue: [] };
  const world = { lobbyId: 'lobby', roomExists: (id: string) => id in rooms, roomName: (id: string) => `room-${id}`, roomMembers: (id: string) => rooms[id] || [], agent: (id: string) => agents[id] || null };
  const store = createQuestStore({ dataDir: null, now: () => t, world, setTimeout: () => ({}), clearTimeout: () => {}, settings: () => ({ budget: cfg }) });
  const boards = { authenticate: (s: string) => ({ sR: 'R', sR2: 'R2' } as Record<string, string>)[s] ?? null, inflight: () => ({ batchId: 'b_1', calls: 0 }), noteCall() {}, onHello() {}, humanOnly: () => humanOnly };
  const api = createBoardApi({ store, boards, rosterOf: (roomId) => (rooms[roomId] || []).map((id) => agents[id]), now: () => t, settings: () => ({ budget: cfg }) });
  const call = (tool: string, args: Record<string, unknown>, secret = 'sR') => api.handle({ secret, tool, args });
  let n = 0;
  const post = (extra: Record<string, unknown> = {}) => {
    const r = store.command('postQuest', { roomId: 'R', text: '할 일', participants: ['a', 'b', 'c'], planFirst: true, requestId: `r${++n}`, ...extra });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    return r.questId!;
  };
  const q = (id: string) => store.get(id)!; // 이 테스트의 퀘스트는 지우지 않는다
  return { store, api, call, post, q, agents };
}
const ITEMS = [{ key: 'k1', title: '조사', assignee: 'a' }, { key: 'k2', title: '초안', assignee: 'b', deps: ['k1'] }, { key: 'k3', title: '검토', assignee: 'c', deps: ['k2'] }];
const ok = (r: ApiResponse) => { assert.ok(r.body.ok, JSON.stringify(r.body)); return r.body.result; };
const code = (r: ApiResponse) => (r.body.ok ? undefined : r.body.error.code);

test('통합 AC9b-01·AC9b-02·AC4-01·AC4-03: 계획 → 승인 전 assign 거부 → 승인 → assign 멱등 → 의존', () => {
  const env = setup();
  const id = env.post();
  assert.equal(env.q(id).status, 'planning');
  const p = ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS }));
  assert.equal(env.q(id).status, 'blocked');
  assert.equal(env.q(id).blockedReason, 'planApproval');
  assert.deepEqual(p.budgetLeft, { assign: 20, plan: 2, turns: 40 });
  assert.equal(code(env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev })), 'notApproved', 'AC12-3');

  assert.equal(env.store.command('approvePlan', { questId: id, rev: env.q(id).rev }).ok, true);
  assert.equal(env.q(id).status, 'in_progress');
  const a1 = env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev });
  const r1 = ok(a1);
  assert.equal(r1.existing, false);
  assert.equal(r1.budgetLeft.assign, 19);
  assert.ok((a1.effects as Effect[]).some((e) => e.t === 'enqueue' && e.agentId === 'a' && e.subId === r1.subId), 'enqueue effect');
  const staleRev = env.q(id).rev - 1;
  const r2 = ok(env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: staleRev }));
  assert.deepEqual([r2.subId, r2.existing, r2.budgetLeft.assign], [r1.subId, true, 19], '같은 키는 옛 rev여도 existing');
  assert.equal(env.q(id).subs.length, 1);

  assert.equal(code(env.call('assign', { questId: id, planKey: 'k2', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev })), 'depsNotReported');
  env.store.subTerminal(r1.subId, { status: 'reported', summary: '끝', files: ['notes.md'] });
  ok(env.call('assign', { questId: id, planKey: 'k2', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev }));
});

test('통합 AC12-1b·AC12-1d·AC12-6b: 비참여·다른 방 동료, 다른 방 비밀값', () => {
  const env = setup();
  const id = env.post({ participants: ['a', 'b'], planFirst: false });
  assert.equal(code(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: [{ key: 'k1', title: 'x', assignee: 'c' }] })), 'planBadAssignee');
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: [{ key: 'k1', title: 'x' }] }));
  for (const agentId of ['c', 'x']) assert.equal(code(env.call('assign', { questId: id, planKey: 'k1', agentId, bodyRev: env.q(id).bodyRev, rev: env.q(id).rev })), 'notParticipant', agentId);
  assert.equal(code(env.call('quest_get', { questId: id }, 'sR2')), 'noSuchQuest');
  assert.equal(env.q(id).subs.length, 0);
});

test('통합 D-Z25·AC18-18: 계획 예산을 넘는 네 번째 quest_plan → budgetPlan + blocked(budget)', () => {
  const env = setup();
  const id = env.post();
  for (let i = 1; i <= 3; i++) ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS }));
  assert.equal(env.q(id).budget.plan.used, 3);
  assert.equal(env.q(id).blockedReason, 'planApproval', '상한에 닿는 순간은 막지 않는다');
  // blocked(planApproval) 중의 초과 시도는 거부만 되고 사유는 유지된다(D-Z7)
  assert.equal(code(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS })), 'budgetPlan');
  assert.equal(env.q(id).blockedReason, 'planApproval');
  assert.equal(env.store.command('requestReplan', { questId: id, rev: env.q(id).rev, text: '다시' }).ok, true);
  assert.equal(env.q(id).status, 'planning');
  const r = env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS });
  assert.equal(code(r), 'budgetPlan');
  assert.equal(env.q(id).status, 'blocked');
  assert.equal(env.q(id).blockedReason, 'budget');
  assert.equal(env.q(id).budget.plan.used, 3, '거부된 시도는 쓰지 않는다');
  assert.equal(code(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS })), 'badStatus', 'blocked(budget)에서는 계속 전까지 받지 않는다 (D-Z15)');

  assert.equal(env.store.command('continueBudget', { questId: id, rev: env.q(id).rev }).ok, true);
  assert.notEqual(env.q(id).blockedReason, 'budget');
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS }));
});

test('통합 AC18-17: 사람 행동만인 턴의 quest_plan은 계획 예산에서 빠지고 막히지 않는다', () => {
  const env = setup({ humanOnly: true });
  const id = env.post();
  for (let i = 0; i < 5; i++) ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS }));
  assert.equal(env.q(id).budget.plan.used, 0);
  assert.equal(env.q(id).blockedReason, 'planApproval');
});

test('통합 D-Z25·AC18-09: 배정 예산을 넘는 시도 → budgetAssign + blocked(budget)', () => {
  const env = setup({ cfg: { assignMin: 1, ratio: 0.5 } }); // 3항목 → 상한 max(1, ⌈1.5⌉) = 2
  const id = env.post({ planFirst: false });
  const items = [{ key: 'k1', title: '1', assignee: 'a' }, { key: 'k2', title: '2', assignee: 'b' }, { key: 'k3', title: '3', assignee: 'c' }];
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items }));
  assert.equal(env.q(id).status, 'in_progress');
  ok(env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev }));
  const r2 = ok(env.call('assign', { questId: id, planKey: 'k2', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev }));
  assert.equal(r2.budgetLeft.assign, 0);
  assert.equal(env.q(id).status, 'in_progress', '2/2에 닿는 순간은 막지 않는다');
  const r3 = env.call('assign', { questId: id, planKey: 'k3', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev });
  assert.equal(code(r3), 'budgetAssign');
  assert.equal(env.q(id).status, 'blocked');
  assert.equal(env.q(id).blockedReason, 'budget');
  assert.equal(env.q(id).subs.length, 2);
});

test('통합 AC6-01·AC6-03·AC12-2·AC12-7: quest_update', () => {
  const env = setup();
  const id = env.post({ participants: ['a', 'b'], planFirst: false });
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: [{ key: 'k1', title: '1', assignee: 'a' }] }));
  const { subId } = ok(env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev }));
  assert.equal(code(env.call('quest_update', { questId: id, rev: env.q(id).rev, status: 'reviewing', result: { markdown: 'x' } })), 'subsAlive');
  assert.equal(code(env.call('quest_update', { questId: id, rev: env.q(id).rev, status: 'done' })), 'badStatus');

  ok(env.call('quest_update', { questId: id, rev: env.q(id).rev, note: '메모', suggestParticipants: ['x', 'ghost', 'a', 'c'] }));
  assert.deepEqual(env.q(id).suggestParticipants ?? [], ['c'], '같은 방 비참여 동료만');

  env.store.subTerminal(subId, { status: 'reported', summary: '끝', files: ['out/report.md'] });
  assert.equal(code(env.call('quest_update', { questId: id, rev: env.q(id).rev, status: 'reviewing', result: { markdown: 'x', files: ['etc/passwd'] } })), 'badResultFile');
  ok(env.call('quest_update', { questId: id, rev: env.q(id).rev, status: 'reviewing', result: { markdown: '결과', files: ['out/report.md'] } }));
  assert.equal(env.q(id).status, 'reviewing');
  assert.equal(env.q(id).result!.markdown, '결과');
});

test('통합 AC18-20: cancel_sub abandon → 뒤 항목 depFailed, assign은 depAbandoned', () => {
  const env = setup();
  const id = env.post({ planFirst: false });
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: ITEMS }));
  ok(env.call('cancel_sub', { questId: id, rev: env.q(id).rev, planKey: 'k1', abandon: true }));
  const items = env.q(id).plan.items;
  assert.equal(items.find((x) => x.key === 'k1')!.abandoned, true);
  assert.equal(code(env.call('assign', { questId: id, planKey: 'k2', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev })), 'depAbandoned');
  assert.equal(code(env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev })), 'itemAbandoned');
});

test('통합 AC19-07: roster 참여 동료 상세 · 비참여 이름·직업만', () => {
  const env = setup();
  const id = env.post({ participants: ['a'] });
  const r = ok(env.call('roster', { questId: id }));
  assert.deepEqual(r.agents.map((a: RosterAgent) => a.id), ['a']);
  assert.deepEqual(r.nonParticipants, [{ id: 'b', name: 'B', job: 'dev' }, { id: 'c', name: 'C', job: 'dev' }]);
  const list = ok(env.call('quest_list', {}));
  assert.equal(list.quests[0].id, id);
  const got = ok(env.call('quest_get', { questId: id }));
  assert.equal(got.quest.id, id);
  assert.deepEqual([got.rev, got.bodyRev], [got.quest.rev, env.q(id).bodyRev], '최상위 rev·bodyRev = 퀘스트 값');
  ok(env.call('quest_update', { questId: id, rev: got.rev, note: 'quest_get의 rev로 변경' }));
});
