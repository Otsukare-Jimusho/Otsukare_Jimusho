// 턴이 끝난 뒤에도 도는 백그라운드 셸·Monitor 추적.
// hook 모양은 실제 claude에서 기록한 것을 쓴다 (server/bg-jobs.js 머리말 참고):
//   Bash PostToolUse tool_response.backgroundTaskId · Monitor PostToolUse tool_response.taskId/timeoutMs
//   끝나면 <task-notification>…<status>completed</status> · Monitor 중간 이벤트 알림에는 <status>가 없다
import test from 'node:test';
import assert from 'node:assert/strict';
import { bgJobFrom, stoppedJobId, endedTaskIds, withoutJobs, MONITOR_GRACE_MS } from '../server/bg-jobs.js';
import type { BgJob } from '../server/bg-jobs.js';
import { startServer, sleep } from './helpers/server-harness.js';
// 실제로 띄운 실행 인자의 세션 id(출근 메시지가 늦게 와도 옛 sessionId를 쓰지 않게 — 고용 직후 경합)
type Harness = Awaited<ReturnType<typeof startServer>>;
const sidOf = (run: { argv?: string[] } | null | undefined) => { const a = run?.argv ?? []; const i = a.indexOf('--session-id'); return i >= 0 ? a[i + 1] : a[a.indexOf('--resume') + 1]; };

const done = (id: string, status = 'completed') => `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>C:\\tmp\\${id}.output</output-file>\n<status>${status}</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>`;
const event = (id: string) => `<task-notification>\n<task-id>${id}</task-id>\n<summary>Monitor event: "로그 감시"</summary>\n<event>ERROR boom</event>\n</task-notification>`;
const bashRes = (id: string) => ({ stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: id });

test('bgJobFrom: 백그라운드 Bash·Monitor만 꺼내고, 포그라운드·소환수·다른 도구는 무시한다', () => {
  const j = bgJobFrom({ tool_name: 'Bash', tool_input: { command: 'npm run dev', description: '개발 서버 띄우기', run_in_background: true }, tool_response: bashRes('b1') }, 1000);
  assert.deepEqual(j, { id: 'b1', tool: 'Bash', label: '개발 서버 띄우기', startedAt: 1000 });
  // 설명이 없으면 명령 첫 줄, 길면 자른다
  assert.equal(bgJobFrom({ tool_name: 'Bash', tool_input: { command: 'sleep 10\necho hi' }, tool_response: bashRes('b2') })!.label, 'sleep 10');
  assert.equal(bgJobFrom({ tool_name: 'Bash', tool_input: { command: 'x'.repeat(200) }, tool_response: bashRes('b3') })!.label.length, 80);
  // 실행 중 Ctrl+B로 넘긴 셸: 입력에는 run_in_background가 없지만 결과에 id가 온다
  assert.equal(bgJobFrom({ tool_name: 'Bash', tool_input: { command: 'make' }, tool_response: bashRes('b4') })!.id, 'b4');
  assert.equal(bgJobFrom({ tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: 'a', stderr: '' } }), null);
  assert.equal(bgJobFrom({ tool_name: 'Bash', agent_id: 'sub1', tool_input: { command: 'x' }, tool_response: bashRes('b5') }), null, '소환수의 셸은 소환수 몫');
  assert.equal(bgJobFrom({ tool_name: 'Agent', tool_response: { isAsync: true, agentId: 'a1' } }), null);
  assert.equal(bgJobFrom({ tool_name: 'Bash', tool_response: 'text' }), null);

  const m = bgJobFrom({ tool_name: 'Monitor', tool_input: { command: 'tail -f x', description: '로그 감시', timeout_ms: 10000 }, tool_response: { taskId: 'm1', timeoutMs: 10000, persistent: false } }, 1000);
  assert.deepEqual(m, { id: 'm1', tool: 'Monitor', label: '로그 감시', startedAt: 1000, expiresAt: 1000 + 10000 + MONITOR_GRACE_MS });
  const p = bgJobFrom({ tool_name: 'Monitor', tool_input: { description: 'ws' }, tool_response: { taskId: 'm2', timeoutMs: 10000, persistent: true } });
  assert.equal('expiresAt' in p!, false, 'persistent Monitor는 만료로 정리하지 않는다');
});

test('stoppedJobId·endedTaskIds·withoutJobs', () => {
  assert.equal(stoppedJobId({ tool_name: 'TaskStop', tool_input: { task_id: 'b1' } }), 'b1');
  assert.equal(stoppedJobId({ tool_name: 'KillShell', tool_input: { shell_id: 'b2' } }), 'b2');
  assert.equal(stoppedJobId({ tool_name: 'Bash', tool_input: { task_id: 'b1' } }), null);

  assert.deepEqual(endedTaskIds(done('b1')), ['b1']);
  assert.deepEqual(endedTaskIds(event('m1')), [], 'Monitor 중간 이벤트는 끝이 아니다');
  assert.deepEqual(endedTaskIds(`${done('b1')}\n${event('m1')}\n${done('m2', 'killed')}`), ['b1', 'm2'], '여러 알림이 함께 와도 각각 본다');
  assert.deepEqual(endedTaskIds('그냥 의뢰'), []);
  assert.deepEqual(endedTaskIds(null), []);

  const jobs = [{ id: 'a' }, { id: 'b', expiresAt: 500 }, { id: 'c', expiresAt: 5000 }];
  assert.equal(withoutJobs(jobs, [], 100), jobs, '바뀐 게 없으면 같은 배열');
  assert.deepEqual(withoutJobs(jobs, ['a'], 1000).map((j) => j.id), ['c'], '끝난 것과 만료된 것을 뺀다');
  assert.deepEqual(withoutJobs(undefined, ['a']), []);
});

