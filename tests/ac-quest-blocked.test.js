// AC8 noAdventurer · AC9 실패 횟수 · AC9a memberPaused · AC18 예산·depFailed (qa2 통합 수락 테스트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, post, cmd, quest, questAfter, statusIs, plan, assign, ok, rejected, queueItem, runSub, boardTurn, pauseByFailure } from './helpers/quest-flow.js';

async function inProgress(h, { members = ['Ann', 'Bo'], items } = {}) {
  const r = await room(h, '블로그팀', members);
  const a = await post(h, { roomId: r.roomId, participants: r.ids, planFirst: false });
  await questAfter(h, a.questId, statusIs('planning'));
  await plan(r.board, a.questId, items?.(r.ids) ?? [{ key: 'k1', title: '일', text: '일', assignee: r.ids[0], deps: [] }]);
  return { ...r, questId: a.questId };
}

test('AC8-02 noAdventurer 방에 고용 → 자동 참여 + blockedFrom 복귀', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await room(h, '빈방');
    const a = await post(h, { roomId: r.roomId, participants: [] });
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(r.board, a.questId, [{ key: 'k1', title: '조사', text: '조사', assignee: null, deps: [] }]);
    await questAfter(h, a.questId, statusIs('blocked', 'noAdventurer'));
    const ann = await h.hire({ name: 'Ann', roomId: r.roomId });
    const q = await questAfter(h, a.questId, (x) => x.participants.includes(ann.id) && x.status !== 'blocked' || x.blockedReason === 'planApproval');
    assert.ok(q.participants.includes(ann.id));
  } finally { await h.close(); }
});

test('AC8-04·AC19-09 noAdventurer 방으로 옮겨 온 동료는 자동 참여하지 않는다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await room(h, '빈방');
    const other = await room(h, '다른방', ['Bo']);
    const a = await post(h, { roomId: r.roomId, participants: [] });
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(r.board, a.questId, [{ key: 'k1', title: '조사', text: '조사', assignee: null, deps: [] }]);
    await questAfter(h, a.questId, statusIs('blocked', 'noAdventurer'));
    h.send({ type: 'moveAgent', id: other.ids[0], roomId: r.roomId });
    await h.agentAfter(other.ids[0], (x) => x.roomId === r.roomId);
    const q = quest(h, a.questId);
    assert.equal(q.blockedReason, 'noAdventurer');
    assert.ok(!q.participants.includes(other.ids[0]));
  } finally { await h.close(); }
});

test('AC9-01 같은 planKey가 일반 실패 2번 → repeatedFailure (D-Z2: 새 sub로 재배정해도 planKey 단위)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await inProgress(h);
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    await runSub(h, r.ids[0], null, { subId: s1.subId, fail: 'tool_error' });
    await questAfter(h, r.questId, (q) => q.subs.find((s) => s.id === s1.subId)?.status === 'failed');
    h.send({ type: 'resumeQueue', id: r.ids[0] });
    const s2 = ok(await assign(r.board, r.questId, 'k1'));
    assert.notEqual(s2.subId, s1.subId);
    await runSub(h, r.ids[0], null, { subId: s2.subId, fail: 'tool_error' });
    await questAfter(h, r.questId, statusIs('blocked', 'repeatedFailure'));
  } finally { await h.close(); }
});

test('AC9a-01·02 남은 sub 전부 일시정지 큐 → memberPaused, 재개하면 해제', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await inProgress(h, { members: ['Ann'] });
    const ann = r.ids[0];
    await pauseByFailure(h, ann);
    ok(await assign(r.board, r.questId, 'k1'));
    await questAfter(h, r.questId, statusIs('blocked', 'memberPaused'));
    h.send({ type: 'resumeQueue', id: ann });
    await questAfter(h, r.questId, (q) => q.status !== 'blocked');
  } finally { await h.close(); }
});

