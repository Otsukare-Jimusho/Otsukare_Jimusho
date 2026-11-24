// index.js 게시판 연결 (기획서 11.1, 11.17) — dev4 소유
// W0: 기능 플래그와 snapshot.features, 모르는 id의 hook은 무시
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';

// 하네스(JS)가 돌려주는 WebSocket 메시지·data 파일 JSON·입력 버퍼 — 타입이 없는 외부 값
type J = any;

test('JIMUSHO_BOARDS가 없거나 0이면 snapshot.features.boards는 false', { timeout: 30000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_BOARDS: '0' } });
  try {
    const snap = await h.snapshot();
    assert.deepEqual(snap.features, { boards: false });
  } finally { await h.close(); }
});

test('JIMUSHO_BOARDS=1이면 snapshot.features.boards는 true', { timeout: 30000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_BOARDS: '1' } });
  try {
    const snap = await h.snapshot();
    assert.deepEqual(snap.features, { boards: true });
  } finally { await h.close(); }
});

test('동료도 게시판도 아닌 id의 hook은 204로 무시된다 (board: 접두사 포함)', { timeout: 30000 }, async () => {
  const h = await startServer({});
  try {
    for (const id of ['nobody', 'board:lobby']) {
      const r = await h.postHook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'x' });
      assert.equal(r.status, 204);
    }
    assert.equal(h.messages.filter((x) => x.type === 'agent' || x.type === 'board').length, 0);
  } finally { await h.close(); }
});

// 11.1 #14: dismiss는 dismissedByUser를 기록하고, 사용자 출근·의뢰·재개가 푼다. agents.json에는 true일 때만 키가 있다
test('dismissedByUser: 퇴근으로 기록, 출근·의뢰로 해제, 공개 필드 questOnly·dismissedByUser', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id } = await h.hire({ name: '퇴근테스트' });
    let a = h.agent(id);
    assert.equal(a.dismissedByUser, false);
    assert.equal(a.questOnly, false);
    assert.equal('dismissedByUser' in (await h.readData('agents.json')).find((x: J) => x.id === id), false, '기본은 키 없음(바이트 동일)');

    a = await h.dismiss(id);
    a = await h.agentAfter(id, (x: J) => x.status === 'offline' && x.dismissedByUser === true);
    assert.equal((await h.readData('agents.json')).find((x: J) => x.id === id).dismissedByUser, true);

    await h.summon(id);
    await h.agentAfter(id, (x: J) => x.dismissedByUser === false);
    assert.equal('dismissedByUser' in (await h.readData('agents.json')).find((x: J) => x.id === id), false, '출근으로 해제 → 키 제거');

    // 의뢰도 푼다
    await h.dismiss(id);
    await h.agentAfter(id, (x: J) => x.status === 'offline' && x.dismissedByUser === true);
    const from = h.send({ type: 'order', id, text: '일해 줘', requestId: 'r1' });
    await h.wait((x: J) => x.type === 'orderAccepted' && x.requestId === 'r1', from);
    await h.agentAfter(id, (x: J) => x.dismissedByUser === false, from);
    assert.equal('dismissedByUser' in (await h.readData('agents.json')).find((x: J) => x.id === id), false);
  } finally { await h.close(); }
});

test('고용 직후 퇴근 → dismissedByUser, 새 대화 출근으로 해제', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const a = await h.hire({ name: '오프라인', offline: true });
    assert.equal(a.dismissedByUser, true);
    const from = h.send({ type: 'newConversation', id: a.id });
    await h.agentAfter(a.id, (x: J) => x.dismissedByUser === false, from);
  } finally { await h.close(); }
});

// 11.5 / AC13c: 개인 의뢰도 PTY에 들어가기 전에 ESC·제어 문자가 지워진다. 개인 의뢰는 슬래시 명령이 그대로 간다(quest 아님)
test('writePrompt: 개인 의뢰의 ESC·C0·C1·DEL은 지우고 \\r은 \\n으로, 줄 머리 /는 그대로 (AC13c)', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id, run } = await h.hire({ name: '붙여넣기' });
    await h.postHook(id, { hook_event_name: 'SessionStart', source: 'startup', session_id: h.agent(id).sessionId });
    const before = (await h.fakeInput(run)).length;
    const text = 'A\x1b[31mB\x07C\x7fD\x9bE\r\nF\rG\n/help';
    const from = h.send({ type: 'order', id, text, requestId: 'sp1' });
    await h.wait((x: J) => x.type === 'orderAccepted' && x.requestId === 'sp1', from);
    const buf = await h.waitInput(run, (b: J, s: J) => s.includes('\x1b[201~'), { from: before });
    const s = buf.toString('utf8');
    const pasted = s.slice(s.indexOf('\x1b[200~') + 6, s.indexOf('\x1b[201~'));
    assert.equal(pasted, 'A[31mBCDE\nF\nG\n/help');
  } finally { await h.close(); }
});

// ── P1 게시판 세션 연결 (11.1·11.3·11.8·11.13·11.20)
test('P1 꺼짐(기본): snapshot에 boards 없음, /board/api 404, boardAttach는 빈 화면, 게시판 명령은 무시', { timeout: 30000 }, async () => {
  const h = await startServer({});
  try {
    const snap = await h.snapshot();
    assert.equal('boards' in snap, false);
    assert.equal((await fetch(`${h.base}/board/api`, { method: 'POST', body: '{"tool":"hello"}' })).status, 404);
    const from = h.send({ type: 'boardAttach', roomId: 'lobby' });
    const r = await h.wait((x: J) => x.type === 'ptyReplay' && x.id === 'board:lobby', from);
    assert.equal(r.data, '');
    h.send({ type: 'boardControl', roomId: 'lobby', action: 'stop' });
    h.send({ type: 'getBoardSettings' });
    const f2 = h.send({ type: 'boardAttach', roomId: 'lobby' });
    await h.wait((x: J) => x.type === 'ptyReplay', f2);
    assert.equal(h.messages.filter((x) => x.type === 'boardSettings' || x.type === 'board' || x.type === 'error').length, 0);
  } finally { await h.close(); }
});

