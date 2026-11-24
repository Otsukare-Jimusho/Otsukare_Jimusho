// 지도 3단계 자유 배치 순수 함수 (v4-work-plan 7.1·7.2 dev5)
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang, t } from '../public/i18n.js';
import { clampPos, isFreeLayout, placeCards, baseHeight, virtualHeight, VIRTUAL_H, cardWidth, samePos, posFromPx, pxFromPos, nudgePos, lockCount, FREE_MIN_WIDTH, FREE_HEAD, OFFICE_ID, LOBBY_ID } from '../public/map.js';
import type { CardItem, Pos } from '../public/map.js';

test('pos 정리: 0~1로 자르고 소수 3자리, 숫자가 아니면 null (서버 moveRoomPos와 같은 규칙)', () => {
  assert.deepEqual(clampPos({ x: 0.12345, y: 0.5 }), { x: 0.123, y: 0.5 });
  assert.deepEqual(clampPos({ x: -1, y: 7 }), { x: 0, y: 1 });
  assert.deepEqual(clampPos({ x: '0.25', y: 0 }), { x: 0.25, y: 0 });
  assert.equal(clampPos(null), null);
  assert.equal(clampPos({ x: 'a', y: 0 }), null);
  assert.equal(clampPos({ x: 0.5 }), null);
  assert.equal(clampPos({ x: Infinity, y: 0 }), null);
});

test('자유 배치는 mapLayout free이고 화면 폭 720px 이상일 때만 (좁으면 격자로 보여 줌)', () => {
  assert.equal(FREE_MIN_WIDTH, 720);
  assert.equal(isFreeLayout('free', 720), true);
  assert.equal(isFreeLayout('free', 719), false);
  assert.equal(isFreeLayout('grid', 1440), false);
  assert.equal(isFreeLayout(undefined, 1440), false);
});

// qa D5-1: 방이 많아도 기본 자리끼리·기존 카드와 겹치지 않는다
type Box = { left: number; top: number; w: number; h: number };
const overlaps = (a: Box, b: Box, gap = 0) => a.left < b.left + b.w + gap && b.left < a.left + a.w + gap && a.top < b.top + b.h + gap && b.top < a.top + a.h + gap;
function layout12(extra: CardItem[] = []) {
  const areaW = 900, areaH = virtualHeight(areaW);
  const items = [{ id: OFFICE_ID, w: 270, h: 120, pos: null, center: true }, { id: LOBBY_ID, w: 270, h: 200, pos: null },
    ...Array.from({ length: 11 }, (_, i) => ({ id: 'r' + i, w: 270, h: i % 3 ? 190 : 260, pos: null })), ...extra];
  const placed = placeCards({ areaW, areaH, items });
  return { areaW, areaH, items, placed, boxes: items.map((it) => ({ id: it.id, w: it.w, h: it.h, ...placed.get(it.id)! })) };
}

test('세로 기준은 폭과 무관한 1680px, 카드 폭은 고정 172px (qa D5-2)', () => {
  assert.equal(VIRTUAL_H, 1680);
  assert.equal(virtualHeight(600), 1680);
  assert.equal(virtualHeight(1400), 1680);
  assert.equal(baseHeight(900), 600);
  assert.equal(baseHeight(600), 560);
  assert.deepEqual([554, 800, 1200].map(cardWidth), [172, 172, 172]);
  assert.ok(3 * cardWidth(554) + 2 * 16 <= 554, '가장 좁은 자유 배치 영역(창 720px)에서도 세 칸 + 16px 간격');
});

// qa D5-2: 한 폭에서 자동 배치한 pos를 다른 폭(다른 탭·창 크기)에서 다시 해석해도 겹치지 않는다
//  창 폭 → 지도 영역 폭(대략): 720→554, 900→760, 1040→880, 1440→1240. 카드 폭·높이는 px 고정
test('자동 배치 12개: 1040px에서 놓은 자리를 720·900·1440px로 다시 해석해도 겹침 0', () => {
  const H = (i: number) => (i % 3 ? 190 : 260);
  const ids = [OFFICE_ID, LOBBY_ID, ...Array.from({ length: 12 }, (_, i) => 'r' + i)];
  const at = (areaW: number, posOf: (id: string) => Pos) => ids.map((id, i) => {
    const w = cardWidth(areaW), h = id === OFFICE_ID ? 120 : H(i);
    return { id, w, h, ...pxFromPos(posOf(id), { cardW: w, areaW, areaH: virtualHeight(areaW) }) };
  });
  const W0 = 880;
  const placed = placeCards({ areaW: W0, areaH: virtualHeight(W0), items: ids.map((id, i) => ({ id, w: cardWidth(W0), h: id === OFFICE_ID ? 120 : H(i), pos: null, center: id === OFFICE_ID })) });
  for (const areaW of [554, 760, 880, 1240]) {
    const boxes = at(areaW, (id: string) => placed.get(id)!.pos);
    const bad = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i], boxes[j])) bad.push(boxes[i].id + '/' + boxes[j].id);
    assert.deepEqual(bad, [], `영역 폭 ${areaW}px에서 겹침`);
  }
});

test('자동 배치: 사무소는 맨 위 가운데, 로비는 왼쪽 위, 읽는 순서(3칸)', () => {
  const { placed } = layout12();
  assert.deepEqual(placed.get(OFFICE_ID)!.pos, { x: 0.5, y: 0 });
  assert.deepEqual(placed.get(LOBBY_ID)!.pos, { x: 0, y: 0 });
  assert.equal(placed.get('r0')!.pos.x, 1, '첫 방은 사무소 옆 오른쪽');
});

