// 서버 통합 테스트 공용 하네스: 임시 폴더에 server/public/hooks/packs를 복사해 실제 server/index.js를 띄운다.
// PTY(claude)는 띄우지 않는다 — 퇴근(offline) 상태 동료를 data/agents.json에 미리 넣고 HTTP로 hook만 보낸다 → Windows에서도 돈다.
// 사용:
//   const s = await startServer({ agents: [agent({ id: 'a1' })], rooms: {...} });
//   await s.post('/hook', { hook_event_name: 'SessionStart' }, { agentId: 'a1' });
//   const r = await s.emit({ hook_event_name: 'UserPromptSubmit' }, { agentId: 'a1' });  // hooks/emit.js 실행
//   s.readData('agents.json');  await s.stop();
import { mkdtemp, cp, symlink, writeFile, mkdir, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

export const PROJECT = resolve(import.meta.dirname, '..', '..');
export const HOOK_TOKEN = 'hook-test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextPort = 37000 + (process.pid % 15000);

// 저장 형식 그대로의 퇴근 상태 동료 (필요한 필드만 덮어쓴다)
export const agent = (over = {}) => ({
  id: 'a1', name: '검증', job: { preset: 'developer' }, role: '', cwd: PROJECT, sessionId: 's1', hasHistory: true,
  xp: 0, createdAt: 1, queue: [], ...over,
});

// agents: data/agents.json 배열, data: { '파일명': 값 } 추가 데이터 파일(rooms.json 등), env: 서버 환경 변수 추가
export async function startServer({ agents = [], data = {}, env = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-srv-'));
  await Promise.all(['server', 'public', 'hooks', 'packs'].map((p) => cp(join(PROJECT, p), join(dir, p), { recursive: true })));
  await symlink(join(PROJECT, 'node_modules'), join(dir, 'node_modules'), 'junction');
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await mkdir(join(dir, 'data'));
  await writeFile(join(dir, 'data', 'agents.json'), JSON.stringify(agents));
  for (const [name, value] of Object.entries(data)) await writeFile(join(dir, 'data', name), typeof value === 'string' ? value : JSON.stringify(value));

  const port = nextPort++;
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), JIMUSHO_HOOK_TOKEN: HOOK_TOKEN, CLAUDE_BIN: 'nonexistent-claude', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let stdout = '';
  let exited = null;
  proc.stderr.on('data', (d) => (stderr += d));
  proc.stdout.on('data', (d) => (stdout += d));
  proc.once('exit', (code) => (exited = code ?? 'signal'));

  const stop = async () => {
    if (exited === null) { proc.kill(); await once(proc, 'exit').catch(() => {}); }
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  };

  // listen 될 때까지 기다린다 (첫 stdout은 listen 전에 나올 수 있다)
  for (let i = 0; ; i++) {
    if (exited !== null) { await stop(); throw new Error(`server exited ${exited}: ${stderr}`); }
    if (i > 200) { await stop(); throw new Error(`server not listening: ${stderr}`); }
    try { await fetch(`${base}/pack/manifest.json`); break; } catch { await sleep(50); }
  }

  // body: 객체면 JSON으로, 문자열이면 그대로. token: false면 토큰 헤더 생략
  const post = (path, body, { agentId = 'a1', token = HOOK_TOKEN, headers = {} } = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { ...(token === false ? {} : { 'x-jimusho-token': token }), ...(agentId ? { 'x-agent-id': agentId } : {}), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  // 이 서버를 향해 실제 hooks/emit.js를 실행한다 → { code, stdout, stderr, ms }
  const emit = (input, { agentId = 'a1', token = HOOK_TOKEN, env: extra = {} } = {}) =>
    new Promise((done) => {
      const started = Date.now();
      const child = spawn(process.execPath, [join(dir, 'hooks', 'emit.js')], {
        env: { ...process.env, JIMUSHO_AGENT_ID: agentId, JIMUSHO_PORT: String(port), JIMUSHO_TOKEN: token, ...extra },
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (c) => (out += c));
      child.stderr.on('data', (c) => (err += c));
      child.on('close', (code) => done({ code, stdout: out, stderr: err, ms: Date.now() - started }));
      child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
    });

  const readData = (name) => JSON.parse(readFileSync(join(dir, 'data', name), 'utf8'));

  return { dir, port, base, post, emit, readData, stop, stderr: () => stderr, stdout: () => stdout };
}
