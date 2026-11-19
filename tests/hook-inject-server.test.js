// 실제 서버 + hooks/emit.js: 방 규칙이 있을 때의 200 경로와 ack 반영 (기획서 v4 2.1~2.3, 계약 3.4)
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startServer, agent, HOOK_TOKEN } from './helpers/server.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOMS = {
  officeRules: null,
  rooms: [
    { id: 'lobby', name: null, order: 0 },
    { id: 'r_pay', name: '결제 모듈', rules: '커밋 전에 테스트를 돌려 주세요.', rulesRev: 3, prevRules: '', order: 1, createdAt: 1, deletedAt: null },
  ],
};
const ctxOf = (stdout) => JSON.parse(stdout).hookSpecificOutput.additionalContext;
// agents.json은 서버 저장이 끝난 시점에만 읽는다. Windows에서는 서버의 tmp→rename과 읽기가 겹치면
// 저장이 EPERM으로 실패하므로 폴링하지 않는다(/hook 응답 직후·/hook-ack 204 뒤에 한 번 읽기)
const recordOf = (s) => s.readData('agents.json').find((a) => a.id === 'a1').injectedRecord ?? null;

test('방 규칙 있음: SessionStart 주입 → ack 저장 → 같은 규칙이면 UserPromptSubmit 무출력, SubagentStart는 같은 블록', { timeout: 30000 }, async () => {
  const s = await startServer({ agents: [agent({ id: 'a1', roomId: 'r_pay' })], data: { 'rooms.json': ROOMS }, env: { JIMUSHO_LANG: 'ko' } });
  try {
    const r1 = await s.emit({ hook_event_name: 'SessionStart', session_id: 's1', source: 'resume' });
    assert.equal(r1.code, 0);
    assert.equal(r1.stdout.split('\n').length, 1); // JSON 한 줄(계약 3.4 a)
    const text = ctxOf(r1.stdout);
    assert.match(text, /결제 모듈/);
    assert.match(text, /v3/);
    assert.match(text, /커밋 전에 테스트를 돌려 주세요\./);
    assert.equal(JSON.parse(r1.stdout).hookSpecificOutput.hookEventName, 'SessionStart');
    // emit.js가 끝났을 때는 이미 ack가 반영·저장돼 있다(계약 3.4 b)
    assert.deepEqual(recordOf(s), { sessionId: 's1', roomId: 'r_pay', rulesRev: 3, text });

    const r2 = await s.emit({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: '다음 일' });
    assert.equal(r2.code, 0);
    assert.equal(r2.stdout, '');

    const r3 = await s.emit({ hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'sub1' });
    assert.equal(ctxOf(r3.stdout), text);
    assert.equal(JSON.parse(r3.stdout).hookSpecificOutput.hookEventName, 'SubagentStart');

    // 응답에는 nonce가 헤더로만 온다. SubagentStart는 nonce 없음
    const res = await s.post('/hook', { hook_event_name: 'SubagentStart', session_id: 's1' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-jimusho-nonce'), null);
    assert.deepEqual(Object.keys(await res.json()), ['hookSpecificOutput']);
    assert.equal(s.stderr(), '');
  } finally {
    await s.stop();
  }
});

test('계약 3.4(b): ack 요청을 보낸 클라이언트가 응답을 기다리지 않고 끊어도 상태는 반영·저장된다', { timeout: 30000 }, async () => {
  const s = await startServer({ agents: [agent({ id: 'a1', roomId: 'r_pay' })], data: { 'rooms.json': ROOMS } });
  try {
    const res = await s.post('/hook', { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'x' });
    assert.equal(res.status, 200);
    const nonce = res.headers.get('x-jimusho-nonce');
    assert.match(nonce, /^[0-9a-f]{32}$/);
    assert.equal(recordOf(s), null); // 응답만으로는 갱신하지 않는다

    const body = JSON.stringify({ nonce });
    const sock = net.connect(s.port, '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    sock.end(`POST /hook-ack HTTP/1.1\r\nHost: 127.0.0.1\r\nx-jimusho-token: ${HOOK_TOKEN}\r\nx-agent-id: a1\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
    sock.destroy(); // 응답을 읽지 않고 바로 끊는다
    await sleep(300); // 응답을 읽지 않으므로 끝을 알 수 없다 → 넉넉히 기다린 뒤 한 번만 읽는다(읽기·rename 경합 방지)
    assert.equal(recordOf(s)?.rulesRev, 3, 'ack가 반영되지 않음');
    const saved = recordOf(s);
    assert.equal(saved.sessionId, 's1');
    assert.equal(saved.roomId, 'r_pay');
    assert.match(saved.text, /커밋 전에 테스트를 돌려 주세요\./);

    // 같은 nonce 재전송은 멱등, 이후 같은 규칙이면 204
    assert.equal((await s.post('/hook-ack', { nonce })).status, 204);
    assert.equal((await s.post('/hook', { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'y' })).status, 204);
  } finally {
    await s.stop();
  }
});

test('출근 전(복원 전)에는 규칙 없는 동료의 SessionStart가 204이고 저장된 injectedRecord를 건드리지 않는다', { timeout: 30000 }, async () => {
  const record = { sessionId: 's1', roomId: 'r_pay', rulesRev: 3, text: '[옛 규칙]' };
  const s = await startServer({ agents: [agent({ id: 'a1', roomId: 'lobby', injectedRecord: record })], data: { 'rooms.json': ROOMS }, env: { JIMUSHO_LANG: 'ko' } });
  try {
    // 출근(summon)은 PTY가 필요해 여기서는 하지 않는다 → 메모리 injected가 null이라 SessionStart(resume)는 204.
    // 복원 경로(summon → injector.restore)는 dev3 통합 테스트(S3)가 실제 출근으로 확인한다.
    const r = await s.emit({ hook_event_name: 'SessionStart', session_id: 's1', source: 'resume' });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.deepEqual(recordOf(s), record); // 건드리지 않는다
  } finally {
    await s.stop();
  }
});

test('다른 대화 ack 무시: s1에서 받은 nonce가 /clear(s2) 뒤에 도착하면 injected·injectedRecord 그대로, s2 nonce는 s2로 기록', { timeout: 30000 }, async () => {
  const s = await startServer({ agents: [agent({ id: 'a1', roomId: 'r_pay' })], data: { 'rooms.json': ROOMS } });
  try {
    const nonceOf = async (ev) => {
      const res = await s.post('/hook', ev);
      assert.equal(res.status, 200, ev.hook_event_name);
      return res.headers.get('x-jimusho-nonce');
    };
    const agentRow = () => s.readData('agents.json').find((a) => a.id === 'a1');

    // (1) 아직 아무것도 확인되지 않은 상태: s1의 nonce를 받아 두고 /clear로 s2가 된 뒤 옛 nonce가 온다
    const old1 = await nonceOf({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'x' });
    const fresh = await nonceOf({ hook_event_name: 'SessionStart', session_id: 's2', source: 'clear' });
    await sleep(100); // /hook 응답 직후 onHook이 동기로 저장한다
    assert.equal(agentRow().sessionId, 's2', 'onHook이 sessionId를 따라가야 함');
    assert.equal((await s.post('/hook-ack', { nonce: old1 })).status, 204);
    await sleep(100);
    assert.equal(agentRow().injectedRecord ?? null, null, '옛 대화 ack가 기록되면 안 됨');

    // 새 대화의 nonce는 새 대화 기준으로 기록된다
    assert.equal((await s.post('/hook-ack', { nonce: fresh })).status, 204);
    assert.equal(agentRow().injectedRecord?.sessionId, 's2'); // 204가 오면 저장은 이미 끝났다(계약 3.4 b)
    const recordS2 = agentRow().injectedRecord;

    // (2) 확인된 기록이 있는 상태: s2에서 받은 nonce가 다시 /clear(s3) 뒤에 도착
    const old2 = await nonceOf({ hook_event_name: 'SessionStart', session_id: 's2', source: 'compact' });
    await nonceOf({ hook_event_name: 'SessionStart', session_id: 's3', source: 'clear' });
    await sleep(100);
    assert.equal(agentRow().sessionId, 's3');
    assert.equal((await s.post('/hook-ack', { nonce: old2 })).status, 204);
    await sleep(100);
    const row = agentRow();
    assert.deepEqual(row.injectedRecord, recordS2, '옛 대화 ack는 기록을 바꾸지 않는다');
    assert.notEqual(row.injectedRecord.sessionId, row.sessionId); // 남은 기록은 옛 대화 것 → 다음 출근 때 복원되지 않는다

    // 지금 대화(s3)는 확인된 주입이 없으므로 다음 의뢰에서 다시 넣는다
    assert.equal((await s.post('/hook', { hook_event_name: 'UserPromptSubmit', session_id: 's3', prompt: 'y' })).status, 200);
    assert.equal(s.stderr(), '');
  } finally {
    await s.stop();
  }
});
