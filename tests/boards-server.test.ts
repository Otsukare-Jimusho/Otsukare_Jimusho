// dev5 boards — 실제 서버 복사본(가짜 claude) P4 시나리오: 11.8 컨텍스트 정리 · 6.7 상주 권장 기준 안내
//  시나리오 표: dev5-p4-scenarios.md(C-1~10, R-1~5). 게시판 hook·/board/api는 qa1 fake-board, 퀘스트 명령은 qa2 quest-flow 도우미를 쓴다
//  정비 명령(/clear·/compact)은 가짜 claude가 받은 PTY 바이트에서 본다
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, sleep, WAIT_MS } from './helpers/server-harness.js';
import { bootBoard, boardState, boardAfter, waitBatch } from './helpers/fake-board.js';
import type { PublicBoard } from '../server/boards.js';
import { post as postRaw, cmd, quest } from './helpers/quest-flow.js';

// 서버가 WebSocket으로 보낸 JSON 중 이 파일이 읽는 칸
type WsMsg = { type: string; entry?: { text?: { k?: string } }; rooms: RoomRef[] };
type RoomRef = { id: string; name: string };
type H = Awaited<ReturnType<typeof startServer>>;
type FakeBoard = Awaited<ReturnType<typeof bootBoard>>;
type ServerOpts = NonNullable<Parameters<typeof startServer>[0]>;
// quest-flow.js(JS)의 추론 타입에는 기본값 없는 roomId가 빠진다 → 여기서 인자 모양만 적는다
const post = postRaw as (h: H, opts: { roomId?: string; text?: string; title?: string; planFirst?: boolean; participants?: string[]; requestId?: string }) => ReturnType<typeof postRaw>;

const T = { timeout: 120000 };
const FAST = {
  JIMUSHO_BOARD_DEBOUNCE_MS: '20', JIMUSHO_SUMMON_GAP_MS: '20', JIMUSHO_BOARD_BACKOFF_MS: '50,50,50',
  JIMUSHO_BOARD_CLEAR_MS: '300', JIMUSHO_BOARD_SLEEP_MS: '300',
  JIMUSHO_BOARD_CLEAR_QUICK_MS: '100', // D-B4: A·B 정리 대기이자 활성 퀘스트 재확인 간격(기본 1분)
};
const fast = (opts: ServerOpts = {}) => startServer({ boards: true, ...opts, env: { ...FAST, ...(opts.env || {}) } });

