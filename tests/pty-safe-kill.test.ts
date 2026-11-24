// node-pty Windows 퇴근 kill이 확인되지 않은 PID(재사용됐을 수 있음)를 죽이지 않게 하는 패치 (server/pty-safe-kill.js)
//  원인(dev4, G3-B1): node-pty 1.1.0 kill()은 콘솔 목록 agent가 AttachConsole에 실패하면 5초 뒤 이미 죽은 innerPid에
//  process.kill을 보낸다 → 그 PID를 재사용한 무관한 프로세스가 종료 코드 1로 죽는다
//  보완(PM 11-20): 목록을 못 받았는데 이 pty의 프로세스가 아직 안 끝났으면 원래 대비책대로 innerPid를 정리한다
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { patchPtyKill, KNOWN_VERSIONS, type PatchOptions, type PtyAgentModule, type ForkFn } from '../server/pty-safe-kill.js';
import type { IPty } from 'node-pty';

const V = KNOWN_VERSIONS[0];
const AGENT_PID = 7777;
// 가짜 node-pty 모듈과 가짜 fork: agent가 어떻게 끝나는지 고를 수 있다
type FakeAgent = EventEmitter & { pid: number; kill: () => void; killed?: boolean; stdout: { resume(): void }; stderr: { resume(): void } };
type FakePty = { _innerPid: number; _exitCode?: number; _getConsoleProcessList(): Promise<number[]>; _$onProcessExit(code: number): void };
type FakeProto = { _getConsoleProcessList?: unknown; kill?: unknown; _$onProcessExit?: unknown };
function fakes(behave: (agent: FakeAgent) => void) {
  const original = function (this: FakePty) { return Promise.resolve([this._innerPid]); };
  const mod: { WindowsPtyAgent: { prototype: FakeProto } } = { WindowsPtyAgent: function () {} as unknown as { prototype: FakeProto } };
  Object.assign(mod.WindowsPtyAgent.prototype, { _getConsoleProcessList: original, kill() {}, _$onProcessExit(this: FakePty, code: number) { this._exitCode = code; } });
  const forks: { path: string; args: string[]; opts: { silent: boolean }; agent: FakeAgent }[] = [];
  const fork = (path: string, args: string[], opts: { silent: boolean }) => {
    const agent = new EventEmitter() as FakeAgent;
    agent.pid = AGENT_PID;
    agent.kill = () => { agent.killed = true; };
    agent.stdout = { resume() {} };
    agent.stderr = { resume() {} };
    forks.push({ path, args, opts, agent });
    setImmediate(() => behave(agent));
    return agent;
  };
  return { mod, fork, forks, original };
}
// 한 pty의 WindowsPtyAgent 흉내. exited면 이미 종료 콜백을 받은 상태(_exitCode)
const ptyAgent = (mod: { WindowsPtyAgent: { prototype: FakeProto } }, { innerPid = 4242, exited = false } = {}): FakePty => {
  const a = Object.create(mod.WindowsPtyAgent.prototype) as FakePty;
  a._innerPid = innerPid;
  if (exited) a._exitCode = 0;
  return a;
};
// 가짜 모듈·fork는 node-pty 비공개 구조와 ChildProcess의 쓰는 부분만 흉내 낸다
const asMod = (mod: unknown) => mod as PtyAgentModule;
const asFork = (fork: unknown) => fork as ForkFn;
const patch = (f: ReturnType<typeof fakes>, over: PatchOptions = {}) => patchPtyKill({ platform: 'win32', mod: asMod(f.mod), agentPath: 'agent.js', version: V, fork: asFork(f.fork), timeoutMs: 300, ...over });
const timed = async <T>(p: Promise<T>) => { const t = Date.now(); const v = await p; return { v, ms: Date.now() - t }; };

test('Windows가 아니면 아무것도 바꾸지 않는다 (경고도 필요 없음)', () => {
  const f = fakes(() => {});
  assert.deepEqual(patchPtyKill({ platform: 'linux', mod: asMod(f.mod), agentPath: 'x', version: V, fork: asFork(f.fork) }), { applied: false, reason: 'platform' });
  assert.equal(f.mod.WindowsPtyAgent.prototype._getConsoleProcessList, f.original);
});

