// dev3 board-api.js 단위 테스트 (기획서 11.3·11.10·11.12, qa2-ac-matrix U3 행, decisions D-Z3·Z6·Z15·Z19b)
// dev2 quests.js 전이므로 store·boards는 가짜를 주입한다
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoardApi, BOARD_API_PATH, BOARD_SECRET_HEADER, READ_TOOLS, WRITE_TOOLS, LOBBY_ROSTER_MAX } from '../server/board-api.js';
import { newBudget, bumpPlanItems } from '../server/quest-plan.js';
import type { ApiQuest, ApiSub, ApiResponse, BoardApiStore, RosterAgent } from '../server/board-api.js';
import type { Budget, ItemLike, PlanItem } from '../server/quest-plan.js';

// 가짜 store가 직접 고치는 필드는 반드시 있다
type TQ = ApiQuest & { budget: Budget; subs: ApiSub[]; plan: { items: ItemLike[]; approved?: boolean } };
type Call = any[]; // 기록한 호출 인자. 테스트가 위치로 꺼내 본다
// 일부 메서드만 있는 가짜 store (board-api는 그 도구가 부르는 메서드만 쓴다)
const partialStore = (s: Partial<BoardApiStore>) => s as BoardApiStore;
const res = (r: ApiResponse) => { assert.ok(r.body.ok, JSON.stringify(r.body)); return r.body.result; };
const errOf = (r: ApiResponse) => { assert.ok(!r.body.ok, JSON.stringify(r.body)); return r.body.error; };

const item = (key: string, extra: Partial<PlanItem> = {}): PlanItem => ({ key, title: `T ${key}`, text: '', assignee: null, deps: [], ...extra });

function setup({ quests = [], agents = { r_a: [], lobby: [] }, inflight = true, humanOnly = false }: { quests?: TQ[]; agents?: Record<string, RosterAgent[]>; inflight?: boolean; humanOnly?: boolean } = {}) {
  const calls: Call[] = [];
  const qs = new Map(quests.map((q) => [q.id, structuredClone(q)]));
  let subSeq = 0;
  const bump = (q: TQ) => { q.rev += 1; return q; };
  const store: BoardApiStore = {
    get: (id) => qs.get(id) ?? null,
    byRoom: (roomId) => [...qs.values()].filter((q) => q.roomId === roomId),
    activeByRoom: (roomId) => [...qs.values()].filter((q) => q.roomId === roomId && !['done', 'cancelled'].includes(q.status)),
    publicQuest: (q) => ({ id: q.id, public: true }),
    applyPlan(id, items, opts) {
      calls.push(['applyPlan', id, items, opts]);
      const q = qs.get(id)!;
      if (opts.rev !== q.rev) return { ok: false, error: 'staleRev', events: [], effects: [] };
      q.plan = { ...q.plan, items, approved: false };
      q.budget = bumpPlanItems(q.budget, items.length);
      if (!opts.humanTurn) q.budget.plan.used += 1;
      return { ok: true, quest: bump(q), events: [{ type: 'plan' }], effects: [] };
    },
    createSub(id, opts) {
      calls.push(['createSub', id, opts]);
      const q = qs.get(id)!;
      const s = { id: `s${++subSeq}`, planKey: opts.planKey, agentId: opts.agentId, round: q.round, status: 'queued' };
      q.subs.push(s);
      q.budget.assign.used += 1;
      return { ok: true, quest: bump(q), sub: s, events: [], effects: [{ t: 'enqueue', agentId: opts.agentId, subId: s.id }] };
    },
    cancelSub(id, subId, opts) { calls.push(['cancelSub', id, subId, opts]); return { ok: true, quest: bump(qs.get(id)!), events: [], effects: [] }; },
    boardUpdate(id, patch, opts) { calls.push(['boardUpdate', id, patch, opts]); return { ok: true, quest: bump(qs.get(id)!), events: [], effects: [] }; },
  };
  const boards = {
    authenticate: (s: string) => ({ sec_a: 'r_a', sec_l: 'lobby' } as Record<string, string>)[s] ?? null,
    inflight: () => (inflight ? { batchId: 'b_1', calls: 0 } : null),
    noteCall: (roomId: string) => calls.push(['noteCall', roomId]),
    onHello: (roomId: string) => calls.push(['onHello', roomId]),
    humanOnly: () => humanOnly,
  };
  const api = createBoardApi({ store, boards, rosterOf: (roomId) => agents[roomId] ?? [], now: () => 1000, settings: () => ({ budget: {} }) });
  const call = (tool: string, args: Record<string, unknown>, secret = 'sec_a') => api.handle({ secret, tool, args });
  return { api, call, calls, qs, setInflight: (v: boolean) => { inflight = v; } };
}

