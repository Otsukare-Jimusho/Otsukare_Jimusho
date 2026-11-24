import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang } from '../public/i18n.js';
import { liveRooms, roomIdOf, groupAgents, roomName, hasRules, movePreview, movePreviewText, nameError, deleteConfirmText, mergeMoves, undoMoves, rulesRoomOf, moveToastText, LOBBY_ID } from '../public/map.js';

// 계약 3.6 형태의 가짜 rooms (서버 rooms.js 전)
const ROOMS = [
  { id: 'r_pay', name: '결제 모듈', rules: '커밋 전에 테스트', rulesRev: 3, order: 2, deletedAt: null },
  { id: LOBBY_ID, name: null, order: 0 },
  { id: 'r_blog', name: '블로그팀', rules: '', rulesRev: 0, order: 1, deletedAt: null },
  { id: 'r_old', name: '옛 방', rules: '옛 규칙', rulesRev: 1, order: 3, deletedAt: 1763520000000 },
];
const withLang = (lang: string, fn: () => void) => { const before = getLang(); setLang(lang); try { fn(); } finally { setLang(before); } };

test('살아 있는 방만 로비 먼저, order 순. 서버 목록에 로비가 없어도 로비는 있다', () => {
  assert.deepEqual(liveRooms(ROOMS).map((r) => r.id), ['lobby', 'r_blog', 'r_pay']);
  assert.deepEqual(liveRooms([]).map((r) => r.id), ['lobby']);
  assert.deepEqual(liveRooms(undefined).map((r) => r.id), ['lobby']);
});

test('소속: 없거나 없는 방이거나 삭제된 방이면 로비', () => {
  assert.equal(roomIdOf({}, ROOMS), LOBBY_ID);
  assert.equal(roomIdOf({ roomId: 'r_nope' }, ROOMS), LOBBY_ID);
  assert.equal(roomIdOf({ roomId: 'r_old' }, ROOMS), LOBBY_ID);
  assert.equal(roomIdOf({ roomId: 'r_pay' }, ROOMS), 'r_pay');
  const g = groupAgents([{ id: 'a', roomId: 'r_pay' }, { id: 'b' }, { id: 'c', roomId: 'r_old' }], ROOMS);
  assert.deepEqual(Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((a) => a.id)])), { lobby: ['b', 'c'], r_blog: [], r_pay: ['a'] });
});

test('로비 이름은 언어별 기본 이름, 규칙은 빈칸·로비·삭제된 방이면 없음', () => {
  withLang('ko', () => assert.equal(roomName(ROOMS[1]), '로비'));
  withLang('en', () => assert.equal(roomName(ROOMS[1]), 'Lobby'));
  assert.equal(roomName({ id: LOBBY_ID, name: '현관' }), '현관');
  assert.equal(hasRules(ROOMS[0]), true);
  assert.equal(hasRules(ROOMS[2]), false);
  assert.equal(hasRules({ ...ROOMS[0], rules: '   ' }), false);
  assert.equal(hasRules(ROOMS[3]), false);
  assert.equal(hasRules({ id: LOBBY_ID, rules: 'x' }), false);
});

test('방 옮기기 미리보기 줄: 따름 / 규칙 없이 / 규칙 변화 없음 / 지금 있는 방', () => {
  const [pay, lobby, blog] = ROOMS;
  const inLobby = { id: 'a' }, inPay = { id: 'b', roomId: 'r_pay' };
  assert.deepEqual(movePreview(inLobby, lobby, ROOMS), { here: true });
  assert.deepEqual(movePreview(inLobby, pay, ROOMS), { keys: ['map.moveFollow'], name: '결제 모듈' });
  assert.deepEqual(movePreview(inLobby, blog, ROOMS), { keys: ['map.moveNoRules', 'map.moveNoChange'] });
  assert.deepEqual(movePreview(inPay, blog, ROOMS), { keys: ['map.moveNoRules'] });
  assert.deepEqual(movePreview(inPay, lobby, ROOMS), { keys: ['map.moveNoRules'] });
  withLang('ko', () => {
    assert.equal(movePreviewText(inLobby, pay, ROOMS), '다음 의뢰부터 결제 모듈 규칙을 따라요');
    assert.equal(movePreviewText(inLobby, blog, ROOMS), '다음 의뢰부터 방 규칙 없이 일해요 (규칙 변화 없음)');
    assert.equal(movePreviewText(inPay, lobby, ROOMS), '다음 의뢰부터 방 규칙 없이 일해요');
    assert.equal(movePreviewText(inPay, pay, ROOMS), '지금 있는 방');
  });
});