test('P1 켜짐: 로비 게시판이 snapshot에 있고, settings.json에 boards.model=opus를 1회 기록한다', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    const snap = await h.snapshot();
    assert.deepEqual(snap.features, { boards: true });
    assert.ok(Array.isArray(snap.boards) && snap.boards.some((b: J) => b.roomId === 'lobby'), 'board:lobby');
    assert.ok(Array.isArray(snap.quests));
    assert.equal(snap.boardSettings.model, 'opus');
    assert.equal((await h.readData('settings.json')).boards.model, 'opus');
    const from = h.send({ type: 'getBoardSettings', requestId: 'g1' });
    const s = await h.wait((x: J) => x.type === 'boardSettings' && x.requestId === 'g1', from);
    assert.equal(s.settings.mode, 'always');
  } finally { await h.close(); }
});

test('P1 켜짐: 방을 만들면 그 방 게시판이 생기고, 지우면 빠진다', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    let from = h.send({ type: 'createRoom', name: '결제팀' });
    const rooms = await h.wait((x: J) => x.type === 'rooms' && x.rooms.some((r: J) => r.name === '결제팀'), from);
    const roomId = rooms.rooms.find((r: J) => r.name === '결제팀').id;
    await h.wait((x: J) => x.type === 'board' && x.board.roomId === roomId, from);
    from = h.send({ type: 'deleteRoom', roomId });
    await h.wait((x: J) => x.type === 'rooms' && x.rooms.find((r: J) => r.id === roomId)?.deletedAt, from);
    // 지운 방의 게시판은 목록에서 빠졌다 → 제어 명령은 qb.boards.noBoard 오류
    const f2 = h.send({ type: 'boardControl', roomId, action: 'start' });
    const e = await h.wait((x: J) => x.type === 'error', f2);
    assert.equal(e.message.k, 'qb.boards.noBoard');
    // 로비 게시판은 그대로 있다
    const f3 = h.send({ type: 'boardControl', roomId: 'lobby', action: 'stop' });
    await h.wait((x: J) => x.type === 'board' && x.board.roomId === 'lobby' && x.board.status === 'down', f3);
  } finally { await h.close(); }
});

test('P1 켜짐: board: hook은 게시판으로만 간다 — 동료 상태·cue·doneTasks가 생기지 않는다 (11.1 #1·#4·#6)', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    const from = h.messages.length;
    for (const ev of [{ hook_event_name: 'SessionStart', source: 'startup' }, { hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { hook_event_name: 'Stop', last_assistant_message: 'ok' }]) {
      const r = await h.postHook('board:lobby', ev);
      assert.equal(r.status, 204);
    }
    const r = await h.postHook('board:lobby', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
    assert.ok([200, 204].includes(r.status));
    await h.wait((x: J) => x.type === 'board' && x.board.roomId === 'lobby', from);
    const after = h.messages.slice(from);
    assert.equal(after.filter((x) => x.type === 'agent' || x.type === 'cue' || x.type === 'doneTasks').length, 0);
  } finally { await h.close(); }
});

test('P1 켜짐: /board/api — 비밀값이 틀리면 403, 본문이 깨지면 400 (11.3)', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    const post = (body: J, secret = 'wrong') => fetch(`${h.base}/board/api`, { method: 'POST', headers: { 'x-jimusho-board-secret': secret, 'content-type': 'application/json' }, body });
    assert.equal((await post('{nope')).status, 400);
    assert.equal((await post(JSON.stringify({ tool: 'quest_list', args: {} }))).status, 403);
    // HOOK 토큰·x-agent-id로는 통과하지 못한다 (AC12-6)
    const r = await fetch(`${h.base}/board/api`, { method: 'POST', headers: { 'x-jimusho-token': h.token, 'x-agent-id': 'board:lobby' }, body: JSON.stringify({ tool: 'quest_list', args: {} }) });
    assert.equal(r.status, 403);
  } finally { await h.close(); }
});

test('P1 켜짐에서도 동료 실행 인자는 꺼짐과 바이트 동일 (AC13)', { timeout: 60000 }, async () => {
  const argsWith = async (boards: J) => {
    const h = await startServer({ boards });
    // --settings JSON 안의 경로는 Windows에서 \가 \\로 이스케이프돼 있다 → JSON 이스케이프한 폴더도 지운다
    const jsonDir = JSON.stringify(h.dir).slice(1, -1);
    try { const { run } = await h.hire({ name: '인자' }); return run.argv.map((x: J) => x.replaceAll(h.dir, '<DIR>').replaceAll(jsonDir, '<DIR>')); } finally { await h.close(); }
  };
  const off = await argsWith(false);
  const on = await argsWith(true);
  // --session-id 값은 매번 새로 만든다
  const norm = (a: J) => a.map((x: J, i: J) => (a[i - 1] === '--session-id' ? '<SID>' : x));
  assert.deepEqual(norm(on), norm(off));
});

test('P1 켜짐: setBoardSettings → 보낸 창에 boardSettingsAck, 성공이면 boardSettings 방송·settings.json 저장, 틀리면 키 그대로 (dev8 약속)', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    let from = h.send({ type: 'setBoardSettings', patch: { mode: 'onDemand', budget: { planMax: 4 } }, requestId: 's1' });
    const ok = await h.wait((x: J) => x.type === 'boardSettingsAck' && x.requestId === 's1', from);
    assert.equal(ok.ok, true);
    const b = await h.wait((x: J) => x.type === 'boardSettings', from);
    assert.equal(b.settings.mode, 'onDemand');
    assert.equal(b.settings.budget.planMax, 4);
    const saved = (await h.readData('settings.json')).boards;
    assert.equal(saved.mode, 'onDemand');
    assert.equal(saved.model, 'opus', '다른 키는 그대로');
    from = h.send({ type: 'setBoardSettings', patch: { mode: 'sometimes' }, requestId: 's2' });
    const bad = await h.wait((x: J) => x.type === 'boardSettingsAck' && x.requestId === 's2', from);
    assert.deepEqual([bad.ok, bad.error, bad.field], [false, 'qb.boardSettings.badMode', 'mode']);
    from = h.send({ type: 'boardSetModel', roomId: null, model: 'sonnet', requestId: 's3' });
    await h.wait((x: J) => x.type === 'boardSettingsAck' && x.requestId === 's3' && x.ok, from);
    assert.equal((await h.readData('settings.json')).boards.model, 'sonnet');
  } finally { await h.close(); }
});