const baseQuest = (over: Partial<TQ> = {}): TQ => ({
  id: 'q1', roomId: 'r_a', title: 'Q', status: 'in_progress', blockedReason: null, round: 1, planFirst: false,
  participants: ['a', 'b'], rev: 1, bodyRev: 0, updatedAt: 1,
  plan: { items: [item('k1', { assignee: 'a' }), item('k2', { assignee: 'b', deps: ['k1'] })], approved: false },
  subs: [], budget: newBudget(1), ...over,
});
const agent = (id: string, status = 'idle', extra: Record<string, unknown> = {}): RosterAgent => ({ id, name: `N${id}`, job: 'developer', status, queue: [], queuePaused: false, hp: 100, cwd: '/w', branch: 'main', ...extra });
const err = (r: ApiResponse) => (r.body.ok ? null : r.body.error.code);

test('board-api: 상수', () => {
  assert.equal(BOARD_API_PATH, '/board/api');
  assert.equal(BOARD_SECRET_HEADER, 'x-jimusho-board-secret');
  assert.deepEqual([...READ_TOOLS, ...WRITE_TOOLS].sort(), ['assign', 'cancel_sub', 'integrate', 'quest_get', 'quest_list', 'quest_next_round', 'quest_plan', 'quest_update', 'roster']);
});

test('AC12-6 비밀값이 없거나 틀리면 403 (HOOK 토큰·x-agent-id는 보지 않는다)', () => {
  const { api, calls } = setup();
  for (const secret of [undefined, '', 'hook-token', 'bad']) assert.equal(api.handle({ secret, tool: 'roster', args: {} }).status, 403, String(secret));
  assert.equal(api.handle({ secret: 'bad', tool: 'hello' }).status, 403);
  assert.deepEqual(calls, [], '403에서는 noteCall·onHello도 없다');
});

test('hello: 인증 뒤 onHello, noteCall은 세지 않는다 (11.3)', () => {
  const { call, calls } = setup();
  const r = call('hello', {});
  assert.deepEqual(r, { status: 200, body: { ok: true, result: { roomId: 'r_a' } } });
  assert.deepEqual(calls, [['onHello', 'r_a']]);
});

test('조회 도구도 noteCall을 센다, 모르는 도구는 unknownTool', () => {
  const { call, calls } = setup({ quests: [baseQuest()] });
  assert.equal(call('quest_list', {}).body.ok, true);
  assert.equal(err(call('nope', {})), 'unknownTool');
  assert.deepEqual(calls.filter((c) => c[0] === 'noteCall').length, 2);
});

test('AC4-05 E21: inflight 없는 턴(외부 입력)에서는 변경 도구 거부, 조회는 허용', () => {
  const { call, calls } = setup({ quests: [baseQuest()], inflight: false });
  for (const tool of WRITE_TOOLS) assert.equal(err(call(tool, { questId: 'q1', rev: 1, planKey: 'k1', bodyRev: 0, items: [item('k1')], status: 'failed' })), 'notBatchTurn', tool);
  for (const tool of READ_TOOLS) assert.equal(call(tool, { questId: 'q1' }).body.ok, true, tool);
  assert.equal(calls.filter((c) => c[0] !== 'noteCall').length, 0, 'store 변경 없음');
});

test('AC12-6b 다른 방 게시판 비밀값으로 이 방 퀘스트는 조회·변경 모두 noSuchQuest', () => {
  const { call } = setup({ quests: [baseQuest()] });
  assert.equal(err(call('quest_get', { questId: 'q1' }, 'sec_l')), 'noSuchQuest');
  assert.equal(err(call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 }, 'sec_l')), 'noSuchQuest');
  assert.deepEqual(res(call('quest_list', {}, 'sec_l')).quests, []);
});

