// 방 작업 방식(결과 합치기): server/integration.js · board-api integrate 도구·배정 게이트 · rooms 저장 · 게시판 프롬프트
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { validateIntegration, integrationOf, handoffText, syncText, runIntegration, defaultRunVerify } from '../server/integration.js';
import { createWorktree, containsBranch } from '../server/worktree.js';
import { createBoardApi } from '../server/board-api.js';
import { boardPrompt } from '../server/board-prompt.js';
import { createRoomStore } from '../server/rooms.js';
import { newBudget } from '../server/quest-plan.js';
import { t } from '../public/i18n.js';
import type { IntegrationResult, IntegrationView, IntegAgent, RunIntegrationOpts, VerifyResult, QuestSub } from '../server/integration.js';
import type { Worktree } from '../server/worktree.js';

const ko = (k: string, p?: Record<string, unknown>) => t(k, p, 'ko');
const errKey = (r: unknown) => (r as { error?: { k?: string } } | null)?.error?.k;
// 결과 필드를 ok 여부와 상관없이 읽는다(테스트는 값만 비교)
type Flat = { ok: boolean; reason?: string; ahead?: number; behind?: number; output?: string; already?: true };
const runInteg = (o: RunIntegrationOpts) => runIntegration(o) as Promise<IntegrationResult & Flat>;
// 테스트용 가짜 검증: 필요한 필드만 채운다
const verified = (v: Partial<VerifyResult>) => v as VerifyResult;
// rooms.js는 아직 JS(반환 타입이 error | room 합집합으로 추론됨) → 테스트가 읽는 필드만
// 성공한 결과 (rooms 이력은 방을 만들면 항상 있다)
type RoomUpd = Partial<RoomUpdate> & { room: Room & { history: HistoryEntry[] } };
import type { Room, RoomUpdate, HistoryEntry } from '../server/rooms.js';

// ───────── 설정값 검사 ─────────
test('validateIntegration: none·null은 저장하지 않고, git은 브랜치·검증 명령을 검사한다', () => {
  assert.deepEqual(validateIntegration(null), { integration: null });
  assert.deepEqual(validateIntegration({ mode: 'none', branch: 'x' }), { integration: null });
  assert.deepEqual(validateIntegration({ mode: 'git' }), { integration: { mode: 'git', branch: null, verify: null } });
  assert.deepEqual(validateIntegration({ mode: 'git', branch: ' convert_go ', verify: ' go test ./... ' }), { integration: { mode: 'git', branch: 'convert_go', verify: 'go test ./...' } });
  assert.deepEqual(validateIntegration({ mode: 'git', branch: 'feat/map' }).integration!.branch, 'feat/map');
  assert.equal(errKey(validateIntegration({ mode: 'svn' })), 'room.err.integInvalid');
  assert.equal(errKey(validateIntegration('git')), 'room.err.integInvalid');
  for (const bad of ['-x', 'a b', 'a..b', 'a/', 'x.lock', 'a~1', 'a:b']) assert.equal(errKey(validateIntegration({ mode: 'git', branch: bad })), 'room.err.integBranch', bad);
  assert.equal(errKey(validateIntegration({ mode: 'git', branch: 'jimusho/dev1-aaaa' })), 'room.err.integPeerBranch');
  assert.equal(errKey(validateIntegration({ mode: 'git', verify: 'npm test\nrm -rf /' })), 'room.err.integVerify');
  assert.equal(errKey(validateIntegration({ mode: 'git', verify: 'x'.repeat(501) })), 'room.err.integVerify');
  assert.deepEqual(integrationOf({ integration: { mode: 'weird' } }), { mode: 'none', branch: null, verify: null });
  assert.deepEqual(integrationOf(null), { mode: 'none', branch: null, verify: null });
});

