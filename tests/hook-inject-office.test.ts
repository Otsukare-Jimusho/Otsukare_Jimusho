// 사무소 공통 규칙 주입 (업무 계획 6.1·6.2): hook-inject.js의 officeFor / officeInjected 경로
//  방 규칙과 같은 모양: target(officeFor) · injected(officeInjected) · nonce · ack · record · restore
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

const OFFICE = { rulesRev: 2, rules: '답에 과일 이름이 나오면 끝에 🍎를 붙여 주세요.' };
const OFFICE3 = { rulesRev: 3, rules: '답 끝에 🍌를 붙여 주세요.' };
const ROOM = { roomId: 'r_1', rulesRev: 1, name: '결제 모듈', rules: '커밋 전에 테스트를 돌려 주세요.' };

function setup({ office = null, effective = null }: { office?: OfficeEffective | null; effective?: Effective | null } = {}) {
  const state = { office, effective };
  const inj = createInjector({ effectiveFor: () => state.effective, officeFor: () => state.office, lang: () => 'ko' });
  const a: Agent = { id: 'a1', sessionId: 's1', status: 'idle', injected: null, injectedRecord: null, officeInjected: null, officeInjectedRecord: null };
  return { inj, a, state };
}
const ev = (name: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: name, session_id: 's1', ...extra });
const ctxOf = (r: InjectReply) => JSON.parse(r.body!).hookSpecificOutput.additionalContext;
const HEAD = /\[오츠카레 사무소 · 사무소 규칙 · v(\d+)\]/;
const RELEASE = /\[오츠카레 사무소 · 사무소 규칙 해제\]/;

test('S1: 사무소 규칙이 없으면(officeFor null, officeInjected null) 주입 3종 모두 204', () => {
  const { inj, a } = setup();
  for (const name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
    assert.deepEqual(inj.reply(a, ev(name, { source: 'startup' })), { status: 204 }, name);
  }
  assert.equal(a.officeInjected, null);
  assert.equal(a.officeInjectedRecord, null);
});

test('officeFor() 기본값(넘기지 않음)이면 office 쪽은 아무것도 하지 않는다', () => {
  const inj = createInjector({ lang: () => 'ko' });
  const a: Agent = { id: 'a1', sessionId: 's1', status: 'idle' };
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
});

test('사무소 규칙 → 블록, ack 전엔 그대로, ack하면 officeInjected·officeInjectedRecord 갱신 → 다음 의뢰 204', () => {
  const { inj, a } = setup({ office: OFFICE });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(r.status, 200);
  assert.equal(ctxOf(r).match(HEAD)[1], '2');
  assert.ok(ctxOf(r).includes(OFFICE.rules));
  assert.match(r.nonce!, /^[0-9a-f]{16,128}$/);
  assert.equal(a.officeInjected, null, '응답만으로는 갱신하지 않는다');
  assert.equal(inj.reply(a, ev('UserPromptSubmit')).status, 200, 'ack 없으면 다시 넣는다');

  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.officeInjected!.rulesRev, 2);
  assert.match(a.officeInjected!.text, HEAD);
  assert.deepEqual(a.officeInjectedRecord, { sessionId: 's1', rulesRev: 2, text: a.officeInjected!.text });
  assert.equal(a.injected, null, '방 쪽은 건드리지 않는다');
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
  // 같은 nonce 두 번째 ack는 멱등
  assert.equal(inj.ack(a, r.nonce), false);
});

test('사무소 + 방 → 사무소 블록이 먼저, ack 하나로 둘 다 갱신. SubagentStart는 두 사본을 이어 준다', () => {
  const { inj, a } = setup({ office: OFFICE, effective: ROOM });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  const ctx = ctxOf(r);
  const o = ctx.search(HEAD), room = ctx.indexOf(ROOM.rules);
  assert.ok(o >= 0 && room > o, '일반 → 구체: 사무소 블록이 방 블록 앞');
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.officeInjected!.rulesRev, 2);
  assert.equal(a.injected!.rulesRev, 1);
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });

  const sub = inj.reply(a, ev('SubagentStart', { agent_id: 'x' }));
  assert.equal(sub.status, 200);
  assert.equal(sub.nonce, null, 'SubagentStart는 nonce 없음');
  assert.equal(ctxOf(sub), `${a.officeInjected!.text}\n\n${a.injected!.text}`);
});

