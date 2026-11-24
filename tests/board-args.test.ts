// 게시판 실행 인자 단위 테스트 (기획서 11.2·11.15, AC13·AC13b·AC13d·AC13f) — 소유: dev1
import test from 'node:test';
import assert from 'node:assert/strict';
import { summonArgs, boardSummonArgs as boardSummonArgsJs, boardAddDirs as boardAddDirsJs, hasPathLock, BOARD_DENY_MCP } from '../server/summon-args.js';
// shortcut: summon-args.js가 아직 JS라 기본값(locks = [])에서 never[]로 추론된다 → 여기서 인자 타입만 푼다. summon-args가 .ts가 되면 지운다
const boardSummonArgs = boardSummonArgsJs as (board: object, opts?: Record<string, unknown>) => string[];
const boardAddDirs = boardAddDirsJs as (candidates: unknown, opts?: Record<string, unknown>) => { dirs: string[]; limited: boolean };
import { t } from '../public/i18n.js';

const settings = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node emit.js' }] }] }, statusLine: { type: 'command', command: 'node statusline.js' } };
const board = { sessionId: '11111111-2222-3333-4444-555555555555', hasHistory: false };
const base = { settings, mcpConfigPath: '/data/boards/r1/mcp.json', prompt: 'BOARD PROMPT', name: '블로그팀 게시판' };
const valueOf = (args: string[], flag: string) => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
const all = (args: string[], flag: string) => args.flatMap((x, i) => (x === flag ? [args[i + 1]] : []));

test('AC13b: 허용 목록·strict MCP·dontAsk·프롬프트·이름·새 세션 — 정해진 순서', () => {
  const args = boardSummonArgs(board, base);
  assert.deepEqual(args, [
    '--settings', JSON.stringify({ ...settings, permissions: { deny: [...BOARD_DENY_MCP] } }),
    '--tools', 'Read,Grep,Glob',
    '--mcp-config', '/data/boards/r1/mcp.json', '--strict-mcp-config',
    '--allowedTools', 'mcp__jimusho-board',
    '--permission-mode', 'dontAsk',
    '--append-system-prompt', 'BOARD PROMPT',
    '-n', '블로그팀 게시판',
    '--session-id', board.sessionId,
  ]);
  // 기록이 있으면 resume
  assert.deepEqual(boardSummonArgs({ ...board, hasHistory: true }, base).slice(-2), ['--resume', board.sessionId]);
  // 입력 settings를 고치지 않는다
  assert.equal((settings as { permissions?: unknown }).permissions, undefined);
});

test('AC13b·PM 결정: 게시판 deny = 방 잠금 + mcp__easel(빌트인 플러그인 MCP), 합산·중복 제거·정렬', () => {
  assert.deepEqual(BOARD_DENY_MCP, ['mcp__computer-use', 'mcp__easel']);
  const args = boardSummonArgs(board, { ...base, locks: ['Read(./.env)', 'mcp__easel', ' Bash ', 'Bash'] });
  const s = JSON.parse(valueOf(args, '--settings')!);
  assert.deepEqual(s.permissions.deny, ['Bash', 'Read(./.env)', 'mcp__computer-use', 'mcp__easel']);
  assert.deepEqual(s.hooks, settings.hooks);
  assert.deepEqual(s.statusLine, settings.statusLine);
  // settings에 이미 deny가 있으면 지우지 않고 합친다
  const s2 = JSON.parse(valueOf(boardSummonArgs(board, { ...base, settings: { ...settings, permissions: { deny: ['WebFetch'] } } }), '--settings')!);
  assert.deepEqual(s2.permissions.deny, ['WebFetch', 'mcp__computer-use', 'mcp__easel']);
});

test('AC13d: --model은 값이 있고 default가 아닐 때만', () => {
  for (const m of [undefined, null, '', '  ', 'default']) assert.equal(boardSummonArgs(board, { ...base, model: m }).includes('--model'), false, String(m));
  for (const m of ['opus', 'sonnet', 'haiku', 'claude-opus-5-5[1m]']) assert.equal(valueOf(boardSummonArgs(board, { ...base, model: m }), '--model'), m);
  // --model은 --append-system-prompt 앞, --add-dir 뒤
  const args = boardSummonArgs(board, { ...base, model: 'opus', addDirs: ['/w/a'] });
  assert.ok(args.indexOf('--add-dir') < args.indexOf('--model') && args.indexOf('--model') < args.indexOf('--append-system-prompt'));
});

