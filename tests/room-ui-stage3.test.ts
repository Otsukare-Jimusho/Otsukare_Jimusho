// 방 화면 3단계 (업무 계획 7장): 잠금 · 규칙 묶음 · 합계 한도 · 칩 🔒 · 받는 지시 보기 잠금 절 — public/room-ui.js 순수 함수
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang } from '../public/i18n.js';
import * as rooms from '../server/rooms.js';
import {
  LOCK_PRESETS, LOCK_RULES_MAX, LOCK_HOOK_LAYER, editNeedsShell, parseLockRules, normalizeLocks, sameLocks, lockCount, checkLocks, lockLabels,
  attachedBundles, effectiveLength, bundleUsers, moveItem, exportFileName, roomTotals, maxTotal, totalMaxOf, TOTAL_MAX,
  chipModel, promptViewModel, historyText, locksSummaryText,
} from '../public/room-ui.js';
import type { Locks } from '../public/room-ui.js';

const withLang = (lang: string, fn: () => void) => { const before = getLang(); try { setLang(lang); fn(); } finally { setLang(before); } };
const ROOMS = [
  { id: 'lobby', name: null, order: 0 },
  { id: 'r_a', name: '블로그팀', rules: '존댓말', rulesRev: 2, bundleIds: ['b_1', 'b_2'], order: 1 },
  { id: 'r_b', name: '결제', rules: '', rulesRev: 1, bundleIds: ['b_2'], locks: { presets: ['noEdit'], rules: [] }, order: 2 },
  { id: 'r_old', name: '옛 방', rules: 'x', bundleIds: ['b_1'], deletedAt: 1, order: 3 },
];
const BUNDLES = [{ id: 'b_1', name: '커밋', rules: '커밋은 한국어로', rev: 1 }, { id: 'b_2', name: '보고', rules: '결론 먼저', rev: 3 }];

test('잠금 프리셋은 서버 LOCK_PRESETS와 같다 (dev2 머지 뒤 비교)', (t) => {
  assert.deepEqual(Object.keys(LOCK_PRESETS), ['noEdit', 'noShell', 'noWeb', 'noSpawn']);
  assert.deepEqual(LOCK_PRESETS.noEdit, ['Edit', 'Write', 'NotebookEdit']);
  assert.deepEqual(LOCK_PRESETS.noShell, ['Bash', 'PowerShell', 'Monitor'], 'hook 겹이 전체 이름으로 맞추므로 Monitor를 명시');
  if (!rooms.LOCK_PRESETS) return t.skip('server/rooms.js에 아직 LOCK_PRESETS가 없다');
  assert.deepEqual(LOCK_PRESETS, rooms.LOCK_PRESETS);
});

test('잠금 입력 정리·비교·개수: 프리셋은 정해진 순서, 규칙은 앞뒤 공백·빈 줄·중복 제거', () => {
  assert.deepEqual(parseLockRules('  Bash(git push *)\r\n\n Read(./.env) \n'), ['Bash(git push *)', 'Read(./.env)']);
  assert.deepEqual(normalizeLocks({ presets: ['noWeb', 'noEdit'], rules: ['A', ' A ', 'B'] }), { presets: ['noEdit', 'noWeb'], rules: ['A', 'B'] });
  assert.deepEqual(normalizeLocks(undefined), { presets: [], rules: [] });
  assert.equal(sameLocks(undefined, { presets: [], rules: [] }), true, '잠금 없음 = 키 없음');
  assert.equal(sameLocks({ presets: ['noWeb', 'noEdit'] }, { presets: ['noEdit', 'noWeb'], rules: [] }), true);
  assert.equal(sameLocks({ presets: ['noEdit'] }, { presets: ['noShell'] }), false);
  assert.equal(lockCount({ presets: ['noEdit', 'noShell'], rules: ['X'] }), 3);
});

