// F-3: UserPromptSubmit으로 들어오는 시스템 메시지(서브에이전트 완료 알림 등)는 과업으로 세지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { isSystemPrompt } from '../server/system-prompt.js';
import { startServer } from './helpers/server-harness.js';

test('isSystemPrompt: 알림 태그로 시작하면 시스템 메시지, 사람 의뢰는 아니다', () => {
  for (const p of [
    '<agent-message from="researcher">조사 끝났어요</agent-message>',
    '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>',
    '  \n<task-notification><status>failed</status></task-notification>',
    '<cross-session-message from="pm">공지</cross-session-message>',
    '<agent-message>',
  ]) assert.equal(isSystemPrompt(p), true, p);
  for (const p of [
    '보고서 써 줘',
    '<agent-message> 태그가 뭔지 설명해 줘'.replace('<agent-message>', '`<agent-message>`'), // 백틱 안
    '이 로그 봐 줘: <task-notification>…',
    '<agent-messages>',
    '<task-notifications foo>',
    '<div>html</div>',
    '',
    null,
    undefined,
    42,
  ]) assert.equal(isSystemPrompt(p), false, String(p));
});

const CWD = resolve(import.meta.dirname, '..');
const ROOMS = {
  officeRules: null,
  rooms: [
    { id: 'lobby', name: null, order: 0 },
    { id: 'r_pay', name: '결제 모듈', rules: '커밋 전에 테스트를 돌려 주세요.', rulesRev: 1, prevRules: '', order: 1, createdAt: 1, deletedAt: null },
  ],
};
const seed = { id: 'a1', name: '검증', job: { preset: 'developer' }, role: '', cwd: CWD, sessionId: 's1', hasHistory: true, xp: 0, createdAt: 1, queue: [], roomId: 'r_pay' };
const ups = (prompt) => ({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt });
const taskLogs = (h) => h.messages.filter((x) => x.type === 'log' && x.entry.text?.k === 'log.taskReceived');

test('서버: 시스템 메시지는 과업을 바꾸거나 만들지 않고 로그도 없다. 방 규칙 주입 판정은 그대로', { timeout: 30000 }, async () => {
  const h = await startServer({ data: { 'agents.json': [seed], 'rooms.json': ROOMS } });
  try {
    // 사람 의뢰 → 새 과업 + 로그 (주입 대상이면 200)
    assert.equal((await h.postHook('a1', ups('결제 모듈 고쳐 줘'))).status, 200);
    const t1 = (await h.agentAfter('a1', (x) => x.currentTask?.text === '결제 모듈 고쳐 줘')).currentTask;
    assert.equal(taskLogs(h).length, 1);

    // 과업 도중 서브에이전트 완료 알림 → 과업 유지, 로그 없음. 주입 판정은 사람 의뢰와 같다(아직 ack 없음 → 다시 200)
    let from = h.messages.length;
    const r = await h.postHook('a1', ups('<agent-message from="sub">조사 끝</agent-message>'));
    assert.equal(r.status, 200);
    assert.match(r.json.hookSpecificOutput.additionalContext, /결제 모듈/);
    let a = await h.agentAfter('a1', () => true, from);
    assert.equal(a.currentTask?.id, t1.id, '과업이 바뀌면 안 됨');
    assert.equal(a.status, 'working');
    assert.equal(taskLogs(h).length, 1);

    // 과업 끝 → 쉬는 중에 작업 알림 → 일은 하지만(working) 과업은 없다 → Stop은 과업 없이 끝난다
    from = h.messages.length;
    await h.postHook('a1', { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: '완료' });
    await h.agentAfter('a1', (x) => x.status === 'idle' && x.currentTask == null, from);
    from = h.messages.length;
    await h.postHook('a1', ups('<task-notification><status>completed</status></task-notification>'));
    a = await h.agentAfter('a1', (x) => x.status === 'working', from);
    assert.equal(a.currentTask, null);
    assert.equal(taskLogs(h).length, 1);
    from = h.messages.length;
    await h.postHook('a1', { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: '알림 처리' });
    await h.agentAfter('a1', (x) => x.status === 'idle', from);
    const done = h.messages.filter((x) => x.type === 'doneTasks').at(-1).doneTasks;
    assert.equal(done.length, 1, '완료 과업은 사람 의뢰 1건뿐');
    assert.equal(done[0].text, '결제 모듈 고쳐 줘');

    // 다시 사람 의뢰 → 정상적으로 새 과업
    await h.postHook('a1', ups('다음 일'));
    await h.agentAfter('a1', (x) => x.currentTask?.text === '다음 일');
    assert.equal(taskLogs(h).length, 2);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
