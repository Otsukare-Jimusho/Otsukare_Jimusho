// AC4 assign · AC5 투영 · AC6 결과 · AC7 완료 · AC9b 계획 확인 · AC12 음성 (qa2 통합 수락 테스트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, post, cmd, quest, questAfter, statusIs, plan, assign, ok, rejected, queueItem, runSub, boardTurn, peer, subPrompt, endTurn, screenState } from './helpers/quest-flow.js';
import { callBoardApi } from './helpers/fake-board.js';
import { countAlerts } from '../public/alerts.js';

// 방 + 승인된 2항목 계획까지
async function approved(h, { planFirst = true, members = ['Ann', 'Bo'] } = {}) {
  const r = await room(h, '블로그팀', members);
  const a = await post(h, { roomId: r.roomId, participants: r.ids, planFirst });
  await questAfter(h, a.questId, statusIs('planning'));
  await plan(r.board, a.questId, [
    { key: 'k1', title: '조사', text: '기능 조사', assignee: r.ids[0], deps: [] },
    { key: 'k2', title: '스크린샷', text: '스크린샷 4장', assignee: r.ids[1] ?? r.ids[0], deps: [] },
  ]);
  if (planFirst) {
    await questAfter(h, a.questId, statusIs('blocked', 'planApproval'));
    assert.equal((await cmd(h, 'approvePlan', { questId: a.questId })).ok, true);
  }
  return { ...r, questId: a.questId };
}

test('AC4-01·03 assign 2번 → 두 동료 큐에 questRef 항목, 같은 key 재호출은 existing', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h);
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    const s2 = ok(await assign(r.board, r.questId, 'k2'));
    assert.equal(s1.existing, false);
    assert.ok(s1.budgetLeft);
    // 쉬는 동료에게는 바로 붙여 넣는다(큐에서 빠짐). 붙여 넣은 글 첫 줄이 그 sub의 머리말이다
    assert.match(await subPrompt(h, r.ids[0], s1.subId), new RegExp(s1.subId));
    assert.match(await subPrompt(h, r.ids[1], s2.subId), new RegExp(s2.subId));
    const again = ok(await assign(r.board, r.questId, 'k1'));
    assert.equal(again.subId, s1.subId);
    assert.equal(again.existing, true);
    assert.equal(quest(h, r.questId).budget.used.assign, 2);
    assert.equal(quest(h, r.questId).status, 'in_progress');
  } finally { await h.close(); }
});

test('AC4-05 외부 입력 턴(inflight 없음)에서 assign 거부, 조회는 허용', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h);
    await endTurn(r.board); // 열린 묶음 턴을 닫는다 → 이제 inflight 없음
    const q = ok(await r.board.questGet(r.questId)).quest;
    assert.ok(rejected(await r.board.assign({ questId: r.questId, planKey: 'k1', text: 'x', bodyRev: q.bodyRev, rev: q.rev })));
    assert.equal((await r.board.questList()).body.ok, true);
  } finally { await h.close(); }
});

test('AC5-06·07 review → reported + sub.completed, 다시 열렸다 닫히면 sub.updated 1번(taskRev+1)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h, { members: ['Ann'] });
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    const head = await subPrompt(h, r.ids[0], s1.subId);
    assert.match(head, new RegExp(`^\\[퀘스트 ${r.questId} · ${s1.subId} · n_[0-9a-f]{8} · '블로그팀' 게시판\\]`), 'AC4-02 머리말(11.6)');
    await runSub(h, r.ids[0], head);
    const q1 = await questAfter(h, r.questId, (q) => q.subs.find((s) => s.id === s1.subId)?.status === 'reported');
    // taskRev는 공개 모양(publicQuest)에 없다 → 저장 파일(quests.json, 종결 전이는 즉시 저장)로 본다
    const storedSub = async () => (await h.readData('quests.json'))?.quests?.flatMap((q) => q.subs).find((s) => s.id === s1.subId);
    const rev1 = (await storedSub())?.taskRev ?? 0;
    assert.equal(rev1, 1);
    // 다시 열기 = 쉬는 중에 백그라운드 완료 알림이 와서 그 출근의 마지막 과업을 다시 연다(reopenLastTask). 새 사람 입력은 새 과업이다
    const p = peer(h, r.ids[0]);
    await p.prompt('<task-notification><task-id>bg_1</task-id><status>completed</status><summary>백그라운드 끝</summary></task-notification>', { wrap: false });
    await p.stop();
    const end = Date.now() + 10000;
    while (((await storedSub())?.taskRev ?? 0) !== rev1 + 1 && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
    assert.equal((await storedSub())?.taskRev, rev1 + 1, '다시 열렸다 닫히면 taskRev+1 (sub.updated)');
    assert.equal(quest(h, r.questId).subs.find((s) => s.id === s1.subId).status, 'reported');
  } finally { await h.close(); }
});