test('rooms.update: integration 저장·해제·이력, 로비는 거부', () => {
  const s = createRoomStore(null);
  const r = (s.create('개발') as RoomUpd).room;
  const a = s.update(r.id, { integration: { mode: 'git', branch: 'main', verify: 'npm test' } }) as RoomUpd;
  assert.equal(a.integrationChanged, true);
  assert.deepEqual(a.room.integration, { mode: 'git', branch: 'main', verify: 'npm test' });
  assert.equal((s.update(r.id, { integration: { mode: 'git', branch: 'main', verify: 'npm test' } }) as RoomUpd).integrationChanged, false, '같은 값이면 바뀌지 않음');
  const off = s.update(r.id, { integration: { mode: 'none' } }) as RoomUpd;
  assert.equal(off.integrationChanged, true);
  assert.equal('integration' in off.room, false, 'none이면 필드를 지운다');
  const hist = off.room.history.filter((h) => h.kind === 'integration');
  assert.deepEqual(hist.map((h) => [h.before, h.after]), [['none', 'git'], ['git', 'none']]);
  assert.equal(errKey(s.update(r.id, { integration: { mode: 'git', branch: 'jimusho/x' } })), 'room.err.integPeerBranch');
  assert.equal(errKey(s.update('lobby', { integration: { mode: 'git' } })), 'room.err.integLobby');
  assert.equal((s.update('lobby', { name: '홀' }) as RoomUpd).integrationChanged, false, '다른 필드만 바꾸면 그대로');
});

// ───────── 게시판 프롬프트 ─────────
test('boardPrompt: git 통합 방에만 통합 절이 붙는다 (다른 방은 기존 프롬프트 그대로)', () => {
  const plain = boardPrompt({ id: 'r', name: '글쓰기' }, ko);
  assert.equal(plain, ko('qb.boardPrompt.text', { room: '글쓰기' }));
  assert.ok(!plain.includes('integrate'));
  const git = boardPrompt({ id: 'r', name: '개발', integration: { mode: 'git', branch: 'convert_go', verify: 'go test ./...' } }, ko);
  assert.ok(git.startsWith(plain.replace('글쓰기', '개발')));
  assert.match(git, /`convert_go`/);
  assert.match(git, /go test \.\/\.\.\./);
  assert.match(git, /integrate\(questId, subId, rev\)/);
  const auto = boardPrompt({ id: 'r', name: '개발', integration: { mode: 'git' } }, ko);
  assert.ok(auto.includes(ko('qb.boardPrompt.gitTargetBase')) && auto.includes(ko('qb.boardPrompt.gitNoVerify')));
});

// ───────── 배정 글에 붙는 인계·작업 규칙 ─────────
const item = (key: string, extra: Record<string, unknown> = {}) => ({ key, title: `T ${key}`, text: '', assignee: null, deps: [], ...extra });
const quest = (over: Record<string, unknown> = {}) => ({
  id: 'q1', roomId: 'r_a', title: 'Q', status: 'in_progress', round: 1, participants: ['a', 'b'], rev: 3, bodyRev: 0,
  plan: { items: [item('k1', { assignee: 'a' }), item('k2', { assignee: 'b', deps: ['k1'] }), item('k3', { assignee: 'b' })] },
  subs: [] as QuestSub[], budget: newBudget(1), ...over,
});

test('handoffText: deps 항목의 같은 차수 마지막 보고 요약·파일·브랜치를 붙이고, 없으면 빈 문자열', () => {
  const q = quest({ subs: [
    { id: 's0', planKey: 'k1', round: 1, agentId: 'a', status: 'failed', summary: '실패', endedAt: 1 },
    { id: 's1', planKey: 'k1', round: 1, agentId: 'a', status: 'reported', summary: '파서 완료\n테스트 12개', files: ['a.go', 'b.go'], branch: 'jimusho/a-1', endedAt: 2 },
    { id: 's2', planKey: 'k2', round: 1, agentId: 'b', status: 'queued' },
  ] });
  const text = handoffText(q, q.subs[2], { nameOf: (id) => ({ a: '정찰' } as Record<string, string>)[id!], t: ko });
  assert.match(text, /앞 단계 결과/);
  assert.match(text, /k1 · T k1 · 담당 정찰/);
  assert.match(text, /파서 완료 테스트 12개/, '줄바꿈은 공백으로');
  assert.match(text, /a\.go, b\.go/);
  assert.match(text, /jimusho\/a-1/);
  assert.ok(!text.includes('실패'), '실패한 sub는 인계하지 않는다');
  assert.equal(handoffText(q, { id: 's9', planKey: 'k3', round: 1 }, { t: ko }), '', 'deps 없음');
  const otherRound = quest({ round: 2, subs: [{ ...q.subs[1], round: 1 }] });
  assert.equal(handoffText(otherRound, { id: 's3', planKey: 'k2', round: 2 }, { t: ko }), '', '지난 차수 보고는 인계하지 않는다');
});

