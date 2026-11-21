// 지도 방 ⋯ 메뉴 일괄 작업 대상: 출근 = 퇴근한 동료, 퇴근 = 출근한 동료, 해고 = 모두
import test from 'node:test';
import assert from 'node:assert/strict';
import { roomBatchTargets } from '../public/map.js';
import { t } from '../public/i18n.js';

test('roomBatchTargets: 상태별로 나눈다', () => {
  const ms = [{ id: 'a', status: 'offline' }, { id: 'b', status: 'idle' }, { id: 'c', status: 'working' }, { id: 'd', status: 'offline' }];
  const r = roomBatchTargets(ms);
  assert.deepEqual(r.summon.map((a) => a.id), ['a', 'd']);
  assert.deepEqual(r.dismiss.map((a) => a.id), ['b', 'c']);
  assert.deepEqual(r.fire.map((a) => a.id), ['a', 'b', 'c', 'd']);
  assert.notEqual(r.fire, ms, '원본 배열을 그대로 넘기지 않는다');
  assert.deepEqual(roomBatchTargets([]), { summon: [], dismiss: [], fire: [] });
});

test('일괄 작업 문구: 두 언어 모두 있다', () => {
  for (const lang of ['ko', 'en']) {
    for (const k of ['map.summonRoom', 'map.dismissRoom', 'map.fireRoom']) assert.match(t(k, { count: 3 }, lang), /3/, `${lang} ${k}`);
    for (const k of ['map.summonRoomConfirm', 'map.dismissRoomConfirm', 'map.fireRoomConfirm']) {
      const s = t(k, { count: 2, room: 'A', names: 'x, y' }, lang);
      assert.ok(s.includes('A') && s.includes('x, y'), `${lang} ${k}: ${s}`);
    }
  }
});

test('workingCount: 작업 중(working)인 동료만 센다', async () => {
  const { workingCount } = await import('../public/map.js');
  assert.equal(workingCount([{ status: 'working' }, { status: 'idle' }, { status: 'waiting' }, { status: 'working' }, { status: 'offline' }]), 2);
  assert.equal(workingCount([]), 0);
  for (const lang of ['ko', 'en']) assert.match(t('map.workingCount', { count: 2 }, lang), /2/);
});
