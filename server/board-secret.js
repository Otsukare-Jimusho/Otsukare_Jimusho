// 게시판 MCP 비밀값 파일과 mcp.json (기획서 11.3) — 소유: dev1
// 이 모듈은 index.js를 import하지 않는다. dev4가 roomId → dir(data/boards/<roomId>)로 감싸 boards deps에 준다.
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
//   issueSecret(dir) → { secret, file }
//     32바이트 무작위 비밀값(hex 64자)을 만들어 1회용 파일 `<dir>/secret-<무작위 hex>`에 0600으로 쓴다.
//     먼저 revokeSecret(dir)로 이전 파일을 지운다. dir이 없으면 만든다. 쓰기 실패는 예외를 던진다(출근 실패로 처리).
//   revokeSecret(dir) → void
//     `<dir>/secret-*` 파일을 모두 지운다. 없으면 아무것도 하지 않는다. 예외를 던지지 않는다.
//     (비밀값 무효화 자체 — 메모리의 값 비교 — 는 boards.authenticate가 한다)
//   consumeSecretFile(file) → void
//     첫 hello가 성공한 뒤 그 파일만 지운다(11.3 흐름 4). 예외를 던지지 않는다.
//   mcpConfig({ secretFile, port, script, execPath = process.execPath }) → object
//     { mcpServers: { 'jimusho-board': { command: execPath, args: [script, '--secret-file', secretFile, '--port', String(port)] } } }
//     비밀값 자체는 넣지 않는다. script 기본값 = hooks/board-mcp.js 절대 경로(BOARD_MCP_SCRIPT).
//   writeMcpConfig(dir, cfg) → path   `<dir>/mcp.json`에 쓰고 경로를 돌려준다(safe-write). 실패는 예외.
//   MCP_SERVER_NAME = 'jimusho-board'
// ───────────────────────────────────────────────────────────────────────────────
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MCP_SERVER_NAME = 'jimusho-board';
export const BOARD_MCP_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'board-mcp.js');

// W0: 빈 구현 (W1에서 채운다)
export function issueSecret(_dir) {
  throw new Error('board-secret: not implemented (W1)');
}
export function revokeSecret(_dir) {}
export function consumeSecretFile(_file) {}
export function mcpConfig({ secretFile, port, script = BOARD_MCP_SCRIPT, execPath = process.execPath } = {}) {
  return { mcpServers: { [MCP_SERVER_NAME]: { command: execPath, args: [script, '--secret-file', String(secretFile), '--port', String(port)] } } };
}
export function writeMcpConfig(_dir, _cfg) {
  throw new Error('board-secret: not implemented (W1)');
}
