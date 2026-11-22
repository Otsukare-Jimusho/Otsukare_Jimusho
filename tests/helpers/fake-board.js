// 가짜 게시판 프로토콜 (기획서 9장 원칙, 11.16) — 소유: qa1
//  실제 LLM 없이 게시판 담당을 흉내 낸다. 하네스(server-harness.js)가 띄운 서버에 붙는다.
//  - 게시판 출근 기록: 가짜 claude 로그(h.fakeRuns()) 중 argv에 --mcp-config가 있는 줄
//  - 비밀값: --mcp-config 파일(mcp.json) → mcpServers.*.args의 --secret-file 다음 값 → 그 파일 내용(앞뒤 공백 제거)
//    (11.3: 첫 hello가 성공하면 서버가 파일을 지운다 → hello 전에 읽어 메모리에 둔다)
//  - 도구 호출: POST {h.base}/board/api, 헤더 x-jimusho-board-secret, 본문 { tool, args }
//    → 200 { ok:true, result } | 200 { ok:false, error } | 403 (contracts.md dev3 HTTP 모양)
//  - 게시판 hook: h.postHook(board.agentId, event) — 게시판 세션 id는 'board:<roomId>'(11.1 #3)
//  - 동료 hook: peer(h, agentId) — 동료 진행(UserPromptSubmit → 도구 → Stop)을 h.postHook으로 흉내
//
// export
//  BOARD_TOOLS: 11.12 도구 이름 목록
//  boardAgentId(roomId) → 'board:<roomId>'
//  isBoardRun(run) → boolean                       argv에 --mcp-config가 있으면 게시판 출근
//  boardRuns(h, roomId?) → Promise<run[]>          게시판 출근 기록(roomId를 주면 그 방만)
//  waitBoardRun(h, roomId, { skip=0, timeoutMs=10000 }) → Promise<run>   조건 대기. 없으면 throw
//  readMcpConfig(run) → Promise<{ file, json, secretFile }>   secretFile 없으면 throw
//  readBoardSecret(run) → Promise<string>          비밀값 파일이 없으면(이미 지워짐) throw
//  callBoardApi(h, secret, tool, args={}, { headers={} }) → Promise<{ status, body, text }>
//     secret이 null이면 비밀값 헤더를 싣지 않는다(AC12-6 음성 테스트: headers에 HOOK 토큰·x-agent-id만)
//  connectBoard(h, roomId, { run?, skip?, timeoutMs?, hello=true }) → Promise<FakeBoard>
//     FakeBoard = { roomId, agentId, run, secret,
//       call(tool, args) → {status, body}, hello(),
//       roster(), questList(), questGet(questId), questPlan(args), assign(args), cancelSub(args), questUpdate(args),
//       hook(event) → h.postHook 결과, sessionStart(), promptSubmit(prompt), stop(), stopFailure(error), sessionEnd(reason) }
//  peer(h, agentId) → { prompt(text), tool(name, input), stop(), stopFailure(error), raw(event) }
//
// 아직 정해지지 않은 것(서버 연결 전 가정 — 바뀌면 여기만 고친다)
//  - hello 도구 이름 'hello'(dev1 board-mcp ↔ dev3 board-api). 인증 호출 수에 넣지 않는 출근 인사
//  - 게시판 출근 env의 JIMUSHO_AGENT_ID가 있으면 그것을 agentId로 쓰고, 없으면 'board:<roomId>'
//  - 출근 기록의 roomId: env.JIMUSHO_BOARD_ROOM → agentId 'board:<roomId>' → mcp.json 경로 data/boards/<roomId>/ 순으로 찾는다
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { sleep } from './server-harness.js';

export const BOARD_TOOLS = Object.freeze(['roster', 'quest_list', 'quest_get', 'quest_plan', 'assign', 'cancel_sub', 'quest_update']);
export const boardAgentId = (roomId) => `board:${roomId}`;

const argAfter = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
export const isBoardRun = (run) => Array.isArray(run?.argv) && run.argv.includes('--mcp-config');

// 출근 기록 → roomId (위 "아직 정해지지 않은 것" 순서)
export function runRoomId(run) {
  if (run?.env?.JIMUSHO_BOARD_ROOM) return run.env.JIMUSHO_BOARD_ROOM;
  const id = run?.env?.JIMUSHO_AGENT_ID;
  if (typeof id === 'string' && id.startsWith('board:')) return id.slice('board:'.length);
  const cfg = argAfter(run?.argv ?? [], '--mcp-config');
  return cfg ? basename(dirname(cfg)) : null;
}