test('잠금 검사: 프리셋 키 · 30줄 · 200자 · Tool / Tool(…) 모양 (서버 validateLocks와 같은 결과)', (t) => {
  const ok = [{ presets: ['noEdit'], rules: [] }, { presets: [], rules: ['Bash(git push *)', 'mcp__github__create_issue', 'Read(./.env)', 'WebFetch(domain:example.com)'] }];
  const bad: [Locks, string][] = [
    [{ presets: ['nope'], rules: [] }, 'room.locksErrPreset'],
    [{ presets: [], rules: Array.from({ length: LOCK_RULES_MAX + 1 }, (_, i) => `T${i}`) }, 'room.locksErrTooMany'],
    [{ presets: [], rules: [`Bash(${'a'.repeat(200)})`] }, 'room.locksErrTooLong'],
    [{ presets: [], rules: ['git push'] }, 'room.locksErrShape'],
    [{ presets: [], rules: ['Bash('] }, 'room.locksErrShape'],
    [{ presets: [], rules: ['1Bash'] }, 'room.locksErrShape'],
  ];
  for (const l of ok) assert.equal(checkLocks(l), null, JSON.stringify(l));
  for (const [l, k] of bad) assert.equal(checkLocks(l)?.k, k, JSON.stringify(l).slice(0, 60));
  assert.equal(checkLocks({ presets: [], rules: ['git push'] })?.line, 'git push', '어느 줄인지 알려 준다');
  if (typeof rooms.validateLocks !== 'function') return t.skip('server/rooms.js에 아직 validateLocks가 없다');
  for (const l of ok) assert.ok(!rooms.validateLocks(l).error, `서버도 통과: ${JSON.stringify(l)}`);
  for (const [l] of bad) assert.ok(rooms.validateLocks(l).error, `서버도 거절: ${JSON.stringify(l).slice(0, 60)}`);
});

test('잠금 표시: 프리셋 도구가 모두 있으면 프리셋 이름 하나로, 나머지는 규칙 그대로', () => {
  assert.deepEqual(lockLabels(['Edit', 'Write', 'NotebookEdit', 'Agent', 'Bash(git push *)', 'Bash']),
    [{ preset: 'noEdit' }, { preset: 'noSpawn' }, { rule: 'Bash(git push *)' }, { rule: 'Bash' }]);
  assert.deepEqual(lockLabels(['Bash', 'PowerShell', 'Monitor']), [{ preset: 'noShell' }]);
  assert.deepEqual(lockLabels(['Bash', 'PowerShell']), [{ rule: 'Bash' }, { rule: 'PowerShell' }], 'Monitor가 빠지면 프리셋이 아니다 (PM 계약 변경 11-20)');
  assert.deepEqual(lockLabels(['Bash']), [{ rule: 'Bash' }], '반쪽 프리셋은 규칙으로');
  assert.deepEqual(lockLabels(undefined), []);
});

test('파티 칩 3단계: 🔒 개수, locksPending은 ↻ 대기 중 맨 뒤 (툴팁은 전부)', () => {
  withLang('ko', () => {
    const c = chipModel({ roomId: 'r_b', locks: ['Edit', 'Write', 'NotebookEdit'] }, ROOMS);
    assert.deepEqual([c.locked, c.pending, c.pendings], [1, null, []], '펼친 deny 3개가 아니라 화면 기준 1개(파일 수정 금지)');
    assert.equal(chipModel({ roomId: 'r_a', locks: ['Edit', 'Write', 'NotebookEdit', 'Bash(git push *)'] }, ROOMS).locked, 2, '방 locks가 아직 없으면 deny를 프리셋으로 묶어 센다');
    const p = chipModel({ roomId: 'r_b', locks: [], locksPending: true }, ROOMS);
    assert.deepEqual([p.locked, p.pending], [0, 'locksRelease'], '잠금을 다 풀었는데 출근 때 잠금이 남아 있음 → 해제 대기');
    assert.equal(chipModel({ roomId: 'r_b', locks: ['Agent'], locksPending: true }, ROOMS).pending, 'locks');
    assert.deepEqual(chipModel({ roomId: 'r_b', rulesPending: true, locksPending: true, locks: ['Agent'] }, ROOMS).pendings, ['release', 'locks']);
    assert.equal(chipModel({ roomId: 'r_b' }, ROOMS).locked, 0, '서버가 아직 locks를 안 보냄');
  });
});

