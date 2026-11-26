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
import { loopRecord } from '../server/loop-record.js';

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
  assert.deepEqual(env.q(id).loop, { max: 3, used: 0, boardRound: false, fresh: false });
  env.runRound(id, { approve: true });

  const list = ok(env.call('quest_list', {}));
  assert.deepEqual(list.quests[0].loop, { max: 3, used: 0, left: 3, fresh: false });

  const r = ok(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '테스트 2개가 아직 실패' }));
  assert.equal(r.round, 2);
  assert.equal(r.loopLeft, 2);
  assert.equal(env.q(id).status, 'planning');
  assert.equal(env.q(id).round, 2);
  assert.deepEqual(env.q(id).loop, { max: 3, used: 1, boardRound: true, fresh: false });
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
  assert.deepEqual(env.q(id).loop, { max: 1, used: 0, boardRound: false, fresh: false });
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
  assert.deepEqual(normalizeLoop({ max: 4, used: 2, boardRound: true }), { max: 4, used: 2, boardRound: true, fresh: false });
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

test('랄프 모드: 동료마다 그 차수 첫 하위 의뢰에만 fresh, 같은 차수 재배정은 대화를 잇는다', () => {
  const env = setup();
  const id = env.post({ loop: { max: 2, fresh: true, used: 9, boardRound: true }, planFirst: false });
  assert.deepEqual(env.q(id).loop, { max: 2, used: 0, boardRound: false, fresh: true }, '게시 입력은 max·fresh만 받는다');
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: [{ key: 'k1', title: '1', assignee: 'a' }, { key: 'k2', title: '2', assignee: 'a' }, { key: 'k3', title: '3', assignee: 'b' }] }));
  const enq = (r: ApiResponse) => (r.effects || []).find((e) => e.t === 'enqueue') as { fresh?: boolean } | undefined;
  const a1 = env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev });
  const a2 = env.call('assign', { questId: id, planKey: 'k2', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev });
  const b1 = env.call('assign', { questId: id, planKey: 'k3', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev });
  assert.equal(enq(a1)?.fresh, true, 'a의 1차 첫 의뢰');
  assert.equal(enq(a2)?.fresh, undefined, 'a의 같은 차수 두 번째 의뢰');
  assert.equal(enq(b1)?.fresh, true, 'b의 1차 첫 의뢰');
  for (const s of env.q(id).subs) env.store.subTerminal(s.id, { status: 'reported', summary: '끝' });
  ok(env.call('quest_next_round', { questId: id, rev: env.q(id).rev, reason: '아직' }));
  ok(env.call('quest_plan', { questId: id, rev: env.q(id).rev, items: [{ key: 'k1', title: '1', assignee: 'a' }] }));
  assert.equal(enq(env.call('assign', { questId: id, planKey: 'k1', bodyRev: env.q(id).bodyRev, rev: env.q(id).rev }))?.fresh, true, '2차 첫 의뢰는 다시 fresh');

  const plain = env.post({ loop: 2, planFirst: false });
  ok(env.call('quest_plan', { questId: plain, rev: env.q(plain).rev, items: [{ key: 'k1', title: '1', assignee: 'a' }] }));
  assert.equal(enq(env.call('assign', { questId: plain, planKey: 'k1', bodyRev: env.q(plain).bodyRev, rev: env.q(plain).rev }))?.fresh, undefined, '랄프 모드가 아니면 없음');
});

test('랄프 모드 작업 기록: 지난 차수 보고 요약·넘긴 이유, 길면 오래된 차수부터 뺀다', () => {
  const t = (k: string, p?: Record<string, unknown>) => `${k}${p ? JSON.stringify(p) : ''}`;
  const q = {
    round: 3,
    subs: [
      { round: 1, planKey: 'fix', agentId: 'a', status: 'done', summary: '1차 요약', files: ['x.ts'] },
      { round: 1, planKey: 'doc', agentId: 'b', status: 'cancelled', summary: '취소됨' },
      { round: 2, planKey: 'fix', agentId: 'a', status: 'failed', summary: '' },
      { round: 3, planKey: 'fix', agentId: 'a', status: 'queued', summary: '' },
    ],
    timeline: [
      { kind: 'boardNote', round: 2, loop: 1, text: '테스트 실패' },
      { kind: 'boardNote', round: 2, text: '그냥 메모' },
      { kind: 'boardNote', round: 3, loop: 2, text: '또 실패' },
    ],
  };
  const out = loopRecord(q, { t, nameOf: (id) => id.toUpperCase() });
  assert.ok(out.startsWith('\n\nqb.loopRecord.head{"round":3}'));
  assert.ok(out.includes('- [fix] A · qb.loopRecord.st.reported: 1차 요약 qb.loopRecord.files{"files":"x.ts"}'));
  assert.ok(!out.includes('취소됨'), '취소된 sub는 뺀다');
  assert.ok(out.includes('- [fix] A · qb.loopRecord.st.failed: qb.loopRecord.noSummary'));
  assert.ok(out.includes('qb.loopRecord.reason{"text":"테스트 실패"}') && out.includes('qb.loopRecord.reason{"text":"또 실패"}'));
  assert.ok(!out.includes('그냥 메모'), '다음 차수를 연 사유만');
  assert.ok(out.indexOf('{"n":1}') < out.indexOf('{"n":2}'), '오래된 차수가 먼저');
  assert.ok(out.endsWith('qb.loopRecord.ask'));
  const short = loopRecord(q, { t, max: 150 });
  assert.ok(short.includes('qb.loopRecord.omitted{"n":1}') && short.includes('{"n":2}') && !short.includes('1차 요약'), '최근 차수만 남긴다');
  const first = loopRecord({ round: 1, subs: [], timeline: [] }, { t });
  assert.equal(first, '\n\nqb.loopRecord.head{"round":1}\n\nqb.loopRecord.ask', '1차는 기록 없이 안내만');
});
