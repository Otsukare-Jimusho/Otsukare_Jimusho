// 게시판 수명주기·복구·타이머 수락 테스트 — AC17·AC11(a)(a2)·AC16 (기획서 11.3·11.4·11.8·11.10 끝, decisions D-B1) — 소유: qa1
//  가짜 게시판 프로토콜: 출근 기록 → 비밀값 → /board/api 직접 호출, hook은 postHook, 묶음은 h.fakeInput(PTY 바이트)으로 본다
//  퀘스트 게시·조회는 qa2 quest-flow.js 도우미를 빌려 쓴다(같은 WS 계약)
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, removeDir, sleep } from './helpers/server-harness.js';
import { BOARD_SKIP, boardRuns, waitBoardRun, bootBoard, boardState, boardAfter, waitBatch, connectBoard, callBoardApi, argAfter2 as arg } from './helpers/fake-board.js';
import { post, questAfter, statusIs } from './helpers/quest-flow.js';

const T = { timeout: 120000 };
// 짧은 시간 env: 크래시 백오프·failure 재전송 간격, 사용 한도 대기, 디바운스
const FAST = { JIMUSHO_BOARD_BACKOFF_MS: '50,50,50', JIMUSHO_BOARD_TRANSIENT_MS: '100', JIMUSHO_BOARD_DEBOUNCE_MS: '20', JIMUSHO_SUMMON_GAP_MS: '20' };
const fast = (opts = {}) => startServer({ boards: true, ...opts, env: { ...FAST, ...(opts.env || {}) } });
const killRun = (run) => { try { process.kill(run.pid, 'SIGKILL'); } catch {} };
const batchCount = async (h, board) => ((await h.fakeInput(board.run)).toString('latin1').match(/\x1b\[200~/g) || []).length;

// 게시: 로비 퀘스트 하나 → 게시판에 묶음이 간다. 돌려주는 값: { questId, batch }
async function postAndBatch(h, board, text = '소개 글 써 줘') {
  const from = (await h.fakeInput(board.run)).length;
  const ack = await post(h, { roomId: board.roomId, text });
  assert.equal(ack.ok, true, JSON.stringify(ack));
  const batch = await waitBatch(h, board, { from });
  return { questId: ack.questId, batch };
}
// 정상 턴: 묶음 받음 → 인증된 호출 1번 → Stop
async function okTurn(board) {
  await board.promptSubmit('[batch]');
  await board.questList();
  await board.stop();
}

test('AC17 크래시 백오프: 앱이 끄지 않은 종료는 다시 출근, 10분 안에 3번째 크래시면 down(crash). 보내지 못한 이벤트는 남는다', T, async () => {
  const h = await fast();
  try {
    let run = await waitBoardRun(h, 'lobby');
    for (let i = 1; i <= 2; i++) {
      killRun(run);
      run = await waitBoardRun(h, 'lobby', { skip: i });
    }
    const from = h.messages.length;
    killRun(run);
    await boardAfter(h, 'lobby', (b) => b.status === 'down' && b.downReason === 'crash', from);
    const ack = await post(h, { roomId: 'lobby' });
    assert.equal(ack.ok, true, 'down이어도 게시는 받아서 대기(AC3)');
    assert.equal((await boardRuns(h, 'lobby')).length, 3, 'down 뒤에는 다시 출근하지 않는다');
    // 다시 출근(사람) → 풀리고 쌓인 이벤트가 간다
    h.send({ type: 'boardControl', roomId: 'lobby', action: 'start' });
    const board = await bootBoard(h, 'lobby', { skip: 3 });
    assert.match(await waitBatch(h, board), /quest\.posted|q_/);
  } finally { await h.close(); }
});

test('AC17 폴더 신뢰 거부 → 바로 down(trust), 다시 출근하지 않는다', T, async () => {
  // 가짜 claude가 실제 2.1.330 신뢰 화면 원문(dev1 fixture)을 그린다 → 서버가 waiting(trust)로 알아본다 → 화면이 거부를 보낸다
  // fileURLToPath: Windows에서 URL.pathname은 '/C:/…'라 가짜 claude가 화면 파일을 읽지 못한다
  const h = await fast({ fakeScreen: { file: fileURLToPath(new URL('./fixtures/trust-folder-2.1.330.txt', import.meta.url)) } });
  try {
    await waitBoardRun(h, 'lobby');
    await boardAfter(h, 'lobby', (b) => b.status === 'waiting' && b.waitingKind === 'trust');
    const from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: false });
    await boardAfter(h, 'lobby', (b) => b.status === 'down' && b.downReason === 'trust', from);
    await sleep(300); // 백오프(50ms)가 몇 번 지날 시간 동안 다시 출근하지 않음을 본다(부재 확인이라 조건 대기가 불가)
    assert.equal((await boardRuns(h, 'lobby')).length, 1);
  } finally { await h.close(); }
});

