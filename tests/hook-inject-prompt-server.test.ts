// 실제 서버 + hooks/emit.js: 직업·추가 지시 변경 주입 (업무 계획 v4 5장 · 1.5단계)
// 하네스: tests/helpers/server-harness.js (퇴근 상태 동료에게 hook만 보낸다 → PTY 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { startServer } from './helpers/server-harness.js';

type H = Awaited<ReturnType<typeof startServer>>;
// agents.json 행·ws 메시지·hook 응답 본문 (서버가 보낸 외부 JSON)
type Row = Record<string, any>;

const CWD = resolve(import.meta.dirname, '..');
const ROOMS = {
  officeRules: null,
  rooms: [
    { id: 'lobby', name: null, order: 0 },
    { id: 'r_pay', name: '결제 모듈', rules: '커밋 전에 테스트를 돌려 주세요.', rulesRev: 3, prevRules: '', order: 1, createdAt: 1, deletedAt: null },
  ],
};
const JOB = { preset: 'developer' };
// 이 대화(s1)에는 "옛 지시"로 기록됐고, 지금 저장값은 "새 지시" → promptState 'stale'
const STALE = { sessionId: 's1', parts: { job: JOB, role: '옛 지시' }, text: '옛 시스템 프롬프트', at: 1 };
const offline = (over: Row = {}) => ({ id: 'a1', name: '검증', job: JOB, role: '새 지시', cwd: CWD, sessionId: 's1', hasHistory: true, xp: 0, createdAt: 1, queue: [], recordedPrompt: STALE, ...over });
const boot = (over: Row) => startServer({ data: { 'agents.json': [offline(over)], 'rooms.json': ROOMS } });
const runOf = (h: H) => ({ cwd: CWD, env: { JIMUSHO_AGENT_ID: 'a1', JIMUSHO_PORT: String(h.port), JIMUSHO_TOKEN: h.token } });
const ctxOf = (stdout: string) => JSON.parse(stdout).hookSpecificOutput.additionalContext;
const rowOf = async (h: H) => (await h.readData('agents.json')).find((a: Row) => a.id === 'a1');

test('지시 stale + 방 규칙: SessionStart는 지시 블록 먼저·방 블록 뒤 → ack 한 번으로 두 record 저장, 공개 필드엔 Record 없음', { timeout: 30000 }, async () => {
  const h = await boot({ roomId: 'r_pay' });
  try {
    const r1 = await h.runEmit(runOf(h), { hook_event_name: 'SessionStart', session_id: 's1', source: 'resume' });
    assert.equal(r1.code, 0);
    assert.equal(r1.stdout.split('\n').length, 1);
    const text = ctxOf(r1.stdout);
    const p = text.indexOf('직업·추가 지시 변경]'), room = text.indexOf('커밋 전에 테스트');
    assert.ok(p >= 0 && room > p, '지시 블록이 먼저');
    assert.match(text, /## 추가 지시\n새 지시/);

    const row = await rowOf(h);
    assert.equal(row.injectedRecord.roomId, 'r_pay');
    assert.equal(row.promptInjectedRecord.sessionId, 's1');
    assert.deepEqual(row.promptInjectedRecord.parts, { job: JOB, role: '새 지시' });
    assert.match(row.promptInjectedRecord.text, /^## 직업\n/); // 블록 전체가 아니라 이름표 붙은 본문
    assert.equal('promptInjected' in row, false, 'promptInjected는 저장하지 않는다(load 때 record에서 복원)');

    // 이미 들어갔으니 다음 의뢰는 무출력
    const r2 = await h.runEmit(runOf(h), { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: '다음 일' });
    assert.equal(r2.stdout, '');

    const a = await h.agentAfter('a1', (x: Row) => x.promptInjected != null);
    assert.deepEqual(a.promptInjected.parts, { job: JOB, role: '새 지시' });
    assert.equal(a.promptPending, false, '퇴근 중이면 false');
    assert.equal(a.promptState, 'stale');
    assert.equal('promptInjectedRecord' in a, false);
    assert.equal('injectedRecord' in a, false);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('지시를 바꾸지 않은 동료(current)·unknown은 지시 부분이 없다 → 로비면 S1(무출력), record도 생기지 않는다', { timeout: 30000 }, async () => {
  for (const recordedPrompt of [{ ...STALE, parts: { job: JOB, role: '새 지시' } }, null]) {
    const h = await boot({ roomId: 'lobby', recordedPrompt });
    try {
      for (const ev of [
        { hook_event_name: 'SessionStart', session_id: 's1', source: 'resume' },
        { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: '일' },
        { hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'sub1' },
      ]) {
        const r = await h.runEmit(runOf(h), ev);
        assert.equal(r.stdout, '', `${ev.hook_event_name} (${recordedPrompt ? 'current' : 'unknown'})`);
      }
      assert.equal((await rowOf(h)).promptInjectedRecord ?? null, null);
      assert.equal(h.errors, '');
    } finally {
      await h.close();
    }
  }
});
