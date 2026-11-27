// hooks/emit.js를 자식 프로세스로 실행하고 가짜 대시보드 HTTP 서버로 동작을 확인한다(기획서 v4 2.3, 7장).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawnRetry, inheritedEnv } from './helpers/server-harness.js';

const EMIT = fileURLToPath(new URL('../hooks/emit.js', import.meta.url));
// 예산 테스트용 시계 preload: 응답 시점의 경과 시간을 정해 둔다 (tests/helpers/emit-clock.mjs)
const EMIT_CLOCK = new URL('./helpers/emit-clock.mjs', import.meta.url).href;
const TOKEN = 'tok-123';
const AGENT = 'a1';

type Reply = { status: number; body?: string; headers?: Record<string, string>; delay?: number };
type Call = { url: string | undefined; headers: http.IncomingHttpHeaders; body: string; at: number };
type EmitResult = { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; ms: number };
type EmitOpts = { port?: number; env?: Record<string, string | undefined>; stdinDelay?: number; elapsedAtResponse?: number | null };

const ok = (event: string, ctx = '[규칙] v1') => JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: ctx } });

// hook(req, body) → { status, body?, headers?, delay? } 를 돌려주면 그대로 응답한다.
async function fakeServer(hook: (req: http.IncomingMessage, body: string) => Reply, { ackDelay = 0 } = {}) {
  const calls: Call[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, headers: req.headers, body, at: Date.now() });
      const reply: Reply = req.url === '/hook' ? hook(req, body) : { status: 204, delay: ackDelay };
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(reply.status, reply.headers || {});
        res.end(reply.body ?? '');
      }, reply.delay || 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    calls,
    acks: () => calls.filter((c) => c.url === '/hook-ack'),
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

// elapsedAtResponse: /hook 응답을 받는 순간 emit.js 안의 시계를 '시작 후 그 ms'로 맞춘다 (실제 기동·응답 지연과 무관하게 남은 예산을 정함)
// 프로세스 생성이 Windows에서 EPERM·EBUSY로 잠깐 실패하면 하네스 spawnRetry로 다시 띄운다(qa f588a49).
// close(stdout·stderr 끝까지 받은 뒤)에 끝내고, 실패 메시지에 쓸 why(r)를 함께 돌려준다
async function runEmit(input: unknown, { port, env = {}, stdinDelay = 0, elapsedAtResponse = null }: EmitOpts = {}): Promise<EmitResult> {
  const started = Date.now();
  const clock = elapsedAtResponse == null ? {} : { EMIT_TEST_ELAPSED_AT_RESPONSE: String(elapsedAtResponse) };
  const args = elapsedAtResponse == null ? [EMIT] : ['--import', EMIT_CLOCK, EMIT];
  const child = await spawnRetry(process.execPath, args, {
    env: { ...inheritedEnv(), JIMUSHO_AGENT_ID: AGENT, JIMUSHO_PORT: String(port ?? ''), JIMUSHO_TOKEN: TOKEN, ...clock, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return new Promise<EmitResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.stdin.on('error', () => {}); // 자식이 먼저 끝나 stdin이 닫혀도 테스트 프로세스가 죽지 않게
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr, ms: Date.now() - started }));
    const text = typeof input === 'string' ? input : JSON.stringify(input);
    setTimeout(() => child.stdin.end(text), stdinDelay);
  });
}
// 실패 메시지: 종료 코드·신호·소요 시간·stdout·stderr
const why = (r: EmitResult) => `code ${r.code} signal ${r.signal} · ${r.ms}ms · stdout ${JSON.stringify(r.stdout.slice(0, 200))} · stderr ${JSON.stringify(r.stderr.slice(0, 1500))}`;

const ev = (name: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: name, session_id: 's1', ...extra });

