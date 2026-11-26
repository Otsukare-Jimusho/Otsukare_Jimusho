// 자동 반복 퀘스트 · 랄프 모드(loop.fresh) 통합 수락 테스트: 실제 서버 + 가짜 게시판·동료
//  - 게시판이 quest_next_round로 연 2차는 planFirst여도 승인 없이 진행한다
//  - 랄프 모드면 동료의 그 차수 첫 하위 의뢰 전에 /clear를 보내고, SessionStart(clear)를 받은 뒤 지난 차수 기록을 붙인 의뢰를 넣는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, cmd, quest, questAfter, statusIs, plan, assign, ok, boardTurn, endTurn, peer, pastes, rid } from './helpers/quest-flow.js';

const SUMMARY_1 = '1차: 로그인 테스트 3개 중 2개 통과, test/login.spec.ts의 토큰 만료 케이스가 실패';

async function firstRound(h, { fresh }) {
  const r = await room(h, '반복방', ['Ann']);
  const id = r.ids[0];
  const a = await cmd(h, 'postQuest', { roomId: r.roomId, text: '로그인 테스트가 모두 통과할 때까지 고쳐 줘', planFirst: true, participants: [id], loop: fresh ? { max: 3, fresh: true } : 3, requestId: rid('post') });
  assert.equal(a.ok, true, JSON.stringify(a.error));
  const questId = a.questId;
  await questAfter(h, questId, statusIs('planning'));
  await plan(r.board, questId, [{ key: 'fix', title: '테스트 고치기', text: '로그인 테스트 고치기', assignee: id, deps: [] }]);
  await questAfter(h, questId, statusIs('blocked', 'planApproval'));
  assert.equal((await cmd(h, 'approvePlan', { questId })).ok, true, '첫 차수는 사람이 승인');
  const s1 = ok(await assign(r.board, questId, 'fix'));
  // 처음 출근한 동료는 대화 기록이 없으므로 /clear 없이 바로 넣는다
  const buf1 = await h.waitInput(id, (_b, text) => pastes(text).some((p) => p.includes(s1.subId)));
  const p1 = pastes(buf1.toString('utf8'));
  assert.ok(!p1.some((p) => p.trim() === '/clear'), '기록 없는 대화에는 /clear를 보내지 않는다');
  const prompt1 = p1.find((p) => p.includes(s1.subId));
  if (fresh) {
    assert.match(prompt1, /## 작업 기록 \(자동 반복 퀘스트 1차 · 새 세션\)/);
    assert.match(prompt1, /마지막 답에 이어받을 사람을 위한 기록/);
  } else assert.doesNotMatch(prompt1, /## 작업 기록/);
  await peer(h, id).prompt(prompt1);
  await peer(h, id).raw({ hook_event_name: 'Stop', last_assistant_message: SUMMARY_1 });
  await h.agentAfter(id, (x) => x.status === 'idle');
  await endTurn(r.board);
  // 2차 열기: 묶음(sub.completed)을 받은 턴에서 quest_next_round
  const res = await boardTurn(r.board, async (b) => {
    const q = ok(await b.questGet(questId)).quest;
    assert.deepEqual({ max: q.loop.max, used: q.loop.used, fresh: !!q.loop.fresh }, { max: 3, used: 0, fresh });
    return ok(await b.call('quest_next_round', { questId, rev: q.rev, reason: '토큰 만료 케이스가 아직 실패' }));
  });
  assert.equal(res.round, 2);
  await questAfter(h, questId, (q) => q.round === 2 && q.status === 'planning');
  await plan(r.board, questId, [{ key: 'fix', title: '토큰 만료 고치기', text: '토큰 만료 케이스 고치기', assignee: id, deps: [] }]);
  await questAfter(h, questId, statusIs('in_progress'));
  assert.equal(quest(h, questId).plan.approved, true, '게시판이 연 차수는 승인 없이 진행');
  return { ...r, id, questId };
}

test('랄프 모드: 2차 첫 하위 의뢰 전에 /clear → SessionStart(clear) 뒤 지난 차수 기록을 붙여 넣는다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await firstRound(h, { fresh: true });
    const seen = (await h.fakeInput(r.id)).length;
    const s2 = ok(await assign(r.board, r.questId, 'fix'));
    await h.waitInput(r.id, (_b, text) => pastes(text).some((p) => p.trim() === '/clear'), { from: seen });
    // SessionStart(clear) 전에는 의뢰를 넣지 않는다
    await new Promise((res) => setTimeout(res, 500));
    assert.ok(!pastes((await h.fakeInput(r.id)).subarray(seen).toString('utf8')).some((p) => p.includes(s2.subId)), '/clear 완료 전에는 기다린다');
    assert.equal(h.agent(r.id).queue.length, 1);
    await peer(h, r.id).raw({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' });
    const buf = await h.waitInput(r.id, (_b, text) => pastes(text).some((p) => p.includes(s2.subId)), { from: seen });
    const prompt2 = pastes(buf.toString('utf8')).find((p) => p.includes(s2.subId));
    assert.match(prompt2, /## 작업 기록 \(자동 반복 퀘스트 2차 · 새 세션\)/);
    assert.match(prompt2, /### 1차/);
    assert.ok(prompt2.includes(SUMMARY_1), '1차 보고 요약');
    assert.match(prompt2, /다음 차수로 넘긴 이유: 토큰 만료 케이스가 아직 실패/);
    const a = h.agent(r.id);
    assert.equal(a.queue.length, 0);
  } finally { await h.close(); }
});

test('랄프 모드: SessionStart(clear)가 오지 않으면 시간이 지난 뒤 지금 대화로 넣는다', { ...T, skip: SKIP }, async () => {
  const h = await questServer({ env: { JIMUSHO_FRESH_CLEAR_MS: '1500' } });
  try {
    const r = await firstRound(h, { fresh: true });
    const seen = (await h.fakeInput(r.id)).length;
    const s2 = ok(await assign(r.board, r.questId, 'fix'));
    const buf = await h.waitInput(r.id, (_b, text) => pastes(text).some((p) => p.includes(s2.subId)), { from: seen, timeoutMs: 10000 });
    const ps = pastes(buf.toString('utf8'));
    assert.ok(ps.findIndex((p) => p.trim() === '/clear') < ps.findIndex((p) => p.includes(s2.subId)), '/clear 뒤에 넣는다');
  } finally { await h.close(); }
});

test('자동 반복(랄프 모드 아님): 2차 의뢰는 /clear 없이 같은 대화로, 기록도 붙이지 않는다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await firstRound(h, { fresh: false });
    const seen = (await h.fakeInput(r.id)).length;
    const s2 = ok(await assign(r.board, r.questId, 'fix'));
    const buf = await h.waitInput(r.id, (_b, text) => pastes(text).some((p) => p.includes(s2.subId)), { from: seen });
    const ps = pastes(buf.toString('utf8'));
    assert.ok(!ps.some((p) => p.trim() === '/clear'));
    assert.doesNotMatch(ps.find((p) => p.includes(s2.subId)), /## 작업 기록/);
  } finally { await h.close(); }
});
