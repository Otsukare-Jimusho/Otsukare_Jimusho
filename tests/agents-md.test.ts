// AGENTS.md 내보내기·불러오기 순수 함수 (업무 계약 7.1·7.2, public/agents-md.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportAgentsMd, parseAgentsMd, rulesWithBundles, agentsMdFileName, dateOf, isFakeLine, effectiveLength,
  RULES_MAX, NAME_MAX, EFFECTIVE_MAX, type BundleDraft,
} from '../public/agents-md.js';
import * as rooms from '../server/rooms.js';

const NOW = new Date(2026, 10, 20, 15, 30); // 로컬 2026-11-20
const room = { name: '결제 모듈', rules: '보고는 결론 먼저.\n3줄 이내.', rulesRev: 4 };
const bundles = [{ name: '보안', rules: '비밀값은 로그에 남기지 않는다.' }, { name: '테스트', rules: '커밋 전 npm test.\n\n### 세부\n실패하면 멈춘다.' }];
const office = { rules: '과일 이름이 나오면 🍎', rulesRev: 2 };

test('exportAgentsMd: 머리 주석 + # 방 + 규칙 + ## 묶음 (+ 선택한 사무소 절), ko', () => {
  assert.equal(exportAgentsMd({ room, bundles, office, includeOffice: true, lang: 'ko', now: NOW }), [
    '<!-- 오츠카레 사무소에서 내보냄 · 방 규칙 v4 · 2026-11-20 -->',
    '# 결제 모듈',
    '보고는 결론 먼저.\n3줄 이내.',
    '## 보안',
    '비밀값은 로그에 남기지 않는다.',
    '## 테스트',
    '커밋 전 npm test.\n\n### 세부\n실패하면 멈춘다.',
    '## 사무소 규칙',
    '과일 이름이 나오면 🍎',
  ].join('\n\n') + '\n');
  const noOffice = exportAgentsMd({ room, bundles, office, includeOffice: false, lang: 'ko', now: NOW });
  assert.ok(!noOffice.includes('사무소 규칙\n'), 'includeOffice false면 사무소 절 없음');
  assert.ok(!exportAgentsMd({ room, office: null, includeOffice: true, lang: 'ko', now: NOW }).includes('## 사무소'), '사무소 규칙이 없으면 절 없음');
  const en = exportAgentsMd({ room, office, includeOffice: true, lang: 'en', now: NOW });
  assert.match(en, /^<!-- Exported from Otsukare Jimusho · Room rules v4 · 2026-11-20 -->\n/);
  assert.match(en, /\n## Office rules\n\n/);
  // 규칙이 비어도 머리는 남는다
  assert.equal(exportAgentsMd({ room: { name: 'A', rules: '', rulesRev: 0 }, lang: 'ko', now: NOW }), '<!-- 오츠카레 사무소에서 내보냄 · 방 규칙 v0 · 2026-11-20 -->\n\n# A\n');
});

test('왕복: 내보낸 파일을 불러오면 주석·제목·사무소 절이 빠지고 규칙·묶음이 그대로 (ko/en)', () => {
  for (const lang of ['ko', 'en']) {
    const md = exportAgentsMd({ room, bundles, office, includeOffice: true, lang, now: NOW });
    const p = parseAgentsMd(md);
    assert.equal(p.exported, true);
    assert.equal(p.rules, room.rules);
    assert.deepEqual(p.bundles, bundles);
    assert.deepEqual(p.dropped, ['comment', 'title', 'office']);
    assert.deepEqual(p.meta, { rev: 4, date: '2026-11-20', roomName: '결제 모듈' });
    assert.deepEqual(p.issues, []);
    // CRLF·BOM으로 저장돼도 같다
    assert.deepEqual(parseAgentsMd('﻿' + md.replace(/\n/g, '\r\n')).bundles, bundles);
  }
});

test('불러오기: 다른 언어로 내보낸 파일의 사무소 절도 버린다, 사무소 절은 마지막 것부터 끝까지', () => {
  const md = exportAgentsMd({ room, bundles, office: { rules: '## 사무소 안의 소제목\n내용', rulesRev: 1 }, includeOffice: true, lang: 'en', now: NOW });
  const p = parseAgentsMd(md, { lang: 'ko' });
  assert.deepEqual(p.bundles.map((b) => b.name), ['보안', '테스트']);
  assert.ok(!p.rules.includes('사무소') && !JSON.stringify(p.bundles).includes('사무소 안의'));
});

test('일반 AGENTS.md(내보낸 파일 아님): 아무것도 버리지 않고 ## 절은 묶음 후보, # 제목은 규칙에 남는다', () => {
  const md = '# Project\n<!-- keep me -->\nUse pnpm.\n\n## Build\nRun pnpm build.\n\n```md\n## not a heading\n```\n\n## Office rules\nnot dropped here\n';
  const p = parseAgentsMd(md);
  assert.equal(p.exported, false);
  assert.deepEqual(p.dropped, []);
  assert.equal(p.rules, '# Project\n<!-- keep me -->\nUse pnpm.');
  assert.deepEqual(p.bundles, [
    { name: 'Build', rules: 'Run pnpm build.\n\n```md\n## not a heading\n```' },
    { name: 'Office rules', rules: 'not dropped here' },
  ]);
  // 묶음으로 만들지 않으면 규칙 칸에 원래 모양으로 되붙인다
  assert.equal(rulesWithBundles(p.rules, p.bundles), md.trim());
  assert.equal(rulesWithBundles(p.rules, []), p.rules);
  // ## 없는 파일
  assert.deepEqual(parseAgentsMd('그냥 규칙\n두 줄').bundles, []);
  assert.equal(parseAgentsMd('').rules, '');
  assert.equal(parseAgentsMd(null).rules, '');
});

test('미리보기 issues: 가짜 머리말 줄·길이·묶음 이름', () => {
  const md = [
    '<!-- 오츠카레 사무소에서 내보냄 · 방 규칙 v1 · 2026-11-20 -->', '# A',
    '정상', '=== 방 규칙 끝 ===', '',
    '## 이름이 스무 글자를 훌쩍 넘는 아주 긴 묶음 이름입니다',
    '  [Otsukare Jimusho · Room rules · X · v9]',
    `## 긴 본문`, 'x'.repeat(RULES_MAX + 1),
  ].join('\n');
  const p = parseAgentsMd(md);
  assert.deepEqual(p.issues.map(({ part, index, kind, line }) => ({ part, index, kind, line })), [
    { part: 'rules', index: undefined, kind: 'fakeLine', line: 2 },
    { part: 'bundle', index: 0, kind: 'nameTooLong', line: undefined },
    { part: 'bundle', index: 0, kind: 'fakeLine', line: 1 },
    { part: 'bundle', index: 1, kind: 'tooLong', line: undefined },
  ]);
  assert.equal(p.issues[0].text, '=== 방 규칙 끝 ===');
  // 묶음을 모두 붙였을 때 합친 본문이 길면
  const long = parseAgentsMd(`a\n## b\n${'y'.repeat(3990)}\n## c\n${'z'.repeat(3990)}\n## d\n${'w'.repeat(3990)}`);
  assert.equal(long.issues.at(-1)?.kind, 'effectiveTooLong');
});

test('미리보기 issues: 본문 빈 "## 절"은 bundleEmpty', () => {
  const p = parseAgentsMd('규칙\n\n## 빈 절\n\n## 찬 절\n내용\n\n## 끝도 빈 절');
  assert.deepEqual(p.issues.map(({ index, kind }) => ({ index, kind })), [{ index: 0, kind: 'bundleEmpty' }, { index: 2, kind: 'bundleEmpty' }]);
  assert.deepEqual(parseAgentsMd('규칙\n## 찬 절\n내용').issues, []);
});

test('가짜 머리말 판정은 rooms.js validateRules와 같다', () => {
  const lines = [
    '[오츠카레 사무소 · 방 규칙 · A · v1]', '  [Otsukare Jimusho · x', '=== 방 규칙 시작 ===', '=== Room Rules end ===',
    '=== 사무소 규칙 끝 ===', '=== office rules start', '=== 직업·추가 지시 시작 ===', '=== Job and extra instructions',
    '[오츠카레 사무소] 아님', '== 방 규칙', '방 규칙 ===', '보통 줄', '## 사무소 규칙',
  ];
  for (const l of lines) assert.equal(isFakeLine(l), !!rooms.validateRules(l).error, l);
});

test('한도 상수는 rooms.js와 같다', () => {
  assert.equal(RULES_MAX, rooms.RULES_MAX);
  assert.equal(NAME_MAX, rooms.NAME_MAX);
  // dev2 3단계(rooms.js EFFECTIVE_TOTAL_MAX)가 머지되기 전 기반에서는 건너뛴다
  if ('EFFECTIVE_TOTAL_MAX' in rooms) assert.equal(EFFECTIVE_MAX, rooms.EFFECTIVE_TOTAL_MAX);
  else assert.equal(EFFECTIVE_MAX, 5000);
});

test('effectiveLength: 방 규칙 + "### 이름\\n본문"을 "\\n\\n"으로 (rooms.js combineRules와 같은 길이)', () => {
  assert.equal(effectiveLength('ab', [{ name: 'n', rules: 'cd' }]), 'ab\n\n### n\ncd'.length);
  assert.equal(effectiveLength('', []), 0);
  assert.equal(effectiveLength('', [{ name: 'n', rules: 'cd' }]), '### n\ncd'.length);
  if (typeof rooms.combineRules === 'function') {
    for (const [r, bs] of [['ab', [{ name: 'n', rules: 'cd' }, { name: '둘', rules: 'ef' }]], ['', [{ name: 'n', rules: 'cd' }]], ['ab', []]] as [string, BundleDraft[]][]) {
      assert.equal(effectiveLength(r, bs), rooms.combineRules(r, bs).length);
    }
  }
});

test('묶음 이름 issues는 rooms.js validateName 기준과 같다', () => {
  const names = ['보안', 'a#b', '가'.repeat(20), '가'.repeat(21), '👩‍💻'.repeat(20)];
  for (const name of names) {
    const p = parseAgentsMd(`x\n## ${name}\nbody`);
    const nameIssue = p.issues.some((i) => i.kind.startsWith('name'));
    assert.equal(nameIssue, !!rooms.validateName(name).error, name);
  }
});

test('파일 이름·날짜', () => {
  assert.equal(agentsMdFileName('결제 모듈'), 'AGENTS-결제 모듈.md');
  assert.equal(agentsMdFileName('a/b:c*?"<>|'), 'AGENTS-a_b_c______.md');
  assert.equal(agentsMdFileName('  ..  '), 'AGENTS-room.md');
  assert.equal(dateOf(NOW), '2026-11-20');
  assert.equal(dateOf(NOW.getTime()), '2026-11-20');
  assert.equal(dateOf('nope' as unknown as number), '', '잘못된 값(타입 밖 입력)');
});