test('--add-dir: 받은 목록을 순서대로, 문자열만, 최대 20개', () => {
  const dirs = Array.from({ length: 25 }, (_, i) => `/w/d${i}`);
  const args = boardSummonArgs(board, { ...base, addDirs: [...dirs.slice(0, 2), null, 3, '', ...dirs.slice(2)] });
  assert.deepEqual(all(args, '--add-dir'), dirs.slice(0, 20));
  assert.equal(boardSummonArgs(board, { ...base, addDirs: undefined }).includes('--add-dir'), false);
});

test('AC13f: 경로 지정 잠금(Read(…)·Grep(…)·Glob(…))이 있으면 --add-dir 후보가 비고 limited', () => {
  for (const lock of ['Read(./.env)', 'Grep(/secret/**)', 'Glob(**/*.key)']) {
    assert.equal(hasPathLock([lock]), true, lock);
    assert.deepEqual(boardAddDirs(['/w/a/b'], { locks: ['Bash', lock] }), { dirs: [], limited: true });
  }
  // 도구 이름 전체 잠금·Bash 패턴 잠금은 경로 잠금이 아니다
  for (const lock of ['Read', 'Bash(git push *)', 'Edit(./x)']) assert.equal(hasPathLock([lock]), false, lock);
  assert.deepEqual(boardAddDirs(['/w/a/b'], { locks: ['Read', 'Bash(git push *)'] }), { dirs: ['/w/a/b'], limited: false });
  // 연결: limited면 boardSummonArgs에 --add-dir이 없다
  const { dirs } = boardAddDirs(['/w/a/b'], { locks: ['Read(./.env)'] });
  assert.equal(boardSummonArgs(board, { ...base, addDirs: dirs, locks: ['Read(./.env)'] }).includes('--add-dir'), false);
});

test('boardAddDirs: 홈·루트·깊이 1 이하 제외, 정규화·중복 제거, 최대 20', () => {
  const home = '/Users/me';
  assert.deepEqual(boardAddDirs(['/', '/Users', '/Users/me', '/Users/me/', '/Users/me/proj', '/Users/me/proj/', '/Users/me/proj/../proj', '/tmp', '/tmp/x'], { home }).dirs,
    ['/Users/me/proj', '/tmp/x']);
  assert.deepEqual(boardAddDirs(['C:\\', 'C:\\work', 'C:\\work\\app', 'c:\\WORK\\app', 'C:\\Users\\me'], { home: 'C:\\Users\\me' }).dirs, ['C:\\work\\app']);
  assert.equal(boardAddDirs(Array.from({ length: 30 }, (_, i) => `/w/d${i}`)).dirs.length, 20);
  assert.deepEqual(boardAddDirs(null), { dirs: [], limited: false });
  assert.deepEqual(boardAddDirs([null, 1, '', '  ']), { dirs: [], limited: false });
});

test('AC13: 동료 summonArgs는 게시판 코드와 무관하게 바이트 동일', () => {
  const a = { name: '하루', job: { preset: 'writer' }, role: '', hasHistory: false, sessionId: 'sid-1' };
  const before = JSON.stringify(summonArgs(a, { settings, t }));
  boardSummonArgs(board, { ...base, locks: ['Bash'], model: 'opus', addDirs: ['/w/a'] });
  assert.equal(JSON.stringify(summonArgs(a, { settings, t })), before);
  const args = summonArgs(a, { settings, t });
  for (const f of ['--tools', '--mcp-config', '--strict-mcp-config', '--allowedTools', '--permission-mode', '--model', '--add-dir']) assert.equal(args.includes(f), false, f);
  assert.equal(valueOf(args, '--settings'), JSON.stringify(settings)); // 동료 deny에 mcp__easel이 들어가지 않는다
});