test('AC1·A-13 연속 신뢰 화면(시작 폴더 → --add-dir): 화면마다 확인 필요(trust), 승인하면 커서를 Yes로 옮겨 Enter, 끝나면 idle', T, async () => {
  const fx = (f) => fileURLToPath(new URL(`./fixtures/${f}`, import.meta.url));
  // cursorDelayMs: 실제처럼 화면 글이 먼저, 커서는 0.6초 뒤(그 사이 앞 화면 커서로 Enter를 보내면 이 테스트가 잡는다)
  const h = await fast({ fakeScreen: { files: [fx('trust-folder-2.1.330.txt'), fx('trust-adddir-2.1.330.txt')], cursorDelayMs: 600 } });
  try {
    const run = await waitBoardRun(h, 'lobby');
    const k = (b) => b.waitingMessage?.k ?? b.waitingMessage;
    await boardAfter(h, 'lobby', (b) => b.status === 'waiting' && b.waitingKind === 'trust' && k(b) === 'qb.board.trustFolder');
    let from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: true });
    await boardAfter(h, 'lobby', (b) => b.status === 'waiting' && b.waitingKind === 'trust' && k(b) === 'qb.board.trustAddDir', from);
    from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: true });
    await boardAfter(h, 'lobby', (b) => b.status === 'booting', from);
    // 화면 원문(fixture)에 든 단말기 정보 요청(ESC[c)에 Windows ConPTY가 응답(ESC[?61;…c)을 입력으로 넣는다 → 서버가 보낸 키만 비교
    const keysOf = (buf) => buf.toString('latin1').replace(/\x1b\[\?[\d;]*c/g, '');
    // booting 방송은 서버가 마지막 Enter를 쓰는 때에 나가고, 가짜 claude가 그 입력을 기록하는 건 조금 뒤다(PC가 바쁘면 더 늦다)
    //  → Enter 2번이 다 기록될 때까지 기다린 뒤 순서를 비교한다(못 기다리면 그때 입력으로 비교해 실패를 보인다)
    await h.waitInput(run, (b) => (keysOf(b).match(/\r/g) || []).length >= 2, { timeoutMs: 5000 }).catch(() => {});
    const keys = keysOf(await h.fakeInput(run));
    assert.equal(keys, '\x1b[B\r\x1b[B\r', '화면마다 ↓(No → Yes) 한 번, Enter 한 번 — 앞 화면의 커서로 일찍 Enter를 보내지 않는다');
    const board = await connectBoard(h, 'lobby', { run });
    await board.sessionStart();
    await boardAfter(h, 'lobby', (b) => b.status === 'idle');
  } finally { await h.close(); }
});

