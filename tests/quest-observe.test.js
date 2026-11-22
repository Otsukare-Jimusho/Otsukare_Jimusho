import test from 'node:test';
import assert from 'node:assert/strict';
import * as obs from '../server/quest-observe.js';
import * as rtm from '../server/quest-runtime.js';

// W0 뼈대: export 이름이 계약(contracts.md dev6 절)대로 있는지만 확인한다. 동작 테스트는 W1.
test('quest-observe·quest-runtime 뼈대 export', () => {
  for (const k of ['parseQuestHeader', 'formatQuestHeader', 'matchPending', 'countFailures', 'deriveSubStatus', 'observe', 'deriveBlocked', 'syncBlocked', 'createWatchdog', 'reconcileOnStart']) assert.equal(typeof obs[k], 'function', k);
  for (const k of ['pickQueueIndex', 'cancelMatch', 'onMembershipChange', 'summonAllowed', 'heldPersonal', 'questOnlyIdleDue']) assert.equal(typeof rtm[k], 'function', k);
  assert.ok(obs.NO_ATTEMPT_CODES.has('lost'));
  assert.equal(rtm.pickQueueIndex({ queue: [{ id: 'a' }] }, {}), 0, '뼈대는 지금 동작(맨 앞)과 같다');
  assert.equal(rtm.pickQueueIndex({ queue: [] }, {}), -1);
  assert.match(obs.formatQuestHeader({ questId: 'q_1', subId: 's_1', nonce: 'n_0123abcd', roomName: '개발' }), obs.QUEST_HEADER_RE);
});
