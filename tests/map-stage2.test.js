// 지도 2단계 순수 함수: 순서 바꾸기 · 방에 의뢰 받는 사람 · 사무소 규칙 카드 · 방 템플릿 (v4-work-plan 6.1·6.3 dev5)
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang } from '../public/i18n.js';
import { orderIds, shiftRoom, placeRoom, roomOrderPlan, roomRoster, officeSummary, LOBBY_ID } from '../public/map.js';
import { builtinRoomTemplates, userRoomTemplates, roomTemplateList, suggestRoomName, createRoomMsg, templateLocks, lockNames } from '../public/map-templates.js';
import { checkRules } from '../public/room-ui.js';

const withLang = (lang, fn) => { const before = getLang(); setLang(lang); try { fn(); } finally { setLang(before); } };
const ROOMS = [
  { id: 'r_c', name: 'C', order: 3, deletedAt: null },
  { id: LOBBY_ID, name: null, order: 0 },
  { id: 'r_a', name: 'A', order: 1, deletedAt: null },
  { id: 'r_x', name: 'X', order: 2, deletedAt: 1763520000000 },
  { id: 'r_b', name: 'B', order: 2, deletedAt: null },
];

test('순서: reorderRooms ids는 로비를 뺀 살아 있는 방 전체, 지금 순서', () => {
  assert.deepEqual(orderIds(ROOMS), ['r_a', 'r_b', 'r_c']);
  assert.deepEqual(orderIds([]), []);
});

test('순서: 앞으로/뒤로는 이웃과 바꾸고, 끝이거나 로비·없는 방이면 null', () => {
  assert.deepEqual(shiftRoom(ROOMS, 'r_b', -1), ['r_b', 'r_a', 'r_c']);
  assert.deepEqual(shiftRoom(ROOMS, 'r_b', 1), ['r_a', 'r_c', 'r_b']);
  assert.equal(shiftRoom(ROOMS, 'r_a', -1), null, '첫 방은 로비 앞으로 못 간다');
  assert.equal(shiftRoom(ROOMS, 'r_c', 1), null);
  assert.equal(shiftRoom(ROOMS, LOBBY_ID, 1), null, '로비는 항상 맨 앞');
  assert.equal(shiftRoom(ROOMS, 'r_x', -1), null, '지운 방은 목록에 없다');
});

test('순서: 끌어 놓기는 대상 앞/뒤에 넣고, 로비 위면 맨 앞, 그대로면 null', () => {
  assert.deepEqual(placeRoom(ROOMS, 'r_c', 'r_a'), ['r_c', 'r_a', 'r_b']);
  assert.deepEqual(placeRoom(ROOMS, 'r_a', 'r_c', true), ['r_b', 'r_c', 'r_a']);
  assert.deepEqual(placeRoom(ROOMS, 'r_a', 'r_b', true), ['r_b', 'r_a', 'r_c']);
  assert.deepEqual(placeRoom(ROOMS, 'r_b', LOBBY_ID, true), ['r_b', 'r_a', 'r_c'], '로비 뒤쪽 절반이어도 맨 앞');
  assert.equal(placeRoom(ROOMS, 'r_a', 'r_b'), null, 'B 앞 = 지금 자리');
  assert.equal(placeRoom(ROOMS, 'r_b', 'r_a', true), null, 'A 뒤 = 지금 자리');
  assert.equal(placeRoom(ROOMS, 'r_a', 'r_a'), null);
  assert.equal(placeRoom(ROOMS, LOBBY_ID, 'r_b'), null, '로비는 끌 수 없다');
  assert.equal(placeRoom(ROOMS, 'r_a', 'r_x'), null, '지운 방 위');
});

test('방에 의뢰: 기본은 소속 전원(퇴근한 동료는 출근), 일하는 동료에게만이면 퇴근한 동료를 뺀다', () => {
  const agents = [
    { id: 'a1', name: '하나', roomId: 'r_a', status: 'idle' },
    { id: 'a2', name: '둘', roomId: 'r_a', status: 'working' },
    { id: 'a3', name: '셋', roomId: 'r_a', status: 'offline' },
    { id: 'a4', name: '넷', roomId: 'r_b', status: 'idle' },
    { id: 'a5', name: '다섯', roomId: 'r_x', status: 'idle' }, // 지운 방 → 로비
  ];
  const all = roomOrderPlan('r_a', agents, ROOMS);
  assert.deepEqual(all.recipients.map((a) => a.id), ['a1', 'a2', 'a3']);
  assert.deepEqual(all.waking.map((a) => a.id), ['a3']);
  assert.deepEqual(all.skipped, []);
  const on = roomOrderPlan('r_a', agents, ROOMS, true);
  assert.deepEqual(on.recipients.map((a) => a.id), ['a1', 'a2']);
  assert.deepEqual(on.skipped.map((a) => a.id), ['a3']);
  assert.deepEqual(on.waking, []);
});