test('확인한 버전이 아니거나 구조(종료 표시 _$onProcessExit 포함)가 다르면 감싸지 않고 이유를 돌려준다', () => {
  const f = fakes(() => {});
  assert.deepEqual(patch(f, { version: '1.2.0' }), { applied: false, reason: 'version', version: '1.2.0' });
  assert.equal(f.mod.WindowsPtyAgent.prototype._getConsoleProcessList, f.original);
  assert.deepEqual(patch(f, { mod: {} }), { applied: false, reason: 'shape', version: V });
  const g = fakes(() => {});
  delete g.mod.WindowsPtyAgent.prototype._$onProcessExit;
  assert.deepEqual(patch(g), { applied: false, reason: 'shape', version: V });
});

test('agent가 목록을 보내면 그 목록에서 agent 자신의 PID만 빼고 그대로', async () => {
  const f = fakes((agent: FakeAgent) => { agent.emit('message', { consoleProcessList: [4242, 5151, AGENT_PID] }); agent.emit('exit', 0); });
  assert.deepEqual(patch(f), { applied: true, version: V });
  assert.deepEqual(await ptyAgent(f.mod)._getConsoleProcessList(), [4242, 5151]);
  assert.deepEqual(f.forks[0].args, ['4242']);
  assert.equal(f.forks[0].opts.silent, true, 'agent 출력(AttachConsole failed 스택)은 서버 stderr로 흘리지 않는다');
});

test('평소 퇴근: AttachConsole 실패로 목록 없이 끝나고 이 pty는 이미 끝났다 → 바로 [] (이미 죽은 innerPid를 죽이지 않는다)', async () => {
  const f = fakes((agent: FakeAgent) => agent.emit('exit', 1));
  patch(f, { timeoutMs: 2000 });
  const { v, ms } = await timed(ptyAgent(f.mod, { exited: true })._getConsoleProcessList());
  assert.deepEqual(v, []);
  assert.ok(ms < 1000, `타임아웃까지 기다리지 않는다 (${ms}ms)`);
});

test('목록 없이 끝났는데 아직 안 끝난 pty → 그사이 종료 콜백이 오면 [] (끝난 걸 확인하고 나서는 죽이지 않는다)', async () => {
  const f = fakes((agent: FakeAgent) => agent.emit('exit', 1));
  patch(f, { timeoutMs: 2000 });
  const a = ptyAgent(f.mod);
  setTimeout(() => a._$onProcessExit(0), 250); // node-pty 네이티브 종료 콜백이 조금 늦게 도착
  const { v, ms } = await timed(a._getConsoleProcessList());
  assert.deepEqual(v, []);
  assert.ok(ms < 1000, `종료가 확인되면 바로 끝낸다 (${ms}ms)`);
});

test('콘솔이 닫혀도 안 끝나는 프로세스: 목록도 못 받고 타임아웃까지 안 끝나면 [innerPid] (원래 대비책)', async () => {
  for (const behave of [(agent: FakeAgent) => agent.emit('exit', 1), (agent: FakeAgent) => agent.emit('error', new Error('spawn EPERM')), () => {}]) {
    const f = fakes(behave);
    patch(f, { timeoutMs: 300 });
    const { v, ms } = await timed(ptyAgent(f.mod, { innerPid: 9191 })._getConsoleProcessList());
    assert.deepEqual(v, [9191]);
    assert.ok(ms >= 300, `타임아웃까지 지켜본 뒤 (${ms}ms)`);
  }
  const g = fakes(() => {});
  patch(g, { fork: () => { throw new Error('EMFILE'); }, timeoutMs: 300 });
  assert.deepEqual(await ptyAgent(g.mod, { innerPid: 9191 })._getConsoleProcessList(), [9191], 'fork가 던져도 같은 규칙');
});