test('AC17 StopFailure model_not_found → down(model), outbox 유지. 모델을 바꾸면 새 대화로 출근해 같은 이벤트를 받는다', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    await board.promptSubmit('[batch]');
    const from = h.messages.length;
    await board.stopFailure('model_not_found');
    await boardAfter(h, 'lobby', (b) => b.status === 'down' && b.downReason === 'model', from);
    h.send({ type: 'boardSetModel', roomId: 'lobby', model: 'default' });
    const next = await bootBoard(h, 'lobby', { skip: 1 });
    assert.ok(!next.run.argv.includes('--resume'), '새 대화');
    assert.ok((await waitBatch(h, next)).includes(questId), '되돌린 이벤트가 다시 간다');
  } finally { await h.close(); }
});

test('AC17 onDemand: 처음엔 sleeping(출근 없음), outbox에 이벤트가 생기면 출근해 전달', T, async () => {
  const h = await fast({ data: { 'settings.json': { boards: { mode: 'onDemand' } } } });
  try {
    await boardAfter(h, 'lobby', (b) => b.status === 'sleeping');
    assert.equal((await boardRuns(h, 'lobby')).length, 0);
    const ack = await post(h, { roomId: 'lobby' });
    const board = await bootBoard(h, 'lobby');
    assert.ok((await waitBatch(h, board)).includes(ack.questId));
  } finally { await h.close(); }
});

test('AC17 모델을 바꾸면 새 대화 + 상태 요약(digest)이 다음 묶음 맨 앞에', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    await postAndBatch(h, board);
    await okTurn(board);
    h.send({ type: 'boardSetModel', roomId: 'lobby', model: 'sonnet' });
    const next = await bootBoard(h, 'lobby', { skip: 1 });
    assert.equal(arg(next.run.argv, '--model'), 'sonnet');
    assert.notEqual(next.sid, board.sid);
    const { batch } = await postAndBatch(h, next, '두 번째');
    assert.match(batch.split('\n')[0], /상태 요약|digest/i, 'digest가 맨 앞');
  } finally { await h.close(); }
});

test('AC17 인증 호출 0건으로 Stop한 묶음 턴은 failure(tries+1), 3번이면 blocked(boardStalled)', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    let n = await batchCount(h, board);
    for (let i = 0; i < 3; i++) {
      await board.promptSubmit('[batch]');
      await board.stop(); // 도구를 하나도 부르지 않음 = 비밀값을 잃은 게시판
      if (i < 2) { // 재전송(백오프 50ms 뒤)을 기다린다
        await h.waitInput(board.run, (b) => (b.toString('latin1').match(/\x1b\[200~/g) || []).length > n);
        n++;
      }
    }
    await questAfter(h, questId, statusIs('blocked', 'boardStalled'));
  } finally { await h.close(); }
});

test('AC17 /board/api 인증: 비밀값 없음·틀림·HOOK 토큰만 → 403. 다시 출근하면 옛 비밀값은 무효', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    assert.equal((await board.questList()).status, 200);
    assert.equal((await callBoardApi(h, null, 'quest_list')).status, 403);
    assert.equal((await callBoardApi(h, 'f'.repeat(64), 'quest_list')).status, 403);
    assert.equal((await callBoardApi(h, null, 'quest_list', {}, { headers: { 'x-jimusho-token': h.token, 'x-agent-id': 'board:lobby' } })).status, 403);
    h.send({ type: 'boardControl', roomId: 'lobby', action: 'restart' });
    const next = await connectBoard(h, 'lobby', { skip: 1 });
    assert.notEqual(next.secret, board.secret);
    assert.equal((await callBoardApi(h, board.secret, 'quest_list')).status, 403, '옛 비밀값');
    assert.equal((await next.questList()).status, 200);
  } finally { await h.close(); }
});

