import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { describeTool } from '../server/describe.js';
import { tx } from '../public/i18n.js';
import { inheritedEnv, killStray, copyApp } from './helpers/server-harness.js';
import { winFakeClaude } from './helpers/win-launcher.js';

const ko = (v: unknown) => tx(v, 'ko');


test('질문·계획 승인 도구는 확인 대기 행동으로 분류한다', () => {
  const ask = describeTool('AskUserQuestion', { questions: [{ question: '어떤 DB를 쓸까요?' }] });
  assert.equal(ask.kind, 'ask');
  assert.equal(ask.waitingKind, 'question');
  assert.equal(ask.waitingMessage, '어떤 DB를 쓸까요?');
  assert.equal(ask.monster, null);
  assert.equal(describeTool('ExitPlanMode', {}).waitingKind, 'plan');
});

test('도구 실패·중단·API 실패·질문 대기를 상태와 과업 결과에 반영한다', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-hooks-'));
  await copyApp(dir, { packs: false });
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  // hook 처리만 검증하므로 실제 claude는 필요 없다. 입력만 받고 살아 있는 가짜 프로세스를 띄운다
  //  Windows: 예전에는 없는 실행 파일로 소환을 실패시켰는데, 그러면 아래의 출근 push(status≠offline)가 오지 않아 늘 실패했다
  //  → 하네스의 .exe 런처(win-launcher.js)로 같은 역할(cat처럼 입력만 받기)을 하는 node 스크립트를 띄운다
  let fake;
  if (process.platform === 'win32') {
    await writeFile(join(dir, 'fake-claude.mjs'), 'process.stdin.on("data", () => {}); process.stdin.resume(); setInterval(() => {}, 1 << 30);\n');
    fake = await winFakeClaude(dir);
    assert.ok(fake, 'Windows 가짜 claude 런처를 만들 수 없음(csc.exe 없음)');
  } else { fake = join(dir, 'fake-claude'); await writeFile(fake, '#!/bin/sh\nexec cat\n'); await chmod(fake, 0o755); }
  const port = 16000 + process.pid % 20000;
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['dist/server/index.js'], { cwd: dir, env: { ...inheritedEnv(), JIMUSHO_BOARDS: '0', PORT: String(port), CLAUDE_BIN: fake, JIMUSHO_HOOK_TOKEN: 'hook-test' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  server.stderr.on('data', (d) => errors += d);
  let ws;
  try {
    await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(([code]) => { throw new Error(`server exited ${code}: ${errors}`); })]);
    ws = new WebSocket(base.replace('http:', 'ws:'));
    // 서버가 보낸 ws 메시지 (외부 JSON)
    const messages: Record<string, any>[] = [];
    ws.on('message', (raw) => messages.push(JSON.parse(String(raw))));
    await once(ws, 'open');
    const wait = async (predicate: (m: Record<string, any>) => boolean, from = 0) => {
      for (let i = 0; i < 300; i++) {
        const found = messages.slice(from).find(predicate);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`Message missing. Last: ${JSON.stringify(messages.slice(-3))}`);
    };
    ws.send(JSON.stringify({ type: 'hire', name: '검증 동료', cls: 'developer', cwd: join(dir, 'workspace') }));
    // 고용하면 서버가 바로 출근시키고 다시 push한다 → 출근 push까지 받은 뒤 시작해야 hook()이 늦은 출근 push를 자기 응답으로 잡지 않는다
    const id = (await wait((m) => m.type === 'agent' && m.agent.name === '검증 동료' && m.agent.status !== 'offline')).agent.id;
    // hook을 보낸 뒤 그 이벤트가 반영된 에이전트 상태를 돌려준다
    const hook = async (event: Record<string, unknown>) => {
      const from = messages.length;
      const res = await fetch(`${base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': 'hook-test', 'x-agent-id': id }, body: JSON.stringify(event) });
      assert.equal(res.status, 204);
      return (await wait((m) => m.type === 'agent' && m.agent.id === id, from)).agent;
    };
    const doneTask = (result: unknown) => wait((m) => m.type === 'doneTasks' && m.doneTasks[0]?.result === result);

    await hook({ hook_event_name: 'SessionStart' });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'DB 설계' });

    // 3) 질문 도구: 공격이 아니라 질문 대기. 이어지는 권한 알림이 질문을 덮어쓰지 않는다
    let a = await hook({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '어떤 DB를 쓸까요?' }] } });
    assert.equal(a.status, 'waiting');
    assert.equal(a.waitingKind, 'question');
    assert.equal(a.waitingMessage, '어떤 DB를 쓸까요?');
    a = await hook({ hook_event_name: 'Notification', message: 'Claude needs your permission' });
    assert.equal(a.waitingKind, 'question');
    a = await hook({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' });
    assert.equal(a.status, 'working');
    a = await hook({ hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode', tool_input: {} });
    assert.equal(a.waitingKind, 'plan');
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode' });

    // 2) 도구 실패: 작업은 계속되지만 실패 행동으로 표시
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } });
    a = await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Command exited with non-zero status code 1', is_interrupt: false });
    assert.equal(a.status, 'working');
    assert.equal(a.action.kind, 'fail');
    assert.match(ko(a.action.text), /non-zero/);
    assert.equal(a.currentTask.failures, 1);

    // 압축 뒤 PostCompact를 놓쳐도 SessionStart(compact)가 '정리 중'을 푼다 (시전 포즈·대기열 막힘에 갇히지 않게)
    a = await hook({ hook_event_name: 'PreCompact', trigger: 'auto' });
    assert.equal(a.compacting, true);
    a = await hook({ hook_event_name: 'SessionStart', source: 'compact' });
    assert.equal(a.compacting, false, 'SessionStart(compact)로 정리 중 해제');
    assert.equal(a.status, 'working', '과업 중이면 작업 중 유지');
    assert.match(ko(a.action.text), /정리한 기억/, '정리 뒤 행동 문구');

    // 1) API 오류로 턴 종료: Stop 없이도 대기 상태로 돌아오고 과업은 실패로 기록
    a = await hook({ hook_event_name: 'StopFailure', error: 'rate_limit', error_details: '429 Too Many Requests', last_assistant_message: 'API Error: Rate limit reached' });
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
    assert.equal(a.action, null);
    const failed = (await doneTask('failed')).doneTasks[0];
    assert.equal(ko(failed.failReason), '사용량 한도 초과');
    assert.match(failed.summary, /429/);

    // 터미널 Esc 중단: Stop hook 없이도 과업을 중단으로 정리
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '긴 작업' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'README.md' } });
    a = await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Read', tool_input: { file_path: 'README.md' }, error: 'Interrupted by user', is_interrupt: true });
    assert.equal(a.status, 'idle');
    assert.equal(a.currentTask, null);
    assert.equal((await doneTask('interrupted')).doneTasks[0].text, '긴 작업');

    // 과업이 없을 때 늦게 도착한 실패 이벤트는 무시
    a = await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Read', error: 'late', is_interrupt: false }).catch(() => null);
    assert.equal(a, null);
  } finally {
    ws?.terminate();
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
    await killStray(dir); // Windows: 서버를 꺼도 pty 자식(가짜 claude)이 남는다 → 이 임시 폴더의 프로세스만 끈다
  }
});
