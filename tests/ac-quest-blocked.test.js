// AC8 noAdventurer · AC9 실패 횟수 · AC9a memberPaused · AC18 예산·depFailed (qa2 통합 수락 테스트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, post, cmd, quest, questAfter, statusIs, plan, assign, ok, rejected, queueItem, runSub, boardTurn, pauseByFailure, peer, endTurn, rid } from './helpers/quest-flow.js';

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
    const seen = (await h.fakeInput(ann)).length;
    const fromResume = h.send({ type: 'resumeQueue', id: ann });
    // 재개하면 큐 맨 앞 개인 의뢰를 붙여 넣는다 → 가짜 claude 대신 그 과업을 시작한다(안 하면 시작 시간 초과로 다시 멈춘다)
    await h.waitInput(ann, (_b, t) => t.includes('뒤에 남는 개인 의뢰'), { from: seen });
    await peer(h, ann).prompt('뒤에 남는 개인 의뢰');
    await questAfter(h, r.questId, (q) => q.status !== 'blocked', fromResume); // 재개 뒤의 방송만 본다(앞선 in_progress 방송에 속지 않게)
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

test('AC18-08·09·10·11 배정 예산: 상한에 닿아도 막지 않고 넘는 시도에서 blocked(budget), 계속 누르면 기본의 50%씩 (D-Z25)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    // 상한을 작게: assignMin 1·ratio 1 → 2항목이면 배정 상한 2 (계속 1번 → ⌈2×1.5⌉ = 3)
    const from0 = h.send({ type: 'setBoardSettings', patch: { budget: { assignMin: 1, ratio: 1 } }, requestId: 'bs-1' });
    await h.wait((m) => m.type === 'boardSettings' || m.type === 'boardSettingsAck', from0);
    const r = await inProgress(h, { items: (ids) => [
      { key: 'k0', title: '0', text: '0', assignee: ids[0], deps: [] },
      { key: 'k1', title: '1', text: '1', assignee: ids[1], deps: [] }] });
    const s0 = ok(await assign(r.board, r.questId, 'k0'));
    ok(await assign(r.board, r.questId, 'k1'));
    let q = quest(h, r.questId);
    assert.deepEqual([q.budget.used.assign, q.budget.limits.assign], [2, 2]);
    assert.notEqual(q.status, 'blocked', '상한에 딱 닿는 순간에는 막지 않는다');
    assert.equal(q.budgetLeft.assign, 0);
    // k0를 일시 오류로 끝내고(실패 횟수 제외) 다시 맡기려 한다 → 3번째 배정 시도 = 상한을 넘음
    await runSub(h, r.ids[0], null, { subId: s0.subId, fail: 'rate_limit' });
    await questAfter(h, r.questId, (x) => x.subs.find((y) => y.id === s0.subId)?.status === 'failed');
    assert.ok(rejected(await assign(r.board, r.questId, 'k0', '다시', { agentId: r.ids[1] })), '넘는 시도는 거부');
    q = await questAfter(h, r.questId, statusIs('blocked', 'budget'));
    assert.equal(q.blockedInfo?.kind, 'assign');
    const cont = await cmd(h, 'continueBudget', { questId: r.questId });
    assert.equal(cont.ok, true);
    q = await questAfter(h, r.questId, (x) => x.status !== 'blocked', cont.from);
    assert.equal(q.budget.limits.assign, 3);
    assert.equal(ok(await assign(r.board, r.questId, 'k0', '다시', { agentId: r.ids[1] })).existing, false, '계속 뒤에는 받는다');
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

test.todo('AC18-20c·d·e·f·g abandon은 지금 차수만, 퀘스트 취소는 depFailed 0, cancel_sub 받는 상태 (D-Z19b)');

// 작은 배정 예산: assignMin 1·ratio 1 → 항목 n개면 배정 상한 n
async function smallBudget(h) {
  const from = h.send({ type: 'setBoardSettings', patch: { budget: { assignMin: 1, ratio: 1 } }, requestId: rid('bs') });
  await h.wait((m) => m.type === 'boardSettings' || m.type === 'boardSettingsAck', from);
}
const batchHas = (text, ...parts) => parts.every((x) => text.includes(x));

test('AC18-08b 배정이 상한에 딱 닿은(2/2) 뒤 남은 하위 의뢰가 끝나면 게시판이 보고를 받고 사람 개입 없이 reviewing까지 간다 (D-Z25·D-Z4)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    await smallBudget(h);
    const r = await inProgress(h, { items: (ids) => [
      { key: 'k0', title: '0', text: '0', assignee: ids[0], deps: [] },
      { key: 'k1', title: '1', text: '1', assignee: ids[1], deps: [] }] });
    const s0 = ok(await assign(r.board, r.questId, 'k0'));
    const s1 = ok(await assign(r.board, r.questId, 'k1'));
    assert.equal(quest(h, r.questId).budgetLeft.assign, 0);
    await endTurn(r.board);
    const from = h.messages.length;
    await runSub(h, r.ids[0], null, { subId: s0.subId });
    await runSub(h, r.ids[1], null, { subId: s1.subId });
    await questAfter(h, r.questId, (q) => q.subs.filter((x) => x.status === 'reported').length === 2, from);
    // 게시판이 두 보고를 받는다(묶음에 sub.completed 두 줄) → 결과 정리
    const res = await boardTurn(r.board, async (b, batch) => {
      assert.ok(batch, '보고 묶음이 게시판에 전달된다(예산 소진이 아니므로 보류하지 않는다)');
      assert.ok(batchHas(batch, 'sub.completed', `sub ${s0.subId}`) && batch.includes(`sub ${s1.subId}`), '두 보고가 묶음에 있다');
      return b.questUpdate({ questId: r.questId, status: 'reviewing', result: { markdown: '끝', files: [] }, rev: ok(await b.questGet(r.questId)).quest.rev });
    }, { waitMs: 10000 });
    assert.equal(res.body?.ok, true, JSON.stringify(res.body));
    await questAfter(h, r.questId, statusIs('reviewing'), from);
    assert.ok(!h.messages.slice(from).some((m) => m.type === 'quest' && m.quest.id === r.questId && m.quest.blockedReason === 'budget'), '그 사이 blocked(budget)이 되지 않는다');
  } finally { await h.close(); }
});

