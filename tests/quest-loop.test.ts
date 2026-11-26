// 자동 반복 퀘스트(loop): 게시판이 quest_next_round로 다음 차수를 열고, 그 차수 계획은 승인 없이 진행한다
//  board-api.js × 실제 quests.js (boards만 가짜)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuestStore, normalizeLoop, normalizeQuest, LOOP_MAX } from '../server/quests.js';
import { createBoardApi, TOOL_SCHEMAS, WRITE_TOOLS } from '../server/board-api.js';
import type { ApiResponse, RosterAgent } from '../server/board-api.js';
import type { QuestAgent } from '../server/quests.js';
import { postSig, clampLoop, LOOP_MAX as UI_LOOP_MAX, LOOP_DEFAULT as UI_LOOP_DEFAULT } from '../public/quest-ui.js';
import { LOOP_DEFAULT } from '../server/quests.js';

function setup() {
  const rooms: Record<string, string[]> = { R: ['a', 'b'] };
  const agents: Record<string, QuestAgent & RosterAgent> = {};
  for (const id of rooms.R!) agents[id] = { id, name: id.toUpperCase(), job: 'dev', status: 'idle', queuePaused: false, dismissedByUser: false, queue: [] };
  const world = { lobbyId: 'lobby', roomExists: (id: string) => id in rooms, roomName: (id: string) => `room-${id}`, roomMembers: (id: string) => rooms[id] || [], agent: (id: string) => agents[id] || null };
  const store = createQuestStore({ dataDir: null, now: () => 1_000_000, world, setTimeout: () => ({}), clearTimeout: () => {}, settings: () => ({}) });
  const boards = { authenticate: (s: string) => (s === 'sR' ? 'R' : null), inflight: () => ({ batchId: 'b_1', calls: 0 }), noteCall() {}, onHello() {}, humanOnly: () => false };
  const api = createBoardApi({ store, boards, rosterOf: (roomId) => (rooms[roomId] || []).map((id) => agents[id]), settings: () => ({}) });
  const call = (tool: string, args: Record<string, unknown>) => api.handle({ secret: 'sR', tool, args });
  let n = 0;
  const post = (extra: Record<string, unknown> = {}) => {
    const r = store.command('postQuest', { roomId: 'R', text: '테스트가 모두 통과할 때까지', participants: ['a', 'b'], planFirst: true, requestId: `r${++n}`, ...extra });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    return r.questId!;
  };
  const q = (id: string) => store.get(id)!;
  // 한 차수: 계획 → (필요하면 승인) → 배정 → 보고
  const runRound = (id: string, { approve }: { approve: boolean }) => {
    ok(call('quest_plan', { questId: id, rev: q(id).rev, items: [{ key: 'fix', title: '고치기', assignee: 'a' }] }));
    if (approve) {
      assert.equal(q(id).blockedReason, 'planApproval');
      assert.equal(store.command('approvePlan', { questId: id, rev: q(id).rev }).ok, true);
    }
    assert.equal(q(id).status, 'in_progress', `${q(id).round}차 진행`);
    const { subId } = ok(call('assign', { questId: id, planKey: 'fix', bodyRev: q(id).bodyRev, rev: q(id).rev }));
    store.subTerminal(subId, { status: 'reported', summary: '일부만 통과' });
  };
  return { store, call, post, q, runRound };
}
const ok = (r: ApiResponse) => { assert.ok(r.body.ok, JSON.stringify(r.body)); return r.body.result; };
const code = (r: ApiResponse) => (r.body.ok ? undefined : r.body.error.code);

test('자동 반복: 첫 차수만 승인하고, 게시판이 연 다음 차수는 승인 없이 진행한다', () => {
  const env = setup();
  const id = env.post({ loop: 3 });
  assert.deepEqual(env.q(id).loop, { max: 3, used: 0, boardRound: false });
  env.runRound(id, { approve: true });

  const list = ok(env.call('quest_list', {}));
  assert.deepEqual(list.quests[0].loop, { max: 3, used: 0, left: 3 });

  const r = ok(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '테스트 2개가 아직 실패' }));
  assert.equal(r.round, 2);
  assert.equal(r.loopLeft, 2);
  assert.equal(env.q(id).status, 'planning');
  assert.equal(env.q(id).round, 2);
  assert.deepEqual(env.q(id).loop, { max: 3, used: 1, boardRound: true });
  assert.ok(env.q(id).timeline.some((e) => e.kind === 'boardNote' && e.text === '테스트 2개가 아직 실패' && e.round === 2), '사유가 타임라인에 남는다');

  env.runRound(id, { approve: false }); // planFirst여도 승인 없이 in_progress
  assert.equal(env.q(id).plan.approved, true);
});

