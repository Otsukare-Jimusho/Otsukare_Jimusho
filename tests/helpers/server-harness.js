// 통합 테스트 하네스: 빌드한 dist/server/index.js를 자식 프로세스로 띄우고, 가짜 claude로 출근시킨다 (실제 claude 없음)
//  - copyApp(): dist(server·public·hooks)와 원본 public 자산·packs를 임시 폴더에 복사해서 띄운다 → data/는 그 임시 폴더 안에 생긴다
//    (index.js는 data 경로를 ROOT/data로 고정하므로 index.js를 고치지 않고 격리한다)
//  - 포트·토큰·CLAUDE_BIN·언어는 기존 환경변수(PORT, JIMUSHO_HOOK_TOKEN, CLAUDE_BIN, JIMUSHO_LANG)로 바꾼다
//  - 가짜 claude는 출근할 때 받은 인자·JIMUSHO_* 환경을 로그 파일(JSON 줄)에 적고, 퇴근시킬 때까지 기다린다
//  - hook은 두 경로로 보낼 수 있다
//      postHook(): /hook에 바로 POST → 상태 코드·헤더(x-jimusho-nonce)·본문 검사
//      runEmit():  실제 hooks/emit.js를 가짜 claude가 받은 환경으로 실행 → Claude Code가 받을 stdout 검사
import { mkdtemp, mkdir, cp, symlink, writeFile, readFile, chmod, rm, unlink, rmdir, realpath } from 'node:fs/promises';
import { existsSync, realpathSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { winFakeClaude } from './win-launcher.js';
import { pathToFileURL } from 'node:url';
const WIN_SIGTERM = pathToFileURL(join(import.meta.dirname, 'win-sigterm.mjs')).href;

// 이 파일은 dist/tests/helpers/에서 실행된다: dist = 빌드 결과, project = 저장소 루트
const dist = resolve(import.meta.dirname, '..', '..');
const project = resolve(dist, '..');
const win = process.platform === 'win32';

// 테스트가 실제 서버(포트 4777)에 닿지 않게: 셸에서 물려받은 JIMUSHO_*(AGENT_ID·PORT·TOKEN·LANG …)는 버린다.
// 하네스가 필요한 값은 아래 serverEnv()가 다시 넣는다
export function inheritedEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('JIMUSHO_')));
}
// 서버 자식 env: 물려받은 env(JIMUSHO_* 제외) → 호출자 env(우선)
export function serverEnv({ env = {} } = {}, base = process.env) {
  return { ...inheritedEnv(base), ...env };
}

// 실제 claude 2.1.330의 UserPromptSubmit prompt 모양 (실측):
//  붙여 넣은 글에 줄바꿈(\n)이 3개 이상이거나 800자를 넘으면
//  "\n\n<pasted_content id=\"<id>\">\n" + 원문 + (원문이 \n으로 끝나지 않을 때만 "\n") + "</pasted_content id=\"<id>\">\n"
//  원문은 바이트 그대로(앞뒤 공백·빈 줄·끝 줄바꿈 여러 개 보존). id는 소문자 hex 4자리, 여닫는 태그가 같다.
//  wrap: 'auto'(기본, 실측 규칙) | true(항상 감쌈) | false(원문 그대로)
//  경계: 실측은 800자 그대로 → 안 감쌈, 900자 → 감쌈(정확한 값은 800~900 사이). 여기서는 800자 초과로 본다
export const PASTE_WRAP_NEWLINES = 3;
export const PASTE_WRAP_CHARS = 800;
export function claudePrompt(text, { wrap = 'auto', id } = {}) {
  const s = String(text ?? '');
  const newlines = (s.match(/\n/g) || []).length;
  const need = wrap === true || (wrap === 'auto' && (newlines >= PASTE_WRAP_NEWLINES || s.length > PASTE_WRAP_CHARS));
  if (!need) return s;
  const pid = id ?? Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `\n\n<pasted_content id="${pid}">\n${s}${s.endsWith('\n') ? '' : '\n'}</pasted_content id="${pid}">\n`;
}
// 출근 인자에서 flag 다음 값
export const argAfter = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
// 조건 대기의 기본 상한 (qa1 W0): 11명이 동시에 테스트를 돌리면 출근이 10초를 넘을 때가 있다(기준선 간헐 실패).
// 조건이 맞으면 바로 돌아오므로 상한을 넉넉히 둬도 정상 시간은 늘지 않는다. 호출자가 timeoutMs를 주면 그 값을 쓴다
export const WAIT_MS = 15000; // wait()/agentAfter() 기본
export const RUN_MS = 30000; // hire()/summon()이 가짜 claude 출근 기록을 기다리는 상한
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows에서 테스트가 몰릴 때 프로세스 띄우기가 잠깐 EPERM·EBUSY로 실패한다(제품 문제 아님, PM 11-20).
// 그 두 오류만 짧게 기다렸다가 다시 띄운다. 동기 throw와 'error' 이벤트(띄우기 전) 둘 다 본다. 다른 오류는 그대로 던진다
export const SPAWN_RETRY_CODES = new Set(['EPERM', 'EBUSY']);
export async function spawnRetry(cmd, args, opts, { delays = [100, 300], spawnFn = spawn } = {}) {
  for (let i = 0; ; i++) {
    let child;
    try {
      child = spawnFn(cmd, args, opts);
      await new Promise((ok, fail) => {
        const onSpawn = () => { child.off('error', onError); ok(); };
        const onError = (e) => { child.off('spawn', onSpawn); fail(e); };
        child.once('spawn', onSpawn);
        child.once('error', onError);
      });
      return child;
    } catch (e) {
      if (!SPAWN_RETRY_CODES.has(e?.code) || i >= delays.length) throw e;
      await sleep(delays[i]);
    }
  }
}