test('받는 지시 보기 3단계: 잠금 절 — 지금 방 잠금과 대기, 없으면 절 없음', () => {
  assert.deepEqual(promptViewModel({ roomId: 'r_b', locks: ['Edit'], locksPending: true }, ROOMS).locks, { list: ['Edit'], count: 1, pending: true });
  assert.deepEqual(promptViewModel({ roomId: 'lobby' }, ROOMS).locks, { list: [], count: 0, pending: false });
});

test('파일 수정 금지만 걸면 명령 실행 금지도 권한다 (G3-I2)', () => {
  assert.equal(editNeedsShell({ presets: ['noEdit'] }), true);
  assert.equal(editNeedsShell({ presets: ['noEdit', 'noShell'] }), false);
  assert.equal(editNeedsShell({ presets: ['noShell'] }), false);
  assert.equal(editNeedsShell(undefined), false);
});

test('잠금 저장 안내: hook 겹 유무에 따라 문구가 다르다 (G3-0 ③ PASS → 기본은 hook 겹 있음)', () => {
  assert.equal(LOCK_HOOK_LAYER, true);
  const agents = [{ roomId: 'r_b', status: 'idle' }, { roomId: 'r_b', status: 'offline' }];
  withLang('ko', () => {
    assert.equal(locksSummaryText('r_b', agents, false), '잠금을 저장했어요. 일하는 1명은 다음 출근부터 걸려요. 퇴근한 1명은 다음 출근부터 걸려요.');
    assert.equal(locksSummaryText('r_b', agents, true), '잠금을 저장했어요. 일하는 1명은 다음 출근부터 확실히 걸려요(그 전까지는 앱이 막아요). 퇴근한 1명은 다음 출근부터 걸려요.');
    assert.equal(locksSummaryText('r_x', agents), '잠금을 저장했어요. 이 방에 아직 동료가 없어요.');
  });
});

test('묶음: 붙은 순서·없는 묶음 제외, 합친 길이, 쓰는 방(지운 방 제외), 순서 옮기기', () => {
  assert.deepEqual(attachedBundles(['b_2', 'gone', 'b_1'], BUNDLES).map((b) => b.id), ['b_2', 'b_1']);
  assert.equal(effectiveLength('존댓말', ['b_1'], BUNDLES), '존댓말\n\n### 커밋\n커밋은 한국어로'.length);
  assert.equal(effectiveLength('', ['b_1'], BUNDLES), '### 커밋\n커밋은 한국어로'.length, '방 규칙이 비면 묶음만');
  assert.equal(effectiveLength('  a  ', [], BUNDLES), 1);
  assert.deepEqual(bundleUsers('b_1', ROOMS).map((r) => r.id), ['r_a']);
  assert.deepEqual(bundleUsers('b_2', ROOMS).map((r) => r.id), ['r_a', 'r_b']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, -1), ['a', 'c', 'b']);
  assert.deepEqual(moveItem(['a', 'b'], 0, -1), ['a', 'b'], '끝에서는 그대로');
});

test('합계 한도: 사무소 규칙 + 방 규칙 + 묶음, 가장 긴 방, 저장 전 값으로 바꿔 보기', () => {
  const office = '사무소 규칙 열 글자다.'; // 13자
  const totals = roomTotals(ROOMS, BUNDLES, office);
  assert.deepEqual(totals.map((x) => x.room.id), ['lobby', 'r_a', 'r_b'], '지운 방 제외, 로비 포함');
  assert.equal(totals[0].total, office.length, '로비는 사무소 규칙만');
  assert.equal(totals[1].total, office.length + effectiveLength('존댓말', ['b_1', 'b_2'], BUNDLES));
  assert.equal(maxTotal(totals)?.room.id, 'r_a');
  assert.equal(maxTotal(totals, (x) => x.room.id === 'r_b')?.room.id, 'r_b');
  assert.equal(maxTotal([]), null);
  const over = roomTotals(ROOMS, BUNDLES, office, { bundle: { id: 'b_2', rules: 'x'.repeat(6000) } });
  assert.ok(over.find((x) => x.room.id === 'r_b')!.total > 6000, '저장 전 묶음 본문으로 계산');
  const ov = roomTotals(ROOMS, BUNDLES, '', { override: { roomId: 'r_a', rules: 'abc', bundleIds: [] } });
  assert.equal(ov.find((x) => x.room.id === 'r_a')!.total, 3, '저장 전 방 입력값으로 계산');
  assert.equal(totalMaxOf({ limits: { effectiveTotal: 4000 } }), 4000);
  assert.equal(totalMaxOf({}), TOTAL_MAX);
});

