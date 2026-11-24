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
//  peer(h, agentId) → { prompt(text, {wrap}), tool(name, input), stop(), stopFailure(error), raw(event) }
//  claudePrompt(text, { wrap='auto'|true|false, id }) → 실제 claude가 hook에 싣는 prompt 모양(D-P5: 줄바꿈 3개 이상·800자 초과면 pasted_content로 감쌈)
//     board.promptSubmit(text, opts)·peer().prompt(text, opts)가 이것을 거친다(기본 'auto')
//
// 아직 정해지지 않은 것(서버 연결 전 가정 — 바뀌면 여기만 고친다)
//  - hello 도구 이름 'hello'(dev1 board-mcp ↔ dev3 board-api). 인증 호출 수에 넣지 않는 출근 인사
//  - 게시판 출근 env의 JIMUSHO_AGENT_ID가 있으면 그것을 agentId로 쓰고, 없으면 'board:<roomId>'
//  - 출근 기록의 roomId: env.JIMUSHO_BOARD_ROOM → agentId 'board:<roomId>' → mcp.json 경로 data/boards/<roomId>/ 순으로 찾는다
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { sleep, RUN_MS } from './server-harness.js';

// 실제 claude 2.1.330의 UserPromptSubmit prompt 모양 (PM D-P5, dev1 실측 p0-report "(추가) 붙여 넣기 감싸기"):
//  붙여 넣은 글에 줄바꿈(\n)이 3개 이상이거나 800자를 넘으면
//  "\n\n<pasted_content id=\"<id>\">\n" + 원문 + (원문이 \n으로 끝나지 않을 때만 "\n") + "</pasted_content id=\"<id>\">\n"
//  원문은 바이트 그대로(앞뒤 공백·빈 줄·끝 줄바꿈 여러 개 보존). id는 소문자 hex 4자리, 여닫는 태그가 같다.
//  wrap: 'auto'(기본, 실측 규칙) | true(항상 감쌈) | false(원문 그대로)
//  경계: 실측은 800자 그대로 → 안 감쌈, 900자 → 감쌈(정확한 값은 800~900 사이). 여기서는 800자 초과로 본다
export const PASTE_WRAP_NEWLINES = 3;
export const PASTE_WRAP_CHARS = 800;
export function claudePrompt(text, { wrap = 'auto', id } = {}) {
  const s = String(text ?? '');
  const newlines = (s.match(/\n/g) || []).length;
  const need = wrap === true || (wrap === 'auto' && (newlines >= PASTE_WRAP_NEWLINES || s.length > PASTE_WRAP_CHARS));
  if (!need) return s;
  const pid = id ?? Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `\n\n<pasted_content id="${pid}">\n${s}${s.endsWith('\n') ? '' : '\n'}</pasted_content id="${pid}">\n`;
}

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

// 상한은 동료 출근 대기와 같은 RUN_MS(30초): 게시판은 차례 출근(간격 × 방 수) 뒤에 뜨고, 부하 때 기동이 10초를 넘는다(PM 11-22 AC13f 간헐)
export async function waitBoardRun(h, roomId, { skip = 0, timeoutMs = RUN_MS } = {}) {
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

export async function connectBoard(h, roomId, { run = null, skip = 0, timeoutMs = RUN_MS, hello = true } = {}) {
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
    promptSubmit: (prompt, opts) => hook({ hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: claudePrompt(prompt, opts) }),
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
    prompt: (prompt, opts) => raw({ hook_event_name: 'UserPromptSubmit', prompt: claudePrompt(prompt, opts) }),
    tool: (tool_name, tool_input = {}) => raw({ hook_event_name: 'PreToolUse', tool_name, tool_input }),
    stop: () => raw({ hook_event_name: 'Stop' }),
    stopFailure: (error) => raw({ hook_event_name: 'StopFailure', error }),
  };
}

