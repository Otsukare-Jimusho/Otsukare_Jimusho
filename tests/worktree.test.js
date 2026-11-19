import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorktree, detectWorktree, inspectWorktree, mergeWorktree, removeWorktree, defaultTarget, pendingWork } from '../server/worktree.js';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();

// 임시 저장소: main 브랜치에 a.txt 하나
function repo(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jimusho-wt-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'proj');
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, file, text, msg = 'edit') => { writeFileSync(join(dir, file), text); git(dir, 'add', '.'); git(dir, 'commit', '-qm', msg); };

test('worktree를 만들면 경로·저장소·브랜치·기준 브랜치를 돌려주고, 예전 동료의 worktree도 알아낸다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'mina-ab12');
  assert.equal(wt.branch, 'jimusho/mina-ab12');
  assert.equal(wt.base, 'main');
  assert.ok(existsSync(join(wt.path, 'a.txt')));
  const found = detectWorktree(wt.path);
  assert.equal(found.branch, wt.branch);
  assert.equal(found.repo.toLowerCase(), wt.repo.toLowerCase());
  assert.equal(detectWorktree(dir), null, '본 저장소는 동료 worktree가 아니다');
  assert.equal(defaultTarget({ ...found, base: null }), 'main');
});

test('살펴보기: 커밋 수, 바뀐 파일, 커밋 안 된 변경, 충돌 예측', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'x');
  commit(wt.path, 'b.txt', 'new\n', 'add b');
  writeFileSync(join(wt.path, 'c.txt'), 'draft');
  const info = inspectWorktree(wt, 'main');
  assert.equal(info.ahead, 1);
  assert.equal(info.behind, 0);
  assert.deepEqual(info.commits.map((c) => c.subject), ['add b']);
  assert.deepEqual(info.files.map((f) => f.path), ['b.txt']);
  assert.equal(info.dirtyCount, 1);
  assert.deepEqual(info.conflicts, []);
  assert.equal(info.targetPath.toLowerCase(), dir.toLowerCase());
  assert.ok(info.branches.includes('main') && !info.branches.includes(wt.branch));

  commit(dir, 'b.txt', 'other\n', 'main edits b');
  assert.deepEqual(inspectWorktree(wt, 'main').conflicts, ['b.txt']);
});

test('병합: 커밋 안 된 변경은 허락할 때만 커밋하고, 체크아웃된 main에 병합 커밋을 만든다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'x');
  writeFileSync(join(wt.path, 'b.txt'), 'work\n');
  assert.equal(mergeWorktree(wt, 'main').reason, 'dirty');
  const res = mergeWorktree(wt, 'main', { commitDirty: true, commitMessage: 'agent work', message: 'Merge x' });
  assert.ok(res.ok, JSON.stringify(res));
  assert.ok(res.committed);
  assert.ok(existsSync(join(dir, 'b.txt')), 'main 작업 트리에 반영된다');
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'Merge x');
  assert.equal(git(dir, 'rev-list', '--count', '--merges', 'main'), '1');
  assert.equal(mergeWorktree(wt, 'main').reason, 'nothing', '이미 합친 뒤에는 할 일이 없다');
});

test('병합: 충돌이 나면 되돌리고 충돌 파일을 알려 준다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'x');
  commit(wt.path, 'a.txt', 'agent\n');
  commit(dir, 'a.txt', 'human\n');
  const head = git(dir, 'rev-parse', 'HEAD');
  const res = mergeWorktree(wt, 'main');
  assert.equal(res.reason, 'conflict');
  assert.deepEqual(res.files, ['a.txt']);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  assert.equal(git(dir, 'status', '--porcelain'), '', '병합 중 상태가 남지 않는다');
});

test('병합: 대상 작업 트리에 커밋 안 된 변경이 있으면 건드리지 않는다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'x');
  commit(wt.path, 'b.txt', 'b\n');
  writeFileSync(join(dir, 'a.txt'), 'local edit\n');
  assert.equal(mergeWorktree(wt, 'main').reason, 'targetDirty');
});

test('병합: 대상 브랜치가 체크아웃돼 있지 않으면 작업 트리 없이 브랜치만 앞으로 옮긴다', (t) => {
  const dir = repo(t);
  git(dir, 'branch', 'release');
  const wt = createWorktree(dir, 'x');
  commit(wt.path, 'b.txt', 'b\n');
  const res = mergeWorktree(wt, 'release', { message: 'Merge into release' });
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.targetPath, null);
  assert.equal(git(dir, 'log', '-1', '--format=%s', 'release'), 'Merge into release');
  assert.equal(git(dir, 'show', 'release:b.txt'), 'b');
  assert.ok(!existsSync(join(dir, 'b.txt')), 'main 작업 트리는 그대로');
});

test('정리: 병합된 브랜치는 지우고, 병합 안 된 브랜치는 force일 때만 지운다', (t) => {
  const dir = repo(t);
  const merged = createWorktree(dir, 'm');
  commit(merged.path, 'b.txt', 'b\n');
  assert.ok(mergeWorktree(merged, 'main').ok);
  assert.deepEqual(removeWorktree(merged), { removed: true, branchDeleted: true, error: null });
  assert.equal(git(dir, 'branch', '--list', merged.branch), '');

  const open = createWorktree(dir, 'o');
  commit(open.path, 'c.txt', 'c\n');
  const res = removeWorktree(open);
  assert.ok(res.removed && !res.branchDeleted && res.error);
  assert.ok(removeWorktree(open, { force: true }).branchDeleted);
});

test('병합 대기 요약: 합칠 커밋·커밋 안 된 변경을 세고, 병합하면 0으로 돌아간다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'pending');
  assert.deepEqual(pendingWork(wt), { target: 'main', ahead: 0, dirty: 0, branchMissing: false }, '갓 만든 worktree는 병합할 게 없다');
  commit(wt.path, 'b.txt', 'new\n', 'add b');
  writeFileSync(join(wt.path, 'c.txt'), 'draft');
  assert.deepEqual(pendingWork(wt), { target: 'main', ahead: 1, dirty: 1, branchMissing: false });
  assert.equal(mergeWorktree(wt, 'main', { commitDirty: true }).ok, true);
  assert.deepEqual(pendingWork(wt), { target: 'main', ahead: 0, dirty: 0, branchMissing: false });
  assert.equal(pendingWork({ ...wt, branch: 'jimusho/gone' }).branchMissing, true);
});
