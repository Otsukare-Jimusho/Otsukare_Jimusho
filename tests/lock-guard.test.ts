// 방 잠금 hook 겹 (업무 계획 7.1·7.2, 기획서 부록 B): server/lock-guard.js 매칭과 /hook 응답 모양
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchLock, stripEnvPrefix, splitCommand, createLockGuard } from '../server/lock-guard.js';
import { t } from '../public/i18n.js';

const NO_EDIT = ['Edit', 'NotebookEdit', 'Write'];
const NO_SHELL = ['Bash', 'Monitor', 'PowerShell']; // LOCK_PRESETS.noShell (PM 11-20: Monitor 추가)

test('Tool 전체 이름: 정확히 같은 tool_name만 막는다', () => {
  assert.equal(matchLock(NO_EDIT, 'Edit', {}), 'Edit');
  assert.equal(matchLock(NO_EDIT, 'Write', {}), 'Write');
  assert.equal(matchLock(NO_EDIT, 'NotebookEdit', {}), 'NotebookEdit');
  assert.equal(matchLock(NO_EDIT, 'Read', {}), null);
  assert.equal(matchLock(NO_EDIT, 'edit', {}), null, '대소문자 구분');
  assert.equal(matchLock(['WebFetch', 'WebSearch'], 'WebSearch', {}), 'WebSearch');
});

test('noShell 프리셋: Bash·PowerShell·Monitor 각각 막힌다', () => {
  assert.equal(matchLock(NO_SHELL, 'Bash', { command: 'ls' }), 'Bash');
  assert.equal(matchLock(NO_SHELL, 'PowerShell', { command: 'Get-ChildItem' }), 'PowerShell');
  assert.equal(matchLock(NO_SHELL, 'Monitor', { command: 'npm run dev' }), 'Monitor');
});

test('고급 규칙에 Bash만 적어도 PowerShell·Monitor까지 막는다 (설정 겹의 Bash deny와 같은 결과, 3-0 이름 확인)', () => {
  assert.equal(matchLock(['Bash'], 'PowerShell', {}), 'Bash');
  assert.equal(matchLock(['Bash'], 'Monitor', {}), 'Bash');
  assert.equal(matchLock(['PowerShell'], 'Bash', {}), null, 'PowerShell 잠금은 PowerShell만');
});

test("noSpawn: 도우미 부르기는 hook에 tool_name 'Agent'로 온다 — Agent·Task 어느 이름의 규칙이든 둘 다 막는다", () => {
  assert.equal(matchLock(['Agent'], 'Agent', { subagent_type: 'general-purpose' }), 'Agent');
  assert.equal(matchLock(['Agent'], 'Task', {}), 'Agent');
  assert.equal(matchLock(['Task'], 'Agent', {}), 'Task');
  assert.equal(matchLock(['Agent'], 'SendMessage', {}), null);
});

test('mcp__ 도구는 전체 이름이 같을 때만 (서버 단위 규칙은 설정 겹에 맡긴다)', () => {
  assert.equal(matchLock(['mcp__github__create_issue'], 'mcp__github__create_issue', {}), 'mcp__github__create_issue');
  assert.equal(matchLock(['mcp__github'], 'mcp__github__create_issue', {}), null);
});

test('Bash(앞부분 *): 명령 앞부분 일치, 앞의 환경 변수 대입은 벗긴다. 3-0 ⑥의 우회 형태는 막지 못한다(설정 겹과 같음)', () => {
  const rules = ['Bash(git push *)'];
  assert.equal(matchLock(rules, 'Bash', { command: 'git push origin main' }), 'Bash(git push *)');
  assert.equal(matchLock(rules, 'Bash', { command: 'git push' }), 'Bash(git push *)', '인자 없는 기본 형태');
  assert.equal(matchLock(rules, 'Bash', { command: '  GIT_TRACE=0 git push origin HEAD:b4' }), 'Bash(git push *)');
  assert.equal(matchLock(rules, 'Bash', { command: 'A=1 B="x y" git push' }), 'Bash(git push *)');
  assert.equal(matchLock(rules, 'Bash', { command: 'git pushx' }), null, '단어 경계');
  assert.equal(matchLock(rules, 'Bash', { command: 'git status' }), null);
  assert.equal(matchLock(rules, 'Bash', { command: 'git -C . push origin HEAD:b2' }), null, '우회(3-0 ⑥ 관찰과 같음)');
  assert.equal(matchLock(rules, 'PowerShell', { command: 'git push' }), null, '패턴은 Bash 도구에만');
  assert.equal(matchLock(rules, 'Bash', {}), null, 'command 없음');
});

test('그 밖의 규칙 모양은 hook 겹에서 판단하지 않는다 (설정 겹에 맡김)', () => {
  for (const rule of ['Read(./.env)', 'WebFetch(domain:example.com)', 'Bash(npm run test)', 'Edit(/src/**)']) {
    assert.equal(matchLock([rule], rule.split('(')[0], { command: 'npm run test', file_path: './.env', url: 'https://example.com' }), null, rule);
  }
});

