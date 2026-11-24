#!/usr/bin/env node
// 게시판 담당 MCP 서버 (기획서 11.3·11.12) — 소유: dev1
// SDK 없이 stdio 줄 단위 JSON-RPC 2.0. Claude Code가 mcp.json(board-secret.js mcpConfig)으로 띄운다.
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
//   실행: node board-mcp.js --secret-file <경로> --port <서버 포트>
//     시작할 때 비밀값 파일을 읽어 메모리에만 둔다(파일은 서버가 지운다). 못 읽으면 "비밀값 잃음" 상태로 시작.
//   JSON-RPC: initialize(받은 protocolVersion을 돌려준다, capabilities.tools) · notifications/initialized ·
//     ping · tools/list · tools/call. 그 밖의 요청은 -32601. (P0 실측: Claude Code는 먼저 server/discover를 보낸다 → -32601)
//   initialize 뒤 한 번 `{ tool: 'hello' }`를 보낸다(성공하면 서버가 비밀값 파일을 지운다, 11.3 흐름 4).
//     실패했으면(서버 미기동·일시 오류) 다음 도구 호출이 서버에 닿은 뒤 다시 보낸다(최대 3번, 403이면 안 보냄).
//   tools/call → POST http://127.0.0.1:<port>/board/api, 헤더 x-jimusho-board-secret, 본문 { tool, args } (dev3 board-api.js 주석)
//     200 { ok:true, result } → content text = JSON(result), isError:false
//     200 { ok:false, error:{ code, message, key?, detail? } } → content text = "<code>: <message>" + detail JSON, isError:true
//     403 → 비밀값을 버리고 이후 모든 호출에 "board auth lost" (isError:true). 400·5xx → isError:true, 비밀값 유지
//     시간 초과 10초(JIMUSHO_BOARD_MCP_TIMEOUT_MS) · 연결 실패 → isError:true, 비밀값은 유지
//   도구(11.12, 스키마는 dev3 board-api와 맞춘다): roster, quest_list, quest_get, quest_plan, assign, cancel_sub, quest_update
//     cancel_sub: { questId, rev, subId } (미시작 sub 취소) | { questId, rev, planKey, abandon: true } (항목 접기, D-Z19b)
//     'hello'는 tools/list에 내놓지 않는다(기동 때 이 프로세스만 부른다, noteCall 제외)
//   export(테스트용): createMcpServer({ secret, port, fetch, timeoutMs }) → { handle(msg) → Promise<response|null> },
//     TOOLS, parseArgs(argv)
// ───────────────────────────────────────────────────────────────────────────────

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TOOL_SCHEMAS } from '../server/board-api.js';

export const SERVER_NAME = 'jimusho-board';
export const AUTH_LOST = 'board auth lost';
export const DEFAULT_TIMEOUT_MS = 10000;
export const TOOLS = Object.entries(TOOL_SCHEMAS).map(([name, s]) => ({ name, description: s.description, inputSchema: s.inputSchema }));
const TOOL_NAMES = new Set(TOOLS.map((x) => x.name));

export type JsonRpcId = string | number | null;
export type JsonRpcResponse = { jsonrpc: '2.0'; id: JsonRpcId; result: unknown } | { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string } };
export type TextResult = { content: { type: 'text'; text: string }[]; isError: boolean };
// 서버 응답 본문(외부 JSON): { ok, result } | { ok:false, error }
type ApiBody = { ok?: unknown; result?: unknown; error?: unknown };
type CallResult = { lost: true; error?: undefined; body?: undefined } | { error: string; lost?: undefined; body?: undefined } | { body: ApiBody; lost?: undefined; error?: undefined };
export type FetchLike = (url: string, init: RequestInit) => Promise<{ status: number; json(): Promise<unknown> }>;
export type McpServerOptions = { secret?: string | null; port?: number | string; fetch?: FetchLike; timeoutMs?: number; log?: (m: string) => void };
export type McpServer = { handle(msg: unknown): Promise<JsonRpcResponse | null>; hello(): Promise<CallResult>; readonly authLost: boolean; readonly helloOk: boolean };
type ReadableLike = { setEncoding?(enc: BufferEncoding): unknown; on(ev: 'data', fn: (d: string) => void): unknown; on(ev: 'end', fn: () => void): unknown };

export function parseArgs(argv: string[]): { secretFile?: string; port?: number } {
  const out: { secretFile?: string; port?: number } = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--secret-file') out.secretFile = argv[++i];
    else if (argv[i] === '--port') out.port = Number(argv[++i]);
  }
  return out;
}

export function readSecret(file: string | null | undefined): string | null {
  if (!file) return null;
  try { return readFileSync(file, 'utf8').trim() || null; } catch { return null; }
}

const ok = (id: JsonRpcId, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
const fail = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });
const textResult = (text: string, isError: boolean): TextResult => ({ content: [{ type: 'text', text }], isError: !!isError });

// error { code, message, key?, detail? } → "code: message" (+ key, detail JSON)
export function errorText(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err ?? 'error');
  const error = err as { code?: unknown; message?: unknown; key?: unknown; detail?: unknown };
  let s = [error.code, error.message].filter((x) => x != null && x !== '').join(': ') || 'error';
  if (error.key != null) s += ` (key: ${error.key})`;
  if (error.detail !== undefined) { try { s += `\n${JSON.stringify(error.detail)}`; } catch { /* 순환 */ } }
  return s;
}

