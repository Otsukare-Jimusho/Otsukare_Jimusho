// G1 수용 시나리오 자동 검증 (기획서 v4 7장·5장 S1~S3) — 실제 server/index.js + 가짜 claude + 실제 hooks/emit.js
// qa는 실제 앱 검수, 이 파일은 자동화. 하네스: tests/helpers/server-harness.js
import test from 'node:test';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { startServer, INJECT_EVENTS, sleep, removeDir, stripNoise } from './helpers/server-harness.js';
// 실제로 띄운 실행 인자의 세션 id(출근 메시지가 늦게 와도 옛 sessionId를 쓰지 않게 — 고용 직후 경합)
type Harness = Awaited<ReturnType<typeof startServer>>;
// WebSocket으로 받은 서버 메시지·동료 모습 (외부 JSON)
type Ws = Record<string, any>;
const sidOf = (run: { argv?: string[] } | null | undefined) => { const a = run?.argv ?? []; const i = a.indexOf('--session-id'); return i >= 0 ? a[i + 1] : a[a.indexOf('--resume') + 1]; };

// 연결 단계별 스위치 — 해당 머지가 feat/map에 들어오면 true로 바꾼다
const ROOMS_WS = true;      // dev2: 방 WS 메시지·saveAgents 세 필드·publicAgent.rulesPending (9ae2cd7)
const INJECT_WIRED = true;  // dev4: /hook 주입 응답·/hook-ack·출근 시 injected 복원 (4fd0e36)
const LOBBY_FILL = true;    // dev2: publicAgent가 roomId ?? 'lobby'로 채움 (2553e14)
const injectSkip = ROOMS_WS && INJECT_WIRED ? false : 'dev4 /hook 주입 연결 머지 후 활성화';
const legacySkip = LOBBY_FILL ? false : "dev2 publicAgent roomId ?? 'lobby' 머지 후 활성화";
const roomsSkip = ROOMS_WS ? false : 'dev2 방 연결 머지 후 활성화';

// PM 결정: publicAgent는 roomId가 없으면 'lobby'로 채워 내보낸다
const PUBLIC_LOBBY = 'lobby';
const RULES_HEAD = (name: string, rev: number) => `[오츠카레 사무소 · 방 규칙 · ${name} · v${rev}]`;
const RELEASE_HEAD = '[오츠카레 사무소 · 방 규칙 해제]';
const ctxOf = (stdout: string) => JSON.parse(stdout).hookSpecificOutput.additionalContext;