test('AC18-03·05·07 planFirst=false 20항목 계획 → 배정 상한 30, 응답과 카드에 budgetLeft', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await inProgress(h, { members: ['Ann'], items: (ids) => Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, title: `${i}`, text: `${i}`, assignee: ids[0], deps: [] })) });
    const q = quest(h, r.questId);
    assert.equal(q.budget.planItemsMax, 20);
    assert.equal(q.budget.limits.assign, 30);
    assert.equal(q.budget.limits.turns, 60);
    assert.equal(q.budgetLeft.assign, 30);
    const s = ok(await assign(r.board, r.questId, 'k0'));
    assert.equal(s.budgetLeft.assign, 29);
  } finally { await h.close(); }
});

test('AC18-08·09·10·11 배정 예산: 30/30은 막지 않고 넘는 시도에서 blocked(budget), 계속 누를 때마다 기본의 50%씩 (D-Z25)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await inProgress(h, { members: ['Ann'], items: (ids) => Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, title: `${i}`, text: `${i}`, assignee: ids[0], deps: [] })) });
    // 상한 30까지 채운다: 20항목 assign + 10번 재배정
    for (let i = 0; i < 20; i++) ok(await assign(r.board, r.questId, `k${i}`));
    let q = quest(h, r.questId);
    assert.equal(q.budget.used.assign, 20);
    // 남은 10회는 실패-재배정으로 소진한다(실패 횟수는 제외 목록 rate_limit으로 막아 repeatedFailure를 피함)
    for (let i = 0; i < 10; i++) {
      const sub = quest(h, r.questId).subs.find((s) => s.planKey === `k${i}` && ['queued', 'working'].includes(s.status));
      await runSub(h, r.ids[0], null, { subId: sub.id, fail: 'rate_limit' });
      await questAfter(h, r.questId, (x) => x.subs.find((y) => y.id === sub.id)?.status === 'failed'); // 실패가 반영된 뒤 재배정(아니면 existing)
      h.send({ type: 'resumeQueue', id: r.ids[0] });
      await boardTurn(r.board, async (b) => { const g = ok(await b.questGet(r.questId)).quest; return b.assign({ questId: r.questId, planKey: `k${i}`, text: 'again', bodyRev: g.bodyRev, rev: g.rev }); });
    }
    // D-Z25: 상한에 딱 닿아도 막지 않는다 → 넘는 시도에서 거부 + blocked(budget)
    q = quest(h, r.questId);
    assert.deepEqual([q.budget.used.assign, q.budget.limits.assign], [30, 30]);
    assert.notEqual(q.status, 'blocked');
    assert.equal(q.budgetLeft.assign, 0);
    const k = quest(h, r.questId).subs.find((s) => s.planKey === 'k10' && s.status === 'queued');
    await runSub(h, r.ids[0], null, { subId: k.id, fail: 'rate_limit' });
    h.send({ type: 'resumeQueue', id: r.ids[0] });
    assert.ok(rejected(await assign(r.board, r.questId, 'k10')), '31번째 배정 시도는 거부');
    q = await questAfter(h, r.questId, statusIs('blocked', 'budget'));
    assert.equal((await cmd(h, 'continueBudget', { questId: r.questId })).ok, true);
    q = await questAfter(h, r.questId, (x) => x.status !== 'blocked');
    assert.equal(q.budget.limits.assign, 45);
    assert.equal(q.budget.limits.turns, 90);
  } finally { await h.close(); }
});

