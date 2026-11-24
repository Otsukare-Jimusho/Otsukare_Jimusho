// server/board-secret.js 단위 테스트 (기획서 11.3) — 소유: dev1
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { issueSecret, revokeSecret, mcpConfig, writeMcpConfig, consumeSecretFile, BOARD_MCP_SCRIPT, MCP_SERVER_NAME } from '../server/board-secret.js';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'board-mcp.js');

test('board-secret: 발급·무효화·mcp.json (비밀값은 설정 파일·명령줄에 없다)', (t) => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'board-secret-')), 'boards', 'r1');
  t.after(() => rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true }));
  const a = issueSecret(dir);
  assert.match(a.secret, /^[0-9a-f]{64}$/);
  assert.equal(path.dirname(a.file), dir);
  assert.match(path.basename(a.file), /^secret-[0-9a-f]{24}$/);
  if (process.platform !== 'win32') assert.equal((statMode(a.file) & 0o777), 0o600);
  const b = issueSecret(dir); // 다시 발급하면 이전 파일은 지워진다
  assert.notEqual(a.secret, b.secret);
  assert.equal(existsSync(a.file), false);
  assert.equal(existsSync(b.file), true);
  writeFileSync(path.join(dir, 'keep.txt'), 'x');
  const cfg = mcpConfig({ secretFile: b.file, port: 4777 });
  assert.equal(cfg.mcpServers[MCP_SERVER_NAME].command, process.execPath);
  assert.deepEqual(cfg.mcpServers[MCP_SERVER_NAME].args, [BOARD_MCP_SCRIPT, '--secret-file', b.file, '--port', '4777']);
  assert.equal(JSON.stringify(cfg).includes(b.secret), false);
  assert.equal(path.resolve(BOARD_MCP_SCRIPT), path.resolve(SCRIPT));
  const f = writeMcpConfig(dir, cfg);
  assert.equal(f, path.join(dir, 'mcp.json'));
  revokeSecret(dir);
  assert.equal(existsSync(b.file), false);
  assert.equal(existsSync(f), true, 'mcp.json은 남긴다');
  assert.equal(existsSync(path.join(dir, 'keep.txt')), true, 'secret-* 외 파일은 건드리지 않는다');
  // 1회용 파일만 지운다
  const c = issueSecret(dir);
  consumeSecretFile(c.file);
  assert.equal(existsSync(c.file), false);
  revokeSecret(path.join(dir, 'nope')); // 없는 폴더 — 던지지 않는다
  consumeSecretFile(path.join(dir, 'nope')); consumeSecretFile(null);
});

function statMode(f: string) { return statSync(f).mode; }
