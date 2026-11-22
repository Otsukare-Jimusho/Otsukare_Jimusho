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

export const TOOLS = [];

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--secret-file') out.secretFile = argv[++i];
    else if (argv[i] === '--port') out.port = Number(argv[++i]);
  }
  return out;
}

// W0: 빈 구현 (W1에서 채운다)
export function createMcpServer(_opts = {}) {
  return { async handle(_msg) { return null; } };
}
