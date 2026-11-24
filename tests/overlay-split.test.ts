// 나눠 보내기 (qa D3-1, PM 결정): 합친 안내가 OVERLAY_TEXT_WARN을 넘으면 뒤 부분을 다음 의뢰로 미룬다
//  - 지시 → 사무소 → 방 순서로 넣고, 넣으면 넘치는 부분은 offer.deferred로
//  - SessionStart의 ack는 deferred 부분의 주입 상태를 null로 비운다(dev4) → 다음 UserPromptSubmit이 보낸다
//  - UserPromptSubmit에서 빠진 부분은 pending으로 남아 다음 의뢰에 다시 계산된다
//  - 사무소 + 효과 방 규칙 ≤ 5,000(rooms.js EFFECTIVE_TOTAL_MAX)이면 모든 응답이 한도 안이고 두 번 안에 끝난다
import test from 'node:test';
import assert from 'node:assert/strict';
import { overlayContext as overlayContextOf, rulesBlock, OVERLAY_TEXT_WARN } from '../server/instructions-overlay.js';
import { injectedFromOffer, promptInjectedFromOffer, officeInjectedFromOffer, createOffers, deferredOf, same, sameOffice, samePrompt } from '../server/inject-state.js';
import { promptTextOf } from '../server/summon-args.js';
import { JOB_PROMPT_MAX } from '../server/jobs.js';
import { t } from '../public/i18n.js';
import type { OverlayInput, OverlayResult } from '../server/instructions-overlay.js';
import type { RoomOffer, PromptOffer, OfficeOffer, OfferPart } from '../server/inject-state.js';

// 테스트는 결과 모양을 바로 읽어 확인한다: null·빠진 부분 검사 없이 읽도록 타입만 넓힌다 (값은 그대로)
type Result = Omit<OverlayResult, 'offer'> & { offer: { room: RoomOffer; prompt: PromptOffer; office: OfficeOffer; deferred: OfferPart[] } };
const overlayContext = (x?: Record<string, unknown>) => overlayContextOf(x as OverlayInput) as Result;


const TOTAL_MAX = 5000;
const LOCKS = Array.from({ length: 30 }, (_, i) => `Bash(cmd-${String(i).padStart(2, '0')} ${'x'.repeat(180)})`);

// 직업·추가 지시를 꽉 채운 지시 변경 target (이름표 붙은 본문)
// 동료 주입 상태·세계(effective 등)는 테스트가 자유롭게 섞어 넣는다
type State = Record<string, unknown>;

function fullTarget(lang: string) {
  const parts = { job: { name: '가'.repeat(20), prompt: 'j'.repeat(JOB_PROMPT_MAX) }, role: 'r'.repeat(2000) };
  return { parts, text: promptTextOf({ job: parts.job, role: parts.role }, (k: string, p?: Record<string, unknown>) => t(k, p, lang)) };
}

// dev4 ack와 같은 규칙: offer에 있는 부분만 갱신, SessionStart면 deferred 부분은 null로 비운다
function ack(state: State, event: string, offer: NonNullable<ReturnType<ReturnType<typeof createOffers>['take']>>) {
  const s: State = { ...state };
  if (offer.room) s.injected = injectedFromOffer(offer.room);
  if (offer.prompt) s.promptInjected = promptInjectedFromOffer(offer.prompt);
  if (offer.office) s.officeInjected = officeInjectedFromOffer(offer.office);
  if (event === 'SessionStart') {
    for (const k of deferredOf(offer)) s[{ room: 'injected', prompt: 'promptInjected', office: 'officeInjected' }[k]] = null;
  }
  return s;
}

// 한 동료의 대화를 흉내 낸다: SessionStart 한 번 뒤 UserPromptSubmit을 빈 응답이 나올 때까지
function converse(world: State, start: State, lang: string) {
  let state: State = { ...start };
  const rounds: { event: string; r: ReturnType<typeof overlayContext> }[] = [];
  for (const event of ['SessionStart', 'UserPromptSubmit', 'UserPromptSubmit', 'UserPromptSubmit']) {
    const r = overlayContext({ event, ...world, ...state, lang });
    if (!r) { if (event !== 'SessionStart') break; else continue; }
    rounds.push({ event, r });
    const offers = createOffers();
    state = ack(state, event, offers.take(offers.add(r.offer))!); // nonce Map을 거친 사본으로 (deferred가 살아남는지)
  }
  return { rounds, state };
}

