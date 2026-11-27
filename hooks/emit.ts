#!/usr/bin/env node
// Claude Code hook 진입점. stdin으로 받은 hook JSON을 대시보드 서버로 전달한다.
// 대시보드가 꺼져 있어도 에이전트 작업을 막으면 안 되므로, 어떤 경우에도 exit 0 한다.
//
// 주입 3종(SessionStart / UserPromptSubmit / SubagentStart)만 서버 응답을 기다려
// 방 규칙 블록을 stdout으로 Claude Code에 넘긴다(기획서 v4 2.3). 나머지 이벤트는 지금처럼 빨리 끝난다.
// - 총 예산은 프로세스 시작부터 BUDGET_MS(hook timeout 5초 안쪽).
// - 응답을 받은 시점에 남은 예산이 MIN_LEFT_MS 미만이면 stdout도 ack도 쓰지 않는다(다음 회차에 다시 넣는 쪽으로).
// - 응답 본문이 정확히 {hookSpecificOutput:{hookEventName:<입력과 같은 이름>, additionalContext:<string>}}일 때만 출력한다.
// - stdout 쓰기가 끝난 뒤, 응답 헤더 x-jimusho-nonce가 있을 때만 POST /hook-ack {nonce}.
// - 204/빈 응답이면 stdout도 ack도 없다.
// PreToolUse(방 잠금 hook 겹, 업무 계획 7.1·7.2): 지금처럼 PASSIVE_WAIT_MS 안에서 응답을 기다리고,
// 본문이 정확히 {hookSpecificOutput:{hookEventName:"PreToolUse", permissionDecision:"deny", permissionDecisionReason:<string>}}일 때만 출력한다.
// ack는 보내지 않는다(서버 상태를 바꾸지 않는 판정). 서버가 없거나 늦거나 예산이 모자라면 아무것도 쓰지 않는다 → 도구는 그대로 실행된다.
const START = Date.now();
const BUDGET_MS = 4000;
const INJECT_WAIT_MS = 3000;
const MIN_LEFT_MS = 800;
const ACK_WAIT_MS = 500;
const PASSIVE_WAIT_MS = 1500;
const INJECT_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'SubagentStart']);
const DECIDE_EVENTS = new Set(['PreToolUse']);
// 상태를 닫는 이벤트: 놓치면 캐릭터가 '작업 중'·'대기'에 갇힌다. 턴이 끝나는 쪽이라 더 기다려도 에이전트 진행이 거의 늦어지지 않으므로
// PASSIVE_WAIT_MS 대신 남은 예산 전부를 쓴다(서버는 204를 먼저 보내므로 평소에는 바로 끝난다)
const CLOSE_EVENTS = new Set(['Stop', 'StopFailure', 'SubagentStop', 'SessionEnd', 'PostCompact', 'Notification']);

const agentId = process.env.JIMUSHO_AGENT_ID;
const port = process.env.JIMUSHO_PORT;
const token = process.env.JIMUSHO_TOKEN || '';

const left = () => BUDGET_MS - (Date.now() - START);
const done = () => process.exit(0);

// 최후의 안전장치: 무슨 일이 있어도 예산이 다 되면 끝낸다.
setTimeout(done, Math.max(0, left())).unref?.();
process.on('uncaughtException', done);
process.on('unhandledRejection', done);

function eventNameOf(raw: string): string | null {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && typeof v.hook_event_name === 'string' ? v.hook_event_name : null;
  } catch {
    return null;
  }
}

// hook 입력·서버 응답은 외부 JSON → unknown으로 받아 모양을 하나씩 확인한다
type Obj = Record<string, unknown>;
const isPlainObject = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasExactKeys = (o: Obj, keys: string[]) => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};

// 화이트리스트 검사. 통과하면 stdout에 쓸 문자열, 아니면 null.
function outputFor(event: string, text: string): string | null {
  if ((!INJECT_EVENTS.has(event) && !DECIDE_EVENTS.has(event)) || !text) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(body) || !hasExactKeys(body, ['hookSpecificOutput'])) return null;
  const h = body.hookSpecificOutput;
  if (DECIDE_EVENTS.has(event)) {
    if (!isPlainObject(h) || !hasExactKeys(h, ['hookEventName', 'permissionDecision', 'permissionDecisionReason'])) return null;
    if (h.hookEventName !== event || h.permissionDecision !== 'deny' || typeof h.permissionDecisionReason !== 'string' || !h.permissionDecisionReason) return null;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: h.permissionDecisionReason } });
  }
  if (!isPlainObject(h) || !hasExactKeys(h, ['hookEventName', 'additionalContext'])) return null;
  if (h.hookEventName !== event || typeof h.additionalContext !== 'string') return null;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: h.additionalContext } });
}

const headers = () => ({
  'content-type': 'application/json',
  'x-agent-id': agentId as string, // 없으면 stdin end에서 이미 끝났다
  'x-jimusho-token': token,
});

async function passive(raw: string, wait = PASSIVE_WAIT_MS) {
  try {
    await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: headers(),
      body: raw || '{}',
      signal: AbortSignal.timeout(Math.max(1, Math.min(wait, left()))),
    });
  } catch {
    // 무시: 대시보드 미실행 등
  }
}

async function inject(raw: string, event: string, maxWait = INJECT_WAIT_MS) {
  let out: string | null = null;
  let nonce = '';
  try {
    const wait = Math.min(maxWait, left());
    if (wait <= 0) return;
    const signal = AbortSignal.timeout(wait);
    const res = await fetch(`http://127.0.0.1:${port}/hook`, { method: 'POST', headers: headers(), body: raw, signal });
    if (res.status !== 200) return;
    const text = await res.text(); // 본문 읽기도 같은 signal 안에서 끝나야 한다
    out = outputFor(event, text);
    nonce = DECIDE_EVENTS.has(event) ? '' : (res.headers.get('x-jimusho-nonce') || '').trim(); // 판정에는 ack 없음
  } catch {
    return;
  }
  if (!out || left() < MIN_LEFT_MS) return;
  await new Promise<void>((resolve) => process.stdout.write(out!, () => resolve()));
  if (!nonce) return;
  try {
    await fetch(`http://127.0.0.1:${port}/hook-ack`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ nonce }),
      signal: AbortSignal.timeout(Math.max(1, Math.min(ACK_WAIT_MS, left()))),
    });
  } catch {
    // ack가 없으면 서버가 다음 회차에 다시 넣는다
  }
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c: string) => (raw += c));
process.stdin.on('error', done);
process.stdin.on('end', async () => {
  if (!agentId || !port) done();
  try {
    const event = eventNameOf(raw);
    if (event && INJECT_EVENTS.has(event)) await inject(raw, event);
    else if (event && DECIDE_EVENTS.has(event)) await inject(raw, event, PASSIVE_WAIT_MS); // 대기 상한은 예전 PreToolUse와 같다
    else await passive(raw, event && CLOSE_EVENTS.has(event) ? BUDGET_MS : PASSIVE_WAIT_MS);
  } catch {
    // 무시
  }
  done();
});