test('타임아웃 바로 그때 종료 콜백이 쌓여 있으면 [] (한 번 더 이벤트 루프를 돌린 뒤 판단)', async () => {
  const f = fakes(() => {}); // agent 응답 없음
  patch(f, { timeoutMs: 200 });
  const a = ptyAgent(f.mod);
  setTimeout(() => a._$onProcessExit(0), 205); // 타임아웃 직후 도착
  assert.deepEqual(await a._getConsoleProcessList(), []);
  assert.equal(f.forks[0].agent.killed, true, '멈춘 agent는 정리한다');
});

test('판정은 그 pty 인스턴스 기준 — 다른 pty의 종료와 섞이지 않는다', async () => {
  const f = fakes((agent: FakeAgent) => agent.emit('exit', 1));
  patch(f, { timeoutMs: 300 });
  const alive = ptyAgent(f.mod, { innerPid: 1001 });
  const dead = ptyAgent(f.mod, { innerPid: 1002, exited: true });
  const [a, b] = await Promise.all([alive._getConsoleProcessList(), dead._getConsoleProcessList()]);
  assert.deepEqual(a, [1001]);
  assert.deepEqual(b, []);
});

test('두 번 불러도 한 번만 감싸고, 설정(fork·타임아웃)만 바꾼다', () => {
  const f = fakes(() => {});
  patch(f);
  const once = f.mod.WindowsPtyAgent.prototype._getConsoleProcessList;
  assert.deepEqual(patch(f), { applied: true, version: V });
  assert.equal(f.mod.WindowsPtyAgent.prototype._getConsoleProcessList, once);
});

// 실제 node-pty (Windows에서만)
//  멈춤 방지(PM 11-20): node --test는 파일 프로세스의 이벤트 루프가 비어야 끝난다. 실제 pty가 살아남으면(부하로 실패·시간 초과)
//  node-pty 소켓·워커가 루프를 붙잡아 파일이 끝나지 않는다 → 모든 대기에 상한, 띄운 pty는 테스트마다·파일 끝에 강제 정리
const win = process.platform !== 'win32';
const STUBBORN = "process.on('SIGHUP',()=>{});process.on('SIGINT',()=>{});process.on('SIGBREAK',()=>{});setInterval(()=>{},1000);";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const spawned: IPty[] = [];
// node-pty 비공개 필드: Windows 에이전트(_agent)의 종료 코드
const exitedOf = (p: IPty) => (p as IPty & { _agent?: { _exitCode?: number } })._agent?._exitCode !== undefined;
// onExit를 기다리되 ms 상한. 이미 끝났으면 바로 'exited'
const waitExit = (p: IPty, ms: number): Promise<string> => (exitedOf(p) ? Promise.resolve('exited') : Promise.race([
  new Promise<string>((r) => p.onExit(() => r('exited'))),
  sleep(ms).then(() => (exitedOf(p) ? 'exited' : 'timeout')),
]));
async function spawnPty(args: string[]) {
  const pty = (await import('node-pty')).default;
  const p = pty.spawn(process.execPath, args, { name: 'xterm', cols: 80, rows: 24 });
  spawned.push(p);
  return p;
}
// 진짜 process.kill (watchKills가 잠시 바꿔 끼우기 전 값)
const REAL_KILL = process.kill;
// 아직 안 끝난(_exitCode 비어 있음 = node-pty가 핸들을 쥔 살아 있는 우리 프로세스) pty만 강제 종료하고 상한 안에서 끝남을 기다린다
async function forceEnd(p: IPty) {
  if (exitedOf(p)) return;
  try { REAL_KILL.call(process, p.pid); } catch {}
  await waitExit(p, 5000);
}
async function watchKills(fn: () => Promise<void>) {
  const killed: number[] = [];
  const real = process.kill;
  process.kill = (pid: number, sig?: string | number) => { killed.push(pid); return real.call(process, pid, sig); };
  try { await fn(); } finally { process.kill = real; }
  return killed;
}
test.after(async () => {
  for (const p of spawned) await forceEnd(p);
  // 최후 보루: 결과는 이미 보고됐다. 그래도 무언가 루프를 붙잡으면 3초 뒤 이 파일 프로세스를 끝낸다(unref — 붙잡는 게 없으면 영향 없음)
  setTimeout(() => process.exit(process.exitCode ?? 0), 3000).unref();
});

