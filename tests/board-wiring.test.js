// index.js 게시판 연결 (기획서 11.1, 11.17) — dev4 소유
// W0: 기능 플래그와 snapshot.features, 모르는 id의 hook은 무시
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';

test('JIMUSHO_BOARDS가 없거나 0이면 snapshot.features.boards는 false', { timeout: 30000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_BOARDS: '0' } });
  try {
    const snap = await h.snapshot();
    assert.deepEqual(snap.features, { boards: false });
  } finally { await h.close(); }
});

test('JIMUSHO_BOARDS=1이면 snapshot.features.boards는 true', { timeout: 30000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_BOARDS: '1' } });
  try {
    const snap = await h.snapshot();
    assert.deepEqual(snap.features, { boards: true });
  } finally { await h.close(); }
});

test('동료도 게시판도 아닌 id의 hook은 204로 무시된다 (board: 접두사 포함)', { timeout: 30000 }, async () => {
  const h = await startServer({});
  try {
    for (const id of ['nobody', 'board:lobby']) {
      const r = await h.postHook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'x' });
      assert.equal(r.status, 204);
    }
    assert.equal(h.messages.filter((x) => x.type === 'agent' || x.type === 'board').length, 0);
  } finally { await h.close(); }
});