// 앱 복사본: dist의 server·public·hooks(빌드 결과) + 원본 public(html·css·이미지)·packs + node_modules 링크.
//  packs: false면 packs를 빼서 팩 로그 없이 뜬다(전에 packs를 복사하지 않던 테스트). dir/dist/server/index.js로 띄우면 ROOT가 dir이 된다 → data/는 dir 안에 생긴다
export async function copyApp(dir, { packs = true } = {}) {
  await Promise.all([
    ...['server', 'public', 'hooks'].map((p) => cp(join(dist, p), join(dir, 'dist', p), { recursive: true })),
    ...['public', ...(packs ? ['packs'] : [])].map((p) => cp(join(project, p), join(dir, p), { recursive: true })),
  ]);
  await symlink(join(project, 'node_modules'), join(dir, 'node_modules'), win ? 'junction' : 'dir');
}

// 가짜 claude 본체는 tests/helpers/fake-claude.mjs(인자·env 기록, raw stdin 기록, 확인 화면 흉내). 서버를 띄울 때 임시 폴더로 복사한다
const FAKE_CLAUDE = readFileSync(join(import.meta.dirname, 'fake-claude.mjs'), 'utf8');

// 정리: node_modules junction을 먼저 끊고 지운다 (rm이 링크를 따라가 실제 node_modules를 건드리지 않게, Node 버전에 기대지 않는다)
// node-pty conpty_console_list_agent.js 오류 블록을 이루는 줄: 해당 코드 줄, 캐럿, 오류 문구, 스택, 빈 줄, Node.js 버전
const NOISE_LINE = /^\s*$|^\s*\^+\s*$|^\s+at |getConsoleProcessList|^Error: AttachConsole failed\s*$|^Node\.js v\d/;
export function stripNoise(stderr) {
  const lines = String(stderr).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/conpty_console_list_agent\.js/.test(lines[i])) {
      // 소음 블록 모양의 줄만 건너뛴다. 그 밖의 줄을 만나면 즉시 멈추고 그 줄은 남긴다
      // (conpty agent는 별도 프로세스라 서버 stderr와 줄이 섞이거나 "Node.js v" 줄 없이 잘릴 수 있다)
      let j = i + 1;
      while (j < lines.length && j - i <= 20 && NOISE_LINE.test(lines[j])) j++;
      i = j - 1;
      continue;
    }
    if (!lines[i].trim() || /^\(node:\d+\) \w*Warning|--trace-warnings/.test(lines[i])) continue;
    out.push(lines[i]);
  }
  return out.join('\n');
}