// ── P2 저장소·WS 명령·effects (11.13, contracts 1.2)
test('P2 켜짐: postQuest → 보낸 창에 questAck, quest 방송, 게시판 outbox에 quest.posted, 같은 requestId는 한 번만', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    let from = h.send({ type: 'postQuest', roomId: 'lobby', text: '랜딩 페이지 문구를 정리해 줘', planFirst: true, participants: [], requestId: 'p1' });
    const ack = await h.wait((x: J) => x.type === 'questAck' && x.requestId === 'p1', from);
    assert.equal(ack.ok, true, JSON.stringify(ack));
    assert.match(ack.questId, /^q_/);
    const qmsg = await h.wait((x: J) => x.type === 'quest' && x.quest.id === ack.questId, from);
    assert.equal(qmsg.quest.roomId, 'lobby');
    // 게시판이 아직 못 떠도(이 하니스에서는 출근 실패) 이벤트는 outbox에 남는다
    const saved = await (async () => { for (let i = 0; i < 100; i++) { const d = await h.readData('quests.json'); if (JSON.stringify(d ?? {}).includes('quest.posted')) return d; await new Promise((r) => setTimeout(r, 50)); } return h.readData('quests.json'); })();
    assert.ok(JSON.stringify(saved).includes('quest.posted'), 'outbox에 quest.posted');
    from = h.send({ type: 'postQuest', roomId: 'lobby', text: '랜딩 페이지 문구를 정리해 줘', planFirst: true, participants: [], requestId: 'p1' });
    const again = await h.wait((x: J) => x.type === 'questAck' && x.requestId === 'p1', from);
    assert.equal(again.questId, ack.questId, 'requestId 멱등');
    // 잘못된 명령은 ok:false + 메시지 객체
    from = h.send({ type: 'addQuestNote', questId: 'q_nope', text: 'x', requestId: 'n1' });
    const bad = await h.wait((x: J) => x.type === 'questAck' && x.requestId === 'n1', from);
    assert.equal(bad.ok, false);
    assert.match(bad.error.k, /^qb\.quests\.err\./);
  } finally { await h.close(); }
});

test('P2 꺼짐: 퀘스트 명령은 questAck ok:false(qb.board.featureOff)로 거부, quest 방송 없음 (AC3-13)', { timeout: 30000 }, async () => {
  const h = await startServer({});
  try {
    await h.snapshot();
    const f = h.send({ type: 'postQuest', roomId: 'lobby', text: 'x', planFirst: true, participants: [], requestId: 'p1' });
    const ack = await h.wait((x: J) => x.type === 'questAck' && x.requestId === 'p1', f);
    assert.deepEqual([ack.ok, ack.error.k], [false, 'qb.board.featureOff']);
    assert.equal(h.messages.filter((x) => x.type === 'quest').length, 0);
  } finally { await h.close(); }
});

test('P2 켜짐: 방을 지우면 그 방 활성 퀘스트가 cancelled(roomDeleted), 동료 이동은 참여자에서 뺀다 (11.1 #11)', { timeout: 60000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    let from = h.send({ type: 'createRoom', name: '정리팀' });
    const roomId = (await h.wait((x: J) => x.type === 'rooms' && x.rooms.some((r: J) => r.name === '정리팀'), from)).rooms.find((r: J) => r.name === '정리팀').id;
    const { id } = await h.hire({ name: '정리원', roomId } as J);
    from = h.send({ type: 'postQuest', roomId, text: '문서 정리', planFirst: true, participants: [id], requestId: 'q1' });
    const ack = await h.wait((x: J) => x.type === 'questAck' && x.requestId === 'q1', from);
    assert.equal(ack.ok, true, JSON.stringify(ack));
    // 동료를 로비로 옮기면 참여자에서 빠진다
    from = h.send({ type: 'moveAgent', id, roomId: 'lobby' });
    const moved = await h.wait((x: J) => x.type === 'quest' && x.quest.id === ack.questId && !x.quest.participants.includes(id), from);
    assert.deepEqual(moved.quest.participants, []);
    from = h.send({ type: 'deleteRoom', roomId });
    const gone = await h.wait((x: J) => x.type === 'quest' && x.quest.id === ack.questId && x.quest.status === 'cancelled', from);
    assert.equal(gone.quest.cancelReason, 'roomDeleted');
  } finally { await h.close(); }
});

test('P1 켜짐: 방 규칙은 그 방 게시판에도 hook으로 주입되고 ack 뒤엔 다시 넣지 않는다 (11.1 #9)', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    const from = h.send({ type: 'createRoom', name: '규칙방', rules: '보고는 세 줄로' });
    const roomId = (await h.wait((x: J) => x.type === 'rooms' && x.rooms.some((r: J) => r.name === '규칙방'), from)).rooms.find((r: J) => r.name === '규칙방').id;
    const r1 = await h.postHook('board:' + roomId, { hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(r1.status, 200);
    assert.match(r1.text, /보고는 세 줄로/);
    assert.ok(r1.nonce);
    assert.equal((await h.hookAck('board:' + roomId, r1.nonce)).status, 204);
    const r2 = await h.postHook('board:' + roomId, { hook_event_name: 'UserPromptSubmit', prompt: 'x' });
    assert.equal(r2.status, 204, 'ack한 규칙은 다시 넣지 않는다');
    // 규칙이 없는 로비 게시판은 주입 없음
    assert.equal((await h.postHook('board:lobby', { hook_event_name: 'SessionStart', source: 'startup' })).status, 204);
  } finally { await h.close(); }
});

test('D-P5: <pasted_content>로 감싼 긴 의뢰는 한 겹 벗긴 본문이 과업 이름이 된다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id } = await h.hire({ name: '긴글' });
    const body = '첫 줄\n둘째 줄\n셋째 줄\n넷째 줄';
    const from = h.messages.length;
    await h.postHook(id, { hook_event_name: 'UserPromptSubmit', prompt: `\n\n<pasted_content id="ab12">\n${body}\n</pasted_content id="ab12">\n` });
    const a = await h.agentAfter(id, (x: J) => !!x.currentTask, from);
    assert.equal(a.currentTask.text, body);
  } finally { await h.close(); }
});

