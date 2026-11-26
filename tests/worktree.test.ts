import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, realpathSync, symlinkSync, lstatSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorktree, detectWorktree, inspectWorktree, mergeWorktree, removeWorktree, defaultTarget, safeRemoveDir, syncWorktree } from '../server/worktree.js';
import type { MergeResult } from '../server/worktree.js';
import type { TestContext } from 'node:test';

type Failed = Extract<MergeResult, { ok: false }>;

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();

// 임시 저장소: main 브랜치에 a.txt 하나
function repo(t: TestContext) {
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
const commit = (dir: string, file: string, text: string, msg = 'edit') => { writeFileSync(join(dir, file), text); git(dir, 'add', '.'); git(dir, 'commit', '-qm', msg); };

test('worktree를 만들면 경로·저장소·브랜치·기준 브랜치를 돌려주고, 예전 동료의 worktree도 알아낸다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'mina-ab12');
  assert.equal(wt.branch, 'jimusho/mina-ab12');
  assert.equal(wt.base, 'main');
  assert.ok(existsSync(join(wt.path, 'a.txt')));
  const found = detectWorktree(wt.path)!;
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
  assert.equal(info.targetPath!.toLowerCase(), dir.toLowerCase());
  assert.ok(info.branches.includes('main') && !info.branches.includes(wt.branch));

  commit(dir, 'b.txt', 'other\n', 'main edits b');
  assert.deepEqual(inspectWorktree(wt, 'main').conflicts, ['b.txt']);
});

test('병합: 커밋 안 된 변경은 허락할 때만 커밋하고, 체크아웃된 main에 병합 커밋을 만든다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'x');
  writeFileSync(join(wt.path, 'b.txt'), 'work\n');
  assert.equal((mergeWorktree(wt, 'main') as Failed).reason, 'dirty');
  const res = mergeWorktree(wt, 'main', { commitDirty: true, commitMessage: 'agent work', message: 'Merge x' });
  assert.ok(res.ok, JSON.stringify(res));
  assert.ok(res.committed);
  assert.ok(existsSync(join(dir, 'b.txt')), 'main 작업 트리에 반영된다');
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'Merge x');
  assert.equal(git(dir, 'rev-list', '--count', '--merges', 'main'), '1');
  assert.equal((mergeWorktree(wt, 'main') as Failed).reason, 'nothing', '이미 합친 뒤에는 할 일이 없다');
});

