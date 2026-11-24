import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang } from '../public/i18n.js';
import { validateName, validateRules } from '../server/rooms.js';
import {
  liveRooms, roomName, roomOfAgent, checkName, checkRules, normalizeRules, applySummary, summaryText,
  chipModel, promptViewModel, savedPromptOf, blankAt, RULES_MAX,
  OFFICE_ID, officeAsRoom, historyModel, historyText, folderSuggestions, folderFill, folderLabel, hasTemplateNamed,
} from '../public/room-ui.js';

const ROOMS = [
  { id: 'r_b', name: '블로그팀', rules: '', rulesRev: 0, order: 2, deletedAt: null },
  { id: 'lobby', name: null, order: 0 },
  { id: 'r_pay', name: '결제 모듈', rules: '테스트 먼저', rulesRev: 3, prevRules: '예전', order: 1, deletedAt: null },
  { id: 'r_old', name: '옛 방', rules: 'x', rulesRev: 1, order: 3, deletedAt: 123 },
];
const withLang = (lang: string, fn: () => void) => { const before = getLang(); try { setLang(lang); fn(); } finally { setLang(before); } };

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
    assert.deepEqual(chipModel({ roomId: 'r_pay', rulesPending: true }, ROOMS), { lobby: false, name: '결제 모듈', pending: 'rules', pendings: ['rules'], locked: 0 });
    assert.deepEqual(chipModel({ roomId: 'lobby', rulesPending: true }, ROOMS), { lobby: true, name: '로비', pending: 'release', pendings: ['release'], locked: 0 }, '로비로 옮김');
    assert.deepEqual(chipModel({ roomId: 'r_b', rulesPending: true }, ROOMS), { lobby: false, name: '블로그팀', pending: 'release', pendings: ['release'], locked: 0 }, '방 규칙을 비움');
    assert.deepEqual(chipModel({ roomId: 'r_old' }, ROOMS), { lobby: true, name: '로비', pending: null, pendings: [], locked: 0 });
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
  assert.deepEqual(cur, { job: { state: 'current', text: '기록된 지시', change: null, fresh: null }, room: { text: '블록 v3', rev: 3 }, pending: null, office: { shown: false, injected: null, pending: null }, locks: { list: [], count: 0, pending: false } });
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

// ───────── 2단계 (업무 계획 6장) ─────────
const OFFICE = { rules: '과일 이름이 나오면 맨 앞에 🍎', rulesRev: 2, prevRules: '예전', history: [] };

test('파티 칩 2단계: ↻는 rulesPending || promptPending || officePending, 문구는 방 → 지시 → 사무소 순, 툴팁은 전부', () => {
  assert.deepEqual(chipModel({ roomId: 'lobby', officePending: true }, ROOMS, OFFICE).pendings, ['office']);
  assert.equal(chipModel({ roomId: 'lobby', officePending: true }, ROOMS, null).pending, 'officeRelease', '사무소 규칙을 지움 → 해제 대기');
  assert.equal(chipModel({ roomId: 'lobby', officePending: true }, ROOMS, { ...OFFICE, rules: '' }).pending, 'officeRelease');
  const all = chipModel({ roomId: 'r_pay', rulesPending: true, promptPending: true, officePending: true }, ROOMS, OFFICE);
  assert.deepEqual([all.pending, all.pendings], ['rules', ['rules', 'prompt', 'office']]);
  assert.equal(chipModel({ roomId: 'r_pay', promptPending: true, officePending: true }, ROOMS, OFFICE).pending, 'prompt');
  assert.deepEqual(chipModel({ roomId: 'r_pay', officePending: false }, ROOMS, OFFICE).pendings, [], '서버가 false면 사무소 규칙이 있어도 대기 아님');
});