test('방 이름 검사: 빈칸, 줄바꿈·#, 20 grapheme, 대소문자 무시 중복(자기 자신 제외)', () => {
  assert.equal(nameError('  ', ROOMS), 'map.errEmpty');
  assert.equal(nameError('a#b', ROOMS), 'map.errChars');
  assert.equal(nameError('a\nb', ROOMS), 'map.errChars');
  assert.equal(nameError('가'.repeat(21), ROOMS), 'map.errLong');
  assert.equal(nameError('👩‍💻'.repeat(20), ROOMS), null, '이모지 하나는 1 grapheme');
  assert.equal(nameError('블로그팀', ROOMS), 'map.errDup');
  assert.equal(nameError('블로그팀', ROOMS, 'r_blog'), null, '이름 바꾸기에서 자기 이름은 통과');
  assert.equal(nameError('옛 방', ROOMS), null, '삭제된 방 이름은 다시 쓸 수 있다');
  withLang('ko', () => assert.equal(nameError('로비', ROOMS), 'map.errDup'));
  assert.equal(nameError('Dev', [{ id: 'x', name: 'dev' }]), 'map.errDup');
});

test('삭제 확인창 문구 (기획서 4.4)', () => {
  const [pay, , blog] = ROOMS;
  const members = [{ name: 'dev1' }, { name: 'dev2' }];
  withLang('ko', () => {
    assert.equal(deleteConfirmText(pay, members), "'결제 모듈' 방을 지울까요? dev1, dev2가 로비로 가고, 다음 의뢰부터 이 방 규칙 없이 일해요. 지운 뒤에도 30일 동안 되돌릴 수 있어요.");
    assert.equal(deleteConfirmText(pay, [{ name: '민준' }]).includes('민준이 로비로'), true, '받침 있으면 이');
    assert.equal(deleteConfirmText(pay, [{ name: '라이터' }, { name: 'dev1' }]).includes('dev1이 로비로'), true, '숫자 1(일)은 받침');
    assert.equal(deleteConfirmText(pay, [{ name: 'dev5' }]).includes('dev5가 로비로'), true, '숫자 5(오)는 받침 없음');
    assert.equal(deleteConfirmText(blog, members), "'블로그팀' 방을 지울까요? dev1, dev2가 로비로 가요. 지운 뒤에도 30일 동안 되돌릴 수 있어요.");
    assert.equal(deleteConfirmText(pay, []), "'결제 모듈' 방을 지울까요? 지운 뒤에도 30일 동안 되돌릴 수 있어요.");
  });
  withLang('en', () => assert.match(deleteConfirmText(pay, members), /^Delete the room '결제 모듈'\? dev1, dev2 will move to the Lobby/));
});