test('병합: 충돌이 나면 되돌리고 충돌 파일을 알려 준다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'x');
  commit(wt.path, 'a.txt', 'agent\n');
  commit(dir, 'a.txt', 'human\n');
  const head = git(dir, 'rev-parse', 'HEAD');
  const res = mergeWorktree(wt, 'main') as Failed;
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
  assert.equal((mergeWorktree(wt, 'main') as Failed).reason, 'targetDirty');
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

// 공유 폴더(본 저장소 node_modules 역할)와, 그것을 가리키는 worktree 안 링크
const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';
function sharedDir(dir: string) {
  const shared = join(dir, '..', 'shared-modules');
  mkdirSync(join(shared, 'node-pty', 'lib'), { recursive: true });
  writeFileSync(join(shared, 'node-pty', 'package.json'), '{}');
  writeFileSync(join(shared, 'node-pty', 'lib', 'index.js'), '// keep');
  return shared;
}

test('정리: worktree 안의 node_modules 링크(junction)가 가리키는 바깥 폴더는 지우지 않는다 (11-24 node-pty 사고)', (t) => {
  const dir = repo(t);
  const shared = sharedDir(dir);
  const wt = createWorktree(dir, 'j');
  symlinkSync(shared, join(wt.path, 'node_modules'), LINK_TYPE);
  mkdirSync(join(wt.path, 'packs', 'deep'), { recursive: true });
  symlinkSync(shared, join(wt.path, 'packs', 'deep', 'node_modules'), LINK_TYPE); // 깊은 곳의 링크도
  writeFileSync(join(wt.path, 'untracked.txt'), 'x'); // force 삭제를 부르는 상황
  const res = removeWorktree(wt, { force: true });
  assert.equal(res.removed, true, JSON.stringify(res));
  assert.ok(!existsSync(wt.path));
  assert.ok(existsSync(join(shared, 'node-pty', 'package.json')), '공유 폴더의 package.json이 남는다');
  assert.ok(existsSync(join(shared, 'node-pty', 'lib', 'index.js')), '공유 폴더의 lib이 남는다');
});

test('정리: node_modules가 .gitignore에 있으면 force 없이도(앱이 부르는 방식) 바깥 폴더를 지우지 않는다', (t) => {
  const dir = repo(t);
  commit(dir, '.gitignore', 'node_modules\n', 'ignore');
  const shared = sharedDir(dir);
  const wt = createWorktree(dir, 'g');
  symlinkSync(shared, join(wt.path, 'node_modules'), LINK_TYPE);
  const res = removeWorktree(wt);
  assert.equal(res.removed, true, JSON.stringify(res));
  assert.ok(existsSync(join(shared, 'node-pty', 'package.json')));
  assert.ok(existsSync(join(shared, 'node-pty', 'lib', 'index.js')));
});

test('정리: force 없이 커밋 안 된 변경·추적 안 된 파일이 있으면 아무것도 지우지 않는다 (링크도 그대로)', (t) => {
  const dir = repo(t);
  commit(dir, '.gitignore', 'node_modules\n', 'ignore');
  const shared = sharedDir(dir);
  for (const [slug, dirty] of [['k', (p: string) => writeFileSync(join(p, 'a.txt'), 'uncommitted\n')], ['u', (p: string) => writeFileSync(join(p, 'new.txt'), 'x')]] as [string, (p: string) => void][]) {
    const wt = createWorktree(dir, slug);
    const link = join(wt.path, 'node_modules');
    symlinkSync(shared, link, LINK_TYPE);
    dirty(wt.path);
    const res = removeWorktree(wt);
    assert.equal(res.removed, false, slug);
    assert.match(res.error!, /modified or untracked/);
    assert.ok(lstatSync(link).isSymbolicLink(), `${slug}: 링크가 그대로 있다`);
    assert.ok(existsSync(join(wt.path, '.git')), `${slug}: worktree가 그대로 있다`);
    assert.ok(git(dir, 'worktree', 'list').includes(slug), `${slug}: git에도 그대로 등록돼 있다`);
  }
  assert.ok(existsSync(join(shared, 'node-pty', 'package.json')));
});

test('정리: 등록된 동료 worktree가 아니면(본 저장소·아무 폴더) 지우지 않는다', (t) => {
  const dir = repo(t);
  const res = removeWorktree({ path: dir, repo: dir, branch: 'main' });
  assert.equal(res.removed, false);
  assert.match(res.error!, /not a linked worktree/);
  assert.ok(existsSync(join(dir, 'a.txt')), '본 저장소는 그대로');

  const stray = join(dir, '..', 'stray');
  mkdirSync(stray);
  writeFileSync(join(stray, 'f.txt'), 'f');
  const res2 = removeWorktree({ path: stray, repo: dir, branch: 'jimusho/none' });
  assert.match(res2.error!, /not a linked worktree/);
  assert.ok(existsSync(join(stray, 'f.txt')), '등록 안 된 폴더는 그대로');
});

test('정리: 잠긴 worktree는 force일 때만 지운다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'l');
  git(dir, 'worktree', 'lock', wt.path);
  assert.match(removeWorktree(wt).error!, /locked/);
  assert.ok(existsSync(join(wt.path, 'a.txt')));
  assert.equal(removeWorktree(wt, { force: true }).removed, true);
});

test('정리: 지우다 멈춘 worktree(.git 없음)는 다시 부르면 이어서 지우고 git 기록도 정리한다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'p');
  commit(wt.path, 'b.txt', 'b\n');
  assert.ok(mergeWorktree(wt, 'main').ok);
  rmSync(join(wt.path, '.git')); // 앞선 지우기가 .git까지만 지우고 잠긴 파일에 걸린 상황
  const res = removeWorktree(wt);
  assert.deepEqual(res, { removed: true, branchDeleted: true, error: null });
  assert.ok(!git(dir, 'worktree', 'list', '--porcelain').includes('/p\n'), 'git 등록도 지워진다');
});

