// G1 수용 시나리오 자동 검증 (기획서 v4 7장·5장 S1~S3) — 실제 server/index.js + 가짜 claude + 실제 hooks/emit.js
// qa는 실제 앱 검수, 이 파일은 자동화. 하네스: tests/helpers/server-harness.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, INJECT_EVENTS, sleep } from './helpers/server-harness.js';

// S2·S3는 dev2(방 WS 메시지·effectiveOf 연결)와 dev4(/hook 주입·/hook-ack) 연결이 feat/map에 머지되면 켠다
const ROOMS_WIRED = false;
const wiredSkip = ROOMS_WIRED ? false : 'dev2 방 WS 메시지 · dev4 /hook 주입 연결 머지 후 활성화';

const RULES_HEAD = (name, rev) => `[오츠카레 사무소 · 방 규칙 · ${name} · v${rev}]`;
const RELEASE_HEAD = '[오츠카레 사무소 · 방 규칙 해제]';
const ctxOf = (stdout) => JSON.parse(stdout).hookSpecificOutput.additionalContext;

test('S1: 방이 없으면 주입 hook 3종 모두 204·nonce 없음, emit.js stdout 비어 있음, 칩 없음', { timeout: 60000 }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '기준선' });
    const run = await h.summon(id);
    assert.equal(run.env.JIMUSHO_AGENT_ID, id);
    assert.equal(run.env.JIMUSHO_PORT, String(h.port));
    const sid = h.agent(id).sessionId;

    const events = {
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
    if (ROOMS_WIRED) {
      // 계약 3.5: 필드가 반드시 있어야 한다 (없어서 통과하는 일이 없게)
      assert.equal(a.rulesPending, false);
      assert.equal(a.injected, null);
      assert.ok('roomId' in a, 'roomId 필드');
    } else {
      assert.ok(!a.rulesPending, 'rulesPending 없음');
      assert.equal(a.injected ?? null, null, 'injected 없음');
    }
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

// 계약 3.6: createRoom {name} → {type:'rooms', rooms}, updateRoom {roomId, rules}, moveAgent {id, roomId}
async function makeRoom(h, name, rules) {
  let from = h.send({ type: 'createRoom', name });
  const room = (await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.name === name && !r.deletedAt), from)).rooms.find((r) => r.name === name);
  if (rules != null) {
    from = h.send({ type: 'updateRoom', roomId: room.id, rules });
    await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.id === room.id && r.rules === rules), from);
  }
  return room.id;
}
async function moveTo(h, id, roomId) {
  const from = h.send({ type: 'moveAgent', id, roomId });
  return h.agentAfter(id, (a) => a.roomId === roomId, from);
}
async function deleteRoom(h, roomId) {
  const from = h.send({ type: 'deleteRoom', roomId });
  await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.id === roomId && r.deletedAt), from);
}
async function setRules(h, roomId, rules) {
  const from = h.send({ type: 'updateRoom', roomId, rules });
  return (await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.id === roomId && r.rules === rules), from)).rooms.find((r) => r.id === roomId);
}

test('S2: 규칙 적용 → ack 후 칩 사라짐, 규칙 변경 → 다음 의뢰에 새 버전, SubagentStart는 부모와 같은 버전', { timeout: 60000, skip: wiredSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '결제담당' });
    const roomId = await makeRoom(h, '결제 모듈', '보고는 결론 먼저.');
    await moveTo(h, id, roomId);
    const run = await h.summon(id);
    const sid = h.agent(id).sessionId;

    // 출근: 칩이 뜬 상태 → SessionStart에서 규칙 블록 v1, emit.js가 ack → 칩 사라짐
    assert.equal((await h.agentAfter(id, (a) => a.status !== 'offline')).rulesPending, true);
    let r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    assert.equal(r.code, 0);
    let ctx = ctxOf(r.stdout);
    assert.ok(ctx.startsWith(RULES_HEAD('결제 모듈', 1)), ctx);
    assert.match(ctx, /=== 방 규칙 시작 ===\n보고는 결론 먼저\.\n=== 방 규칙 끝 ===$/);
    let a = await h.agentAfter(id, (x) => x.rulesPending === false && x.injected?.rulesRev === 1);
    assert.equal(a.injected.roomId, roomId);

    // 같은 버전이면 의뢰마다 다시 넣지 않는다
    r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '첫 과업' });
    assert.equal(r.stdout, '');

    // 규칙을 고치면(v2) 칩이 뜨고, 다음 의뢰에 v2가 들어간 뒤 사라진다
    let from = h.messages.length;
    await setRules(h, roomId, '보고는 3줄 이내.');
    await h.agentAfter(id, (x) => x.rulesPending === true, from);
    r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '두 번째 과업' });
    ctx = ctxOf(r.stdout);
    assert.ok(ctx.startsWith(RULES_HEAD('결제 모듈', 2)), ctx);
    a = await h.agentAfter(id, (x) => x.rulesPending === false && x.injected?.rulesRev === 2);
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
    await h.agentAfter(id, (x) => x.rulesPending === true, from);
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

test('S2: 일하는 중에 방을 지우면 칩이 뜨고, 다음 의뢰에 해제 블록 → ack 후 injected null', { timeout: 60000, skip: wiredSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '삭제담당' });
    const roomId = await makeRoom(h, '임시방', '표로 정리해 주세요.');
    await moveTo(h, id, roomId);
    const run = await h.summon(id);
    const sid = h.agent(id).sessionId;
    await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    await h.agentAfter(id, (x) => x.injected?.rulesRev === 1 && x.rulesPending === false);

    // 삭제 → 소속 동료 agent 방송(4.3) · effective null(2.2) → 칩
    const from = h.messages.length;
    await deleteRoom(h, roomId);
    await h.agentAfter(id, (x) => x.rulesPending === true, from);
    const r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '다음 과업' });
    assert.ok(ctxOf(r.stdout).startsWith(RELEASE_HEAD));
    await h.agentAfter(id, (x) => x.injected === null && x.rulesPending === false);
    // 서브에이전트에게도 더는 아무것도 주지 않는다
    assert.equal((await h.postHook(id, { hook_event_name: 'SubagentStart', session_id: sid, agent_id: 's9', agent_type: 'Explore' })).status, 204);
  } finally {
    await h.close();
  }
});

