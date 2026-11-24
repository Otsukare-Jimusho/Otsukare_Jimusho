// node-pty(Windows conpty) 퇴근 kill이 남의 프로세스를 죽이지 않게 한다 (dev4, G3-B1)
//
// node-pty 1.1.0 WindowsPtyAgent.kill()은 ① 콘솔 프로세스 목록 agent를 fork(비동기)하고 ② 곧바로 ClosePseudoConsole을 한다.
// 보통 claude는 ②로 바로 끝나서, agent가 뜰 무렵엔 AttachConsole이 실패하고(퇴근마다 보이던 "AttachConsole failed"),
// 5초 타임아웃 뒤 [innerPid]로 process.kill(innerPid)를 부른다. 그 PID는 이미 죽었고 Windows는 PID를 빨리 재사용하므로,
// 그사이 그 PID를 받은 무관한 프로세스(테스트에선 막 뜬 hooks/emit.js, 실제로는 사용자 PC의 아무 프로세스)가 강제 종료된다.
//
// 여기서는 목록 조회(_getConsoleProcessList)만 바꾼다. 판정은 이 pty 인스턴스(this)의 종료 여부로 한다:
//  - agent가 목록을 보내면 그 목록에서 agent 자신의 PID만 빼고 그대로(agent는 메시지를 보내고 곧 끝나므로 그 PID도 죽은 PID다)
//  - 목록을 못 받으면(agent 실패·타임아웃):
//      이 pty의 프로세스가 끝났으면 [] — 확인되지 않은 PID는 죽이지 않는다
//      시작 후 timeoutMs가 지나도 안 끝났으면 [innerPid] — 원래 대비책(콘솔이 닫혀도 안 끝나는 프로세스 정리, PM 11-20 보완)
//  - 종료 여부는 node-pty가 네이티브 종료 콜백(_$onProcessExit)에서 채우는 this._exitCode로 본다.
//    네이티브 감시 스레드는 프로세스가 끝날 때까지 그 프로세스 핸들(hShell)을 쥐고 있으므로(src/win/conpty.cc SetupExitCallback:
//    WaitForSingleObject → GetExitCodeProcess → CloseHandle → 메인 스레드로 콜백), _exitCode가 비어 있는 동안 innerPid는
//    재사용될 수 없다. 단 CloseHandle과 JS 콜백 사이의 짧은 틈이 있어, 끝났는지 모를 때 바로 죽이지 않고 타임아웃까지 지켜본 뒤
//    한 번 더 이벤트 루프를 돌려(쌓인 종료 콜백이 먼저 돌게) 확인하고 나서만 죽인다.
//  - agent 출력은 서버 stderr로 흘리지 않는다(AttachConsole failed 스택 소음 제거, 3.8)
// claude 종료 자체는 ClosePseudoConsole(_ptyNative.kill)이 하므로 그대로다.
import { createRequire } from 'node:module';
import { fork as forkDefault, type ChildProcess } from 'node:child_process';

const require = createRequire(import.meta.url);
const TIMEOUT_MS = 5000; // node-pty 원래 타임아웃과 같다
const POLL_MS = 100;
const SETTLE_MS = 50; // 타임아웃 때 쌓인 종료 콜백이 먼저 돌 시간
// 이 동작을 확인한 버전. 다른 버전이면 감싸지 않고 이유만 돌려준다(부르는 쪽이 경고) — 업데이트 때 조용히 깨지지 않게
export const KNOWN_VERSIONS = ['1.1.0'];

// 감싼 함수가 읽는 설정 — 다시 부르면 바꿀 수 있다(테스트에서 실패하는 fork·짧은 타임아웃을 넣으려고)
export type ForkFn = (path: string, args: string[], opts: { silent: boolean }) => ChildProcess;
// node-pty 내부(lib/windowsPtyAgent)의 쓰는 부분만. 타입 정의가 없는 비공개 구조다
type ProcessList = () => Promise<number[]>;
type AgentInstance = { _innerPid: number; _exitCode?: number };
type AgentProto = {
  _getConsoleProcessList: ProcessList & { jimushoSafe?: boolean };
  kill: unknown; _$onProcessExit: unknown;
};
export type PtyAgentModule = { WindowsPtyAgent?: { prototype?: AgentProto } };
export type PatchResult = { applied: true; version: string } | { applied: false; reason: 'platform' | 'version' | 'shape' | 'load'; version?: string };
export type PatchOptions = {
  platform?: string; mod?: PtyAgentModule | null; agentPath?: string | null; version?: string | null;
  fork?: ForkFn; timeoutMs?: number;
};