test('stripEnvPrefix: 앞의 대입만 벗기고 명령 본문은 그대로', () => {
  assert.equal(stripEnvPrefix('FOO=1 BAR=\'a b\' git push'), 'git push');
  assert.equal(stripEnvPrefix('git commit -m "A=1 B"'), 'git commit -m "A=1 B"');
  assert.equal(stripEnvPrefix(undefined), '');
});

const ev = (tool_name: string, tool_input: Record<string, unknown> = {}) => ({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name, tool_input });
const guardOf = (locks: string[], room = '결제 모듈', lang = 'ko') => createLockGuard({ locksFor: () => locks, roomNameFor: () => room, t: (k, v) => t(k, v, lang) });

test('잠금 없는 동료: 모든 PreToolUse에 204 (S1 — 지금과 같다)', () => {
  const g = guardOf([]);
  for (const name of ['Edit', 'Bash', 'Agent', 'Read']) assert.deepEqual(g.reply({ id: 'a1' }, ev(name, { command: 'git push' })), { status: 204 });
  assert.deepEqual(createLockGuard().reply({ id: 'a1' }, ev('Edit')), { status: 204 }, '기본값(locksFor 없음)');
});

test('걸리면 200 + 정확히 hookSpecificOutput{hookEventName, permissionDecision:deny, permissionDecisionReason} 하나', () => {
  const r = guardOf(NO_EDIT).reply({ id: 'a1' }, ev('Edit', { file_path: 'a.txt' }));
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body!);
  assert.deepEqual(Object.keys(body), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(body.hookSpecificOutput), ['hookEventName', 'permissionDecision', 'permissionDecisionReason']);
  assert.equal(body.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(body.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(body.hookSpecificOutput.permissionDecisionReason, t('hook.lockDenied', { room: '결제 모듈', tool: 'Edit' }, 'ko'));
  assert.match(body.hookSpecificOutput.permissionDecisionReason, /결제 모듈.*Edit.*잠겨/);
  assert.deepEqual(r.blocked, { rule: 'Edit', tool: 'Edit', room: '결제 모듈' });
  assert.equal((r as Record<string, unknown>).nonce, undefined, '판정에는 nonce·ack 없음');
  // 이유 문구는 서버 언어 (모델은 "PreToolUse:Edit hook error: <문구>"로 받는다 — 3-0 ③)
  const en = JSON.parse(guardOf(NO_EDIT, 'Payments', 'en').reply({ id: 'a1' }, ev('Write')).body!);
  assert.match(en.hookSpecificOutput.permissionDecisionReason, /Write is locked in the 'Payments' room/);
});

test('패턴 규칙에 걸리면 이유 문구에 규칙 그대로, 걸리지 않으면 204', () => {
  const g = guardOf(['Bash(git push *)']);
  const r = g.reply({ id: 'a1' }, ev('Bash', { command: 'git push origin main' }));
  assert.equal(r.status, 200);
  assert.match(JSON.parse(r.body).hookSpecificOutput.permissionDecisionReason, /Bash\(git push \*\)/);
  assert.deepEqual(g.reply({ id: 'a1' }, ev('Bash', { command: 'git status' })), { status: 204 });
});

test('PreToolUse가 아니면 204, locksFor가 throw하면 204(통과)·onError', () => {
  const g = guardOf(NO_EDIT);
  assert.deepEqual(g.reply({ id: 'a1' }, { hook_event_name: 'PostToolUse', tool_name: 'Edit' }), { status: 204 });
  assert.deepEqual(g.reply(null, ev('Edit')), { status: 204 });
  const errors: string[] = [];
  const bad = createLockGuard({ locksFor: () => { throw new Error('boom'); }, onError: (e) => errors.push((e as Error).message) });
  assert.deepEqual(bad.reply({ id: 'a1' }, ev('Edit')), { status: 204 });
  assert.deepEqual(errors, ['boom']);
});

// PM D4-2: 복합 명령은 따옴표 밖의 &&·||·;·|·줄바꿈으로 나눠 하위 명령마다 비교한다
test('Bash(앞부분 *): 복합 명령의 하위 명령마다 비교, 따옴표 안·이스케이프된 구분자는 나누지 않는다', () => {
  const rules = ['Bash(git push *)'];
  for (const command of ['cd . && git push', 'cd . && git push origin main', 'git status; git push', 'ls | git push origin', 'true || git push -f', 'echo a\ngit push', 'A=1 git status && B=2 git push']) {
    assert.equal(matchLock(rules, 'Bash', { command }), 'Bash(git push *)', command);
  }
  for (const command of ["echo 'a && git push'", 'echo "a; git push"', 'echo "x \\" && git push"', 'echo a \\; git push', 'git pushx && ls', 'cd . && git status']) {
    assert.equal(matchLock(rules, 'Bash', { command }), null, command);
  }
});

test('splitCommand: 구분자·따옴표', () => {
  assert.deepEqual(splitCommand('a && b || c; d | e\nf'), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(splitCommand("echo 'a && b' && c"), ["echo 'a && b'", 'c']);
  assert.deepEqual(splitCommand('  ;; '), []);
});

// qa 후속: 백그라운드 &와 |&도 구분자. &&는 하나의 구분자, 리디렉션의 &는 나누지 않는다
test('splitCommand·matchLock: & (백그라운드)와 |&', () => {
  const rules = ['Bash(git push *)'];
  assert.equal(matchLock(rules, 'Bash', { command: 'sleep 1 & git push' }), 'Bash(git push *)');
  assert.equal(matchLock(rules, 'Bash', { command: 'ls |& git push' }), 'Bash(git push *)');
  assert.equal(matchLock(rules, 'Bash', { command: 'git status 2>&1 && git push origin' }), 'Bash(git push *)');
  assert.equal(matchLock(rules, 'Bash', { command: "echo 'a & git push'" }), null, '따옴표 안');
  assert.deepEqual(splitCommand('a && b'), ['a', 'b'], '&&는 하나의 구분자(빈 하위 명령 없음)');
  assert.deepEqual(splitCommand('sleep 1 & git push'), ['sleep 1', 'git push']);
  assert.deepEqual(splitCommand('ls |& grep x'), ['ls', 'grep x']);
  assert.deepEqual(splitCommand('make 2>&1 | tee log'), ['make 2>&1', 'tee log'], '2>&1은 나누지 않는다');
  assert.deepEqual(splitCommand('cmd &>out.txt & next'), ['cmd &>out.txt', 'next'], '&>는 리디렉션');
  assert.deepEqual(splitCommand('cmd >&2'), ['cmd >&2']);
});

// ── 게시판 분기 (기획서 11.2, AC13b 보조 가드) — dev1 ──
import { boardToolAllowed } from '../server/lock-guard.js';

test('게시판 분기: Read·Grep·Glob·mcp__jimusho-board__* 외 PreToolUse는 deny, 허용 도구는 방 잠금 검사로', () => {
  const boardA = { id: 'board:r1' };
  const peer = { id: 'a1' };
  const guard = createLockGuard({ locksFor: (a) => (a === boardA ? ['Read'] : []), roomNameFor: () => '블로그팀', t, isBoard: (a) => a === boardA });
  const ev = (tool_name: string, tool_input: Record<string, unknown> = {}) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input });
  for (const tool of ['Bash', 'Edit', 'Write', 'WebFetch', 'Task', 'Agent', 'mcp__easel__chart', 'mcp__other__x', 'mcp__jimusho-boardx__roster', 'ReadX']) {
    const r = guard.reply(boardA, ev(tool));
    assert.equal(r.status, 200, tool);
    assert.equal(r.blocked.rule, 'board');
    const out = JSON.parse(r.body).hookSpecificOutput;
    assert.equal(out.permissionDecision, 'deny');
    assert.match(out.permissionDecisionReason, /블로그팀/);
    assert.ok(out.permissionDecisionReason.includes(tool));
  }
  for (const tool of ['Grep', 'Glob', 'mcp__jimusho-board__roster', 'mcp__jimusho-board__quest_plan']) assert.equal(guard.reply(boardA, ev(tool)).status, 204, tool);
  // 허용 도구라도 방 잠금(Read)에 걸리면 기존 잠금 deny
  const r = guard.reply(boardA, ev('Read', { file_path: '/x' }));
  assert.equal(r.status, 200);
  assert.equal(r.blocked.rule, 'Read');
  // 동료는 그대로(잠금 없음 → 204)
  assert.equal(guard.reply(peer, ev('Bash', { command: 'ls' })).status, 204);
  // PreToolUse가 아니면 204
  assert.equal(guard.reply(boardA, { hook_event_name: 'PostToolUse', tool_name: 'Bash' }).status, 204);
});

test('게시판 분기: isBoard가 없거나 예외면 지금과 똑같다(통과)', () => {
  const plain = createLockGuard({ locksFor: () => [], t });
  assert.equal(plain.reply({ id: 'a' }, { hook_event_name: 'PreToolUse', tool_name: 'Bash' }).status, 204);
  const boom = createLockGuard({ locksFor: () => [], t, isBoard: () => { throw new Error('x'); } });
  assert.equal(boom.reply({ id: 'a' }, { hook_event_name: 'PreToolUse', tool_name: 'Bash' }).status, 204);
  assert.equal(boardToolAllowed('Read'), true);
  assert.equal(boardToolAllowed(undefined), false);
});
