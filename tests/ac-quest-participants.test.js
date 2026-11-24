// AC19 참여 동료 (qa2 통합 수락 테스트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, post, questAfter, statusIs, plan, assign, ok, rejected, cmd, queueItem, boardTurn, peer, subPrompt, trackBoard, quest, makeBusy, runSub } from './helpers/quest-flow.js';

async function planned(h, { members, participants, offline = [] }) {
  const r = await room(h, '블로그팀', members, { offline });
  const pids = participants(r.ids);
  const a = await post(h, { roomId: r.roomId, participants: pids, planFirst: false });
  await questAfter(h, a.questId, statusIs('planning'));
  await plan(r.board, a.questId, pids.map((id, i) => ({ key: `k${i + 1}`, title: `일 ${i + 1}`, text: `일 ${i + 1}`, assignee: id, deps: [] })));
  return { ...r, questId: a.questId, pids };
}

test('AC19-02·03 퇴근 중 참여 동료는 assign 때 출근(questOnly), 큐 앞의 개인 의뢰는 남는다', { ...T, skip: SKIP }, async () => {
  // 큐에 개인 의뢰가 있는 퇴근 동료: 일반 order는 퇴근 동료를 출근시키므로, 의뢰를 넣은 뒤 서버를 재시작해 만든다
  //  (재시작하면 동료는 퇴근 상태로 돌아오고 큐는 남는다. dismissedByUser는 없다)
  const h0 = await questServer();
  let h = h0;
  try {
    const r0 = await room(h0, '블로그팀', []);
    // SessionStart를 보내지 않은 동료(아직 출근 중)에게 의뢰 → 붙여 넣지 않고 큐에만 둔다
    const cy = (await h0.hire({ name: 'Cy', roomId: r0.roomId })).id;
    h0.send({ type: 'order', id: cy, text: '개인 의뢰 P', requestId: 'p-1' });
    await h0.agentAfter(cy, (a) => (a.queue ?? []).length === 1);
    const { boardRuns, connectBoard } = await import('./helpers/fake-board.js');
    // 재시작 전 출근 기록(비밀값 파일은 이미 지워짐)은 건너뛴다. 끈 뒤에 센다: 고용으로 게시판이 다시 출근(D-B5)한 기록이
    // 늦게 쌓이면 끄기 전에 센 수로는 옛 출근에 연결해 403(board secret rejected)이 났다(11-24 PC가 바쁠 때)
    await h0.close({ keepDir: true });
    const before = (await boardRuns(h0, r0.roomId)).length;
    h = await questServer({ reuseDir: h0.dir });
    await h.snapshot();
    assert.equal(h.agent(cy).status, 'offline');
    const board = await trackBoard(h, await connectBoard(h, r0.roomId, { skip: before }));
    await board.sessionStart();
    const a0 = await post(h, { roomId: r0.roomId, participants: [cy], planFirst: false });
    await questAfter(h, a0.questId, statusIs('planning'));
    const from = h.messages.length;
    await plan(board, a0.questId, [{ key: 'k1', title: '일', text: '일', assignee: cy, deps: [] }]);
    const s = ok(await assign(board, a0.questId, 'k1'));
    const a = await h.agentAfter(cy, (x) => x.status !== 'offline' && x.questOnly, from);
    // 회귀(qa1 dev4 리뷰): summon이 scheduler에 들어가기 전에 판정이 돌면 memberOffline이 깜빡인다 → 한 번도 방송되면 안 된다
    const flashed = h.messages.slice(from).some((m) => m.type === 'quest' && m.quest.id === a0.questId && m.quest.blockedReason === 'memberOffline');
    assert.equal(flashed, false, 'assign 직후 memberOffline이 방송됨(summon → scheduler 순서 확인)');
    await peer(h, cy).raw({ hook_event_name: 'SessionStart', source: 'startup' });
    assert.match(await subPrompt(h, cy, s.subId), new RegExp(s.subId), '퀘스트 항목을 먼저 붙여 넣는다');
    assert.equal(h.agent(cy).heldPersonal, 1);
    assert.ok((h.agent(cy).queue ?? []).some((it) => it.text?.includes('개인 의뢰 P')), '개인 의뢰는 큐에 남는다');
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
    const q = ok(await r.board.questGet(r.questId)).quest;
    const bad = await boardTurn(r.board, (b) => b.assign({ questId: r.questId, planKey: 'k1', agentId: dan, text: 'x', bodyRev: q.bodyRev, rev: q.rev }));
    assert.ok(rejected(bad));
  } finally { await h.close(); }
});

