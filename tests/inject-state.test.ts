import test from 'node:test';
import assert from 'node:assert/strict';
import { same, createOffers, restoreInjected, rulesPending, injectedFromOffer, recordOf } from '../server/inject-state.js';
import type { RoomInjected } from '../server/inject-state.js';
import { overlayContext } from '../server/instructions-overlay.js';

const eff = (rulesRev = 3, roomId = 'r1') => ({ roomId, rulesRev, name: '결제 모듈', rules: '규칙' });
const inj = (rulesRev = 3, roomId = 'r1', text = 'T') => ({ roomId, rulesRev, text });

test('same(): null끼리 같고, roomId·rulesRev만 비교한다 (텍스트·언어 무시)', () => {
  assert.equal(same(null, null), true);
  assert.equal(same(undefined, null), true);
  assert.equal(same(eff(), null), false);
  assert.equal(same(null, inj()), false);
  assert.equal(same(eff(3), inj(3, 'r1', 'English text')), true);
  assert.equal(same(eff(4), inj(3)), false);
  assert.equal(same(eff(3, 'r2'), inj(3, 'r1')), false);
});

test('rulesPending: 출근 중 && !same — 규칙 없는 동료는 칩이 뜨지 않는다', () => {
  assert.equal(rulesPending({ status: 'idle', injected: null }, null), false);
  assert.equal(rulesPending({ status: 'idle', injected: null }, eff()), true);
  assert.equal(rulesPending({ status: 'working', injected: inj(3) }, eff(3)), false);
  assert.equal(rulesPending({ status: 'working', injected: inj(3) }, eff(4)), true);
  assert.equal(rulesPending({ status: 'idle', injected: inj(3) }, null), true, '해제가 아직 안 들어감');
  assert.equal(rulesPending({ status: 'offline', injected: null }, eff()), false, '퇴근 중이면 칩 없음');
  assert.equal(rulesPending(null, eff()), false);
});

test('injectedRecord: sessionId가 같으면 복원, 다르면 null (S3)', () => {
  const rec = recordOf(inj(3, 'r1', '블록'), 'sess-A');
  assert.deepEqual(rec, { sessionId: 'sess-A', roomId: 'r1', rulesRev: 3, text: '블록' });
  assert.deepEqual(restoreInjected(rec, 'sess-A'), { roomId: 'r1', rulesRev: 3, text: '블록' });
  assert.equal(restoreInjected(rec, 'sess-B'), null, '새 대화');
  assert.equal(restoreInjected(rec, null), null, 'sessionId 모름 → 새 대화로 본다');
  assert.equal(restoreInjected(null, 'sess-A'), null);
  assert.equal(restoreInjected(undefined, 'sess-A'), null, '이 기능 이전 데이터');
  assert.equal(restoreInjected({ sessionId: 'sess-A', roomId: 'r1' }, 'sess-A'), null, '깨진 기록');
  assert.equal(recordOf(null, 'sess-A'), null, '해제 ack → 기록도 null');

  // 퇴근 중 로비로 옮긴 뒤 resume: 복원된 injected 때문에 SessionStart가 해제 블록을 보낸다
  const restored = restoreInjected(rec, 'sess-A');
  const r = overlayContext({ event: 'SessionStart', effective: null, injected: restored, lang: 'ko' });
  assert.match(r!.text, /방 규칙 해제/);
  // 새 대화로 출근하면 아무것도 보내지 않는다
  assert.equal(overlayContext({ event: 'SessionStart', effective: null, injected: restoreInjected(rec, 'sess-B'), lang: 'ko' }), null);
});

test('nonce Map: add/take, 한 번만 꺼냄, 모르는 nonce는 null', () => {
  const offers = createOffers();
  const n = offers.add({ roomId: 'r1', rulesRev: 3, text: 'T3' });
  assert.match(n, /^[0-9a-f]{32}$/);
  assert.deepEqual(offers.take(n), { room: { roomId: 'r1', rulesRev: 3, text: 'T3' } });
  assert.equal(offers.take(n), null, '두 번째 ack는 멱등');
  assert.equal(offers.take('nope'), null);
  assert.equal(offers.take(undefined as never), null);
});

