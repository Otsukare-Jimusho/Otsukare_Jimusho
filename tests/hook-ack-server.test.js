// 실제 서버(server/index.js) + hooks/emit.js 끝에서 끝까지: /hook 응답과 /hook-ack 인증 (기획서 v4 2.3, 계약 3.4)
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, agent } from './helpers/server.js';

test('S1: 방 규칙이 없으면 주입 3종도 204 → emit.js stdout 비어 있음, /hook-ack는 토큰 검사', { timeout: 30000 }, async () => {
  const s = await startServer({ agents: [agent({ id: 'a1' })] });
  try {
    for (const name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
      const input = { hook_event_name: name, session_id: 's1', source: 'resume', prompt: 'hi' };
      const res = await s.post('/hook', input);
      assert.equal(res.status, 204, name);
      assert.equal(res.headers.get('x-jimusho-nonce'), null);
      const r = await s.emit(input);
      assert.equal(r.code, 0);
      assert.equal(r.stdout, '', `${name} stdout`);
    }

    const nonce = { nonce: 'ab'.repeat(16) };
    assert.equal((await s.post('/hook-ack', nonce, { token: 'wrong' })).status, 403);
    assert.equal((await s.post('/hook-ack', nonce, { token: false })).status, 403);
    assert.equal((await s.post('/hook-ack', nonce)).status, 204); // 모르는 nonce도 204(멱등)
    assert.equal((await s.post('/hook-ack', 'garbage')).status, 204);
    assert.equal((await s.post('/hook-ack', {}, { agentId: 'nobody' })).status, 204);
    assert.equal(s.stderr(), '');
    assert.equal((await s.post('/hook', '{not json')).status, 204); // 깨진 본문도 지금처럼 204 (오류 로그만 남김)
  } finally {
    await s.stop();
  }
});
