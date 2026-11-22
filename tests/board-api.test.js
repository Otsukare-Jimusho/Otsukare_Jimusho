// dev3 board-api.js 단위 테스트 (W0: export 모양 + 인증 실패 403)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoardApi, BOARD_API_PATH, BOARD_SECRET_HEADER, READ_TOOLS, WRITE_TOOLS } from '../server/board-api.js';

test('board-api: W0 export 모양 · 비밀값이 틀리면 403', () => {
  assert.equal(BOARD_API_PATH, '/board/api');
  assert.equal(BOARD_SECRET_HEADER, 'x-jimusho-board-secret');
  assert.deepEqual([...READ_TOOLS, ...WRITE_TOOLS].sort(), ['assign', 'cancel_sub', 'quest_get', 'quest_list', 'quest_plan', 'quest_update', 'roster']);
  const api = createBoardApi({ boards: { authenticate: (s) => (s === 'good' ? 'r_a' : null) } });
  assert.equal(api.handle({ secret: 'bad', tool: 'roster', args: {} }).status, 403);
  assert.equal(api.handle({ tool: 'roster', args: {} }).status, 403);
});