// dev3 지적: 본문 조각 경계에서 UTF-8 멀티바이트 글자가 깨지지 않는다 (/hook·/hook-ack·/status·/board/api 공통 setEncoding)
test('HTTP 본문: 한국어 글자가 조각 경계에서 잘려 와도 깨지지 않는다', { timeout: 60000 }, async () => {
  const { request } = await import('node:http');
  const h = await startServer({});
  try {
    const { id } = await h.hire({ name: '조각' });
    const prompt = '가'.repeat(5) + '나다라';
    const body = Buffer.from(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }));
    const cut = body.indexOf(Buffer.from('나')) + 1; // '나'(3바이트)의 가운데에서 자른다
    const from = h.messages.length;
    await new Promise((ok, fail) => {
      const req = request(`${h.base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': h.token, 'x-agent-id': id, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', ok); });
      req.on('error', fail);
      req.write(body.subarray(0, cut));
      setTimeout(() => req.end(body.subarray(cut)), 50);
    });
    const a = await h.agentAfter(id, (x: J) => !!x.currentTask, from);
    assert.equal(a.currentTask.text, prompt);
  } finally { await h.close(); }
});

test('P2: /quest-artifacts — 없는 퀘스트·sub·경로는 404 (꺼짐에서도 404)', { timeout: 30000 }, async () => {
  for (const boards of [false, true]) {
    const h = await startServer({ boards });
    try {
      await h.snapshot();
      assert.equal((await fetch(`${h.base}/quest-artifacts/q_nope?sub=s_x&path=a.md`)).status, 404);
    } finally { await h.close(); }
  }
});

test('Esc 뒤 Stop이 먼저 오면 정리 타이머를 끈다 — 이어서 시작한 다음 의뢰가 중단으로 정리되지 않는다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id } = await h.hire({ name: '이어서' });
    const sid = h.agent(id).sessionId;
    const hook = (ev: J) => h.postHook(id, { session_id: sid, ...ev });
    await hook({ hook_event_name: 'SessionStart', source: 'startup' });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '첫 일' });
    let from = h.send({ type: 'order', id, text: '다음 일', requestId: 'n1' });
    await h.wait((x: J) => x.type === 'orderAccepted' && x.requestId === 'n1', from);
    h.send({ type: 'interrupt', id }); // Esc → 1.2초 정리 타이머
    await hook({ hook_event_name: 'Stop' }); // 그 전에 턴이 끝났다 → 다음 일이 바로 들어간다
    from = h.messages.length;
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '다음 일' });
    await h.agentAfter(id, (x: J) => x.currentTask?.text === '다음 일', from);
    await new Promise((r) => setTimeout(r, 1600));
    const a = h.agent(id);
    assert.equal(a.currentTask?.text, '다음 일', '정리 타이머가 다음 의뢰를 끊지 않는다');
    assert.equal(h.messages.slice(from).some((x) => x.type === 'log' && x.entry.text?.k === 'log.stopped'), false);
  } finally { await h.close(); }
});

// 11.9 재시작 대조: 큐에 남은 하위 의뢰는 그대로 두고(lost가 아님), 참여 동료를 출근시킨다
test('P3: 재시작하면 큐에 있는 하위 의뢰는 그대로이고 그 동료는 questOnly로 출근한다 (11.9)', { timeout: 120000 }, async () => {
  const { questServer, room, post, questAfter, statusIs, plan, assign, ok, queueItem } = await import('./helpers/quest-flow.js');
  const { removeDir } = await import('./helpers/server-harness.js');
  let h = await questServer();
  let dir;
  try {
    const r = await room(h, '복구방', ['Ann']);
    const a = await post(h, { roomId: r.roomId, participants: r.ids, planFirst: false } as J);
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(r.board, a.questId, [{ key: 'k1', title: '일', text: '일', assignee: r.ids[0], deps: [] }]);
    // 큐에만 남게: Ann이 다른 일을 하는 중(작업 중이면 flushQueue가 꺼내지 않는다)
    const { peer } = await import('./helpers/quest-flow.js');
    await peer(h, r.ids[0]).prompt('하던 개인 일');
    await h.agentAfter(r.ids[0], (x: J) => x.status === 'working');
    const s1 = ok(await assign(r.board, a.questId, 'k1'));
    await h.agentAfter(r.ids[0], (x: J) => (x.queue || []).some((it: J) => it.questRef?.subId === s1.subId));
    dir = h.dir;
    await h.close({ keepDir: true });
    h = await startServer({ boards: true, reuseDir: dir } as J);
    const snap = await h.snapshot();
    const q = snap.quests.find((x: J) => x.id === a.questId);
    const sub = q.subs.find((x: J) => x.id === s1.subId);
    assert.notEqual(sub.failCode, 'lost', '큐에 남은 하위 의뢰는 lost가 아니다');
    assert.notEqual(sub.status, 'failed');
    // 참여 동료는 퀘스트 항목만 처리하는 출근(questOnly)
    await h.agentAfter(r.ids[0], (x: J) => x.status !== 'offline' && x.questOnly === true);
  } finally { await h.close(); if (dir) await removeDir(dir); }
});

test('D-U8: 신뢰 확인을 기다리지 않는 게시판에 boardTrust 거절이 와도 무시한다', { timeout: 30000 }, async () => {
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    const { waitBoardRun } = await import('./helpers/fake-board.js');
    await waitBoardRun(h, 'lobby');
    await h.postHook('board:lobby', { hook_event_name: 'SessionStart', source: 'startup' });
    const from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: false });
    const f2 = h.send({ type: 'boardAttach', roomId: 'lobby' });
    await h.wait((x: J) => x.type === 'ptyReplay', f2);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(h.messages.slice(from).some((x) => x.type === 'board' && x.board.status === 'down'), false);
  } finally { await h.close(); }
});

// P4 AC11 (b)(c): SIGTERM 뒤 재시작 — 실행 중이던 sub는 failed(lost)·실패 횟수 0, 큐의 sub는 그대로 + 그 동료는 questOnly 출근(개인 의뢰 보류)
test('AC11: SIGTERM 뒤 재시작 복구 — 실행 중 lost(시도 0), 큐에 남은 sub는 questOnly 출근 + 개인 의뢰 보류', { timeout: 180000 }, async () => {
  const { questServer, room, post, questAfter, statusIs, plan, assign, ok, peer, subPrompt } = await import('./helpers/quest-flow.js');
  const { removeDir } = await import('./helpers/server-harness.js');
  let h = await questServer();
  let dir;
  try {
    const r = await room(h, '복구팀', ['Ann', 'Bo']);
    const [ann, bo] = r.ids;
    const a = await post(h, { roomId: r.roomId, participants: r.ids, planFirst: false } as J);
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(r.board, a.questId, [
      { key: 'k1', title: '일1', text: '일1', assignee: ann, deps: [] },
      { key: 'k2', title: '일2', text: '일2', assignee: bo, deps: [] },
    ]);
    // Bo는 개인 일 중 + 개인 의뢰 하나가 더 대기 → k2는 그 뒤에 큐
    await peer(h, bo).prompt('Bo의 개인 일');
    await h.agentAfter(bo, (x: J) => x.status === 'working');
    const f = h.send({ type: 'order', id: bo, text: 'Bo의 다음 개인 일', requestId: 'bo-2' });
    await h.wait((x: J) => x.type === 'orderAccepted' && x.requestId === 'bo-2', f);
    const s1 = ok(await assign(r.board, a.questId, 'k1'));
    const s2 = ok(await assign(r.board, a.questId, 'k2'));
    // Ann은 k1을 받아 실행 중
    await peer(h, ann).prompt(await subPrompt(h, ann, s1.subId));
    await questAfter(h, a.questId, (q: J) => !!q.subs.find((s: J) => s.id === s1.subId)?.taskId);
    await h.agentAfter(bo, (x: J) => (x.queue || []).some((it: J) => it.questRef?.subId === s2.subId));
    dir = h.dir;
    await h.close({ keepDir: true }); // SIGTERM
    h = await startServer({ boards: true, reuseDir: dir } as J);
    const snap = await h.snapshot();
    const q = snap.quests.find((x: J) => x.id === a.questId);
    const sub1 = q.subs.find((s: J) => s.id === s1.subId);
    assert.equal(sub1.status, 'failed');
    assert.equal(sub1.failCode, 'lost');
    const saved = (await h.readData('quests.json'));
    const sq = (saved.quests || saved).find?.((x: J) => x.id === a.questId) ?? null;
    if (sq?.failures?.k1) assert.equal(sq.failures.k1.attempts, 0, 'lost는 시도로 세지 않는다');
    assert.ok(q.subs.find((s: J) => s.id === s2.subId).status !== 'failed', '큐에 남은 sub는 그대로');
    const boNow = await h.agentAfter(bo, (x: J) => x.status !== 'offline' && x.questOnly === true);
    assert.equal(boNow.heldPersonal, 1, 'Bo의 개인 의뢰는 보류');
  } finally { await h.close(); if (dir) await removeDir(dir); }
});

// P4 AC11 (a2): 게시판 묶음 턴 도중 SIGTERM → 재시작 뒤 같은 이벤트가 다시 전달된다(outbox는 확정 전까지 저장돼 있다)
test('AC11: 게시판 묶음 턴 도중 SIGTERM → 재시작 뒤 같은 대화(--resume)로 출근해 그 이벤트를 다시 받는다', { timeout: 180000 }, async () => {
  const { bootBoard, waitBatch } = await import('./helpers/fake-board.js');
  const { removeDir } = await import('./helpers/server-harness.js');
  let h = await startServer({ boards: true });
  let dir;
  try {
    await h.snapshot();
    const board = await bootBoard(h, 'lobby');
    const from0 = (await h.fakeInput(board.run)).length;
    const f = h.send({ type: 'postQuest', roomId: 'lobby', text: '재전달 확인용 퀘스트', planFirst: true, participants: [], requestId: 'sig-1' });
    const ack = await h.wait((x: J) => x.type === 'questAck' && x.requestId === 'sig-1', f);
    const batch1 = await waitBatch(h, board, { from: from0 });
    assert.ok(batch1.includes(ack.questId), '첫 묶음에 그 퀘스트');
    await board.promptSubmit('[batch]'); // 턴 시작, Stop 없이 SIGTERM
    dir = h.dir;
    await h.close({ keepDir: true });
    h = await startServer({ boards: true, reuseDir: dir } as J);
    await h.snapshot();
    const board2 = await bootBoard(h, 'lobby', { skip: 1 }); // 첫 출근 기록은 같은 로그 파일에 남아 있다
    assert.ok((board2.run as J).argv.includes('--resume'), '같은 대화로 이어 간다');
    const batch2 = await waitBatch(h, board2, { from: 0 });
    assert.ok(batch2.includes(ack.questId), '확정되지 않은 이벤트를 다시 받는다');
  } finally { await h.close(); if (dir) await removeDir(dir); }
});

// ── 9.3 막힘 회귀 (qa3 발견, dev1 진단): 2.1.330 연속 신뢰 화면(시작 폴더 → --add-dir) 원문 fixture를 그리는 가짜 claude
// 화살표(↓)마다 커서를 옮겨 다시 그리고, Yes에서 Enter면 다음 화면(0.4초 늦게, 커서는 그보다 0.6초 늦게) → 끝나면 ready. IGNORE_ENTER=1이면 --add-dir 화면의 첫 Enter를 먹지 않고 No로 다시 그린다
const TRUST_FAKE = `import { readFileSync, appendFileSync } from 'node:fs';
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('JIMUSHO_')));
appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ at: Date.now(), pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2), env }) + '\\n');
const FX = { folder: readFileSync(process.env.FX_FOLDER, 'utf8'), addDir: readFileSync(process.env.FX_ADDDIR, 'utf8') };
const YES = { folder: '1. Yes, I trust this folder', addDir: '1. Yes, add it' };
let state = 'folder', cursor = 'no', ignored = false;
const draw = () => process.stdout.write('\\r\\n\\u276f ' + (cursor === 'yes' ? YES[state] : '2. No, exit') + '\\r\\n');
if (process.stdin.isTTY) { try { process.stdin.setRawMode(true); } catch {} }
setTimeout(() => process.stdout.write(FX.folder), 100);
process.stdin.on('data', (d) => {
  const s = d.toString('latin1');
  appendFileSync(process.env.FAKE_CLAUDE_LOG + '.stdin', JSON.stringify({ pid: process.pid, at: Date.now(), b64: Buffer.from(d).toString('base64') }) + '\\n');
  if (state === 'done') return;
  if (s.includes('\\x1b[B')) { cursor = cursor === 'yes' ? 'no' : 'yes'; draw(); return; }
  if (s.includes('\\r') && cursor === 'yes') {
    if (state === 'addDir' && process.env.IGNORE_ENTER === '1' && !ignored) { ignored = true; cursor = 'no'; draw(); return; }
    // 실제 2.1.330처럼 화면 글이 먼저, 커서(❯)는 0.6초 뒤에 그려진다 — 그 사이 앞 화면의 '❯ Yes'를 읽으면 일찍 Enter
    if (state === 'folder') { state = 'addDir'; cursor = 'no'; setTimeout(() => { process.stdout.write(FX.addDir.split('\u276f').join(' ')); setTimeout(draw, 600); }, 400); }
    else { state = 'done'; process.stdout.write('ready\\r\\n'); }
  }
});
process.stdin.resume();
setInterval(() => {}, 1 << 30);
`;
async function trustServer(extraEnv = {}) {
  const { writeFile, chmod } = await import('node:fs/promises');
  const { join, resolve } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { mkdtemp } = await import('node:fs/promises');
  const d = await mkdtemp(join(tmpdir(), 'jimusho-trustfake-'));
  const js = join(d, 'fake.mjs');
  await writeFile(js, TRUST_FAKE);
  const bin = join(d, 'claude');
  await writeFile(bin, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  await chmod(bin, 0o755);
  const fx = (f: J) => resolve(import.meta.dirname, 'fixtures', f);
  const h = await startServer({ boards: true, env: { CLAUDE_BIN: bin, FX_FOLDER: fx('trust-folder-2.1.330.txt'), FX_ADDDIR: fx('trust-adddir-2.1.330.txt'), ...extraEnv } });
  return h;
}
const trustWaiting = (k: J) => (b: J) => b.roomId === 'lobby' && b.status === 'waiting' && b.waitingKind === 'trust' && b.waitingMessage?.k === k;

test('9.3 회귀: 시작 폴더 → --add-dir 신뢰 화면이 이어서 떠도 각각 승인한다(앞 화면 커서로 일찍 Enter 하지 않는다)', { timeout: 60000, skip: process.platform === 'win32' }, async () => {
  const { boardAfter } = await import('./helpers/fake-board.js');
  const h = await trustServer();
  try {
    await h.snapshot();
    await boardAfter(h, 'lobby', trustWaiting('qb.board.trustFolder'));
    let from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: true });
    await boardAfter(h, 'lobby', trustWaiting('qb.board.trustAddDir'), from);
    from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: true });
    await boardAfter(h, 'lobby', (b: J) => b.status === 'booting' && !b.waitingKind, from);
    const keys = (await h.fakeInput('board:lobby')).toString('latin1');
    assert.equal(keys, '\x1b[B\r\x1b[B\r', '화면마다 ↓ 한 번 + Enter 한 번');
    await new Promise((r) => setTimeout(r, 1800)); // 승인 뒤 확인(1.5초)이 다시 대기로 올리지 않는다
    assert.equal(h.messages.slice(from).some((x) => x.type === 'board' && x.board.waitingKind === 'trust' && x.board.status === 'waiting'), false);
  } finally { await h.close(); }
});

test('9.3 회귀: 승인 Enter가 먹지 않아 같은 확인 화면(커서 No)이 남으면 다시 waiting(trust)로 올린다 — 조용히 booting에 남지 않는다', { timeout: 60000, skip: process.platform === 'win32' }, async () => {
  const { boardAfter } = await import('./helpers/fake-board.js');
  const h = await trustServer({ IGNORE_ENTER: '1' });
  try {
    await h.snapshot();
    await boardAfter(h, 'lobby', trustWaiting('qb.board.trustFolder'));
    let from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: true });
    await boardAfter(h, 'lobby', trustWaiting('qb.board.trustAddDir'), from);
    from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: true });
    await boardAfter(h, 'lobby', (b: J) => b.status === 'booting', from);
    await boardAfter(h, 'lobby', trustWaiting('qb.board.trustAddDir'), from, 10000);
    // 다시 승인하면 이번엔 넘어간다
    from = h.messages.length;
    h.send({ type: 'boardTrust', roomId: 'lobby', accept: true });
    await boardAfter(h, 'lobby', (b: J) => b.status === 'booting' && !b.waitingKind, from);
  } finally { await h.close(); }
});

test('D-U11: 하위 의뢰 머리말 줄은 과업 이름·실시간 로그에 나오지 않는다(본문 첫 줄부터)', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id } = await h.hire({ name: '머리말' });
    const from = h.messages.length;
    await h.postHook(id, { hook_event_name: 'UserPromptSubmit', prompt: "[퀘스트 q_ab12 · s_cd34 · n_0123abcd · '블로그팀' 게시판]\n소개 글 초안 써 줘\n둘째 줄" });
    const a = await h.agentAfter(id, (x: J) => !!x.currentTask, from);
    assert.equal(a.currentTask.text, '소개 글 초안 써 줘\n둘째 줄');
    const lg = await h.wait((x: J) => x.type === 'log' && x.entry.text?.k === 'qb.board.subReceived', from);
    assert.equal(lg.entry.icon, '📜');
    assert.equal(lg.entry.text.p.prompt, '소개 글 초안 써 줘');
    assert.doesNotMatch(JSON.stringify(h.messages.slice(from)), /n_0123abcd/, 'nonce는 화면으로 나가지 않는다');
  } finally { await h.close(); }
});

// 9.3 결함(qa3): 퀘스트 완료 뒤 그 하위 과업이 결과 검토에 'review'로 남던 문제 — grantXp가 confirmTask처럼 done으로 닫는다
async function reviewedQuest(h: J) {
  const { room, post, questAfter, statusIs, plan, assign, ok, runSub, boardTurn } = await import('./helpers/quest-flow.js');
  const r = await room(h, '완료팀', ['Ann']);
  const a = await post(h, { roomId: r.roomId, participants: r.ids, planFirst: false } as J);
  await questAfter(h, a.questId, statusIs('planning'));
  await plan(r.board, a.questId, [{ key: 'k1', title: '일', text: '일', assignee: r.ids[0], deps: [] }]);
  const s1 = ok(await assign(r.board, a.questId, 'k1'));
  await runSub(h, r.ids[0], null, { subId: s1.subId } as J);
  const q = await questAfter(h, a.questId, (x: J) => x.subs.find((s: J) => s.id === s1.subId)?.status === 'reported');
  const taskId = q.subs.find((s: J) => s.id === s1.subId).taskId;
  await boardTurn(r.board, (async (b: J) => ok(await b.questUpdate({ questId: a.questId, status: 'reviewing', result: { markdown: '끝', files: [] }, rev: ok(await b.questGet(a.questId)).quest.rev }))) as J);
  await questAfter(h, a.questId, statusIs('reviewing'));
  return { r, questId: a.questId, taskId, ann: r.ids[0] };
}
const doneOf = (h: J, taskId: J) => h.messages.filter((x: J) => x.type === 'doneTasks').at(-1)?.doneTasks.find((t: J) => t.id === taskId);

test('퀘스트 완료 → 하위 과업 결과가 done(confirmedAt)으로 닫히고 XP +5, tasks.json에도 저장 (6.5·AC7)', { timeout: 120000 }, async () => {
  const { questServer, cmd, questAfter, statusIs } = await import('./helpers/quest-flow.js');
  const h = await questServer();
  try {
    const { questId, taskId, ann } = await reviewedQuest(h);
    assert.equal(doneOf(h, taskId)?.result, 'review');
    const xp0 = h.agent(ann).xp ?? 0;
    const from = h.messages.length;
    assert.equal((await cmd(h, 'confirmQuest', { questId })).ok, true);
    await questAfter(h, questId, statusIs('done'));
    const msg = await h.wait((x: J) => x.type === 'doneTasks' && x.doneTasks.find((t: J) => t.id === taskId)?.result === 'done', from);
    assert.ok(msg.doneTasks.find((t: J) => t.id === taskId).confirmedAt);
    await h.agentAfter(ann, (x: J) => (x.xp ?? 0) === xp0 + 5);
    assert.equal((await h.readData('tasks.json')).find((t: J) => t.id === taskId).result, 'done');
  } finally { await h.close(); }
});

test('결과 탭에서 먼저 확인한 하위 과업(E12)은 퀘스트 완료 때 XP를 또 받지 않는다', { timeout: 120000 }, async () => {
  const { questServer, cmd, questAfter, statusIs } = await import('./helpers/quest-flow.js');
  const h = await questServer();
  try {
    const { questId, taskId, ann } = await reviewedQuest(h);
    const xp0 = h.agent(ann).xp ?? 0;
    let from = h.send({ type: 'confirmTask', id: ann, taskId });
    await h.wait((x: J) => x.type === 'doneTasks' && x.doneTasks.find((t: J) => t.id === taskId)?.result === 'done', from);
    await h.agentAfter(ann, (x: J) => (x.xp ?? 0) === xp0 + 5);
    from = h.messages.length;
    assert.equal((await cmd(h, 'confirmQuest', { questId })).ok, true);
    await questAfter(h, questId, statusIs('done'), from);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(h.agent(ann).xp, xp0 + 5, 'XP는 한 번만');
    assert.equal(doneOf(h, taskId).result, 'done');
  } finally { await h.close(); }
});

test('맡은 동료가 해고돼도 퀘스트 완료는 그 과업을 done으로 닫는다(XP만 건너뜀)', { timeout: 120000 }, async () => {
  const { questServer, cmd, questAfter, statusIs } = await import('./helpers/quest-flow.js');
  const h = await questServer();
  try {
    const { questId, taskId, ann } = await reviewedQuest(h);
    let from = h.send({ type: 'fire', id: ann });
    await h.wait((x: J) => x.type === 'agentRemoved' && x.id === ann, from);
    // 해고는 퀘스트도 바꿔(rev+1) 방송한다. 그 방송이 agentRemoved보다 늦게 오면 cmd가 옛 rev를 실어 staleRev가 난다
    //  (11-24 PC가 바쁠 때 간헐). 해고 뒤 퀘스트 방송을 잠깐 기다린 뒤 지금 rev로 보낸다(방송이 없으면 그대로 진행)
    await questAfter(h, questId, () => true, from, 2000).catch(() => {});
    from = h.messages.length;
    const ack = await cmd(h, 'confirmQuest', { questId });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    await questAfter(h, questId, statusIs('done'), from);
    await h.wait((x: J) => x.type === 'doneTasks' && x.doneTasks.find((t: J) => t.id === taskId)?.result === 'done', from);
    assert.equal((await h.readData('tasks.json')).find((t: J) => t.id === taskId).result, 'done');
  } finally { await h.close(); }
});

// D-B5 (9.3 결함): 게시판이 뜬 뒤 그 방에 동료를 고용하면 --add-dir이 바뀐다 → 쉬는 중이면 같은 대화로 다시 출근해 그 폴더를 넘긴다
const hasLaunchChanged = await (async () => { try { const { createBoards } = await import('../server/boards.js'); return typeof createBoards({}).onLaunchChanged === 'function'; } catch { return false; } })();
test('D-B5: 방 생성 → 게시판 출근(--add-dir 없음, 턴 없음) → 동료 고용 → 그 동료 폴더를 --add-dir로 새 대화 출근', { timeout: 60000, skip: !hasLaunchChanged && 'dev5 boards.onLaunchChanged 병합 전' }, async () => {
  const { mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { bootBoard, waitBoardRun } = await import('./helpers/fake-board.js');
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    const f = h.send({ type: 'createRoom', name: '폴더재출근' });
    const roomId = (await h.wait((x: J) => x.type === 'rooms' && x.rooms.some((r: J) => r.name === '폴더재출근'), f)).rooms.find((r: J) => r.name === '폴더재출근').id;
    const board = await bootBoard(h, roomId);
    assert.equal((board.run as J).argv.includes('--add-dir'), false);
    const cwd = join(h.dir, 'workspace', 'proj', 'app'); mkdirSync(cwd, { recursive: true });
    await h.hire({ name: '폴더동료', roomId, cwd } as J);
    const again = await waitBoardRun(h, roomId, { skip: 1, timeoutMs: 15000 });
    const i = again.argv.indexOf('--add-dir');
    assert.ok(i >= 0 && again.argv[i + 1] === cwd, `--add-dir ${cwd}: ${JSON.stringify(again.argv)}`);
    // 아직 턴이 없는 게시판(hasHistory false)은 이을 대화가 없어 새 대화로 뜬다 — 턴이 있으면 --resume(아래 테스트)
    assert.equal(again.argv.includes('--resume'), false, '턴 없음 → 새 대화');
  } finally { await h.close(); }
});

test('D-B5: 턴을 한 번 한 게시판은 동료 고용 뒤 곧바로 같은 대화(--resume 같은 sid)로 다시 출근하고 --add-dir에 그 동료 cwd', { timeout: 60000, skip: !hasLaunchChanged && 'dev5 boards.onLaunchChanged 병합 전' }, async () => {
  const { mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { bootBoard, waitBoardRun, boardAfter } = await import('./helpers/fake-board.js');
  const h = await startServer({ boards: true });
  try {
    await h.snapshot();
    const f = h.send({ type: 'createRoom', name: '이어가기' });
    const roomId = (await h.wait((x: J) => x.type === 'rooms' && x.rooms.some((r: J) => r.name === '이어가기'), f)).rooms.find((r: J) => r.name === '이어가기').id;
    const board = await bootBoard(h, roomId);
    // 외부 입력 턴 한 번(대화 기록이 생긴다) → 쉬는 중으로
    let from = h.messages.length;
    await board.promptSubmit('안녕');
    await board.questList();
    await board.stop();
    await boardAfter(h, roomId, (b: J) => b.status === 'idle', from);
    const cwd = join(h.dir, 'workspace', 'proj', 'next'); mkdirSync(cwd, { recursive: true });
    await h.hire({ name: '이어동료', roomId, cwd } as J);
    const again = await waitBoardRun(h, roomId, { skip: 1, timeoutMs: 15000 });
    const i = again.argv.indexOf('--add-dir');
    assert.ok(i >= 0 && again.argv[i + 1] === cwd, `--add-dir ${cwd}: ${JSON.stringify(again.argv)}`);
    const r = again.argv.indexOf('--resume');
    assert.ok(r >= 0 && again.argv[r + 1] === board.sid, `같은 sid로 --resume: ${JSON.stringify(again.argv)}`);
  } finally { await h.close(); }
});

// qa2 결함: 출근 중 questOnly 세션에 summon([보류 풀기], A-12) → 곧바로 questOnly:false·heldPersonal 0 방송 + 보류됐던 개인 의뢰 시작
test('A-12 [보류 풀기]: 출근 중 questOnly 동료에게 summon → questOnly 해제가 바로 방송되고 보류된 개인 의뢰가 붙여 넣어진다', { timeout: 180000 }, async () => {
  const { questServer, room, peer } = await import('./helpers/quest-flow.js');
  const { removeDir } = await import('./helpers/server-harness.js');
  // questOnly 세션을 만든다: 큐에 하위 의뢰가 남은 채 재시작(11.9) → 참여 동료가 questOnly로 출근
  let h = await questServer();
  let dir;
  try {
    const { post, questAfter, statusIs, plan, assign, ok } = await import('./helpers/quest-flow.js');
    const r = await room(h, '보류팀', ['Ann']);
    const ann = r.ids[0];
    const a = await post(h, { roomId: r.roomId, participants: r.ids, planFirst: false } as J);
    await questAfter(h, a.questId, statusIs('planning'));
    await plan(r.board, a.questId, [{ key: 'k1', title: '일', text: '일', assignee: ann, deps: [] }]);
    await peer(h, ann).prompt('하던 일');
    await h.agentAfter(ann, (x: J) => x.status === 'working');
    const f = h.send({ type: 'order', id: ann, text: '보류될 개인 일 P', requestId: 'p-1' });
    await h.wait((x: J) => x.type === 'orderAccepted' && x.requestId === 'p-1', f);
    const s1 = ok(await assign(r.board, a.questId, 'k1'));
    await h.agentAfter(ann, (x: J) => (x.queue || []).some((it: J) => it.questRef?.subId === s1.subId));
    dir = h.dir;
    await h.close({ keepDir: true });
    h = await startServer({ boards: true, reuseDir: dir } as J);
    await h.snapshot();
    const on = await h.agentAfter(ann, (x: J) => x.status !== 'offline' && x.questOnly === true);
    assert.equal(on.heldPersonal, 1);
    // 세션 준비 + 하위 의뢰 한 건 처리(큐의 퀘스트 항목이 빠지게) → 쉬는 중
    const p = peer(h, ann);
    await p.raw({ hook_event_name: 'SessionStart', source: 'startup' });
    await p.prompt((h.agent(ann).queue || []).find((it: J) => it.questRef)?.text ?? '');
    await p.stop();
    await h.agentAfter(ann, (x: J) => x.status === 'idle' && x.questOnly === true);
    const before = (await h.fakeInput(ann)).length;
    const from = h.messages.length;
    h.send({ type: 'summon', id: ann });
    await h.agentAfter(ann, (x: J) => x.questOnly === false && x.heldPersonal === 0, from);
    await h.waitInput(ann, (_b: J, text: J) => text.includes('보류될 개인 일 P'), { from: before });
  } finally { await h.close(); if (dir) await removeDir(dir); }
});
