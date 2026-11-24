// WS newConversation {id}: 퇴근 중일 때만 새 대화(새 sessionId, resume 없음)로 출근한다. 출근 중이면 agent.err.freshOnline
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { startServer, sleep } from './helpers/server-harness.js';
import { m, tx, setLang } from '../public/i18n.js';

const CWD = resolve(import.meta.dirname, '..');
const seed = { id: 'a1', name: '검증', job: { preset: 'developer' }, role: '', cwd: CWD, sessionId: 's1', hasHistory: true, xp: 0, createdAt: 1, queue: [] };

test('agent.err.freshOnline: 한국어·영어 문구가 있고 이름이 들어간다', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const text = tx(m('agent.err.freshOnline', { name: '검증' }));
    assert.match(text, /검증/);
    assert.notEqual(text, 'agent.err.freshOnline');
  }
  setLang('ko');
});

test('서버: 출근 중이면 newConversation은 오류이고 대화가 그대로, 퇴근 중이면 새 대화로 출근한다', { timeout: 40000 }, async () => {
  const h = await startServer({ data: { 'agents.json': [seed] } });
  try {
    await h.snapshot();

    // 출근 중 → 오류, 다시 띄우지 않는다
    const first = await h.summon('a1');
    assert.deepEqual(first.argv.slice(first.argv.indexOf('--resume'), first.argv.indexOf('--resume') + 2), ['--resume', 's1']);
    const runs = (await h.fakeRuns()).length;
    let from = h.send({ type: 'newConversation', id: 'a1', requestId: 'r1' });
    const e = await h.wait((x: any) => x.type === 'error', from);
    assert.equal(e.message.k, 'agent.err.freshOnline');
    assert.equal(e.requestId, 'r1');
    await sleep(300);
    assert.equal((await h.fakeRuns()).length, runs, '출근 중엔 새로 띄우지 않음');

    // 퇴근 중 → 새 대화로 출근 (기존 s1을 resume하지 않고 새 session-id)
    await h.dismiss('a1');
    from = h.send({ type: 'newConversation', id: 'a1' });
    let run = null;
    for (let i = 0; i < 500 && !run; i++) { run = (await h.fakeRuns()).slice(runs).find((r) => r.env.JIMUSHO_AGENT_ID === 'a1'); if (!run) await sleep(20); }
    assert.ok(run, '새 대화로 출근해야 함');
    const a = await h.agentAfter('a1', (x: any) => x.status !== 'offline', from);
    assert.notEqual(a.status, 'offline');
    // 서버 상태로 확인한다 (Windows 가짜 claude(.cmd)는 줄바꿈 인자 뒤를 잘라 argv만으로는 검사가 공허해진다)
    assert.ok(typeof a.sessionId === 'string' && a.sessionId.length > 0, '새 sessionId가 있어야 함');
    assert.notEqual(a.sessionId, 's1', '새 sessionId');
    assert.equal(a.hasHistory, false);
    assert.ok(a.recordedPrompt?.text?.startsWith('## 직업\n'), `이름표 붙은 새 기록: ${JSON.stringify(a.recordedPrompt?.text?.slice(0, 40))}`);
    assert.equal(a.promptState, 'current');
    // argv가 끝까지 남은 경우(-n 이 보이면)에만 실행 인자도 확인한다
    if (run.argv.includes('-n')) {
      assert.ok(!run.argv.includes('--resume'), `resume하면 안 됨: ${run.argv.slice(-4).join(' ')}`);
      const i = run.argv.indexOf('--session-id');
      assert.notEqual(i, -1, '--session-id가 있어야 함');
      assert.equal(run.argv[i + 1], a.sessionId);
    }
    assert.ok(!h.messages.slice(from).some((x: any) => x.type === 'error'), '오류 없음');

    // 없는 동료 → 조용히 무시 (summon과 같다)
    from = h.send({ type: 'newConversation', id: 'nope' });
    await sleep(200);
    assert.ok(!h.messages.slice(from).some((x: any) => x.type === 'error'));
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
