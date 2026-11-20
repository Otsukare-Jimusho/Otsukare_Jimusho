// 소환수(백그라운드 서브에이전트)가 남은 채 메인 턴이 끝나면 과업을 닫지 않고 작업 중으로 붙잡아 둔다.
// hook 순서는 실제 claude 2.1.329에서 기록한 것을 그대로 쓴다:
//   UserPromptSubmit → PreToolUse Agent(run_in_background) → SubagentStart → PostToolUse Agent → Stop(메인 턴 끝)
//   → 서브의 PreToolUse/PostToolUse(agent_id) → SubagentStop → UserPromptSubmit <task-notification> → Stop
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startServer, sleep } from './helpers/server-harness.js';

const notification = (id) => `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n</task-notification>`;
const fighting = (a) => !!a.currentTask && (a.status === 'working' || a.status === 'waiting');

async function setup(h, name) {
  const { id, run } = await h.hire({ name });
  const sid = h.agent(id).sessionId;
  const hook = async (ev) => {
    const from = h.messages.length;
    await h.postHook(id, { session_id: sid, ...ev });
    return h.agentAfter(id, () => true, from);
  };
  const doneOf = () => (h.messages.filter((x) => x.type === 'doneTasks').at(-1)?.doneTasks || []).filter((t) => t.agentId === id);
  const logs = (k) => h.messages.filter((x) => x.type === 'log' && x.entry.agentId === id && x.entry.text?.k === k).length;
  // 사람 의뢰 → 백그라운드 서브에이전트 하나 띄우고 메인 턴 끝
  const launch = async (prompt, sub) => {
    await hook({ hook_event_name: 'UserPromptSubmit', prompt });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '조사', prompt: 'x', run_in_background: true } });
    await hook({ hook_event_name: 'SubagentStart', agent_id: sub, agent_type: 'general-purpose' });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent' });
    return hook({ hook_event_name: 'Stop', last_assistant_message: '서브에이전트를 기다리는 중이에요' });
  };
  return { id, run, hook, doneOf, logs, launch };
}

test('소환수가 남으면 Stop에도 과업을 유지하고, 서브의 도구 사용이 전투로 반영된 뒤 완료 알림 턴의 Stop에서 끝난다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { run, hook, doneOf, logs, launch } = await setup(h, '소환사');

    // 메인 턴 끝(Stop) → 과업 유지, 작업 중, 결과 검토에는 아직 없음
    let a = await launch('조사해 줘', 'sub1');
    assert.equal(a.status, 'working');
    assert.ok(fighting(a), '전투 화면 유지');
    assert.equal(a.currentTask.text, '조사해 줘');
    assert.ok(a.monster);
    assert.equal(a.action.icon, '🧚');
    assert.equal(a.subagents.length, 1);
    assert.equal(doneOf().length, 0, '아직 결과 검토에 올리지 않음');
    assert.equal(logs('log.waitingSummons'), 1);
    assert.equal(logs('log.runDone'), 0);

    // 입력창이 비어 있다는 알림이 와도 과업을 정리하지 않는다
    a = await hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    assert.ok(fighting(a));

    // 서브의 도구 사용 → 공격·몬스터 교체·도구 수 반영
    a = await hook({ hook_event_name: 'PreToolUse', agent_id: 'sub1', agent_type: 'general-purpose', tool_name: 'Read', tool_input: { file_path: join(run.cwd, 'a.md') } });
    assert.equal(a.monster, 'investigation');
    assert.equal(a.currentTask.tools, 2);
    a = await hook({ hook_event_name: 'PreToolUse', agent_id: 'sub1', agent_type: 'general-purpose', tool_name: 'Write', tool_input: { file_path: join(run.cwd, 'notes.md') }, cwd: run.cwd });
    assert.deepEqual(a.currentTask.files, ['notes.md']);
    await hook({ hook_event_name: 'PostToolUse', agent_id: 'sub1', tool_name: 'Write' });

    // 서브 종료 → 아직 과업 유지(완료 알림 턴을 기다림)
    a = await hook({ hook_event_name: 'SubagentStop', agent_id: 'sub1', agent_type: 'general-purpose' });
    assert.ok(fighting(a));
    assert.equal(a.subagents.length, 0);

    // 완료 알림 → 같은 과업으로 이어서, 새 과업 로그 없음
    const taskId = a.currentTask.id;
    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: notification('sub1') });
    assert.equal(a.currentTask.id, taskId);
    assert.equal(logs('log.taskReceived'), 1);
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '최종: 조사 끝' });
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
    const done = doneOf();
    assert.equal(done.length, 1, '결과 검토에는 한 건만');
    assert.equal(done[0].id, taskId);
    assert.equal(done[0].result, 'review');
    assert.equal(done[0].summary, '최종: 조사 끝');
    assert.equal(done[0].tools, 3);
    assert.equal('held' in done[0], false, '내부 표시는 저장하지 않음');
    assert.equal(logs('log.runDone'), 1);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('SubagentStop을 놓쳐도 완료 알림의 task-id로 소환수를 빼고 끝난다. 기다리는 중 사람 의뢰가 오면 앞 과업은 검토로 올린다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { hook, doneOf, launch } = await setup(h, '소환사2');

    // SubagentStop 없이 바로 완료 알림
    await launch('첫 일', 'subA');
    let a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: notification('subA') });
    assert.equal(a.subagents.length, 0);
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '첫 일 끝' });
    assert.equal(a.status, 'idle');
    assert.equal(doneOf()[0].summary, '첫 일 끝');

    // 기다리는 중 사람이 새 일을 맡김 → 앞 과업은 지금까지의 결과로 review, 새 과업 시작
    await launch('둘째 일', 'subB');
    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: '셋째 일' });
    assert.equal(a.currentTask.text, '셋째 일');
    const second = doneOf().find((t) => t.text === '둘째 일');
    assert.equal(second.result, 'review');
    assert.equal(second.summary, '서브에이전트를 기다리는 중이에요');
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('안전장치: 마지막 소환수가 끝났는데 완료 알림 턴이 오지 않으면 지금까지의 결과로 끝낸다', { timeout: 60000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_SUMMON_GRACE_MS: '300' } });
  try {
    const { id, hook, doneOf, logs, launch } = await setup(h, '소환사3');
    await launch('조사해 줘', 'subC');
    let a = await hook({ hook_event_name: 'SubagentStop', agent_id: 'subC' });
    assert.ok(fighting(a));
    a = await h.agentAfter(id, (x) => x.status === 'idle' && x.currentTask == null);
    assert.equal(doneOf()[0].result, 'review');
    assert.equal(doneOf()[0].summary, '서브에이전트를 기다리는 중이에요');
    assert.equal(logs('log.summonsLost'), 1);

    // 완료 알림 턴이 제때 시작되면 안전장치는 작동하지 않는다
    await launch('다시', 'subD');
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'subD' });
    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: notification('subD') });
    await sleep(600);
    assert.ok(fighting(h.agent(id)), '알림 턴 도중에 끝내지 않음');
    assert.equal(logs('log.summonsLost'), 1);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
