// dev3 quest-plan.js 단위 테스트 (기획서 11.10·5.2, qa2-ac-matrix U3 행, decisions D-Z4·Z5·Z13·Z19)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qp from '../server/quest-plan.js';
import { validatePlan, diffPlan, newBudget, bumpPlanItems, budgetCfg, budgetLimits, budgetLeft, budgetExhausted, assignCheck, depsSatisfied, depBlockers, depFailedKeys } from '../server/quest-plan.js';
import type { ItemLike, PlanError, QuestLike, SubLike } from '../server/quest-plan.js';

// 일부러 잘못된 값(deps: 'x' 등)도 넣으므로 extra는 아무 모양이나 받는다
const it = (key: string, extra: Record<string, unknown> = {}) => ({ key, title: `T ${key}`, ...extra }) as ItemLike;
const code = (r: { ok: boolean; error?: PlanError }) => r.error?.code;
const existing = (r: { ok: boolean; existingSubId?: string }) => r.existingSubId;

test('quest-plan: export 모양', () => {
  for (const f of ['validatePlan', 'diffPlan', 'newBudget', 'bumpPlanItems', 'budgetCfg', 'budgetLimits', 'budgetLeft', 'budgetExhausted', 'assignCheck', 'depsSatisfied', 'depBlockers', 'depFailedKeys', 'abandonedKeys', 'holdsKey', 'isLiveSub', 'isStartedSub']) {
    assert.equal(typeof (qp as Record<string, unknown>)[f], 'function', f);
  }
  assert.equal(qp.PLAN_ITEMS_MAX, 20);
  assert.deepEqual({ ...qp.DEFAULT_BUDGET }, { assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 });
  assert.deepEqual(newBudget(2), { round: 2, planItemsMax: 0, extensions: 0, assign: { used: 0 }, plan: { used: 0 }, turns: { used: 0, human: 0 } });
});

