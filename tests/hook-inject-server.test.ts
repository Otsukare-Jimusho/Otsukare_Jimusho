// 실제 서버 + hooks/emit.js: 방 규칙이 있을 때의 200 경로와 ack 반영 (기획서 v4 2.1~2.3, 계약 3.4)
// 하네스: tests/helpers/server-harness.js (퇴근 상태 동료에게 hook만 보낸다 → PTY 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { resolve } from 'node:path';
import { startServer } from './helpers/server-harness.js';

type H = Awaited<ReturnType<typeof startServer>>;
// agents.json 행·ws 메시지·hook 응답 본문 (서버가 보낸 외부 JSON)
type Row = Record<string, any>;

const CWD = resolve(import.meta.dirname, '..');
const ROOMS = {
  officeRules: null,
  rooms: [
    { id: 'lobby', name: null, order: 0 },
    { id: 'r_pay', name: '결제 모듈', rules: '커밋 전에 테스트를 돌려 주세요.', rulesRev: 3, prevRules: '', order: 1, createdAt: 1, deletedAt: null },
  ],
};
const offline = (over: Row = {}) => ({ id: 'a1', name: '검증', job: { preset: 'developer' }, role: '', cwd: CWD, sessionId: 's1', hasHistory: true, xp: 0, createdAt: 1, queue: [], ...over });
const boot = (agentOver: Row = {}) => startServer({ data: { 'agents.json': [offline(agentOver)], 'rooms.json': ROOMS } });
// 출근 없이 emit.js를 돌릴 때 쓰는 가짜 실행 기록 (summon()이 돌려주는 것과 같은 모양)
const runOf = (h: H) => ({ cwd: CWD, env: { JIMUSHO_AGENT_ID: 'a1', JIMUSHO_PORT: String(h.port), JIMUSHO_TOKEN: h.token } });
const ctxOf = (stdout: string) => JSON.parse(stdout).hookSpecificOutput.additionalContext;
// agents.json은 서버 저장이 끝난 시점에만 읽는다. Windows에서는 서버의 tmp→rename과 읽기가 겹치면
// 저장이 EPERM으로 실패하므로 폴링하지 않는다(/hook 응답 직후·/hook-ack 204 뒤에 한 번 읽기)
const rowOf = async (h: H) => (await h.readData('agents.json')).find((a: Row) => a.id === 'a1');
const recordOf = async (h: H) => (await rowOf(h)).injectedRecord ?? null;
const nonceOf = async (h: H, ev: Row) => {
  const res = await h.postHook('a1', ev);
  assert.equal(res.status, 200, ev.hook_event_name);
  assert.match(res.nonce as string, /^[0-9a-f]{16,128}$/);
  return res.nonce;
};

