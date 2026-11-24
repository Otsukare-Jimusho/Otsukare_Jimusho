// 테스트 하네스 spawnRetry (qa, 11-20): Windows 일시 오류 EPERM·EBUSY만 짧게 재시도한다
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnRetry } from './helpers/server-harness.js';

// 가짜 spawn: plan[i]가 'spawn'이면 띄우기 성공, 'throw:<code>'면 동기 throw, 'error:<code>'면 'error' 이벤트
function fakeSpawn(plan) {
  const calls = [];
  const fn = (cmd, args, opts) => {
    const step = plan[calls.length] ?? 'spawn';
    calls.push({ cmd, args, opts });
    const [kind, code] = step.split(':');
    if (kind === 'throw') throw Object.assign(new Error(`spawn ${code}`), { code });
    const child = new EventEmitter();
    setImmediate(() => (kind === 'error' ? child.emit('error', Object.assign(new Error(`spawn ${code}`), { code })) : child.emit('spawn')));
    return child;
  };
  return { fn, calls };
}

test('spawnRetry: 바로 뜨면 한 번만 부른다', async () => {
  const s = fakeSpawn(['spawn']);
  const child = await spawnRetry('node', ['a.js'], { cwd: 'x' }, { spawnFn: s.fn, delays: [1, 1] });
  assert.ok(child);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.calls[0], { cmd: 'node', args: ['a.js'], opts: { cwd: 'x' } });
});

test('spawnRetry: EPERM(동기 throw)·EBUSY(error 이벤트)는 기다렸다가 다시 띄운다', async () => {
  const s = fakeSpawn(['throw:EPERM', 'error:EBUSY', 'spawn']);
  const started = Date.now();
  const child = await spawnRetry('node', [], {}, { spawnFn: s.fn, delays: [20, 40] });
  assert.ok(child);
  assert.equal(s.calls.length, 3);
  assert.ok(Date.now() - started >= 55, '두 번 기다림');
});

test('spawnRetry: 재시도 횟수(delays 길이)를 넘으면 마지막 오류를 던진다', async () => {
  const s = fakeSpawn(['error:EPERM', 'error:EPERM', 'error:EPERM', 'spawn']);
  await assert.rejects(spawnRetry('node', [], {}, { spawnFn: s.fn, delays: [1, 1] }), { code: 'EPERM' });
  assert.equal(s.calls.length, 3, '처음 + 재시도 2번');
});

test('spawnRetry: 다른 오류(ENOENT 등)는 재시도하지 않고 바로 던진다', async () => {
  for (const step of ['throw:ENOENT', 'error:EACCES']) {
    const s = fakeSpawn([step, 'spawn']);
    await assert.rejects(spawnRetry('node', [], {}, { spawnFn: s.fn, delays: [1, 1] }), { code: step.split(':')[1] });
    assert.equal(s.calls.length, 1, step);
  }
});

// killStray (qa 11-20): 서버를 끈 뒤 남은 테스트 프로세스를 임시 폴더 기준으로 끈다
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { killStray } from './helpers/server-harness.js';

test('killStray: 임시 폴더(jimusho-*)가 명령줄에 든 프로세스만 끄고, 그 밖의 경로는 건드리지 않는다', { skip: process.platform !== 'win32' && 'Windows 전용' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-killstray-'));
  const other = await mkdtemp(join(tmpdir(), 'qa-other-'));
  let victim, bystander;
  try {
    const script = join(dir, 'idle.mjs'), keep = join(other, 'idle.mjs');
    await writeFile(script, 'setInterval(() => {}, 1 << 30);');
    await writeFile(keep, 'setInterval(() => {}, 1 << 30);');
    victim = spawn(process.execPath, [script], { stdio: 'ignore' });
    bystander = spawn(process.execPath, [keep], { stdio: 'ignore' });
    await Promise.all([once(victim, 'spawn'), once(bystander, 'spawn')]);
    const gone = once(victim, 'exit');
    assert.equal(await killStray(other), 0, 'jimusho-로 시작하지 않는 폴더는 대상이 아니다');
    assert.equal(await killStray('relative/jimusho-x'), 0);
    assert.ok(await killStray(dir) >= 1);
    await gone;
    assert.equal(bystander.exitCode, null, '다른 폴더의 프로세스는 살아 있다');
  } finally {
    for (const p of [victim, bystander]) { try { p?.kill(); } catch {} } // 실패해도 자식이 남아 테스트가 멈추지 않게
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    await rm(other, { recursive: true, force: true }).catch(() => {});
  }
});