test('주입 이외 이벤트: 서버로 전달하고 stdout 없이 빨리 끝난다', async () => {
  const s = await fakeServer(() => ({ status: 200, body: ok('PreToolUse'), headers: { 'x-jimusho-nonce': 'n1' } }));
  try {
    const r = await runEmit(ev('PreToolUse', { tool_name: 'Bash' }), { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, '', why(r));
    assert.equal(s.acks().length, 0);
    const hook = s.calls.find((c) => c.url === '/hook')!;
    assert.equal(hook.headers['x-agent-id'], AGENT);
    assert.equal(hook.headers['x-jimusho-token'], TOKEN);
    assert.equal(JSON.parse(hook.body).tool_name, 'Bash');
  } finally {
    await s.close();
  }
});

// 상태를 닫는 이벤트(Stop 등)는 놓치면 캐릭터가 '작업 중'에 갇힌다 → 서버가 잠깐 바빠도(동기 git 등) 1.5초에서 끊지 않는다
test('상태를 닫는 이벤트(Stop)는 1.5초를 넘겨도 예산 안에서 서버 응답을 기다린다 · 도구 결과는 1.5초에서 끊는다', async () => {
  const s = await fakeServer(() => ({ status: 204, delay: 3000 }));
  try {
    const stop = await runEmit(ev('Stop'), { port: s.port });
    assert.equal(stop.code, 0, why(stop));
    assert.equal(stop.stdout, '', why(stop));
    assert.ok(stop.ms >= 2900, `Stop은 응답까지 기다린다 · 총 ${stop.ms}ms`);
    const post = await runEmit(ev('PostToolUse', { tool_name: 'Bash' }), { port: s.port });
    assert.equal(post.code, 0, why(post));
    assert.ok(post.ms < stop.ms, `PostToolUse는 1.5초 상한 · ${post.ms}ms < ${stop.ms}ms`);
  } finally {
    await s.close();
  }
});

for (const name of ['SessionStart', 'UserPromptSubmit']) {
  test(`${name}: 올바른 응답이면 stdout에 그대로 쓰고, nonce로 인증된 ack를 보낸다`, async () => {
    const s = await fakeServer(() => ({ status: 200, body: ok(name), headers: { 'x-jimusho-nonce': 'nonce-xyz' } }));
    try {
      const r = await runEmit(ev(name), { port: s.port });
      assert.equal(r.code, 0, why(r));
      assert.deepEqual(JSON.parse(r.stdout), JSON.parse(ok(name)));
      const acks = s.acks();
      assert.equal(acks.length, 1);
      assert.deepEqual(JSON.parse(acks[0].body), { nonce: 'nonce-xyz' });
      assert.equal(acks[0].headers['x-jimusho-token'], TOKEN);
      assert.equal(acks[0].headers['x-agent-id'], AGENT);
    } finally {
      await s.close();
    }
  });
}

test('계약 3.4(a): stdout은 JSON 한 줄뿐 — 끝 줄바꿈·추가 출력 없음, 서버 본문 서식과 무관하게 정규화', async () => {
  const ctx = '[규칙] v1\n=== 방 규칙 시작 ===\n"따옴표" \\ 🍊\n=== 방 규칙 끝 ===';
  const pretty = JSON.stringify({ hookSpecificOutput: { additionalContext: ctx, hookEventName: 'UserPromptSubmit' } }, null, 2) + '\n';
  const s = await fakeServer(() => ({ status: 200, body: pretty, headers: { 'x-jimusho-nonce': 'n' } }));
  try {
    const r = await runEmit(ev('UserPromptSubmit'), { port: s.port });
    const want = JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctx } });
    assert.equal(r.stdout, want);
    assert.ok(!r.stdout.endsWith('\n'));
    assert.equal(r.stdout.split('\n').length, 1);
    assert.equal(r.stderr, '');
  } finally {
    await s.close();
  }
});

test('SubagentStart: nonce 헤더가 없으면 출력만 하고 ack하지 않는다', async () => {
  const s = await fakeServer(() => ({ status: 200, body: ok('SubagentStart') }));
  try {
    const r = await runEmit(ev('SubagentStart'), { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.deepEqual(JSON.parse(r.stdout), JSON.parse(ok('SubagentStart')));
    assert.equal(s.acks().length, 0);
  } finally {
    await s.close();
  }
});

test('204 / 200 빈 본문이면 stdout도 ack도 없다', async () => {
  for (const reply of [{ status: 204, headers: { 'x-jimusho-nonce': 'n' } }, { status: 200, body: '', headers: { 'x-jimusho-nonce': 'n' } }]) {
    const s = await fakeServer(() => reply);
    try {
      const r = await runEmit(ev('UserPromptSubmit'), { port: s.port });
      assert.equal(r.code, 0, why(r));
      assert.equal(r.stdout, '', why(r));
      assert.equal(s.acks().length, 0);
    } finally {
      await s.close();
    }
  }
});

test('화이트리스트: 모양이 조금이라도 다르면 stdout도 ack도 없다', async () => {
  const bad = [
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'x' }, decision: 'block' }),
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'x', extra: 1 } }),
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'x' } }), // 이름 불일치
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 42 } }),
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit' } }),
    JSON.stringify({ hookSpecificOutput: [] }),
    JSON.stringify([ok('UserPromptSubmit')]),
    JSON.stringify({ continue: false, stopReason: 'x' }),
    'not json',
    'null',
  ];
  for (const body of bad) {
    const s = await fakeServer(() => ({ status: 200, body, headers: { 'x-jimusho-nonce': 'n' } }));
    try {
      const r = await runEmit(ev('UserPromptSubmit'), { port: s.port });
      assert.equal(r.code, 0, why(r));
      assert.equal(r.stdout, '', `출력되면 안 됨: ${body}`);
      assert.equal(s.acks().length, 0, `ack되면 안 됨: ${body}`);
    } finally {
      await s.close();
    }
  }
});