test('자동 배치: 방 12개 + 사무소, 어느 두 카드도 겹치지 않고 모두 영역 안 (qa D5-1)', () => {
  const { boxes, areaH } = layout12();
  for (let i = 0; i < boxes.length; i++) {
    assert.ok(boxes[i].top >= 0 && boxes[i].top <= areaH - FREE_HEAD, boxes[i].id + ' 영역 안');
    for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlaps(boxes[i], boxes[j]), `${boxes[i].id} · ${boxes[j].id} 겹침`);
  }
  const lowest = Math.max(...boxes.map((b) => b.top + b.h));
  assert.ok(lowest > baseHeight(900), '12개면 보이는 지도 한 장보다 아래로 내려간다 → 캔버스가 늘어나 스크롤');
});

test('자동 배치: 저장된 카드는 그 자리 그대로, 빈자리만 채운다 (자유 배치 중 새 방)', () => {
  const fixed = { id: 'saved', w: 270, h: 200, pos: { x: 0.5, y: 0.2 } };
  const { placed, boxes, areaW, areaH } = layout12([fixed]);
  assert.deepEqual(placed.get('saved')!.pos, { x: 0.5, y: 0.2 });
  assert.deepEqual({ left: placed.get('saved')!.left, top: placed.get('saved')!.top }, pxFromPos({ x: 0.5, y: 0.2 }, { cardW: 270, areaW, areaH }));
  const s = boxes.find((b) => b.id === 'saved')!;
  for (const b of boxes) if (b.id !== 'saved') assert.ok(!overlaps(b, s), b.id + '이(가) 저장된 카드와 겹침');
});

test('자동 배치: 자리가 모자라면 맨 아래 왼쪽, 넘는 것은 이 경우뿐', () => {
  const areaW = 900, areaH = 700;
  const items = Array.from({ length: 30 }, (_, i) => ({ id: 'r' + i, w: 270, h: 300, pos: null }));
  const placed = placeCards({ areaW, areaH, items });
  assert.deepEqual(placed.get('r29')!.pos, { x: 0, y: 1 });
});

test('samePos', () => {
  assert.ok(samePos({ x: 0.1, y: 0.2 }, { x: 0.1, y: 0.2 }));
  assert.ok(!samePos({ x: 0.1, y: 0.2 }, null));
});

test('px ↔ pos: 카드가 영역 밖으로 안 나가는 범위의 비율, 왕복하면 같은 자리', () => {
  const box = { cardW: 300, areaW: 1000, areaH: 600 };
  assert.deepEqual(posFromPx({ left: 350, top: 268, ...box }), { x: 0.5, y: 0.5 });
  assert.deepEqual(posFromPx({ left: 700, top: 600 - FREE_HEAD, ...box }), { x: 1, y: 1 });
  assert.deepEqual(posFromPx({ left: -20, top: 9999, ...box }), { x: 0, y: 1 }, '밖이면 자른다');
  assert.deepEqual(pxFromPos({ x: 0.5, y: 0.5 }, box), { left: 350, top: 268 });
  const p = posFromPx({ left: 123, top: 45, ...box });
  const back = pxFromPos(p!, box);
  assert.ok(Math.abs(back.left - 123) < 1 && Math.abs(back.top - 45) < 1, '소수 3자리 반올림 오차 1px 미만');
  assert.deepEqual(posFromPx({ left: 10, top: 10, cardW: 500, areaW: 400, areaH: 50 }), { x: 1, y: 1 }, '영역이 카드보다 작아도 0으로 나누지 않는다');
});

test('키보드: 화살표 1%, Shift 5%, 가장자리에서 멈춤, 다른 키는 null', () => {
  assert.deepEqual(nudgePos({ x: 0.5, y: 0.5 }, 'ArrowRight'), { x: 0.51, y: 0.5 });
  assert.deepEqual(nudgePos({ x: 0.5, y: 0.5 }, 'ArrowUp', true), { x: 0.5, y: 0.45 });
  assert.deepEqual(nudgePos({ x: 0.003, y: 1 }, 'ArrowLeft', true), { x: 0, y: 1 });
  assert.deepEqual(nudgePos({ x: 0.2, y: 0.99 }, 'ArrowDown', true), { x: 0.2, y: 1 });
  assert.deepEqual(nudgePos({ x: 0.1, y: 0.2 }, 'ArrowDown'), { x: 0.1, y: 0.21 }, '부동소수 오차 없이 3자리');
  assert.equal(nudgePos({ x: 0.5, y: 0.5 }, 'Enter'), null);
});

test('카드 🔒 개수: 프리셋 + 직접 규칙, 로비·지운 방·잠금 없음은 0', () => {
  assert.equal(lockCount({ id: 'r1', locks: { presets: ['noEdit', 'noWeb'], rules: ['Bash(git push *)'] } }), 3);
  assert.equal(lockCount({ id: 'r1', locks: { presets: [], rules: [] } }), 0);
  assert.equal(lockCount({ id: 'r1' }), 0);
  assert.equal(lockCount({ id: 'r1', locks: { presets: ['noEdit'] }, deletedAt: 1 }), 0);
  assert.equal(lockCount({ id: LOBBY_ID, locks: { presets: ['noEdit'] } }), 0);
  assert.equal(lockCount(null), 0);
});

test('i18n: 잠금 개수 문구 ko/en 복수형', () => {
  const before = getLang();
  try {
    setLang('ko'); assert.equal(t('map.layoutLocks', { count: 2 }), '잠금 2개');
    setLang('en'); assert.equal(t('map.layoutLocks', { count: 1 }), '1 lock'); assert.equal(t('map.layoutLocks', { count: 3 }), '3 locks');
  } finally { setLang(before); }
});