test('A-16 inflight가 30분 안전장치로 expired여도 그 턴의 변경 호출은 받는다', () => {
  const store = partialStore({ get: () => baseQuest(), createSub: () => ({ ok: true, subId: 's9', quest: baseQuest({ rev: 2 }) }) });
  const a = createBoardApi({ store, boards: { authenticate: () => 'r_a', inflight: () => ({ batchId: 'b', expired: true }), noteCall() {} }, rosterOf: () => [] });
  const r = a.handle({ secret: 's', tool: 'assign', args: { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 } });
  assert.equal(r.body.ok, true);
  assert.equal(res(r).subId, 's9');
});

test('REV-03 변경 도구 rev 불일치 거부', () => {
  const { call, calls } = setup({ quests: [baseQuest({ status: 'planning' })] });
  assert.equal(err(call('quest_plan', { questId: 'q1', rev: 0, items: [item('k1')] })), 'staleRev');
  assert.equal(err(call('cancel_sub', { questId: 'q1', rev: 0, subId: 'x' })), 'staleRev');
  assert.equal(err(call('quest_update', { questId: 'q1', rev: 0, note: 'hi' })), 'staleRev');
  assert.equal(err(call('assign', { questId: 'q1', rev: 0, planKey: 'k1', bodyRev: 0 })), 'staleRev');
  assert.equal(calls.filter((c) => c[0] !== 'noteCall').length, 0);
});

test('AC4-01·AC4-03 assign: 새 sub와 effects, 같은 키 재호출은 existing:true(rev가 옛것이어도)', () => {
  const { call, calls } = setup({ quests: [baseQuest()] });
  const r1 = call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 });
  assert.equal(r1.body.ok, true);
  assert.deepEqual(res(r1), { subId: 's1', existing: false, rev: 2, budgetLeft: { assign: 19, plan: 3, turns: 40 } });
  assert.deepEqual(r1.effects, [{ t: 'enqueue', agentId: 'a', subId: 's1' }]);
  assert.deepEqual(calls.find((c) => c[0] === 'createSub'), ['createSub', 'q1', { planKey: 'k1', agentId: 'a', text: 'T k1', rev: 1 }]);
  const r2 = call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 });
  assert.deepEqual(res(r2), { subId: 's1', existing: true, rev: 2, budgetLeft: { assign: 19, plan: 3, turns: 40 } });
  assert.equal(r2.effects, undefined);
  assert.equal(calls.filter((c) => c[0] === 'createSub').length, 1);
});

test('AC12-1a·1b·AC19-01·AC19-08 assign: 다른 방·비참여 동료 거부', () => {
  const q = baseQuest({ plan: { items: [item('k1')], approved: false } });
  const { call, calls } = setup({ quests: [q], agents: { r_a: [agent('a'), agent('b'), agent('c')] } });
  assert.equal(err(call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1, agentId: 'c' })), 'notParticipant', '같은 방 비참여');
  assert.equal(err(call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1, agentId: 'other' })), 'notParticipant', '다른 방');
  assert.equal(calls.filter((c) => c[0] === 'createSub').length, 0);
});

test('AC12-3·AC9b-02 승인 전 assign 거부, AC12-4 옛 bodyRev 거부', () => {
  const { call } = setup({ quests: [baseQuest({ planFirst: true, status: 'blocked', blockedReason: 'planApproval' }), baseQuest({ id: 'q2', bodyRev: 3 })] });
  assert.equal(err(call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 })), 'notApproved');
  assert.equal(err(call('assign', { questId: 'q2', planKey: 'k1', bodyRev: 2, rev: 1 })), 'bodyRevMismatch');
});