test('방 규칙 있음: SessionStart 주입 → ack 저장 → 같은 규칙이면 UserPromptSubmit 무출력, SubagentStart는 같은 블록', { timeout: 30000 }, async () => {
  const h = await boot({ roomId: 'r_pay' });
  try {
    const r1 = await h.runEmit(runOf(h), { hook_event_name: 'SessionStart', session_id: 's1', source: 'resume' });
    assert.equal(r1.code, 0);
    assert.equal(r1.stdout.split('\n').length, 1); // JSON 한 줄(계약 3.4 a)
    const text = ctxOf(r1.stdout);
    assert.match(text, /결제 모듈/);
    assert.match(text, /v3/);
    assert.match(text, /커밋 전에 테스트를 돌려 주세요\./);
    assert.equal(JSON.parse(r1.stdout).hookSpecificOutput.hookEventName, 'SessionStart');
    // emit.js가 끝났을 때는 이미 ack가 반영·저장돼 있다(계약 3.4 b)
    assert.deepEqual(await recordOf(h), { sessionId: 's1', roomId: 'r_pay', rulesRev: 3, text });

    const r2 = await h.runEmit(runOf(h), { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: '다음 일' });
    assert.equal(r2.code, 0);
    assert.equal(r2.stdout, '');

    const r3 = await h.runEmit(runOf(h), { hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'sub1' });
    assert.equal(ctxOf(r3.stdout), text);
    assert.equal(JSON.parse(r3.stdout).hookSpecificOutput.hookEventName, 'SubagentStart');

    // 응답에는 nonce가 헤더로만 온다. SubagentStart는 nonce 없음
    const res = await h.postHook('a1', { hook_event_name: 'SubagentStart', session_id: 's1' });
    assert.equal(res.status, 200);
    assert.equal(res.nonce, null);
    assert.deepEqual(Object.keys(res.json), ['hookSpecificOutput']);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('계약 3.4(b): ack 요청을 보낸 클라이언트가 응답을 기다리지 않고 끊어도 상태는 반영·저장된다', { timeout: 30000 }, async () => {
  const h = await boot({ roomId: 'r_pay' });
  try {
    const nonce = await nonceOf(h, { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'x' });
    assert.equal(await recordOf(h), null); // 응답만으로는 갱신하지 않는다

    const body = JSON.stringify({ nonce });
    const sock = net.connect(h.port, '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    // 쓰기가 끝난 뒤(콜백) 응답을 읽지 않고 바로 끊는다
    sock.end(`POST /hook-ack HTTP/1.1\r\nHost: 127.0.0.1\r\nx-jimusho-token: ${h.token}\r\nx-agent-id: a1\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`, () => sock.destroy());
    // ack 처리는 저장 → pushAgent 순이다 → WS로 반영을 확인한 뒤 파일을 한 번만 읽는다(시간에 기대지 않고 rename 경합도 피함)
    await h.agentAfter('a1', (x: Row) => x.injected?.rulesRev === 3);
    const saved = await recordOf(h);
    assert.equal(saved?.rulesRev, 3, 'ack가 반영되지 않음');
    assert.equal(saved.sessionId, 's1');
    assert.equal(saved.roomId, 'r_pay');
    assert.match(saved.text, /커밋 전에 테스트를 돌려 주세요\./);

    // 같은 nonce 재전송은 멱등, 이후 같은 규칙이면 204
    assert.equal((await h.hookAck('a1', nonce)).status, 204);
    assert.equal((await h.postHook('a1', { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'y' })).status, 204);
  } finally {
    await h.close();
  }
});

test('출근 전(복원 전)에는 규칙 없는 동료의 SessionStart가 204이고 저장된 injectedRecord를 건드리지 않는다', { timeout: 30000 }, async () => {
  const record = { sessionId: 's1', roomId: 'r_pay', rulesRev: 3, text: '[옛 규칙]' };
  const h = await boot({ roomId: 'lobby', injectedRecord: record });
  try {
    // 출근하지 않으므로 메모리 injected가 null이라 SessionStart(resume)는 204.
    // 복원 경로(summon → injector.restore)는 integration-hook.test.js S3가 실제 출근으로 확인한다.
    const r = await h.runEmit(runOf(h), { hook_event_name: 'SessionStart', session_id: 's1', source: 'resume' });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.deepEqual(await recordOf(h), record); // 건드리지 않는다
  } finally {
    await h.close();
  }
});

test('다른 대화 ack 무시: s1에서 받은 nonce가 /clear(s2) 뒤에 도착하면 injected·injectedRecord 그대로, s2 nonce는 s2로 기록', { timeout: 30000 }, async () => {
  const h = await boot({ roomId: 'r_pay' });
  try {
    // (1) 아직 아무것도 확인되지 않은 상태: s1의 nonce를 받아 두고 /clear로 s2가 된 뒤 옛 nonce가 온다
    const old1 = await nonceOf(h, { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'x' });
    const fresh = await nonceOf(h, { hook_event_name: 'SessionStart', session_id: 's2', source: 'clear' });
    // /hook은 응답을 먼저 보내고 onHook이 저장 → push한다 → 방송을 기다린 뒤 파일을 읽는다
    await h.agentAfter('a1', (x: Row) => x.sessionId === 's2');
    assert.equal((await rowOf(h)).sessionId, 's2', 'onHook이 sessionId를 따라가야 함');
    assert.equal((await h.hookAck('a1', old1)).status, 204); // 204 전에 처리가 끝난다(계약 3.4 b) → 바로 읽는다
    assert.equal(await recordOf(h), null, '옛 대화 ack가 기록되면 안 됨');

    // 새 대화의 nonce는 새 대화 기준으로 기록된다
    assert.equal((await h.hookAck('a1', fresh)).status, 204);
    const recordS2 = await recordOf(h); // 204가 오면 저장은 이미 끝났다(계약 3.4 b)
    assert.equal(recordS2?.sessionId, 's2');

    // (2) 확인된 기록이 있는 상태: s2에서 받은 nonce가 다시 /clear(s3) 뒤에 도착
    const old2 = await nonceOf(h, { hook_event_name: 'SessionStart', session_id: 's2', source: 'compact' });
    await nonceOf(h, { hook_event_name: 'SessionStart', session_id: 's3', source: 'clear' });
    await h.agentAfter('a1', (x: Row) => x.sessionId === 's3');
    assert.equal((await rowOf(h)).sessionId, 's3');
    assert.equal((await h.hookAck('a1', old2)).status, 204);
    const row = await rowOf(h);
    assert.deepEqual(row.injectedRecord, recordS2, '옛 대화 ack는 기록을 바꾸지 않는다');
    assert.notEqual(row.injectedRecord.sessionId, row.sessionId); // 남은 기록은 옛 대화 것 → 다음 출근 때 복원되지 않는다

    // 지금 대화(s3)는 확인된 주입이 없으므로 다음 의뢰에서 다시 넣는다
    assert.equal((await h.postHook('a1', { hook_event_name: 'UserPromptSubmit', session_id: 's3', prompt: 'y' })).status, 200);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