test('safeRemoveDir: 진짜 파일·폴더·읽기 전용 파일은 지우고, 링크가 가리키는 곳은 그대로 둔다', (t) => {
  const dir = repo(t);
  const shared = sharedDir(dir);
  const target = join(dir, '..', 'victim');
  mkdirSync(join(target, 'sub'), { recursive: true });
  writeFileSync(join(target, 'sub', 'keep.txt'), 'keep');
  symlinkSync(shared, join(target, 'node_modules'), LINK_TYPE);
  mkdirSync(join(target, 'a', 'b', 'c'), { recursive: true });
  symlinkSync(shared, join(target, 'a', 'b', 'c', 'link'), LINK_TYPE);
  writeFileSync(join(target, 'ro.txt'), 'ro');
  chmodSync(join(target, 'ro.txt'), 0o444);
  safeRemoveDir(target);
  assert.ok(!existsSync(target));
  assert.ok(existsSync(join(shared, 'node-pty', 'package.json')));
  assert.ok(existsSync(join(shared, 'node-pty', 'lib', 'index.js')));
});

test('작업 전 동기화: 새 커밋이 없으면 그대로, 자기 커밋이 없으면 fast-forward, 있으면 병합 커밋', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'sync');
  assert.deepEqual(syncWorktree(wt, 'main'), { ok: true, mode: 'upToDate', count: 0, commit: null });

  commit(dir, 'b.txt', 'from main\n', 'main adds b');
  const ff = syncWorktree(wt, 'main');
  assert.ok(ff.ok && ff.mode === 'ff' && ff.count === 1);
  assert.equal(git(wt.path, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'main'));

  commit(wt.path, 'c.txt', 'mine\n', 'mine');
  commit(dir, 'd.txt', 'main again\n', 'main adds d');
  const mg = syncWorktree(wt, 'main', { message: 'sync msg' });
  assert.ok(mg.ok && mg.mode === 'merge' && mg.count === 1);
  assert.equal(git(wt.path, 'log', '-1', '--format=%s'), 'sync msg');
  assert.equal(git(wt.path, 'log', '-1', '--format=%P').split(' ').length, 2, '병합 커밋은 부모가 둘');
  assert.ok(existsSync(join(wt.path, 'c.txt')) && existsSync(join(wt.path, 'd.txt')));
  assert.equal(git(wt.path, 'status', '--porcelain'), '');
});

test('작업 전 동기화: 커밋 안 된 변경·예상 충돌·없는 브랜치면 아무것도 바꾸지 않는다', (t) => {
  const dir = repo(t);
  const wt = createWorktree(dir, 'sync2');
  commit(dir, 'a.txt', 'main\n', 'main edits a');
  writeFileSync(join(wt.path, 'a.txt'), 'draft\n');
  const head0 = git(wt.path, 'rev-parse', 'HEAD');
  assert.deepEqual(syncWorktree(wt, 'main'), { ok: false, reason: 'dirty', count: 1 });
  assert.equal(git(wt.path, 'rev-parse', 'HEAD'), head0);
  assert.equal(git(wt.path, 'status', '--porcelain'), 'M a.txt', '변경은 그대로');

  git(wt.path, 'add', '.'); git(wt.path, 'commit', '-qm', 'mine edits a');
  const head1 = git(wt.path, 'rev-parse', 'HEAD');
  const c = syncWorktree(wt, 'main');
  assert.equal(c.ok, false);
  assert.ok(!c.ok && c.reason === 'conflict' && c.count === 1);
  assert.deepEqual(!c.ok && c.files, ['a.txt']);
  assert.equal(git(wt.path, 'rev-parse', 'HEAD'), head1);
  assert.equal(git(wt.path, 'status', '--porcelain'), '');

  assert.equal((syncWorktree(wt, 'nope') as { reason?: string }).reason, 'missing');
  assert.equal((syncWorktree(wt, wt.branch) as { reason?: string }).reason, 'sameBranch');
  // 동료가 worktree에서 다른 브랜치로 옮겼으면 그 폴더는 건드리지 않는다
  git(wt.path, 'switch', '-qc', 'other');
  assert.equal((syncWorktree(wt, 'main') as { reason?: string }).reason, 'missing');
});