test('S1: 방이 없으면 주입 hook 3종 모두 204·nonce 없음, emit.js stdout 비어 있음, 칩 없음', { timeout: 60000 }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '기준선' });
    const run = await h.summon(id);
    assert.equal(run.env.JIMUSHO_AGENT_ID, id);
    assert.equal(run.env.JIMUSHO_PORT, String(h.port));
    const sid = sidOf(run);

    const events: Record<string, Ws> = {
      SessionStart: { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' },
      UserPromptSubmit: { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '안녕' },
      SubagentStart: { hook_event_name: 'SubagentStart', session_id: sid, agent_id: 'sub1', agent_type: 'Explore' },
    };
    for (const name of INJECT_EVENTS) {
      // Claude Code가 실제로 부르는 경로: emit.js stdout이 비어야 hook 출력이 지금과 바이트 단위로 같다
      const r = await h.runEmit(run, events[name]);
      assert.equal(r.code, 0, `${name} exit`);
      assert.equal(r.stdout, '', `${name} stdout`);
      // 서버 응답 자체도 확인
      const res = await h.postHook(id, events[name]);
      assert.equal(res.status, 204, name);
      assert.equal(res.nonce, null, `${name} nonce`);
      assert.equal(res.text, '', `${name} body`);
    }
    await sleep(200);
    const a = h.agent(id);
    // 계약 3.5: 필드가 반드시 있어야 한다 (없어서 통과하는 일이 없게) — 연결된 단계만 엄격하게
    if (ROOMS_WS) assert.equal(a.rulesPending, false); else assert.ok(!a.rulesPending);
    if (INJECT_WIRED) assert.equal(a.injected, null); else assert.equal(a.injected ?? null, null);
    if (LOBBY_FILL) assert.equal(a.roomId, PUBLIC_LOBBY, '새 동료는 로비');
    assert.equal('injectedRecord' in a, false);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

// 계약 3.6: createRoom {name} → {type:'rooms', rooms}, updateRoom {roomId, rules}, moveAgent {id, roomId}
async function makeRoom(h: Harness, name: string, rules?: string | null) {
  let from = h.send({ type: 'createRoom', name });
  const room = (await h.wait((m: Ws) => m.type === 'rooms' && m.rooms.some((r: Ws) => r.name === name && !r.deletedAt), from)).rooms.find((r: Ws) => r.name === name);
  if (rules != null) {
    from = h.send({ type: 'updateRoom', roomId: room.id, rules });
    await h.wait((m: Ws) => m.type === 'rooms' && m.rooms.some((r: Ws) => r.id === room.id && r.rules === rules), from);
  }
  return room.id;
}
async function moveTo(h: Harness, id: string, roomId: string) {
  const from = h.send({ type: 'moveAgent', id, roomId });
  return h.agentAfter(id, (a: Ws) => a.roomId === roomId, from);
}
async function deleteRoom(h: Harness, roomId: string) {
  const from = h.send({ type: 'deleteRoom', roomId });
  await h.wait((m: Ws) => m.type === 'rooms' && m.rooms.some((r: Ws) => r.id === roomId && r.deletedAt), from);
}
async function setRules(h: Harness, roomId: string, rules: string) {
  const from = h.send({ type: 'updateRoom', roomId, rules });
  return (await h.wait((m: Ws) => m.type === 'rooms' && m.rooms.some((r: Ws) => r.id === roomId && r.rules === rules), from)).rooms.find((r: Ws) => r.id === roomId);
}

test('S2: 규칙 적용 → ack 후 칩 사라짐, 규칙 변경 → 다음 의뢰에 새 버전, SubagentStart는 부모와 같은 버전', { timeout: 60000, skip: injectSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '결제담당' });
    const roomId = await makeRoom(h, '결제 모듈', '보고는 결론 먼저.');
    await moveTo(h, id, roomId);
    const run = await h.summon(id);
    const sid = sidOf(run);

    // 출근: 칩이 뜬 상태 → SessionStart에서 규칙 블록 v1, emit.js가 ack → 칩 사라짐
    assert.equal(h.agent(id).status !== 'offline' && h.agent(id).rulesPending, true, '출근 중 + 아직 안 넣음 → 칩');
    let r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    assert.equal(r.code, 0);
    let ctx = ctxOf(r.stdout);
    assert.ok(ctx.startsWith(RULES_HEAD('결제 모듈', 1)), ctx);
    assert.match(ctx, /=== 방 규칙 시작 ===\n보고는 결론 먼저\.\n=== 방 규칙 끝 ===$/);
    let a = await h.agentAfter(id, (x: Ws) => x.rulesPending === false && x.injected?.rulesRev === 1);
    assert.equal(a.injected.roomId, roomId);

    // 같은 버전이면 의뢰마다 다시 넣지 않는다
    r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '첫 과업' });
    assert.equal(r.stdout, '');

    // 규칙을 고치면(v2) 칩이 뜨고, 다음 의뢰에 v2가 들어간 뒤 사라진다
    let from = h.messages.length;
    await setRules(h, roomId, '보고는 3줄 이내.');
    await h.agentAfter(id, (x: Ws) => x.rulesPending === true, from);
    r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '두 번째 과업' });
    ctx = ctxOf(r.stdout);
    assert.ok(ctx.startsWith(RULES_HEAD('결제 모듈', 2)), ctx);
    a = await h.agentAfter(id, (x: Ws) => x.rulesPending === false && x.injected?.rulesRev === 2);
    const parentText = a.injected.text;

    // 언어를 바꿔도 rev가 같으면 다시 넣지 않는다 (4.7 · same()은 텍스트가 아니라 roomId·rulesRev 비교)
    h.send({ type: 'setLang', lang: 'en' });
    await sleep(200);
    r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'third task' });
    assert.equal(r.stdout, '', '언어만 바뀌면 재주입 없음');
    h.send({ type: 'setLang', lang: 'ko' });
    await sleep(200);

    // 다시 고쳐도(v3) 의뢰가 들어가기 전의 서브에이전트는 부모와 같은 v2를 받는다 · nonce 없음 · 상태 불변
    from = h.messages.length;
    await setRules(h, roomId, '보고는 한 줄.');
    await h.agentAfter(id, (x: Ws) => x.rulesPending === true, from);
    const sub = await h.postHook(id, { hook_event_name: 'SubagentStart', session_id: sid, agent_id: 'sub1', agent_type: 'Explore' });
    assert.equal(sub.status, 200);
    assert.equal(sub.nonce, null);
    assert.deepEqual(sub.json, { hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: parentText } });
    // 같은 서브에이전트가 재개돼도 서버는 거르지 않는다
    assert.equal((await h.postHook(id, { hook_event_name: 'SubagentStart', session_id: sid, agent_id: 'sub1', agent_type: 'Explore' })).json.hookSpecificOutput.additionalContext, parentText);
    // emit.js 경로도 같은 본문을 그대로 넘기고 ack하지 않는다
    r = await h.runEmit(run, { hook_event_name: 'SubagentStart', session_id: sid, agent_id: 'sub2', agent_type: 'Explore' });
    assert.equal(ctxOf(r.stdout), parentText);
    await sleep(200);
    a = h.agent(id);
    assert.equal(a.injected.rulesRev, 2, 'SubagentStart는 injected를 바꾸지 않는다');
    assert.equal(a.rulesPending, true);
  } finally {
    await h.close();
  }
});