test('AC17 서버를 재시작해도 --resume <같은 sid>, 정지한 게시판은 재시작 뒤에도 down(user)로 남고 출근하지 않는다', T, async () => {
  let h = await fast({ data: { 'rooms.json': { officeRules: null, mapLayout: 'grid', bundles: [], templates: [], rooms: [{ id: 'lobby', name: null, order: 0 }, { id: 'r_s', name: '정지방', rules: '', rulesRev: 0, prevRules: null, order: 1, createdAt: 1, deletedAt: null }] } } });
  let dir;
  try {
    const board = await bootBoard(h, 'lobby');
    await postAndBatch(h, board);
    await okTurn(board); // hasHistory
    await bootBoard(h, 'r_s');
    const from = h.messages.length;
    h.send({ type: 'boardControl', roomId: 'r_s', action: 'stop' });
    await boardAfter(h, 'r_s', (b) => b.status === 'down' && b.downReason === 'user', from);
    dir = h.dir;
    const before = { lobby: (await boardRuns(h, 'lobby')).length, r_s: (await boardRuns(h, 'r_s')).length };
    await h.close({ keepDir: true });
    h = await fast({ reuseDir: dir }); // 가짜 claude 로그는 같은 폴더에 이어서 쌓인다
    const again = await waitBoardRun(h, 'lobby', { skip: before.lobby });
    assert.equal(arg(again.argv, '--resume'), board.sid, '같은 sid로 resume');
    const s = await boardAfter(h, 'r_s', () => true);
    assert.equal(s.status, 'down');
    assert.equal(s.downReason, 'user');
    assert.equal((await boardRuns(h, 'r_s')).length, before.r_s, '정지한 게시판은 출근하지 않는다');
  } finally { await h.close(); if (dir) await removeDir(dir); }
});

// 11.1 #5·D-B3b: 게시판 턴 하나는 화면 로그에 한 줄만 남긴다(끝나는 방식마다 그 줄의 키가 다르다)
const TURN_ENDS = {
  'stop(정상)': [async (b) => { await b.questList(); await b.stop(); }, 'qb.board.turnLog'],
  'Stop(인증 0건)': [async (b) => b.stop(), 'qb.boards.noCalls'],
  'StopFailure rate_limit': [async (b) => b.stopFailure('rate_limit'), 'qb.boards.transient'],
  'StopFailure 그 밖': [async (b) => b.stopFailure('unknown_error'), 'qb.boards.turnEnd'],
  'idle_prompt 중단': [async (b) => b.hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', session_id: b.sid }), 'qb.boards.turnEnd'],
};
for (const [name, [end, key]] of Object.entries(TURN_ENDS)) {
  test(`11.1 #5 게시판 턴 1번 = 화면 로그 1줄 — ${name} → ${key}`, T, async () => {
    const h = await fast();
    try {
      const board = await bootBoard(h, 'lobby');
      await postAndBatch(h, board);
      const from = h.messages.length;
      await board.promptSubmit('[batch]');
      await end(board);
      await h.wait((m) => m.type === 'log' && m.entry?.text?.k === key, from);
      // 펜스: 그 뒤 hook 하나가 처리될 때까지(서버는 같은 게시판 hook을 순서대로 처리) 다른 로그가 붙지 않았는지 본다
      await board.hook({ hook_event_name: 'Notification', notification_type: 'other', session_id: board.sid });
      const logs = h.messages.slice(from).filter((m) => m.type === 'log').map((m) => m.entry.text?.k);
      assert.deepEqual(logs, [key]);
    } finally { await h.close(); }
  });
}

test('AC11(a) 게시판 턴 도중 크래시 → 다시 출근한 뒤 같은 이벤트가 다시 전달된다', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    await board.promptSubmit('[batch]');
    killRun(board.run);
    const next = await bootBoard(h, 'lobby', { skip: 1 });
    assert.ok((await waitBatch(h, next)).includes(questId));
  } finally { await h.close(); }
});