const settled = (world: State, state: State) =>
  same(world.effective, state.injected) && sameOffice(world.officeEffective, state.officeInjected) && samePrompt(world.promptTarget, state.promptInjected);

test('최악 SessionStart(qa D3-1): 사무소 2500 + 방 2500 + 잠금 + 지시 꽉 참 → 나눠 보내고 두 번 안에 끝난다 (ko/en)', () => {
  for (const lang of ['ko', 'en']) {
    const world = {
      effective: { roomId: 'r1', rulesRev: 7, name: '가'.repeat(20), rules: 'r'.repeat(2500), locks: LOCKS },
      officeEffective: { rulesRev: 3, rules: 'o'.repeat(2500) },
      promptTarget: fullTarget(lang),
    };
    // 나눠 보내지 않았다면 한도를 넘는 조합인지 먼저 확인
    const whole = overlayContext({ event: 'SessionStart', ...world, lang });
    assert.ok(whole.offer.deferred?.length, `${lang}: 나눠 보내기가 일어나야 한다`);
    const { rounds, state } = converse(world, {}, lang);
    assert.ok(rounds.length <= 2, `${lang}: ${rounds.length}번`);
    for (const { r } of rounds) {
      assert.ok(r.text.length <= OVERLAY_TEXT_WARN, `${lang} ${r.text.length}`);
      assert.equal(r.overLimit, undefined);
    }
    assert.ok(settled(world, state), `${lang}: 모든 부분이 주입됨`);
    // PM 보완: 사무소+방은 이번에, 지시는 deferred → 다음 UserPromptSubmit에서 지시 블록만
    assert.equal(rounds[0].event, 'SessionStart');
    assert.deepEqual(Object.keys(rounds[0].r.offer), ['office', 'room', 'deferred']);
    assert.deepEqual(rounds[0].r.offer.deferred, ['prompt']);
    assert.equal(rounds[1].event, 'UserPromptSubmit');
    assert.deepEqual(Object.keys(rounds[1].r.offer), ['prompt']);
    assert.match(rounds[1].r.text, lang === 'ko' ? /^\[오츠카레 사무소 · 직업·추가 지시 변경\]/ : /^\[Otsukare Jimusho · Job and extra instructions changed\]/);
    // 글 순서는 그대로: 사무소 블록이 방 블록보다 앞
    const t0 = rounds[0].r.text;
    assert.ok(t0.indexOf(lang === 'ko' ? '[오츠카레 사무소 · 사무소 규칙' : '[Otsukare Jimusho · Office rules') < t0.indexOf(lang === 'ko' ? '[오츠카레 사무소 · 방 규칙' : '[Otsukare Jimusho · Room rules'));
  }
});

test('사무소+방이 합계 한도 안이면 사무소·방은 deferred되지 않는다 (빠지는 건 지시뿐)', () => {
  for (const lang of ['ko', 'en']) {
    for (const office of [0, 2500, 5000]) {
      const world = {
        effective: { roomId: 'r1', rulesRev: 2, name: '가'.repeat(20), rules: 'r'.repeat(TOTAL_MAX - office) || 'r', locks: LOCKS },
        officeEffective: office ? { rulesRev: 1, rules: 'o'.repeat(office) } : null,
        promptTarget: fullTarget(lang),
      };
      for (const event of ['SessionStart', 'UserPromptSubmit']) {
        const d = overlayContext({ event, ...world, lang }).offer.deferred || [];
        assert.ok(d.every((k) => k === 'prompt'), `${lang} ${office} ${event} ${d}`);
      }
    }
  }
});