test('validatePlan: 정상 계획은 정규화본을 돌려준다', () => {
  const r = validatePlan([{ key: ' k1 ', title: ' T k1 ', text: ' 할 일 ', assignee: 'a' }, it('k2', { deps: ['k1', 'k1'] })], { participants: ['a'] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, [
    { key: 'k1', title: 'T k1', text: '할 일', assignee: 'a', deps: [] },
    { key: 'k2', title: 'T k2', text: '', assignee: null, deps: ['k1'] },
  ]);
});

test('AC12-5 validatePlan: 순환·자기 참조·없는 dep·key 중복·21항목은 거부 (E18)', () => {
  assert.equal(code(validatePlan([it('k1', { deps: ['k2'] }), it('k2', { deps: ['k1'] })])), 'planCycle');
  const long = validatePlan([it('a', { deps: ['c'] }), it('b', { deps: ['a'] }), it('c', { deps: ['b'] }), it('d')]);
  assert.equal(code(long), 'planCycle');
  assert.equal((long as { error: { detail: string[] } }).error.detail.length, 4, '순환 경로 a→c→b→a');
  assert.equal(code(validatePlan([it('k1', { deps: ['k1'] })])), 'planCycle');
  assert.equal(code(validatePlan([it('k1', { deps: ['zz'] })])), 'planUnknownDep');
  assert.equal(code(validatePlan([it('k1'), it('k1')])), 'planDupKey');
  assert.equal(code(validatePlan(Array.from({ length: 21 }, (_, i) => it(`k${i}`)))), 'planTooLarge');
  assert.equal(validatePlan(Array.from({ length: 20 }, (_, i) => it(`k${i}`))).ok, true);
  assert.equal(code(validatePlan([])), 'planEmpty');
  assert.equal(code(validatePlan('x')), 'planNotArray');
  assert.equal(code(validatePlan([it('a b')])), 'planBadKey');
  assert.equal(code(validatePlan([{ key: 'k' }])), 'planBadItem');
  assert.equal(code(validatePlan([it('k', { deps: 'k0' })])), 'planBadItem');
});

test('AC12-1d validatePlan: 담당은 참여 동료 또는 null', () => {
  assert.equal(code(validatePlan([it('k1', { assignee: 'x' })], { participants: ['a'] })), 'planBadAssignee');
  assert.equal(validatePlan([it('k1', { assignee: null }), it('k2', { assignee: 'a' })], { participants: ['a'] }).ok, true);
});

test('AC9b-09 diffPlan: 바뀐 key와 추가된 key만, deps 순서는 무시', () => {
  const prev = [it('a', { deps: ['b', 'c'] }), it('b'), it('c', { assignee: 'x' })];
  const next = [it('a', { deps: ['c', 'b'] }), it('b', { text: '새 설명' }), it('c', { assignee: 'y' }), it('d')];
  assert.deepEqual(diffPlan(prev, next), ['b', 'c', 'd']);
  assert.deepEqual(diffPlan(null, next), []);
});

test('AC18-01~03 budgetLimits: 항목 수 산식', () => {
  for (const n of [0, 5, 13]) assert.deepEqual(budgetLimits({ planItemsMax: n }), { assign: 20, plan: 3, turns: 40 }, `n=${n}`);
  assert.deepEqual(budgetLimits({ planItemsMax: 14 }), { assign: 21, plan: 3, turns: 42 });
  assert.deepEqual(budgetLimits({ planItemsMax: 20 }), { assign: 30, plan: 3, turns: 60 });
});

test('AC18-04 budgetLimits: 계속은 기본 예산의 50%씩 선형으로 늘린다 (R3-3-01)', () => {
  const got = [0, 1, 2, 3].map((e) => budgetLimits({ planItemsMax: 5, extensions: e }));
  assert.deepEqual(got.map((x) => x.turns), [40, 60, 80, 100]);
  assert.deepEqual(got.map((x) => x.assign), [20, 30, 40, 50]);
  assert.deepEqual(got.map((x) => x.plan), [3, 5, 6, 8]);
});

test('AC18-05 bumpPlanItems: planItemsMax는 줄지 않는다 (R2-3-02)', () => {
  let b = bumpPlanItems(newBudget(1), 20);
  assert.equal(b.planItemsMax, 20);
  b = bumpPlanItems(b, 3);
  assert.equal(b.planItemsMax, 20);
  assert.equal(budgetLimits(b).assign, 30);
});

test('AC18-07 budgetLeft: 상한 − 쓴 양, 사람 행동 턴은 빼고 0 아래로 가지 않는다', () => {
  const b = { ...newBudget(1), planItemsMax: 4, assign: { used: 7 }, plan: { used: 1 }, turns: { used: 2, human: 9 } };
  assert.deepEqual(budgetLeft(b), { assign: 13, plan: 2, turns: 38 });
  assert.deepEqual(budgetLeft({ ...b, assign: { used: 99 } }).assign, 0);
});

test('AC18-08 budgetExhausted: used ≥ limit이면 초과 (D-Z4)', () => {
  const b = { ...newBudget(1), assign: { used: 19 }, plan: { used: 3 }, turns: { used: 40, human: 0 } };
  assert.deepEqual(budgetExhausted(b), ['plan', 'turns']);
  assert.deepEqual(budgetExhausted({ ...b, assign: { used: 20 } }), ['assign', 'plan', 'turns']);
  assert.deepEqual(budgetExhausted(newBudget(1)), []);
});

test('AC18-23·AC18-28 budgetCfg: 설정 상수를 덮고 턴 배수 3은 고정 (D-Z13)', () => {
  assert.equal(budgetLimits({ planItemsMax: 0 }, { turnMin: 60 }).turns, 60);
  assert.equal(budgetLimits({ planItemsMax: 0, extensions: 1 }, { planMax: 5 }).plan, 8);
  assert.equal(budgetLimits({ planItemsMax: 30 }, { turnMin: 10, ratio: 1 }).turns, 90, '턴 배수 3');
  assert.deepEqual(budgetCfg({ assignMin: -1, ratio: 'x', step: 0 }), { ...qp.DEFAULT_BUDGET }, '잘못된 값은 기본값');
  assert.equal(budgetLimits({ planItemsMax: 0, extensions: 1 }, { planMax: 3, step: 0.1 }).plan, 4, '3×1.1 = 3.3 → 4 (부동소수 오차 없음)');
  assert.equal(budgetLimits({ planItemsMax: 0, extensions: 10 }, { planMax: 10, step: 0.1 }).plan, 20, '10×2.0 = 20');
});

// ── assignCheck ──
const quest = (over: Partial<QuestLike> = {}) => ({
  id: 'q1', status: 'in_progress', blockedReason: null, round: 1, planFirst: false, participants: ['a', 'b'], bodyRev: 0,
  plan: { items: [it('k1', { assignee: 'a' }), it('k2', { assignee: 'b', deps: ['k1'] }), it('k3', { deps: ['k2'] })], approved: false },
  subs: [] as SubLike[], budget: newBudget(1), ...over,
});
const sub = (id: string, planKey: string, status: string, over: Partial<SubLike> & Record<string, unknown> = {}): SubLike => ({ id, planKey, round: 1, status, agentId: 'a', ...over });

test('AC4-01 assignCheck: 의존 없는 항목은 항목 담당으로 통과', () => {
  assert.deepEqual(assignCheck(quest(), 'k1', null, { bodyRev: 0 }), { ok: true, agentId: 'a' });
  assert.deepEqual(code(assignCheck(quest(), 'k3', 'b', { bodyRev: 0, })), 'depsNotReported');
});

test('AC4-03·AC4-04 assignCheck: 멱등 키 (questId, round, planKey) (R2-3-01)', () => {
  const live = quest({ subs: [sub('s1', 'k1', 'queued')] });
  assert.deepEqual(assignCheck(live, 'k1', null, { bodyRev: 5 }), { ok: true, agentId: 'a', existingSubId: 's1' }, '살아 있으면 다른 검사 없이 기존 sub');
  for (const st of ['working', 'waiting', 'reported']) assert.equal(existing(assignCheck(quest({ subs: [sub('s1', 'k1', st)] }), 'k1', null, { bodyRev: 0 })), 's1', st);
  for (const st of ['failed', 'cancelled']) assert.deepEqual(assignCheck(quest({ subs: [sub('s1', 'k1', st)] }), 'k1', null, { bodyRev: 0 }), { ok: true, agentId: 'a' }, st);
  const old = quest({ round: 2, subs: [sub('s1', 'k1', 'working', { round: 1 })] });
  assert.deepEqual(assignCheck(old, 'k1', null, { bodyRev: 0 }), { ok: true, agentId: 'a' }, '지난 차수 sub는 멱등에 쓰지 않는다 (AC11a)');
});

test('AC12-3·AC9b-02 assignCheck: planFirst 승인 전 거부', () => {
  assert.equal(code(assignCheck(quest({ planFirst: true }), 'k1', null, { bodyRev: 0 })), 'notApproved');
  assert.equal(code(assignCheck(quest({ planFirst: true, status: 'blocked', blockedReason: 'planApproval' }), 'k1', null, { bodyRev: 0 })), 'notApproved');
  assert.equal(assignCheck(quest({ planFirst: true, plan: { ...quest().plan, approved: true } }), 'k1', null, { bodyRev: 0 }).ok, true);
});

test('AC12-4 assignCheck: bodyRev 불일치 거부', () => {
  assert.equal(code(assignCheck(quest({ bodyRev: 2 }), 'k1', null, { bodyRev: 1 })), 'bodyRevMismatch');
  assert.equal(code(assignCheck(quest(), 'k1', null, {})), 'bodyRevMismatch', 'bodyRev 빠짐');
});

test('AC12-1·AC19-01 assignCheck: 비참여·다른 방 동료 거부, 담당 불일치·담당 없음', () => {
  const q = quest({ plan: { items: [it('k1'), it('k2', { assignee: 'a' })] } });
  assert.equal(code(assignCheck(q, 'k1', 'z', { bodyRev: 0 })), 'notParticipant');
  assert.equal(code(assignCheck(q, 'k1', null, { bodyRev: 0 })), 'noAssignee');
  assert.deepEqual(assignCheck(q, 'k2', 'b', { bodyRev: 0 }), { ok: true, agentId: 'b' }, 'D-Z22 다른 참여 동료에게 재배정');
  assert.equal(code(assignCheck(quest({ planFirst: true }), 'k1', 'b', { bodyRev: 0 })), 'notApproved', 'D-Z22 승인 전 거부는 유지');
  assert.deepEqual(assignCheck(q, 'k1', 'b', { bodyRev: 0 }), { ok: true, agentId: 'b' }, '담당 null 항목은 agentId로 정한다');
  assert.equal(code(assignCheck(quest({ participants: ['b'] }), 'k1', null, { bodyRev: 0 })), 'notParticipant', '계획 뒤 참여에서 빠진 담당을 그대로 쓰면 거부');
  assert.deepEqual(assignCheck(quest({ participants: ['b'] }), 'k1', 'b', { bodyRev: 0 }), { ok: true, agentId: 'b' }, 'D-Z22 다른 참여 동료에게 assign → ok');
  assert.equal(code(assignCheck(q, 'nope', null, { bodyRev: 0 })), 'noSuchItem');
});

test('assignCheck: 퀘스트 상태', () => {
  for (const st of ['done', 'cancelled', 'failed', 'reviewing', 'posted']) assert.equal(code(assignCheck(quest({ status: st }), 'k1', null, { bodyRev: 0 })), 'questClosed', st);
  assert.equal(assignCheck(quest({ status: 'planning' }), 'k1', null, { bodyRev: 0 }).ok, true);
  const rf = quest({ status: 'blocked', blockedReason: 'repeatedFailure', blockedInfo: { subId: 's1', planKey: 'k1', count: 2 }, subs: [sub('s1', 'k1', 'failed'), sub('s2', 'k1', 'failed')] });
  assert.equal(code(assignCheck(rf, 'k1', null, { bodyRev: 0 })), 'needsDecision', 'AC9 repeatedFailure 항목은 사람 결정 전 배정 거부');
  const other = quest({ status: 'blocked', blockedReason: 'repeatedFailure', blockedInfo: { planKey: 'k2' } });
  assert.equal(assignCheck(other, 'k1', null, { bodyRev: 0 }).ok, true, '다른 항목은 배정 가능');
});

test('AC18-09 assignCheck: 배정 예산이 다 되면(또는 blocked(budget)) 거부', () => {
  assert.equal(code(assignCheck(quest({ budget: { ...newBudget(1), assign: { used: 20 } } }), 'k1', null, { bodyRev: 0 })), 'budgetAssign');
  assert.equal(code(assignCheck(quest({ status: 'blocked', blockedReason: 'budget' }), 'k1', null, { bodyRev: 0 })), 'budgetAssign');
  assert.equal(assignCheck(quest({ budget: { ...newBudget(1), assign: { used: 20 }, extensions: 1 } }), 'k1', null, { bodyRev: 0 }).ok, true, '계속 뒤');
});

test('AC4 의존: 지금 차수에서 reported·done이면 충족, 지난 차수 보고는 쓰지 않는다', () => {
  assert.equal(assignCheck(quest({ subs: [sub('s1', 'k1', 'reported')] }), 'k2', null, { bodyRev: 0 }).ok, true);
  assert.equal(assignCheck(quest({ subs: [sub('s1', 'k1', 'done')] }), 'k2', null, { bodyRev: 0 }).ok, true);
  assert.equal(code(assignCheck(quest({ subs: [sub('s1', 'k1', 'working')] }), 'k2', null, { bodyRev: 0 })), 'depsNotReported');
  assert.equal(code(assignCheck(quest({ round: 2, subs: [sub('s1', 'k1', 'reported', { round: 1 })] }), 'k2', null, { bodyRev: 0 })), 'depsNotReported');
});

test('AC9-07·AC18-22 skipSub한 dep은 충족, skipped 없는 removed는 충족 아님 (D-Z5·D-Z19)', () => {
  const skipped = quest({ subs: [sub('s1', 'k1', 'cancelled', { cancelReason: 'removed', skipped: true })] });
  assert.deepEqual(depsSatisfied(skipped, 'k2'), { ok: true, pending: [] });
  assert.equal(assignCheck(skipped, 'k2', null, { bodyRev: 0 }).ok, true);
  const removed = quest({ subs: [sub('s1', 'k1', 'cancelled', { cancelReason: 'removed' })] });
  assert.deepEqual(depsSatisfied(removed, 'k2'), { ok: false, pending: ['k1'] });
});

test('AC18-20b 일반 failed·removed·moved·fired는 재배정 대기: depFailed 없음 (D-Z19)', () => {
  for (const [status, cancelReason] of [['failed'], ['cancelled', 'removed'], ['cancelled', 'moved'], ['cancelled', 'fired']]) {
    const q = quest({ subs: [sub('s1', 'k1', status, { cancelReason })] });
    assert.deepEqual(depFailedKeys(q), [], `${status}/${cancelReason}`);
    assert.equal(code(assignCheck(q, 'k2', null, { bodyRev: 0 })), 'depsNotReported');
  }
  // 실제 경로: k1 failed → 다른 동료 b에게 assign(D-Z22) → 그 sub가 reported → k2 assign 가능
  const failed = quest({ subs: [sub('s1', 'k1', 'failed')] });
  assert.deepEqual(assignCheck(failed, 'k1', 'b', { bodyRev: 0 }), { ok: true, agentId: 'b' }, 'failed 뒤 재배정');
  const re = quest({ subs: [sub('s1', 'k1', 'failed'), sub('s2', 'k1', 'queued', { agentId: 'b' })] });
  assert.equal(existing(assignCheck(re, 'k1', 'a', { bodyRev: 0 })), 's2', '재배정 sub가 살아 있으면 멱등');
  assert.equal(code(assignCheck(re, 'k2', null, { bodyRev: 0 })), 'depsNotReported');
  re.subs[1].status = 'reported';
  assert.equal(assignCheck(re, 'k2', null, { bodyRev: 0 }).ok, true, '재배정이 reported가 되면 이어진다');
});

test('AC18-20 abandon된 항목에 의존하는 뒤 항목(연쇄)은 depFailed 대상 (D-Z19)', () => {
  const q = quest({ plan: { ...quest().plan, items: quest().plan.items!.map((x) => (x.key === 'k1' ? { ...x, abandoned: true } : x)) } });
  assert.deepEqual(depBlockers(q, 'k3'), ['k1']);
  assert.deepEqual(depFailedKeys(q), ['k2', 'k3']);
  assert.equal(code(assignCheck(q, 'k2', null, { bodyRev: 0 })), 'depAbandoned');
  assert.equal(code(assignCheck(q, 'k1', null, { bodyRev: 0 })), 'itemAbandoned');
  assert.deepEqual(depFailedKeys(quest()), []);
});