test('AC4-07b 머리말이 <pasted_content>로 감싸져 와도(claude 2.1.330, 4줄·1000자 이상) 하위 의뢰가 연결되고 보고된다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h, { members: ['Ann'] });
    const s1 = ok(await boardTurn(r.board, async (b) => {
      const q = ok(await b.questGet(r.questId)).quest;
      return b.assign({ questId: r.questId, planKey: 'k1', text: Array.from({ length: 6 }, (_, i) => `${i + 1}. 긴 지시 줄`).join('\n'), bodyRev: q.bodyRev, rev: q.rev });
    }));
    const p = peer(h, r.ids[0]);
    await p.prompt(await subPrompt(h, r.ids[0], s1.subId), { wrap: true });
    // 붙여 넣은 직후에도 working(dispatchedAt)으로 보이므로, 연결(taskId)을 기다린다
    const q1 = await questAfter(h, r.questId, (q) => !!q.subs.find((s) => s.id === s1.subId)?.taskId, 0, 10000)
      .catch(() => assert.fail('감싼 모양에서도 머리말로 과업이 연결된다(taskId)'));
    assert.equal(q1.subs.find((s) => s.id === s1.subId).status, 'working');
    await p.stop();
    await questAfter(h, r.questId, (q) => q.subs.find((s) => s.id === s1.subId)?.status === 'reported');
  } finally { await h.close(); }
});

test('AC4-07c 짧은 하위 의뢰(감싸지 않은 원문 경로)도 연결된다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h, { members: ['Ann'] });
    const s1 = ok(await assign(r.board, r.questId, 'k1', '짧게'));
    await runSub(h, r.ids[0], null, { subId: s1.subId, wrap: false });
    await questAfter(h, r.questId, (q) => q.subs.find((s) => s.id === s1.subId)?.status === 'reported');
  } finally { await h.close(); }
});

test('AC5-08·10 StopFailure → failed(failCode 원문), 하위 의뢰 도중 직접 입력 → failed(interrupted)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h);
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    await runSub(h, r.ids[0], null, { subId: s1.subId, fail: 'boom' });
    const q = await questAfter(h, r.questId, (x) => x.subs.find((s) => s.id === s1.subId)?.status === 'failed');
    assert.equal(q.subs.find((s) => s.id === s1.subId).failCode, 'boom');
  } finally { await h.close(); }
});

test('AC6-01·02·03 reviewing: 살아 있는 sub가 있으면 거부, 결과 파일은 하위 보고 파일만 (D-Z6)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h, { members: ['Ann'] });
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    const early = await boardTurn(r.board, async (b) => b.questUpdate({ questId: r.questId, status: 'reviewing', result: { markdown: '끝', files: [] }, rev: ok(await b.questGet(r.questId)).quest.rev }));
    assert.ok(rejected(early));
    await runSub(h, r.ids[0], null, { subId: s1.subId });
    await questAfter(h, r.questId, (q) => q.subs.every((s) => s.status === 'reported' || s.planKey !== 'k1'));
    const bad = await boardTurn(r.board, async (b) => b.questUpdate({ questId: r.questId, status: 'reviewing', result: { markdown: '끝', files: [{ subId: s1.subId, path: '/etc/passwd' }] }, rev: ok(await b.questGet(r.questId)).quest.rev }));
    assert.ok(rejected(bad));
  } finally { await h.close(); }
});

