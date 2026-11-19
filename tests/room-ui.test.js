import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang } from '../public/i18n.js';
import { validateName, validateRules } from '../server/rooms.js';
import {
  liveRooms, roomName, roomOfAgent, checkName, checkRules, normalizeRules, applySummary, summaryText,
  chipModel, promptViewModel, savedPromptOf, blankAt, RULES_MAX,
} from '../public/room-ui.js';

const ROOMS = [
  { id: 'r_b', name: '블로그팀', rules: '', rulesRev: 0, order: 2, deletedAt: null },
  { id: 'lobby', name: null, order: 0 },
  { id: 'r_pay', name: '결제 모듈', rules: '테스트 먼저', rulesRev: 3, prevRules: '예전', order: 1, deletedAt: null },
  { id: 'r_old', name: '옛 방', rules: 'x', rulesRev: 1, order: 3, deletedAt: 123 },
];
const withLang = (lang, fn) => { const before = getLang(); try { setLang(lang); fn(); } finally { setLang(before); } };

test('살아 있는 방: 로비 먼저, order 순, 삭제된 방 제외. rooms가 없으면 로비만', () => {
  assert.deepEqual(liveRooms(ROOMS).map((r) => r.id), ['lobby', 'r_pay', 'r_b']);
  assert.deepEqual(liveRooms(undefined).map((r) => r.id), ['lobby']);
  assert.deepEqual(liveRooms([{ id: 'r_x', name: 'x', order: 1 }]).map((r) => r.id), ['lobby', 'r_x']);
});

test('방 이름: 로비 null은 언어별 기본 이름, 이름을 바꾼 로비는 그 이름', () => {
  withLang('ko', () => assert.equal(roomName({ id: 'lobby', name: null }), '로비'));
  withLang('en', () => assert.equal(roomName({ id: 'lobby', name: null }), 'Lobby'));
  assert.equal(roomName({ id: 'lobby', name: '대기실' }), '대기실');
  assert.equal(roomName(ROOMS[2]), '결제 모듈');
});

test('동료의 방: 없거나·없는 방·삭제된 방이면 로비 (server/rooms.js roomIdOf와 같은 규칙)', () => {
  assert.equal(roomOfAgent({ roomId: 'r_pay' }, ROOMS).id, 'r_pay');
  assert.equal(roomOfAgent({}, ROOMS).id, 'lobby');
  assert.equal(roomOfAgent({ roomId: 'nope' }, ROOMS).id, 'lobby');
  assert.equal(roomOfAgent({ roomId: 'r_old' }, ROOMS).id, 'lobby');
  assert.equal(roomOfAgent({ roomId: 'r_pay' }, []).id, 'lobby', '서버가 아직 rooms를 안 보냄');
});

test('화면 검사는 서버 검사와 결과가 같다 (이름·규칙)', () => {
  const names = ['', '  ', '결제 모듈', 'a#b', 'a\nb', '가'.repeat(20), '가'.repeat(21), '👨‍👩‍👧'.repeat(20), '👨‍👩‍👧'.repeat(21)];
  for (const n of names) assert.equal(checkName(n), validateName(n).error?.k ?? null, JSON.stringify(n));
  const rules = ['', '보고는 결론 먼저', 'a'.repeat(RULES_MAX), 'a'.repeat(RULES_MAX + 1), '[오츠카레 사무소 · 방 규칙]\nx', '  === Room rules start ===', 'ok\r\n[Otsukare Jimusho · x]'];
  for (const r of rules) assert.equal(checkRules(r), validateRules(r).error?.k ?? null, JSON.stringify(r).slice(0, 40));
  assert.equal(normalizeRules('  a\r\nb  '), validateRules('  a\r\nb  ').rules);
});

test('저장 후 안내: 일하는 동료와 퇴근한 동료로 나누고, 0명이면 따로 안내한다', () => {
  const agents = [
    { roomId: 'r_pay', status: 'idle' }, { roomId: 'r_pay', status: 'working' }, { roomId: 'r_pay', status: 'offline' },
    { roomId: 'r_b', status: 'idle' }, { status: 'idle' },
  ];
  assert.deepEqual(applySummary('r_pay', agents), { total: 3, active: 2, off: 1 });
  assert.deepEqual(applySummary('lobby', agents), { total: 1, active: 1, off: 0 });
  withLang('ko', () => {
    assert.equal(summaryText('save', 'r_pay', agents), '저장했어요. 동료 3명에게 적용돼요(일하는 2명은 다음에 시작하는 의뢰부터, 퇴근한 1명은 다음 출근부터).');
    assert.equal(summaryText('save', 'r_b', [{ roomId: 'r_b', status: 'working' }, { roomId: 'r_b', status: 'idle' }]), '저장했어요. 동료 2명에게 적용돼요(일하는 2명은 다음에 시작하는 의뢰부터).');
    assert.equal(summaryText('save', 'r_x', agents), '저장했어요. 이 방에 아직 동료가 없어요.');
    assert.equal(summaryText('revert', 'r_x', agents, 5), '직전 버전으로 되돌렸어요(v5). 이 방에 아직 동료가 없어요.');
  });
});