// 하네스 env (qa1 퀘스트 W0, 기획서 11.16): 게시판 기본 꺼짐, 시간 env, 물려받은 JIMUSHO_* 버림
import { serverEnv, inheritedEnv, HARNESS_ENV, TIME_ENV } from './helpers/server-harness.js';

test('serverEnv: 기본 JIMUSHO_BOARDS=0, 셸의 JIMUSHO_*(실제 서버 값)는 버린다', () => {
  const base = { PATH: '/bin', JIMUSHO_AGENT_ID: 'real', JIMUSHO_PORT: '4777', JIMUSHO_TOKEN: 't', JIMUSHO_BOARDS: '1' };
  const env = serverEnv({}, base);
  assert.equal(env.JIMUSHO_BOARDS, '0');
  assert.equal(env.PATH, '/bin');
  for (const k of ['JIMUSHO_AGENT_ID', 'JIMUSHO_PORT', 'JIMUSHO_TOKEN']) assert.ok(!(k in env), k);
  assert.deepEqual(inheritedEnv(base), { PATH: '/bin' });
  assert.equal(HARNESS_ENV.JIMUSHO_BOARDS, '0');
});

test('serverEnv: boards·times로 켜고 줄이며, env가 가장 우선한다. 모르는 times 키는 throw', () => {
  const env = serverEnv({ boards: true, times: { planMs: 200, stallMs: 300, boardWaitMs: 400, backoffMs: 50 } }, {});
  assert.equal(env.JIMUSHO_BOARDS, '1');
  assert.equal(env[TIME_ENV.planMs], '200');
  assert.equal(env.JIMUSHO_QUEST_STALL_MS, '300');
  assert.equal(env.JIMUSHO_BOARD_WAIT_MS, '400');
  assert.equal(env.JIMUSHO_BOARD_BACKOFF_MS, '50');
  assert.equal(serverEnv({ boards: true, env: { JIMUSHO_BOARDS: '0' } }, {}).JIMUSHO_BOARDS, '0');
  assert.throws(() => serverEnv({ times: { planMS: 1 } }, {}), /planMS/);
});

// 가짜 게시판 (fake-board.js): 출근 기록 → mcp.json → 비밀값 파일
import { isBoardRun, runRoomId, readBoardSecret, boardAgentId } from './helpers/fake-board.js';