export async function boardRuns(h, roomId) {
  return (await h.fakeRuns()).filter((r) => isBoardRun(r) && (roomId == null || runRoomId(r) === roomId));
}

export async function waitBoardRun(h, roomId, { skip = 0, timeoutMs = 10000 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const run = (await boardRuns(h, roomId)).slice(skip)[0];
    if (run) return run;
    await sleep(20);
  }
  throw new Error(`board run missing for ${roomId}. stderr: ${h.stderr}`);
}

export async function readMcpConfig(run) {
  const file = argAfter(run.argv, '--mcp-config');
  if (!file) throw new Error('not a board run (no --mcp-config)');
  const json = JSON.parse(await readFile(file, 'utf8'));
  const servers = Object.values(json.mcpServers ?? {});
  const secretFile = servers.map((s) => argAfter(s.args ?? [], '--secret-file')).find(Boolean);
  if (!secretFile) throw new Error(`no --secret-file in ${file}`);
  return { file, json, secretFile };
}

export async function readBoardSecret(run) {
  const { secretFile } = await readMcpConfig(run);
  return (await readFile(secretFile, 'utf8')).trim();
}

export async function callBoardApi(h, secret, tool, args = {}, { headers = {} } = {}) {
  const res = await fetch(`${h.base}/board/api`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(secret != null ? { 'x-jimusho-board-secret': secret } : {}), ...headers },
    body: JSON.stringify({ tool, args }),
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, body, text };
}

export async function connectBoard(h, roomId, { run = null, skip = 0, timeoutMs = 10000, hello = true } = {}) {
  run ??= await waitBoardRun(h, roomId, { skip, timeoutMs });
  const secret = await readBoardSecret(run);
  const agentId = run.env?.JIMUSHO_AGENT_ID || boardAgentId(roomId);
  const call = (tool, args = {}) => callBoardApi(h, secret, tool, args);
  const hook = (event) => h.postHook(agentId, event);
  const sid = argAfter(run.argv, '--resume') ?? argAfter(run.argv, '--session-id') ?? null;
  const board = {
    roomId, agentId, run, secret, sid, call, hook,
    hello: () => call('hello'),
    roster: () => call('roster'),
    questList: () => call('quest_list'),
    questGet: (questId) => call('quest_get', { questId }),
    questPlan: (args) => call('quest_plan', args),
    assign: (args) => call('assign', args),
    cancelSub: (args) => call('cancel_sub', args),
    questUpdate: (args) => call('quest_update', args),
    sessionStart: () => hook({ hook_event_name: 'SessionStart', session_id: sid, source: 'startup' }),
    promptSubmit: (prompt) => hook({ hook_event_name: 'UserPromptSubmit', session_id: sid, prompt }),
    stop: () => hook({ hook_event_name: 'Stop', session_id: sid }),
    stopFailure: (error) => hook({ hook_event_name: 'StopFailure', session_id: sid, error }),
    sessionEnd: (reason = 'other') => hook({ hook_event_name: 'SessionEnd', session_id: sid, reason }),
  };
  if (hello) await board.hello();
  return board;
}

// 동료 진행 흉내: h.postHook(agentId, …). session_id는 그 동료의 마지막 출근 기록에서 읽는다
export function peer(h, agentId) {
  const sidOf = async () => {
    const run = (await h.fakeRuns()).filter((r) => r.env?.JIMUSHO_AGENT_ID === agentId).at(-1);
    return run ? argAfter(run.argv, '--resume') ?? argAfter(run.argv, '--session-id') ?? null : null;
  };
  const raw = async (event) => h.postHook(agentId, { session_id: await sidOf(), ...event });
  return {
    raw,
    prompt: (prompt) => raw({ hook_event_name: 'UserPromptSubmit', prompt }),
    tool: (tool_name, tool_input = {}) => raw({ hook_event_name: 'PreToolUse', tool_name, tool_input }),
    stop: () => raw({ hook_event_name: 'Stop' }),
    stopFailure: (error) => raw({ hook_event_name: 'StopFailure', error }),
  };
}
