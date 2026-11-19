// 직업·추가 지시 변경 주입 (업무 계획 v4 5장 · 1.5단계): hook-inject.js의 promptTarget / promptInjected 경로
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInjector } from '../server/hook-inject.js';

const ROOM = { roomId: 'r_1', rulesRev: 1, name: '결제 모듈', rules: '커밋 전에 테스트를 돌려 주세요.' };
const PARTS = { job: { name: '리뷰어', prompt: '코드를 꼼꼼히 봐 주세요.' }, role: '보고는 결론 먼저.' };
const PARTS2 = { job: { name: '리뷰어', prompt: '코드를 꼼꼼히 봐 주세요.' }, role: '표로 정리해 주세요.' };
const TARGET = { parts: PARTS, text: '## 직업\n코드를 꼼꼼히 봐 주세요.\n\n## 추가 지시\n보고는 결론 먼저.' };
const TARGET2 = { parts: PARTS2, text: '## 직업\n코드를 꼼꼼히 봐 주세요.\n\n## 추가 지시\n표로 정리해 주세요.' };

function setup({ effective = null, target = null, now } = {}) {
  const state = { effective, target };
  const inj = createInjector({ effectiveFor: () => state.effective, promptTargetFor: () => state.target, lang: () => 'ko', ...(now ? { now } : {}) });
  const a = { id: 'a1', sessionId: 's1', status: 'idle', injected: null, injectedRecord: null, promptInjected: null, promptInjectedRecord: null };
  return { inj, a, state };
}
const ev = (name, extra = {}) => ({ hook_event_name: name, session_id: 's1', ...extra });
const ctxOf = (r) => JSON.parse(r.body).hookSpecificOutput.additionalContext;
const CHANGE = /직업·추가 지시 변경\]/;
const REVERT = /직업·추가 지시 원래대로\]/;

test('S1: 지시를 바꾸지 않았으면(target null, promptInjected null) 주입 3종 모두 204', () => {
  const { inj, a } = setup();
  for (const name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
    assert.deepEqual(inj.reply(a, ev(name, { source: 'startup' })), { status: 204 }, name);
  }
  assert.equal(a.promptInjected, null);
  assert.equal(a.promptInjectedRecord, null);
});

test('target만 있으면 지시 변경 블록 → ack 전엔 그대로, ack하면 promptInjected·promptInjectedRecord 갱신 → 다음 의뢰 204', () => {
  const { inj, a } = setup({ target: TARGET });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(r.status, 200);
  assert.match(ctxOf(r), CHANGE);
  assert.ok(ctxOf(r).includes(TARGET.text));
  assert.doesNotMatch(ctxOf(r), /방 규칙/);
  assert.match(r.nonce, /^[0-9a-f]{32}$/);
  assert.equal(a.promptInjected, null); // 응답만으로는 갱신하지 않는다
  assert.equal(inj.reply(a, ev('UserPromptSubmit')).status, 200); // ack 없으면 다시 넣는다

  assert.equal(inj.ack(a, r.nonce), true);
  // text는 블록 전체가 아니라 이름표 붙은 지시 본문
  assert.deepEqual(a.promptInjected, { parts: PARTS, text: TARGET.text });
  assert.deepEqual(a.promptInjectedRecord, { sessionId: 's1', parts: PARTS, text: a.promptInjected.text });
  // 방 규칙 쪽은 건드리지 않는다
  assert.equal(a.injected, null);
  assert.equal(a.injectedRecord, null);
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
});

test('지시·방 두 부분이 다 있으면 지시 블록 + "\\n\\n" + 방 블록, ack 하나로 둘 다 갱신', () => {
  const { inj, a } = setup({ effective: ROOM, target: TARGET });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  const ctx = ctxOf(r);
  const p = ctx.search(CHANGE), room = ctx.indexOf('커밋 전에 테스트');
  assert.ok(p >= 0 && room > p, '지시 블록이 먼저');
  assert.ok(ctx.includes('\n\n['), '두 블록 사이는 빈 줄 하나');
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.injected.roomId, 'r_1');
  assert.equal(a.injected.rulesRev, 1);
  assert.equal(a.injectedRecord.sessionId, 's1');
  assert.deepEqual(a.promptInjected.parts, PARTS);
  assert.equal(a.promptInjectedRecord.sessionId, 's1');
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
});

