// 소환수(백그라운드 서브에이전트)가 남은 채 메인 턴이 끝나면 과업을 닫지 않고 작업 중으로 붙잡아 둔다.
// hook 순서는 실제 claude 2.1.329에서 기록한 것을 그대로 쓴다:
//   UserPromptSubmit → PreToolUse Agent(run_in_background) → SubagentStart → PostToolUse Agent → Stop(메인 턴 끝)
//   → 서브의 PreToolUse/PostToolUse(agent_id) → SubagentStop → UserPromptSubmit <task-notification> → Stop
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startServer, sleep } from './helpers/server-harness.js';
import type { Agent, DoneTask, Subagent } from "../server/index.js";
// 하네스(JS)가 돌려주는 서버·기록 모양
type Harness = Awaited<ReturnType<typeof startServer>>;
type Run = { argv?: string[] } | null | undefined;
type Msg = { type: string; [k: string]: any };
// 실제로 띄운 실행 인자의 세션 id(출근 메시지가 늦게 와도 옛 sessionId를 쓰지 않게 — 고용 직후 경합)
const sidOf = (run: Run): string => { const a = run?.argv ?? []; const i = a.indexOf('--session-id'); return i >= 0 ? a[i + 1] : a[a.indexOf('--resume') + 1]; };

const notification = (id: string) => `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n</task-notification>`;
const fighting = (a: Agent) => !!a.currentTask && (a.status === 'working' || a.status === 'waiting');

async function setup(h: Harness, name: string) {
  const { id, run } = await h.hire({ name });
  const sid = sidOf(run);
  const hook = async (ev: Record<string, unknown>): Promise<Agent> => {
    const from = h.messages.length;
    await h.postHook(id, { session_id: sid, ...ev });
    return h.agentAfter(id, () => true, from);
  };
  const doneOf = (): DoneTask[] => (h.messages.filter((x: Msg) => x.type === 'doneTasks').at(-1)?.doneTasks || []).filter((t: DoneTask) => t.agentId === id);
  const logs = (k: string) => h.messages.filter((x: Msg) => x.type === 'log' && x.entry.agentId === id && x.entry.text?.k === k).length;
  // 사람 의뢰 → 백그라운드 서브에이전트 하나 띄우고 메인 턴 끝
  const launch = async (prompt: string, sub: string) => {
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
    assert.equal(a.currentTask!.text, '조사해 줘');
    assert.ok(a.monster);
    assert.equal(a.action!.icon, '🧚');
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
    assert.equal(a.currentTask!.tools, 2);
    a = await hook({ hook_event_name: 'PreToolUse', agent_id: 'sub1', agent_type: 'general-purpose', tool_name: 'Write', tool_input: { file_path: join(run.cwd, 'notes.md') }, cwd: run.cwd });
    assert.deepEqual(a.currentTask!.files, ['notes.md']);
    await hook({ hook_event_name: 'PostToolUse', agent_id: 'sub1', tool_name: 'Write' });

    // 서브 종료 → 아직 과업 유지(완료 알림 턴을 기다림)
    a = await hook({ hook_event_name: 'SubagentStop', agent_id: 'sub1', agent_type: 'general-purpose' });
    assert.ok(fighting(a));
    assert.equal(a.subagents.length, 0);

    // 완료 알림 → 같은 과업으로 이어서, 새 과업 로그 없음
    const taskId = a.currentTask!.id;
    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: notification('sub1') });
    assert.equal(a.currentTask!.id, taskId);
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
    assert.equal(a.currentTask!.text, '셋째 일');
    const second = doneOf().find((t: DoneTask) => t.text === '둘째 일');
    assert.equal(second!.result, 'review');
    assert.equal(second!.summary, '서브에이전트를 기다리는 중이에요');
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
    a = await h.agentAfter(id, (x: Agent) => x.status === 'idle' && x.currentTask == null);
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

// qa F-1: 포그라운드 소환수의 SubagentStop이 한 번 빠져도 그 뒤 과업이 '작업 중'에 갇히지 않는다
test('포그라운드 소환수는 붙잡지 않고, Stop 때 남아 있으면 정리한다. 띄운 방식을 모르는 소환수도 붙잡지 않는다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { hook, doneOf } = await setup(h, '포그라운드');
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일1' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'x', prompt: 'x' } });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'ghost', agent_type: 'Explore' });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent' });
    let a = await hook({ hook_event_name: 'Stop', last_assistant_message: '끝1' }); // SubagentStop 없이
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
    assert.equal(a.subagents.length, 0, '놓친 포그라운드 소환수 정리');
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일2' });
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '끝2' });
    assert.equal(a.status, 'idle');
    assert.deepEqual(doneOf().map((t: DoneTask) => `${t.text}:${t.result}`), ['일2:review', '일1:review']);

    // PreToolUse Agent 없이 온 SubagentStart(재개·팀원·내부 에이전트): 소환수로는 남기되 과업은 붙잡지 않는다
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일3' });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'mate', agent_type: 'teammate' });
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '끝3' });
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
    assert.equal(a.subagents.length, 1);

    // 백그라운드와 포그라운드를 함께 띄우면 백그라운드만 기다린다
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일4' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: 'bg', run_in_background: true } });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bg1' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: 'fg' } });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'fg1' });
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '기다리는 중' }); // fg1의 SubagentStop 누락
    assert.equal(a.status, 'working');
    assert.equal(a.currentTask!.text, '일4');
    assert.deepEqual(a.subagents.map((s: Subagent) => s.id).sort(), ['bg1', 'mate']);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

