// 게시판 세션 수락 테스트 — AC1·AC2·AC13 (기획서 9.1, 11.1·11.8·11.16, decisions Q1=로비 포함) — 소유: qa1
//  가정(서버 연결 전): 게시판 출근 = 가짜 claude 기록 중 argv에 --mcp-config가 있는 것(fake-board.js),
//  공개 상태 = snapshot.boards / {type:'board', board}, snapshot.features.boards
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';
import { BOARD_SKIP, boardRuns, waitBoardRun, bootBoard, boardState, boardAgentId, normalizeArgv } from './helpers/fake-board.js';

const T = { timeout: 120000 };
const room = (id, name, extra = {}) => ({ id, name, rules: '', rulesRev: 0, prevRules: null, order: 1, createdAt: 1, deletedAt: null, ...extra });
const roomsJson = (...rooms) => ({ officeRules: null, mapLayout: 'grid', bundles: [], templates: [], rooms: [{ id: 'lobby', name: null, order: 0 }, ...rooms] });

test('AC1 방 N개 + 로비 → 서버 시작 때 게시판 N+1개 출근(동료 0명이어도), SessionStart 뒤 idle. 정지한 게시판은 빠지고 down(user)', T, async () => {
  const data = {
    'rooms.json': roomsJson(room('r_a', 'A팀'), room('r_b', 'B팀', { order: 2 }), room('r_c', 'C팀', { order: 3 })),
    'boards.json': { version: 1, boards: { r_c: { sessionId: 'c0ffee00-0000-4000-8000-000000000000', hasHistory: false, stoppedByUser: true, recordedPrompt: null } } },
  };
  const h = await startServer({ boards: true, data });
  try {
    const snap = await h.snapshot();
    assert.equal(snap.features?.boards, true);
    assert.equal(snap.agents.length, 0, '동료 0명');
    for (const roomId of ['lobby', 'r_a', 'r_b']) {
      const run = await waitBoardRun(h, roomId);
      assert.equal(run.env.JIMUSHO_AGENT_ID, boardAgentId(roomId));
      await bootBoard(h, roomId);
      assert.equal(boardState(h, roomId).status, 'idle', roomId);
    }
    assert.equal((await boardRuns(h, 'r_c')).length, 0, '게시판 정지한 방은 출근하지 않는다');
    assert.equal(boardState(h, 'r_c').status, 'down');
    assert.equal(boardState(h, 'r_c').downReason, 'user');
    assert.equal((await boardRuns(h)).length, 3);
  } finally { await h.close(); }
});

test('AC1 서버가 뜬 뒤 만든 방·복원한 방의 게시판도 바로 출근한다. 지운 방의 게시판은 퇴근', { ...T, skip: process.env.QA_BOARD_LIVE === '1' ? false : 'dev5 01c8d1d 병합 뒤 켠다(시작 뒤 만든 방 게시판 출근)' }, async () => {
  const h = await startServer({ boards: true, env: { JIMUSHO_SUMMON_GAP_MS: '50' } });
  try {
    await bootBoard(h, 'lobby');
    const from = h.send({ type: 'createRoom', name: '새 방' });
    const roomId = (await h.wait((x) => x.type === 'rooms' && x.rooms.some((r) => r.name === '새 방' && !r.deletedAt), from)).rooms.find((r) => r.name === '새 방').id;
    const run = await waitBoardRun(h, roomId);
    assert.equal(run.env.JIMUSHO_AGENT_ID, boardAgentId(roomId));
    await bootBoard(h, roomId);
    h.send({ type: 'deleteRoom', roomId });
    await h.wait((x) => x.type === 'rooms' && x.rooms.some((r) => r.id === roomId && r.deletedAt));
    const del = h.messages.length;
    h.send({ type: 'restoreRoom', roomId });
    await h.wait((x) => x.type === 'rooms' && x.rooms.some((r) => r.id === roomId && !r.deletedAt), del);
    await waitBoardRun(h, roomId, { skip: 1 });
  } finally { await h.close(); }
});

test('AC2 게시판은 방 인원 한도·동료 목록·XP·결과 목록에 들어가지 않는다 — 게시판 턴 40번에도 doneTasks 불변', T, async () => {
  const h = await startServer({ boards: true, data: { 'rooms.json': roomsJson(room('r_a', 'A팀')) } });
  try {
    const board = await bootBoard(h, 'r_a');
    // 방 인원 한도(8): 게시판이 있어도 동료 8명을 고용할 수 있다
    for (let i = 0; i < 8; i++) await h.hire({ name: `동료${i}`, roomId: 'r_a', offline: true });
    const snap = h.messages.filter((m) => m.type === 'agent').map((m) => m.agent.id);
    assert.ok(!snap.includes(boardAgentId('r_a')), '게시판은 agent 방송에 나오지 않는다');
    const tasksBefore = await h.readData('tasks.json');
    const logsBefore = h.messages.filter((m) => m.type === 'log').length;
    for (let i = 0; i < 40; i++) {
      await board.promptSubmit(`[오츠카레 사무소 · 게시판 이벤트 · 묶음 b_t${i}]`);
      await board.questList();
      await board.stop();
    }
    assert.deepEqual(await h.readData('tasks.json'), tasksBefore, 'doneTasks(tasks.json) 그대로');
    assert.equal(h.messages.filter((m) => m.type === 'doneTasks' || m.type === 'tasks').length, 0, '결과 목록 방송 없음');
    const boardLogs = h.messages.filter((m) => m.type === 'log').slice(logsBefore).map((m) => m.entry ?? m);
    assert.ok(boardLogs.every((e) => e.agentId == null), '게시판 로그는 agentId null(로그 동료 필터에 걸리지 않음)');
    assert.ok(!h.messages.some((m) => m.type === 'cue' && m.id === boardAgentId('r_a')), '연출 신호 없음');
    assert.ok(!(await h.readData('agents.json')).some((a) => a.id === boardAgentId('r_a')), 'agents.json에 없음');
  } finally { await h.close(); }
});

test('AC13 하니스 기본값(JIMUSHO_BOARDS=0): 게시판 출근 없음, features.boards 꺼짐', T, async () => {
  const h = await startServer({ data: { 'rooms.json': roomsJson(room('r_a', 'A팀')) } });
  try {
    const snap = await h.snapshot();
    assert.notEqual(snap.features?.boards, true);
    await h.hire({ name: '동료', roomId: 'r_a' });
    assert.equal((await boardRuns(h)).length, 0);
  } finally { await h.close(); }
});

test('AC13 게시판이 아닌 동료의 실행 인자는 기능을 켜도 바이트 동일(로비·잠금 방)', T, async () => {
  const data = { 'rooms.json': roomsJson(room('r_locked', '잠긴 방', { locks: { presets: ['noEdit'], rules: ['Bash(git push *)'] } })) };
  const argsOf = async (boards) => {
    const h = await startServer({ boards, data });
    try {
      const out = [];
      for (const [name, roomId] of [['로비동료', undefined], ['잠긴동료', 'r_locked']]) {
        const a = await h.hire({ name, ...(roomId ? { roomId } : {}) });
        out.push(normalizeArgv(a.run.argv, h.dir));
      }
      return out;
    } finally { await h.close(); }
  };
  const off = await argsOf(false);
  const on = await argsOf(true);
  assert.deepEqual(on.map((a) => Buffer.from(JSON.stringify(a))), off.map((a) => Buffer.from(JSON.stringify(a))));
  for (const argv of on) {
    assert.ok(!argv.includes('--mcp-config') && !argv.includes('--tools') && !argv.includes('--model'), '게시판 전용 인자가 동료에 붙지 않는다');
  }
});