test('syncText: none이면 없음, worktree 동료는 통합 브랜치 merge 규칙, worktree 없는 동료는 직접 작업 규칙', () => {
  const none = { mode: 'none' } as IntegrationView;
  const git: IntegrationView = { mode: 'git', branch: null, verify: 'npm test' };
  const wtAgent = { worktree: { branch: 'jimusho/dev1-aaaa', repo: '/r', path: '/w' } } as IntegAgent;
  assert.equal(syncText({ integration: none, agent: wtAgent, target: 'main', t: ko }), '');
  const s = syncText({ integration: git, agent: wtAgent, target: 'main', t: ko });
  assert.match(s, /git merge main/);
  assert.match(s, /`npm test`/);
  assert.match(s, /jimusho\/dev1-aaaa/);
  assert.match(s, /다른 동료의 브랜치/);
  assert.ok(!syncText({ integration: { ...git, verify: null }, agent: wtAgent, target: 'main', t: ko }).includes('검증 명령'));
  assert.match(syncText({ integration: git, agent: { name: 'qa' } as IntegAgent, target: 'main', t: ko }), /통합 브랜치\(main\)/);
});

// ───────── 실제 git으로 runIntegration ─────────
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
function repoFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'integ-'));
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'base', repo]);
  git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'user.email', 't@t');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'init');
  // 통합 브랜치는 어디에도 체크아웃하지 않는다(본 폴더는 다른 브랜치) → mergeWorktree가 참조만 옮기는 경로도 본다
  git(repo, 'branch', 'integ');
  const wt = createWorktree(repo, 'dev1-aaaa');
  git(wt.path, 'config', 'user.name', 't'); git(wt.path, 'config', 'user.email', 't@t');
  const commit = (cwd: string, file: string, body: string) => { writeFileSync(join(cwd, file), body); git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', file); };
  return { dir, repo, wt, commit, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('runIntegration: 동기화된 동료 브랜치를 검증 뒤 --no-ff로 합치고, 두 번째는 already', async (tt) => {
  const f = repoFixture();
  tt.after(f.done);
  f.commit(f.wt.path, 'b.txt', 'b\n');
  let ran: { cmd: string; cwd: string } | null = null;
  const res = await runInteg({ wt: f.wt, target: 'integ', verify: 'check', message: 'merge dev1', runVerify: async (cmd, cwd) => { ran = { cmd, cwd }; return verified({ ok: true }); } });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.ahead, 1);
  assert.deepEqual(ran, { cmd: 'check', cwd: f.wt.path }, '검증은 동료 worktree에서');
  assert.ok(containsBranch(f.repo, 'integ', f.wt.branch));
  assert.equal(git(f.repo, 'log', '-1', '--format=%s', 'integ'), 'merge dev1');
  assert.equal(git(f.repo, 'rev-list', '--parents', '-1', 'integ').split(' ').length, 3, '병합 커밋(부모 둘)');
  const again = await runInteg({ wt: f.wt, target: 'integ', message: 'x' });
  assert.deepEqual(again, { ok: true, already: true, ahead: 0 });
});

test('runIntegration: dirty · needsSync · verifyFailed · changed · targetMissing이면 합치지 않는다', async (tt) => {
  const f = repoFixture();
  tt.after(f.done);
  const before = () => git(f.repo, 'rev-parse', 'integ');
  f.commit(f.wt.path, 'b.txt', 'b\n');
  const start = before();

  writeFileSync(join(f.wt.path, 'wip.txt'), 'wip');
  assert.equal((await runInteg({ wt: f.wt, target: 'integ' })).reason, 'dirty', '추적 안 되는 파일도 dirty');
  rmSync(join(f.wt.path, 'wip.txt'));

  const fail = await runInteg({ wt: f.wt, target: 'integ', verify: 'x', runVerify: async () => verified({ ok: false, code: 1, output: 'FAIL TestX' }) });
  assert.deepEqual([fail.reason, fail.output], ['verifyFailed', 'FAIL TestX']);

  const moved = await runInteg({ wt: f.wt, target: 'integ', verify: 'x', runVerify: async () => { f.commit(f.wt.path, 'c.txt', 'c'); return verified({ ok: true }); } });
  assert.equal(moved.reason, 'changed', '검증 중 동료 브랜치가 움직였다');
  assert.equal(before(), start);

  // 통합 브랜치가 앞으로 나가면(다른 동료 병합) 동료가 먼저 받아야 한다
  const other = createWorktree(f.repo, 'dev2-bbbb');
  git(other.path, 'config', 'user.name', 't'); git(other.path, 'config', 'user.email', 't@t');
  git(other.path, 'reset', '-q', '--hard', 'integ');
  f.commit(other.path, 'd.txt', 'd');
  assert.equal((await runInteg({ wt: other, target: 'integ' })).ok, true);
  const stale = await runInteg({ wt: f.wt, target: 'integ' });
  assert.deepEqual([stale.reason, stale.behind], ['needsSync', 2], '병합 커밋 + dev2 커밋');
  git(f.wt.path, 'merge', '-q', '--no-edit', 'integ');
  assert.equal((await runInteg({ wt: f.wt, target: 'integ' })).ok, true, '받은 뒤에는 합쳐진다');

  assert.equal((await runInteg({ wt: f.wt, target: 'nope' })).reason, 'targetMissing');
});

test('runIntegration: 통합 브랜치가 체크아웃된 폴더에서는 그 폴더에서 merge한다 (추적 파일이 dirty면 targetDirty)', async (tt) => {
  const f = repoFixture();
  tt.after(f.done);
  git(f.repo, 'checkout', '-q', 'integ');
  git(f.wt.path, 'merge', '-q', '--no-edit', 'integ');
  f.commit(f.wt.path, 'b.txt', 'b\n');
  writeFileSync(join(f.repo, 'a.txt'), 'changed\n');
  assert.equal((await runInteg({ wt: f.wt, target: 'integ' })).reason, 'targetDirty');
  git(f.repo, 'checkout', '--', 'a.txt');
  const ok = await runInteg({ wt: f.wt, target: 'integ' });
  assert.equal(ok.ok, true);
  assert.equal(git(f.repo, 'status', '--porcelain'), '');
  assert.equal(git(f.repo, 'show', 'HEAD:b.txt'), 'b');
});

test('defaultRunVerify: 종료 코드와 출력 끝부분을 돌려준다', async () => {
  const okRun = await defaultRunVerify('node -e "console.log(42)"', process.cwd(), 20_000);
  assert.equal(okRun.ok, true);
  assert.match(okRun.output, /42/);
  const bad = await defaultRunVerify('node -e "process.exit(3)"', process.cwd(), 20_000);
  assert.deepEqual([bad.ok, bad.code], [false, 3]);
  const slow = await defaultRunVerify('node -e "setTimeout(()=>{},1500)"', process.cwd(), 200);
  assert.deepEqual([slow.ok, slow.timedOut], [false, true]);
});

// ───────── board-api integrate 도구 · 배정 게이트 ─────────
type Q = ReturnType<typeof quest>;
type Fn = (x: never) => unknown;
function apiSetup({ q = quest(), integrate = null, assignGate = null }: { q?: Q; integrate?: Fn | null; assignGate?: Fn | null } = {}) {
  const qs = new Map([[q.id, structuredClone(q)]]);
  const created: unknown[] = [];
  const store = {
    get: (id: string) => qs.get(id) ?? null,
    byRoom: () => [...qs.values()],
    activeByRoom: () => [...qs.values()],
    publicQuest: (x: unknown) => x,
    createSub(id: string, opts: unknown) { created.push(opts); const x = qs.get(id)!; x.rev += 1; return { ok: true, quest: x, subId: 's_new', events: [], effects: [] }; },
  };
  const boards = { authenticate: (s: string) => (s === 'sec' ? 'r_a' : null), inflight: () => ({ batchId: 'b' }), noteCall() {}, onHello() {}, humanOnly: () => false };
  // board-api.js는 아직 JS(기본값으로 추론된 좁은 옵션 타입) → 가짜 store·boards를 그대로 넘긴다
  const api = createBoardApi({ store, boards, settings: () => ({ budget: {} }), integrate, assignGate } as never);
  return { call: (tool: string, args: Record<string, unknown>) => api.handle({ secret: 'sec', tool, args } as never) as { body: Record<string, any> }, created };
}
const code = (r: { body: Record<string, any> }) => (r.body.ok ? null : r.body.error.code);

test('integrate 도구: 보고된 sub만, 작업 방식이 없으면 integrationOff, 성공하면 started와 rev 그대로', () => {
  const q = quest({ subs: [{ id: 's1', planKey: 'k1', round: 1, agentId: 'a', status: 'reported' }, { id: 's2', planKey: 'k3', round: 1, agentId: 'b', status: 'queued' }] });
  const off = apiSetup({ q });
  assert.equal(code(off.call('integrate', { questId: 'q1', subId: 's1', rev: 3 })), 'integrationOff');
  const seen: string[] = [];
  const on = apiSetup({ q, integrate: (x: { sub: { id: string } }) => { seen.push(x.sub.id); return x.sub.id === 's1' ? { ok: true, result: { started: true, target: 'main' } } : { ok: false, error: 'noWorktree' }; } });
  assert.equal(code(on.call('integrate', { questId: 'q1', subId: 's2', rev: 3 })), 'subNotReported');
  assert.equal(code(on.call('integrate', { questId: 'q1', subId: 'zz', rev: 3 })), 'noSuchSub');
  assert.equal(code(on.call('integrate', { questId: 'q1', subId: 's1', rev: 2 })), 'staleRev');
  assert.equal(code(on.call('integrate', { questId: 'q1', rev: 3 })), 'badArgs');
  const r = on.call('integrate', { questId: 'q1', subId: 's1', rev: 3 });
  assert.deepEqual(r.body.result.started && [r.body.result.target, r.body.result.rev], ['main', 3]);
  assert.deepEqual(seen, ['s1']);
  const busy = apiSetup({ q, integrate: () => ({ ok: false, error: { code: 'integrationBusy', detail: 's0' } }) });
  const b = busy.call('integrate', { questId: 'q1', subId: 's1', rev: 3 });
  assert.deepEqual([b.body.error.code, b.body.error.detail], ['integrationBusy', 's0']);
  assert.match(b.body.error.message, /another integration/);
});

test('assign 게이트: 앞 항목이 통합되지 않았으면 depsNotIntegrated, 게이트가 없거나 통과하면 그대로 배정', () => {
  const q = quest({ subs: [{ id: 's1', planKey: 'k1', round: 1, agentId: 'a', status: 'reported' }] });
  const args = { questId: 'q1', planKey: 'k2', bodyRev: 0, rev: 3 };
  const gated = apiSetup({ q, assignGate: ({ planKey }: { planKey: string }) => (planKey === 'k2' ? { ok: false, keys: ['k1'] } : { ok: true }) });
  const r = gated.call('assign', args);
  assert.deepEqual([code(r), r.body.error.detail], ['depsNotIntegrated', ['k1']]);
  assert.equal(gated.created.length, 0);
  assert.equal(code(gated.call('assign', { ...args, planKey: 'k3' })), null, '다른 항목은 통과');
  assert.equal(code(apiSetup({ q }).call('assign', args)), null, '게이트 없음(none 방) = 기존 동작');
});

// ───────── createIntegrator: index.js 연결부 (가짜 방·동료 + 실제 git) ─────────
test('createIntegrator: 배정 글 덧붙임 · integrate(성공·바쁨·실패) · 합친 뒤 배정 게이트 · 기록 파일', async (tt) => {
  const { createIntegrator } = await import('../server/integration.js');
  const { readFileSync, existsSync } = await import('node:fs');
  const f = repoFixture();
  tt.after(f.done);
  git(f.wt.path, 'merge', '-q', '--no-edit', 'integ');
  const rooms: Record<string, { id: string; integration?: unknown }> = { r_g: { id: 'r_g', integration: { mode: 'git', branch: 'integ', verify: 'v' } }, r_n: { id: 'r_n' } };
  const agents: Record<string, IntegAgent> = { a: { id: 'a', name: 'Ann', worktree: f.wt }, b: { id: 'b', name: 'Bo', worktree: null } };
  const events: Record<string, any>[] = [], logs: unknown[][] = [];
  let verifyCalls = 0;
  let release!: () => void;
  const gateP = new Promise<void>((r) => { release = r; });
  const file = join(f.dir, 'data', 'integrations.json');
  const ig = createIntegrator({
    roomOf: (id) => rooms[id!], agentOf: (id) => agents[id!], t: ko, file,
    log: (...x) => logs.push(x), enqueue: (roomId, ev) => events.push({ roomId, ...ev }),
    run: (opts) => runIntegration({ ...opts, runVerify: async () => { verifyCalls++; await gateP; return verified({ ok: true }); } }),
  });
  const q = quest({ roomId: 'r_g', subs: [
    { id: 's1', planKey: 'k1', round: 1, agentId: 'a', status: 'reported', summary: '파서 끝', endedAt: 5 },
    { id: 's2', planKey: 'k2', round: 1, agentId: 'b', status: 'queued' },
  ] });

  // 배정 글: git 방 = 인계 + 작업 규칙, none 방 = 인계만
  const extraG = ig.dispatchExtra(agents.b, q, 's2');
  assert.match(extraG, /^\n\n\[앞 단계 결과/);
  assert.match(extraG, /파서 끝/);
  assert.match(extraG, /통합 브랜치\(integ\)/, 'worktree 없는 동료 = 직접 작업 규칙');
  assert.match(ig.dispatchExtra(agents.a, q, 's1'), /git merge integ/);
  const extraN = ig.dispatchExtra(agents.b, { ...q, roomId: 'r_n' }, 's2');
  assert.ok(extraN.includes('파서 끝') && !extraN.includes('작업 규칙'), 'none 방은 인계만');
  assert.equal(ig.dispatchExtra(agents.a, q, 'nope'), '');

  // 합치기 전: k2(deps k1) 배정은 막힌다. k1 결과가 아직 통합 브랜치에 없다
  f.commit(f.wt.path, 'b.txt', 'b');
  assert.deepEqual(ig.assignGate({ roomId: 'r_g', quest: q, planKey: 'k2' }), { ok: false, keys: ['k1'] });
  assert.deepEqual(ig.assignGate({ roomId: 'r_g', quest: q, planKey: 'k3' }), { ok: true });
  assert.deepEqual(ig.assignGate({ roomId: 'r_n', quest: { ...q, roomId: 'r_n' }, planKey: 'k2' }), { ok: true }, 'none 방 = 게이트 없음');

  // integrate: 거부 사유들
  assert.equal(ig.integrate({ roomId: 'r_n', quest: q, sub: q.subs[0] }).error, 'integrationOff');
  assert.equal(ig.integrate({ roomId: 'r_g', quest: q, sub: { ...q.subs[0]!, agentId: 'b' } }).error, 'noWorktree');
  assert.equal(ig.integrate({ roomId: 'r_g', quest: q, sub: { ...q.subs[0]!, agentId: 'zz' } }).error, 'noSuchAgent');
  // 성공: 검증 중에는 같은 방 두 번째 요청이 busy
  const r = ig.integrate({ roomId: 'r_g', quest: q, sub: q.subs[0] });
  assert.deepEqual(r, { ok: true, result: { started: true, branch: f.wt.branch, target: 'integ', verify: 'v' } });
  await new Promise((res) => setTimeout(res, 50));
  assert.equal((ig.integrate({ roomId: 'r_g', quest: q, sub: q.subs[0] }).error as { code: string }).code, 'integrationBusy');
  release();
  await ig.idle();
  assert.equal(verifyCalls, 1);
  assert.ok(containsBranch(f.repo, 'integ', f.wt.branch));
  assert.equal(events.at(-1)!.type, 'integration.merged');
  assert.deepEqual([events.at(-1)!.roomId, events.at(-1)!.questId, events.at(-1)!.subId, events.at(-1)!.data.planKey], ['r_g', 'q1', 's1', 'k1']);
  assert.match(events.at(-1)!.data.text, /병합 완료/);
  assert.deepEqual(logs.map((l) => (l[2] as { k: string }).k), ['log.integStart', 'log.integMerged']);
  assert.equal(ig.isIntegrated('s1'), true);
  assert.ok(existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).s1.target === 'integ', '기록 파일');
  // 동료가 이어서 커밋해도(브랜치가 앞으로 나감) 기록이 있으므로 게이트는 열린 채
  f.commit(f.wt.path, 'later.txt', 'later');
  assert.deepEqual(ig.assignGate({ roomId: 'r_g', quest: q, planKey: 'k2' }), { ok: true });
  // 다시 만든 integrator는 파일에서 기록을 읽는다
  const ig2 = createIntegrator({ roomOf: (id) => rooms[id!], agentOf: (id) => agents[id!], t: ko, file });
  assert.equal(ig2.isIntegrated('s1'), true);

  // 실패: 커밋 안 된 변경 → integration.failed(dirty) + 안내 문구
  writeFileSync(join(f.wt.path, 'wip.txt'), 'x');
  const q2 = quest({ id: 'q2', roomId: 'r_g', subs: [{ id: 's9', planKey: 'k1', round: 1, agentId: 'a', status: 'reported', endedAt: 9 }] });
  assert.equal(ig2.integrate({ roomId: 'r_g', quest: q2, sub: q2.subs[0] }).ok, true);
  await ig2.idle();
  assert.equal(ig2.isIntegrated('s9'), false);
  assert.deepEqual(ig2.assignGate({ roomId: 'r_g', quest: q2, planKey: 'k2' }), { ok: false, keys: ['k1'] });
  rmSync(join(f.wt.path, 'wip.txt'));
  // 사람이 [병합] 버튼으로 직접 합쳤으면(기록 없음) 브랜치 포함 여부로 통과
  git(f.repo, 'branch', '-f', 'integ', f.wt.branch);
  assert.deepEqual(ig2.assignGate({ roomId: 'r_g', quest: q2, planKey: 'k2' }), { ok: true });
});

test('createIntegrator: 실패 이벤트 문구에 다음 할 일이 들어간다 (dirty)', async (tt) => {
  const { createIntegrator } = await import('../server/integration.js');
  const f = repoFixture();
  tt.after(f.done);
  const events: Record<string, any>[] = [];
  const ig = createIntegrator({ roomOf: () => ({ integration: { mode: 'git', branch: 'integ' } }), agentOf: () => ({ id: 'a', name: 'Ann', worktree: f.wt }), t: ko, enqueue: (_r, ev) => events.push(ev) });
  f.commit(f.wt.path, 'b.txt', 'b');
  writeFileSync(join(f.wt.path, 'wip.txt'), 'x');
  const q = quest({ subs: [{ id: 's1', planKey: 'k1', round: 1, agentId: 'a', status: 'reported' }] });
  ig.integrate({ roomId: 'r', quest: q, sub: q.subs[0] });
  await ig.idle();
  assert.deepEqual([events[0].type, events[0].data.reason], ['integration.failed', 'dirty']);
  assert.match(events[0].data.text, /커밋하게 한 뒤 다시 integrate/);
});