test('변경 이력 3단계 문구: 잠금 개수, 묶음 붙이기·고침·지움', () => {
  withLang('ko', () => {
    assert.equal(historyText({ kind: 'locks', before: undefined, after: { presets: ['noEdit'], rules: ['X'] } }), '잠금 0개 → 2개');
    assert.equal(historyText({ kind: 'bundle', op: 'attach', rev: 4, before: [], after: ['b_1', 'b_9'] }, { bundles: BUNDLES }), '묶음 (v4): 없음 → 커밋, ?');
    assert.equal(historyText({ kind: 'bundle', op: 'edit', rev: 5, name: '커밋' }), "묶음 '커밋'을(를) 고쳐 v5");
    assert.equal(historyText({ kind: 'bundle', op: 'delete', rev: 6, name: '보고' }), "묶음 '보고'을(를) 지워 v6");
  });
});

test('내보내기 파일 이름: AGENTS-<방>.md, 파일 이름에 못 쓰는 글자는 _', () => {
  assert.equal(exportFileName('블로그팀'), 'AGENTS-블로그팀.md');
  assert.equal(exportFileName('a/b:c*?'), 'AGENTS-a_b_c__.md');
  assert.equal(exportFileName(''), 'AGENTS-room.md');
});

test('잠금 저장 안내: hook 겹이 판단하지 않는 규칙만 바뀌면 "다음 출근부터", 섞이면 한 줄 더 (PM 결정, lock-guard 기준)', async (t) => {
  const { hookCovers, lockChangeKind } = await import('../public/room-ui.js');
  for (const r of ['Edit', 'mcp__github__create_issue', 'Bash(git push *)']) assert.equal(hookCovers(r), true, r);
  for (const r of ['Read(./.env)', 'WebFetch(domain:x.com)', 'Bash(git push)']) assert.equal(hookCovers(r), false, r);
  assert.equal(lockChangeKind(undefined, { presets: ['noEdit'] }), 'hook');
  assert.equal(lockChangeKind({ presets: ['noEdit'] }, { presets: ['noEdit'], rules: ['Read(./.env)'] }), 'nextShift', '프리셋은 그대로, Read만 더함');
  assert.equal(lockChangeKind({ rules: ['Read(./.env)'] }, {}), 'nextShift', '빼는 것도 같다');
  assert.equal(lockChangeKind({}, { presets: ['noWeb'], rules: ['Read(./.env)'] }), 'mixed');
  assert.equal(lockChangeKind({}, { rules: ['Bash(rm *)', 'Agent'] }), 'hook');
  const agents = [{ roomId: 'r_b', status: 'idle' }];
  withLang('ko', () => {
    assert.equal(locksSummaryText('r_b', agents, true, 'nextShift'), '잠금을 저장했어요. 일하는 1명은 다음 출근부터 걸려요.');
    assert.equal(locksSummaryText('r_b', agents, true, 'mixed'),
      '잠금을 저장했어요. 일하는 1명은 다음 출근부터 확실히 걸려요(그 전까지는 앱이 막아요). 단, Read(…)처럼 도구 이름·Bash(앞부분 *) 모양이 아닌 규칙은 다음 출근부터 걸려요.');
    assert.equal(locksSummaryText('r_b', [{ roomId: 'r_b', status: 'offline' }], true, 'mixed'), '잠금을 저장했어요. 퇴근한 1명은 다음 출근부터 걸려요.', '퇴근한 동료만이면 한 줄 안 붙임');
  });
  t.diagnostic('lock-guard.js의 matchLock과 같은 모양 기준');
});