test('S2: 일하는 중에 방을 지우면 칩이 뜨고, 다음 의뢰에 해제 블록 → ack 후 injected null', { timeout: 60000, skip: injectSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '삭제담당' });
    const roomId = await makeRoom(h, '임시방', '표로 정리해 주세요.');
    await moveTo(h, id, roomId);
    const run = await h.summon(id);
    const sid = sidOf(run);
    await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    await h.agentAfter(id, (x: Ws) => x.injected?.rulesRev === 1 && x.rulesPending === false);

    // 삭제 → 소속 동료 agent 방송(4.3) · effective null(2.2) → 칩
    const from = h.messages.length;
    await deleteRoom(h, roomId);
    await h.agentAfter(id, (x: Ws) => x.rulesPending === true, from);
    const r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '다음 과업' });
    assert.ok(ctxOf(r.stdout).startsWith(RELEASE_HEAD));
    await h.agentAfter(id, (x: Ws) => x.injected === null && x.rulesPending === false);
    // 서브에이전트에게도 더는 아무것도 주지 않는다
    assert.equal((await h.postHook(id, { hook_event_name: 'SubagentStart', session_id: sid, agent_id: 's9', agent_type: 'Explore' })).status, 204);
  } finally {
    await h.close();
  }
});

test('늦게 온 옛 ack: v3 ack 뒤 v2 ack가 오면 injected는 v2로 돌아가지만 칩이 다시 떠 다음 회차에 v3를 넣는다', { timeout: 60000, skip: injectSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '늦은ack' });
    const roomId = await makeRoom(h, '경합방', 'v1');
    await moveTo(h, id, roomId);
    const run = await h.summon(id);
    const sid = sidOf(run);
    await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    await h.agentAfter(id, (x: Ws) => x.injected?.rulesRev === 1);

    // emit.js를 거치지 않고 응답만 받아 nonce를 들고 있는다 (ack 지연 흉내)
    await setRules(h, roomId, 'v2');
    const r2 = await h.postHook(id, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'p2' });
    assert.equal(r2.status, 200);
    assert.match(r2.nonce!, /^[0-9a-f]{16,128}$/);
    await setRules(h, roomId, 'v3');
    const r3 = await h.postHook(id, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'p3' });
    assert.notEqual(r3.nonce, r2.nonce);

    let from = h.messages.length;
    assert.equal((await h.hookAck(id, r3.nonce)).status, 204);
    await h.agentAfter(id, (x: Ws) => x.injected?.rulesRev === 3 && x.rulesPending === false, from);
    from = h.messages.length;
    assert.equal((await h.hookAck(id, r2.nonce)).status, 204);
    await h.agentAfter(id, (x: Ws) => x.injected?.rulesRev === 2 && x.rulesPending === true, from);
    // 같은 nonce 재전송은 멱등
    assert.equal((await h.hookAck(id, r2.nonce)).status, 204);

    const again = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'p4' });
    assert.ok(ctxOf(again.stdout).startsWith(RULES_HEAD('경합방', 3)));
    await h.agentAfter(id, (x: Ws) => x.injected?.rulesRev === 3 && x.rulesPending === false);
  } finally {
    await h.close();
  }
});