test('오류 응답 모양: { code, message, key?, detail? }', () => {
  const { call } = setup({ quests: [baseQuest()] });
  const r = call('assign', { questId: 'q1', planKey: 'k2', bodyRev: 0, rev: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.equal(errOf(r).code, 'depsNotReported');
  assert.equal(typeof errOf(r).message, 'string');
  assert.equal(errOf(r).key, 'k2');
  assert.deepEqual(errOf(r).detail, ['k1']);
});

test('AC12-5 quest_plan: 순환·없는 dep·중복·21항목은 거부하고 store를 부르지 않는다', () => {
  const { call, calls } = setup({ quests: [baseQuest({ status: 'planning' })] });
  const bad = [
    [item('k1', { deps: ['k2'] }), item('k2', { deps: ['k1'] })],
    [item('k1', { deps: ['k1'] })],
    [item('k1', { deps: ['x'] })],
    [item('k1'), item('k1')],
    Array.from({ length: 21 }, (_, i) => item(`k${i}`)),
  ];
  for (const items of bad) assert.match(err(call('quest_plan', { questId: 'q1', rev: 1, items }))!, /^plan/);
  assert.equal(calls.filter((c) => c[0] === 'applyPlan').length, 0);
});

test('AC12-1d quest_plan: 비참여 동료를 담당으로 거부', () => {
  const { call } = setup({ quests: [baseQuest({ status: 'planning' })] });
  assert.equal(err(call('quest_plan', { questId: 'q1', rev: 1, items: [item('k1', { assignee: 'c' })] })), 'planBadAssignee');
});

test('AC9b-12 quest_plan은 planning·blocked(question|planApproval|noAdventurer)에서만 (D-Z15)', () => {
  const okStates = [['planning'], ['blocked', 'question'], ['blocked', 'planApproval'], ['blocked', 'noAdventurer']];
  const badStates = [['in_progress'], ['reviewing'], ['posted'], ['failed'], ['done'], ['blocked', 'budget'], ['blocked', 'memberPaused'], ['blocked', 'repeatedFailure']];
  for (const [status, blockedReason = null] of [...okStates, ...badStates]) {
    const { call } = setup({ quests: [baseQuest({ status, blockedReason })] });
    const r = call('quest_plan', { questId: 'q1', rev: 1, items: [item('k1')] });
    assert.equal(r.body.ok, okStates.some(([s, b]) => s === status && (b ?? null) === blockedReason), `${status}/${blockedReason}`);
    if (!r.body.ok) assert.equal(err(r), 'badStatus');
  }
});

test('AC9b-09·AC18-07 quest_plan: changed key·rev·budgetLeft를 돌려준다', () => {
  const { call, calls } = setup({ quests: [baseQuest({ status: 'planning' })] });
  const r = call('quest_plan', { questId: 'q1', rev: 1, items: [item('k1', { assignee: 'a' }), item('k2', { assignee: 'a', deps: ['k1'] }), item('k3')] });
  assert.equal(r.body.ok, true);
  assert.deepEqual(res(r), { changed: ['k2', 'k3'], rev: 2, budgetLeft: { assign: 20, plan: 2, turns: 40 } });
  assert.equal(calls.find((c) => c[0] === 'applyPlan')![3].humanTurn, false);
});

test('AC18-05 planFirst=false 20항목 계획 저장 → 배정 상한 30', () => {
  const { call } = setup({ quests: [baseQuest({ status: 'planning' })] });
  const r = call('quest_plan', { questId: 'q1', rev: 1, items: Array.from({ length: 20 }, (_, i) => item(`k${i}`)) });
  assert.equal(res(r).budgetLeft.assign, 30);
  assert.equal(res(r).budgetLeft.turns, 60);
});

test('AC18-17·AC18-18 quest_plan: humanTurn = boards.humanOnly(roomId, questId)', () => {
  for (const humanOnly of [true, false]) {
    const { call, calls, qs } = setup({ quests: [baseQuest({ status: 'planning' })], humanOnly });
    call('quest_plan', { questId: 'q1', rev: 1, items: [item('k1')] });
    assert.equal(calls.find((c) => c[0] === 'applyPlan')![3].humanTurn, humanOnly);
    assert.equal(qs.get('q1')!.budget.plan.used, humanOnly ? 0 : 1);
  }
});

test('cancel_sub: 미시작 sub만, 시작·종결은 거부', () => {
  const subs = [
    { id: 's1', planKey: 'k1', round: 1, status: 'queued' },
    { id: 's2', planKey: 'k1', round: 1, status: 'working', dispatchedAt: 5 },
    { id: 's3', planKey: 'k2', round: 1, status: 'reported' },
  ];
  const { call, calls } = setup({ quests: [baseQuest({ subs })] });
  assert.equal(err(call('cancel_sub', { questId: 'q1', rev: 1, subId: 's2' })), 'subStarted');
  assert.equal(err(call('cancel_sub', { questId: 'q1', rev: 1, subId: 's3' })), 'subClosed');
  assert.equal(err(call('cancel_sub', { questId: 'q1', rev: 1, subId: 'zz' })), 'noSuchSub');
  const r = call('cancel_sub', { questId: 'q1', rev: 1, subId: 's1' });
  assert.equal(r.body.ok, true);
  assert.deepEqual(calls.find((c) => c[0] === 'cancelSub'), ['cancelSub', 'q1', 's1', { rev: 1 }]);
});

test('AC18-20 cancel_sub abandon: 없음·queued·failed·cancelled만 받고 working·waiting·reported는 거부 (D-Z19b)', () => {
  const cases: [(Partial<ApiSub> & { cancelReason?: string })[], boolean][] = [
    [[], true],
    [[{ status: 'queued' }], true],
    [[{ status: 'failed' }], true],
    [[{ status: 'cancelled', cancelReason: 'removed' }], true],
    [[{ status: 'failed' }, { status: 'working', dispatchedAt: 1 }], false],
    [[{ status: 'waiting', dispatchedAt: 1 }], false],
    [[{ status: 'reported' }], false],
    [[{ status: 'working', dispatchedAt: 1, round: 0 }], true], // 지난 차수는 보지 않는다
  ];
  for (const [subs, want] of cases) {
    const q = baseQuest({ subs: subs.map((s, i) => ({ id: `s${i}`, planKey: 'k1', round: 1, ...s })) });
    const { call, calls } = setup({ quests: [q] });
    const r = call('cancel_sub', { questId: 'q1', rev: 1, planKey: 'k1', abandon: true });
    assert.equal(r.body.ok, want, JSON.stringify(subs));
    const queued = subs.findIndex((s) => s.status === 'queued');
    if (want) assert.deepEqual(calls.find((c) => c[0] === 'cancelSub'), ['cancelSub', 'q1', queued >= 0 ? `s${queued}` : null, { rev: 1, abandon: true, planKey: 'k1' }]);
    else assert.equal(err(r), 'subStarted');
  }
  const { call } = setup({ quests: [baseQuest()] });
  assert.equal(err(call('cancel_sub', { questId: 'q1', rev: 1, planKey: 'nope', abandon: true })), 'noSuchItem');
});

test('AC12-2·AC7-04 quest_update: done·cancelled 등은 badStatus', () => {
  const { call, calls } = setup({ quests: [baseQuest()] });
  for (const status of ['done', 'cancelled', 'in_progress', 'planning']) assert.equal(err(call('quest_update', { questId: 'q1', rev: 1, status })), 'badStatus', status);
  assert.equal(calls.filter((c) => c[0] === 'boardUpdate').length, 0);
});

test('AC6-01·AC6-02·AC6-03 quest_update reviewing: 살아 있는 sub 0일 때만, 파일은 하위 보고 파일만 (D-Z6)', () => {
  const subs = [
    { id: 's1', planKey: 'k1', round: 2, status: 'reported', files: ['a.md', 'b.png'] },
    { id: 's0', planKey: 'k1', round: 1, status: 'working', dispatchedAt: 1, files: ['old.md'] },
  ];
  const { call, calls } = setup({ quests: [baseQuest({ round: 2, subs })] });
  assert.equal(err(call('quest_update', { questId: 'q1', rev: 1, status: 'reviewing', result: { markdown: 'x', files: ['zzz.md'] } })), 'badResultFile');
  const r = call('quest_update', { questId: 'q1', rev: 1, status: 'reviewing', result: { markdown: '결과', files: ['a.md', 'old.md', 'a.md'] } });
  assert.equal(r.body.ok, true, '지난 차수 working sub는 판정에 넣지 않는다');
  assert.deepEqual(calls.find((c) => c[0] === 'boardUpdate')![2], { status: 'reviewing', result: { markdown: '결과', files: [{ subId: 's1', path: 'a.md' }, { subId: 's0', path: 'old.md' }] } });

  const alive = setup({ quests: [baseQuest({ subs: [{ id: 's1', planKey: 'k1', round: 1, status: 'queued' }] })] });
  assert.equal(err(alive.call('quest_update', { questId: 'q1', rev: 1, status: 'reviewing', result: { markdown: 'x' } })), 'subsAlive');
});

test('AC8-10 quest_update blocked(noAdventurer)는 info.byBoard, question은 질문 필수 (D-Z3)', () => {
  const { call, calls } = setup({ quests: [baseQuest()] });
  assert.equal(call('quest_update', { questId: 'q1', rev: 1, status: 'blocked', reason: 'noAdventurer', suggestJobs: [' 개발자 ', '개발자', ''] }).body.ok, true);
  assert.deepEqual(calls.find((c) => c[0] === 'boardUpdate')![2], { status: 'blocked', reason: 'noAdventurer', info: { byBoard: true }, suggestJobs: ['개발자'] });
  assert.equal(err(call('quest_update', { questId: 'q1', rev: 2, status: 'blocked', reason: 'question' })), 'badArgs');
  assert.equal(err(call('quest_update', { questId: 'q1', rev: 2, status: 'blocked', reason: 'budget' })), 'badReason');
  assert.equal(call('quest_update', { questId: 'q1', rev: 2, status: 'blocked', reason: 'question', question: ' 어느 폴더? ' }).body.ok, true);
  assert.deepEqual(calls.filter((c) => c[0] === 'boardUpdate')[1][2], { status: 'blocked', reason: 'question', question: '어느 폴더?' });
});

test('AC12-7 quest_update suggestParticipants: 다른 방·없는 id·이미 참여 중은 조용히 뺀다', () => {
  const { call, calls } = setup({ quests: [baseQuest()], agents: { r_a: [agent('a'), agent('b'), agent('c')], lobby: [agent('L')] } });
  const r = call('quest_update', { questId: 'q1', rev: 1, status: 'blocked', reason: 'noAdventurer', suggestParticipants: ['L', 'ghost', 'a', 'c', 'c'] });
  assert.equal(r.body.ok, true);
  assert.deepEqual(calls.find((c) => c[0] === 'boardUpdate')![2].suggestParticipants, ['c']);
  call('quest_update', { questId: 'q1', rev: 2, note: 'x', suggestParticipants: ['L'] });
  assert.deepEqual(calls.filter((c) => c[0] === 'boardUpdate')[1][2], { note: 'x', suggestParticipants: [] });
});

test('quest_update: note·title·failed', () => {
  const { call, calls } = setup({ quests: [baseQuest()] });
  assert.equal(err(call('quest_update', { questId: 'q1', rev: 1 })), 'badArgs', '빈 갱신');
  assert.equal(err(call('quest_update', { questId: 'q1', rev: 1, title: 'x'.repeat(81) })), 'badArgs');
  assert.equal(call('quest_update', { questId: 'q1', rev: 1, status: 'failed', error: ' 불가 ', title: ' 새 제목 ' }).body.ok, true);
  assert.deepEqual(calls.find((c) => c[0] === 'boardUpdate')![2], { status: 'failed', error: '불가', title: '새 제목' });
  for (const status of ['posted', 'reviewing']) {
    const x = setup({ quests: [baseQuest({ status })] });
    assert.equal(err(x.call('quest_update', { questId: 'q1', rev: 1, status: 'failed' })), 'badStatus', `failed from ${status} (5.2)`);
  }
  const closed = setup({ quests: [baseQuest({ status: 'done' })] });
  assert.equal(err(closed.call('quest_update', { questId: 'q1', rev: 1, note: 'x' })), 'questClosed');
});

test('AC19-07 roster: 참여 동료는 상세, 비참여는 id·이름·직업만 (AC12-1)', () => {
  const agents = { r_a: [agent('a', 'working', { queue: [{ questRef: { questId: 'q1' } }, { text: '개인' }] }), agent('b', 'offline', { queuePaused: true }), agent('c')] };
  const { call } = setup({ quests: [baseQuest()], agents });
  const r = res(call('roster', { questId: 'q1' }));
  assert.deepEqual(r.agents, [
    { id: 'a', name: 'Na', job: 'developer', status: 'working', queueQuest: 1, queueOther: 1, queuePaused: false, hp: 100, cwd: '/w', branch: 'main' },
    { id: 'b', name: 'Nb', job: 'developer', status: 'offline', queueQuest: 0, queueOther: 0, queuePaused: true, hp: 100, cwd: '/w', branch: 'main' },
  ]);
  assert.deepEqual(r.nonParticipants, [{ id: 'c', name: 'Nc', job: 'developer' }]);
  assert.equal(r.total, 3);
  assert.equal(r.shown, 3);
  const all = res(call('roster', {}));
  assert.deepEqual(all.agents.map((a: RosterAgent) => a.id), ['a', 'b'], 'questId 없으면 활성 퀘스트 참여자 합집합');
  assert.equal(err(call('roster', { questId: 'zz' })), 'noSuchQuest');
});

test('AC19-07 roster 로비: 합쳐 30명, 참여 동료 → 출근 중 우선 (부록 A-3)', () => {
  const lobby = Array.from({ length: 40 }, (_, i) => agent(`x${i}`, i < 30 ? 'offline' : 'idle'));
  lobby.push(agent('p1', 'offline'));
  const q = baseQuest({ roomId: 'lobby', participants: ['p1'] });
  const { call } = setup({ quests: [q], agents: { lobby } });
  const r = res(call('roster', { questId: 'q1' }, 'sec_l'));
  assert.equal(r.total, 41);
  assert.equal(r.shown, LOBBY_ROSTER_MAX);
  assert.deepEqual(r.agents.map((a: RosterAgent) => a.id), ['p1']);
  const names = r.nonParticipants.map((a: RosterAgent) => a.id);
  for (let i = 30; i < 40; i++) assert.ok(names.includes(`x${i}`), `출근 중 x${i}`);
  assert.equal(names.length, 29);
  assert.ok(!('status' in r.nonParticipants[0]));
});

test('quest_list·quest_get: 활성 + 최근 종료 5건, publicQuest', () => {
  const quests = [baseQuest(), ...Array.from({ length: 7 }, (_, i) => baseQuest({ id: `d${i}`, status: 'done', updatedAt: i }))];
  const { call } = setup({ quests });
  const list = res(call('quest_list', {})).quests;
  assert.deepEqual(list.map((q: { id: string }) => q.id), ['q1', 'd6', 'd5', 'd4', 'd3', 'd2']);
  assert.deepEqual(list[0], { id: 'q1', title: 'Q', status: 'in_progress', blockedReason: null, round: 1, planFirst: false, approved: false, loop: null, rev: 1, bodyRev: 0, budgetLeft: { assign: 20, plan: 3, turns: 40 } });
  assert.deepEqual(res(call('quest_get', { questId: 'q1' })), { quest: { id: 'q1', public: true }, rev: 1, bodyRev: 0 }, 'rev·bodyRev는 최상위에도');
});

test('store가 거부하면 그 code를 그대로 싣는다', () => {
  const { api } = setup();
  const store = partialStore({ get: () => baseQuest({ status: 'planning' }), applyPlan: () => ({ ok: false, error: { code: 'tooMany', detail: 1 }, events: [], effects: [] }) });
  const a = createBoardApi({ store, boards: { authenticate: () => 'r_a', inflight: () => ({}), noteCall() {} }, rosterOf: () => [] });
  const r = a.handle({ secret: 's', tool: 'quest_plan', args: { questId: 'q1', rev: 1, items: [item('k1')] } });
  assert.equal(errOf(r).code, 'tooMany');
  assert.equal(errOf(r).detail, 1);
  void api;
});

test('TOOL_SCHEMAS: 도구 8개 이름이 READ·WRITE와 같고 필수 인자가 handle과 맞다', async () => {
  const { TOOL_SCHEMAS } = await import('../server/board-api.js');
  assert.deepEqual(Object.keys(TOOL_SCHEMAS).sort(), [...READ_TOOLS, ...WRITE_TOOLS].sort());
  assert.deepEqual(TOOL_SCHEMAS.assign.inputSchema.required, ['questId', 'planKey', 'bodyRev', 'rev']);
  for (const t of WRITE_TOOLS) assert.ok(TOOL_SCHEMAS[t].inputSchema.required.includes('rev'), t);
});

test('D-Z22 assign: failed 항목을 다른 참여 동료에게 재배정하면 createSub에 새 agentId', () => {
  const q = baseQuest({ subs: [{ id: 's0', planKey: 'k1', round: 1, status: 'failed', agentId: 'a' }] });
  const { call, calls } = setup({ quests: [q] });
  const r = call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1, agentId: 'b' });
  assert.equal(r.body.ok, true);
  assert.equal(calls.find((c) => c[0] === 'createSub')![2].agentId, 'b');
});

