// dev3 quest-plan.js 단위 테스트 (W0: export 모양만)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as qp from '../server/quest-plan.js';

test('quest-plan: W0 export 모양', () => {
  for (const f of ['validatePlan', 'diffPlan', 'newBudget', 'bumpPlanItems', 'budgetCfg', 'budgetLimits', 'budgetLeft', 'budgetExhausted', 'assignCheck']) {
    assert.equal(typeof qp[f], 'function', f);
  }
  assert.equal(qp.PLAN_ITEMS_MAX, 20);
  assert.deepEqual({ ...qp.DEFAULT_BUDGET }, { assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 });
  assert.deepEqual(qp.newBudget(2), { round: 2, planItemsMax: 0, extensions: 0, assign: { used: 0 }, plan: { used: 0 }, turns: { used: 0, human: 0 } });
});