test('S3: 퇴근 중 로비로 옮긴 뒤 resume 출근 → SessionStart가 해제 블록, ack 후 injected null', { timeout: 60000, skip: injectSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '이동담당' });
    const roomId = await makeRoom(h, '블로그팀', '존댓말로 써 주세요.');
    await moveTo(h, id, roomId);
    let run = await h.summon(id);
    const sid = sidOf(run);
    let r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    assert.ok(ctxOf(r.stdout).startsWith(RULES_HEAD('블로그팀', 1)));
    await h.agentAfter(id, (x: Ws) => x.injected?.rulesRev === 1);
    await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '글 써 줘' }); // 기록 생김 → 다음 출근은 resume

    // 퇴근 → 로비로 이동 (퇴근 중이라 칩은 뜨지 않는다)
    await h.dismiss(id);
    let a = await moveTo(h, id, 'lobby');
    assert.equal(a.rulesPending, false);

    // 같은 대화로 resume 출근: injectedRecord가 복원되어 칩이 뜨고, SessionStart가 해제 블록을 보낸다
    const fromOn = h.messages.length;
    run = await h.summon(id);
    // Windows 하네스는 .cmd를 거쳐 줄바꿈이 든 인자(이름표 형식 시스템 프롬프트) 뒤가 잘린다 → 잘리지 않았을 때만 인자로 확인하고, 아래 sessionId로 본다
    if (run.argv.includes('-n')) assert.ok(run.argv.includes('--resume'), `resume 출근: ${run.argv.join(' ')}`);
    a = await h.agentAfter(id, (x: Ws) => x.status !== 'offline', fromOn);
    assert.equal(a.sessionId, sid);
    assert.equal(a.injected?.rulesRev, 1, 'injectedRecord 복원');
    assert.equal(a.rulesPending, true);
    r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'resume' });
    const ctx = ctxOf(r.stdout);
    assert.ok(ctx.startsWith(RELEASE_HEAD), ctx);
    a = await h.agentAfter(id, (x: Ws) => x.injected == null && x.rulesPending === false);

    // 해제가 들어간 뒤로는 아무것도 넣지 않는다
    r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '다음 글' });
    assert.equal(r.stdout, '');
  } finally {
    await h.close();
  }
});

test('S3: injectedRecord는 다른 대화(sessionId)로 출근하면 복원하지 않는다 → 해제 블록 없음', { timeout: 60000, skip: injectSkip }, async () => {
  // 이전 대화 s-old에서 v1이 들어갔다는 기록을 가진 채, 기록 없는 동료(새 대화)로 출근
  const h = await startServer({
    lang: 'ko',
    data: {
      'agents.json': [{ id: 'a1', name: '새대화', job: { preset: 'developer' }, role: '', sessionId: 's-old', hasHistory: false, xp: 0, createdAt: 1, queue: [], roomId: 'lobby', cwd: tmpdir(),
        injectedRecord: { sessionId: 's-old', roomId: 'r_gone', rulesRev: 1, text: '[오츠카레 사무소 · 방 규칙 · 옛방 · v1]' } }],
    },
  });
  try {
    const run = await h.summon('a1');
    const a = await h.agentAfter('a1', (x: Ws) => x.status !== 'offline');
    assert.notEqual(a.sessionId, 's-old', '기록 없음 → 새 sessionId');
    assert.equal(a.injected ?? null, null);
    assert.equal(a.rulesPending, false);
    const r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: a.sessionId, source: 'startup' });
    assert.equal(r.stdout, '');
  } finally {
    await h.close();
  }
});