// ── 게시판 공개 상태·입력 (qa1 ac-board-*, 11.13 board 객체)
//  boardState(h, roomId) → 마지막으로 받은 PublicBoard ({type:'board', board} 방송 → snapshot.boards 순) | null
//  boardAfter(h, roomId, pred, from=0, timeoutMs) → 조건을 만족하는 PublicBoard 방송을 기다린다
//  bootBoard(h, roomId, { skip }) → 출근 기록을 기다려 connectBoard + SessionStart, idle까지 → FakeBoard
//  boardInput(h, board|run) → 그 게시판 출근(pid)이 받은 PTY 바이트(Buffer). 묶음 프롬프트·digest가 여기 들어온다
//  waitBatch(h, board, { from }) → 새로 들어온 묶음 하나(\x1b[200~…\x1b[201~ 안쪽 글)를 기다린다
export function boardState(h, roomId) {
  for (let i = h.messages.length - 1; i >= 0; i--) {
    const m = h.messages[i];
    if (m.type === 'board' && m.board?.roomId === roomId) return m.board;
    if (m.type === 'snapshot') return m.boards?.find((b) => b.roomId === roomId) ?? null;
  }
  return null;
}
export async function boardAfter(h, roomId, pred, from = 0, timeoutMs) {
  const m = await h.wait((x) => (x.type === 'board' && x.board?.roomId === roomId && pred(x.board))
    || (x.type === 'snapshot' && x.boards?.some((b) => b.roomId === roomId && pred(b))), from, timeoutMs);
  return m.type === 'board' ? m.board : m.boards.find((b) => b.roomId === roomId);
}
export async function bootBoard(h, roomId, { skip = 0, timeoutMs } = {}) {
  const from = h.messages.length;
  const board = await connectBoard(h, roomId, { skip, timeoutMs });
  await board.sessionStart();
  if (boardState(h, roomId)?.status !== 'idle') await boardAfter(h, roomId, (b) => b.status === 'idle', from, timeoutMs);
  return board;
}
export const boardInput = (h, who) => h.fakeInput(who?.run ?? who);
// 묶음 = 첫 \x1b[200~ 뒤부터 마지막 \x1b[201~ 앞까지. 서버가 뒤이어 쓰는 Enter(\r)까지 받은 뒤 돌려준다
//  Enter는 한 번 이상이면 된다: Windows에서 PC가 바쁠 때 끝이 \x1b[201~\r\r로 온 일이 있다(11-24 전체 실행 C-11, 원인 미확인).
//  빈 입력의 Enter는 claude가 무시하므로 묶음 전달 판단에는 차이가 없다
export async function waitBatch(h, board, { from = 0, timeoutMs } = {}) {
  const buf = await h.waitInput(board.run, (_b, text) => text.includes('\x1b[200~') && /\x1b\[201~\r+$/.test(text), { from, timeoutMs });
  const s = buf.toString('latin1');
  return buf.subarray(s.indexOf('\x1b[200~') + 6, s.lastIndexOf('\x1b[201~')).toString('utf8');
}

// 게시판 수락 테스트(ac-board-*) 켜기: dev4 P1 연결 전에는 건너뛴다. QA_BOARD_LIVE=1로 돌려 보고 통과하면 테스트별로 skip을 뗀다
export const BOARD_SKIP = process.env.QA_BOARD_LIVE === '1' ? false : '게시판 연결(dev4 P1) 전 — QA_BOARD_LIVE=1로 실행';
// 실행 인자에서 테스트마다 달라지는 값(임시 폴더·세션 id)을 지워 바이트 비교할 수 있게 한다
//  --settings JSON 안의 경로는 \가 \\로 이스케이프돼 있다(Windows) → JSON 이스케이프한 폴더도 지운다
export function normalizeArgv(argv, dir) {
  const jsonDir = JSON.stringify(dir).slice(1, -1);
  const out = argv.map((x) => String(x).split(dir).join('<DIR>').split(jsonDir).join('<DIR>'));
  for (const f of ['--session-id', '--resume']) { const i = out.indexOf(f); if (i >= 0) out[i + 1] = '<SID>'; }
  return out;
}
export const argAfter2 = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