test('방 부분만 있는 offer의 ack는 promptInjected를 건드리지 않는다 (반대도 마찬가지)', () => {
  const { inj, a, state } = setup({ target: TARGET });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  const pi = a.promptInjected, pir = a.promptInjectedRecord;
  state.effective = ROOM; // 이제 방 규칙만 다르다
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.doesNotMatch(ctxOf(r), CHANGE);
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.injected.roomId, 'r_1');
  assert.equal(a.promptInjected, pi);
  assert.equal(a.promptInjectedRecord, pir);

  // 지시만 다시 바뀜 → 방 쪽은 그대로
  state.target = TARGET2;
  const inj0 = a.injected, injr0 = a.injectedRecord;
  const r2 = inj.reply(a, ev('UserPromptSubmit'));
  assert.match(ctxOf(r2), CHANGE);
  assert.ok(!ctxOf(r2).includes('커밋 전에 테스트'));
  assert.equal(inj.ack(a, r2.nonce), true);
  assert.deepEqual(a.promptInjected.parts, PARTS2);
  assert.equal(a.injected, inj0);
  assert.equal(a.injectedRecord, injr0);
});

test('prompt만 있는 offer ack → 방 규칙 injected·injectedRecord는 그대로(지워지지 않는다)', () => {
  const { inj, a, state } = setup({ effective: ROOM });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  const inj0 = structuredClone(a.injected), injr0 = structuredClone(a.injectedRecord);
  assert.equal(inj0.roomId, 'r_1');
  state.target = TARGET;
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.ok(!ctxOf(r).includes('커밋 전에 테스트')); // 방은 같으니 지시 부분만
  assert.equal(inj.ack(a, r.nonce), true);
  assert.deepEqual(a.injected, inj0);
  assert.deepEqual(a.injectedRecord, injr0);
  assert.deepEqual(a.promptInjected, { parts: PARTS, text: TARGET.text });
  // 되돌림(prompt만, parts null)이 ack돼도 방 쪽은 그대로
  state.target = null;
  assert.equal(inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce), true);
  assert.equal(a.promptInjected, null);
  assert.deepEqual(a.injected, inj0);
  assert.deepEqual(a.injectedRecord, injr0);
});

test('되돌림: target이 사라지면(지시를 원래대로) 되돌림 블록, ack되면 promptInjected·Record 모두 null', () => {
  const { inj, a, state } = setup({ target: TARGET });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  state.target = null;
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(r.status, 200);
  assert.match(ctxOf(r), REVERT);
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.promptInjected, null);
  assert.equal(a.promptInjectedRecord, null);
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
});

test('겹친 응답과 늦게 온 옛 ack: 자기 nonce의 parts로만 갱신, 옛 값이면 다시 넣는다', () => {
  const { inj, a, state } = setup({ target: TARGET });
  const r1 = inj.reply(a, ev('UserPromptSubmit'));
  state.target = TARGET2;
  const r2 = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(inj.ack(a, r2.nonce), true);
  assert.deepEqual(a.promptInjected.parts, PARTS2);
  assert.equal(inj.ack(a, r1.nonce), true);
  assert.deepEqual(a.promptInjected.parts, PARTS);
  assert.equal(inj.reply(a, ev('UserPromptSubmit')).status, 200);
});

test('SessionStart: target이면 매번 변경 블록, 없고 promptInjected면 되돌림 블록, 둘 다 없으면 204', () => {
  const { inj, a, state } = setup({ target: TARGET });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  for (const source of ['startup', 'resume', 'compact']) {
    const r = inj.reply(a, ev('SessionStart', { source }));
    assert.equal(r.status, 200, source);
    assert.match(ctxOf(r), CHANGE, source);
    assert.ok(r.nonce);
  }
  state.target = null;
  const r = inj.reply(a, ev('SessionStart', { source: 'resume' }));
  assert.match(ctxOf(r), REVERT);
  inj.ack(a, r.nonce);
  assert.deepEqual(inj.reply(a, ev('SessionStart', { source: 'resume' })), { status: 204 });
});

