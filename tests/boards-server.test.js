// dev5 boards — 실제 서버 복사본(가짜 claude) P4 시나리오: 11.8 컨텍스트 정리 · 6.7 상주 권장 기준 안내
//  시나리오 표: dev5-p4-scenarios.md(C-1~10, R-1~5). 게시판 hook·/board/api는 qa1 fake-board, 퀘스트 명령은 qa2 quest-flow 도우미를 쓴다
//  정비 명령(/clear·/compact)은 가짜 claude가 받은 PTY 바이트에서 본다
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, sleep, WAIT_MS } from './helpers/server-harness.js';
import { bootBoard, boardState, boardAfter, waitBatch } from './helpers/fake-board.js';
import { post, cmd, quest, SKIP } from './helpers/quest-flow.js';

const T = { timeout: 120000 };
// 퀘스트 명령(postQuest·cancelQuest·confirmQuest)이 필요한 시나리오는 index.js P2 연결 전까지 qa2와 같은 스위치로 건너뛴다
const TQ = { ...T, skip: SKIP };
const FAST = {
  JIMUSHO_BOARD_DEBOUNCE_MS: '20', JIMUSHO_SUMMON_GAP_MS: '20', JIMUSHO_BOARD_BACKOFF_MS: '50,50,50',
  JIMUSHO_BOARD_CLEAR_MS: '300', JIMUSHO_BOARD_SLEEP_MS: '300',
};
const fast = (opts = {}) => startServer({ boards: true, ...opts, env: { ...FAST, ...(opts.env || {}) } });

// 상태줄 → 게시판 HP (hooks/statusline.js가 보내는 모양)
async function status(h, board, used) {
  const res = await fetch(`${h.base}/status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-jimusho-token': h.token, 'x-agent-id': board.agentId },
    body: JSON.stringify({ used_percentage: used }),
  });
  assert.equal(res.status, 204);
}
const inputText = async (h, board) => (await h.fakeInput(board.run)).toString('utf8');
const count = (text, cmdText) => text.split(cmdText).length - 1;
// 묶음 하나 받아 인증 호출 1번 하고 Stop
async function okTurn(h, board, from) {
  await waitBatch(h, board, { from });
  await board.promptSubmit('[batch]');
  await board.questList();
  await board.stop();
}
async function postAndTurn(h, board, opts = {}) {
  const from = (await h.fakeInput(board.run)).length;
  const ack = await post(h, { roomId: board.roomId, planFirst: false, ...opts });
  assert.equal(ack.ok, true, JSON.stringify(ack));
  await okTurn(h, board, from);
  return ack.questId;
}
const waitFor = async (pred, ms = WAIT_MS, what = 'condition') => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return; await sleep(30); }
  throw new Error(`timeout: ${what}`);
};

test('C-1·C-2: 활성 퀘스트가 없어지고 쉬면 /clear 1번 → SessionStart(clear) 뒤 다음 묶음에 상태 요약', TQ, async () => {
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

test('C-3: 마지막 턴 때 reviewing이던 퀘스트를 사람이 확인으로 끝내도(게시판 턴 없음) /clear', TQ, async () => {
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

test('C-5·C-6: 컨텍스트가 줄면 /compact 1번만, 압축이 끝나면 hp를 비우고 다시 낮아지면 1번 더', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    await status(h, board, 75);
    await boardAfter(h, 'lobby', (b) => b.hp === 25);
    await status(h, board, 78);
    await status(h, board, 80);
    await waitFor(async () => count(await inputText(h, board), '/compact') === 1, WAIT_MS, '/compact');
    await sleep(300);
    assert.equal(count(await inputText(h, board), '/compact'), 1, 'PreCompact 전 중복 없음');
    await board.hook({ hook_event_name: 'PreCompact', trigger: 'manual' });
    await board.hook({ hook_event_name: 'SessionStart', session_id: board.sid, source: 'compact' });
    await board.hook({ hook_event_name: 'PostCompact', trigger: 'manual' });
    await boardAfter(h, 'lobby', (b) => b.hp === null);
    await sleep(200);
    assert.equal(count(await inputText(h, board), '/compact'), 1, '압축 뒤 옛 잔량으로 다시 보내지 않음');
    await status(h, board, 75);
    await waitFor(async () => count(await inputText(h, board), '/compact') === 2, WAIT_MS, 'second /compact');
  } finally { await h.close(); }
});

test('C-7: 일하는 중에는 /compact를 보내지 않고, 턴이 끝나 쉬면 보낸다', TQ, async () => {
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

test('C-9: onDemand — 처음엔 sleeping, 게시하면 출근해 전달, 퀘스트가 끝나고 쉬면 다시 sleeping', TQ, async () => {
  const h = await fast({ data: { 'settings.json': JSON.stringify({ boards: { model: 'opus', mode: 'onDemand' } }) } });
  try {
    await boardAfter(h, 'lobby', (b) => b.status === 'sleeping');
    const ack = await post(h, { roomId: 'lobby', planFirst: false });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    const board = await bootBoard(h, 'lobby');
    await okTurn(h, board, 0);
    const c = await cmd(h, 'cancelQuest', { questId: ack.questId });
    assert.equal(c.ok, true);
    await boardAfter(h, 'lobby', (b) => b.status === 'sleeping');
  } finally { await h.close(); }
});

test('R-1: 상주 수가 maxResident를 넘으면 안내 로그 1번, 자동으로 줄이지 않음 (boardNotice 방송은 dev4 연결 뒤)', T, async () => {
  const h = await fast({ data: { 'settings.json': JSON.stringify({ boards: { model: 'opus', mode: 'always', maxResident: 1 } }) } });
  try {
    const from = h.messages.length;
    h.send({ type: 'createRoom', name: '상주방' });
    const rm = await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.name === '상주방'), from);
    const roomId = rm.rooms.find((r) => r.name === '상주방').id;
    await bootBoard(h, roomId); // 새 방 게시판도 스스로 출근한다(c665f92)
    assert.equal(boardState(h, 'lobby') ? true : false, true);
    await h.wait((m) => m.type === 'log' && m.entry?.text?.k === 'qb.boards.residentOver', 0);
    const n = h.messages.filter((m) => m.type === 'log' && m.entry?.text?.k === 'qb.boards.residentOver').length;
    assert.equal(n, 1);
    const notice = h.messages.find((m) => m.type === 'boardNotice');
    if (notice) assert.deepEqual([notice.kind, notice.count, notice.max], ['residentOver', 2, 1]);
  } finally { await h.close(); }
});