test('D-Z23 assign: blocked(repeatedFailure) 항목은 needsDecision, 다른 항목은 허용', () => {
  const q = baseQuest({ status: 'blocked', blockedReason: 'repeatedFailure', blockedInfo: { subId: 's0', planKey: 'k1', count: 2 }, plan: { items: [item('k1', { assignee: 'a' }), item('k3', { assignee: 'b' })] } });
  const { call } = setup({ quests: [q] });
  assert.equal(err(call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 })), 'needsDecision');
  assert.equal(call('assign', { questId: 'q1', planKey: 'k3', bodyRev: 0, rev: 1 }).body.ok, true);
});

test('D-Z25 assign: 배정 예산 소진 시도 → budgetAssign 거부 + store.budgetBlock(assign), 이미 blocked(budget)이면 부르지 않는다', () => {
  for (const [status, blockedReason, want] of [['in_progress', null, 1], ['blocked', 'memberOffline', 1], ['blocked', 'budget', 0]] as [string, string | null, number][]) {
    const calls: Call[] = [];
    const q = baseQuest({ status, blockedReason, budget: { ...newBudget(1), assign: { used: 20 } } });
    const store = partialStore({ get: () => q, budgetBlock: (id, kind) => { calls.push([id, kind]); return { ok: true, events: [], effects: [{ t: 'broadcastQuest', questId: id }] }; } });
    const a = createBoardApi({ store, boards: { authenticate: () => 'r_a', inflight: () => ({}), noteCall() {} }, rosterOf: () => [] });
    const r = a.handle({ secret: 's', tool: 'assign', args: { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 } });
    assert.equal(errOf(r).code, 'budgetAssign');
    assert.equal(calls.length, want, status);
    if (want) {
      assert.deepEqual(calls[0], ['q1', 'assign']);
      assert.deepEqual(r.effects, [{ t: 'broadcastQuest', questId: 'q1' }]);
    }
  }
});

