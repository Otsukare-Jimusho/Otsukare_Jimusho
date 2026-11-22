// 게시판 실행 인자 수락 테스트 — AC13b·AC13d·AC13f (기획서 11.2·11.3·11.15, decisions D-P1) — 소유: qa1
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startServer } from './helpers/server-harness.js';
import { BOARD_DENY_MCP } from '../server/summon-args.js';
import { BOARD_SKIP, boardRuns, waitBoardRun, bootBoard, boardState, boardAfter, readMcpConfig, readBoardSecret, argAfter2 as arg } from './helpers/fake-board.js';

const T = { timeout: 120000 };
const GAP = { JIMUSHO_SUMMON_GAP_MS: '50' }; // 차례 출근 간격(기본 700ms × 방 수)을 줄인다
const room = (id, name, extra = {}) => ({ id, name, rules: '', rulesRev: 0, prevRules: null, order: 1, createdAt: 1, deletedAt: null, ...extra });
const roomsJson = (...rooms) => ({ officeRules: null, mapLayout: 'grid', bundles: [], templates: [], rooms: [{ id: 'lobby', name: null, order: 0 }, ...rooms] });
const settingsOf = (run) => JSON.parse(arg(run.argv, '--settings'));
const all = (argv, flag) => argv.flatMap((x, i) => (x === flag ? [argv[i + 1]] : []));

// 게시판을 다시 출근시키고 새 출근 기록을 받는다
//  첫 출근(차례 출근)을 먼저 기다린다 → 첫 출근과 다시 출근이 겹쳐 어느 기록이 "새 출근"인지 흐려지지 않게
async function restartBoard(h, roomId) {
  await waitBoardRun(h, roomId);
  const before = (await boardRuns(h, roomId)).length;
  h.send({ type: 'boardControl', roomId, action: 'restart' });
  return waitBoardRun(h, roomId, { skip: before });
}

test('AC13b 허용 목록·strict MCP·dontAsk·방 잠금 deny 합산 + D-P1 빌트인 MCP deny(BOARD_DENY_MCP), 비밀값은 인자·mcp.json에 없다', T, async () => {
  const data = { 'rooms.json': roomsJson(room('r_locked', '잠긴 방', { locks: { presets: ['noWeb'], rules: ['Bash(git push *)'] } })) };
  const h = await startServer({ boards: true, data, env: GAP });
  try {
    for (const [roomId, wantLocks] of [['r_locked', ['Bash(git push *)', 'WebFetch', 'WebSearch']], ['lobby', []]]) {
      const run = await waitBoardRun(h, roomId);
      const argv = run.argv;
      assert.equal(arg(argv, '--tools'), 'Read,Grep,Glob', roomId);
      assert.ok(argv.includes('--strict-mcp-config'), roomId);
      assert.equal(arg(argv, '--allowedTools'), 'mcp__jimusho-board', roomId);
      assert.equal(arg(argv, '--permission-mode'), 'dontAsk', roomId);
      assert.equal(all(argv, '--settings').length, 1);
      const deny = settingsOf(run).permissions?.deny ?? [];
      assert.ok(BOARD_DENY_MCP.includes('mcp__easel'), 'D-P1 목록에 easel'); // 목록이 비어 검사가 무의미해지지 않게
      for (const r of [...wantLocks, ...BOARD_DENY_MCP]) assert.ok(deny.includes(r), `${roomId}: deny에 ${r}`);
      assert.ok(settingsOf(run).hooks, 'hook 설정은 그대로 있다');
      assert.ok(arg(argv, '--append-system-prompt'), '게시판 프롬프트');
      assert.ok(arg(argv, '--session-id') || arg(argv, '--resume'));
      const { json, secretFile } = await readMcpConfig(run);
      const srv = Object.values(json.mcpServers)[0];
      assert.equal(srv.command, process.execPath);
      assert.ok(srv.args.some((x) => /board-mcp\.js$/.test(x)));
      const secret = await readBoardSecret(run);
      assert.match(secret, /^[0-9a-f]{64}$/, '32바이트 hex');
      assert.ok(!JSON.stringify(argv).includes(secret), '비밀값은 명령줄에 없다');
      assert.ok(!JSON.stringify(json).includes(secret), '비밀값은 mcp.json에 없다');
      assert.ok(!Object.values(run.env).includes(secret), '비밀값은 env에 없다');
      assert.ok(secretFile.includes(join('data', 'boards', roomId)), 'data/boards/<roomId>/ 아래');
    }
  } finally { await h.close(); }
});

test('AC13f 경로 잠금(Read(…) 등)이 있는 방의 게시판에는 --add-dir이 없고 readScopeLimited. 없는 방은 소속 동료 cwd를 --add-dir', T, async () => {
  const data = { 'rooms.json': roomsJson(
    room('r_path', '경로 잠금 방', { locks: { presets: [], rules: ['Read(./secret/**)'] } }),
    room('r_open', '열린 방', { order: 2 }),
  ) };
  const h = await startServer({ boards: true, data, env: GAP });
  try {
    const deep = (n) => join(h.dir, 'workspace', n, 'proj');
    for (const [n, roomId] of [['p', 'r_path'], ['o', 'r_open']]) {
      await mkdir(deep(n), { recursive: true });
      await h.hire({ name: `동료${n}`, roomId, cwd: deep(n), offline: true });
    }
    const locked = await restartBoard(h, 'r_path');
    assert.equal(all(locked.argv, '--add-dir').length, 0, '경로 잠금 방에는 --add-dir 없음');
    await bootBoard(h, 'r_path', { skip: 1 });
    assert.equal(boardState(h, 'r_path').readScopeLimited, true);
    const open = await restartBoard(h, 'r_open');
    assert.deepEqual(all(open.argv, '--add-dir'), [deep('o')], '소속 동료 cwd');
  } finally { await h.close(); }
});

