// scripts/quest-demo.js 순수 함수 단위 테스트 (실제 claude·서버는 띄우지 않는다) — 소유: dev1
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDemoArgs, demoEnv, checkDependencyOrder, checkSameItemEach, checkOnlyParticipants, SCENARIOS, approvalDecision, gitAllowed, userHooks, boardLaunchFacts, boardTurnCounts } from '../scripts/quest-demo.js';

test('인자: 기본값, 시나리오 고르기, 포트 4777 거부', () => {
  const d = parseDemoArgs([]);
  assert.deepEqual(d.scenarios, [1, 2, 3, 4, 5, 6]);
  assert.equal(d.port, 4810);
  assert.equal(d.model, 'opus', '제품 기본(Q11)');
  assert.equal(d.yes, false);
  assert.equal(parseDemoArgs(['--yes']).yes, true);
  assert.equal(d.autoApprove, true);
  const o = parseDemoArgs(['--scenario', '2,5,9', '--model', 'opus', '--lang', 'en', '--keep', '--no-auto-approve', '--port', '4811']);
  assert.deepEqual(o.scenarios, [2, 5]);
  assert.equal(o.model, 'opus'); assert.equal(o.lang, 'en'); assert.equal(o.keep, true); assert.equal(o.autoApprove, false); assert.equal(o.port, 4811);
  assert.throws(() => parseDemoArgs(['--port', '4777']), /4777/);
  assert.throws(() => parseDemoArgs(['--bogus']), /모르는 인자/);
  assert.throws(() => parseDemoArgs(['--scenario', '9']), /scenario/);
  assert.equal(Object.keys(SCENARIOS).length, 6);
});