test('불러오기 문제 문구 (F6-1): dev3 parseAgentsMd issues kind마다', async () => {
  const { importIssueText } = await import('../public/room-ui.js');
  const { parseAgentsMd } = await import('../public/agents-md.js');
  withLang('ko', () => {
    const parsed = parseAgentsMd('규칙\n=== 방 규칙 시작 ===\n\n## \n\n## a#b\nx\n\n## 빈 절\n');
    const texts = parsed.issues.map(importIssueText);
    assert.ok(texts.some((s) => s.startsWith('2번째 줄이 사무소 안내 머리말')), texts.join(' / '));
    assert.ok(texts.every((s) => !s.startsWith('room.')), '모든 kind에 문구가 있다');
    assert.equal(importIssueText({ kind: 'tooLong', length: 4100, max: 4000 }), '4,100자예요. 4,000자까지 쓸 수 있어요.');
    assert.equal(importIssueText({ kind: 'nope' }), 'nope', '모르는 kind는 그대로');
  });
});

test('불러오기 G3-F1: 묶음으로 고르지 않은 "## 절"은 규칙 칸에 되붙는다 (체크 0개·일부·전부·문제 절)', async () => {
  const { importedRulesText } = await import('../public/room-ui.js');
  const { parseAgentsMd, rulesWithBundles, exportAgentsMd: exportMd } = await import('../public/agents-md.js');
  const exportAgentsMd = exportMd as (o: object) => string; // agents-md.js가 아직 .js라 기본값에서 추론한 인자 타입이 좁다
  const md = '# 프로젝트\n공통 규칙\n\n## Build\nnpm run build\n\n## Test\nnpm test\n\n## 스타일\n들여쓰기 2칸';
  const p = parseAgentsMd(md);
  assert.equal(p.bundles.length, 3);
  const none = importedRulesText(p, [], rulesWithBundles);
  assert.equal(none, md, '체크 0개: 아무 절도 사라지지 않는다');
  assert.equal(importedRulesText(p, [1], rulesWithBundles), '# 프로젝트\n공통 규칙\n\n## Build\nnpm run build\n\n## 스타일\n들여쓰기 2칸', '일부: 고른 절만 빠지고 순서 유지');
  assert.equal(importedRulesText(p, [0, 1, 2], rulesWithBundles), '# 프로젝트\n공통 규칙', '전부: 방 규칙만');
  assert.equal(importedRulesText({ rules: '', bundles: [{ name: 'A', rules: 'a' }] }, ['0'], rulesWithBundles), '', '문자열 번호도 받는다');
  // 문제가 있어 고를 수 없는 절(빈 절·이름 문제)도 규칙 칸에 남는다
  const bad = parseAgentsMd('규칙\n\n## a#b\nx\n\n## 빈 절\n');
  assert.ok(bad.issues.some((x) => x.part === 'bundle'));
  assert.equal(importedRulesText(bad, [], rulesWithBundles), '규칙\n\n## a#b\nx\n\n## 빈 절');
  // 방 규칙에 "## " 줄이 있을 때 내보내기 → 불러오기(체크 0개) 왕복이 같다
  const room = { name: '블로그팀', rules: '존댓말로\n\n## 배포\n금요일엔 배포하지 않기\n\n## 리뷰\n둘 이상 승인', rulesRev: 3 };
  const back = parseAgentsMd(exportAgentsMd({ room, lang: 'ko', now: 0 }), { lang: 'ko' });
  assert.equal(importedRulesText(back, [], rulesWithBundles), room.rules);
  // 붙은 묶음과 함께 내보낸 파일: 묶음 절을 고르면 방 규칙만, 안 고르면 묶음 본문까지 규칙 칸에
  const back2 = parseAgentsMd(exportAgentsMd({ room: { name: 'x', rules: '본문' }, bundles: [{ name: '보안', rules: '비밀 금지' }], lang: 'ko' }), { lang: 'ko' });
  assert.equal(importedRulesText(back2, [0], rulesWithBundles), '본문');
  assert.equal(importedRulesText(back2, [], rulesWithBundles), '본문\n\n## 보안\n비밀 금지');
});
