// 실제 서버(server/index.js) + hooks/emit.js 끝에서 끝까지: /hook 응답과 /hook-ack 인증 (기획서 v4 2.3, 계약 3.4)
// 하네스: tests/helpers/server-harness.js (퇴근 상태 동료에게 hook만 보낸다 → PTY 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { startServer } from './helpers/server-harness.js';

type H = Awaited<ReturnType<typeof startServer>>;
// agents.json 행·ws 메시지·hook 응답 본문 (서버가 보낸 외부 JSON)
type Row = Record<string, any>;

const CWD = resolve(import.meta.dirname, '..');
const offline = (over: Row = {}) => ({ id: 'a1', name: '검증', job: { preset: 'developer' }, role: '', cwd: CWD, sessionId: 's1', hasHistory: true, xp: 0, createdAt: 1, queue: [], ...over });
// 출근 없이 emit.js를 돌릴 때 쓰는 가짜 실행 기록 (summon()이 돌려주는 것과 같은 모양)
const runOf = (h: H, id = 'a1') => ({ cwd: CWD, env: { JIMUSHO_AGENT_ID: id, JIMUSHO_PORT: String(h.port), JIMUSHO_TOKEN: h.token } });
const raw = (h: H, path: string, body: string, headers: Record<string, string> = {}) => fetch(h.base + path, { method: 'POST', headers: { 'x-jimusho-token': h.token, 'x-agent-id': 'a1', ...headers }, body });

test('S1: 방 규칙이 없으면 주입 3종도 204 → emit.js stdout 비어 있음, /hook-ack는 토큰 검사', { timeout: 30000 }, async () => {
  const h = await startServer({ data: { 'agents.json': [offline()] } });
  try {
    for (const name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
      const input = { hook_event_name: name, session_id: 's1', source: 'resume', prompt: 'hi' };
      const res = await h.postHook('a1', input);
      assert.equal(res.status, 204, name);
      assert.equal(res.nonce, null);
      const r = await h.runEmit(runOf(h), input);
      assert.equal(r.code, 0);
      assert.equal(r.stdout, '', `${name} stdout`);
    }

    const nonce = 'ab'.repeat(16);
    assert.equal((await h.hookAck('a1', nonce, { token: 'wrong' })).status, 403);
    assert.equal((await raw(h, '/hook-ack', JSON.stringify({ nonce }), { 'x-jimusho-token': '' })).status, 403);
    assert.equal((await h.hookAck('a1', nonce)).status, 204); // 모르는 nonce도 204(멱등)
    assert.equal((await raw(h, '/hook-ack', 'garbage')).status, 204);
    assert.equal((await h.hookAck('nobody', nonce)).status, 204);
    assert.equal(h.errors, '');
    assert.equal((await raw(h, '/hook', '{not json')).status, 204); // 깨진 본문도 지금처럼 204 (오류 로그만 남김)
  } finally {
    await h.close();
  }
});