async function setup(h: Harness, name: string) {
  const { id, run } = await h.hire({ name });
  const sid = sidOf(run);
  const hook = async (ev: Record<string, unknown>) => {
    const from = h.messages.length;
    await h.postHook(id, { session_id: sid, ...ev });
    return h.agentAfter(id, () => true, from);
  };
  const doneOf = () => (h.messages.filter((x) => x.type === 'doneTasks').at(-1)?.doneTasks || []).filter((t: { agentId: string }) => t.agentId === id);
  const logs = (k: string) => h.messages.filter((x) => x.type === 'log' && x.entry.agentId === id && x.entry.text?.k === k).length;
  return { id, hook, doneOf, logs };
}

test('턴이 끝나도 과업은 닫히고 대기로 돌아가되, 백그라운드 셸이 끝날 때까지 목록에 남는다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { hook, doneOf, logs } = await setup(h, '셸러');
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '서버 띄우고 테스트 돌려 줘' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test', description: '테스트 실행', run_in_background: true } });
    let a = await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test', description: '테스트 실행', run_in_background: true }, tool_response: bashRes('b1') });
    assert.deepEqual(a.bgJobs.map((j: BgJob) => [j.id, j.tool, j.label]), [['b1', 'Bash', '테스트 실행']]);
    assert.equal(logs('log.bgStarted'), 1);
    // 같은 결과가 두 번 와도 한 번만 센다
    a = await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: bashRes('b1') });
    assert.equal(a.bgJobs.length, 1);

    // 메인 턴 끝: 소환수와 달리 붙잡지 않는다 → 대기 + 과업은 결과 검토로
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '테스트를 백그라운드에서 돌리는 중이에요' });
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
    assert.equal(doneOf().length, 1);
    assert.equal(a.bgJobs.length, 1, '쉬는 중에도 백그라운드 작업은 보인다');
    assert.equal(logs('log.bgLeft'), 1);

    // 완료 알림 턴 → 같은 과업을 다시 열고, 목록에서 뺀다
    const taskId = doneOf()[0].id;
    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: done('b1') });
    assert.equal(a.bgJobs.length, 0);
    assert.equal(a.currentTask.id, taskId);
    assert.equal(logs('log.bgDone'), 1);
    assert.equal(logs('log.taskReceived'), 1, '새 과업 아님');
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '테스트 통과' });
    assert.equal(a.status, 'idle');
    assert.equal(logs('log.bgLeft'), 1, '남은 작업이 없으면 알리지 않는다');
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('Monitor 중간 이벤트로는 빼지 않고, TaskStop·종료 알림·세션 종료로 뺀다. 과업이 없을 때 결과가 와도 화면에 알린다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { hook, logs } = await setup(h, '감시자');
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '로그 지켜보고 서버도 띄워 줘' });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Monitor', tool_input: { command: 'tail -f a.log', description: '로그 감시', timeout_ms: 600000 }, tool_response: { taskId: 'm1', timeoutMs: 600000, persistent: false } });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm run dev', run_in_background: true }, tool_response: bashRes('b1') });
    let a = await hook({ hook_event_name: 'Stop', last_assistant_message: '띄웠어요' });
    assert.deepEqual(a.bgJobs.map((j: BgJob) => j.id), ['m1', 'b1']);

    // Monitor 이벤트 알림 → 그대로
    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: event('m1') });
    assert.deepEqual(a.bgJobs.map((j: BgJob) => j.id), ['m1', 'b1']);
    // 알림 턴 안에서 dev 서버를 멈춤
    a = await hook({ hook_event_name: 'PostToolUse', tool_name: 'TaskStop', tool_input: { task_id: 'b1' }, tool_response: { message: 'stopped' } });
    assert.deepEqual(a.bgJobs.map((j: BgJob) => j.id), ['m1']);
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '에러 확인' });
    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: done('m1') });
    assert.equal(a.bgJobs.length, 0);
    await hook({ hook_event_name: 'Stop', last_assistant_message: '감시 끝' });

    // 과업 없이(쉬는 중) 백그라운드 결과만 와도 반영된다 (터미널에서 직접 한 경우 등)
    a = await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'watch' }, tool_response: bashRes('b9') });
    assert.equal(a.bgJobs.length, 1);
    a = await hook({ hook_event_name: 'SessionEnd', reason: 'clear' });
    assert.equal(a.bgJobs.length, 0, '세션이 바뀌면 비운다');
    assert.ok(logs('log.bgDone') >= 2);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('알림이 오지 않은 Monitor는 제한 시간이 지나면 저절로 빠진다', { timeout: 60000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_BG_GRACE_MS: '100' } });
  try {
    const { id, hook } = await setup(h, '만료');
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '잠깐 지켜봐 줘' });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Monitor', tool_input: { description: '짧은 감시' }, tool_response: { taskId: 'm1', timeoutMs: 200, persistent: false } });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Monitor', tool_input: { description: '긴 감시' }, tool_response: { taskId: 'm2', timeoutMs: 600000, persistent: false } });
    let a = await hook({ hook_event_name: 'Stop', last_assistant_message: '지켜보는 중' });
    assert.deepEqual(a.bgJobs.map((j: BgJob) => j.id), ['m1', 'm2']);
    const from = h.messages.length;
    a = await h.agentAfter(id, (x: { bgJobs: BgJob[] }) => x.bgJobs.length === 1, from);
    assert.deepEqual(a.bgJobs.map((j: BgJob) => j.id), ['m2'], '짧은 것만 만료');
    assert.equal(a.status, 'idle');
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