test('SubagentStart: 지시 부분은 넣지 않는다 — 방 규칙 injected.text만, 상태도 그대로', () => {
  const { inj, a, state } = setup({ target: TARGET });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  assert.deepEqual(inj.reply(a, ev('SubagentStart')), { status: 204 }); // 방 규칙이 없으면 아무것도 없다
  state.effective = ROOM;
  state.target = TARGET2; // 지시가 또 바뀌어도 서브에이전트엔 넣지 않는다
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  const before = structuredClone(a);
  const r = inj.reply(a, ev('SubagentStart'));
  assert.equal(r.status, 200);
  assert.equal(r.nonce, null);
  assert.equal(ctxOf(r), a.injected.text);
  assert.doesNotMatch(ctxOf(r), CHANGE);
  assert.deepEqual(a, before);
});

test('SessionStart로 대화가 바뀌면 promptInjected를 그 대화의 기록으로 다시 맞춘다', () => {
  const { inj, a, state } = setup({ target: TARGET });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  state.target = null;
  // /clear → 새 대화 s2: 그 대화엔 지시 변경이 들어간 적 없으니 되돌림도 필요 없다
  assert.deepEqual(inj.reply(a, ev('SessionStart', { source: 'clear', session_id: 's2' })), { status: 204 });
  assert.equal(a.promptInjected, null);
  // /resume으로 s1에 돌아오면 기록에서 복원 → 되돌림 블록
  a.sessionId = 's2';
  const r = inj.reply(a, ev('SessionStart', { source: 'resume', session_id: 's1' }));
  assert.deepEqual(a.promptInjected?.parts, PARTS);
  assert.match(ctxOf(r), REVERT);
});

test('restore(출근): 같은 대화면 promptInjectedRecord에서 복원, 새 대화면 null — 방 규칙과 같이', () => {
  const { inj, a } = setup({ effective: ROOM, target: TARGET });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  const { promptInjectedRecord, injectedRecord } = a;
  const { inj: inj2 } = setup(); // 서버 재시작: 저장된 값만 남는다
  const b = { id: 'a1', sessionId: 's1', status: 'offline', injected: null, injectedRecord, promptInjected: null, promptInjectedRecord };
  inj2.restore(b);
  assert.deepEqual(b.promptInjected, { parts: PARTS, text: promptInjectedRecord.text });
  assert.equal(b.injected.roomId, 'r_1');
  // 지시를 원래대로 돌린 뒤 같은 대화로 출근 → SessionStart가 되돌림 블록
  const r = inj2.reply(b, ev('SessionStart', { source: 'resume' }));
  assert.match(ctxOf(r), REVERT);

  const c = { id: 'a1', sessionId: 's-new', injectedRecord, promptInjectedRecord };
  inj2.restore(c);
  assert.equal(c.promptInjected, null);
  assert.equal(c.injected, null);
});

test('대화가 바뀐 뒤 도착한 옛 대화의 ack는 지시 쪽도 무시한다', () => {
  const { inj, a } = setup({ target: TARGET });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  a.sessionId = 's2';
  assert.equal(inj.ack(a, r.nonce), false);
  assert.equal(a.promptInjected, null);
  assert.equal(a.promptInjectedRecord, null);
});

test('promptTargetFor가 throw하면 주입 3종 모두 204, 상태 그대로, onError로 알린다', () => {
  const errors = [];
  const inj = createInjector({ effectiveFor: () => ROOM, promptTargetFor: () => { throw new Error('지시 깨짐'); }, lang: () => 'ko', onError: (e) => errors.push(e.message) });
  const a = { id: 'a1', sessionId: 's1', status: 'idle', injected: null, injectedRecord: null, promptInjected: null, promptInjectedRecord: null };
  for (const name of ['SessionStart', 'UserPromptSubmit']) {
    assert.deepEqual(inj.reply(a, ev(name, { source: 'resume' })), { status: 204 }, name);
  }
  assert.deepEqual(errors, ['지시 깨짐', '지시 깨짐']);
  assert.equal(a.injected, null);
  assert.equal(a.promptInjected, null);
});

test('promptTargetFor를 안 넘기면(예전 호출) 지시 부분은 없는 것으로 본다', () => {
  const inj = createInjector({ effectiveFor: () => null, lang: () => 'ko' });
  const a = { id: 'a1', sessionId: 's1', status: 'idle' };
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
});