test('200이 아닌 상태 코드는 본문이 올바르더라도 무시한다', async () => {
  const s = await fakeServer(() => ({ status: 500, body: ok('UserPromptSubmit'), headers: { 'x-jimusho-nonce': 'n' } }));
  try {
    const r = await runEmit(ev('UserPromptSubmit'), { port: s.port });
    assert.equal(r.stdout, '', why(r));
    assert.equal(s.acks().length, 0);
  } finally {
    await s.close();
  }
});

test('예산 부족: 응답 시점에 남은 예산이 0.8초 미만이면 stdout도 ack도 없다', async () => {
  // 응답 시점을 emit 시계로 시작 후 정확히 3.6초로 둔다 → 남은 예산 0.4초 (실제 시계로 재면 부하 때 node 기동 지연만큼 경계가 흔들렸다)
  const s = await fakeServer(() => ({ status: 200, body: ok('UserPromptSubmit'), headers: { 'x-jimusho-nonce': 'n' } }));
  try {
    const r = await runEmit(ev('UserPromptSubmit'), { port: s.port, elapsedAtResponse: 3600 });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, '', why(r));
    assert.equal(s.acks().length, 0, why(r));
    assert.ok(r.ms < 4800, why(r));
  } finally {
    await s.close();
  }
});

test('예산 대조군: 응답 시점에 남은 예산이 0.8초 이상이면 출력·ack한다', async () => {
  // 응답 시점을 emit 시계로 시작 후 2.6초로 둔다 → 남은 예산 1.4초
  const s = await fakeServer(() => ({ status: 200, body: ok('UserPromptSubmit'), headers: { 'x-jimusho-nonce': 'n' } }));
  try {
    const r = await runEmit(ev('UserPromptSubmit'), { port: s.port, elapsedAtResponse: 2600 });
    assert.equal(r.code, 0, why(r));
    assert.ok(r.stdout, why(r));
    assert.deepEqual(JSON.parse(r.stdout), JSON.parse(ok('UserPromptSubmit')));
    assert.equal(s.acks().length, 1, why(r));
  } finally {
    await s.close();
  }
});

