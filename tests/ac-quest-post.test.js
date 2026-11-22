// AC3 게시 접수 · AC20 말하기 (qa2 통합 수락 테스트, 시나리오 id = workspace/pm-quest/qa2-ac-matrix.md)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, makeRoom, post, cmd, quest, questsOf, questAfter, statusIs, plan } from './helpers/quest-flow.js';
import { startServer } from './helpers/server-harness.js';

test('AC3-01·02 postQuest: 바로 posted→planning, 같은 requestId 재전송은 1건', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const { roomId, ids } = await room(h, '블로그팀', ['Ann', 'Bo']);
    const a1 = await post(h, { roomId, participants: ids, requestId: 'same-1' });
    assert.equal(a1.ok, true);
    await questAfter(h, a1.questId, statusIs('planning'));
    const a2 = await post(h, { roomId, participants: ids, requestId: 'same-1' });
    assert.equal(a2.ok, true);
    assert.equal(a2.questId, a1.questId);
    assert.equal(questsOf(h, roomId).length, 1);
  } finally { await h.close(); }
});

test('AC3-04·05·16 방당 진행 3 + 대기 10, 14번째는 거부 / AC3-04b 다른 방은 따로 (D-Z9·D-Z21)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const A = await room(h, 'A팀', ['Ann']);
    // 진행 슬롯 3을 채운다: 게시 → planning → 계획 저장(planFirst=false) → in_progress
    for (let i = 0; i < 3; i++) {
      const a = await post(h, { roomId: A.roomId, participants: A.ids, planFirst: false, text: `진행 ${i}` });
      await questAfter(h, a.questId, statusIs('planning'));
      await plan(A.board, a.questId, [{ key: 'k1', title: '일', text: '일', assignee: A.ids[0], deps: [] }]);
      await questAfter(h, a.questId, statusIs('in_progress'));
    }
    const acks = [];
    for (let i = 0; i < 10; i++) acks.push(await post(h, { roomId: A.roomId, participants: A.ids, text: `대기 ${i}` }));
    assert.ok(acks.every((a) => a.ok));
    const waiting = acks.map((a) => quest(h, a.questId));
    assert.ok(waiting.every((q) => q.status === 'posted'), '슬롯 3이 차서 모두 posted');
    assert.deepEqual(waiting.map((q) => q.queuePos), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const over = await post(h, { roomId: A.roomId, participants: A.ids, text: '14번째' });
    assert.equal(over.ok, false);
    const B = await room(h, 'B팀', ['Bo']);
    assert.equal((await post(h, { roomId: B.roomId, participants: B.ids })).ok, true);
  } finally { await h.close(); }
});

test('AC3-05b 계획 대기도 posted로 센다: planning 1 + posted 10이면 12번째는 거부 (5.1 posted, dev2 리뷰)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const A = await room(h, 'A팀', ['Ann']);
    const acks = [];
    for (let i = 0; i < 11; i++) acks.push(await post(h, { roomId: A.roomId, participants: A.ids, text: `퀘스트 ${i}` }));
    assert.ok(acks.every((a) => a.ok));
    assert.equal(acks.map((a) => quest(h, a.questId)).filter((q) => q.status === 'posted').length, 10);
    assert.equal((await post(h, { roomId: A.roomId, participants: A.ids, text: '12번째' })).ok, false);
  } finally { await h.close(); }
});

test('AC3-07·AC8-01 동료 0명 방도 받는다 → planning → 계획 저장 뒤 noAdventurer (D-Z1)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const { roomId, board } = await room(h, '빈방');
    const a = await post(h, { roomId, participants: [] });
    assert.equal(a.ok, true);
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(board, a.questId, [{ key: 'k1', title: '조사', text: '조사', assignee: null, deps: [] }]);
    const q = await questAfter(h, a.questId, statusIs('blocked', 'noAdventurer'));
    assert.notEqual(q.blockedFrom, 'blocked');
  } finally { await h.close(); }
});

test('AC3-08·11·12 입력 검증: 동료 있는 방 빈 참여 / 다른 방 동료 / 빈 본문·20,000자 초과·제목 80자 초과 거부', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const A = await room(h, 'A팀', ['Ann']);
    const B = await room(h, 'B팀', ['Bo']);
    assert.equal((await post(h, { roomId: A.roomId, participants: [] })).ok, false);
    assert.equal((await post(h, { roomId: A.roomId, participants: [B.ids[0]] })).ok, false);
    assert.equal((await post(h, { roomId: A.roomId, participants: A.ids, text: '' })).ok, false);
    assert.equal((await post(h, { roomId: A.roomId, participants: A.ids, text: 'x'.repeat(20001) })).ok, false);
    assert.equal((await post(h, { roomId: A.roomId, participants: A.ids, title: 't'.repeat(81) })).ok, false);
    const dup = await post(h, { roomId: A.roomId, participants: [A.ids[0], A.ids[0]] });
    assert.equal(dup.ok, true);
    assert.deepEqual(quest(h, dup.questId).participants, [A.ids[0]]);
  } finally { await h.close(); }
});