test('AC11(a) rate_limit StopFailure 5번 연속에도 이벤트는 남고, 대기가 풀리면 다시 전달된다', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    for (let i = 0; i < 5; i++) {
      const n = await batchCount(h, board);
      await board.promptSubmit('[batch]');
      await board.stopFailure('rate_limit');
      await h.waitInput(board.run, (b) => (b.toString('latin1').match(/\x1b\[200~/g) || []).length > n);
    }
    assert.ok((await waitBatch(h, board)).includes(questId));
    assert.notEqual((await questAfter(h, questId, () => true)).blockedReason, 'boardStalled', 'transient는 tries를 늘리지 않는다');
  } finally { await h.close(); }
});

test('AC11(a2) aborted(SessionEnd·idle_prompt)는 tries 변화 없이 다시 전달', T, async () => {
  const h = await fast();
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    for (let i = 0; i < 4; i++) { // 4번 되돌려도(3을 넘어도) boardStalled가 되지 않는다
      const n = await batchCount(h, board);
      await board.promptSubmit('[batch]');
      await board.hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', session_id: board.sid });
      await h.waitInput(board.run, (b) => (b.toString('latin1').match(/\x1b\[200~/g) || []).length > n);
    }
    assert.notEqual((await questAfter(h, questId, () => true)).blockedReason, 'boardStalled');
  } finally { await h.close(); }
});

test('AC16 계획 시간 초과 → blocked(question), 늦게 온 계획은 받아들인다', T, async () => {
  const h = await fast({ times: { planMs: 300 } });
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    // 계획 턴이 길어진다: 묶음을 받은 턴이 아직 끝나지 않은 채 계획 시간(300ms)이 지난다
    await board.promptSubmit('[batch]');
    await questAfter(h, questId, statusIs('blocked', 'question'), 0, 15000);
    // 같은 턴에서 늦게 도착한 계획은 받아들인다(D-Z15: blocked(question)에서 quest_plan 허용). 묶음 턴 밖의 변경 호출은 notBatchTurn이 맞다
    const rev = (await board.questGet(questId)).body.result.quest.rev;
    const res = await board.questPlan({ questId, rev, items: [{ key: 'k1', title: '조사', text: '조사', assignee: null, deps: [] }] });
    assert.equal(res.body?.ok, true, `늦은 계획 수용: ${res.text}`);
    await board.stop();
    await questAfter(h, questId, (q) => q.status !== 'blocked' || q.blockedReason !== 'question');
  } finally { await h.close(); }
});

test('AC16 게시판 확인 대기(권한 창)가 길어지면 boardWaiting', T, async () => {
  const h = await fast({ times: { boardWaitMs: 300 } });
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    await board.promptSubmit('[batch]');
    await board.hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: '허용할까요?', session_id: board.sid });
    await questAfter(h, questId, (q) => q.blockedReason === 'boardWaiting' || q.alert === 'boardWaiting' || (q.warnings || []).some((w) => w.kind === 'boardWaiting'), 0, 15000);
  } finally { await h.close(); }
});

test('AC16 게시판이 down(user)·사용 한도 대기면 정체 감시가 돌지 않는다(boardStalled·재촉 없음)', T, async () => {
  const h = await fast({ times: { stallMs: 200 }, env: { JIMUSHO_BOARD_TRANSIENT_MS: '5000' } });
  try {
    const board = await bootBoard(h, 'lobby');
    const { questId } = await postAndBatch(h, board);
    await board.promptSubmit('[batch]');
    await board.stopFailure('rate_limit'); // 5초 사용 한도 대기
    await boardAfter(h, 'lobby', (b) => b.transientUntil != null);
    const n = await batchCount(h, board);
    await sleep(1500); // 정체 시간(200ms)의 7배. 부재 확인이라 고정 대기(이 시간 안에 재촉 묶음·boardStalled가 없어야 한다)
    assert.equal(await batchCount(h, board), n, '재촉 묶음 없음');
    assert.notEqual((await questAfter(h, questId, () => true)).blockedReason, 'boardStalled');
  } finally { await h.close(); }
});
