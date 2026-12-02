// 작업 전 동기화 (server/index.js syncBeforeOrder → worktree.js syncWorktree)
//  worktree 동료가 다음 의뢰를 받기 직전에 서버가 기준 브랜치의 새 커밋을 그 브랜치에 받아 두고, 의뢰 끝에 한 줄 알림을 붙인다
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './helpers/server-harness.js';
import { argAfter as arg } from './helpers/server-harness.js';
import { syncWorktree } from '../server/worktree.js';

const T = { timeout: 120000 };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const pasteText = (buf) => {
  const s = buf.toString('utf8');
  const a = s.indexOf('\x1b[200~'), b = s.lastIndexOf('\x1b[201~');
  return a < 0 || b < a ? null : s.slice(a + 6, b);
};
function repo(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jimusho-sync-')));
  t.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* Windows 잠김 */ } });
  const dir = join(root, 'proj');
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  for (const [k, v] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, file, text, msg) => { writeFileSync(join(dir, file), text); git(dir, 'add', '.'); git(dir, 'commit', '-qm', msg); };

test('worktree 동료: 의뢰 직전에 기준 브랜치의 새 커밋을 받고 알림을 붙인다. 새 커밋이 없으면 의뢰는 그대로', T, async (t) => {
  const dir = repo(t);
  const h = await startServer({});
  try {
    const a = await h.hire({ name: '싱크', cwd: dir, worktree: true });
    const wtPath = a.cwd;
    assert.notEqual(wtPath.toLowerCase(), dir.toLowerCase(), 'worktree 폴더에서 일한다');
    await h.postHook(a.id, { hook_event_name: 'SessionStart', session_id: arg(a.run.argv, '--session-id') ?? arg(a.run.argv, '--resume'), source: 'startup' });

    const order = async (text, requestId) => {
      const from = (await h.fakeInput(a.id)).length;
      h.send({ type: 'order', id: a.id, text, requestId });
      const buf = await h.waitInput(a.id, (_b, str) => str.endsWith('\x1b[201~\r'), { from });
      return pasteText(buf.subarray(0));
    };

    // 1) 새 커밋 없음 → 의뢰 그대로
    assert.equal(await order('첫 의뢰', 'r1'), '첫 의뢰');
    await h.postHook(a.id, { hook_event_name: 'Stop' });

    // 2) 다른 동료의 작업이 main에 합쳐졌다 → 다음 의뢰 전에 받는다
    commit(dir, 'b.txt', 'from teammate\n', 'teammate merged');
    const got = await order('둘째 의뢰', 'r2');
    assert.ok(got.startsWith('둘째 의뢰\n\n[서버 알림]'), got);
    assert.match(got, /main의 새 커밋 1개/);
    assert.ok(existsSync(join(wtPath, 'b.txt')), 'worktree에 받은 파일이 있다');
    assert.equal(git(wtPath, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'main'), '자기 커밋이 없으면 fast-forward');
    await h.postHook(a.id, { hook_event_name: 'Stop' });

    // 3) 충돌이 예상되면 합치지 않고 이유를 알린다
    commit(wtPath, 'a.txt', 'mine\n', 'mine');
    commit(dir, 'a.txt', 'theirs\n', 'theirs');
    const head = git(wtPath, 'rev-parse', 'HEAD');
    const c = await order('셋째 의뢰', 'r3');
    assert.ok(c.startsWith('셋째 의뢰\n\n[서버 알림 — 먼저 할 일]'), c);
    assert.match(c, /충돌해 서버가 합치지 않았습니다\(충돌 파일: a\.txt\)/);
    assert.match(c, /시작하기 전에 먼저 git merge main으로 합치고/, '충돌 해결과 병합은 에이전트에게 맡긴다');
    assert.equal(git(wtPath, 'rev-parse', 'HEAD'), head, '동료 브랜치는 그대로');
    assert.equal(git(wtPath, 'status', '--porcelain'), '');
  } finally { await h.close(); }
});

test('syncWorktree는 동료 worktree 밖(본 저장소)을 건드리지 않는다', (t) => {
  const dir = repo(t);
  const before = git(dir, 'rev-parse', 'main');
  assert.equal(syncWorktree({ path: dir, repo: dir, branch: 'main' }, 'main').ok, false);
  assert.equal(git(dir, 'rev-parse', 'main'), before);
});