test('AC3-09 게시판 정지(down) 중에도 받아서 posted로 둔다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const { roomId, ids } = await room(h, '블로그팀', ['Ann']);
    h.send({ type: 'boardControl', roomId, action: 'stop' });
    await h.wait((m) => m.type === 'board' && m.board.roomId === roomId && m.board.status === 'down');
    const a = await post(h, { roomId, participants: ids });
    assert.equal(a.ok, true);
    assert.equal(quest(h, a.questId).status, 'posted');
  } finally { await h.close(); }
});

test('AC3-13 JIMUSHO_BOARDS=0이면 postQuest 거부', { ...T, skip: SKIP }, async () => {
  const h = await startServer({});
  try {
    const roomId = await makeRoom(h, '블로그팀');
    const a = await post(h, { roomId, participants: [] });
    assert.equal(a.ok, false);
  } finally { await h.close(); }
});

test('AC3-14·15 직접 퇴근 동료: 넣어 게시하면 해제, 빼고 게시하면 유지', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const { roomId, ids } = await room(h, '블로그팀', ['Ann', 'Dan']);
    const [ann, dan] = ids;
    await h.dismiss(dan);
    assert.equal(h.agent(dan).dismissedByUser, true);
    await post(h, { roomId, participants: [ann] });
    assert.equal(h.agent(dan).dismissedByUser, true);
    const from = h.messages.length;
    await post(h, { roomId, participants: [ann, dan] });
    await h.agentAfter(dan, (a) => !a.dismissedByUser, from);
  } finally { await h.close(); }
});

test('AC20-01·02·05·06·07 addQuestNote는 상태·차수·예산을 바꾸지 않는다, done·cancelled는 거부 (D-Z11)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const { roomId, ids } = await room(h, '블로그팀', ['Ann']);
    const a = await post(h, { roomId, participants: ids });
    const before = quest(h, a.questId);
    const n = await cmd(h, 'addQuestNote', { questId: a.questId, text: '스크린샷은 다크 모드로', rev: undefined });
    assert.equal(n.ok, true);
    const after = quest(h, a.questId);
    assert.equal(after.status, before.status);
    assert.equal(after.round, before.round);
    assert.deepEqual(after.budget, before.budget);
    assert.ok(after.timeline.some((e) => e.kind === 'note'));
    await cmd(h, 'cancelQuest', { questId: a.questId });
    assert.equal((await cmd(h, 'addQuestNote', { questId: a.questId, text: '늦은 말', rev: undefined })).ok, false);
  } finally { await h.close(); }
});

test('AC20-04 다시 계획·보완 요청은 글이 없으면 거부', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const { roomId, ids, board } = await room(h, '블로그팀', ['Ann']);
    const a = await post(h, { roomId, participants: ids, planFirst: true });
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(board, a.questId, [{ key: 'k1', title: '조사', text: '조사', assignee: ids[0], deps: [] }]);
    await questAfter(h, a.questId, statusIs('blocked', 'planApproval'));
    assert.equal((await cmd(h, 'requestReplan', { questId: a.questId, text: '' })).ok, false);
    assert.equal((await cmd(h, 'requestReplan', { questId: a.questId, text: '   ' })).ok, false);
  } finally { await h.close(); }
});

test.todo('AC3-03 같은 본문·다른 requestId는 2건');
test.todo('AC3-06 진행 중 1건 종결 → 대기 1번째 승격, queuePos 당김');
test.todo('AC3-10·17 게시판당 계획 1건(planning만), blocked(planApproval)는 자리를 쥐지 않음 (D-Z9)');
test.todo('AC3-20 진행 3건 찬 방에서 retryQuest → 일반 대기(holdsSlot 없음) (D-Z26)');
test.todo('AC3-18·19 replan·reopen·retry 때 다른 planning이 있으면 posted 맨 앞, 슬롯 유지 (D-Z10)');
test.todo('AC20-03 blocked(question)에서 answerQuest → blockedFrom');
test.todo('REV-01·02 옛 rev 거부, 같은 rev 두 번은 한 번만 처리');