test('AC19-13 참여에서 빼기 → 미시작 sub는 cancelled(removed), 진행 중인 것은 끝까지', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await planned(h, { members: ['Ann', 'Bo'], participants: (ids) => ids });
    // Bo가 쉬는 중이면 바로 붙여 넣어져 '진행 중'이 된다 → 미시작으로 남기려고 Bo를 개인 과업으로 바쁘게 둔다
    await makeBusy(h, r.ids[1]);
    const s2 = ok(await assign(r.board, r.questId, 'k2'));
    assert.equal((await cmd(h, 'setQuestParticipants', { questId: r.questId, add: [], remove: [r.ids[1]] })).ok, true);
    const q = await questAfter(h, r.questId, (x) => x.subs.find((s) => s.id === s2.subId)?.status === 'cancelled', 0, 5000)
      .catch((e) => { throw new Error(`sub: ${JSON.stringify(quest(h, r.questId)?.subs)} parts: ${JSON.stringify(quest(h, r.questId)?.participants)}`); });
    assert.equal(q.subs.find((s) => s.id === s2.subId).cancelReason, 'removed');
    assert.equal(queueItem(h, r.ids[1], s2.subId), null);
  } finally { await h.close(); }
});

test.todo('AC19-18 memberOffline에서 출근시키기 → dismissedByUser 해제, questOnly 없음, blocked 해제');

// questOnly로 출근해 하위 의뢰를 끝낸 동료(개인 의뢰 P 보류 중)를 만든다 — AC19-02와 같은 재시작 방법
async function heldColleague() {
  const { boardRuns, connectBoard } = await import('./helpers/fake-board.js');
  const h0 = await questServer();
  const r0 = await room(h0, '블로그팀', []);
  const cy = (await h0.hire({ name: 'Cy', roomId: r0.roomId })).id;
  h0.send({ type: 'order', id: cy, text: '개인 의뢰 P', requestId: 'p-held' });
  await h0.agentAfter(cy, (a) => (a.queue ?? []).length === 1);
  await h0.close({ keepDir: true }); // 끈 뒤에 센다(위 AC19-02와 같은 이유)
  const before = (await boardRuns(h0, r0.roomId)).length;
  const h = await questServer({ reuseDir: h0.dir });
  await h.snapshot();
  const board = await trackBoard(h, await connectBoard(h, r0.roomId, { skip: before }));
  await board.sessionStart();
  const a0 = await post(h, { roomId: r0.roomId, participants: [cy], planFirst: false });
  await questAfter(h, a0.questId, statusIs('planning'));
  await plan(board, a0.questId, [{ key: 'k1', title: '일', text: '일', assignee: cy, deps: [] }]);
  const s = ok(await assign(board, a0.questId, 'k1'));
  await h.agentAfter(cy, (x) => x.status !== 'offline' && x.questOnly);
  await peer(h, cy).raw({ hook_event_name: 'SessionStart', source: 'startup' });
  await runSub(h, cy, null, { subId: s.subId });
  await questAfter(h, a0.questId, (q) => q.subs.find((x) => x.id === s.subId)?.status === 'reported');
  const a = await h.agentAfter(cy, (x) => x.status === 'idle');
  assert.equal(a.questOnly, true, '퀘스트로 출근한 세션');
  assert.equal(a.heldPersonal, 1, '개인 의뢰 1건 보류');
  await new Promise((res) => setTimeout(res, 300));
  assert.ok(!(await h.fakeInput(cy)).toString('utf8').includes('개인 의뢰 P'), '보류 중에는 P를 붙여 넣지 않는다');
  return { h, cy };
}

// newConversation은 출근 중이면 거부된다(agent.err.freshOnline) → questOnly 세션(늘 출근 중)에는 해당하지 않는다
// summon: 출근 중 questOnly 세션의 [보류 풀기]도 push·flushQueue로 풀린다(qa2 발견 → dev4 a3d4c09)
for (const [action, msg, todo] of [
  ['order', (id) => ({ type: 'order', id, text: '새 개인 의뢰 Q', requestId: 'q-1' })],
  ['summon', (id) => ({ type: 'summon', id })], // 카드의 [보류 풀기]도 summon을 보낸다(A-12)
]) {
  test(`AC19-10·11 questOnly 동료에게 사용자 ${action} → 보류가 풀려(questOnly false·heldPersonal 0) 큐 순서대로 개인 의뢰 P가 시작된다 (11.19)`, { ...T, skip: SKIP, ...(todo ? { todo } : {}) }, async () => {
    const { h, cy } = await heldColleague();
    try {
      const seen = (await h.fakeInput(cy)).length;
      const from = h.send(msg(cy));
      const a = await h.agentAfter(cy, (x) => x.questOnly === false, from, 5000)
        .catch(() => assert.fail(`${action} 뒤 questOnly:false가 방송되어야 한다(화면의 '개인 의뢰 n건 보류'가 사라지게)`));
      assert.equal(a.heldPersonal, 0);
      await h.waitInput(cy, (_b, t) => t.includes('개인 의뢰 P'), { from: seen, timeoutMs: 10000 })
        .catch(() => assert.fail(`${action} 뒤 보류됐던 개인 의뢰 P를 큐 순서대로 붙여 넣어야 한다`));
    } finally { await h.close(); }
  });
}
test.todo('AC19-10 resolveConflicts·resumeQueue로 보류 해제 — resolveConflicts는 워크트리 동료, resumeQueue는 일시정지가 있어야 해서 위와 같은 clearUserHold 경로만 공유(코드 확인). resumeQueue는 push·flushQueue를 하므로 summon 같은 문제는 없음');