test('D-Z25 assign: 상한에 딱 닿는 배정(19→20)은 막지 않는다', () => {
  const { call, qs } = setup({ quests: [baseQuest({ budget: { ...newBudget(1), assign: { used: 19 } } })] });
  const r = call('assign', { questId: 'q1', planKey: 'k1', bodyRev: 0, rev: 1 });
  assert.equal(r.body.ok, true);
  assert.equal(res(r).budgetLeft.assign, 0);
  assert.equal(qs.get('q1')!.status, 'in_progress');
});

test('D-Z25 quest_plan: 계획 예산 소진 시도 → budgetPlan + budgetBlock(plan), 사람 행동만인 턴은 통과', () => {
  for (const humanOnly of [false, true]) {
    const calls: Call[] = [];
    const q = baseQuest({ status: 'planning', budget: { ...newBudget(1), plan: { used: 3 } } });
    const store = partialStore({
      get: () => q,
      budgetBlock: (id, kind) => { calls.push(['budgetBlock', id, kind]); return { ok: true, events: [], effects: [] }; },
      applyPlan: (id) => { calls.push(['applyPlan', id]); return { ok: true, quest: { ...q, rev: 2 }, events: [], effects: [] }; },
    });
    const a = createBoardApi({ store, boards: { authenticate: () => 'r_a', inflight: () => ({}), noteCall() {}, humanOnly: () => humanOnly }, rosterOf: () => [] });
    const r = a.handle({ secret: 's', tool: 'quest_plan', args: { questId: 'q1', rev: 1, items: [item('k1')] } });
    if (humanOnly) {
      assert.equal(r.body.ok, true, 'AC18-17 사람 행동만인 턴');
      assert.deepEqual(calls, [['applyPlan', 'q1']]);
    } else {
      assert.equal(errOf(r).code, 'budgetPlan');
      assert.deepEqual(calls, [['budgetBlock', 'q1', 'plan']], 'applyPlan은 부르지 않는다');
    }
  }
});

test('D-Z25 quest_plan: 계획 예산 2/3에서 세 번째 계획은 받는다(상한에 닿는 순간은 막지 않음)', () => {
  const { call } = setup({ quests: [baseQuest({ status: 'planning', budget: { ...newBudget(1), plan: { used: 2 } } })] });
  const r = call('quest_plan', { questId: 'q1', rev: 1, items: [item('k1')] });
  assert.equal(r.body.ok, true);
  assert.equal(res(r).budgetLeft.plan, 0);
});