test('AC18-20b 일반 failed는 뒤 항목을 depFailed로 만들지 않고, 재배정이 reported가 되면 이어진다 (D-Z19)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await inProgress(h, { items: (ids) => [
      { key: 'k1', title: '조사', text: '조사', assignee: ids[0], deps: [] },
      { key: 'k2', title: '초안', text: '초안', assignee: ids[1], deps: ['k1'] }] });
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    await runSub(h, r.ids[0], null, { subId: s1.subId, fail: 'tool_error' });
    const q = await questAfter(h, r.questId, (x) => x.subs.find((s) => s.id === s1.subId)?.status === 'failed');
    assert.ok(!q.subs.some((s) => s.cancelReason === 'depFailed'));
    assert.ok(rejected(await assign(r.board, r.questId, 'k2')), '의존이 아직 reported가 아님');
    const s1b = ok(await boardTurn(r.board, async (b) => { const g = ok(await b.questGet(r.questId)).quest; return b.assign({ questId: r.questId, planKey: 'k1', agentId: r.ids[1], text: '다시', bodyRev: g.bodyRev, rev: g.rev }); }));
    await runSub(h, r.ids[1], null, { subId: s1b.subId });
    await questAfter(h, r.questId, (x) => x.subs.find((s) => s.id === s1b.subId)?.status === 'reported');
    assert.equal(ok(await assign(r.board, r.questId, 'k2')).existing, false);
  } finally { await h.close(); }
});

test('AC18-20·20e cancel_sub abandon(미배정 항목) → 뒤 항목 depFailed (D-Z19·D-Z19b)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await inProgress(h, { items: (ids) => [
      { key: 'k1', title: '조사', text: '조사', assignee: ids[0], deps: [] },
      { key: 'k2', title: '초안', text: '초안', assignee: ids[1], deps: ['k1'] }] });
    ok(await boardTurn(r.board, async (b) => b.cancelSub({ questId: r.questId, planKey: 'k1', abandon: true, rev: ok(await b.questGet(r.questId)).quest.rev })));
    const q = await questAfter(h, r.questId, (x) => x.plan.items.find((i) => i.key === 'k1')?.abandoned);
    assert.ok(q.plan.items.find((i) => i.key === 'k2') && JSON.stringify(q).includes('depFailed'));
  } finally { await h.close(); }
});

test.todo('AC8-05·06·07·09 진행 중 참여 0명 → (진행 중 sub 끝난 뒤) noAdventurer, add로 해제');
test.todo('AC8-10·11·12 게시판이 건 noAdventurer(byBoard)는 참여자 add·고용 때만 풀린다 (D-Z3)');
test.todo('AC9-02·03·04 제외 목록 실패는 attempts에서 빼고, total 3번째면 repeatedFailure');
test.todo('AC9-05 차수가 바뀌면 실패 횟수를 다시 센다');
test.todo('AC9-06·07 retrySub는 횟수 0, skipSub는 removed+skipped:true이고 뒤 항목 의존 충족 (D-Z5)');
test.todo('AC9a-03·04·05·05b·05c 일부만 멈춤/전부 승인 대기/paused+offline 섞임, warnings 모양 (D-Z8·D-W1)');
test.todo('AC9a-07 blocked 퀘스트는 정체 감시(nudge·boardStalled) 대상이 아니다 (D-Z8)');
test.todo('AC9a-08~12 blocked 중첩: 사유 하나 유지, 해제 때 파생·budget·repeatedFailure 재판정 (D-Z7·D-Z20)');
test.todo('AC18-21 depFailed 뒤 retrySub → abandon 해제, 뒤 항목 미배정 복귀, plan.used 불변');
test.todo('AC18-08b 30/30에서 더 배정할 게 없으면 blocked 없이 reviewing까지 간다 (D-Z25)');
test.todo('AC18-12 보완 요청(reopenQuest) → 새 차수 예산');
test.todo('AC18-13~19 사람 턴 판정(퀘스트별, 전부 human일 때만 제외), human 턴의 quest_plan은 plan.used 제외');
test.todo('AC18-20c·d·e·f·g abandon은 지금 차수만, 퀘스트 취소는 depFailed 0, cancel_sub 받는 상태 (D-Z19b)');
test.todo('AC18-24·25·26 blocked(budget) 중 system 이벤트는 전달 보류, human은 전달, 계속 뒤 전달 (D-Z4)');
test.todo('AC18-27 budget.continued·nudge·sub.retry·skip·reopen·retry만 있는 턴은 human (D-Z12)');
