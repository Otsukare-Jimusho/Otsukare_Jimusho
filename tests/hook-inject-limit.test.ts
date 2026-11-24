// 주입 블록 길이 안전장치 (PM 11-20, qa D3-1): hook-inject.js의 overLimit 경고 신호와 offer.deferred ack 정리
//  overlayContext(dev3)는 최종 text가 9,800자를 넘으면 overLimit:true·length를, 일부 부분을 빼면 offer.deferred를 붙인다.
//  여기서는 그 모양을 내는 가짜 overlay로 hook-inject 쪽 처리만 본다(실제 overlay 연결은 서버 테스트에서)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInjector } from '../server/hook-inject.js';
import type { OverlayResult } from '../server/instructions-overlay.js';

const ROOM_OFFER = { roomId: 'r_1', rulesRev: 3, text: '[방 블록 v3]' };
const PROMPT_OFFER = { parts: { job: { name: '리뷰어', prompt: 'x' }, role: '' }, text: '## 직업\nx' };
const OFFICE_OFFER = { rulesRev: 2, text: '[사무소 블록 v2]' };

function setup(result: OverlayResult | Record<string, unknown>) {
  const state = { result: result as OverlayResult }; // 일부러 이상한 모양도 넣어 본다
  const inj = createInjector({ overlay: () => state.result, lang: () => 'ko' });
  const a = {
    id: 'a1', sessionId: 's1', status: 'idle',
    injected: { roomId: 'r_1', rulesRev: 3, text: '옛 방' }, injectedRecord: { sessionId: 's1', roomId: 'r_1', rulesRev: 3, text: '옛 방' },
    promptInjected: { parts: PROMPT_OFFER.parts, text: '옛 지시' }, promptInjectedRecord: { sessionId: 's1', parts: PROMPT_OFFER.parts, text: '옛 지시' },
    officeInjected: { rulesRev: 2, text: '옛 사무소' }, officeInjectedRecord: { sessionId: 's1', rulesRev: 2, text: '옛 사무소' },
  };
  return { inj, a, state };
}
const ev = (name: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: name, session_id: 's1', ...extra });

test('overLimit: 출력은 자르지 않고, 경고(warnLength)는 같은 출근·같은 대화에서 처음 한 번만', () => {
  const text = 'x'.repeat(9900);
  const { inj, a } = setup({ text, offer: { room: ROOM_OFFER }, overLimit: true, length: 9900 });
  const r1 = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(r1.status, 200);
  assert.equal(JSON.parse(r1.body).hookSpecificOutput.additionalContext, text, '자르지 않는다');
  assert.equal(r1.warnLength, 9900);
  assert.equal(inj.reply(a, ev('UserPromptSubmit')).warnLength, undefined, '같은 대화 두 번째는 경고 없음');
  // 다른 대화(SessionStart 새 sid)면 다시 한 번
  const r3 = inj.reply(a, ev('SessionStart', { session_id: 's2', source: 'clear' }));
  assert.equal(r3.warnLength, 9900);
  // 출근(restore)하면 기록을 새로 시작
  a.sessionId = 's2';
  inj.restore(a);
  assert.equal(inj.reply(a, ev('UserPromptSubmit', { session_id: 's2' })).warnLength, 9900);
});

test('overLimit 없음(보통 길이)이면 warnLength 없음, SubagentStart(offer null)도 경고는 한 번', () => {
  const { inj, a, state } = setup({ text: '[방 블록 v3]', offer: { room: ROOM_OFFER } });
  assert.equal(inj.reply(a, ev('UserPromptSubmit')).warnLength, undefined);
  state.result = { text: 'y'.repeat(9850), offer: null, overLimit: true, length: 9850 };
  const sub = inj.reply(a, ev('SubagentStart', { agent_id: 'x' }));
  assert.equal(sub.nonce, null);
  assert.equal(sub.warnLength, 9850);
  assert.equal(inj.reply(a, ev('SubagentStart', { agent_id: 'y' })).warnLength, undefined);
});

test('deferred: ack 때 offer에 있는 부분은 갱신, deferred 부분은 상태·record를 null로, 둘 다 아닌 부분은 그대로', () => {
  const { inj, a } = setup({ text: '[사무소 블록]', offer: { office: OFFICE_OFFER, deferred: ['room', 'prompt'] } });
  const r = inj.reply(a, ev('SessionStart', { source: 'compact' }));
  assert.equal(inj.ack(a, r.nonce), true);
  assert.deepEqual(a.officeInjected, { rulesRev: 2, text: '[사무소 블록 v2]' });
  assert.equal(a.officeInjectedRecord.sessionId, 's1');
  assert.equal(a.injected, null); assert.equal(a.injectedRecord, null);
  assert.equal(a.promptInjected, null); assert.equal(a.promptInjectedRecord, null);
});

test('deferred에 없는 부분은 건드리지 않는다 (offer에도 없음)', () => {
  const { inj, a } = setup({ text: '[방 블록]', offer: { room: ROOM_OFFER, deferred: ['prompt'] } });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  inj.ack(a, r.nonce);
  assert.equal(a.promptInjected, null, 'deferred → 비움');
  assert.deepEqual(a.officeInjected, { rulesRev: 2, text: '옛 사무소' }, 'office는 그대로');
  assert.equal(a.injected.text, '[방 블록 v3]');
});

test('deferred는 ack 전에는 아무것도 바꾸지 않고, 모르는 이름은 무시, 다른 대화의 늦은 ack도 무시', () => {
  const { inj, a } = setup({ text: '[방 블록]', offer: { room: ROOM_OFFER, deferred: ['prompt', 'bogus', 'prompt'] } });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(a.promptInjected.text, '옛 지시', 'ack 전');
  a.sessionId = 's2';
  assert.equal(inj.ack(a, r.nonce), false);
  assert.equal(a.promptInjected.text, '옛 지시');
});

test('세 부분이 다 빠지고 deferred만 있는 offer도 방 블록으로 오해하지 않는다 (injected를 덮지 않음)', () => {
  const { inj, a } = setup({ text: '[짧은 안내]', offer: { deferred: ['office'] } });
  const r = inj.reply(a, ev('SessionStart', { source: 'compact' }));
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.officeInjected, null);
  assert.deepEqual(a.injected, { roomId: 'r_1', rulesRev: 3, text: '옛 방' }, '방 쪽 그대로');
  assert.equal(a.promptInjected.text, '옛 지시');
});
