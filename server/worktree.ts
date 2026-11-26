// 동료 전용 git worktree 만들기 · 살펴보기 · 병합 · 정리.
// 화면 문장은 만들지 않는다: 결과는 데이터와 이유 코드(reason)로 돌려주고, 부르는 쪽(index.js)이 메시지로 바꾼다.
import { execFileSync } from 'node:child_process';
import type { ExecFileSyncOptions } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, dirname, basename, resolve, relative, isAbsolute } from 'node:path';

export const BRANCH_PREFIX = 'jimusho/';
const MAX_LIST = 50;

// 저장한 동료 worktree 정보 (base: 갈라져 나온 브랜치, 모르면 null)
export type Worktree = { path: string; repo: string; branch: string; base?: string | null };
export type DirtyEntry = { code: string; path: string };
export type CommitEntry = { hash: string; subject: string };
export type FileStat = { path: string; add: number | null; del: number | null };
export type WorktreeInfo = {
  branch: string; target: string | null; repo: string; path: string;
  exists: boolean; branches: string[];
  dirty: DirtyEntry[]; dirtyCount: number; ahead: number; behind: number; commits: CommitEntry[]; files: FileStat[]; fileCount: number; insertions: number; deletions: number;
  conflicts: string[] | null; predicted: boolean; targetPath: string | null; targetDirty: boolean; branchMissing: boolean; targetMissing: boolean;
};
export type MergeReason = 'branchMissing' | 'targetMissing' | 'sameBranch' | 'dirty' | 'nothing' | 'targetDirty' | 'conflict' | 'git';
export type MergeResult =
  | { ok: true; commit: string; ahead: number; targetPath: string | null; committed: string | null }
  | { ok: false; reason: MergeReason; committed?: string | null; targetPath?: string; files?: string[]; error?: string };
export type MergeOpts = { commitDirty?: boolean; commitMessage?: string; message?: string };
// execFileSync가 던지는 오류 (status·stdout·stderr가 붙는다)
type ExecError = { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer; message?: string; code?: string };

