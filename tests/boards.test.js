// dev5 boards.js · board-settings.js 단위 테스트 (W0: export 모양만 확인)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBoards, createScheduler, boardIdOf, roomIdOfBoard } from '../server/boards.js';
import { readBoardSettings, featureEnabled, BOARD_DEFAULTS } from '../server/board-settings.js';

test('boards: W0 뼈대 export', () => {
  const b = createBoards({});
  for (const k of ['ensure', 'remove', 'get', 'list', 'publicBoard', 'onHook', 'onExit', 'enqueue', 'inflight',
    'noteCall', 'settleBoardTurn', 'authenticate', 'control', 'setModel']) assert.equal(typeof b[k], 'function', k);
  assert.equal(typeof b.scheduler.add, 'function');
  assert.equal(typeof createScheduler().has, 'function');
  assert.equal(boardIdOf('r1'), 'board:r1');
  assert.equal(roomIdOfBoard('board:lobby'), 'lobby');
  assert.equal(roomIdOfBoard('a1'), null);
});

test('board-settings: 기본값과 기능 플래그(개발 중 기본 꺼짐)', () => {
  assert.deepEqual(readBoardSettings({}), { ...BOARD_DEFAULTS, budget: { ...BOARD_DEFAULTS.budget } });
  assert.equal(featureEnabled({}), false);
  assert.equal(featureEnabled({ JIMUSHO_BOARDS: '0' }), false);
  assert.equal(featureEnabled({ JIMUSHO_BOARDS: '1' }), true);
});