test('서버가 응답하지 않으면 최대 3초만 기다리고 exit 0, 출력 없음', async () => {
  const s = await fakeServer(() => ({ status: 200, body: ok('SessionStart'), delay: 10_000 }));
  try {
    const r = await runEmit(ev('SessionStart'), { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, '', why(r));
    assert.ok(r.ms >= 2900 && r.ms < 4500, `총 ${r.ms}ms`);
  } finally {
    await s.close();
  }
});

test('ack가 늦어도 0.5초 안에 포기하고 exit 0 (stdout은 이미 써 둠)', async () => {
  const s = await fakeServer(() => ({ status: 200, body: ok('UserPromptSubmit'), headers: { 'x-jimusho-nonce': 'n' } }), { ackDelay: 5000 });
  try {
    const r = await runEmit(ev('UserPromptSubmit'), { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.deepEqual(JSON.parse(r.stdout), JSON.parse(ok('UserPromptSubmit')));
    assert.ok(r.ms < 2000, `총 ${r.ms}ms`);
  } finally {
    await s.close();
  }
});

test('대시보드가 꺼져 있거나 환경 변수가 없으면 출력 없이 exit 0', async () => {
  const s = await fakeServer(() => ({ status: 204 }));
  const port = s.port;
  await s.close(); // 닫힌 포트
  const r1 = await runEmit(ev('UserPromptSubmit'), { port });
  assert.equal(r1.code, 0);
  assert.equal(r1.stdout, '');
  const r2 = await runEmit(ev('UserPromptSubmit'), { env: { JIMUSHO_AGENT_ID: '', JIMUSHO_PORT: '' } });
  assert.equal(r2.code, 0);
  assert.equal(r2.stdout, '');
});

test('stdin이 JSON이 아니면 주입 없이 그대로 전달만 한다', async () => {
  const s = await fakeServer(() => ({ status: 200, body: ok('UserPromptSubmit'), headers: { 'x-jimusho-nonce': 'n' } }));
  try {
    const r = await runEmit('garbage', { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, '', why(r));
    assert.equal(s.calls.find((c) => c.url === '/hook')!.body, 'garbage');
    assert.equal(s.acks().length, 0);
  } finally {
    await s.close();
  }
});

// 방 잠금 hook 겹 (업무 계획 7.2, 기획서 부록 B ③): PreToolUse는 deny 모양 하나만 그대로 내보내고 ack는 하지 않는다
const DENY = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: "오츠카레 사무소: '결제 모듈' 방에서는 Edit 도구가 잠겨 있어요." } };

test('PreToolUse deny: 정확한 모양이면 그 JSON 한 줄만 stdout, nonce 헤더가 있어도 ack 없음', async () => {
  const s = await fakeServer(() => ({ status: 200, body: JSON.stringify(DENY), headers: { 'x-jimusho-nonce': 'abcdef0123456789' } }));
  try {
    const r = await runEmit(ev('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'a.txt' } }), { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, JSON.stringify(DENY));
    assert.ok(!r.stdout.includes('\n'), '한 줄');
    assert.equal(s.acks().length, 0, '판정에는 ack 없음');
    assert.equal(r.stderr, '');
  } finally {
    await s.close();
  }
});

test('PreToolUse: deny 모양이 아니면(키 추가·allow·ask·이름 다름·빈 이유·additionalContext·최상위 키) stdout 없음', async () => {
  const h = DENY.hookSpecificOutput;
  const bodies = [
    { hookSpecificOutput: { ...h, updatedInput: { file_path: 'b.txt' } } },
    { hookSpecificOutput: { ...h, permissionDecision: 'allow' } },
    { hookSpecificOutput: { ...h, permissionDecision: 'ask' } },
    { hookSpecificOutput: { ...h, hookEventName: 'PostToolUse' } },
    { hookSpecificOutput: { ...h, permissionDecisionReason: '' } },
    { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'x' } },
    { ...DENY, continue: false },
  ];
  for (const body of bodies) {
    const s = await fakeServer(() => ({ status: 200, body: JSON.stringify(body) }));
    try {
      const r = await runEmit(ev('PreToolUse', { tool_name: 'Edit' }), { port: s.port });
      assert.equal(r.code, 0, why(r));
      assert.equal(r.stdout, '', JSON.stringify(body));
    } finally {
      await s.close();
    }
  }
});

test('PreToolUse: 서버가 204면 stdout 없음 (잠금 없는 동료 S1)', async () => {
  const s = await fakeServer(() => ({ status: 204 }));
  try {
    const r = await runEmit(ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }), { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, '', why(r));
    assert.equal(s.calls.filter((c) => c.url === '/hook').length, 1, '지금처럼 서버에는 전달된다');
  } finally {
    await s.close();
  }
});

test('PreToolUse: 서버가 1.5초 안에 답하지 않으면 출력 없이 끝난다 → 도구는 그대로 실행(예전 PreToolUse 대기 상한과 같음)', async () => {
  const s = await fakeServer(() => ({ status: 200, body: JSON.stringify(DENY), delay: 4000 }));
  try {
    const r = await runEmit(ev('PreToolUse', { tool_name: 'Edit' }), { port: s.port });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, '', `총 ${r.ms}ms`);
    assert.ok(r.ms < 3500, `총 ${r.ms}ms — 1.5초 상한 + 기동`);
  } finally {
    await s.close();
  }
});

test('PreToolUse: 응답 시점에 남은 예산이 0.8초 미만이면 deny도 쓰지 않는다(통과)', async () => {
  const s = await fakeServer(() => ({ status: 200, body: JSON.stringify(DENY) }));
  try {
    const r = await runEmit(ev('PreToolUse', { tool_name: 'Edit' }), { port: s.port, elapsedAtResponse: 3600 });
    assert.equal(r.code, 0, why(r));
    assert.equal(r.stdout, '', `총 ${r.ms}ms`);
  } finally {
    await s.close();
  }
});