test('늦게 온 옛 ack: v3 ack 뒤 v2 ack가 오면 injected는 v2로 돌아가지만 칩이 다시 떠 다음 회차에 v3를 넣는다', { timeout: 60000, skip: wiredSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '늦은ack' });
    const roomId = await makeRoom(h, '경합방', 'v1');
    await moveTo(h, id, roomId);
    const run = await h.summon(id);
    const sid = h.agent(id).sessionId;
    await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    await h.agentAfter(id, (x) => x.injected?.rulesRev === 1);

    // emit.js를 거치지 않고 응답만 받아 nonce를 들고 있는다 (ack 지연 흉내)
    await setRules(h, roomId, 'v2');
    const r2 = await h.postHook(id, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'p2' });
    assert.equal(r2.status, 200);
    assert.match(r2.nonce, /^[0-9a-f]{16,128}$/);
    await setRules(h, roomId, 'v3');
    const r3 = await h.postHook(id, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'p3' });
    assert.notEqual(r3.nonce, r2.nonce);

    let from = h.messages.length;
    assert.equal((await h.hookAck(id, r3.nonce)).status, 204);
    await h.agentAfter(id, (x) => x.injected?.rulesRev === 3 && x.rulesPending === false, from);
    from = h.messages.length;
    assert.equal((await h.hookAck(id, r2.nonce)).status, 204);
    await h.agentAfter(id, (x) => x.injected?.rulesRev === 2 && x.rulesPending === true, from);
    // 같은 nonce 재전송은 멱등
    assert.equal((await h.hookAck(id, r2.nonce)).status, 204);

    const again = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'p4' });
    assert.ok(ctxOf(again.stdout).startsWith(RULES_HEAD('경합방', 3)));
    await h.agentAfter(id, (x) => x.injected?.rulesRev === 3 && x.rulesPending === false);
  } finally {
    await h.close();
  }
});

test('S3: 퇴근 중 로비로 옮긴 뒤 resume 출근 → SessionStart가 해제 블록, ack 후 injected null', { timeout: 60000, skip: wiredSkip }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '이동담당' });
    const roomId = await makeRoom(h, '블로그팀', '존댓말로 써 주세요.');
    await moveTo(h, id, roomId);
    let run = await h.summon(id);
    const sid = h.agent(id).sessionId;
    let r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    assert.ok(ctxOf(r.stdout).startsWith(RULES_HEAD('블로그팀', 1)));
    await h.agentAfter(id, (x) => x.injected?.rulesRev === 1);
    await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '글 써 줘' }); // 기록 생김 → 다음 출근은 resume

    // 퇴근 → 로비로 이동 (퇴근 중이라 칩은 뜨지 않는다)
    await h.dismiss(id);
    let a = await moveTo(h, id, 'lobby');
    assert.equal(a.rulesPending, false);

    // 같은 대화로 resume 출근: injectedRecord가 복원되어 칩이 뜨고, SessionStart가 해제 블록을 보낸다
    run = await h.summon(id);
    assert.ok(run.argv.includes('--resume'), `resume 출근: ${run.argv.join(' ')}`);
    a = await h.agentAfter(id, (x) => x.status !== 'offline');
    assert.equal(a.sessionId, sid);
    assert.equal(a.injected?.rulesRev, 1, 'injectedRecord 복원');
    assert.equal(a.rulesPending, true);
    r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: sid, source: 'resume' });
    const ctx = ctxOf(r.stdout);
    assert.ok(ctx.startsWith(RELEASE_HEAD), ctx);
    a = await h.agentAfter(id, (x) => x.injected == null && x.rulesPending === false);

    // 해제가 들어간 뒤로는 아무것도 넣지 않는다
    r = await h.runEmit(run, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '다음 글' });
    assert.equal(r.stdout, '');
  } finally {
    await h.close();
  }
});

test('S3: injectedRecord는 다른 대화(sessionId)로 출근하면 복원하지 않는다 → 해제 블록 없음', { timeout: 60000, skip: wiredSkip }, async () => {
  // 이전 대화 s-old에서 v1이 들어갔다는 기록을 가진 채, 기록 없는 동료(새 대화)로 출근
  const h = await startServer({
    lang: 'ko',
    data: {
      'agents.json': [{ id: 'a1', name: '새대화', job: { preset: 'developer' }, role: '', sessionId: 's-old', hasHistory: false, xp: 0, createdAt: 1, queue: [], roomId: 'lobby',
        injectedRecord: { sessionId: 's-old', roomId: 'r_gone', rulesRev: 1, text: '[오츠카레 사무소 · 방 규칙 · 옛방 · v1]' } }],
    },
  });
  try {
    const run = await h.summon('a1');
    const a = await h.agentAfter('a1', (x) => x.status !== 'offline');
    assert.notEqual(a.sessionId, 's-old', '기록 없음 → 새 sessionId');
    assert.equal(a.injected ?? null, null);
    assert.equal(a.rulesPending, false);
    const r = await h.runEmit(run, { hook_event_name: 'SessionStart', session_id: a.sessionId, source: 'startup' });
    assert.equal(r.stdout, '');
  } finally {
    await h.close();
  }
});