test('받는 지시 보기 2단계: 사무소 규칙 절 — 들어간 본문·대기·해제, 설정 안 한 사용자는 절 없음', () => {
  assert.deepEqual(promptViewModel({ roomId: 'lobby' }, ROOMS).office, { shown: false, injected: null, pending: null });
  const inj = promptViewModel({ roomId: 'lobby', officeInjected: { rulesRev: 2, text: '블록 v2' }, officePending: false }, ROOMS, { office: OFFICE });
  assert.deepEqual(inj.office, { shown: true, injected: { text: '블록 v2', rev: 2 }, pending: null });
  const wait = promptViewModel({ roomId: 'r_pay', officeInjected: null, officePending: true }, ROOMS, { office: OFFICE });
  assert.deepEqual(wait.office, { shown: true, injected: null, pending: { kind: 'rules', rev: 2, rules: OFFICE.rules } });
  const rel = promptViewModel({ roomId: 'r_pay', officeInjected: { rulesRev: 2, text: 'v2' }, officePending: true }, ROOMS, { office: null });
  assert.deepEqual(rel.office, { shown: true, injected: { text: 'v2', rev: 2 }, pending: { kind: 'release' } });
  // 규칙은 있지만 아직 대화에 안 들어감 → 절은 보이고 "들어간 규칙 없음"
  assert.deepEqual(promptViewModel({ roomId: 'lobby' }, ROOMS, { office: OFFICE }).office, { shown: true, injected: null, pending: null });
});

test('사무소 규칙 저장 안내는 로비 포함 모든 동료, 이력 버전 되돌리기 문구', () => {
  const agents = [{ roomId: 'r_pay', status: 'idle' }, { status: 'offline' }, { roomId: 'r_b', status: 'working' }];
  assert.deepEqual(applySummary(OFFICE_ID, agents), { total: 3, active: 2, off: 1 });
  withLang('ko', () => {
    assert.equal(summaryText('save', OFFICE_ID, []), '저장했어요. 아직 동료가 없어요.');
    assert.equal(summaryText('revertRev', 'r_x', [], 4, 1), 'v1 본문으로 되돌렸어요(지금 v4). 이 방에 아직 동료가 없어요.');
  });
  assert.deepEqual(officeAsRoom(null), { id: OFFICE_ID, name: null, rules: '', rulesRev: 0, prevRules: null, history: [] });
  assert.equal(officeAsRoom(OFFICE).rulesRev, 2);
});

test('사무소 규칙 머리말·구분선처럼 보이는 줄은 화면에서 먼저 막는다', () => {
  for (const r of ['=== 사무소 규칙 시작 ===', '  === Office rules end ===', '=== Office rules start ===', '[오츠카레 사무소 · 사무소 규칙 v2]']) {
    assert.equal(checkRules(`ok\n${r}`), 'room.err.rulesFake', r);
    assert.equal(checkRules(`ok\n${r}`), validateRules(`ok\n${r}`).error?.k ?? null, `서버와 같음: ${r}`);
  }
  assert.equal(checkRules('사무소 규칙은 짧게'), null);
});

test('변경 이력: 최신이 위, 규칙 항목은 지금 본문과 다를 때만 되돌리기, 문구', () => {
  const room = { id: 'r_pay', rules: 'v3 본문', rulesRev: 3, history: [
    { at: 1, kind: 'created' },
    { at: 2, kind: 'rules', rev: 1, rules: 'v1 본문' },
    { at: 3, kind: 'rules', rev: 2, rules: 'v3 본문' }, // 지금과 같은 본문이면 되돌릴 필요 없음
    { at: 4, kind: 'name', before: '결제', after: '결제 모듈' },
    { at: 5, kind: 'rules', rev: 3, rules: 'v3 본문' },
    { at: 6, kind: 'cwd', before: null, after: 'C:\\work\\pay' },
    { at: 6, kind: 'rules', rev: 9 }, // 본문 없는 항목은 되돌릴 수 없다
    null, { at: 7 },
  ] };
  const list = historyModel(room.history, room);
  assert.deepEqual(list.map((e) => e.kind), ['rules', 'cwd', 'rules', 'name', 'rules', 'rules', 'created'], '같은 시각이면 나중 항목이 위');
  assert.deepEqual(list.filter((e) => e.kind === 'rules').map((e) => [e.rev, e.canRevert, e.current]), [[9, false, false], [3, false, true], [2, false, false], [1, true, false]]);
  assert.deepEqual(historyModel(undefined, room), []);
  withLang('ko', () => {
    assert.equal(historyText(list[1]), '기본 폴더 없음 → C:\\work\\pay');
    assert.equal(historyText({ kind: 'name', before: null, after: '대기실' }, { lobby: true }), "이름 '로비' → '대기실'");
    assert.equal(historyText({ kind: 'rules', rev: 4, rules: '' }), '규칙을 비웠어요 (v4)');
    assert.equal(historyText({ kind: 'rules', rev: 4, rules: 'x' }), '규칙 v4');
  });
});