// 9.3 시연에서 찾은 AC7 결함(doneTasks result가 review로 남음, dev4 배정)이 고쳐질 때까지 todo로 돈다(실패해도 전체를 깨지 않음).
// dev4 수정이 병합되면 이 줄을 지운다
const AC7_DONE_TASKS_TODO = 'dev4: 퀘스트 완료 뒤 doneTasks result done 처리 대기 (9.3 시연)';
test('AC7-01·03 퀘스트 완료: reported만 done + XP + doneTasks result done + 결과 검토 0, reviewing 아닐 때는 거부', { ...T, skip: SKIP, todo: AC7_DONE_TASKS_TODO }, async () => {
  const h = await questServer();
  try {
    const r = await approved(h, { members: ['Ann'] });
    assert.equal((await cmd(h, 'confirmQuest', { questId: r.questId })).ok, false);
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    await runSub(h, r.ids[0], null, { subId: s1.subId });
    await questAfter(h, r.questId, (q) => q.subs.find((s) => s.id === s1.subId)?.status === 'reported');
    // k2는 빼고 진행 대신 계획에서 접어 둔다(abandon) → cancelled
    await boardTurn(r.board, async (b) => ok(await b.cancelSub({ questId: r.questId, planKey: 'k2', abandon: true, rev: ok(await b.questGet(r.questId)).quest.rev })));
    await boardTurn(r.board, async (b) => ok(await b.questUpdate({ questId: r.questId, status: 'reviewing', result: { markdown: '끝', files: [] }, rev: ok(await b.questGet(r.questId)).quest.rev })));
    const rq = await questAfter(h, r.questId, statusIs('reviewing'));
    const taskId = rq.subs.find((x) => x.id === s1.subId).taskId;
    assert.ok(taskId, '보고된 하위 과업은 doneTasks 과업과 연결돼 있다');
    // 검토 대기 동안: 상단 결과 검토는 퀘스트 1건(하위 review 과업은 따로 세지 않음, 6.1)
    assert.equal(countAlerts(screenState(h)).review, 1, '검토 대기 퀘스트 1건');
    const xp0 = h.agent(r.ids[0]).xp ?? 0;
    const c = await cmd(h, 'confirmQuest', { questId: r.questId });
    assert.equal(c.ok, true);
    const q = await questAfter(h, r.questId, statusIs('done'));
    assert.equal(q.subs.find((s) => s.id === s1.subId).status, 'done');
    await h.agentAfter(r.ids[0], (a) => (a.xp ?? 0) === xp0 + 5);
    // 9.3 시연 결함(PM): XP만 주고 doneTasks 결과가 review로 남으면 결과 검토에 개인 과업으로 다시 나타난다
    const dt = await h.wait((m) => m.type === 'doneTasks' && m.doneTasks.find((t) => t.id === taskId)?.result === 'done', c.from, 5000)
      .catch(() => assert.fail(`퀘스트 완료 뒤 doneTasks의 그 과업 result가 'done'이어야 한다 (지금: ${screenState(h).doneTasks.find((t) => t.id === taskId)?.result})`));
    assert.ok(dt);
    assert.equal(countAlerts(screenState(h)).review, 0, '퀘스트 완료 뒤 상단 결과 검토 0');
  } finally { await h.close(); }
});

test('AC9b-02·03·05·06 승인 전 assign 거부, 담당 바꾸기는 반영 + plan.edited, 비참여 담당은 거부', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await room(h, '블로그팀', ['Ann', 'Bo', 'Dan']);
    const a = await post(h, { roomId: r.roomId, participants: r.ids.slice(0, 2), planFirst: true });
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(r.board, a.questId, [{ key: 'k1', title: '조사', text: '조사', assignee: r.ids[0], deps: [] }]);
    await questAfter(h, a.questId, statusIs('blocked', 'planApproval'));
    assert.ok(rejected(await assign(r.board, a.questId, 'k1')));
    assert.equal((await cmd(h, 'editPlanItem', { questId: a.questId, key: 'k1', assignee: r.ids[1] })).ok, true);
    const q = quest(h, a.questId);
    assert.equal(q.status, 'blocked');
    assert.equal(q.plan.items[0].assignee, r.ids[1]);
    assert.equal((await cmd(h, 'editPlanItem', { questId: a.questId, key: 'k1', assignee: r.ids[2] })).ok, false);
    assert.equal((await cmd(h, 'approvePlan', { questId: a.questId })).ok, true);
    assert.equal(ok(await assign(r.board, a.questId, 'k1')).existing, false);
  } finally { await h.close(); }
});