// 상태줄 → 게시판 HP (hooks/statusline.js가 보내는 모양)
async function status(h: H, board: FakeBoard, used: number) {
  const res = await fetch(`${h.base}/status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-jimusho-token': h.token, 'x-agent-id': board.agentId },
    body: JSON.stringify({ used_percentage: used }),
  });
  assert.equal(res.status, 204);
}
const inputText = async (h: H, board: FakeBoard) => (await h.fakeInput(board.run)).toString('utf8');
const count = (text: string, cmdText: string) => text.split(cmdText).length - 1;
// 묶음 하나 받아 인증 호출 1번 하고 Stop
async function okTurn(h: H, board: FakeBoard, from: number) {
  await waitBatch(h, board, { from });
  await board.promptSubmit('[batch]');
  await board.questList();
  await board.stop();
}
async function postAndTurn(h: H, board: FakeBoard, opts: { text?: string } = {}) {
  const from = (await h.fakeInput(board.run)).length;
  const ack = await post(h, { roomId: board.roomId, planFirst: false, ...opts });
  assert.equal(ack.ok, true, JSON.stringify(ack));
  await okTurn(h, board, from);
  return ack.questId;
}
const waitFor = async (pred: () => Promise<boolean>, ms = WAIT_MS, what = 'condition') => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return; await sleep(30); }
  throw new Error(`timeout: ${what}`);
};

test('C-1·C-2: 활성 퀘스트가 없어지고 쉬면 /clear 1번 → SessionStart(clear) 뒤 다음 묶음에 상태 요약', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const qid = await postAndTurn(h, board);
    assert.equal(count(await inputText(h, board), '/clear'), 0, '활성 퀘스트가 있는 동안은 정리하지 않는다');
    const c = await cmd(h, 'cancelQuest', { questId: qid });
    assert.equal(c.ok, true, JSON.stringify(c));
    await waitFor(async () => count(await inputText(h, board), '/clear') === 1, WAIT_MS, '/clear');
    await sleep(900);
    assert.equal(count(await inputText(h, board), '/clear'), 1, '한 번만');
    await board.hook({ hook_event_name: 'SessionStart', session_id: 'sid-after-clear', source: 'clear' });
    const from = (await h.fakeInput(board.run)).length;
    const ack = await post(h, { roomId: 'lobby', planFirst: false, text: '두 번째' });
    assert.equal(ack.ok, true);
    const batch = await waitBatch(h, board, { from });
    assert.match(batch, /게시판 상태 요약/, 'clear 뒤 첫 묶음에 digest');
  } finally { await h.close(); }
});

test('C-3: 마지막 턴 때 reviewing이던 퀘스트를 사람이 확인으로 끝내도(게시판 턴 없음) /clear', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const from = (await h.fakeInput(board.run)).length;
    const ack = await post(h, { roomId: 'lobby', planFirst: false });
    await waitBatch(h, board, { from });
    await board.promptSubmit('[batch]');
    const q = quest(h, ack.questId);
    const up = await board.questUpdate({ questId: ack.questId, rev: q.rev, status: 'reviewing', result: { markdown: '끝', files: [] } });
    assert.equal(up.body?.ok, true, up.text);
    await board.stop();
    await sleep(700);
    assert.equal(count(await inputText(h, board), '/clear'), 0, 'reviewing은 활성');
    const cf = await cmd(h, 'confirmQuest', { questId: ack.questId });
    assert.equal(cf.ok, true, JSON.stringify(cf));
    await waitFor(async () => count(await inputText(h, board), '/clear') === 1, WAIT_MS, '/clear after confirm');
  } finally { await h.close(); }
});

test('C-11 (D-B4 A): 퀘스트가 연달아 와 10분 쉼이 없어도, 정리 뒤 끝난 퀘스트 clearAfterQuests건 + 활성 0이면 /clear', T, async () => {
  const h = await fast({
    data: { 'settings.json': JSON.stringify({ boards: { model: 'opus', mode: 'always', clearAfterQuests: 2 } }) },
    env: { JIMUSHO_BOARD_CLEAR_MS: '600000', JIMUSHO_BOARD_CLEAR_QUICK_MS: '300' }, // 10분 규칙은 이 테스트 안에 오지 않는다
  });
  try {
    const board = await bootBoard(h, 'lobby');
    const q1 = await postAndTurn(h, board, { text: '첫 번째' });
    assert.equal((await cmd(h, 'cancelQuest', { questId: q1 })).ok, true);
    await sleep(700);
    assert.equal(count(await inputText(h, board), '/clear'), 0, '1건뿐이면 정리 안 함');
    const q2 = await postAndTurn(h, board, { text: '두 번째' });
    assert.equal((await cmd(h, 'cancelQuest', { questId: q2 })).ok, true);
    await waitFor(async () => count(await inputText(h, board), '/clear') === 1, WAIT_MS, '/clear after 2 quests');
    await h.wait((m: WsMsg) => m.type === 'log' && m.entry?.text?.k === 'qb.boards.tidyClear', 0);
    // 정리 뒤 다시 센다: clear 세션 시작 → 다음 묶음에 digest
    await board.hook({ hook_event_name: 'SessionStart', session_id: 'sid-c11', source: 'clear' });
    const from = (await h.fakeInput(board.run)).length;
    assert.equal((await post(h, { roomId: 'lobby', planFirst: false, text: '세 번째' })).ok, true);
    assert.match(await waitBatch(h, board, { from }), /게시판 상태 요약/);
  } finally { await h.close(); }
});

test('C-5·C-6: 컨텍스트가 줄면 /compact 1번만, 압축이 끝나면 hp를 비우고 다시 낮아지면 1번 더', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    await status(h, board, 75);
    await boardAfter(h, 'lobby', (b: PublicBoard) => b.hp === 25);
    await status(h, board, 78);
    await status(h, board, 80);
    await waitFor(async () => count(await inputText(h, board), '/compact') === 1, WAIT_MS, '/compact');
    await sleep(300);
    assert.equal(count(await inputText(h, board), '/compact'), 1, 'PreCompact 전 중복 없음');
    await board.hook({ hook_event_name: 'PreCompact', trigger: 'manual' });
    await board.hook({ hook_event_name: 'SessionStart', session_id: board.sid, source: 'compact' });
    await board.hook({ hook_event_name: 'PostCompact', trigger: 'manual' });
    await boardAfter(h, 'lobby', (b: PublicBoard) => b.hp === null);
    await sleep(200);
    assert.equal(count(await inputText(h, board), '/compact'), 1, '압축 뒤 옛 잔량으로 다시 보내지 않음');
    await status(h, board, 75);
    await waitFor(async () => count(await inputText(h, board), '/compact') === 2, WAIT_MS, 'second /compact');
  } finally { await h.close(); }
});

test('C-7: 일하는 중에는 /compact를 보내지 않고, 턴이 끝나 쉬면 보낸다', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const from = (await h.fakeInput(board.run)).length;
    const ack = await post(h, { roomId: 'lobby', planFirst: false });
    assert.equal(ack.ok, true);
    await waitBatch(h, board, { from });
    await board.promptSubmit('[batch]');
    await status(h, board, 90);
    await sleep(300);
    assert.equal(count(await inputText(h, board), '/compact'), 0);
    await board.questList();
    await board.stop();
    await waitFor(async () => count(await inputText(h, board), '/compact') === 1, WAIT_MS, '/compact after Stop');
  } finally { await h.close(); }
});

test('C-9: onDemand — 처음엔 sleeping, 게시하면 출근해 전달, 퀘스트가 끝나고 쉬면 다시 sleeping', T, async () => {
  const h = await fast({ data: { 'settings.json': JSON.stringify({ boards: { model: 'opus', mode: 'onDemand' } }) } });
  try {
    await boardAfter(h, 'lobby', (b: PublicBoard) => b.status === 'sleeping');
    const ack = await post(h, { roomId: 'lobby', planFirst: false });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    const board = await bootBoard(h, 'lobby');
    await okTurn(h, board, 0);
    const c = await cmd(h, 'cancelQuest', { questId: ack.questId });
    assert.equal(c.ok, true);
    await boardAfter(h, 'lobby', (b: PublicBoard) => b.status === 'sleeping');
  } finally { await h.close(); }
});

test('R-1·R-2: 상주 수가 maxResident를 넘으면 boardNotice 1번(+로그), 자동으로 줄이지 않고, 방이 더 늘어도 다시 안내하지 않음', T, async () => {
  const h = await fast({ data: { 'settings.json': JSON.stringify({ boards: { model: 'opus', mode: 'always', maxResident: 1 } }) } });
  const makeRoom = async (name: string) => {
    const from = h.messages.length;
    h.send({ type: 'createRoom', name });
    const rm = await h.wait((m: WsMsg) => m.type === 'rooms' && m.rooms.some((r) => r.name === name), from);
    return rm.rooms.find((r: RoomRef) => r.name === name).id;
  };
  try {
    await bootBoard(h, 'lobby');
    const r1 = await makeRoom('상주방');
    await bootBoard(h, r1); // 새 방 게시판도 스스로 출근한다(c665f92)
    const notice = await h.wait((m: WsMsg) => m.type === 'boardNotice', 0);
    assert.deepEqual({ kind: notice.kind, count: notice.count, max: notice.max }, { kind: 'residentOver', count: 2, max: 1 });
    // 자동으로 줄이지 않는다(Q2): 두 게시판 모두 쉬는 중으로 떠 있다
    for (const id of ['lobby', r1]) assert.equal(boardState(h, id)?.status, 'idle', id);
    // R-2: 방이 하나 더 늘어도 다시 안내하지 않는다(서버 프로세스당 1번, D-B2)
    const r2 = await makeRoom('상주방2');
    await bootBoard(h, r2);
    await sleep(300);
    assert.equal(h.messages.filter((m: WsMsg) => m.type === 'boardNotice').length, 1);
    assert.equal(h.messages.filter((m: WsMsg) => m.type === 'log' && m.entry?.text?.k === 'qb.boards.residentOver').length, 1);
  } finally { await h.close(); }
});
