// /hook 주입 응답과 /hook-ack 처리 (기획서 v4 2.1~2.3, 계약 3.4)
import test from 'node:test';
import assert from 'node:assert/strict';
import type { InjectorAgent, InjectReply } from '../server/hook-inject.js';
import type { Effective, OfficeEffective, PromptTarget } from '../server/instructions-overlay.js';
// 테스트용 동료: 주입 필드 + 아무 필드
type Agent = InjectorAgent & {
  status?: string; [k: string]: unknown;
  injected?: RoomInjected | null; injectedRecord?: RoomRecord | null;
  promptInjected?: PromptInjected | null; promptInjectedRecord?: PromptRecord | null;
  officeInjected?: OfficeInjected | null; officeInjectedRecord?: OfficeRecord | null;
};
import type { RoomInjected, RoomRecord, PromptInjected, PromptRecord, OfficeInjected, OfficeRecord } from '../server/inject-state.js';
import { createInjector } from '../server/hook-inject.js';

const ROOM = { roomId: 'r_1', rulesRev: 1, name: '결제 모듈', rules: '커밋 전에 테스트를 돌려 주세요.' };
const ROOM2 = { ...ROOM, rulesRev: 2, rules: '보고는 결론 먼저.' };

function setup({ effective = null, now }: { effective?: Effective | null; now?: () => number } = {}) {
  const state = { effective };
  const inj = createInjector({ effectiveFor: () => state.effective, lang: () => 'ko', ...(now ? { now } : {}) });
  const a: Agent = { id: 'a1', sessionId: 's1', status: 'idle', injected: null, injectedRecord: null };
  return { inj, a, state };
}
const ev = (name: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: name, session_id: 's1', ...extra });
const ctxOf = (r: InjectReply) => JSON.parse(r.body!).hookSpecificOutput.additionalContext;

test('S1: 규칙이 없으면 주입 3종 모두 204, 상태도 그대로', () => {
  const { inj, a } = setup();
  for (const name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
    assert.deepEqual(inj.reply(a, ev(name, { source: 'startup' })), { status: 204 });
  }
  assert.equal(a.injected, null);
  assert.equal(a.injectedRecord, null);
});

test('주입 이외 이벤트는 규칙이 있어도 204', () => {
  const { inj, a } = setup({ effective: ROOM });
  assert.deepEqual(inj.reply(a, ev('PreToolUse')), { status: 204 });
  assert.deepEqual(inj.reply(a, { hook_event_name: 'Stop' }), { status: 204 });
});

