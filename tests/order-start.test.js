import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, symlink, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { killStray, inheritedEnv } from './helpers/server-harness.js';

const project = resolve(import.meta.dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// /compact가 "Not enough messages to compact"로 바로 끝나는 것처럼, 의뢰를 넣었는데 hook이 하나도 오지 않는 경우
test('시작되지 않은 의뢰(내장 슬래시 명령 등)가 작업 중으로 남아 대기열을 막지 않는다', { timeout: 20000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-orderstart-'));
  // 서버만 끄면 pty 자식(가짜 claude)이 고아로 남는다 → 테스트가 끝난 뒤 따로 정리(테스트 시간 상한에 넣지 않는다, qa 11-20)
  t.after(() => killStray(dir), { timeout: 60000 });
  await Promise.all(['server', 'public', 'hooks', 'packs'].map((p) => cp(join(project, p), join(dir, p), { recursive: true })));
  await symlink(join(project, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  const win = process.platform === 'win32';
  const fake = join(dir, win ? 'fake-claude.cmd' : 'fake-claude');
  await writeFile(fake, win ? '@more\r\n' : '#!/bin/sh\nexec cat\n'); if (!win) await chmod(fake, 0o755);
  await mkdir(join(dir, 'workspace'), { recursive: true });

  const port = 46000 + process.pid % 15000;
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], { cwd: dir, env: { ...inheritedEnv(), JIMUSHO_BOARDS: '0', PORT: String(port), CLAUDE_BIN: fake, JIMUSHO_HOOK_TOKEN: 'start-test', JIMUSHO_LANG: 'ko', JIMUSHO_START_TIMEOUT_MS: '400' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  server.stderr.on('data', (d) => errors += d);
  let ws;
  try {
    await Promise.race([
      new Promise((ok) => { let out = ''; server.stdout.on('data', (d) => { out += d; if (out.includes('http://')) ok(); }); }),
      once(server, 'exit').then(([code]) => { throw new Error(`server exited ${code}: ${errors}`); }),
    ]);
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const messages = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw)));
    await once(ws, 'open');
    const wait = async (pred, from = 0) => {
      for (let i = 0; i < 400; i++) {
        const found = messages.slice(from).find(pred);
        if (found) return found;
        await sleep(10);
      }
      throw new Error(`Message missing. Last: ${JSON.stringify(messages.slice(-3))}`);
    };
    const send = (msg) => { const from = messages.length; ws.send(JSON.stringify(msg)); return from; };
    let from = send({ type: 'hire', name: '기획자', job: { preset: 'writer' }, hero: 'mage', cwd: join(dir, 'workspace') });
    const id = (await wait((m) => m.type === 'agent' && m.agent.name === '기획자', from)).agent.id;
    const hook = (event) => fetch(`${base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': 'start-test', 'x-agent-id': id }, body: JSON.stringify(event) });
    const agentAfter = (from, pred) => wait((m) => m.type === 'agent' && m.agent.id === id && pred(m.agent), from).then((m) => m.agent);

    // 출근: 의뢰를 넣으면 소환되고 SessionStart로 준비가 끝난다
    from = send({ type: 'order', id, requestId: 'r1', text: '/compact' });
    await agentAfter(from, (a) => a.status === 'booting');
    from = messages.length;
    send({ type: 'order', id, requestId: 'r2', text: '기획서를 써 줘' });
    await hook({ hook_event_name: 'SessionStart', source: 'startup' });
    // /compact가 들어가 작업 중이 되었다가, hook 없이 끝나면 대기열의 다음 의뢰로 넘어간다
    await agentAfter(from, (a) => a.status === 'working' && a.queue.length === 1);
    const cmdLog = await wait((m) => m.type === 'log' && m.entry.text?.k === 'log.commandNoTurn', from);
    assert.equal(cmdLog.entry.level, 'warn');
    const next = await agentAfter(messages.indexOf(cmdLog), (a) => a.status === 'working');
    assert.equal(next.queue.length, 0, '다음 의뢰가 터미널로 들어갔다');
    assert.equal(next.queuePaused, null);

    // 일반 의뢰(r2)가 시작되지 않으면 대기로 돌리되, 남은 대기열(r3)은 사람이 확인하도록 일시정지한다
    from = send({ type: 'order', id, requestId: 'r3', text: '다음 과업' });
    const idle = await agentAfter(from, (a) => a.status === 'idle' && a.queuePaused);
    assert.equal(idle.queue.length, 1);
    assert.equal(idle.queuePaused.reason.k, 'pause.notStarted');
    await wait((m) => m.type === 'log' && m.entry.text?.k === 'log.notStarted', from);

    // 시작 신호(UserPromptSubmit)가 제때 오면 감시는 아무것도 하지 않는다
    from = send({ type: 'resumeQueue', id });
    await agentAfter(from, (a) => a.status === 'working' && a.queue.length === 0);
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '다음 과업' });
    await sleep(700);
    const after = messages.filter((m) => m.type === 'agent' && m.agent.id === id).at(-1).agent;
    assert.equal(after.status, 'working');
    assert.ok(after.currentTask);
  } finally {
    ws?.close();
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  }
});
