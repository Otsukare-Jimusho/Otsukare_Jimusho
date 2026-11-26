// 작업 브랜치 표시 (server/index.js gitBranchOf → 하단 파티 카드·의뢰 패널)
//  worktree 동료는 자기 브랜치와 끝나고 합칠 브랜치(갈라져 나온 브랜치), 일반 git 폴더는 체크아웃한 브랜치만, git이 아니면 null
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './helpers/server-harness.js';
import { folderBranch } from '../server/worktree.js';

const T = { timeout: 120000 };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
function tmp(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jimusho-branch-')));
  t.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* Windows 잠김 */ } });
  return root;
}
function repo(root, branch = 'main') {
  const dir = join(root, 'proj');
  execFileSync('git', ['init', '-q', '-b', branch, dir]);
  for (const [k, v] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}

test('folderBranch: 브랜치 · 분리된 HEAD · git 아닌 폴더', (t) => {
  const root = tmp(t);
  const dir = repo(root, 'feat/x');
  assert.deepEqual(folderBranch(dir), { branch: 'feat/x', detached: null });
  git(dir, 'checkout', '-q', '--detach');
  const r = folderBranch(dir);
  assert.equal(r?.branch, null);
  assert.equal(r?.detached, git(dir, 'rev-parse', '--short', 'HEAD'));
  const plain = join(root, 'plain');
  mkdirSync(plain);
  assert.equal(folderBranch(plain), null);
  assert.equal(folderBranch(join(root, 'nope')), null);
});

test('동료 공개 정보의 gitBranch: worktree는 브랜치 → 갈라져 나온 브랜치, 일반 폴더는 브랜치만', T, async (t) => {
  const root = tmp(t);
  const dir = repo(root, 'feat/base');
  const plain = join(root, 'plain');
  mkdirSync(plain);
  const h = await startServer({});
  try {
    const w = await h.hire({ name: '브랜치W', cwd: dir, worktree: true });
    assert.ok(w.worktree?.branch?.startsWith('jimusho/'), JSON.stringify(w.worktree));
    assert.deepEqual(w.gitBranch, { branch: w.worktree.branch, detached: null, target: 'feat/base' });

    const p = await h.hire({ name: '브랜치P', cwd: dir });
    assert.deepEqual(p.gitBranch, { branch: 'feat/base', detached: null, target: null });

    const n = await h.hire({ name: '브랜치N', cwd: plain });
    assert.equal(n.gitBranch, null);
  } finally { await h.close(); }
});