test('파티 칩: 방 이름, 로비 표시, 새 규칙 대기와 규칙 해제 대기를 구분', () => {
  withLang('ko', () => {
    assert.deepEqual(chipModel({ roomId: 'r_pay', rulesPending: true }, ROOMS), { lobby: false, name: '결제 모듈', pending: 'rules' });
    assert.deepEqual(chipModel({ roomId: 'lobby', rulesPending: true }, ROOMS), { lobby: true, name: '로비', pending: 'release' }, '로비로 옮김');
    assert.deepEqual(chipModel({ roomId: 'r_b', rulesPending: true }, ROOMS), { lobby: false, name: '블로그팀', pending: 'release' }, '방 규칙을 비움');
    assert.deepEqual(chipModel({ roomId: 'r_old' }, ROOMS), { lobby: true, name: '로비', pending: null });
    // 1.5: ↻는 rulesPending || promptPending. 둘 다면 방 규칙 쪽
    assert.equal(chipModel({ roomId: 'r_pay', promptPending: true }, ROOMS).pending, 'prompt');
    assert.equal(chipModel({ roomId: 'r_pay', rulesPending: true, promptPending: true }, ROOMS).pending, 'rules');
    assert.equal(chipModel({ roomId: 'r_pay', promptPending: false }, ROOMS).pending, null);
    assert.equal(chipModel({ roomId: 'r_pay', promptPending: true, promptState: 'current' }, ROOMS).pending, 'promptRevert', '되돌림 대기');
  });
});

test('받는 지시 보기 1.5: 바뀐 지시 대기·적용·다음 출근·되돌림, 새 대화로 출근 버튼', () => {
  const old = { job: { preset: 'developer' }, role: '🍊' };
  const now = { job: { preset: 'developer' }, role: '🍋' };
  const rec = { parts: old, text: '기록된 지시 🍊', at: 1 };
  const base = { ...now, recordedPrompt: rec, promptState: 'stale', roomId: 'lobby' };
  // 출근 중 + 대기 → "다음 의뢰부터 덧붙여 줘요", 새 대화 버튼 대신 "퇴근한 뒤"
  const p = promptViewModel({ ...base, status: 'idle', promptPending: true, promptInjected: null }, ROOMS);
  assert.deepEqual([p.job.change, p.job.fresh], ['pending', 'online']);
  // 적용됨: promptInjected.parts가 지금 저장값과 같음 (키 순서 무관) → 덧붙인 본문 표시
  const inj = { parts: { role: '🍋', job: { preset: 'developer' } }, text: '## 직업\n…\n## 추가 지시\n🍋' };
  const a = promptViewModel({ ...base, status: 'working', promptPending: false, promptInjected: inj }, ROOMS);
  assert.deepEqual([a.job.change, a.job.injectedText, a.job.text, a.job.fresh], ['applied', inj.text, '기록된 지시 🍊', 'online']);
  // 퇴근 중: 예전 주입(🍉)은 지금 값과 다름 → 다음 출근 때, 그리고 [새 대화로 출근]
  const off = promptViewModel({ ...base, status: 'offline', promptPending: false, promptInjected: { parts: { ...now, role: '🍉' }, text: 'x' } }, ROOMS);
  assert.deepEqual([off.job.change, off.job.fresh], ['nextShift', 'button']);
  // 퇴근 중에는 promptInjected를 보지 않는다(PM 결정): 지금 값과 같은 주입이 남아 있어도 nextShift
  const offApplied = promptViewModel({ ...base, status: 'offline', promptPending: false, promptInjected: inj }, ROOMS);
  assert.deepEqual([offApplied.job.change, offApplied.job.fresh, offApplied.job.injectedText], ['nextShift', 'button', undefined]);
  // 되돌림: current인데 예전 주입이 남아 있어 대기 → 'revert', 버튼 없음
  const cur = { ...old, recordedPrompt: rec, promptState: 'current' };
  const rv = promptViewModel({ ...cur, status: 'idle', promptPending: true, promptInjected: inj }, ROOMS);
  assert.deepEqual([rv.job.change, rv.job.fresh], ['revert', null]);
  // 퇴근 중에 되돌림 → 다음 출근 때 알린다. 주입이 없으면 안내 없음
  assert.equal(promptViewModel({ ...cur, status: 'offline', promptPending: false, promptInjected: inj }, ROOMS).job.change, 'nextShiftRevert');
  assert.equal(promptViewModel({ ...cur, status: 'offline', promptPending: false, promptInjected: null }, ROOMS).job.change, null);
  assert.equal(promptViewModel({ ...cur, status: 'idle', promptPending: false, promptInjected: null }, ROOMS).job.change, null);
  // unknown: 주입 안내 없음, 퇴근 중이면 버튼, 출근 중이면 안내
  assert.deepEqual(((j) => [j.change, j.fresh])(promptViewModel({ ...now, promptState: 'unknown', status: 'offline' }, ROOMS).job), [null, 'button']);
  assert.deepEqual(((j) => [j.change, j.fresh])(promptViewModel({ ...now, promptState: 'unknown', status: 'booting' }, ROOMS).job), [null, 'online']);
  // 새 필드가 아직 없는 서버(dev4 머지 전)에서도 깨지지 않는다
  assert.deepEqual(((j) => [j.change, j.fresh])(promptViewModel({ ...base, status: 'idle' }, ROOMS).job), [null, 'online']);
});

