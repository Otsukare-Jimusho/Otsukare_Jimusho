// F-3: UserPromptSubmit으로 들어오는 시스템 메시지(서브에이전트 완료 알림 등)는 과업으로 세지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { isSystemPrompt, peerTaskText, stripPasteWrapper } from '../server/system-prompt.js';
import { startServer } from './helpers/server-harness.js';
import type { Agent, DoneTask } from "../server/index.js";
// 하네스(JS)가 돌려주는 서버·기록 모양
type Harness = Awaited<ReturnType<typeof startServer>>;
type Msg = { type: string; [k: string]: any };
// 실제로 띄운 실행 인자의 세션 id(출근 메시지가 늦게 와도 옛 sessionId를 쓰지 않게 — 고용 직후 경합)
const sidOf = (run: { argv?: string[] } | null | undefined): string => { const a = run?.argv ?? []; const i = a.indexOf('--session-id'); return i >= 0 ? a[i + 1] : a[a.indexOf('--resume') + 1]; };

test('isSystemPrompt: 알림 태그로 시작하면 시스템 메시지, 사람 의뢰는 아니다', () => {
  for (const p of [
    '<agent-message from="researcher">조사 끝났어요</agent-message>',
    '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>',
    '  \n<task-notification><status>failed</status></task-notification>',
    '<agent-message>',
  ]) assert.equal(isSystemPrompt(p), true, p);
  for (const p of [
    '<cross-session-message from="pm">공지</cross-session-message>', // 다른 세션 메시지는 새로 맡긴 일 → 사람 의뢰처럼 과업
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

test('peerTaskText: 다른 세션 메시지는 태그를 벗겨 "[보낸 이] 본문"으로, 그 밖에는 null', () => {
  const raw = '<cross-session-message from="uds:\\\\.\\pipe\\LOCAL\\cc-msg-1" from-name="pm" from-mode="prompting">\n[PM] F-5 구현해 주세요\n</cross-session-message>';
  assert.equal(peerTaskText(raw), '[pm] [PM] F-5 구현해 주세요');
  assert.equal(peerTaskText('<cross-session-message from="x">본문만</cross-session-message>'), '본문만');
  assert.equal(peerTaskText('  <cross-session-message>\n여러 줄\n둘째 줄\n</cross-session-message>\n'), '여러 줄\n둘째 줄');
  // qa N-1: 닫는 태그 뒤에 글이 붙거나 블록이 둘이어도 첫 블록 본문만 이름이 된다
  assert.equal(peerTaskText(raw + '\n\nThis came from another Claude session'), '[pm] [PM] F-5 구현해 주세요');
  assert.equal(peerTaskText(raw + '\n<cross-session-message from-name="qa">둘째</cross-session-message>'), '[pm] [PM] F-5 구현해 주세요');
  for (const p of ['보고서 써 줘', '이건 <cross-session-message>…</cross-session-message>', '<cross-session-message from="pm">닫는 태그 없음', '<cross-session-messages>x</cross-session-messages>', null, undefined])
    assert.equal(peerTaskText(p), null, String(p));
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
const ups = (prompt: string) => ({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt });
const taskLogs = (h: Harness) => h.messages.filter((x: Msg) => x.type === 'log' && x.entry.text?.k === 'log.taskReceived');

test('서버(출근 없음): 시스템 메시지는 새 과업·로그를 만들지 않고, 되살릴 과업이 없으면 과업 없이 처리. 방 규칙 주입 판정은 그대로', { timeout: 30000 }, async () => {
  const h = await startServer({ data: { 'agents.json': [seed], 'rooms.json': ROOMS } });
  try {
    // 사람 의뢰 → 새 과업 + 로그 (주입 대상이면 200)
    assert.equal((await h.postHook('a1', ups('결제 모듈 고쳐 줘'))).status, 200);
    const t1 = (await h.agentAfter('a1', (x: Agent) => x.currentTask?.text === '결제 모듈 고쳐 줘')).currentTask;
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

    // 과업 끝 → 쉬는 중에 작업 알림. 이 동료는 출근(runtime) 없이 hook만 받으므로 되살릴 "이번 출근의 마지막 과업"이 없다
    // → 일은 하지만(working) 과업은 없다 → Stop은 과업 없이 끝난다 (출근 중 흐름은 아래 테스트)
    from = h.messages.length;
    await h.postHook('a1', { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: '완료' });
    await h.agentAfter('a1', (x: Agent) => x.status === 'idle' && x.currentTask == null, from);
    from = h.messages.length;
    await h.postHook('a1', ups('<task-notification><status>completed</status></task-notification>'));
    a = await h.agentAfter('a1', (x: Agent) => x.status === 'working', from);
    assert.equal(a.currentTask, null);
    assert.equal(taskLogs(h).length, 1);
    from = h.messages.length;
    await h.postHook('a1', { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: '알림 처리' });
    await h.agentAfter('a1', (x: Agent) => x.status === 'idle', from);
    const done = h.messages.filter((x) => x.type === 'doneTasks').at(-1).doneTasks;
    assert.equal(done.length, 1, '완료 과업은 사람 의뢰 1건뿐');
    assert.equal(done[0].text, '결제 모듈 고쳐 줘');

    // 다시 사람 의뢰 → 정상적으로 새 과업
    await h.postHook('a1', ups('다음 일'));
    await h.agentAfter('a1', (x: Agent) => x.currentTask?.text === '다음 일');
    assert.equal(taskLogs(h).length, 2);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

// 다른 세션(PM 등) 메시지는 새로 맡긴 일: 과업이 생기고 도구 사용이 전투로 반영돼야 한다 (몬스터 없이 대기 모습으로 일하던 문제)
test('서버(출근 없음): 다른 세션 메시지는 새 과업이 되고 도구 사용·완료가 과업에 반영된다', { timeout: 30000 }, async () => {
  const h = await startServer({ data: { 'agents.json': [seed], 'rooms.json': ROOMS } });
  try {
    await h.postHook('a1', ups('<cross-session-message from="uds:x" from-name="pm" from-mode="prompting">\nF-5 구현해 주세요\n</cross-session-message>'));
    const a = await h.agentAfter('a1', (x: Agent) => x.currentTask?.text === '[pm] F-5 구현해 주세요');
    assert.equal(a.status, 'working');
    assert.ok(a.monster, '직업 기본 몬스터');
    assert.equal(taskLogs(h).length, 1);
    assert.equal(taskLogs(h)[0].entry.text.p.prompt, '[pm] F-5 구현해 주세요');
    let from = h.messages.length;
    await h.postHook('a1', { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Edit', tool_input: { file_path: join(CWD, 'a.js') }, cwd: CWD });
    assert.equal((await h.agentAfter('a1', (x: Agent) => x.currentTask?.tools === 1, from)).status, 'working');
    from = h.messages.length;
    await h.postHook('a1', { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: '구현했어요' });
    await h.agentAfter('a1', (x: Agent) => x.status === 'idle' && x.currentTask == null, from);
    const done = h.messages.filter((x) => x.type === 'doneTasks').at(-1).doneTasks;
    assert.equal(done[0].text, '[pm] F-5 구현해 주세요');
    assert.equal(done[0].tools, 1);
    assert.deepEqual(done[0].files, ['a.js']);
    assert.equal(done[0].summary, '구현했어요');
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

// 백그라운드 서브에이전트: ① 사람 의뢰 → "기다리는 중"으로 Stop ② 완료 알림 ③ 진짜 결과로 Stop
test('서버(출근 중): 완료 알림은 이번 출근의 마지막 과업을 같은 id로 다시 열고, 결과 검토에는 최신 결과 한 건만 남는다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id, run } = await h.hire({ name: '백그라운드' });
    const sid = sidOf(run);
    const hook = (ev: Record<string, unknown>) => h.postHook(id, { session_id: sid, ...ev });
    const say = (prompt: string) => hook({ hook_event_name: 'UserPromptSubmit', prompt });
    const stop = async (msg?: string): Promise<DoneTask[]> => {
      const from = h.messages.length;
      await hook({ hook_event_name: 'Stop', last_assistant_message: msg });
      await h.agentAfter(id, (x: Agent) => x.status === 'idle' && x.currentTask == null, from);
      return h.messages.filter((x: Msg) => x.type === 'doneTasks').at(-1).doneTasks.filter((t: DoneTask) => t.agentId === id);
    };
    const tool = (name: string, file?: string) => hook({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: file ? { file_path: join(run.cwd, file) } : { command: 'ls' }, cwd: run.cwd });
    const logs = (k: string) => h.messages.filter((x: Msg) => x.type === 'log' && x.entry.agentId === id && x.entry.text?.k === k).length;

    // ① 사람 의뢰 T1: 도구 2번, 파일 1개 → 서브에이전트를 띄우고 "기다리는 중"으로 끝
    await say('보고서 써 줘');
    const t1 = (await h.agentAfter(id, (x: Agent) => x.currentTask?.text === '보고서 써 줘')).currentTask;
    await tool('Bash');
    await tool('Write', 'draft.md');
    let done = await stop('서브에이전트 답을 기다리는 중이에요');
    assert.equal(done.length, 1);
    assert.equal(done[0].id, t1.id);
    assert.equal(done[0].summary, '서브에이전트 답을 기다리는 중이에요');

    // ② 완료 알림 → 같은 id로 다시 열린다(새 과업 로그 없음), 상태 working, 도구·파일은 이어서
    let from = h.messages.length;
    await say('<task-notification><task-id>b1</task-id><status>completed</status></task-notification>');
    let a = await h.agentAfter(id, (x: Agent) => x.status === 'working', from);
    assert.equal(a.currentTask?.id, t1.id, '같은 과업을 다시 열어야 함');
    assert.equal(a.currentTask.text, '보고서 써 줘');
    assert.equal(a.currentTask.tools, 2);
    assert.deepEqual(a.currentTask.files, ['draft.md']);
    assert.equal(logs('log.taskReceived'), 1);
    await tool('Edit', 'report.md');

    // ③ 진짜 결과로 Stop → 결과 검토 항목은 한 건, 요약은 ③의 결과, 도구·파일 누적, 검토 대기
    done = await stop('최종 보고서를 report.md에 썼어요');
    assert.equal(done.length, 1, '결과 검토에는 한 건만');
    assert.equal(done[0].id, t1.id);
    assert.equal(done[0].summary, '최종 보고서를 report.md에 썼어요');
    assert.equal(done[0].result, 'review');
    assert.equal(done[0].tools, 3);
    assert.deepEqual(done[0].files, ['draft.md', 'report.md']);

    // 확인 → XP +5. 그 뒤 알림이 한 번 더 와서 다시 열리고 끝나도, 다시 확인할 때 XP는 늘지 않는다
    const xp0 = h.agent(id).xp;
    from = h.messages.length;
    h.send({ type: 'confirmTask', id, taskId: t1.id });
    assert.equal((await h.agentAfter(id, (x: Agent) => x.xp === xp0 + 5, from)).xp, xp0 + 5);
    await say('<agent-message from="sub">추가로 하나 더 찾았어요</agent-message>');
    await h.agentAfter(id, (x: Agent) => x.currentTask?.id === t1.id);
    done = await stop('보고서에 하나 더 넣었어요');
    assert.equal(done.length, 1);
    assert.equal(done[0].summary, '보고서에 하나 더 넣었어요');
    assert.equal(done[0].result, 'review', '새 결과는 다시 검토 대기');
    from = h.messages.length;
    h.send({ type: 'confirmTask', id, taskId: t1.id });
    await h.wait((x: Msg) => x.type === 'doneTasks' && x.doneTasks.find((t: DoneTask) => t.id === t1.id)?.result === 'done', from);
    assert.equal(h.agent(id).xp, xp0 + 5, 'XP는 한 번만');
    const saved = (await h.readData('agents.json')).find((x: Agent) => x.id === id);
    assert.deepEqual(saved.rewardedTasks, [t1.id], '보상 기록도 한 번만');
    assert.equal((await h.readData('tasks.json')).filter((t: DoneTask) => t.id === t1.id).length, 1, '저장된 완료 과업도 한 건');
    assert.equal(logs('log.taskReceived'), 1);

    // 퇴근 뒤 다시 출근하면 "이번 출근의 마지막 과업"이 없다 → 알림은 과업 없이 처리
    await h.dismiss(id);
    await h.summon(id);
    from = h.messages.length;
    await say('<task-notification><status>completed</status></task-notification>');
    a = await h.agentAfter(id, (x: Agent) => x.status === 'working', from);
    assert.equal(a.currentTask, null);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('stripPasteWrapper: 감싼 경우 안쪽 글 그대로 / 안 감싼 경우 앞 공백만 / id 불일치·닫는 태그 없음·두 겹', () => {
  const inner = '[머리말]\n1\n  2\n\n3';
  assert.equal(stripPasteWrapper(`\n\n<pasted_content id="e4f7">\n${inner}\n</pasted_content id="e4f7">\n`), inner, '감싼 경우(실측 모양)');
  assert.equal(stripPasteWrapper(`<pasted_content id="0a1b">\r\n${inner}\r\n</pasted_content id="0a1b">`), inner, 'CRLF·끝 줄바꿈 없음');
  assert.equal(stripPasteWrapper('\n  짧은 의뢰\n두 줄 '), '짧은 의뢰\n두 줄 ', '안 감싼 경우: 앞 공백만 지우고 나머지는 그대로');
  const mismatch = `<pasted_content id="e4f7">\n${inner}\n</pasted_content id="ffff">\n`;
  assert.equal(stripPasteWrapper('\n' + mismatch), mismatch, 'id 불일치: 벗기지 않는다');
  const open = `<pasted_content id="e4f7">\n${inner}`;
  assert.equal(stripPasteWrapper(open), open, '닫는 태그 없음: 벗기지 않는다');
  const two = `<pasted_content id="aaaa">\n<pasted_content id="bbbb">\nx\n</pasted_content id="bbbb">\n</pasted_content id="aaaa">`;
  assert.equal(stripPasteWrapper(two), '<pasted_content id="bbbb">\nx\n</pasted_content id="bbbb">', '한 겹만');
  assert.equal(stripPasteWrapper(`<pasted_content id="XYZ">\nx\n</pasted_content id="XYZ">`), '<pasted_content id="XYZ">\nx\n</pasted_content id="XYZ">', 'id는 hex만');
  assert.equal(stripPasteWrapper(null), '');
});
