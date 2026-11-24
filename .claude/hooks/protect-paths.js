#!/usr/bin/env node
// PreToolUse(Edit|Write|MultiEdit|NotebookEdit): 실서버 데이터(data/)와 package-lock.json 편집을 막는다.
// 막을 때만 exit 2 + stderr(이유가 Claude에게 전달됨). 입력을 못 읽으면 막지 않는다.
import { resolve, relative, basename, sep } from 'node:path';

let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(raw); } catch { process.exit(0); }
  const file = input?.tool_input?.file_path || input?.tool_input?.notebook_path;
  if (!file) process.exit(0);
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const rel = relative(root, resolve(input.cwd || root, file));
  const inRepo = rel && !rel.startsWith('..') && !rel.startsWith(sep);
  if (inRepo && (rel === 'data' || rel.startsWith(`data${sep}`))) {
    console.error(`차단: ${rel} — data/는 실행 중인 서버(포트 4777)의 실제 데이터입니다. 테스트는 저장소 복사본에서 하세요 (CLAUDE.md).`);
    process.exit(2);
  }
  if (basename(file) === 'package-lock.json') {
    console.error('차단: package-lock.json은 직접 고치지 말고 npm install로 갱신하세요.');
    process.exit(2);
  }
  process.exit(0);
});
