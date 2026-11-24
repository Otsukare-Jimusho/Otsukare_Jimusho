// 방 규칙 블록 잠금 줄·overLimit 안전장치 (업무 계약 7.1·7.2)
import test from 'node:test';
import assert from 'node:assert/strict';
import { overlayContext as overlayContextOf, rulesBlock, lockListOf, LOCKS_LIST_MAX, OVERLAY_TEXT_WARN } from '../server/instructions-overlay.js';
import { same, injectedFromOffer } from '../server/inject-state.js';
import type { OverlayInput, OverlayResult } from '../server/instructions-overlay.js';
import type { RoomOffer, PromptOffer, OfficeOffer, OfferPart } from '../server/inject-state.js';

// 테스트는 결과 모양을 바로 읽어 확인한다: null·빠진 부분 검사 없이 읽도록 타입만 넓힌다 (값은 그대로)
type Result = Omit<OverlayResult, 'offer'> & { offer: { room: RoomOffer; prompt: PromptOffer; office: OfficeOffer; deferred: OfferPart[] } };
const overlayContext = (x?: Record<string, unknown>) => overlayContextOf(x as OverlayInput) as Result;


const eff = (over = {}) => ({ roomId: 'r_9f2c', rulesRev: 3, name: '결제 모듈', rules: '보고는 결론 먼저.', ...over });
const NO_ACK = '이 안내를 받았다고 따로 말할 필요는 없습니다.';

test('잠금 없음 → 예전 출력과 바이트 동일 (locks 없음·빈 배열·잘못된 값)', () => {
  const base = rulesBlock({ name: '결제 모듈', rev: 3, rules: 'x', lang: 'ko' });
  for (const locks of [undefined, null, [], ['', '  '], 'Edit', {}, [null, 3]]) {
    assert.equal(rulesBlock({ name: '결제 모듈', rev: 3, rules: 'x', lang: 'ko', locks }), base);
    for (const lang of ['ko', 'en']) {
      assert.deepEqual(
        overlayContext({ event: 'SessionStart', effective: eff({ locks }), lang }),
        overlayContext({ event: 'SessionStart', effective: eff(), lang }),
      );
    }
  }
});

test('잠금 있음 → 서브에이전트 줄 다음, noAck 앞에 한 줄 (ko/en)', () => {
  const ko = rulesBlock({ name: '결제 모듈', rev: 3, rules: 'x', lang: 'ko', locks: ['Edit', 'Write', 'Bash(git push *)'] }).split('\n');
  const base = rulesBlock({ name: '결제 모듈', rev: 3, rules: 'x', lang: 'ko' }).split('\n');
  assert.equal(ko.length, base.length + 1);
  assert.equal(ko[4], base[4], '서브에이전트 줄');
  assert.equal(ko[5], '이 방에서는 다음 도구가 잠겨 있습니다: Edit, Write, Bash(git push *). 잠긴 도구는 시도하지 말고 다른 방법으로 진행하세요. 그 도구 없이 할 수 없는 일이면 그 과업의 최종 결과 보고에 적어 주세요.');
  assert.equal(ko[6], NO_ACK);
  const en = rulesBlock({ name: 'Pay', rev: 3, rules: 'x', lang: 'en', locks: ['Edit'] }).split('\n');
  assert.equal(en[5], "These tools are locked in this room: Edit. Don't try locked tools; proceed another way. If the work can't be done without them, note it in the final report for that task.");
  // noAck: false(여러 블록 함께)여도 잠금 줄은 남는다
  assert.ok(rulesBlock({ name: 'A', rev: 1, rules: 'x', lang: 'ko', noAck: false, locks: ['Edit'] }).includes('잠겨 있습니다: Edit.'));
});

test('잠금 목록: 줄바꿈·제어 문자 제거, 중복 제거, 600자 넘으면 "외 N개"', () => {
  assert.deepEqual(lockListOf(['Edit', 'Edit', 'Bash(a\nb)', ' Write ']), ['Edit', 'Bash(a b)', 'Write']);
  const many = Array.from({ length: 30 }, (_, i) => `Bash(cmd-${String(i).padStart(2, '0')} ${'x'.repeat(180)})`);
  const line = rulesBlock({ name: 'A', rev: 1, rules: 'x', lang: 'ko', locks: many }).split('\n')[5];
  const list = line.match(/잠겨 있습니다: (.*?) 외 (\d+)개\./);
  assert.ok(list, line.slice(0, 80));
  assert.ok(list[1].length <= LOCKS_LIST_MAX);
  assert.equal(list[1].split(', ').length + Number(list[2]), 30);
  assert.match(rulesBlock({ name: 'A', rev: 1, rules: 'x', lang: 'en', locks: many }).split('\n')[5], / and \d+ more\. Don't try/);
  // 하나가 600자를 넘으면 그 하나를 잘라 적는다
  const one = rulesBlock({ name: 'A', rev: 1, rules: 'x', lang: 'ko', locks: [`Bash(${'y'.repeat(700)})`] }).split('\n')[5];
  assert.match(one, /…\. 잠긴 도구는/);
});

test('잠금만 바뀌면 다시 넣지 않는다 (same은 rev만), 사본에는 잠금 줄이 들어 있다', () => {
  const first = overlayContext({ event: 'SessionStart', effective: eff({ locks: ['Edit'] }), lang: 'ko' });
  const inj = injectedFromOffer(first.offer)!;
  assert.ok(inj.text.includes('잠겨 있습니다: Edit.'));
  assert.ok(same(eff({ locks: ['Bash'] }), inj));
  assert.equal(overlayContext({ event: 'UserPromptSubmit', effective: eff({ locks: ['Bash'] }), injected: inj, lang: 'ko' }), null);
  // SubagentStart는 ack된 사본 그대로 (잠금 줄 포함)
  assert.equal(overlayContext({ event: 'SubagentStart', injected: inj }).text, inj.text);
});

test('overLimit: 최종 text가 9,800자를 넘을 때만 표시하고 자르지 않는다', () => {
  const small = overlayContext({ event: 'SessionStart', effective: eff(), lang: 'ko' });
  assert.equal('overLimit' in small, false);
  // 두 부분이 합쳐 넘치면 나눠 보낸다(tests/overlay-split.test.js). 한 부분만으로 넘치는 것(한도 이전 예전 데이터)은 표시만
  const split = overlayContext({
    event: 'SessionStart',
    effective: eff({ rules: 'r'.repeat(6000) }),
    officeEffective: { rulesRev: 1, rules: 'o'.repeat(4000) },
    lang: 'en',
  });
  assert.equal(split.overLimit, undefined);
  assert.deepEqual(split.offer.deferred, ['office'], '방이 먼저 고른다');
  const big = overlayContext({ event: 'SessionStart', effective: eff({ rules: 'r'.repeat(9800) }), lang: 'en' });
  assert.equal(big.overLimit, true);
  assert.equal(big.length, big.text.length);
  assert.ok(big.text.length > OVERLAY_TEXT_WARN);
  assert.ok(big.text.includes('r'.repeat(9800)), '자르지 않는다');
  assert.deepEqual(Object.keys(big.offer), ['room']);
  // SubagentStart 합친 사본도
  const sub = overlayContext({
    event: 'SubagentStart',
    injected: { roomId: 'r', rulesRev: 1, text: 'a'.repeat(6000) },
    officeInjected: { rulesRev: 1, text: 'b'.repeat(4000) },
  });
  assert.equal(sub.overLimit, true);
  assert.equal(sub.offer, null);
  assert.equal(sub.length, 10002);
});