test('사무소 규칙을 지우면 해제 블록 → ack하면 officeInjected·record null → 204', () => {
  const { inj, a, state } = setup({ office: OFFICE });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  state.office = null;
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.match(ctxOf(r), RELEASE);
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.officeInjected, null);
  assert.equal(a.officeInjectedRecord, null);
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
});

test('규칙을 고치면(v2 → v3) 새 블록, 낡은 nonce ack는 새 값으로 덮지 않는다', () => {
  const { inj, a, state } = setup({ office: OFFICE });
  const old = inj.reply(a, ev('UserPromptSubmit'));
  state.office = OFFICE3;
  const r = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(ctxOf(r).match(HEAD)[1], '3');
  assert.equal(inj.ack(a, r.nonce), true);
  assert.equal(a.officeInjected!.rulesRev, 3);
  // 늦게 온 옛 ack — 그 offer 내용(v2)으로 갱신되지만, 다음 응답이 v3을 다시 넣는다(한 번 더 넣기 원칙)
  assert.equal(inj.ack(a, old.nonce), true);
  assert.equal(a.officeInjected!.rulesRev, 2);
  const again = inj.reply(a, ev('UserPromptSubmit'));
  assert.equal(ctxOf(again).match(HEAD)[1], '3');
});

test('restore: 같은 대화면 officeInjectedRecord에서 되살리고, 다른 대화(SessionStart 새 sid)면 null', () => {
  const { inj, a } = setup({ office: OFFICE });
  inj.ack(a, inj.reply(a, ev('UserPromptSubmit')).nonce);
  const record = a.officeInjectedRecord;
  // 서버 재기동: 메모리 값은 null, record만 남음
  a.officeInjected = null;
  inj.restore(a);
  assert.equal(a.officeInjected!.rulesRev, 2);
  assert.deepEqual(inj.reply(a, ev('UserPromptSubmit')), { status: 204 });
  // /clear 등으로 대화가 바뀌면 그 대화 기준(record 없음) → null → 다시 넣는다
  const r = inj.reply(a, { hook_event_name: 'SessionStart', session_id: 's2', source: 'clear' });
  assert.equal(a.officeInjected, null);
  assert.equal(r.status, 200);
  assert.match(ctxOf(r), HEAD);
  assert.deepEqual(a.officeInjectedRecord, record, 'record는 ack 전까지 그대로');
});

test('다른 대화의 늦은 ack는 무시한다', () => {
  const { inj, a } = setup({ office: OFFICE });
  const r = inj.reply(a, ev('UserPromptSubmit'));
  a.sessionId = 's2';
  assert.equal(inj.ack(a, r.nonce), false);
  assert.equal(a.officeInjected, null);
});

// qa N-1: officeEffectiveOf는 hook 응답·publicAgent마다 불리므로 이력을 복사하지 않는다 (rulesRev·rules만)
test('officeEffectiveOf: 지금 본문만(이력 없음), 빈 규칙이면 null, 돌려준 값을 고쳐도 저장소는 그대로', async () => {
  const { createRoomStore, officeEffectiveOf } = await import('../server/rooms.js');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const store = createRoomStore(join(await mkdtemp(join(tmpdir(), 'jimusho-office-')), 'rooms.json'));
  assert.equal(officeEffectiveOf(store), null);
  store.updateOffice({ rules: '하나' });
  store.updateOffice({ rules: '둘' });
  const eff = officeEffectiveOf(store);
  assert.deepEqual(eff, { rulesRev: 2, rules: '둘' });
  eff.rules = '바꿈';
  assert.equal(officeEffectiveOf(store)!.rules, '둘');
  store.updateOffice({ rules: '' });
  assert.equal(officeEffectiveOf(store), null);
});
