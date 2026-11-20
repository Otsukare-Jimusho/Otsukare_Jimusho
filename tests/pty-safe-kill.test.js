// node-pty Windows 퇴근 kill이 확인되지 않은 PID(재사용됐을 수 있음)를 죽이지 않게 하는 패치 (server/pty-safe-kill.js)
//  원인(dev4, G3 exit 1): node-pty 1.1.0 kill()은 콘솔 목록 agent가 AttachConsole에 실패하면 5초 뒤 이미 죽은 innerPid에
//  process.kill을 보낸다 → 그 PID를 재사용한 무관한 프로세스가 종료 코드 1로 죽는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { patchPtyKill, KNOWN_VERSIONS } from '../server/pty-safe-kill.js';

const V = KNOWN_VERSIONS[0];
// 가짜 node-pty 모듈과 가짜 fork: agent가 어떻게 끝나는지 고를 수 있다
function fakes(behave) {
  const original = function () { return Promise.resolve([this._innerPid]); };
  const mod = { WindowsPtyAgent: function () {} };
  mod.WindowsPtyAgent.prototype._getConsoleProcessList = original;
  mod.WindowsPtyAgent.prototype.kill = function () {};
  const forks = [];
  const fork = (path, args, opts) => {
    const agent = new EventEmitter();
    agent.kill = () => { agent.killed = true; };
    agent.stdout = { resume() {} };
    agent.stderr = { resume() {} };
    forks.push({ path, args, opts, agent });
    setImmediate(() => behave(agent));
    return agent;
  };
  return { mod, fork, forks, original };
}
const agentOf = (mod, innerPid = 4242) => Object.assign(Object.create(mod.WindowsPtyAgent.prototype), { _innerPid: innerPid });
const patch = (f, over = {}) => patchPtyKill({ platform: 'win32', mod: f.mod, agentPath: 'agent.js', version: V, fork: f.fork, ...over });

test('Windows가 아니면 아무것도 바꾸지 않는다 (경고도 필요 없음)', () => {
  const f = fakes(() => {});
  assert.deepEqual(patchPtyKill({ platform: 'linux', mod: f.mod, agentPath: 'x', version: V, fork: f.fork }), { applied: false, reason: 'platform' });
  assert.equal(f.mod.WindowsPtyAgent.prototype._getConsoleProcessList, f.original);
});

test('확인한 버전(1.1.0)이 아니거나 구조가 다르면 감싸지 않고 이유를 돌려준다 (부르는 쪽이 경고)', () => {
  const f = fakes(() => {});
  assert.deepEqual(patch(f, { version: '1.2.0' }), { applied: false, reason: 'version', version: '1.2.0' });
  assert.equal(f.mod.WindowsPtyAgent.prototype._getConsoleProcessList, f.original);
  assert.deepEqual(patch(f, { mod: {} }), { applied: false, reason: 'shape', version: V });
});

test('agent가 목록을 보내면 그 목록 그대로 (지금 동작과 같다)', async () => {
  const f = fakes((agent) => { agent.emit('message', { consoleProcessList: [4242, 5151] }); agent.emit('exit', 0); });
  assert.deepEqual(patch(f), { applied: true, version: V });
  assert.deepEqual(await agentOf(f.mod)._getConsoleProcessList(), [4242, 5151]);
  assert.deepEqual(f.forks[0].args, ['4242']);
  assert.equal(f.forks[0].opts.silent, true, 'agent 출력(AttachConsole failed 스택)은 서버 stderr로 흘리지 않는다');
});

test('AttachConsole 실패처럼 목록 없이 끝나면 [] — 이미 죽은 innerPid를 죽이지 않는다', async () => {
  const f = fakes((agent) => agent.emit('exit', 1));
  patch(f);
  assert.deepEqual(await agentOf(f.mod)._getConsoleProcessList(), []);
});

test('agent가 응답하지 않으면 타임아웃 뒤 [] (예전엔 [innerPid])', async () => {
  const f = fakes(() => {});
  patch(f, { timeoutMs: 50 });
  assert.deepEqual(await agentOf(f.mod)._getConsoleProcessList(), []);
  assert.equal(f.forks[0].agent.killed, true, '멈춘 agent는 정리한다');
});

test('fork가 던지거나 agent가 error를 내도 []', async () => {
  const f = fakes((agent) => agent.emit('error', new Error('spawn EPERM')));
  patch(f);
  assert.deepEqual(await agentOf(f.mod)._getConsoleProcessList(), []);
  const g = fakes(() => {});
  patch(g, { fork: () => { throw new Error('EMFILE'); } });
  assert.deepEqual(await agentOf(g.mod)._getConsoleProcessList(), []);
});

test('두 번 불러도 한 번만 감싼다', () => {
  const f = fakes(() => {});
  patch(f);
  const once = f.mod.WindowsPtyAgent.prototype._getConsoleProcessList;
  assert.deepEqual(patch(f), { applied: true, version: V });
  assert.equal(f.mod.WindowsPtyAgent.prototype._getConsoleProcessList, once);
});

// 실제 node-pty (Windows에서만)
const win = process.platform !== 'win32';
async function watchKills(ms, fn) {
  const killed = [];
  const real = process.kill;
  process.kill = (pid, sig) => { killed.push(pid); return real.call(process, pid, sig); };
  try {
    await fn();
    await new Promise((r) => setTimeout(r, ms));
  } finally {
    process.kill = real;
  }
  return killed;
}

test('실제 node-pty: 끝난 프로세스의 pty kill() 뒤 6초 동안 process.kill 호출 0회', { skip: win, timeout: 20000 }, async () => {
  assert.equal(patchPtyKill().applied, true);
  const pty = (await import('node-pty')).default;
  const p = pty.spawn(process.execPath, ['-e', 'process.exit(0)'], { name: 'xterm', cols: 80, rows: 24 });
  await new Promise((r) => p.onExit(r));
  const killed = await watchKills(6000, () => p.kill());
  assert.deepEqual(killed, [], `이미 죽은 PID ${p.pid}에 process.kill을 보내지 않는다`);
});

test('실제 node-pty: 살아 있는 pty kill()은 지금처럼 그 프로세스를 끝낸다', { skip: win, timeout: 20000 }, async () => {
  assert.equal(patchPtyKill().applied, true);
  const pty = (await import('node-pty')).default;
  const p = pty.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { name: 'xterm', cols: 80, rows: 24 });
  await new Promise((r) => setTimeout(r, 800));
  const exited = new Promise((r) => p.onExit(r));
  p.kill();
  const result = await Promise.race([exited.then(() => 'exited'), new Promise((r) => setTimeout(() => r('timeout'), 8000))]);
  assert.equal(result, 'exited', 'pty kill로 프로세스가 끝난다');
});