test('fake-board: --mcp-config의 --secret-file에서 비밀값을 읽고 방 id를 찾는다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qa1-fakeboard-'));
  try {
    const room = join(dir, 'data', 'boards', 'r_dev');
    await (await import('node:fs/promises')).mkdir(room, { recursive: true });
    await writeFile(join(room, 'secret-abc'), 'S3CRET\n');
    await writeFile(join(room, 'mcp.json'), JSON.stringify({ mcpServers: { 'jimusho-board': { command: process.execPath, args: ['board-mcp.js', '--secret-file', join(room, 'secret-abc')] } } }));
    const run = { argv: ['--settings', '{}', '--mcp-config', join(room, 'mcp.json'), '--strict-mcp-config'], env: {} };
    assert.equal(isBoardRun(run), true);
    assert.equal(isBoardRun({ argv: ['--settings', '{}'] }), false);
    assert.equal(runRoomId(run), 'r_dev');
    assert.equal(runRoomId({ ...run, env: { JIMUSHO_AGENT_ID: boardAgentId('lobby') } }), 'lobby');
    assert.equal(await readBoardSecret(run), 'S3CRET');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// 가짜 claude stdin 기록 (qa2 요청, AC13c): 서버가 PTY에 쓴 바이트를 raw 그대로 본다
import { startServer } from './helpers/server-harness.js';

test('fakeInput/waitInput: 의뢰 붙여 넣기 바이트(\\x1b[200~…\\x1b[201~ + \\r)를 동료별로 그대로 받는다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const a = await h.hire({ name: '입력확인' });
    const b = await h.hire({ name: '다른동료' });
    // 서버는 SessionStart(쉬는 중)를 받은 뒤 의뢰를 붙여 넣는다
    const sid = a.run.argv[a.run.argv.indexOf('--session-id') + 1] ?? a.run.argv[a.run.argv.indexOf('--resume') + 1];
    await h.postHook(a.id, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    const text = '줄1\n\t탭 · 한글 🙂';
    const from = (await h.fakeInput(a.id)).length;
    h.send({ type: 'order', id: a.id, text, requestId: 'in1' });
    const got = await h.waitInput(a.id, (buf) => buf.includes(Buffer.from('\x1b[201~\r')), { from });
    const s = got.toString('utf8');
    assert.ok(s.includes(`\x1b[200~${text}\x1b[201~`), JSON.stringify(s));
    assert.ok(!s.replace(`\x1b[200~${text}\x1b[201~`, '').includes('\n'), 'raw 모드: \\r이 \\n으로 바뀌지 않는다');
    assert.equal((await h.fakeInput(b.id)).length, 0, '다른 동료의 입력은 섞이지 않는다');
    assert.ok((await h.fakeInput(a.run.pid)).equals(await h.fakeInput(a.id)), 'pid로도 같은 바이트');
  } finally { await h.close(); }
});

// D-P5: 실제 claude 2.1.330처럼 줄바꿈 3개 이상·800자 초과 붙여 넣기는 pasted_content로 감싼다 (dev1 p0-report 실측 바이트)
import { claudePrompt } from './helpers/fake-board.js';

test('claudePrompt: 줄바꿈 2개·800자는 그대로, 줄바꿈 3개·801자는 감싼다. 끝 \\n은 없을 때만 붙고 원문은 바이트 그대로', () => {
  assert.equal(claudePrompt('a\nb\nc'), 'a\nb\nc');
  assert.equal(claudePrompt('x'.repeat(800)), 'x'.repeat(800));
  assert.equal(claudePrompt('a\nb\nc\n', { id: '0f05' }), '\n\n<pasted_content id="0f05">\na\nb\nc\n</pasted_content id="0f05">\n', '끝 \\n이 있으면 더 붙이지 않는다');
  assert.equal(claudePrompt('[퀘스트 q_1]\nb\nc\nd', { id: 'ab12' }), '\n\n<pasted_content id="ab12">\n[퀘스트 q_1]\nb\nc\nd\n</pasted_content id="ab12">\n');
  assert.equal(claudePrompt('\n\nl0\n  l1  \n\nl3\n\n', { id: '13c0' }), '\n\n<pasted_content id="13c0">\n\n\nl0\n  l1  \n\nl3\n\n</pasted_content id="13c0">\n', '앞 줄바꿈·공백·빈 줄·끝 줄바꿈 여러 개 보존');
  assert.match(claudePrompt('y'.repeat(801)), /^\n\n<pasted_content id="([0-9a-f]{4})">\ny{801}\n<\/pasted_content id="\1">\n$/);
  assert.match(claudePrompt('짧음', { wrap: true }), /<pasted_content/);
  assert.equal(claudePrompt('a\nb\nc\nd', { wrap: false }), 'a\nb\nc\nd');
});

// hire(): 출근 방송(status≠offline)까지 기다려, 돌려준 값과 h.agent(id)의 sessionId가 실제 출근 인자와 같다(고용 직후 옛 sessionId 경합)
test('hire(): 돌려준 동료의 sessionId가 가짜 claude 출근 인자의 세션 id와 같다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    for (let i = 0; i < 3; i++) {
      const a = await h.hire({ name: `세션${i}` });
      const sid = a.run.argv[a.run.argv.indexOf('--session-id') + 1] ?? a.run.argv[a.run.argv.indexOf('--resume') + 1];
      assert.notEqual(a.status, 'offline');
      assert.equal(a.sessionId, sid);
      assert.equal(h.agent(a.id).sessionId, sid);
    }
  } finally { await h.close(); }
});