test('응답 본문은 emit.js 화이트리스트 모양 그대로, nonce는 별도', () => {
  const { inj, a } = setup({ effective: ROOM });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.deepEqual(Object.keys(body), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(body.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
  assert.equal(body.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(ctxOf(r), /v1/);
  assert.match(ctxOf(r), /커밋 전에 테스트/);
  assert.match(r.nonce!, /^[0-9a-f]{32}$/);
  assert.ok(!r.body!.includes(r.nonce!));
});

test('ack 전에는 상태를 바꾸지 않고, ack하면 injected·injectedRecord 갱신 → 다음 의뢰는 204', () => {
  const { inj, a } = setup({ effective: ROOM });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(a.injected, null); // 응답만으로는 갱신하지 않는다
  assert.equal(inj.reply(a, ev('UserPromptSubmit')).status, 200); // ack 없으면 다시 넣는다
  assert.equal(inj.ack(a, r.nonce), true);
  assert.deepEqual(a.injected, { roomId: 'r_1', rulesRev: 1, text: ctxOf(r) });
  assert.deepEqual(a.injectedRecord, { sessionId: 's1', roomId: 'r_1', rulesRev: 1, text: ctxOf(r) });
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
  assert.equal(inj.ack(a, r.nonce), false); // 두 번째 ack는 멱등
});

test('겹친 응답과 늦게 온 옛 ack: 자기 nonce 내용으로만 갱신, 옛 버전이면 다시 넣는다', () => {
  const { inj, a, state } = setup({ effective: ROOM });
  const r1 = inj.reply(a, ev('UserPromptSubmit'));
  state.effective = ROOM2;
  const r2 = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(inj.ack(a, r2.nonce), true);
  assert.equal(a.injected!.rulesRev, 2);
  assert.equal(inj.ack(a, r1.nonce), true); // 늦게 온 v1 ack
  assert.equal(a.injected!.rulesRev, 1);
  assert.equal(inj.reply(a, ev('UserPromptSubmit')).status, 200); // 다음 회차에 v2를 다시 넣는다
});

test('SubagentStart: 부모의 injected.text를 nonce 없이 주고, 상태는 바꾸지 않는다', () => {
  const { inj, a } = setup({ effective: ROOM });
  assert.deepEqual(inj.reply(a, ev('SubagentStart')), { status: 204 }); // 부모가 아직 받지 않았다
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  const before = structuredClone(a);
  const r = inj.reply(a, ev('SubagentStart'));
  assert.equal(r.status, 200);
  assert.equal(r.nonce, null);
  assert.equal(ctxOf(r), a.injected!.text);
  assert.equal(JSON.parse(r.body).hookSpecificOutput.hookEventName, 'SubagentStart');
  assert.deepEqual(a, before);
});

test('해제: 규칙이 사라지면 해제 블록, ack되면 injected·injectedRecord 모두 null', () => {
  const { inj, a, state } = setup({ effective: ROOM });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  state.effective = null;
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(r.status, 200);
  assert.match(ctxOf(r), /해제/);
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.injected, null);
  assert.equal(a.injectedRecord, null);
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
});

test('S3: 퇴근 중 로비로 옮긴 뒤 같은 대화로 출근하면 SessionStart가 해제 블록을 보낸다', () => {
  const { inj, a, state } = setup({ effective: ROOM });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  const record = a.injectedRecord;
  // 서버 재시작 → 저장된 값만 남는다
  const { inj: inj2 } = setup();
  const b: Agent = { id: 'a1', sessionId: 's1', status: 'offline', injected: null, injectedRecord: record };
  inj2.restore(b);
  assert.deepEqual(b.injected, { roomId: 'r_1', rulesRev: 1, text: record!.text });
  const r = inj2.reply(b, ev('SessionStart', { source: 'resume' }));
  assert.equal(r.status, 200);
  assert.match(ctxOf(r), /해제/);
  assert.equal(state.effective, ROOM); // (첫 injector 상태와 무관)
});

test('새 대화로 출근하면 복원하지 않는다', () => {
  const { inj } = setup();
  const b: Agent = { id: 'a1', sessionId: 's-new', injectedRecord: { sessionId: 's1', roomId: 'r_1', rulesRev: 1, text: 'x' } };
  inj.restore(b);
  assert.equal(b.injected, null);
});

test('SessionStart는 규칙이 같아도 매번 다시 넣는다(출근·압축 때 복구)', () => {
  const { inj, a } = setup({ effective: ROOM });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  for (const source of ['startup', 'resume', 'compact']) {
    const r = inj.reply(a, ev('SessionStart', { source }));
    assert.equal(r.status, 200, source);
    assert.ok(r.nonce);
  }
});

test('/clear로 대화가 바뀌면 옛 대화의 주입은 믿지 않는다', () => {
  const { inj, a, state } = setup({ effective: ROOM });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  state.effective = null;
  // 새 대화(s2): 규칙이 없고, 새 대화에는 아무것도 들어간 적 없으니 해제 블록도 필요 없다
  assert.deepEqual(inj.reply(a, ev('SessionStart', { source: 'clear', session_id: 's2' })), { status: 204 });
  assert.equal(a.injected, null);
});

test('대화가 바뀐 뒤 도착한 옛 대화의 ack는 무시한다', () => {
  const { inj, a } = setup({ effective: ROOM });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  a.sessionId = 's2'; // onHook이 SessionStart clear로 sessionId를 바꿨다
  assert.equal(inj.ack(a, r.nonce), false);
  assert.equal(a.injected, null);
});

test('clear 직후 SessionStart offer의 ack는 새 대화 기준으로 기록한다', () => {
  const { inj, a } = setup({ effective: ROOM });
  const r = inj.reply(a, ev('SessionStart', { source: 'clear', session_id: 's2' }));
  a.sessionId = 's2'; // 응답 뒤 onHook이 sessionId를 따라간다
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.injectedRecord!.sessionId, 's2');
});

test('ack: 모르는 nonce·형식이 틀린 값·다른 동료의 nonce는 false', () => {
  const { inj, a } = setup({ effective: ROOM });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  const other = { id: 'a2', sessionId: 's1', injected: null };
  assert.equal(inj.ack(other, r.nonce), false);
  for (const bad of [undefined, null, 42, '', 'zz', 'a'.repeat(32), { nonce: r.nonce }]) assert.equal(inj.ack(a, bad), false);
  assert.equal(a.injected, null);
  assert.equal(inj.ack(a, r.nonce), true);
});

test('1분 지난 offer의 ack는 무시한다', () => {
  let t = 1000;
  const { inj, a } = setup({ effective: ROOM, now: () => t });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  t += 61_000;
  assert.equal(inj.ack(a, r.nonce), false);
  assert.equal(a.injected, null);
});

test('effectiveFor가 throw하면 주입 3종 모두 204, 상태·nonce 그대로, onError로 알린다', () => {
  const errors: string[] = [];
  let boom = true;
  const inj = createInjector({ effectiveFor: () => { if (boom) throw new Error('rooms 깨짐'); return ROOM; }, lang: () => 'ko', onError: (e) => errors.push((e as Error).message) });
  const a: Agent = { id: 'a1', sessionId: 's1', status: 'idle', injected: null, injectedRecord: null };
  for (const name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
    assert.deepEqual(inj.reply(a, ev(name, { source: 'resume' })), { status: 204 }, name);
  }
  assert.deepEqual(errors, ['rooms 깨짐', 'rooms 깨짐', 'rooms 깨짐']);
  assert.equal(a.injected, null);
  assert.equal(a.injectedRecord, null);
  // 복구되면 다음 회차에 정상적으로 넣는다(ack 없음 → 다시 넣기)
  boom = false;
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(r.status, 200);
  assert.equal(inj.ack(a, r.nonce), true);
  // onError 자체가 throw해도 204
  const inj2 = createInjector({ effectiveFor: () => { throw new Error('x'); }, onError: () => { throw new Error('y'); } });
  assert.deepEqual(inj2.reply(a, ev('UserPromptSubmit')), { status: 204 });
});

test('forget(해고): 그 동료의 nonce를 모두 버린다 → 이후 ack는 false', () => {
  const { inj, a } = setup({ effective: ROOM });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  inj.forget(a);
  assert.equal(inj.ack(a, r.nonce), false);
  assert.equal(a.injected, null);
});