test('고용 창 폴더 추천: 방 기본 폴더 먼저, 동료 폴더(worktree면 원래 저장소), 중복 없이 최대 3개', () => {
  const rooms = [...ROOMS.slice(0, 2), { ...ROOMS[2], defaultCwd: 'C:\\work\\pay' }, { ...ROOMS[3], defaultCwd: 'C:\\old' }];
  const agents = [
    { roomId: 'r_pay', cwd: 'C:\\work\\pay\\' }, // 방 기본 폴더와 같음 (끝 \)
    { roomId: 'r_pay', cwd: 'C:\\wt\\a', worktree: { repo: 'C:\\work\\api', path: 'C:\\wt\\a' } },
    { roomId: 'r_pay', cwd: 'C:\\work\\web' }, { roomId: 'r_pay', cwd: 'C:\\work\\docs' },
    { roomId: 'r_b', cwd: 'C:\\blog' },
  ];
  assert.deepEqual(folderSuggestions('r_pay', rooms, agents), [
    { path: 'C:\\work\\pay', room: true }, { path: 'C:\\work\\api', room: false }, { path: 'C:\\work\\web', room: false },
  ]);
  assert.deepEqual(folderSuggestions('r_b', rooms, agents).map((s) => s.path), ['C:\\blog'], '기본 폴더가 없는 방');
  assert.deepEqual(folderSuggestions('r_old', rooms, []), [], '지운 방의 기본 폴더는 추천하지 않는다');
  // N-2: 지운 방·없는 방에 남은 동료는 로비 동료로 추천한다 (roomOfAgent 기준, 서버 roomIdOf와 같음)
  const left = [{ roomId: 'r_old', cwd: 'C:\\left' }, { roomId: 'nope', cwd: 'C:\\ghost' }, { cwd: 'C:\\lobby' }];
  assert.deepEqual(folderSuggestions('lobby', rooms, left).map((s) => s.path), ['C:\\left', 'C:\\ghost', 'C:\\lobby']);
  assert.deepEqual(folderSuggestions('r_old', rooms, left), [], '지운 방 쪽에는 안 나온다');
  assert.equal(folderLabel('C:\\work\\pay\\'), 'pay');
  assert.equal(folderLabel('/home/me/blog'), 'blog');
});

test('템플릿 저장 판정 (N-3): 그 이름이 목록에 있는지 — 앞뒤 공백·대소문자 무시, 빈 이름은 아님', () => {
  const list = [{ id: 't_1', name: 'Blog Team' }, { id: 't_2', name: '결제' }];
  assert.equal(hasTemplateNamed(list, 'blog team'), true);
  assert.equal(hasTemplateNamed(list, '  결제 '), true);
  assert.equal(hasTemplateNamed(list, 'Blog'), false);
  assert.equal(hasTemplateNamed(list, ''), false);
  assert.equal(hasTemplateNamed(undefined, 'x'), false);
});

test('고용 창 폴더 채우기: 비었거나 직전 추천값(또는 서버 기본값)일 때만, 사용자가 쓴 값은 덮지 않는다', () => {
  const fb = 'C:\\home';
  assert.equal(folderFill({ value: '', auto: null, fallback: fb, target: 'C:\\pay' }), 'C:\\pay');
  assert.equal(folderFill({ value: fb, auto: null, fallback: fb, target: 'C:\\pay' }), 'C:\\pay', '창을 열 때 채운 서버 기본값');
  assert.equal(folderFill({ value: 'C:\\pay', auto: 'C:\\pay', fallback: fb, target: 'C:\\blog' }), 'C:\\blog', '직전 추천값 → 새 방 기본 폴더');
  assert.equal(folderFill({ value: 'C:\\pay', auto: 'C:\\pay', fallback: fb, target: null }), fb, '기본 폴더 없는 방 → 서버 기본값으로');
  assert.equal(folderFill({ value: 'D:\\mine', auto: 'C:\\pay', fallback: fb, target: 'C:\\blog' }), null, '사용자가 쓴 값');
  assert.equal(folderFill({ value: '', auto: null, fallback: undefined, target: null }), '');
});