// 한글 파일 이름이 "\355\225..."처럼 따옴표로 바뀌지 않게 quotePath를 끈다
function git(cwd: string, args: string[], opts: ExecFileSyncOptions = {}): string {
  return String(execFileSync('git', ['-c', 'core.quotePath=false', '-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe', windowsHide: true, ...opts })).replace(/\s+$/, '');
}
function tryGit(cwd: string, args: string[]): string | null {
  try { return git(cwd, args); } catch { return null; }
}
const lines = (s: string | null | undefined): string[] => (s ? s.split('\n').map((l) => l.trimEnd()).filter(Boolean) : []);
const samePath = (a: string, b: string) => {
  const n = (p: string) => resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

/** git 명령이 실패했을 때 사람이 읽을 오류 문장 */
export function gitError(err: unknown): string {
  const e = err as ExecError | null | undefined;
  return String(e?.stderr || e?.stdout || e?.message || e).trim().split('\n').slice(-3).join(' ').slice(0, 500);
}

const currentBranch = (cwd: string) => tryGit(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);

/**
 * 폴더가 git 작업 폴더면 지금 체크아웃한 브랜치. git 폴더가 아니면 null.
 * HEAD가 분리돼 있으면 branch = null, detached = 짧은 커밋 해시
 */
export function folderBranch(dir: string | null | undefined): { branch: string | null; detached: string | null } | null {
  if (!dir || !existsSync(dir)) return null;
  if (tryGit(dir, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  const branch = currentBranch(dir);
  return { branch, detached: branch ? null : tryGit(dir, ['rev-parse', '--short', 'HEAD']) };
}

/**
 * dir이 속한 저장소의 지금 HEAD에서 새 브랜치 jimusho/<slug>를 따서 <저장소>-worktrees/<slug>에 worktree를 만든다.
 * base: 갈라져 나온 브랜치 (HEAD가 분리돼 있었다면 null)
 */
export function createWorktree(dir: string, slug: string): Worktree & { base: string | null } {
  const repo = git(dir, ['rev-parse', '--show-toplevel']);
  const base = currentBranch(repo);
  const branch = `${BRANCH_PREFIX}${slug}`;
  const path = join(dirname(repo), `${basename(repo)}-worktrees`, slug);
  git(repo, ['worktree', 'add', '-b', branch, path]);
  return { path, repo: resolve(repo), branch, base };
}

/** 예전에 고용한 동료처럼 정보가 저장돼 있지 않을 때: cwd가 jimusho/* 브랜치의 연결된 worktree인지 알아낸다 */
export function detectWorktree(cwd: string | null | undefined): (Worktree & { base: null }) | null {
  if (!cwd || !existsSync(cwd)) return null;
  const branch = currentBranch(cwd);
  if (!branch?.startsWith(BRANCH_PREFIX)) return null;
  const common = tryGit(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const own = tryGit(cwd, ['rev-parse', '--path-format=absolute', '--git-dir']);
  if (!common || !own || samePath(common, own)) return null; // 연결된 worktree가 아니다
  const repo = basename(common) === '.git' ? dirname(common) : common;
  const top = tryGit(cwd, ['rev-parse', '--show-toplevel']);
  return { path: resolve(top || cwd), repo: resolve(repo), branch, base: null };
}

/** 저장소의 worktree 목록: [{ path, branch }] (branch는 짧은 이름, 분리된 HEAD는 null) */
export function listWorktrees(repo: string): { path: string; branch: string | null }[] {
  const out: { path: string; branch: string | null }[] = [];
  let cur: { path: string; branch: string | null } | null = null;
  for (const l of git(repo, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (l.startsWith('worktree ')) out.push(cur = { path: resolve(l.slice(9)), branch: null });
    else if (l.startsWith('branch ') && cur) cur.branch = l.slice(7).replace(/^refs\/heads\//, '');
  }
  return out;
}

export const branchExists = (repo: string, b: string | null | undefined): b is string => !!b && tryGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]) != null;
const trackedDirty = (cwd: string) => lines(git(cwd, ['status', '--porcelain', '--untracked-files=no'])).length > 0;

/** wt 폴더에 커밋 안 된 변경(추적 안 되는 파일 포함)이 있나 */
export const worktreeDirty = (path: string) => existsSync(path) && lines(git(path, ['status', '--porcelain'])).length > 0;

/** ancestor 브랜치의 끝 커밋이 branch에 들어 있나 (git merge-base --is-ancestor) */
export function containsBranch(repo: string, branch: string, ancestor: string): boolean {
  try { git(repo, ['merge-base', '--is-ancestor', `refs/heads/${ancestor}`, `refs/heads/${branch}`]); return true; } catch { return false; }
}

/** 브랜치 끝 커밋 해시 (없으면 null) */
export const headOf = (repo: string, b: string) => tryGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]);

/** a..b 커밋 수 (a에 없고 b에 있는 것) */
export const countAhead = (repo: string, a: string, b: string) => Number(tryGit(repo, ['rev-list', '--count', `refs/heads/${a}..refs/heads/${b}`]) || 0);

/**
 * 두 브랜치를 실제로 합치지 않고 충돌을 미리 계산한다 (git 2.38+ merge-tree --write-tree).
 * → { tree, conflicts: [파일] } , 이 git이 지원하지 않으면 null
 */
export function predictMerge(repo: string, target: string, branch: string): { tree: string; conflicts: string[] } | null {
  try {
    const out = git(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', target, branch]);
    return { tree: lines(out)[0], conflicts: [] };
  } catch (err) {
    const e = err as ExecError;
    // 종료 코드 1 = 충돌. 첫 줄은 트리, 나머지는 충돌 파일
    if (e.status === 1 && e.stdout) {
      const [tree, ...files] = lines(String(e.stdout));
      if (/^[0-9a-f]{7,}$/.test(tree)) return { tree, conflicts: [...new Set(files)] };
    }
    return null;
  }
}

/** 병합 대상으로 고를 수 있는 브랜치: 동료 브랜치(jimusho/*)는 뺀다 */
export function targetBranches(repo: string): string[] {
  return lines(tryGit(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']) || '').filter((b) => !b.startsWith(BRANCH_PREFIX));
}

/** 기본 병합 대상: 갈라져 나온 브랜치 → 본 저장소가 지금 체크아웃한 브랜치 → main/master */
export function defaultTarget(wt: Worktree): string | null {
  if (branchExists(wt.repo, wt.base)) return wt.base;
  const head = currentBranch(wt.repo);
  if (head && !head.startsWith(BRANCH_PREFIX)) return head;
  return ['main', 'master'].find((b) => branchExists(wt.repo, b)) || null;
}

/**
 * 병합하기 전에 보여 줄 정보.
 * wt: { path, repo, branch }, target: 합칠 브랜치
 */
export function inspectWorktree(wt: Worktree, target: string | null | undefined): WorktreeInfo {
  const info: WorktreeInfo = {
    branch: wt.branch, target: target || null, repo: wt.repo, path: wt.path,
    exists: existsSync(wt.path), branches: targetBranches(wt.repo),
    dirty: [], dirtyCount: 0, ahead: 0, behind: 0, commits: [], files: [], fileCount: 0, insertions: 0, deletions: 0,
    conflicts: null, predicted: false, targetPath: null, targetDirty: false, branchMissing: false, targetMissing: false,
  };
  if (!branchExists(wt.repo, wt.branch)) { info.branchMissing = true; return info; }
  if (info.exists) {
    const dirty = lines(git(wt.path, ['status', '--porcelain']));
    info.dirtyCount = dirty.length;
    info.dirty = dirty.slice(0, MAX_LIST).map((l) => ({ code: l.slice(0, 2).trim(), path: l.slice(3) }));
  }
  if (!target || !branchExists(wt.repo, target)) { info.targetMissing = true; return info; }
  const range = `${target}..${wt.branch}`;
  info.ahead = Number(git(wt.repo, ['rev-list', '--count', range]));
  info.behind = Number(git(wt.repo, ['rev-list', '--count', `${wt.branch}..${target}`]));
  info.commits = lines(git(wt.repo, ['log', `--max-count=${MAX_LIST}`, '--format=%h%x09%s', range])).map((l) => {
    const [hash, ...rest] = l.split('\t');
    return { hash, subject: rest.join('\t') };
  });
  // 갈라진 지점부터 동료 브랜치까지 바뀐 파일 (커밋된 것만)
  const numstat = lines(git(wt.repo, ['diff', '--numstat', `${target}...${wt.branch}`]));
  info.fileCount = numstat.length;
  for (const l of numstat) {
    const [add, del, ...p] = l.split('\t');
    info.insertions += Number(add) || 0; info.deletions += Number(del) || 0;
    if (info.files.length < MAX_LIST) info.files.push({ path: p.join('\t'), add: add === '-' ? null : Number(add), del: del === '-' ? null : Number(del) });
  }
  if (info.ahead) {
    const pred = predictMerge(wt.repo, target, wt.branch);
    if (pred) { info.predicted = true; info.conflicts = pred.conflicts; }
  }
  const holder = listWorktrees(wt.repo).find((w) => w.branch === target);
  if (holder) { info.targetPath = holder.path; info.targetDirty = trackedDirty(holder.path); }
  return info;
}

/**
 * 동료 브랜치를 target에 병합한다 (항상 병합 커밋을 남겨 누가 한 일인지 남긴다).
 *  - commitDirty: worktree의 커밋 안 된 변경을 먼저 커밋한다 (commitMessage)
 *  - target이 어딘가에 체크아웃돼 있으면 거기서 git merge, 아니면 작업 트리를 건드리지 않고 merge-tree로 커밋을 만든다
 *  - 충돌이 나면 되돌리고 { ok: false, reason: 'conflict', files }를 돌려준다
 * reason: branchMissing · targetMissing · sameBranch · dirty · nothing · targetDirty · conflict · git
 */
export function mergeWorktree(wt: Worktree, target: string | null | undefined, { commitDirty = false, commitMessage, message }: MergeOpts = {}): MergeResult {
  if (!branchExists(wt.repo, wt.branch)) return { ok: false, reason: 'branchMissing' };
  if (!branchExists(wt.repo, target)) return { ok: false, reason: 'targetMissing' };
  if (target === wt.branch) return { ok: false, reason: 'sameBranch' };
  let committed: string | null = null;
  try {
    if (existsSync(wt.path) && lines(git(wt.path, ['status', '--porcelain'])).length) {
      if (!commitDirty) return { ok: false, reason: 'dirty' };
      git(wt.path, ['add', '-A']);
      git(wt.path, ['commit', '--no-verify', '-m', commitMessage || 'WIP']);
      committed = git(wt.path, ['rev-parse', '--short', 'HEAD']);
    }
    const ahead = Number(git(wt.repo, ['rev-list', '--count', `${target}..${wt.branch}`]));
    if (!ahead) return { ok: false, reason: 'nothing', committed };
    const msg = message || `Merge branch '${wt.branch}' into ${target}`;
    const holder = listWorktrees(wt.repo).find((w) => w.branch === target);
    if (holder) {
      if (trackedDirty(holder.path)) return { ok: false, reason: 'targetDirty', targetPath: holder.path, committed };
      try {
        git(holder.path, ['merge', '--no-ff', '--no-edit', '-m', msg, wt.branch]);
      } catch (e) {
        const files = lines(tryGit(holder.path, ['diff', '--name-only', '--diff-filter=U']) || '');
        tryGit(holder.path, ['merge', '--abort']);
        if (files.length) return { ok: false, reason: 'conflict', files, committed };
        return { ok: false, reason: 'git', error: gitError(e), committed };
      }
      return { ok: true, commit: git(holder.path, ['rev-parse', '--short', 'HEAD']), ahead, targetPath: holder.path, committed };
    }
    // target이 어디에도 체크아웃돼 있지 않다 → 브랜치 참조만 앞으로 옮긴다
    const pred = predictMerge(wt.repo, target, wt.branch);
    if (!pred) return { ok: false, reason: 'git', error: 'git merge-tree --write-tree requires git 2.38+', committed };
    if (pred.conflicts.length) return { ok: false, reason: 'conflict', files: pred.conflicts, committed };
    const old = git(wt.repo, ['rev-parse', `refs/heads/${target}`]);
    const commit = git(wt.repo, ['commit-tree', pred.tree, '-p', old, '-p', `refs/heads/${wt.branch}`, '-m', msg]);
    git(wt.repo, ['update-ref', '-m', `jimusho: ${msg}`, `refs/heads/${target}`, commit, old]);
    return { ok: true, commit: commit.slice(0, 7), ahead, targetPath: null, committed };
  } catch (e) {
    return { ok: false, reason: 'git', error: gitError(e), committed };
  }
}

export type SyncReason = 'missing' | 'sameBranch' | 'dirty' | 'conflict' | 'git';
export type SyncResult =
  | { ok: true; mode: 'upToDate' | 'ff' | 'merge'; count: number; commit: string | null }
  | { ok: false; reason: SyncReason; count: number; files?: string[]; error?: string };

/**
 * 동료가 다음 의뢰를 받기 전에, 동료 worktree 브랜치에 target(통합·기준 브랜치)의 새 커밋을 받아 둔다.
 * 에이전트에게 git merge를 시키지 않고 서버가 한다 — 단, 안전할 때만:
 *  - 추적 파일에 커밋 안 된 변경이 있으면 건드리지 않는다 (dirty)
 *  - 충돌이 예상되면 합치지 않는다 (conflict, 미리 계산 merge-tree) → 충돌은 사람이 고르거나 동료가 직접 푼다
 *  - 동료 브랜치에 자기 커밋이 없으면 fast-forward, 있으면 병합 커밋(message)
 *  - 도중에 실패하면 merge --abort로 되돌린다
 * count: 받은(받아야 할) target 쪽 커밋 수
 */
export function syncWorktree(wt: Worktree, target: string | null | undefined, { message }: { message?: string } = {}): SyncResult {
  if (!existsSync(wt.path) || !branchExists(wt.repo, wt.branch) || !branchExists(wt.repo, target)) return { ok: false, reason: 'missing', count: 0 };
  if (target === wt.branch) return { ok: false, reason: 'sameBranch', count: 0 };
  let count = 0;
  try {
    // worktree가 지금도 그 브랜치를 체크아웃하고 있어야 한다 (동료가 다른 브랜치로 옮겼으면 그 폴더를 건드리지 않는다)
    if (currentBranch(wt.path) !== wt.branch) return { ok: false, reason: 'missing', count: 0 };
    count = countAhead(wt.repo, wt.branch, target);
    if (!count) return { ok: true, mode: 'upToDate', count: 0, commit: null };
    if (trackedDirty(wt.path)) return { ok: false, reason: 'dirty', count };
    const ff = containsBranch(wt.repo, target, wt.branch);
    if (!ff) {
      const pred = predictMerge(wt.repo, wt.branch, target);
      if (!pred) return { ok: false, reason: 'git', count, error: 'git merge-tree --write-tree requires git 2.38+' };
      if (pred.conflicts.length) return { ok: false, reason: 'conflict', count, files: pred.conflicts };
    }
    try {
      git(wt.path, ff ? ['merge', '--ff-only', target!] : ['merge', '--no-ff', '--no-edit', '-m', message || `Merge branch '${target}' into ${wt.branch}`, target!]);
    } catch (e) {
      tryGit(wt.path, ['merge', '--abort']);
      return { ok: false, reason: 'git', count, error: gitError(e) };
    }
    return { ok: true, mode: ff ? 'ff' : 'merge', count, commit: git(wt.path, ['rev-parse', '--short', 'HEAD']) };
  } catch (e) {
    return { ok: false, reason: 'git', count, error: gitError(e) };
  }
}

const isUnder = (p: string, root: string) => {
  const r = relative(root, p);
  return r !== '' && !r.startsWith('..') && !isAbsolute(r);
};

/**
 * 폴더를 통째로 지우되, root 바깥의 파일은 하나도 지우지 않는다.
 *  - lstat으로만 훑는다: symlink·junction은 링크만 끊고 안으로 들어가지 않는다
 *  - 링크로 보이지 않는 reparse point라도 실제 위치(realpath)가 root 밖이면 그 항목만 떼어 낸다
 * git worktree remove는 Windows(2.45 확인)에서 junction을 따라 들어가 바깥 폴더의 실제 파일을 지운다 —
 * 공유용 node_modules junction이 본 저장소의 node-pty·@xterm을 지운 사고(11-24). 그래서 지우기는 git에 맡기지 않는다.
 */
export function safeRemoveDir(root: string): void {
  const realRoot = realpathSync(root);
  const detach = (p: string) => { try { unlinkSync(p); } catch { rmdirSync(p); } }; // rmdir은 reparse point 자체만 지운다
  const removeFile = (p: string) => {
    try { unlinkSync(p); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES') throw e;
      chmodSync(p, 0o666); unlinkSync(p); // 읽기 전용 파일
    }
  };
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) detach(p);
      else if (st.isDirectory()) {
        let real: string | null = null;
        try { real = realpathSync(p); } catch { /* 따라갈 수 없다 → 바깥으로 본다 */ }
        if (!real || !isUnder(real, realRoot)) { detach(p); continue; }
        walk(p);
        rmdirSync(p);
      } else removeFile(p);
    }
  };
  walk(root);
  rmdirSync(root);
}

/** git worktree list --porcelain 전체: [{ path, main, locked }] (첫 항목이 본 저장소) */
function registeredWorktrees(repo: string): { path: string; main: boolean; locked: boolean }[] {
  const out: { path: string; main: boolean; locked: boolean }[] = [];
  let cur: { path: string; main: boolean; locked: boolean } | null = null;
  for (const l of git(repo, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (l.startsWith('worktree ')) out.push(cur = { path: resolve(l.slice(9)), main: out.length === 0, locked: false });
    else if (cur && (l === 'locked' || l.startsWith('locked '))) cur.locked = true;
  }
  return out;
}

/**
 * worktree 폴더와 브랜치를 지운다. 병합되지 않은 커밋이 있는 브랜치는 force가 아니면 남긴다 (git branch -d)
 * 판단은 git에, 지우기는 safeRemoveDir에: 링크가 가리키는 바깥 폴더는 절대 지우지 않는다.
 *  - 이 저장소에 등록된 동료 worktree가 아니면(본 저장소 포함) 지우지 않는다
 *  - force가 아니면 git worktree remove와 같은 조건(잠김, 커밋 안 된 변경·추적 안 된 파일)에서 지우지 않는다
 *  - 모든 확인은 지우기 전에 끝난다. 지우다 잠긴 파일에 걸려 멈추면 다시 부를 때 이어서 지운다
 * → { removed, branchDeleted, error }
 */
export function removeWorktree(wt: Worktree, { force = false }: { force?: boolean } = {}): { removed: boolean; branchDeleted: boolean; error: string | null } {
  const res: { removed: boolean; branchDeleted: boolean; error: string | null } = { removed: false, branchDeleted: false, error: null };
  try {
    if (existsSync(wt.path)) {
      const entry = registeredWorktrees(wt.repo).find((w) => samePath(w.path, wt.path));
      if (!entry || entry.main) { res.error = `not a linked worktree of ${wt.repo}: ${wt.path}`; return res; }
      if (entry.locked && !force) { res.error = `worktree is locked: ${wt.path}`; return res; }
      // .git이 없으면 앞선 지우기가 도중에 멈춘 것 → 확인은 이미 했으니 이어서 지운다
      if (!force && existsSync(join(wt.path, '.git')) && lines(git(wt.path, ['status', '--porcelain'])).length) {
        res.error = `'${wt.path}' contains modified or untracked files, use --force to delete it`;
        return res;
      }
      safeRemoveDir(wt.path);
    }
    tryGit(wt.repo, ['worktree', 'prune']);
    res.removed = !existsSync(wt.path);
  } catch (e) {
    res.error = gitError(e);
    return res;
  }
  if (branchExists(wt.repo, wt.branch)) {
    try { git(wt.repo, ['branch', force ? '-D' : '-d', wt.branch]); res.branchDeleted = true; } catch (e) { res.error = gitError(e); }
  } else res.branchDeleted = true;
  return res;
}