// 11.14 R2-2-10: 방에 의뢰가 사라져도 소속 판정은 남는다 — 기준 대상을 roster(서버 rosterOf·roomIdOf와 같은 기준)로
test('방 소속(roster): 지운 방·없는 방·roomId 없음은 로비, 원래 방에는 들지 않는다', () => {
  const agents = [
    { id: 'a1', name: '하나', roomId: 'r_a', status: 'idle' },
    { id: 'a2', name: '둘', roomId: 'r_a', status: 'working' },
    { id: 'a3', name: '셋', roomId: 'r_a', status: 'offline' },
    { id: 'a4', name: '넷', roomId: 'r_b', status: 'idle' },
    { id: 'a5', name: '다섯', roomId: 'r_x', status: 'idle' }, // 지운 방 → 로비
    { id: 'a6', name: '여섯', roomId: 'r_gone', status: 'idle' }, // 없는 방 → 로비
    { id: 'a7', name: '일곱', status: 'offline' }, // roomId 없음 → 로비
  ];
  const ids = (roomId, list = agents) => roomRoster(roomId, list, ROOMS).map((a) => a.id);
  assert.deepEqual(ids('r_a'), ['a1', 'a2', 'a3'], '퇴근한 동료도 소속');
  assert.deepEqual(ids('r_b'), ['a4']);
  assert.deepEqual(ids(LOBBY_ID), ['a5', 'a6', 'a7']);
  assert.deepEqual(ids('r_x'), [], '지운 방에는 아무도 없다');
  assert.deepEqual(ids('r_c'), []);
  assert.deepEqual(ids('r_nope'), []);
  assert.deepEqual(roomRoster(LOBBY_ID, agents, []).map((a) => a.id), agents.map((a) => a.id), '방 기능이 없는 서버: 모두 로비');
});

test('사무소 카드: null·빈 규칙은 없음, 있으면 rev·첫 줄 미리보기(60자)·줄 수', () => {
  assert.deepEqual(officeSummary(null), { has: false });
  assert.deepEqual(officeSummary({ rules: '  \n ', rulesRev: 2 }), { has: false });
  assert.deepEqual(officeSummary({ rules: '\n과일이면 🍎를 붙이세요\n둘째 줄\n', rulesRev: 3 }), { has: true, rev: 3, preview: '과일이면 🍎를 붙이세요', lines: 2 });
  const long = officeSummary({ rules: '가'.repeat(80), rulesRev: 1 });
  assert.equal(long.preview, '가'.repeat(60) + '…');
});

test('방 템플릿: 내장 3개는 현재 언어 이름·규칙, 규칙은 서버 검사(가짜 머리말 등)를 통과한다', () => {
  withLang('ko', () => {
    const list = builtinRoomTemplates();
    assert.deepEqual(list.map((x) => x.id), ['builtin:blog', 'builtin:codeReview', 'builtin:research']);
    assert.equal(list[0].name, '블로그팀');
    for (const x of list) { assert.ok(x.builtin); assert.ok(x.rules.includes('\n')); assert.equal(checkRules(x.rules), null, x.id); }
  });
  withLang('en', () => {
    const list = builtinRoomTemplates();
    assert.equal(list[0].name, 'Blog team');
    for (const x of list) assert.equal(checkRules(x.rules), null, x.id);
  });
});

test('방 템플릿: 사용자 템플릿은 내장 뒤에, 이름 없는 항목은 버리고 빠진 필드는 채운다', () => withLang('ko', () => {
  const mine = [{ id: 't1', name: ' 결제팀 ', rules: '테스트 먼저', defaultCwd: 'C:/work/pay' }, { id: 't2', name: '' }, null, { id: 't3', name: '빈' }];
  assert.deepEqual(userRoomTemplates(mine), [
    { id: 't1', builtin: false, name: '결제팀', rules: '테스트 먼저', defaultCwd: 'C:/work/pay', locks: null },
    { id: 't3', builtin: false, name: '빈', rules: '', defaultCwd: null, locks: null },
  ]);
  assert.deepEqual(roomTemplateList(mine).map((x) => x.id), ['builtin:blog', 'builtin:codeReview', 'builtin:research', 't1', 't3']);
  assert.equal(roomTemplateList(undefined).length, 3);
}));