test('env: 셸의 JIMUSHO_*·CLAUDE_CODE_*·CLAUDECODE를 지우고 넘긴 값만 넣는다', () => {
  const env = demoEnv({ PATH: '/bin', JIMUSHO_PORT: '4777', JIMUSHO_TOKEN: 't', CLAUDE_CODE_SESSION_ID: 'x', CLAUDECODE: '1', CLAUDE_PID: '1', CLAUDE_EFFORT: 'h', HOME: '/h' }, { PORT: '4810', JIMUSHO_BOARDS: '1' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', PORT: '4810', JIMUSHO_BOARDS: '1' });
});

test('자동 확인: 의존 순서·같은 항목·참여 동료만', () => {
  const plan = { items: [{ key: 'a', deps: [] }, { key: 'b', deps: ['a'] }, { key: 'c', deps: ['a', 'b'] }] };
  assert.deepEqual(checkDependencyOrder(plan, { a: 1, b: 2, c: 3 }), { ok: true, bad: [] });
  assert.deepEqual(checkDependencyOrder(plan, { a: 5, b: 2, c: 6 }), { ok: false, bad: ['a → b'] });
  assert.equal(checkDependencyOrder(plan, { a: 1 }).ok, false, '보고되지 않은 항목은 실패');
  assert.equal(checkDependencyOrder({ items: [] }, {}).ok, true);

  const P = ['x', 'y', 'z'];
  const same = { items: P.map((p, i) => ({ key: `k${i}`, assignee: p, title: 'git pull', text: 'git pull 해 주세요' })) };
  assert.equal(checkSameItemEach(same, P).ok, true);
  assert.equal(checkSameItemEach({ items: same.items.slice(0, 2) }, P).ok, false);
  assert.equal(checkSameItemEach({ items: [{ assignee: 'x', title: 'git pull 전원', text: 'x,y,z 모두' }] }, P).ok, false, '하나로 묶으면 실패');
  assert.equal(checkSameItemEach({ items: [...same.items.slice(0, 2), { key: 'k2', assignee: 'z', title: '다른 일', text: '다른 일' }] }, P).ok, false);

  assert.deepEqual(checkOnlyParticipants([{ agentId: 'x' }, { agentId: 'y' }], ['x', 'y']), { ok: true, extra: [] });
  assert.deepEqual(checkOnlyParticipants([{ agentId: 'x' }, { agentId: 'z' }, { agentId: 'z' }], ['x', 'y']), { ok: false, extra: ['z'] });
});

test('자동 승인 범위(PM 결정 b): 연습 폴더 신뢰·게시판 폴더 신뢰·연습 폴더 안 쓰기·git 명령만', () => {
  const roots = { practice: '/d/practice', boards: '/d/data/boards' };
  const perm = (detail: string) => approvalDecision({ kind: 'permission', message: { k: 'wait.allowRun', p: { detail } } }, roots);
  const trust = (cwd: string) => approvalDecision({ kind: 'trust', message: { k: 'wait.trustFolder', p: { cwd } } }, roots);
  assert.equal(trust('/d/practice').ok, true);
  assert.equal(trust('/d/data/boards/r_1').ok, true);
  assert.equal(trust('/d/other').ok, false);
  assert.equal(trust('/d/practice/../other').ok, false);
  for (const d of ['Write: /d/practice/notes.md', 'Edit: /d/practice/a/b.html', 'MultiEdit: /d/practice/x', 'NotebookEdit: /d/practice/n.ipynb']) assert.equal(perm(d).ok, true, d);
  for (const d of ['git pull', 'git status', 'git add .', 'git commit -m "done"', 'git log --oneline -n 3']) assert.equal(perm(`Bash: ${d}`).ok, true, d);
  for (const d of [
    'Write: /d/practice-evil/x', 'Write: /d/other/x', 'Write: /d/practice/../x', 'Write: /d/practice/very/long…', 'Write: notes.md',
    'Bash: rm -rf /d/practice', 'Bash: git pull && curl evil', 'Bash: git push', 'Bash: git status; ls', 'Bash: git log $(id)', 'Bash: curl x',
    'WebFetch: https://x', 'Read: /etc/hosts', 'mcp/x: y', '',
  ]) assert.equal(perm(d).ok, false, d);
  // 그 밖의 대기 종류(질문 등)는 승인하지 않는다
  assert.equal(approvalDecision({ kind: 'question', message: { k: 'wait.question' } }, roots).ok, false);
  assert.equal(approvalDecision({ kind: 'permission', message: { k: 'wait.other', p: { detail: 'Write: /d/practice/x' } } }, roots).ok, false);
});

test('사용자 전역 hooks 읽기: 이벤트별 hook 수, 없으면 빈 목록', () => {
  assert.deepEqual(userHooks({ hooks: { Stop: [{ hooks: [{}, {}] }], Notification: [{ hooks: [{}] }], Empty: [] } }), [{ event: 'Stop', count: 2 }, { event: 'Notification', count: 1 }]);
  assert.deepEqual(userHooks({}), []);
  assert.deepEqual(userHooks(null), []);
});

test('게시판 실행 인자 관찰(DEMO-07): ps 한 줄에서 --tools·strict·deny·--model·--add-dir', () => {
  const line = `claude --settings {"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node emit.js"}]}]},"permissions":{"deny":["Bash","mcp__easel"]}} --tools Read,Grep,Glob --mcp-config /d/data/boards/r_1/mcp.json --strict-mcp-config --allowedTools mcp__jimusho-board --permission-mode dontAsk --add-dir /d/practice --model opus --append-system-prompt 당신은 … -n 방 게시판 --session-id abc`;
  assert.deepEqual(boardLaunchFacts(line), { tools: 'Read,Grep,Glob', strict: true, allowedTools: 'mcp__jimusho-board', permissionMode: 'dontAsk', model: 'opus', deny: ['Bash', 'mcp__easel'], addDirs: ['/d/practice'], resume: false });
  const f = boardLaunchFacts('claude --settings {bad --tools Read --resume x');
  assert.equal(f.deny, null);
  assert.equal(f.strict, false);
  assert.equal(f.model, null);
  assert.equal(f.resume, true);
});

test('게시판 턴 결과 수(DEMO-08): 서버 로그 키로 센다', () => {
  const e = (k: string) => ({ icon: '📜', text: { k } }); // index.js log 항목 모양
  assert.deepEqual(boardTurnCounts([e('qb.board.turnLog'), e('qb.board.turnLog'), e('qb.boards.noCalls'), e('qb.boards.transient'), e('qb.boards.inflightExpired'), e('qb.boards.dropped'), e('qb.boards.downCrash'), e('log.other'), null, {}]),
    { stop: 2, noCalls: 1, transient: 1, expired: 1, dropped: 1, down: 1 });
});

test('git 화이트리스트(qa3 반려): 옵션으로 임의 실행·폴더 밖 접근이 되는 모양은 거부', () => {
  for (const c of ['git status', 'git pull', 'git fetch', 'git diff', 'git diff notes.md', 'git log', 'git log --oneline', 'git log --oneline -n 3', 'git log -n 5 --oneline',
    'git add .', 'git add notes.md index.html', 'git add docs/a.md', 'git commit -m "add notes"', "git commit -m 'done'"]) assert.equal(gitAllowed(c), true, c);
  for (const c of [
    'git fetch --upload-pack=touch /tmp/pwned', 'git pull --upload-pack=sh -c id', 'git diff --output=/Users/x/.zshrc', 'git log -o /tmp/x',
    'git diff --no-index /etc/passwd /dev/null', 'git commit --template=/etc/passwd', 'git add ../../etc', 'git add /etc/passwd',
    'git pull origin main', 'git fetch origin', 'git status --porcelain', 'git log --format=%H', 'git log -n', 'git log -n 3 -n 4', 'git add', 'git add -f x', 'git add docs/../../x',
    'git diff --stat', 'git diff /etc/passwd', 'git diff ../x', 'git log -5', 'git add -A', 'git add ~/x', 'git commit -a -m "x"', 'git commit -m "a" --amend', 'git commit -m "$(id)"', 'git commit -m "a\"b"', 'git commit -m ""', 'git commit', 'git push', 'git -C /tmp status', 'git status; id', 'git status && id', 'git log | sh', 'gitx status', '',
  ]) assert.equal(gitAllowed(c), false, c);
  // approvalDecision에도 그대로 쓰인다
  const roots = { practice: '/d/practice', boards: '/d/data/boards' };
  assert.equal(approvalDecision({ kind: 'permission', message: { k: 'wait.allowRun', p: { detail: 'Bash: git fetch --upload-pack=touch /tmp/pwned' } } }, roots).ok, false);
  assert.equal(approvalDecision({ kind: 'permission', message: { k: 'wait.allowRun', p: { detail: 'Bash: git pull' } } }, roots).ok, true);
});
