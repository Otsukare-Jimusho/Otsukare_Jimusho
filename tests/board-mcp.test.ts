// hooks/board-mcp.js 단위 테스트 (기획서 11.3·11.12) — 소유: dev1
// 실제 자식 프로세스로 띄우고 가짜 /board/api(HTTP)에 붙인다. 실제 서버(포트 4777)에는 닿지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_SCHEMAS } from '../server/board-api.js';
import { createMcpServer, errorText, parseArgs, TOOLS, AUTH_LOST } from '../hooks/board-mcp.js';
import type { FetchLike } from '../hooks/board-mcp.js';
import type { AddressInfo } from 'node:net';

// 자식이 돌려준 JSON-RPC 응답(외부 JSON)
type Rpc = any;
type Call = { url?: string; method?: string; ok: boolean; tool?: string; args?: unknown; agentHeader?: string | string[] };
type Behave = (tool: string, args: unknown) => { status: number; body: unknown } | 'hang';
const connErr = (msg: string) => Object.assign(new Error(msg), { code: 'ECONNREFUSED' });
import { issueSecret } from '../server/board-secret.js';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'board-mcp.js');

// 가짜 /board/api: behave(tool, args, secretOk) → { status, body } | 'hang'
async function fakeApi(secret: string, behave: Behave) {
  const calls: Call[] = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      const ok = req.headers['x-jimusho-board-secret'] === secret;
      let j: { tool?: string; args?: unknown } = {};
      try { j = JSON.parse(b); } catch {}
      calls.push({ url: req.url, method: req.method, ok, tool: j.tool, args: j.args, agentHeader: req.headers['x-agent-id'] });
      const r = ok ? behave(j.tool!, j.args) : { status: 403, body: { ok: false, error: { code: 'auth' } } };
      if (r === 'hang') return; // 응답하지 않는다(시간 초과 확인)
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { port: (srv.address() as AddressInfo).port, calls, close: () => { srv.closeAllConnections?.(); srv.close(); } };
}

function startChild(args: string[], env: Record<string, string> = {}) {
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (k.startsWith('JIMUSHO_')) delete clean[k];
  const p = spawn(process.execPath, [SCRIPT, ...args], { env: { ...clean, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiters = new Map<number, (msg: Rpc) => void>();
  const lines: Rpc[] = [];
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      lines.push(msg);
      const w = waiters.get(msg.id); if (w) { waiters.delete(msg.id); w(msg); }
    }
  });
  let seq = 0;
  return {
    p, lines,
    send(o: unknown) { p.stdin.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n'); },
    rpc(method: string, params?: unknown): Promise<Rpc> { const id = ++seq; const pr = new Promise<Rpc>((r) => waiters.set(id, r)); this.send({ jsonrpc: '2.0', id, method, params }); return pr; },
    async stop() { p.stdin.end(); await new Promise<void>((r) => (p.exitCode != null ? r() : p.on('exit', () => r()))); },
  };
}
const until = async (f: () => unknown, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };

test('tools/list = board-api TOOL_SCHEMAS 그대로 (hello는 내놓지 않는다)', () => {
  assert.deepEqual(TOOLS.map((t) => t.name).sort(), Object.keys(TOOL_SCHEMAS).sort());
  for (const t of TOOLS) assert.deepEqual(t.inputSchema, TOOL_SCHEMAS[t.name as keyof typeof TOOL_SCHEMAS].inputSchema);
  assert.equal(TOOLS.some((t) => t.name === 'hello'), false);
  assert.deepEqual(parseArgs(['--secret-file', '/x/s', '--port', '4810']), { secretFile: '/x/s', port: 4810 });
});

test('자식 프로세스: initialize → hello, tools/call 중계(비밀값 헤더만), 오류·403·인증 끊김', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'board-mcp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { secret, file } = issueSecret(dir);
  const api = await fakeApi(secret, (tool: string) => {
    if (tool === 'hello') return { status: 200, body: { ok: true, result: { roomId: 'r1' } } };
    if (tool === 'roster') return { status: 200, body: { ok: true, result: { agents: [{ id: 'a1' }] } } };
    if (tool === 'assign') return { status: 200, body: { ok: false, error: { code: 'depsNotDone', message: 'dependency b is not reported yet', key: 'a', detail: { deps: ['b'] } } } };
    if (tool === 'quest_get') return { status: 500, body: { ok: false } };
    if (tool === 'quest_list') return { status: 403, body: {} };
    return { status: 200, body: { ok: true, result: null } };
  });
  t.after(api.close);
  const c = startChild(['--secret-file', file, '--port', String(api.port)]);
  t.after(() => c.p.kill());

  const init = await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(init.result.serverInfo.name, 'jimusho-board');
  c.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.ok(await until(() => api.calls.some((x) => x.tool === 'hello')), 'hello를 보낸다');
  assert.deepEqual(api.calls[0], { url: '/board/api', method: 'POST', ok: true, tool: 'hello', args: {}, agentHeader: undefined });

  const list = await c.rpc('tools/list', {});
  assert.deepEqual(list.result.tools.map((x: { name: string }) => x.name).sort(), Object.keys(TOOL_SCHEMAS).sort());

  const r1 = await c.rpc('tools/call', { name: 'roster', arguments: { questId: 'q1' } });
  assert.deepEqual(r1.result, { content: [{ type: 'text', text: JSON.stringify({ agents: [{ id: 'a1' }] }) }], isError: false });
  assert.deepEqual(api.calls.at(-1)!.args, { questId: 'q1' });

  const r2 = await c.rpc('tools/call', { name: 'assign', arguments: { questId: 'q1', planKey: 'a', rev: 3, bodyRev: 1 } });
  assert.equal(r2.result.isError, true);
  assert.equal(r2.result.content[0].text, 'depsNotDone: dependency b is not reported yet (key: a)\n{"deps":["b"]}');

  const r3 = await c.rpc('tools/call', { name: 'quest_get', arguments: { questId: 'q1' } });
  assert.equal(r3.result.isError, true);
  assert.match(r3.result.content[0].text, /^http 500/);

  const unknown = await c.rpc('tools/call', { name: 'hello', arguments: {} });
  assert.equal(unknown.result.isError, true, 'hello는 모델이 부를 수 없다');
  const nCalls = api.calls.length;

  // 403 → 이후 모든 호출이 서버에 가지 않고 board auth lost
  const r4 = await c.rpc('tools/call', { name: 'quest_list', arguments: {} });
  assert.deepEqual(r4.result, { content: [{ type: 'text', text: AUTH_LOST }], isError: true });
  const r5 = await c.rpc('tools/call', { name: 'roster', arguments: {} });
  assert.equal(r5.result.content[0].text, AUTH_LOST);
  assert.equal(api.calls.length, nCalls + 1, '끊긴 뒤에는 /board/api를 부르지 않는다');

  // 그 밖의 JSON-RPC
  assert.deepEqual((await c.rpc('ping', {})).result, {});
  assert.equal((await c.rpc('server/discover', {})).error.code, -32601);
  c.send('{not json');
  assert.ok(await until(() => c.lines.some((l) => l.error?.code === -32700)));
  // 알림에는 답하지 않는다
  const before = c.lines.length;
  c.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} });
  await c.rpc('ping', {});
  assert.equal(c.lines.length, before + 1);

  await c.stop();
  assert.equal(c.p.exitCode, 0, 'stdin이 닫히면 끝난다');
});

