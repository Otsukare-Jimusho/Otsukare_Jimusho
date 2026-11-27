import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { permissionDetail } from '../server/describe.js';
import { tx } from '../public/i18n.js';
import { inheritedEnv, copyApp } from './helpers/server-harness.js';

// 서버는 화면 문장을 메시지 객체로 보낸다 → 한국어로 번역해서 비교한다
const ko = (v: unknown) => tx(v, 'ko');
// 서버가 보낸 ws 메시지·동료 모습 (외부 JSON)
type Msg = Record<string, any>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('권한 요청 내용은 도구와 대상을 함께 보여 준다', () => {
  assert.equal(permissionDetail('Bash', { command: 'rm -rf build' }), 'Bash: rm -rf build');
  assert.equal(permissionDetail('mcp__github__create_issue', {}), 'github/create_issue');
});

// 터미널 대화상자·대기열·세션 전환처럼 hook만으로는 정리되지 않던 상태를 검증한다.
// PTY 입력을 받는 가짜 claude가 필요해서 Windows에서는 건너뛴다.
test('권한·입력 요청, 거절, 대기열 일시정지, 세션 전환, 기억 정리, 소환수, 할 일', { timeout: 30000, skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-actions-'));
  await copyApp(dir, { packs: false });
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  const fake = join(dir, 'fake-claude');
  await writeFile(fake, '#!/bin/sh\nexec cat\n');
  await chmod(fake, 0o755);
  const port = 36000 + process.pid % 20000;
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['dist/server/index.js'], { cwd: dir, env: { ...inheritedEnv(), JIMUSHO_BOARDS: '0', PORT: String(port), CLAUDE_BIN: fake, JIMUSHO_HOOK_TOKEN: 'hook-test' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  server.stderr.on('data', (d) => errors += d);
  let ws!: WebSocket; // finally에서는 ws?.로 본다
  try {
    await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(([code]) => { throw new Error(`server exited ${code}: ${errors}`); })]);
    ws = new WebSocket(base.replace('http:', 'ws:'));
    const messages: Msg[] = [];
    ws.on('message', (raw) => messages.push(JSON.parse(String(raw))));
    await once(ws, 'open');
    const wait = async (predicate: (m: Msg) => boolean, from = 0): Promise<Msg> => {
      for (let i = 0; i < 400; i++) {
        const found = messages.slice(from).find(predicate);
        if (found) return found;
        await sleep(10);
      }
      throw new Error(`Message missing. Last: ${JSON.stringify(messages.slice(-3))}`);
    };
    ws.send(JSON.stringify({ type: 'hire', name: '검증 동료', cls: 'developer', cwd: join(dir, 'workspace') }));
    // 고용 직후 서버가 바로 출근시키며 새 sessionId를 만든다(기록 없음) → 출근 뒤 상태를 기준으로 삼는다.
    // 첫 'agent'(퇴근 상태)를 쓰면 출근 push가 늦게 올 때 sessionId가 어긋난다(부하 때 간헐 실패)
    const hired = (await wait((m: Msg) => m.type === 'agent' && m.agent.name === '검증 동료' && m.agent.status !== 'offline')).agent;
    const id = hired.id;
    const agentAfter = (from: number, pred: (a: Msg) => boolean = () => true): Promise<Msg> => wait((m: Msg) => m.type === 'agent' && m.agent.id === id && pred(m.agent), from).then((m: Msg) => m.agent);
    const hook = async (event: Record<string, unknown>) => {
      const from = messages.length;
      const res = await fetch(`${base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': 'hook-test', 'x-agent-id': id }, body: JSON.stringify(event) });
      assert.equal(res.status, 204);
      return agentAfter(from);
    };
    const send = async (msg: Record<string, unknown>, pred?: (a: Msg) => boolean) => { const from = messages.length; ws.send(JSON.stringify({ id, ...msg })); return agentAfter(from, pred); };
    const lastDone = () => [...messages].reverse().find((m: Msg) => m.type === 'doneTasks')?.doneTasks[0];

    // ① /clear 뒤 새 session_id를 따라가고, 빈 세션이므로 기록 없음으로 둔다
    let a = await hook({ hook_event_name: 'SessionStart', source: 'startup', session_id: hired.sessionId });
    assert.equal(a.sessionId, hired.sessionId);
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '첫 과업' });
    a = await hook({ hook_event_name: 'SessionEnd', reason: 'clear' });
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
    assert.equal(lastDone().result, 'interrupted');
    a = await hook({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'new-session-after-clear' });
    assert.equal(a.sessionId, 'new-session-after-clear');
    assert.equal(a.hasHistory, false);

    // ⑥③ 권한 요청: 구체적인 내용으로 대기, 늦은 알림은 덮어쓰지 않고, 승인하면 바로 작업 중
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '빌드 정리' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
    a = await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
    assert.equal(a.status, 'waiting');
    assert.equal(a.waitingKind, 'permission');
    assert.match(ko(a.waitingMessage), /Bash: rm -rf build/);
    a = await hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    assert.match(ko(a.waitingMessage), /rm -rf build/);
    a = await send({ type: 'approve' });
    assert.equal(a.status, 'working');
    a = await hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'late' });
    assert.equal(a.status, 'working', '승인 뒤 늦게 온 권한 알림이 대기를 되살리면 안 된다');
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });

    // ⑧ notification_type이 없으면 예전처럼 문구로 판단한다
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'a.md' } });
    a = await hook({ hook_event_name: 'Notification', message: 'Claude needs your permission' });
    assert.equal(a.waitingKind, 'permission');
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Read' });

    // PermissionDenied: auto 모드 거절은 대기 없이 경고만
    a = await hook({ hook_event_name: 'PermissionDenied', tool_name: 'Bash', tool_input: { command: 'rm -rf /' }, reason: '[Irreversible]' });
    assert.equal(a.status, 'working');
    assert.equal(a.action.kind, 'fail');

    // ⑦ 외부 도구 입력 요청: 승인 버튼(Enter)은 무시, 결과가 오면 대기 해제
    a = await hook({ hook_event_name: 'Elicitation', mcp_server_name: 'my-mcp', message: '토큰을 입력해 주세요', mode: 'form' });
    assert.equal(a.waitingKind, 'elicitation');
    assert.match(ko(a.waitingMessage), /my-mcp: 토큰/);
    ws.send(JSON.stringify({ type: 'approve', id }));
    // 고정 sleep 대신: 서버는 WS 메시지를 순서대로 처리하므로, 뒤에 보낸 요청의 응답이 오면 approve 처리는 끝났다
    const fence = messages.length;
    ws.send(JSON.stringify({ type: 'order', id, text: '', requestId: 'fence' }));
    await wait((m: Msg) => m.type === 'error' && m.requestId === 'fence', fence);
    assert.equal(messages.filter((m: Msg) => m.type === 'agent' && m.agent.id === id).at(-1)!.agent.status, 'waiting');
    a = await hook({ hook_event_name: 'ElicitationResult', mcp_server_name: 'my-mcp', action: 'accept', mode: 'form' });
    assert.equal(a.status, 'working');
    assert.equal(a.waitingKind, null);

    // HP 바: 상태줄이 보낸 컨텍스트 사용률을 받는다. 같은 값은 다시 보내지 않고, 다른 세션의 보고는 무시한다
    const status = async (body: Record<string, unknown>) => {
      const res = await fetch(`${base}/status`, { method: 'POST', headers: { 'x-jimusho-token': 'hook-test', 'x-agent-id': id }, body: JSON.stringify(body) });
      assert.equal(res.status, 204);
    };
    let sFrom = messages.length;
    await status({ session_id: a.sessionId, used_percentage: 37.4, context_window_size: 200000 });
    a = await agentAfter(sFrom);
    assert.deepEqual(a.context, { used: 37, size: 200000 });
    sFrom = messages.length;
    await status({ session_id: a.sessionId, used_percentage: 37.2, context_window_size: 200000 });
    await status({ session_id: 'someone-else', used_percentage: 90, context_window_size: 200000 });
    await status({ session_id: a.sessionId, used_percentage: null });
    await status({ session_id: a.sessionId, used_percentage: 52, context_window_size: 200000 });
    a = await agentAfter(sFrom);
    assert.equal(a.context.used, 52, '같은 값·다른 세션·빈 값은 건너뛰고 다음 변화만 반영');
    assert.equal((await fetch(`${base}/status`, { method: 'POST', headers: { 'x-jimusho-token': 'wrong', 'x-agent-id': id }, body: '{}' })).status, 403);

    // 3순위: 기억 정리, 소환수, 할 일, 작업 위치
    a = await hook({ hook_event_name: 'PreCompact', trigger: 'auto' });
    assert.equal(a.compacting, true);
    assert.match(ko(a.action.text), /기억을 정리/);
    a = await hook({ hook_event_name: 'PostCompact', trigger: 'auto' });
    assert.equal(a.compacting, false);
    assert.deepEqual(a.context, { used: null, size: 200000 }, '정리 직후 사용률은 다시 잴 때까지 모름');
    // PostCompact를 놓쳐도 압축 뒤 SessionStart(compact)가 '정리 중'을 푼다 (시전 포즈·대기열 막힘에 갇히지 않게)
    a = await hook({ hook_event_name: 'PreCompact', trigger: 'auto' });
    assert.equal(a.compacting, true);
    a = await hook({ hook_event_name: 'SessionStart', source: 'compact', session_id: a.sessionId });
    assert.equal(a.compacting, false, 'SessionStart(compact)로 정리 중 해제');
    assert.equal(a.status, 'working', '과업 중이면 작업 중 유지');
    assert.match(ko(a.action.text), /정리한 기억/, '정리 뒤 행동 문구');
    // 부른 적 없는 서브에이전트의 종료는 로그·연출 없이 무시한다
    const beforeStray = messages.length;
    await fetch(`${base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': 'hook-test', 'x-agent-id': id }, body: JSON.stringify({ hook_event_name: 'SubagentStop', agent_id: 'never-started', agent_type: 'Explore' }) });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'sub-1', agent_type: 'Explore' });
    const dupFrom = messages.length;
    await fetch(`${base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': 'hook-test', 'x-agent-id': id }, body: JSON.stringify({ hook_event_name: 'SubagentStart', agent_id: 'sub-1', agent_type: 'Explore' }) });
    const dupTo = messages.length;
    a = await hook({ hook_event_name: 'SubagentStart', agent_id: 'sub-2', agent_type: 'Plan' });
    assert.deepEqual(a.subagents.map((x: Msg) => x.id), ['sub-1', 'sub-2'], '같은 소환수는 한 번만 센다');
    assert.ok(!messages.slice(beforeStray).some((m: Msg) => (m.type === 'cue' && m.event === 'SubagentStop') || (m.type === 'log' && /임무를 마쳤어요/.test(ko(m.entry.text)))), '부른 적 없는 소환수의 퇴장 없음');
    assert.equal(messages.slice(dupFrom, dupTo).filter((m: Msg) => m.type === 'cue' && m.event === 'SubagentStart').length, 0, '중복 시작은 등장 연출 없음');
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'sub-2', agent_type: 'Plan' });
    a = await hook({ hook_event_name: 'SubagentStop', agent_id: 'sub-1', agent_type: 'Explore' });
    assert.equal(a.subagents.length, 0);
    await hook({ hook_event_name: 'TaskCreated', task_id: 't1', task_subject: '로그인 구현' });
    await hook({ hook_event_name: 'TaskCreated', task_id: 't2', task_subject: '테스트 작성' });
    a = await hook({ hook_event_name: 'TaskCompleted', task_id: 't1', task_subject: '로그인 구현' });
    assert.deepEqual(a.currentTask.subtasks.map((t: Msg) => [t.id, t.done]), [['t1', true], ['t2', false]]);
    const sub = join(dir, 'workspace', 'src');
    a = await hook({ hook_event_name: 'CwdChanged', old_cwd: join(dir, 'workspace'), new_cwd: sub });
    assert.equal(a.currentCwd, sub);
    a = await hook({ hook_event_name: 'PreToolUse', cwd: sub, tool_name: 'Write', tool_input: { file_path: 'app.js' } });
    assert.ok(a.currentTask.files.some((f: Msg) => f.endsWith('src/app.js')), 'cd 이후 상대 경로는 현재 위치 기준으로 기록한다');
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Write' });

    // 질문 건너뛰기: 실패가 아닌 skip. 건너뛴 뒤 턴이 이어지면 중단으로 정리하지 않는다
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'DB?' }] } });
    a = await send({ type: 'deny' });
    assert.equal(a.status, 'working');
    await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'AskUserQuestion', tool_input: {}, error: 'declined', is_interrupt: false })
      .then((x: Msg) => { assert.equal(x.action.kind, 'skip'); assert.equal(x.currentTask.failures, undefined); });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'b.md' } });
    await sleep(1500); // 일부러 기다린다: 거절 뒤 정리 타이머(settleAfterEsc 1200ms)가 지나도 진행 hook이 왔으면 정리하지 않아야 한다
    a = messages.filter((m: Msg) => m.type === 'agent' && m.agent.id === id).at(-1)!.agent;
    assert.equal(a.status, 'working');
    assert.ok(a.currentTask);
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Read' });

    // ②④ 권한 거절: Stop 없이도 중단으로 정리하고, 남은 대기열은 일시정지
    ws.send(JSON.stringify({ type: 'order', id, text: '다음 과업', requestId: 'r1' }));
    await wait((m: Msg) => m.type === 'orderAccepted' && m.requestId === 'r1');
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push' } });
    await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'git push' } });
    let from = messages.length;
    ws.send(JSON.stringify({ type: 'deny', id }));
    a = await agentAfter(from, (x: Msg) => x.status === 'idle');
    assert.equal(a.currentTask, null);
    assert.equal(a.queue.length, 1);
    assert.ok(a.queuePaused);
    assert.equal(lastDone().result, 'interrupted');
    // 일시정지 중에는 Stop이 와도 다음 과업을 보내지 않는다
    a = await hook({ hook_event_name: 'Stop' });
    assert.equal(a.queue.length, 1);
    a = await send({ type: 'resumeQueue' }, (x: Msg) => x.status === 'working');
    assert.equal(a.queue.length, 0);
    assert.equal(a.queuePaused, null);

    // ④ API 오류도 대기열을 일시정지
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '다음 과업' });
    ws.send(JSON.stringify({ type: 'order', id, text: '또 다른 과업', requestId: 'r2' }));
    await wait((m: Msg) => m.type === 'orderAccepted' && m.requestId === 'r2');
    a = await hook({ hook_event_name: 'StopFailure', error: 'rate_limit' });
    assert.equal(a.status, 'idle');
    assert.equal(ko(a.queuePaused.reason), '사용량 한도 초과');
    // 대기열을 비우면 일시정지도 풀린다
    a = await send({ type: 'cancelQueued', queueId: a.queue[0].id });
    assert.equal(a.queuePaused, null);

    // 터미널에서 직접 Esc: 실행 중이면 중단으로 정리
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '긴 생각' });
    from = messages.length;
    ws.send(JSON.stringify({ type: 'ptyInput', id, data: '\x1b' }));
    a = await agentAfter(from, (x: Msg) => x.status === 'idle');
    assert.equal(lastDone().result, 'interrupted');
    await wait((m: Msg) => m.type === 'cue' && m.id === id && m.event === 'app.interrupt', from);

    // idle_prompt: hook 없이 끝난 턴으로 '작업 중'에 갇혔으면 정리
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '멈춘 과업' });
    a = await hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
  } finally {
    ws?.terminate();
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  }
});
