#!/usr/bin/env node
// PostToolUse(Edit|Write|MultiEdit): 고친 .js/.mjs/.cjs 파일에 `node --check`를 돌린다.
// 문법 오류면 exit 2 + stderr로 Claude에게 알려 바로 고치게 한다. 그 밖에는 조용히 exit 0.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(raw); } catch { process.exit(0); }
  const file = input?.tool_input?.file_path;
  if (!file || !/\.(m|c)?js$/.test(file)) process.exit(0);
  const abs = resolve(input.cwd || process.cwd(), file);
  if (!existsSync(abs)) process.exit(0);
  try {
    execFileSync(process.execPath, ['--check', abs], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10000 });
  } catch (e) {
    const msg = e.stderr?.toString().trim() || String(e.message);
    console.error(`node --check 실패: ${file}\n${msg}`);
    process.exit(2);
  }
  process.exit(0);
});