test('자동 반복: 횟수 상한에 닿으면 loopLimit, reviewing으로만 끝낼 수 있다', () => {
  const env = setup();
  const id = env.post({ loop: 1, planFirst: false });
  env.runRound(id, { approve: false });
  ok(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '아직' }));
  env.runRound(id, { approve: false });
  assert.equal(code(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '또' })), 'loopLimit');
  assert.equal(env.q(id).round, 2);
  ok(env.call('quest_update', { questId: id, rev: env.q(id).rev, status: 'reviewing', result: { markdown: '남은 것: 테스트 1개' } }));
  assert.equal(env.q(id).status, 'reviewing');
});

test('자동 반복: 사람이 보완 요청으로 연 차수는 다시 승인을 받고 사용 횟수가 0으로 돌아간다', () => {
  const env = setup();
  const id = env.post({ loop: 1 });
  env.runRound(id, { approve: true });
  ok(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '아직' }));
  env.runRound(id, { approve: false });
  ok(env.call('quest_update', { questId: id, rev: env.q(id).rev, status: 'reviewing', result: { markdown: '결과' } }));
  assert.equal(env.store.command('reopenQuest', { questId: id, rev: env.q(id).rev, text: '방향을 바꿔서 다시' }).ok, true);
  assert.deepEqual(env.q(id).loop, { max: 1, used: 0, boardRound: false });
  env.runRound(id, { approve: true });
  ok(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '다시 반복' }));
  assert.equal(env.q(id).round, 4);
});

test('자동 반복: 거부 조건 (loop 없음 · sub 진행 중 · 사유 없음 · 상태)', () => {
  const env = setup();
  const plain = env.post({ planFirst: false });
  assert.equal(env.q(plain).loop, null);
  env.runRound(plain, { approve: false });
  assert.equal(code(env.call('quest_next_round', { questId: plain, rev: env.q(plain).rev, reason: 'x' })), 'noLoop');

  const id = env.post({ loop: 2, planFirst: false });
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: [{ key: 'fix', title: '고치기', assignee: 'a' }] }));
  ok(env.call('assign', { questId: id, planKey: 'fix', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev }));
  assert.equal(code(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: 'x' })), 'subsAlive');
  const sub = env.q(id).subs[0]!;
  env.store.subTerminal(sub.id, { status: 'reported', summary: '끝' });
  assert.equal(code(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '  ' })), 'badArgs');
  assert.equal(code(env.call('quest_next_round', { questId: id, rev: env.q(id).rev - 1, reason: 'x' })), 'staleRev');
  ok(env.call('quest_update', { questId: id, rev: env.q(id).rev, status: 'reviewing', result: { markdown: '결과' } }));
  assert.equal(code(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: 'x' })), 'badState', 'reviewing에서는 사람이 정한다');
});

test('자동 반복: 게시 입력 검증과 저장 정규화', () => {
  const env = setup();
  for (const loop of [0, -1, 1.5, 'abc']) {
    const r = env.store.command('postQuest', { roomId: 'R', text: 'x', participants: ['a'], requestId: `bad${String(loop)}`, loop });
    assert.equal(r.ok, false, String(loop));
    assert.equal((r.error as { k?: string }).k, 'qb.quests.err.badLoop');
  }
  assert.equal(env.q(env.post({ loop: 99 })).loop!.max, LOOP_MAX, '상한으로 자른다');
  assert.equal(env.q(env.post({ loop: false })).loop, null);
  assert.deepEqual(normalizeLoop({ max: 4, used: 2, boardRound: true }), { max: 4, used: 2, boardRound: true });
  assert.equal(normalizeLoop(null), null);
  const saved = normalizeQuest({ id: 'q_1', roomId: 'R', status: 'planning' });
  assert.equal(saved!.loop, null, '옛 저장 파일은 반복 없음');
});

test('자동 반복: 도구 목록·화면 상수', () => {
  assert.ok(WRITE_TOOLS.includes('quest_next_round'));
  assert.deepEqual((TOOL_SCHEMAS as Record<string, { inputSchema: { required: string[] } }>).quest_next_round!.inputSchema.required, ['questId', 'rev', 'reason']);
  assert.equal(UI_LOOP_MAX, LOOP_MAX);
  assert.equal(UI_LOOP_DEFAULT, LOOP_DEFAULT);
  assert.equal(clampLoop('7'), 7);
  assert.equal(clampLoop(''), LOOP_DEFAULT);
  assert.equal(clampLoop(500), LOOP_MAX);
  const base = { roomId: 'R', title: 't', text: 'x', planFirst: true, participants: ['a'] };
  assert.equal(postSig(base), postSig({ ...base, loop: 0 }), '반복 없는 게시는 서명이 그대로');
  assert.notEqual(postSig(base), postSig({ ...base, loop: 5 }));
});