export function createMcpServer({ secret = null, port, fetch: fetchFn = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, log = () => {} }: McpServerOptions = {}): McpServer {
  let key = secret || null;
  const url = `http://127.0.0.1:${port}/board/api`;

  async function call(tool: string, args: unknown): Promise<CallResult> {
    if (!key) return { lost: true };
    let res;
    try {
      res = await (fetchFn as FetchLike)(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-jimusho-board-secret': key },
        body: JSON.stringify({ tool, args: args ?? {} }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const e = err as { name?: string; code?: string; message?: string } | null;
      const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      return { error: timeout ? `timeout: board server did not answer in ${Math.round(timeoutMs / 1000)}s` : `unreachable: board server (${e?.code || e?.message || 'error'})` };
    }
    if (res.status === 403) { key = null; return { lost: true }; }
    let body: any = null; // 외부 JSON: 아래에서 객체인지 확인한다
    try { body = await res.json(); } catch { /* 본문 없음 */ }
    if (res.status !== 200 || !body || typeof body !== 'object') return { error: `http ${res.status}${body?.error ? ': ' + errorText(body.error) : ''}` };
    return { body };
  }

  // hello가 성공해야 서버가 1회용 비밀 파일을 지운다(11.3 흐름 4). 기동 때 서버가 늦거나 일시 오류로 실패하면
  // 다음 도구 호출이 성공한 뒤 한 번 더 보낸다(qa1 권고). 403(auth lost)이면 다시 보내지 않는다
  let helloOk = false;
  let helloTries = 0;
  async function hello() {
    helloTries++;
    const r = await call('hello', {});
    helloOk = helloOk || r.body?.ok === true; // 늦게 끝난 실패가 앞선 성공을 덮지 않게(qa1)
    log(helloOk ? 'hello ok' : `hello failed: ${r.lost ? AUTH_LOST : r.error || errorText(r.body?.error)}`);
    return r;
  }
  const retryHello = () => { if (!helloOk && key && helloTries < 3) hello().catch(() => {}); };

  async function handle(msg: any): Promise<JsonRpcResponse | null> { // 외부 JSON-RPC 메시지
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail(null, -32600, 'Invalid Request');
    const { id, method, params } = msg;
    const notification = id === undefined || id === null;
    if (method === 'initialize') {
      if (notification) return null;
      hello().catch(() => {});
      return ok(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: '1.0.0' },
      });
    }
    if (notification) return null; // notifications/initialized 등
    if (method === 'ping') return ok(id, {});
    if (method === 'tools/list') return ok(id, { tools: TOOLS });
    if (method === 'tools/call') {
      const name = params?.name;
      if (!TOOL_NAMES.has(name)) return ok(id, textResult(`unknown tool: ${name}`, true));
      const r = await call(name, params?.arguments);
      if (r.lost) return ok(id, textResult(AUTH_LOST, true));
      if (r.error) return ok(id, textResult(r.error, true));
      retryHello(); // 서버에 닿았다(인증 통과) → 아직 hello가 안 됐으면 다시
      const body = r.body!; // lost·error가 아니면 body가 있다
      if (body.ok === true) return ok(id, textResult(JSON.stringify(body.result ?? null), false));
      return ok(id, textResult(errorText(body.error), true));
    }
    return fail(id, -32601, `Method not found: ${method}`);
  }

  return { handle, hello, get authLost() { return !key; }, get helloOk() { return helloOk; } };
}

// 줄 단위 stdio 루프. 응답 순서는 요청 순서와 달라도 된다(JSON-RPC id로 맞춘다)
export function serve({ input = process.stdin, output = process.stdout, server, onEnd = () => process.exit(0) }: { input?: ReadableLike; output?: { write(s: string): unknown }; server: Pick<McpServer, 'handle'>; onEnd?: () => void }): void {
  let buf = '';
  input.setEncoding?.('utf8');
  const write = (o: unknown) => { if (o) output.write(JSON.stringify(o) + '\n'); };
  input.on('data', (d) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg: any; // 외부 JSON
      try { msg = JSON.parse(line); } catch { write(fail(null, -32700, 'Parse error')); continue; }
      if (Array.isArray(msg)) { Promise.all(msg.map((m) => server.handle(m))).then((rs) => { const out = rs.filter(Boolean); if (out.length) output.write(JSON.stringify(out) + '\n'); }); continue; }
      server.handle(msg).then(write, (e: unknown) => write(fail(msg?.id ?? null, -32603, String((e as Error | null)?.message || e))));
    }
  });
  input.on('end', onEnd);
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const { secretFile, port } = parseArgs(process.argv.slice(2));
  const timeoutMs = Number(process.env.JIMUSHO_BOARD_MCP_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const server = createMcpServer({ secret: readSecret(secretFile), port, timeoutMs, log: (m) => process.stderr.write(`[board-mcp] ${m}\n`) });
  // stdin이 닫히면 끝낸다. Windows에서는 fetch(undici)의 keep-alive 소켓이 열린 채 process.exit()를 부르면
  // node가 0xC0000409(3221226505)로 비정상 종료하는 일이 잦다(부하 때 8번 중 6번). 그래서 바로 exit하지 않고
  // 종료 코드만 정한 뒤 소켓이 닫혀 이벤트 루프가 저절로 끝나게 둔다. 끝나지 않으면 5초 뒤 강제로 끝낸다
  serve({ server, onEnd: () => { process.exitCode = 0; setTimeout(() => process.exit(0), 5000).unref(); } });
}