test('사무소 + 효과 방 규칙 ≤ 5,000이면 어떤 나눔이든 모든 응답이 한도 안, 두 번 안에 수렴', () => {
  for (const lang of ['ko', 'en']) {
    for (const office of [0, 1, 1000, 2500, 4000, 5000]) {
      for (const roomLen of [0, 1, 1000, 2500, 4000, 5000]) {
        if (office + roomLen > TOTAL_MAX) continue;
        for (const locks of [undefined, LOCKS]) {
          for (const withPrompt of [false, true]) {
            const world = {
              effective: roomLen ? { roomId: 'r1', rulesRev: 2, name: 'Pay', rules: 'r'.repeat(roomLen), locks } : null,
              officeEffective: office ? { rulesRev: 1, rules: 'o'.repeat(office) } : null,
              promptTarget: withPrompt ? fullTarget(lang) : null,
            };
            const { rounds, state } = converse(world, {}, lang);
            const tag = `${lang} office=${office} room=${roomLen} locks=${!!locks} prompt=${withPrompt}`;
            assert.ok(rounds.length <= 2, tag);
            for (const { r } of rounds) assert.ok(r.text.length <= OVERLAY_TEXT_WARN, `${tag} ${r.text.length}`);
            assert.ok(settled(world, state), tag);
          }
        }
      }
    }
  }
});

test('UserPromptSubmit에서 빠진 부분은 pending으로 남아 다음 의뢰에 간다 (ack가 비우지 않아도)', () => {
  const lang = 'en';
  const world = {
    effective: { roomId: 'r1', rulesRev: 2, name: 'Pay', rules: 'r'.repeat(2500), locks: LOCKS },
    officeEffective: { rulesRev: 2, rules: 'o'.repeat(2500) },
    promptTarget: fullTarget(lang),
  };
  // 예전 버전이 주입된 상태에서 세 부분이 한꺼번에 바뀜
  const old = {
    injected: { roomId: 'r1', rulesRev: 1, text: 'old room' },
    officeInjected: { rulesRev: 1, text: 'old office' },
    promptInjected: null,
  };
  const r1 = overlayContext({ event: 'UserPromptSubmit', ...world, ...old, lang });
  assert.ok(r1.offer.deferred.length);
  assert.ok(r1.text.length <= OVERLAY_TEXT_WARN);
  const s1 = ack(old, 'UserPromptSubmit', r1.offer);
  for (const k of r1.offer.deferred) assert.equal(k in r1.offer, false, '빠진 부분은 offer에 없다');
  const r2 = overlayContext({ event: 'UserPromptSubmit', ...world, ...s1, lang });
  assert.deepEqual(Object.keys(r2.offer).sort(), [...r1.offer.deferred].sort());
  assert.equal(overlayContext({ event: 'UserPromptSubmit', ...world, ...ack(s1, 'UserPromptSubmit', r2.offer), lang }), null);
});

test('해제·되돌림 블록은 빠지지 않는다 (deferred는 효과 규칙이 있을 때만)', () => {
  const lang = 'en';
  const r = overlayContext({
    event: 'SessionStart',
    effective: null, injected: { roomId: 'r1', rulesRev: 1, text: 'x' },
    officeEffective: null, officeInjected: { rulesRev: 1, text: 'y' },
    promptTarget: fullTarget(lang),
    lang,
  });
  assert.equal(r.offer.deferred, undefined);
  assert.deepEqual(Object.keys(r.offer), ['prompt', 'office', 'room']);
  assert.equal(r.offer.room.text, null);
  assert.equal(r.offer.office.text, null);
});

test('한도 안이면 deferred 키 자체가 없다 (예전 offer 모양 그대로)', () => {
  const r = overlayContext({ event: 'SessionStart', effective: { roomId: 'r', rulesRev: 1, name: 'A', rules: 'x' }, officeEffective: { rulesRev: 1, rules: 'y' }, lang: 'ko' });
  assert.deepEqual(Object.keys(r.offer), ['office', 'room']);
  assert.equal(r.text.includes(rulesBlock({ name: 'A', rev: 1, rules: 'x', lang: 'ko', noAck: false })), true);
});

test('deferredOf·createOffers: deferred는 nonce Map을 거쳐도 남고, 모르는 값은 버린다', () => {
  assert.deepEqual(deferredOf({ deferred: ['room', 'bogus', 'office'] }), ['office', 'room']);
  assert.deepEqual(deferredOf({}), []);
  assert.deepEqual(deferredOf(null), []);
  const offers = createOffers();
  const got = offers.take(offers.add({ prompt: { parts: { job: null, role: 'a' }, text: 'a' }, deferred: ['room'] }))!;
  assert.deepEqual([...got.deferred!], ['room']);
  assert.ok(Object.isFrozen(got.deferred));
  assert.equal('deferred' in offers.take(offers.add({ room: { roomId: 'r', rulesRev: 1, text: 't' } }))!, false);
});