test('AC18-24·25·26 blocked(budget) 중 system 보고는 게시판에 보류, `계속`을 누르면 다음 묶음으로 전달된다 (D-Z4)', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    await smallBudget(h);
    const r = await inProgress(h, { items: (ids) => [
      { key: 'k0', title: '0', text: '0', assignee: ids[0], deps: [] },
      { key: 'k1', title: '1', text: '1', assignee: ids[1], deps: [] },
      { key: 'k2', title: '2', text: '2', assignee: ids[1], deps: [] }] });
    // 3항목 → 상한 3. 3건 다 배정한 뒤(3/3) k0 재배정 시도 = 넘는 시도 → blocked(budget)
    const s0 = ok(await assign(r.board, r.questId, 'k0'));
    ok(await assign(r.board, r.questId, 'k1'));
    ok(await assign(r.board, r.questId, 'k2'));
    await runSub(h, r.ids[0], null, { subId: s0.subId, fail: 'rate_limit' });
    await questAfter(h, r.questId, (q) => q.subs.find((x) => x.id === s0.subId)?.status === 'failed');
    assert.ok(rejected(await assign(r.board, r.questId, 'k0', '다시', { agentId: r.ids[0] })));
    await questAfter(h, r.questId, statusIs('blocked', 'budget'));
    await endTurn(r.board);
    // 보류 중: Bo의 k1 보고(system) → 게시판에 묶음이 가지 않는다 (AC18-24)
    const st = { seen: (await h.fakeInput(r.board.run)).length };
    const k1 = quest(h, r.questId).subs.find((x) => x.planKey === 'k1');
    await runSub(h, r.ids[1], null, { subId: k1.id });
    await questAfter(h, r.questId, (q) => q.subs.find((x) => x.id === k1.id)?.status === 'reported');
    await new Promise((res) => setTimeout(res, 1500));
    const held = (await h.fakeInput(r.board.run)).subarray(st.seen).toString('utf8');
    assert.ok(!held.includes(`sub ${k1.id}`), 'blocked(budget) 동안 system 보고는 보류된다');
    // 사람 행동(말하기)은 보류 중에도 전달된다 (AC18-25)
    await cmd(h, 'addQuestNote', { questId: r.questId, text: '천천히 해도 돼요', rev: undefined });
    await h.waitInput(r.board.run, (_b, t) => t.includes('quest.note'), { from: st.seen, timeoutMs: 10000 });
    const afterNote = (await h.fakeInput(r.board.run)).length;
    assert.ok(!(await h.fakeInput(r.board.run)).subarray(st.seen).toString('utf8').includes(`sub ${k1.id}`), '말하기 묶음에도 보류된 보고는 섞이지 않는다');
    await boardTurn(r.board, async () => {});
    await endTurn(r.board);
    // `계속` → 보류됐던 보고가 다음 묶음으로 전달 (AC18-26)
    assert.equal((await cmd(h, 'continueBudget', { questId: r.questId })).ok, true);
    await h.waitInput(r.board.run, (_b, t) => t.includes(`sub ${k1.id}`), { from: afterNote, timeoutMs: 10000 })
      .catch(() => assert.fail('계속 뒤 보류됐던 sub.completed가 게시판에 전달되어야 한다'));
  } finally { await h.close(); }
});