test('AC13d 게시판 모델: 값이 있고 default가 아닐 때만 --model. 동료에는 붙지 않는다. 쉬는 중 변경은 바로 새 대화로', T, async () => {
  const data = {
    'rooms.json': roomsJson(room('r_a', 'A팀'), room('r_def', '기본값 방', { order: 2 })),
    'settings.json': { boards: { model: 'sonnet' } },
    'boards.json': { version: 1, boards: { r_def: { sessionId: 'd0d0d0d0-0000-4000-8000-000000000000', hasHistory: false, model: 'default', recordedPrompt: null } } },
  };
  const h = await startServer({ boards: true, data, env: GAP });
  try {
    const a = await waitBoardRun(h, 'r_a');
    assert.equal(arg(a.argv, '--model'), 'sonnet', '전역 모델');
    const d = await waitBoardRun(h, 'r_def');
    assert.ok(!d.argv.includes('--model'), "방별 'default'면 --model 없음");
    // 동료는 r_def에 고용한다: r_a에 고용하면 D-B5로 r_a 게시판이 곧바로 다시 출근해(의도된 동작) 아래 모델 변경 출근과 섞인다
    const peerRun = (await h.hire({ name: '동료', roomId: 'r_def' })).run;
    assert.ok(!peerRun.argv.includes('--model'), '동료 인자에는 --model 없음');
    // 쉬는 중 변경 → 즉시 새 대화(새 session id, --resume 아님)
    const board = await bootBoard(h, 'r_a');
    const from = h.messages.length;
    h.send({ type: 'boardSetModel', roomId: 'r_a', model: 'opus' });
    const next = await waitBoardRun(h, 'r_a', { skip: 1 });
    assert.equal(arg(next.argv, '--model'), 'opus');
    assert.ok(!next.argv.includes('--resume'), '새 대화');
    assert.notEqual(arg(next.argv, '--session-id'), board.sid);
    await boardAfter(h, 'r_a', (b) => b.model === 'opus', from);
  } finally { await h.close(); }
});

// D-B5(9.3 실측): 잠금·소속 폴더가 바뀌면 쉬는 게시판은 곧바로 같은 대화(--resume)로 다시 출근해 새 인자를 쓴다. 일하는 중이면 그 턴이 끝난 뒤
const DB5_SKIP = { ...T, skip: process.env.QA_BOARD_LIVE === '1' ? false : 'D-B5(dev5 onLaunchChanged·dev4 refreshBoardsPending) 병합 뒤 켠다' };

test('D-B5 쉬는 게시판: 방 잠금을 바꾸면 곧바로 --resume <같은 sid>로 다시 출근하고 새 deny를 쓴다', DB5_SKIP, async () => {
  const h = await startServer({ boards: true, data: { 'rooms.json': roomsJson(room('r_a', 'A팀')) }, env: GAP });
  try {
    const board = await bootBoard(h, 'r_a');
    await board.promptSubmit('[외부]'); await board.stop(); // hasHistory → 다음 출근은 resume
    h.send({ type: 'updateRoom', roomId: 'r_a', locks: { presets: ['noWeb'], rules: [] } });
    const next = await waitBoardRun(h, 'r_a', { skip: 1 });
    assert.equal(arg(next.argv, '--resume'), board.sid, '같은 대화');
    const deny = settingsOf(next).permissions?.deny ?? [];
    for (const r of ['WebFetch', 'WebSearch']) assert.ok(deny.includes(r), `새 잠금 ${r}`);
    await bootBoard(h, 'r_a', { skip: 1 });
    assert.equal(boardState(h, 'r_a').locksPending, false);
  } finally { await h.close(); }
});

test('D-B5 일하는 게시판: 소속 동료가 늘면 dirsPending, 그 턴이 끝난 뒤 --add-dir을 붙여 다시 출근', DB5_SKIP, async () => {
  const h = await startServer({ boards: true, data: { 'rooms.json': roomsJson(room('r_a', 'A팀')) }, env: GAP });
  try {
    const board = await bootBoard(h, 'r_a');
    await board.promptSubmit('[외부]'); // 일하는 중
    const cwd = join(h.dir, 'workspace', 'm', 'proj');
    await mkdir(cwd, { recursive: true });
    const from = h.messages.length;
    await h.hire({ name: '새동료', roomId: 'r_a', cwd, offline: true });
    await boardAfter(h, 'r_a', (b) => b.dirsPending === true, from);
    assert.equal((await boardRuns(h, 'r_a')).length, 1, '일하는 동안은 다시 출근하지 않는다');
    await board.stop();
    const next = await waitBoardRun(h, 'r_a', { skip: 1 });
    assert.deepEqual(all(next.argv, '--add-dir'), [cwd]);
    assert.equal(arg(next.argv, '--resume'), board.sid, '같은 대화');
  } finally { await h.close(); }
});