test('nonce Map: offer는 넣은 시점의 사본 (원본을 고쳐도 바뀌지 않는다)', () => {
  const offers = createOffers();
  const o = { roomId: 'r1', rulesRev: 3, text: 'T3' };
  const n = offers.add(o);
  o.rulesRev = 99;
  assert.equal(offers.take(n)!.room!.rulesRev, 3);
});

test('nonce Map: 겹친 응답은 서로 덮어쓰지 않는다', () => {
  const offers = createOffers();
  const a = offers.add({ roomId: 'r1', rulesRev: 3, text: 'T3' });
  const b = offers.add({ roomId: 'r1', rulesRev: 4, text: 'T4' });
  assert.notEqual(a, b);
  assert.equal(offers.size, 2);
  // b가 먼저 ack, a도 ack — 각자 자기 내용
  assert.equal(offers.take(b)!.room!.rulesRev, 4);
  assert.equal(offers.take(a)!.room!.rulesRev, 3);
});

test('늦게 온 옛 ack가 injected를 옛 버전으로 돌려도 rulesPending이 다시 켜져 다음 회차에 재주입된다', () => {
  const offers = createOffers();
  const agent: { status: string; injected: RoomInjected | null } = { status: 'idle', injected: null };
  const old = offers.add(overlayContext({ event: 'UserPromptSubmit', effective: eff(3), injected: null, lang: 'ko' })!.offer);
  const cur = offers.add(overlayContext({ event: 'UserPromptSubmit', effective: eff(4), injected: null, lang: 'ko' })!.offer);
  agent.injected = injectedFromOffer(offers.take(cur));
  assert.equal(rulesPending(agent, eff(4)), false);
  agent.injected = injectedFromOffer(offers.take(old)); // 늦은 옛 ack
  assert.equal(agent.injected!.rulesRev, 3);
  assert.equal(rulesPending(agent, eff(4)), true);
  const next = overlayContext({ event: 'UserPromptSubmit', effective: eff(4), injected: agent.injected, lang: 'ko' });
  assert.equal(next!.offer!.room!.rulesRev, 4);
});

test('nonce Map: ttl(기본 1분) 지난 항목은 정리되고 ack도 받지 않는다', () => {
  let clock = 1_000_000;
  const offers = createOffers({ now: () => clock });
  const a = offers.add({ roomId: 'r1', rulesRev: 1, text: 'A' });
  clock += 30_000;
  const b = offers.add({ roomId: 'r1', rulesRev: 2, text: 'B' });
  clock += 30_000; // a는 정확히 60초
  assert.equal(offers.prune(), 1);
  assert.equal(offers.take(a), null);
  assert.equal(offers.take(b)!.room!.text, 'B');
  // add만 계속해도 쌓이지 않는다
  for (let i = 0; i < 100; i++) { offers.add({ roomId: 'r1', rulesRev: i, text: 'x' }); clock += 1_000; }
  assert.ok(offers.size <= 60);
  const short = createOffers({ ttlMs: 10, now: () => clock });
  const s = short.add({ roomId: null, rulesRev: null, text: null });
  clock += 11;
  assert.equal(short.take(s), null);
});

test('해제 offer → injected null, 규칙 offer → { roomId, rulesRev, text }', () => {
  assert.equal(injectedFromOffer({ roomId: null, rulesRev: null, text: null }), null);
  assert.equal(injectedFromOffer(null), null);
  assert.deepEqual(injectedFromOffer({ roomId: 'r1', rulesRev: 2, text: 'X' }), { roomId: 'r1', rulesRev: 2, text: 'X' });
});