test('자식 프로세스: 비밀값 파일이 없으면 처음부터 board auth lost (서버에 아무것도 보내지 않음)', async (t) => {
  const api = await fakeApi('x', () => ({ status: 200, body: { ok: true, result: {} } }));
  t.after(api.close);
  const c = startChild(['--secret-file', path.join(tmpdir(), 'no-such-secret-' + process.pid), '--port', String(api.port)]);
  t.after(() => c.p.kill());
  await c.rpc('initialize', { protocolVersion: '2024-11-05' });
  const r = await c.rpc('tools/call', { name: 'roster', arguments: {} });
  assert.equal(r.result.content[0].text, AUTH_LOST);
  assert.equal(api.calls.length, 0);
  await c.stop();
});

test('자식 프로세스: 시간 초과(JIMUSHO_BOARD_MCP_TIMEOUT_MS)는 오류로 돌려주고 비밀값은 유지한다', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'board-mcp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { secret, file } = issueSecret(dir);
  let hang = true;
  const api = await fakeApi(secret, (tool: string) => (tool === 'roster' && hang ? 'hang' : { status: 200, body: { ok: true, result: { tool } } }));
  t.after(api.close);
  const c = startChild(['--secret-file', file, '--port', String(api.port)], { JIMUSHO_BOARD_MCP_TIMEOUT_MS: '300' });
  t.after(() => c.p.kill());
  await c.rpc('initialize', {});
  const r = await c.rpc('tools/call', { name: 'roster', arguments: {} });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /^timeout/);
  hang = false;
  const r2 = await c.rpc('tools/call', { name: 'roster', arguments: {} });
  assert.equal(r2.result.isError, false);
  await c.stop();
});

test('createMcpServer: 연결 실패는 unreachable, 비밀값 유지', async () => {
  const fetch: FetchLike = async () => { throw connErr('connect ECONNREFUSED'); };
  const s = createMcpServer({ secret: 's', port: 1, fetch });
  const r: Rpc = await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'roster', arguments: {} } });
  assert.match(r.result.content[0].text, /^unreachable/);
  assert.equal(s.authLost, false);
  assert.equal(errorText({ code: 'staleRev', message: 'rev changed' }), 'staleRev: rev changed');
  assert.equal(errorText(null), 'error');
});

test('hello가 기동 때 실패하면 다음 도구 호출이 서버에 닿은 뒤 다시 보낸다(최대 3번, 403이면 안 보냄)', async () => {
  const calls: string[] = [];
  let up = false;
  const fetch: FetchLike = async (_url, init) => {
    const { tool } = JSON.parse(init.body as string);
    calls.push(tool);
    if (!up) throw connErr('connect ECONNREFUSED');
    return { status: 200, json: async () => ({ ok: true, result: tool === 'hello' ? { roomId: 'r1' } : {} }) };
  };
  const s = createMcpServer({ secret: 's', port: 1, fetch });
  await s.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  await until(() => calls.length === 1);
  assert.equal(s.helloOk, false);
  up = true;
  await s.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'roster', arguments: {} } });
  await until(() => s.helloOk);
  assert.deepEqual(calls, ['hello', 'roster', 'hello']);
  await s.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'roster', arguments: {} } });
  assert.deepEqual(calls, ['hello', 'roster', 'hello', 'roster'], '성공한 뒤에는 다시 보내지 않는다');

  // 403이면 비밀값을 버리므로 hello도 다시 보내지 않는다
  const calls2: string[] = [];
  const s2 = createMcpServer({ secret: 's', port: 1, fetch: async (_u, init) => { calls2.push(JSON.parse(init.body as string).tool); return { status: 403, json: async () => ({}) }; } });
  await s2.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  await until(() => calls2.length === 1);
  await s2.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'roster', arguments: {} } });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(calls2, ['hello']);
});
