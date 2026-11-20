// node-pty(Windows conpty) 퇴근 kill이 남의 프로세스를 죽이지 않게 한다 (dev4, G3 exit 1 조사)
//
// node-pty 1.1.0 WindowsPtyAgent.kill()은 ① 콘솔 프로세스 목록 agent를 fork(비동기)하고 ② 곧바로 ClosePseudoConsole을 한다.
// agent가 뜰 무렵엔 claude가 이미 끝나 AttachConsole이 실패하고(퇴근마다 보이던 "AttachConsole failed"),
// 5초 타임아웃 뒤 [innerPid]를 돌려 process.kill(innerPid)를 부른다. 그 PID는 이미 죽었고 Windows는 PID를 빨리 재사용하므로,
// 그사이 그 PID를 받은 무관한 프로세스(테스트에선 막 뜬 hooks/emit.js, 실제로는 사용자 PC의 아무 프로세스)가 강제 종료된다.
//
// 여기서는 목록 조회만 바꾼다:
//  - agent가 목록을 보내면 그대로(살아 있을 때 받은 목록 — 지금 동작과 같다)
//  - agent가 목록 없이 끝나거나 5초가 지나면 [] — 확인되지 않은 PID는 죽이지 않는다
//  - agent 출력은 서버 stderr로 흘리지 않는다(AttachConsole failed 스택 소음 제거, 3.8)
// claude 종료 자체는 ClosePseudoConsole(_ptyNative.kill)이 하므로 그대로다.
import { createRequire } from 'node:module';
import { fork as forkDefault } from 'node:child_process';

const require = createRequire(import.meta.url);
const TIMEOUT_MS = 5000;
// 이 동작을 확인한 버전. 다른 버전이면 감싸지 않고 이유만 돌려준다(부르는 쪽이 경고) — 업데이트 때 조용히 깨지지 않게
export const KNOWN_VERSIONS = ['1.1.0'];

// → { applied: true } | { applied: false, reason }  — reason이 있으면 부르는 쪽이 경고 로그를 남긴다
//   reason: 'platform'(Windows 아님 — 경고 불필요) · 'version' · 'shape' · 'load'
export function patchPtyKill({ platform = process.platform, mod = null, agentPath = null, version = null, fork = forkDefault, timeoutMs = TIMEOUT_MS } = {}) {
  if (platform !== 'win32') return { applied: false, reason: 'platform' };
  let m = mod;
  let path = agentPath;
  let v = version;
  try {
    v ??= require('node-pty/package.json').version;
    m ??= require('node-pty/lib/windowsPtyAgent');
    path ??= require.resolve('node-pty/lib/conpty_console_list_agent');
  } catch {
    return { applied: false, reason: 'load' };
  }
  if (!KNOWN_VERSIONS.includes(v)) return { applied: false, reason: 'version', version: v };
  const proto = m?.WindowsPtyAgent?.prototype;
  if (!proto || typeof proto._getConsoleProcessList !== 'function' || typeof proto.kill !== 'function') return { applied: false, reason: 'shape', version: v };
  if (proto._getConsoleProcessList.jimushoSafe) return { applied: true, version: v };
  const safe = function () {
    const innerPid = this._innerPid;
    return new Promise((resolve) => {
      let done = false;
      let timer = null; // fork가 바로 던지면 finish가 타이머보다 먼저 불린다
      const finish = (list) => { if (done) return; done = true; clearTimeout(timer); resolve(list); };
      let agent;
      try {
        agent = fork(path, [String(innerPid)], { silent: true });
      } catch {
        return finish([]);
      }
      agent.stdout?.resume();
      agent.stderr?.resume();
      agent.on('message', (msg) => finish(Array.isArray(msg?.consoleProcessList) ? msg.consoleProcessList : []));
      agent.on('error', () => finish([]));
      agent.on('exit', () => setImmediate(() => finish([]))); // 'message'가 exit보다 늦게 올 수 있어 한 틱 미룬다
      timer = setTimeout(() => { try { agent.kill(); } catch {} finish([]); }, timeoutMs);
    });
  };
  safe.jimushoSafe = true;
  proto._getConsoleProcessList = safe;
  return { applied: true, version: v };
}