test('기존 데이터(roomId 없는 동료)도 공개 상태에 roomId·rulesPending·injected를 갖는다', { timeout: 60000, skip: legacySkip }, async () => {
  const h = await startServer({
    lang: 'ko',
    data: { 'agents.json': [{ id: 'old1', name: '옛동료', job: { preset: 'writer' }, role: '', sessionId: 's-old', hasHistory: true, xp: 3, createdAt: 1, queue: [] }] },
  });
  try {
    const a = (await h.snapshot()).agents.find((x: Ws) => x.id === 'old1');
    assert.equal(a.roomId, PUBLIC_LOBBY);
    assert.equal(a.rulesPending, false);
    if (INJECT_WIRED) assert.equal(a.injected, null);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('저장 → 서버 재기동 → roomId·injectedRecord·recordedPrompt가 그대로 유지된다 (saveAgents 화이트리스트)', { timeout: 60000, skip: roomsSkip }, async () => {
  const room = { id: 'r_keep', name: '보존방', rules: '결론 먼저.', rulesRev: 2, prevRules: '예전', order: 1, createdAt: 1, deletedAt: null };
  const seeded = {
    id: 'k1', name: '보존', job: { preset: 'developer' }, role: '존댓말', sessionId: 's-keep', hasHistory: true, xp: 0, createdAt: 1, queue: [], cwd: tmpdir(),
    roomId: 'r_keep',
    injectedRecord: { sessionId: 's-keep', roomId: 'r_keep', rulesRev: 2, text: '[오츠카레 사무소 · 방 규칙 · 보존방 · v2]' },
    recordedPrompt: { sessionId: 's-keep', parts: { job: { preset: 'developer' }, role: '존댓말' }, text: '…', labeled: true, at: 1 },
  };
  const h1 = await startServer({ lang: 'ko', data: { 'agents.json': [seeded], 'rooms.json': { officeRules: null, rooms: [{ id: 'lobby', name: null, order: 0 }, room] } } });
  let dir: string | null = h1.dir;
  try {
    // 저장을 일으킨다: 다른 동료 고용 + 그 동료를 방으로 이동(moveAgent) → saveAgents()가 전체를 다시 쓴다
    // → 화이트리스트에 세 필드가 없으면 여기서 사라진다
    const other = await h1.hire({ name: '새동료' });
    await moveTo(h1, other.id, 'r_keep');
    await sleep(200);
    const file1 = await h1.readData('agents.json');
    const saved = file1.find((x: Ws) => x.id === 'k1');
    for (const k of ['roomId', 'injectedRecord', 'recordedPrompt'] as const) assert.deepEqual(saved[k], seeded[k], `저장 후 ${k}`);
    assert.equal(file1.find((x: Ws) => x.id === other.id).roomId, 'r_keep', 'moveAgent 결과도 저장');
    // 공개 상태에는 injectedRecord가 나오지 않는다 (계약 3.5)
    assert.equal(h1.messages.some((m: Ws) => (m.type === 'agent' && 'injectedRecord' in m.agent) || (m.type === 'snapshot' && m.agents.some((x: Ws) => 'injectedRecord' in x))), false);
    await h1.close({ keepDir: true });

    const h2 = await startServer({ lang: 'ko', reuseDir: dir as never }); // 하네스는 아직 JS(기본값 null로 추론)
    try {
      const snap = await h2.snapshot();
      const a = snap.agents.find((x: Ws) => x.id === 'k1');
      assert.equal(a.roomId, 'r_keep', '재기동 후 roomId');
      assert.equal(snap.agents.find((x: Ws) => x.id === other.id).roomId, 'r_keep');
      assert.ok(snap.rooms.some((r: Ws) => r.id === 'r_keep' && r.rulesRev === 2 && r.prevRules === '예전'), '재기동 후 rooms.json');
      assert.equal(a.injected ?? null, null, '퇴근 상태: injected는 출근(summon) 때 복원');
      assert.equal('injectedRecord' in a, false, 'injectedRecord는 공개하지 않는다(계약 3.5)');
      assert.deepEqual(a.recordedPrompt?.parts, seeded.recordedPrompt.parts, '재기동 후 recordedPrompt');
      const again = (await h2.readData('agents.json')).find((x: Ws) => x.id === 'k1');
      for (const k of ['roomId', 'injectedRecord', 'recordedPrompt'] as const) assert.deepEqual(again[k], seeded[k], `재기동 후 파일 ${k}`);
      // 같은 대화로 출근하면 기록에서 복원된다 (dev4 연결 뒤)
      if (INJECT_WIRED) {
        await h2.summon('k1');
        const on = await h2.agentAfter('k1', (x: Ws) => x.status !== 'offline');
        assert.equal(on.injected?.rulesRev, 2);
      }
    } finally {
      await h2.close();
      dir = null;
    }
  } finally {
    if (dir) { await h1.close().catch(() => {}); await removeDir(dir); }
  }
});

test('방 WS(계약 3.6): 만들기·규칙·이동·삭제와 rulesPending 계산 (주입 없이)', { timeout: 60000, skip: roomsSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '칩확인', offline: true }); // 고용하면 바로 출근하므로 퇴근시켜 둔다
    const roomId = await makeRoom(h, '칩방', null);
    // 규칙 없는 방으로 옮기면 effective null → 칩 없음
    let a = await moveTo(h, id, roomId);
    assert.equal(a.rulesPending, false);
    // 퇴근 중에는 규칙이 생겨도 칩이 뜨지 않는다
    await setRules(h, roomId, '결론 먼저.');
    await sleep(100);
    assert.equal(h.agent(id).rulesPending, false, '퇴근 중');
    // 출근하면 아직 넣은 적이 없으니 칩
    const fromOn = h.messages.length;
    await h.summon(id);
    a = await h.agentAfter(id, (x: Ws) => x.status !== 'offline', fromOn);
    assert.equal(a.rulesPending, true);
    // 규칙을 비우면 칩이 사라진다(빈 규칙 → effective null, injected null)
    let from = h.messages.length;
    await setRules(h, roomId, '');
    await h.agentAfter(id, (x: Ws) => x.rulesPending === false, from);
    // 다시 규칙 → 칩, 방 삭제 → 칩 사라짐 (소속 동료 agent 방송)
    from = h.messages.length;
    await setRules(h, roomId, '다시.');
    await h.agentAfter(id, (x: Ws) => x.rulesPending === true, from);
    from = h.messages.length;
    await deleteRoom(h, roomId);
    await h.agentAfter(id, (x: Ws) => x.rulesPending === false, from);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('하네스: errors는 node 경고와 Windows node-pty 종료 소음만 뺀다', async () => {
  const noise = ['C:/x/node-pty/lib/conpty_console_list_agent.js:13', 'var consoleProcessList = getConsoleProcessList(shellPid);', '   ^', 'Error: AttachConsole failed', '    at Object.<anonymous> (x)', 'Node.js v24.12.0'].join('\n');
  assert.equal(stripNoise(noise), '');
  assert.equal(stripNoise(`(node:12) ExperimentalWarning: x\n진짜 오류\n${noise}\n그 뒤 오류`), '진짜 오류\n그 뒤 오류');
  assert.equal(stripNoise('Error: EADDRINUSE'), 'Error: EADDRINUSE');
  // "Node.js v" 줄 없이 잘리고 서버의 진짜 오류가 끼어든 경우 → 진짜 오류와 그 스택은 남는다 (qa 재현)
  assert.equal(
    stripNoise('C:/x/conpty_console_list_agent.js:13\nError: AttachConsole failed\nTypeError: real bug (no Node.js line)\n    at handle (server/index.js:900)'),
    'TypeError: real bug (no Node.js line)\n    at handle (server/index.js:900)');
  // 소음 블록 한가운데 끼어든 줄도 남는다
  assert.equal(stripNoise(['C:/x/conpty_console_list_agent.js:13', 'var consoleProcessList = getConsoleProcessList(shellPid);', '서버 오류: 저장 실패', '   ^', 'Node.js v24.12.0'].join('\n')), '서버 오류: 저장 실패\n   ^\nNode.js v24.12.0');
});
