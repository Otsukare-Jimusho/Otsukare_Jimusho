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

test('실시간 로그를 동료별로, 또는 전부 지우고 재연결해도 지워진 상태가 유지된다', { timeout: 20000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-clearlogs-'));
  // 서버만 끄면 pty 자식(가짜 claude)이 고아로 남는다 → 테스트가 끝난 뒤 따로 정리(테스트 시간 상한에 넣지 않는다, qa 11-20)
  t.after(() => killStray(dir), { timeout: 60000 });
  await Promise.all(['server', 'public', 'hooks', 'packs'].map((p) => cp(join(project, p), join(dir, p), { recursive: true })));
  await symlink(join(project, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  const win = process.platform === 'win32';
  const fake = join(dir, win ? 'fake-claude.cmd' : 'fake-claude');
  await writeFile(fake, win ? '@more\r\n' : '#!/bin/sh\nexec cat\n'); if (!win) await chmod(fake, 0o755);
  await mkdir(join(dir, 'workspace'), { recursive: true });

  const port = 26000 + process.pid % 20000;
  const server = spawn(process.execPath, ['server/index.js'], { cwd: dir, env: { ...inheritedEnv(), JIMUSHO_BOARDS: '0', PORT: String(port), CLAUDE_BIN: fake, JIMUSHO_HOOK_TOKEN: 'clear-test', JIMUSHO_LANG: 'ko' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  server.stderr.on('data', (d) => errors += d);
  const sockets = [];
  const connect = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    sockets.push(ws);
    const messages = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw)));
    await once(ws, 'open');
    const wait = async (pred, from = 0) => {
      for (let i = 0; i < 300; i++) {
        const found = messages.slice(from).find(pred);
        if (found) return found;
        await sleep(10);
      }
      throw new Error(`Message missing. Last: ${JSON.stringify(messages.slice(-3))}`);
    };
    return { ws, messages, wait, send: (m) => ws.send(JSON.stringify(m)) };
  };
  try {
    await Promise.race([
      new Promise((ok) => { let out = ''; server.stdout.on('data', (d) => { out += d; if (out.includes('http://')) ok(); }); }),
      once(server, 'exit').then(([code]) => { throw new Error(`server exited ${code}: ${errors}`); }),
    ]);
    const c = await connect();
    await c.wait((m) => m.type === 'snapshot');
    const hire = async (name) => {
      c.send({ type: 'hire', name, job: { preset: 'developer' }, hero: 'mage', cwd: join(dir, 'workspace') });
      return (await c.wait((m) => m.type === 'agent' && m.agent.name === name)).agent.id;
    };
    const a = await hire('가 동료');
    const b = await hire('나 동료');
    await c.wait((m) => m.type === 'log' && m.entry.agentId === b);

    const snapshotLogs = async () => {
      const other = await connect();
      const snap = await other.wait((m) => m.type === 'snapshot');
      other.ws.close();
      return snap.logs;
    };
    const before = await snapshotLogs();
    assert.ok(before.some((e) => e.agentId === a) && before.some((e) => e.agentId === b));

    // 한 동료의 기록만 지운다 → 다른 동료의 기록은 남는다
    let from = c.messages.length;
    c.send({ type: 'clearLogs', agentId: a });
    assert.deepEqual(await c.wait((m) => m.type === 'logsCleared', from), { type: 'logsCleared', agentId: a });
    const afterOne = await snapshotLogs();
    assert.ok(!afterOne.some((e) => e.agentId === a));
    assert.ok(afterOne.some((e) => e.agentId === b));

    // 전부 지운다 → 재연결해도 비어 있다
    from = c.messages.length;
    c.send({ type: 'clearLogs' });
    assert.deepEqual(await c.wait((m) => m.type === 'logsCleared', from), { type: 'logsCleared', agentId: null });
    assert.deepEqual(await snapshotLogs(), []);
  } finally {
    for (const ws of sockets) ws.close();
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  }
});