// 테스트가 띄운 프로세스 중 서버를 끈 뒤에도 남은 것(Windows: pty 자식 cmd.exe /c fake-claude.cmd 등)을 끈다 (qa 11-20).
//  서버만 끄면 출근 중이던 가짜 claude가 고아로 남아 쌓인다(오늘 반복 실행에서 53개). 명령줄에 그 테스트의 임시 폴더
//  (<tmpdir>/jimusho-*)가 들어간 프로세스만 대상이다. 이 테스트 프로세스와 찾는 PowerShell 자신(명령줄에 폴더가 들어 있다)은 빼고, 실패해도 테스트를 막지 않는다 → 끈 개수
export async function killStray(dir) {
  if (!win || typeof dir !== 'string' || !isAbsolute(dir) || !TMP_ROOTS.has(resolve(dirname(dir))) || !basename(dir).startsWith('jimusho-')) return 0;
  const needle = dir.replaceAll("'", "''");
  const script = `$n='${needle}'; $c=0; $ps = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($n) -and $_.ProcessId -ne ${process.pid} -and $_.ProcessId -ne $PID }; foreach ($p in $ps) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop; $c++ } catch {} }; $c`;
  try {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    ps.stdout.on('data', (d) => (out += d));
    await Promise.race([once(ps, 'exit'), sleep(15000)]);
    return Number.parseInt(out.trim(), 10) || 0;
  } catch {
    return 0;
  }
}

// 하네스가 만든 임시 폴더(<tmpdir>/jimusho-int-*)만 지운다. 빈 값·상대 경로·그 밖의 경로는 아무것도 하지 않는다
// macOS: tmpdir()는 /var/…(링크)이고 하네스 폴더는 실제 경로 /private/var/…다 → 둘 다 임시 폴더로 본다
const TMP_ROOTS = new Set([resolve(tmpdir()), (() => { try { return realpathSync(tmpdir()); } catch { return resolve(tmpdir()); } })()]);
const isHarnessDir = (dir) => typeof dir === 'string' && isAbsolute(dir)
  && TMP_ROOTS.has(resolve(dirname(dir))) && basename(dir).startsWith('jimusho-int-');