const cfg: { fork: ForkFn; path: string | null; timeoutMs: number } = { fork: forkDefault, path: null, timeoutMs: TIMEOUT_MS };

// → { applied: true, version } | { applied: false, reason, version? }  — reason이 있으면 부르는 쪽이 경고 로그를 남긴다
//   reason: 'platform'(Windows 아님 — 경고 불필요) · 'version' · 'shape' · 'load'
export function patchPtyKill({ platform = process.platform, mod = null, agentPath = null, version = null, fork = forkDefault, timeoutMs = TIMEOUT_MS }: PatchOptions = {}): PatchResult {
  if (platform !== 'win32') return { applied: false, reason: 'platform' };
  let m = mod;
  let path = agentPath;
  let v = version;
  try {
    v ??= require('node-pty/package.json').version as string;
    m ??= require('node-pty/lib/windowsPtyAgent') as PtyAgentModule;
    path ??= require.resolve('node-pty/lib/conpty_console_list_agent');
  } catch {
    return { applied: false, reason: 'load' };
  }
  if (!KNOWN_VERSIONS.includes(v)) return { applied: false, reason: 'version', version: v };
  const proto = m?.WindowsPtyAgent?.prototype;
  // 종료 표시(_$onProcessExit → _exitCode)를 node-pty가 채우는 구조일 때만 — 없으면 "안 끝남"으로 잘못 볼 수 있다
  if (!proto || typeof proto._getConsoleProcessList !== 'function' || typeof proto.kill !== 'function' || typeof proto._$onProcessExit !== 'function') {
    return { applied: false, reason: 'shape', version: v };
  }
  Object.assign(cfg, { fork, path, timeoutMs });
  if (proto._getConsoleProcessList.jimushoSafe) return { applied: true, version: v };
  proto._getConsoleProcessList = safeConsoleProcessList;
  return { applied: true, version: v };
}

function safeConsoleProcessList(this: AgentInstance): Promise<number[]> {
  const self = this; // 이 pty의 WindowsPtyAgent — 다른 동료 pty와 섞이지 않게 이 인스턴스의 종료 여부로만 판단한다
  const innerPid = self._innerPid;
  const exited = () => self._exitCode !== undefined;
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let agent: ChildProcess | null = null;
    const finish = (list: number[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      resolve(list);
    };
    // 목록을 못 받았다: 끝났으면 바로 [], 아니면 타임아웃까지 종료를 지켜본다
    const noList = () => {
      if (done) return;
      if (exited()) return finish([]);
      poll ??= setInterval(() => { if (exited()) finish([]); }, POLL_MS);
    };
    timer = setTimeout(() => {
      try { agent?.kill(); } catch {}
      if (exited()) return finish([]);
      setTimeout(() => finish(exited() ? [] : [innerPid]), SETTLE_MS);
    }, cfg.timeoutMs);
    try {
      agent = cfg.fork(cfg.path as string, [String(innerPid)], { silent: true });
    } catch {
      return noList();
    }
    const a = agent;
    a.stdout?.resume();
    a.stderr?.resume();
    a.on('message', (msg: { consoleProcessList?: unknown } | null) => {
      const list: number[] = Array.isArray(msg?.consoleProcessList) ? msg.consoleProcessList : [];
      finish(list.filter((pid) => pid !== a.pid));
    });
    a.on('error', noList);
    a.on('exit', () => setImmediate(noList)); // 'message'가 exit보다 늦게 올 수 있어 한 틱 미룬다
  });
}
safeConsoleProcessList.jimushoSafe = true;
