// AC19 참여 동료 (qa2 통합 수락 테스트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, post, questAfter, statusIs, plan, assign, ok, rejected, cmd, queueItem, boardTurn } from './helpers/quest-flow.js';

async function planned(h, { members, participants, offline = [] }) {
  const r = await room(h, '블로그팀', members, { offline });
  const pids = participants(r.ids);
  const a = await post(h, { roomId: r.roomId, participants: pids, planFirst: false });
  await questAfter(h, a.questId, statusIs('planning'));
  await plan(r.board, a.questId, pids.map((id, i) => ({ key: `k${i + 1}`, title: `일 ${i + 1}`, text: `일 ${i + 1}`, assignee: id, deps: [] })));
  return { ...r, questId: a.questId, pids };
}

test('AC19-02·03 퇴근 중 참여 동료는 assign 때 출근(questOnly), 큐 앞의 개인 의뢰는 남는다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await planned(h, { members: ['Cy'], participants: (ids) => ids, offline: ['Cy'] });
    const cy = r.ids[0];
    h.send({ type: 'order', id: cy, text: '개인 의뢰 P', requestId: 'p-1' });
    await h.agentAfter(cy, (a) => (a.queue ?? []).length === 1);
    const runs0 = (await h.fakeRuns()).filter((x) => x.env.JIMUSHO_AGENT_ID === cy).length;
    const from = h.messages.length;
    const s = ok(await assign(r.board, r.questId, 'k1'));
    const a = await h.agentAfter(cy, (x) => x.status !== 'offline' && x.questOnly);
    // 회귀(qa1 dev4 리뷰): summon이 scheduler에 들어가기 전에 판정이 돌면 memberOffline이 깜빡인다 → 한 번도 방송되면 안 된다
    const flashed = h.messages.slice(from).some((m) => m.type === 'quest' && m.quest.id === r.questId && m.quest.blockedReason === 'memberOffline');
    assert.equal(flashed, false, 'assign 직후 memberOffline이 방송됨(summon → scheduler 순서 확인)');
    assert.equal(a.heldPersonal, 1);
    assert.ok((await h.fakeRuns()).filter((x) => x.env.JIMUSHO_AGENT_ID === cy).length > runs0);
    assert.ok((h.agent(cy).queue ?? []).some((it) => it.text?.includes('개인 의뢰 P')));
    assert.ok(queueItem(h, cy, s.subId) || h.agent(cy).currentTask, '하위 의뢰가 큐 또는 실행 중');
  } finally { await h.close(); }
});

test('AC19-04·05 직접 퇴근 참여 동료는 깨우지 않는다 → memberOffline, 재시작 뒤에도 유지', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  let closed = false;
  try {
    const r = await room(h, '블로그팀', ['Dan']);
    const dan = r.ids[0];
    const a = await post(h, { roomId: r.roomId, participants: [dan], planFirst: false });
    await h.dismiss(dan); // 게시 뒤 직접 퇴근 → dismissedByUser
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(r.board, a.questId, [{ key: 'k1', title: '일', text: '일', assignee: dan, deps: [] }]);
    ok(await assign(r.board, a.questId, 'k1'));
    await questAfter(h, a.questId, statusIs('blocked', 'memberOffline'));
    assert.equal(h.agent(dan).status, 'offline');
    await h.close({ keepDir: true });
    closed = true;
    const h2 = await questServer({ reuseDir: h.dir });
    try {
      await h2.snapshot();
      assert.equal(h2.agent(dan).dismissedByUser, true);
      assert.equal(h2.agent(dan).status, 'offline');
    } finally { await h2.close(); } // keepDir 없이 닫으므로 임시 폴더도 지운다
  } finally { if (!closed) await h.close(); }
});

test('AC19-01·07·08 roster: 참여 동료는 상태·큐, 비참여는 이름·직업만, 비참여에게 assign 거부', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await planned(h, { members: ['Ann', 'Dan'], participants: (ids) => [ids[0]] });
    const roster = ok(await r.board.roster());
    const dan = r.ids[1];
    const np = roster.nonParticipants.find((x) => x.id === dan);
    assert.deepEqual(Object.keys(np).sort(), ['id', 'job', 'name']);
    const q = ok(await r.board.questGet(r.questId));
    const bad = await boardTurn(r.board, (b) => b.assign({ questId: r.questId, planKey: 'k1', agentId: dan, text: 'x', bodyRev: q.bodyRev, rev: q.rev }));
    assert.ok(rejected(bad));
  } finally { await h.close(); }
});

test('AC19-13 참여에서 빼기 → 미시작 sub는 cancelled(removed), 진행 중인 것은 끝까지', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await planned(h, { members: ['Ann', 'Bo'], participants: (ids) => ids });
    const s2 = ok(await assign(r.board, r.questId, 'k2'));
    assert.equal((await cmd(h, 'setQuestParticipants', { questId: r.questId, add: [], remove: [r.ids[1]] })).ok, true);
    const q = await questAfter(h, r.questId, (x) => x.subs.find((s) => s.id === s2.subId)?.status === 'cancelled');
    assert.equal(q.subs.find((s) => s.id === s2.subId).cancelReason, 'removed');
    assert.equal(queueItem(h, r.ids[1], s2.subId), null);
  } finally { await h.close(); }
});

test.todo('AC19-06 기본값 그대로 게시하면 직접 퇴근 유지, 직접 체크해 게시하면 해제 (AC3-14·15와 같은 규칙)');
test.todo('AC19-10·11 questOnly 동료에게 resolveConflicts·order·resumeQueue·summon·newConversation → 보류 해제');
test.todo('AC19-12·17 일시정지 참여 동료는 출근시키지 않고 memberPaused로만 센다');
test.todo('AC19-14 카드 고용하기(hire.questId)로 고용한 동료는 자동 참여');
test.todo('AC19-15·21 직접 출근시킨 참여 동료가 크래시 → 백오프 재출근(questOnly), 백오프 중엔 offline 아님 (D-Z17)');
test.todo('AC19-16 터미널 /exit(코드 0) → dismissedByUser → memberOffline, in_progress에 멈춰 있지 않음');
test.todo('AC19-18 memberOffline에서 출근시키기 → dismissedByUser 해제, questOnly 없음, blocked 해제');
test.todo('AC19-19 소속 변경: 이동·복원 moved, 해고·영구 삭제 fired, 방 삭제 quest (D-Z14)');