test('방 템플릿: 이름이 겹치면 숫자를 붙이고, 20자를 넘지 않는다', () => {
  const rooms = [{ id: LOBBY_ID, name: null }, { id: 'r1', name: '블로그팀', deletedAt: null }, { id: 'r2', name: '블로그팀 2', deletedAt: null }];
  assert.equal(suggestRoomName('리서치', rooms), '리서치');
  assert.equal(suggestRoomName('블로그팀', rooms), '블로그팀 3');
  const long = '가'.repeat(20);
  assert.equal(suggestRoomName(long, [{ id: 'r', name: long }]), '가'.repeat(18) + ' 2');
  assert.equal(suggestRoomName('a#b\nc', []), 'a b c', '# 과 줄바꿈은 공백으로');
  assert.equal(suggestRoomName('  ', []), '');
});

test('createRoom 메시지: 빈 방은 이름만, 템플릿은 규칙·기본 폴더를 함께 (빈 값은 안 보냄)', () => {
  assert.deepEqual(createRoomMsg(' 새 방 '), { type: 'createRoom', name: '새 방' });
  assert.deepEqual(createRoomMsg('A', { rules: ' 규칙\r\n둘 ', defaultCwd: null }), { type: 'createRoom', name: 'A', rules: '규칙\n둘' });
  assert.deepEqual(createRoomMsg('A', { rules: '', defaultCwd: 'C:/w' }), { type: 'createRoom', name: 'A', defaultCwd: 'C:/w' });
});

test('템플릿 잠금 (3단계): 정리·미리보기 이름·createRoom에 locks (빈 잠금은 안 보냄)', () => {
  assert.equal(templateLocks(undefined), null);
  assert.equal(templateLocks({ presets: [], rules: [' '] }), null);
  assert.deepEqual(templateLocks({ presets: ['noEdit', 'noEdit', 3], rules: [' Bash(git push *) ', ''] }), { presets: ['noEdit'], rules: ['Bash(git push *)'] });
  const [tpl] = userRoomTemplates([{ id: 't1', name: '결제팀', rules: '규칙', locks: { presets: ['noEdit', 'noWeb'], rules: ['Bash(rm *)'] } }]);
  assert.deepEqual(tpl.locks, { presets: ['noEdit', 'noWeb'], rules: ['Bash(rm *)'] });
  assert.deepEqual(createRoomMsg('결제팀', tpl), { type: 'createRoom', name: '결제팀', rules: '규칙', locks: { presets: ['noEdit', 'noWeb'], rules: ['Bash(rm *)'] } });
  assert.ok(!('locks' in createRoomMsg('A', { rules: 'x', locks: { presets: [], rules: [] } })));
  assert.equal(lockNames(tpl.locks).length, 3);
  assert.equal(lockNames(tpl.locks)[2], 'Bash(rm *)');
  assert.deepEqual(lockNames(null), []);
  for (const x of builtinRoomTemplates()) assert.equal(x.locks, undefined, '내장 템플릿에는 잠금이 없다');
});

test('방 소속: map.js roomRoster와 room-ui.js roomOfAgent(dev7 퀘스트 보기·방 필터가 씀)는 같은 답을 낸다', async () => {
  const { roomOfAgent } = await import('../public/room-ui.js');
  const { liveRooms } = await import('../public/map.js');
  const ids = ['lobby', 'r1', 'r2', 'gone', 'nope', undefined, null, ''];
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); // 고정 시드
  for (let i = 0; i < 500; i++) {
    const rooms = ['lobby', 'r1', 'r2', 'gone'].filter(() => rnd() < 0.7).map((id) => ({ id, name: id, order: Math.floor(rnd() * 4), ...(rnd() < 0.25 ? { deletedAt: 1 } : {}) }));
    const agents = Array.from({ length: 6 }, (_, k) => ({ id: `a${k}`, roomId: ids[Math.floor(rnd() * ids.length)] }));
    for (const rid of [...liveRooms(rooms).map((r) => r.id), 'gone', 'nope']) {
      assert.deepEqual(roomRoster(rid, agents, rooms).map((a) => a.id), agents.filter((a) => roomOfAgent(a, rooms).id === rid).map((a) => a.id), JSON.stringify({ rid, rooms, agents }));
    }
  }
});
