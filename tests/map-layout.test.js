// 지도 3단계 자유 배치 순수 함수 (v4-work-plan 7.1·7.2 dev5)
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang, t } from '../public/i18n.js';
import { clampPos, isFreeLayout, defaultPos, displayPos, posFromPx, pxFromPos, nudgePos, lockCount, FREE_MIN_WIDTH, FREE_HEAD, OFFICE_DEFAULT, LOBBY_ID } from '../public/map.js';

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

test('pos 없는 카드는 격자(3열) 칸에서 시작, 사무소는 맨 위 가운데', () => {
  assert.deepEqual(OFFICE_DEFAULT, { x: 0.5, y: 0 });
  assert.deepEqual([0, 1, 2].map(defaultPos), [{ x: 0, y: 0.28 }, { x: 0.5, y: 0.28 }, { x: 1, y: 0.28 }]);
  assert.deepEqual(defaultPos(3), { x: 0, y: 0.68 });
  assert.deepEqual(defaultPos(9), { x: 0, y: 1 }, '아래로 넘치면 1에서 멈춘다');
  assert.deepEqual(displayPos({ id: 'r1', pos: { x: 0.3, y: 0.4 } }, 5), { x: 0.3, y: 0.4 }, '저장된 pos가 먼저');
  assert.deepEqual(displayPos({ id: 'r1' }, 1), defaultPos(1));
  assert.deepEqual(displayPos({ id: 'r1', pos: { x: 'bad' } }, 1), defaultPos(1));
});

test('px ↔ pos: 카드가 영역 밖으로 안 나가는 범위의 비율, 왕복하면 같은 자리', () => {
  const box = { cardW: 300, areaW: 1000, areaH: 600 };
  assert.deepEqual(posFromPx({ left: 350, top: 268, ...box }), { x: 0.5, y: 0.5 });
  assert.deepEqual(posFromPx({ left: 700, top: 600 - FREE_HEAD, ...box }), { x: 1, y: 1 });
  assert.deepEqual(posFromPx({ left: -20, top: 9999, ...box }), { x: 0, y: 1 }, '밖이면 자른다');
  assert.deepEqual(pxFromPos({ x: 0.5, y: 0.5 }, box), { left: 350, top: 268 });
  const p = posFromPx({ left: 123, top: 45, ...box });
  const back = pxFromPos(p, box);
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
