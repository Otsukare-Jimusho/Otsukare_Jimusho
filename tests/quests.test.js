// dev2 server/quests.js — W0 뼈대: export 모양만 확인한다 (W1에서 상태 전이·AC3·AC7·AC18·AC20 테스트로 채운다)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuestStore, QUEST_COMMANDS, BLOCK_REASONS, QUEST_STATUSES, ATTEMPT_EXEMPT } from '../server/quests.js';

test('W0 뼈대: 저장소 메서드와 상수가 있다', () => {
  const store = createQuestStore({ dataDir: '/nonexistent', now: () => 0, world: {} });
  for (const k of ['load', 'flushNow', 'touch', 'archive', 'close', 'get', 'byRoom', 'activeByRoom', 'findSub', 'outboxOf',
    'publicQuest', 'publicList', 'budgetLeft', 'command', 'applyPlan', 'createSub', 'cancelSub', 'boardUpdate', 'promote',
    'block', 'unblock', 'countTurn', 'markDispatched', 'linkTask', 'subTerminal', 'failCounts', 'onHired', 'dropMember',
    'roomDeleted', 'purgeRoom']) assert.equal(typeof store[k], 'function', k);
  assert.equal(QUEST_COMMANDS.length, 17);
  assert.equal(BLOCK_REASONS.length, 9);
  assert.equal(QUEST_STATUSES.length, 8);
  assert.ok(ATTEMPT_EXEMPT.includes('lost'));
});

test('W0 뼈대: 결과 모양은 { ok, events, effects }', () => {
  const store = createQuestStore({ world: {} });
  const r = store.command('postQuest', { roomId: 'lobby', text: 'x', participants: [], requestId: 'r1' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.effects, []);
  assert.deepEqual(store.publicList(), []);
});