export async function removeDir(dir) {
  if (!isHarnessDir(dir)) throw new Error(`removeDir: 하네스 임시 폴더가 아님: ${JSON.stringify(dir)}`);
  await unlink(join(dir, 'node_modules')).catch(() => rmdir(join(dir, 'node_modules')).catch(() => {}));
  if (existsSync(join(dir, 'node_modules'))) return; // 끊지 못했으면 지우지 않는다 (임시 폴더는 남아도 된다)
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

export async function freePort() {
  const s = createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  await once(s, 'close');
  return port;
}

// data: { 'agents.json': [...], 'rooms.json': {...}, ... } — 서버 시작 전에 data/에 써 둔다 (S3 resume 등)
// reuseDir: 앞서 close({ keepDir: true })로 남긴 h.dir — 같은 data/로 서버를 다시 띄운다 (재기동 보존 검사)
// env: 서버 자식 env에 더한다(가장 우선)
// fakeScreen: { file | files:[…] } — 가짜 claude가 그 PTY 원문(예: tests/fixtures/trust-folder-2.1.330.txt)을 그린다.
//   cursorDelayMs: 화면 글을 먼저, 커서(❯)는 그만큼 뒤에(실제 2.1.330 타이밍). files면 차례로: 화살표로 커서를 Yes에 두고 Enter를 받을 때마다 다음 화면(시작 폴더 → --add-dir 연속 신뢰 화면, A-13). 자세한 규칙은 fake-claude.mjs
export async function startServer({ lang = 'ko', data = {}, env = {}, fakeScreen = null, startTimeoutMs = 30000, reuseDir = null } = {}) {
  const screenFiles = fakeScreen ? (fakeScreen.files || (fakeScreen.file ? [fakeScreen.file] : [])).map((f) => resolve(f)) : [];
  const screenEnv = screenFiles.length ? { FAKE_CLAUDE_SCREENS: JSON.stringify(screenFiles),
    ...(fakeScreen.cursorDelayMs ? { FAKE_CLAUDE_CURSOR_DELAY_MS: String(fakeScreen.cursorDelayMs) } : {}) } : {};
  const baseEnv = { ...serverEnv({ env }), ...screenEnv };
  // 실제 경로로 쓴다: 서버는 import.meta.dirname(실제 경로)을 쓰므로 macOS의 /var → /private/var 차이로 경로 비교가 어긋나지 않게
  const dir = reuseDir || await realpath(await mkdtemp(join(tmpdir(), 'jimusho-int-')));
  if (!reuseDir) {
    await copyApp(dir);
    await writeFile(join(dir, 'package.json'), '{"type":"module"}');
    await mkdir(join(dir, 'workspace'), { recursive: true });
    await mkdir(join(dir, 'data'), { recursive: true });
  }
  for (const [name, value] of Object.entries(data)) {
    await writeFile(join(dir, 'data', name), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  }

  const fakeJs = join(dir, 'fake-claude.mjs');
  await writeFile(fakeJs, FAKE_CLAUDE);
  // Windows: cmd.exe를 거치는 .cmd는 명령줄 8,191자 한도(게시판 인자가 넘음)와 따옴표 손실이 있어 .exe 런처를 쓴다(win-launcher.js).
  //  런처를 만들 수 없으면(csc.exe 없음) 예전 .cmd로 돌아간다 → 그때 argv는 참고용, 인자 골든 테스트는 summon-args.test.js가 맡는다
  let fake = win ? await winFakeClaude(dir) : null;
  if (!fake) {
    fake = join(dir, win ? 'fake-claude.cmd' : 'fake-claude');
    await writeFile(fake, win ? `@"${process.execPath}" "${fakeJs}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fakeJs}" "$@"\n`);
    if (!win) await chmod(fake, 0o755);
  }
  const fakeLog = join(dir, 'fake-claude.log');

  const token = randomBytes(8).toString('hex');
  // 한 번 시작해 본다. freePort()가 포트를 닫은 뒤 서버가 바인드하기 전에 다른 테스트가 가져갈 수 있다
  // → EADDRINUSE면 새 포트로 한 번 더 시도한다
  async function launch() {
    const port = await freePort();
    // Windows: kill()은 SIGTERM 없이 바로 끝내 서버 종료 처리(shutdown)가 돌지 않는다 → win-sigterm.mjs를 미리 불러
    //  close()에서 stdin을 닫으면 SIGTERM과 같은 처리를 하게 한다
    const server = await spawnRetry(process.execPath, [...(win ? ['--import', WIN_SIGTERM] : []), 'dist/server/index.js'], {
      cwd: dir,
      env: { ...baseEnv, PORT: String(port), CLAUDE_BIN: fake, JIMUSHO_HOOK_TOKEN: token, JIMUSHO_LANG: lang, FAKE_CLAUDE_LOG: fakeLog, ...env },
      stdio: [win ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    const io = { stdout: '', stderr: '' };
    server.stdout.on('data', (d) => io.stdout += d);
    server.stderr.on('data', (d) => io.stderr += d);
    const exited = once(server, 'exit');
    const ready = new Promise((ok) => { const f = () => { if (io.stdout.includes('http://')) { server.stdout.off('data', f); ok(); } }; server.stdout.on('data', f); f(); });
    let startTimer;
    const timer = new Promise((_, fail) => { startTimer = setTimeout(() => fail(new Error(`server start timeout: ${io.stderr}`)), startTimeoutMs); });
    try {
      await Promise.race([ready, timer, exited.then(([code]) => { throw Object.assign(new Error(`server exited ${code}: ${io.stderr}`), { inUse: io.stderr.includes('EADDRINUSE') }); })]);
      return { port, server, io, exited };
    } catch (e) {
      server.kill();
      throw e;
    } finally {
      clearTimeout(startTimer);
    }
  }
  let launched;
  try {
    try { launched = await launch(); } catch (e) { if (!e.inUse) throw e; launched = await launch(); }
  } catch (e) {
    if (!reuseDir) await removeDir(dir);
    throw e;
  }
  const { port, server, io, exited } = launched;
  const base = `http://127.0.0.1:${port}`;

  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const messages = [];
  ws.on('message', (raw) => messages.push(JSON.parse(raw)));
  await once(ws, 'open');

  const wait = async (pred, from = 0, timeoutMs = WAIT_MS) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const found = messages.slice(from).find(pred);
      if (found) return found;
      await sleep(10);
    }
    throw new Error(`message missing. last: ${JSON.stringify(messages.slice(-3)).slice(0, 2000)}\nstderr: ${io.stderr}`);
  };
  const send = (msg) => { const from = messages.length; ws.send(JSON.stringify(msg)); return from; };
  const snapshot = () => wait((m) => m.type === 'snapshot');
  // 마지막으로 받은 이 동료의 공개 상태 (snapshot 또는 agent 메시지)
  const agent = (id) => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.type === 'agent' && m.agent.id === id) return m.agent;
      if (m.type === 'snapshot') return m.agents?.find((a) => a.id === id) ?? null;
    }
    return null;
  };
  const agentAfter = (id, pred, from = 0, timeoutMs) => wait((m) => m.type === 'agent' && m.agent.id === id && pred(m.agent), from, timeoutMs).then((m) => m.agent);

  // 가짜 claude가 받은 PTY 입력 바이트 (qa2 요청). who: pid(숫자) | agentId(그 동료·게시판의 모든 출근) | run 기록 | 생략(전부)
  //  → Buffer (받은 순서대로 이어 붙임). 실제 claude가 받는 붙여 넣기(\x1b[200~…\x1b[201~)와 Enter(\r)가 그대로 들어 있다
  const fakeInput = async (who) => {
    const file = fakeLog + '.stdin';
    if (!existsSync(file)) return Buffer.alloc(0);
    let pids = null;
    if (typeof who === 'number') pids = new Set([who]);
    else if (who && typeof who === 'object') pids = new Set([who.pid]);
    else if (typeof who === 'string') pids = new Set((await fakeRuns()).filter((r) => r.env?.JIMUSHO_AGENT_ID === who).map((r) => r.pid));
    const rows = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    return Buffer.concat(rows.filter((r) => !pids || pids.has(r.pid)).map((r) => Buffer.from(r.b64, 'base64')));
  };
  // 입력이 조건을 만족할 때까지 기다린다. pred(buf, text) → boolean. 돌려주는 값: 그때의 Buffer
  //  from: 이 바이트 수 뒤로 새로 들어온 부분만 pred에 넘긴다(앞서 fakeInput(who).length를 재 두면 된다)
  const waitInput = async (who, pred, { from = 0, timeoutMs = WAIT_MS } = {}) => {
    const end = Date.now() + timeoutMs;
    let buf = Buffer.alloc(0);
    while (Date.now() < end) {
      buf = (await fakeInput(who)).subarray(from);
      if (pred(buf, buf.toString('utf8'))) return buf;
      await sleep(20);
    }
    throw new Error(`fake claude input missing for ${JSON.stringify(who)}. got: ${JSON.stringify(buf.toString('utf8').slice(-500))}\nstderr: ${io.stderr}`);
  };

  const fakeRuns = async () => (existsSync(fakeLog) ? (await readFile(fakeLog, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

  // 출근 중인 동료 → 그 출근의 가짜 claude 기록. 고용하면 서버가 바로 출근시키므로(hire → summon) 그것도 여기 잡는다
  const live = new Map();
  async function waitRun(id, skip, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const run = (await fakeRuns()).slice(skip).find((r) => r.env.JIMUSHO_AGENT_ID === id);
      if (run) { live.set(id, run); return run; }
      await sleep(20);
    }
    return null;
  }

  // 고용: 서버가 바로 출근시킨다 → 가짜 claude가 뜰 때까지 기다린다. 퇴근 상태로 시작하려면 offline: true
  async function hire({ name = '테스터', job = { preset: 'developer' }, hero = 'mage', cwd = join(dir, 'workspace'), offline = false, ...rest } = {}) {
    const skip = (await fakeRuns()).length;
    const from = send({ type: 'hire', name, job, hero, cwd, ...rest });
    const agent = (await wait((m) => m.type === 'agent' && m.agent.name === name, from)).agent;
    const run = await waitRun(agent.id, skip, RUN_MS);
    if (!run) throw new Error(`fake claude did not start after hire ${agent.id}. stderr: ${io.stderr}`);
    // 첫 'agent' 방송은 퇴근 상태(고용 직후)이고, 출근하면서 서버가 새 sessionId로 다시 방송한다.
    // 출근 방송까지 받은 뒤 돌려준다 → 호출자가 h.agent(id).sessionId·돌려받은 값으로 옛 세션 id를 읽는 경합이 없다(qa1·dev4 11-22)
    const online = await agentAfter(agent.id, (x) => x.status !== 'offline', from, RUN_MS);
    if (offline) { await dismiss(agent.id); return h.agent(agent.id); }
    return { ...online, run };
  }

  // 출근: 가짜 claude가 실제로 떠서 기록을 남길 때까지 기다린다 → 그 실행의 기록을 돌려준다
  // 이미 출근 중이면(서버도 다시 띄우지 않는다) 지금 실행의 기록을 돌려준다
  async function summon(id, timeoutMs = RUN_MS) {
    if (live.has(id)) return live.get(id);
    const skip = (await fakeRuns()).length;
    send({ type: 'summon', id });
    const run = await waitRun(id, skip, timeoutMs);
    if (!run) throw new Error(`fake claude did not start for ${id}. stderr: ${io.stderr}`);
    return run;
  }

  async function dismiss(id) {
    const from = send({ type: 'dismiss', id });
    const a = await agentAfter(id, (x) => x.status === 'offline', from);
    live.delete(id);
    return a;
  }

  // /hook에 바로 POST. 응답 상태·nonce 헤더·본문을 돌려준다
  async function postHook(id, event, { token: tk = token } = {}) {
    const res = await fetch(`${base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': tk, 'x-agent-id': id, 'content-type': 'application/json' }, body: JSON.stringify(event) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, nonce: res.headers.get('x-jimusho-nonce'), text, json };
  }

  async function hookAck(id, nonce, { token: tk = token } = {}) {
    const res = await fetch(`${base}/hook-ack`, { method: 'POST', headers: { 'x-jimusho-token': tk, 'x-agent-id': id, 'content-type': 'application/json' }, body: JSON.stringify({ nonce }) });
    await res.arrayBuffer();
    return { status: res.status };
  }

  // 실제 hooks/emit.js를 실행한다. run: summon()이 돌려준 가짜 claude 기록 (그 환경 그대로)
  async function runEmit(run, event) {
    const child = await spawnRetry(process.execPath, [join(dir, 'dist', 'hooks', 'emit.js')], { cwd: run.cwd, env: { ...inheritedEnv(), ...run.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const exited = once(child, 'exit');
    let out = '', err = '';
    child.stdout.on('data', (d) => out += d);
    child.stderr.on('data', (d) => err += d);
    const started = Date.now();
    child.stdin.end(JSON.stringify(event));
    const [code] = await exited;
    // 'exit'는 stdout·stderr를 다 읽기 전에 올 수 있다 → 끝까지 읽고 돌려준다(진단용 stderr가 비지 않게)
    if (!child.stdout.readableEnded) await once(child.stdout, 'end').catch(() => {});
    if (!child.stderr.readableEnded) await once(child.stderr, 'end').catch(() => {});
    return { code, stdout: out, stderr: err, ms: Date.now() - started, pid: child.pid }; // pid: 종료 원인 대조용(G3-B1)
  }

  // data/의 JSON 파일을 읽는다 (없으면 null)
  async function readData(name) {
    const file = join(dir, 'data', name);
    return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null;
  }

  // keepDir: true면 임시 폴더를 남긴다 → startServer({ reuseDir: h.dir })로 재기동. 다 쓴 뒤 removeDir(h.dir)
  async function close({ keepDir = false } = {}) {
    try { ws.close(); } catch {}
    // 서버를 끈 뒤 남은 가짜 claude(pty 자식)를 이 임시 폴더 기준으로 끈다.
    //  예전에는 기록된 가짜 claude PID마다 process.kill을 보냈는데, 이미 끝난 출근의 PID는 Windows가 금방 재사용해서
    //  동시에 돌던 다른 테스트의 서버·테스트 파일이 종료 코드 1로 죽었다(간헐 "server exited 1"·파일 단위 실패, qa 11-20).
    //  killStray는 명령줄에 이 폴더가 든 프로세스만 끄므로 재사용된 PID를 건드리지 않는다
    if (server.exitCode == null && win && server.stdin) { server.stdin.end(); await Promise.race([exited, sleep(3000)]); }
    if (server.exitCode == null) { server.kill(); await Promise.race([exited, sleep(3000)]); }
    await killStray(dir);
    if (!keepDir) await removeDir(dir);
  }

  const h = { dir, port, base, token, ws, fakeLog, env: baseEnv, messages, wait, send, snapshot, agent, agentAfter, hire, summon, dismiss, postHook, hookAck, runEmit, fakeRuns, fakeInput, waitInput, readData, close, get stderr() { return io.stderr; },
    // 서버가 남긴 진짜 오류만: node 자체 경고(ExperimentalWarning 등)와
    // Windows node-pty가 pty를 끌 때 내는 알려진 소음(conpty_console_list_agent "AttachConsole failed" 스택)은 뺀다
    get errors() { return stripNoise(io.stderr); } };
  return h;
}

export const INJECT_EVENTS = ['SessionStart', 'UserPromptSubmit', 'SubagentStart'];