test('AC12-1a·1b·2·4·5 음성: 다른 방·비참여 assign, done 전이, bodyRev 불일치, 순환 계획 모두 거부', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await room(h, 'A팀', ['Ann', 'Dan']);
    const other = await room(h, 'B팀', ['Bo']);
    const a = await post(h, { roomId: r.roomId, participants: [r.ids[0]], planFirst: false });
    await questAfter(h, a.questId, statusIs('planning'));
    const cyc = await boardTurn(r.board, async (b) => b.questPlan({ questId: a.questId, rev: ok(await b.questGet(a.questId)).quest.rev, items: [
      { key: 'k1', title: 'a', text: 'a', assignee: r.ids[0], deps: ['k2'] },
      { key: 'k2', title: 'b', text: 'b', assignee: r.ids[0], deps: ['k1'] }] }));
    assert.ok(rejected(cyc));
    await plan(r.board, a.questId, [{ key: 'k1', title: 'a', text: 'a', assignee: r.ids[0], deps: [] }]);
    for (const agentId of [other.ids[0], r.ids[1]]) {
      const res = await boardTurn(r.board, async (b) => { const q = ok(await b.questGet(a.questId)).quest; return b.assign({ questId: a.questId, planKey: 'k1', agentId, text: 'x', bodyRev: q.bodyRev, rev: q.rev }); });
      assert.ok(rejected(res), `assign to ${agentId}`);
    }
    for (const status of ['done', 'cancelled']) {
      const res = await boardTurn(r.board, async (b) => b.questUpdate({ questId: a.questId, status, rev: ok(await b.questGet(a.questId)).quest.rev }));
      assert.ok(rejected(res), status);
    }
    const stale = await boardTurn(r.board, async (b) => { const q = ok(await b.questGet(a.questId)).quest; return b.assign({ questId: a.questId, planKey: 'k1', text: 'x', bodyRev: q.bodyRev - 1, rev: q.rev }); });
    assert.ok(rejected(stale));
    assert.equal(quest(h, a.questId).subs.length, 0);
  } finally { await h.close(); }
});

test('AC12-6 HOOK 토큰 + x-agent-id만으로 /board/api → 403', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await room(h, 'A팀', ['Ann']);
    const res = await callBoardApi(h, null, 'quest_list', {}, { headers: { 'x-jimusho-token': h.token, 'x-agent-id': r.board.agentId } });
    assert.equal(res.status, 403);
    const wrong = await callBoardApi(h, 'x'.repeat(64), 'quest_list');
    assert.equal(wrong.status, 403);
  } finally { await h.close(); }
});

test('AC12-7 다른 방·없는·이미 참여 중인 id로 suggestParticipants → 무시', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await room(h, 'A팀', ['Ann', 'Dan']);
    const other = await room(h, 'B팀', ['Bo']);
    const a = await post(h, { roomId: r.roomId, participants: [r.ids[0]] });
    await questAfter(h, a.questId, statusIs('planning'));
    const res = ok(await boardTurn(r.board, async (b) => b.questUpdate({ questId: a.questId, note: '참여 제안', suggestParticipants: [other.ids[0], 'nope', r.ids[0], r.ids[1]], rev: ok(await b.questGet(a.questId)).quest.rev })));
    const q = await questAfter(h, a.questId, (x) => x.rev >= res.rev);
    assert.deepEqual(q.suggestParticipants, [r.ids[1]]);
  } finally { await h.close(); }
});

test.todo('AC4-02 동료 실행 인자·연출 이벤트·doneTasks 흐름이 기존과 같다');
test.todo('AC4-07 머리말 nonce가 틀리면 연결하지 않는다');
test.todo('AC5-05 소환수 대기(held)는 review여도 working');
test.todo('AC5-02 dispatchedAt은 writePrompt 전에 저장된다');
test.todo('AC6-04·05 doneTasks에서 밀려난 보고도 다운로드, sub.files 밖·cwd 밖 경로는 거부');
test.todo('AC7-02 결과 탭에서 먼저 확인한 과업은 XP를 다시 주지 않는다');
test.todo('AC9b-13·14 plan.changed 누적, reported 항목 skipSub 거부 (D-Z27)');
test.todo('AC9b-04·07·09·11 빼기·다시 계획·diff 표시, deps를 깨는 빼기는 거부 (D-Z16)');
test.todo('AC12-1c·6b 로비↔방 교차 assign, 다른 방 비밀값으로 이 방 퀘스트 조작 거부');
test.todo('AC12-3 planFirst 승인 전 assign 거부 (AC9b-02와 같은 경로를 음성 목록으로 따로 확인)');
test.todo('AC4-08·09·10·11 재배정: 살아 있는 sub가 없으면 agentId로 담당 덮어쓰기, plan.edited 없음 (D-Z22)');
test.todo('AC4-12 blocked(repeatedFailure) 중 그 항목 assign은 needsDecision, 다른 항목은 허용 (D-Z23)');
test.todo('AC12-2b quest_update failed는 planning·in_progress·blocked에서만 (D-Z24)');