test('받는 지시 보기: current / stale / unknown(S4), 받은 규칙, 대기 중인 새 규칙·해제', () => {
  const rec = { parts: {}, text: '기록된 지시', at: 1 };
  const cur = promptViewModel({ recordedPrompt: rec, promptState: 'current', injected: { roomId: 'r_pay', rulesRev: 3, text: '블록 v3' }, roomId: 'r_pay' }, ROOMS);
  assert.deepEqual(cur, { job: { state: 'current', text: '기록된 지시', change: null, fresh: null }, room: { text: '블록 v3', rev: 3 }, pending: null });
  const stale = promptViewModel({ recordedPrompt: rec, promptState: 'stale', roomId: 'r_pay', rulesPending: true, injected: { roomId: 'r_pay', rulesRev: 2, text: 'v2' } }, ROOMS);
  assert.equal(stale.job.state, 'stale');
  assert.deepEqual(stale.pending, { kind: 'rules', name: '결제 모듈', rev: 3, rules: '테스트 먼저' });
  // S4: 기록이 없으면 unknown이고, 지금 저장된 값을 보여 준다
  withLang('ko', () => {
    const agent = { job: { preset: 'developer' }, role: '테스트를 꼭 돌려 줘.', promptState: 'unknown', recordedPrompt: null, injected: null };
    const unk = promptViewModel(agent, ROOMS);
    assert.equal(unk.job.state, 'unknown');
    assert.ok(unk.job.text.endsWith('\n테스트를 꼭 돌려 줘.') && unk.job.text.startsWith('당신은 이 파티의 개발자입니다'));
    assert.equal(unk.room, null);
    assert.equal(promptViewModel({ promptState: 'current' }, ROOMS).job.state, 'unknown', '기록이 없으면 추측하지 않는다');
  });
  // 로비로 옮겼거나 규칙을 비운 경우 → 해제 대기
  const rel = promptViewModel({ roomId: 'lobby', rulesPending: true, injected: { roomId: 'r_pay', rulesRev: 3, text: 'v3' } }, ROOMS);
  assert.deepEqual(rel.pending, { kind: 'release' });
});

test('저장된 직업·추가 지시: 사용자 직업, 빈 지시는 prompt.custom', () => {
  withLang('ko', () => {
    assert.equal(savedPromptOf({ job: { name: '번역가', prompt: '번역합니다.' }, role: '' }), '번역합니다.');
    assert.equal(savedPromptOf({ job: { name: '번역가', prompt: '' }, role: '짧게' }).split('\n').length, 2);
  });
});

test('빈칸 찾기: 예시 칩의 ___가 남았는지', () => {
  assert.equal(blankAt('보고는 결론 먼저'), -1);
  assert.equal(blankAt('___ 는 하지 말아 주세요.'), 0);
  assert.equal(blankAt('a\n배포는 ___ 전에'), 6);
  assert.equal(blankAt(null), -1);
});