test('이동 묶음 합치기: 새 동료는 덧붙이고, 같은 동료는 처음 방을 두고 도착 방만 바꾸고, 제자리면 뺀다', () => {
  let b = mergeMoves([], { agentId: 'a', from: 'lobby', to: 'r_pay' });
  assert.deepEqual(b, [{ agentId: 'a', from: 'lobby', to: 'r_pay' }]);
  b = mergeMoves(b, { agentId: 'b', from: 'r_pay', to: 'r_blog' });
  b = mergeMoves(b, { agentId: 'a', from: 'r_pay', to: 'r_blog' });
  assert.deepEqual(b, [{ agentId: 'a', from: 'lobby', to: 'r_blog' }, { agentId: 'b', from: 'r_pay', to: 'r_blog' }]);
  b = mergeMoves(b, { agentId: 'a', from: 'r_blog', to: 'lobby' });
  assert.deepEqual(b, [{ agentId: 'b', from: 'r_pay', to: 'r_blog' }], '처음 방으로 돌아오면 묶음에서 빠진다');
  assert.deepEqual(mergeMoves([], { agentId: 'x', from: 'lobby', to: 'lobby' }), []);
  const before = [{ agentId: 'a', from: 'lobby', to: 'r_pay' }];
  mergeMoves(before, { agentId: 'a', from: 'r_pay', to: 'r_blog' });
  assert.equal(before[0].to, 'r_pay', '원본 묶음은 바꾸지 않는다');
});

test('이동 되돌리기: 처음 방으로, 그사이 지운 방이면 로비로', () => {
  assert.deepEqual(undoMoves([{ agentId: 'a', from: 'r_pay', to: 'r_blog' }, { agentId: 'b', from: 'r_old', to: 'r_pay' }, { agentId: 'c', from: 'lobby', to: 'r_pay' }], ROOMS),
    [{ id: 'a', roomId: 'r_pay' }, { id: 'b', roomId: LOBBY_ID }, { id: 'c', roomId: LOBBY_ID }]);
});

test('[규칙 보기]: 가장 최근에 규칙 있는 방으로 간 이동의 방, 없으면 null', () => {
  assert.equal(rulesRoomOf([{ agentId: 'a', from: 'lobby', to: 'r_pay' }, { agentId: 'b', from: 'lobby', to: 'r_blog' }], ROOMS), 'r_pay');
  assert.equal(rulesRoomOf([{ agentId: 'b', from: 'r_pay', to: 'lobby' }], ROOMS), null);
  assert.equal(rulesRoomOf([{ agentId: 'b', from: 'lobby', to: 'r_old' }], ROOMS), null, '지운 방은 규칙 없음');
});

test('이동 토스트 문구: 한 명은 옮기기 전 기준 미리보기, 여럿은 목록, 해고된 동료는 뺀다', () => {
  const agents = new Map([['a', { id: 'a', name: '라이터', roomId: 'r_pay' }], ['b', { id: 'b', name: 'dev1', roomId: 'r_blog' }]]);
  withLang('ko', () => {
    assert.equal(moveToastText([{ agentId: 'a', from: 'lobby', to: 'r_pay' }], agents, ROOMS), '라이터 → 결제 모듈 · 다음 의뢰부터 결제 모듈 규칙을 따라요');
    assert.equal(moveToastText([{ agentId: 'b', from: 'lobby', to: 'r_blog' }], agents, ROOMS), 'dev1 → 블로그팀 · 다음 의뢰부터 방 규칙 없이 일해요 (규칙 변화 없음)');
    assert.equal(moveToastText([{ agentId: 'a', from: 'lobby', to: 'r_pay' }, { agentId: 'b', from: 'r_pay', to: 'r_blog' }], agents, ROOMS), '2명을 옮겼어요: 라이터 → 결제 모듈, dev1 → 블로그팀');
    assert.equal(moveToastText([{ agentId: 'a', from: 'lobby', to: 'r_pay' }, { agentId: 'gone', from: 'lobby', to: 'r_pay' }], agents, ROOMS), '라이터 → 결제 모듈 · 다음 의뢰부터 결제 모듈 규칙을 따라요');
  });
  withLang('en', () => assert.equal(moveToastText([{ agentId: 'a', from: 'r_pay', to: 'lobby' }], agents, ROOMS), '라이터 → Lobby · Works without room rules from the next task'));
});