test('실제 node-pty: 평소 퇴근(이미 끝난 pty kill) 뒤 6초 동안 process.kill 0회', { skip: win, timeout: 30000 }, async () => {
  assert.equal(patchPtyKill().applied, true);
  const p = await spawnPty(['-e', 'process.exit(0)']);
  try {
    assert.equal(await waitExit(p, 10000), 'exited', '바로 끝나는 프로세스');
    const killed = await watchKills(async () => { p.kill(); await sleep(6000); });
    assert.deepEqual(killed, [], `이미 죽은 PID ${p.pid}에 process.kill을 보내지 않는다`);
  } finally {
    await forceEnd(p);
  }
});

test('실제 node-pty: 살아 있는 pty kill()은 지금처럼 그 프로세스를 끝낸다', { skip: win, timeout: 30000 }, async () => {
  assert.equal(patchPtyKill().applied, true);
  const p = await spawnPty(['-e', 'setInterval(() => {}, 1 << 30)']);
  try {
    await sleep(800);
    p.kill();
    assert.equal(await waitExit(p, 10000), 'exited');
  } finally {
    await forceEnd(p);
  }
});

test('실제 node-pty: 콘솔이 닫혀도 안 끝나려는 프로세스도 kill() 뒤 정리된다(목록 경로)', { skip: win, timeout: 30000 }, async () => {
  assert.equal(patchPtyKill().applied, true);
  const p = await spawnPty(['-e', STUBBORN]);
  try {
    await sleep(800);
    let result;
    const killed = await watchKills(async () => { p.kill(); result = await waitExit(p, 12000); });
    assert.equal(result, 'exited', '고아로 남지 않는다');
    // 목록 경로로 그 프로세스를 죽였거나(보통), Windows가 먼저 끝냈다(부하) — 어느 쪽이든 죽인 PID는 그 pty의 것뿐
    assert.ok(killed.every((pid) => pid === p.pid), `그 pty의 innerPid 말고는 죽이지 않는다 ${JSON.stringify(killed)}`);
  } finally {
    await forceEnd(p);
  }
});

// 실측(dev4 11-20): 콘솔 신호를 모두 무시하는 프로세스도 ClosePseudoConsole 뒤 약 1초 안에 Windows가 끝낸다.
// 그래서 실제 pty로는 "끝까지 안 끝나는" 경우를 만들 수 없다 — [innerPid] 대비책의 판정은 위의 가짜 agent 테스트로 고정하고,
// 여기서는 목록 조회가 실패해도 ① 고아로 남지 않고 ② 죽인 PID가 있다면 그 pty의 innerPid뿐인 것을 본다
test('실제 node-pty: 목록 조회가 실패해도(대비책 경로) 안 끝나려는 프로세스는 정리되고, 죽이는 PID는 그 pty의 것뿐 · 이미 끝난 pty는 0회', { skip: win, timeout: 45000 }, async () => {
  const broken = () => { throw new Error('agent 실패 흉내'); };
  const ptys = [];
  try {
    assert.equal(patchPtyKill({ fork: broken }).applied, true);
    const s = await spawnPty(['-e', STUBBORN]);
    ptys.push(s);
    await sleep(800);
    let res;
    const k1 = await watchKills(async () => { s.kill(); res = await waitExit(s, 12000); await sleep(5500); });
    assert.equal(res, 'exited', '고아로 남지 않는다');
    assert.ok(k1.every((pid) => pid === s.pid), `그 pty의 innerPid 말고는 죽이지 않는다 ${JSON.stringify(k1)}`);
    assert.ok(k1.length <= 1);
    const d = await spawnPty(['-e', 'process.exit(0)']);
    ptys.push(d);
    assert.equal(await waitExit(d, 10000), 'exited');
    const k2 = await watchKills(async () => { d.kill(); await sleep(6000); });
    assert.deepEqual(k2, [], '이미 끝난 pty는 같은 실패에서도 process.kill 0회');
  } finally {
    patchPtyKill(); // 기본 fork로 되돌린다
    for (const p of ptys) await forceEnd(p);
  }
});