// qa N-2: 붙잡을 때는 Stop 연출 신호를 보내지 않는다 (Stop.default가 있는 팩에서 완료 연출이 재생되지 않게)
test('붙잡을 때는 Stop cue가 없고, 최종 Stop에서 한 번만 나온다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id, hook, launch } = await setup(h, '연출');
    const stopCues = () => h.messages.filter((x) => x.type === 'cue' && x.id === id && x.event === 'Stop');
    const before = stopCues().length;
    await launch('조사해 줘', 'subE');
    assert.equal(stopCues().length, before);
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'subE' });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: notification('subE') });
    await hook({ hook_event_name: 'Stop', last_assistant_message: '끝' });
    assert.equal(stopCues().length, before + 1);
    assert.equal(stopCues().at(-1).variant, 'review');
  } finally {
    await h.close();
  }
});

// qa F-2: 소환되지 않은 Agent 호출(거절·실패·중단)의 백그라운드 표시가 다음 소환에 붙지 않는다
test('거절·중단된 소환 호출의 표시는 다음 소환에 붙지 않는다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id, hook, doneOf } = await setup(h, '거절');
    const bgOf = (sub: string) => h.agent(id).subagents.find((s: Subagent) => s.id === sub)?.bg;
    const spawnFg = async (sub: string, toolUseId?: string) => {
      await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: toolUseId, tool_input: { prompt: 'fg' } });
      await hook({ hook_event_name: 'SubagentStart', agent_id: sub });
    };

    // R3-a 같은 턴: bg 호출 거절 → fg 소환
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일1' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu1', tool_input: { run_in_background: true } });
    await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Agent', tool_use_id: 'tu1', error: 'denied' });
    await spawnFg('fgA', 'tu2');
    assert.equal(bgOf('fgA'), false);
    // auto 모드 거절(PermissionDenied)과 실패 hook이 함께 와도 한 번만 뺀다 → 다른 호출 기록은 그대로
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu3', tool_input: { run_in_background: true } });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu4', tool_input: { run_in_background: true } });
    await hook({ hook_event_name: 'PermissionDenied', tool_name: 'Agent', tool_use_id: 'tu3', tool_input: {} });
    await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Agent', tool_use_id: 'tu3', error: 'denied' });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bgA' });
    assert.equal(bgOf('bgA'), true, 'tu4의 표시');
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'fgA' });
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'bgA' });
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'x' });

    // R3-b 다음 턴: bg 호출 뒤 Esc 중단(Stop 없음) → 다음 턴 fg 소환. tool_use_id가 없어도 같다
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일2' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { run_in_background: true } });
    await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Agent', is_interrupt: true });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일3' });
    await spawnFg('fgB');
    assert.equal(bgOf('fgB'), false);

    // 실패 hook 없이 턴이 끊겨도(다음 사람 의뢰) 앞 턴 기록은 버린다
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { run_in_background: true } });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일4' });
    await spawnFg('fgC');
    assert.equal(bgOf('fgC'), false);
    const a = await hook({ hook_event_name: 'Stop', last_assistant_message: 'y' }); // fgB·fgC의 SubagentStop 누락
    assert.equal(a.status, 'idle');
    assert.equal(a.subagents.length, 0);
    assert.equal(doneOf()[0].text, '일4');
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

// claude 2.1.329: run_in_background 없이 띄운 Agent도 기본값으로 백그라운드에서 돈다(결과 isAsync·async_launched).
// 입력만 보고 포그라운드로 기록하면 Stop에서 소환수가 지워지고 과업이 바로 끝난다 → 결과로 바로잡는다
test('run_in_background 없이 띄웠어도 결과가 비동기 실행이면 백그라운드 소환수로 붙잡는다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id, hook, doneOf } = await setup(h, '기본값');
    const bgOf = (sub: string) => h.agent(id).subagents.find((s: Subagent) => s.id === sub)?.bg;
    const asyncRes = (agentId?: string) => ({ isAsync: true, status: 'async_launched', ...(agentId ? { agentId } : {}), description: '기획서' });

    // 실제 순서: PreToolUse(키 없음) → SubagentStart → PostToolUse(isAsync, agentId) → Stop
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '기획해 줘' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu1', tool_input: { description: '기획서', prompt: 'x', subagent_type: 'general-purpose' } });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'a7c4', agent_type: 'general-purpose' });
    assert.equal(bgOf('a7c4'), false, '입력만으로는 포그라운드로 보인다');
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tu1', tool_response: asyncRes('a7c4') });
    assert.equal(bgOf('a7c4'), true);
    let a = await hook({ hook_event_name: 'Stop', last_assistant_message: '기획자가 작업을 시작했습니다' });
    assert.equal(a.status, 'working', '과업을 붙잡는다');
    assert.deepEqual(a.subagents.map((s: Subagent) => s.id), ['a7c4'], '소환수가 남는다');
    assert.equal(doneOf().length, 0);

    // 결과에 agentId가 없어도 tool_use_id로 찾는다
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '하나 더' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu2', tool_input: { prompt: 'y' } });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'b2' });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tu2', tool_response: asyncRes() });
    assert.equal(bgOf('b2'), true);

    // 결과가 SubagentStart보다 먼저 와도 대기 기록을 고쳐 둔다
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu3', tool_input: { prompt: 'z' } });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tu3', tool_response: asyncRes() });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'c3' });
    assert.equal(bgOf('c3'), true);

    // 포그라운드(결과가 비동기가 아님)는 그대로 포그라운드 → Stop 때 SubagentStop을 놓쳤으면 정리
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu4', tool_input: { prompt: 'fg' } });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'fg4' });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tu4', tool_response: { status: 'completed', content: [{ type: 'text', text: '끝' }] } });
    assert.equal(bgOf('fg4'), false);
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '기다리는 중' });
    assert.equal(a.status, 'working');
    assert.deepEqual(a.subagents.map((s: Subagent) => s.id).sort(), ['a7c4', 'b2', 'c3']);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
