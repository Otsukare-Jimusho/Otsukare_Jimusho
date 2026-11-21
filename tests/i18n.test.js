import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { t, tx, loc, m, clip, CLIP_MAX, setLang, getLang, normalizeLang, dictKeys, LANGS } from '../public/i18n.js';
import { JOB_PRESETS } from '../server/jobs.js';

const root = resolve(import.meta.dirname, '..');
// 한 줄에 한 파일씩 (여러 사람이 동시에 추가해도 병합 충돌이 나지 않게)
const SOURCES = [
  'public/agents-md.js',
  'public/app.js',
  'public/bg-jobs-ui.js',
  'public/index.html',
  'public/map.js',
  'public/map-templates.js',
  'public/room-filter.js',
  'public/pack-engine.js',
  'public/room-ui.js',
  'public/bundle-ui.js',
  'server/describe.js',
  'server/index.js',
  'server/instructions-overlay.js',
  'server/jobs.js',
  'server/lock-guard.js',
  'server/packs.js',
  'server/recorded-prompt.js',
  'server/rooms.js',
  'server/worktree.js',
];
// 코드에서 `접두사.${값}`처럼 이어 붙여 쓰는 키 묶음
const DYNAMIC = ['class.', 'room.ex.', 'room.lockPreset.', 'room.importDropped.', 'room.importIssue.', 'mergeFail.', 'status.', 'prompt.', 'stopFail.', 'sessionEnd.', 'elicit.'];

test('모든 언어의 사전 키가 같고 빈 문장이 없다', () => {
  const ko = dictKeys('ko').sort();
  for (const lang of LANGS) {
    assert.deepEqual(dictKeys(lang).sort(), ko, `${lang} 사전 키가 ko와 다름`);
    for (const k of dictKeys(lang)) assert.ok(t(k, {}, lang).trim(), `${lang}.${k} 비어 있음`);
  }
  // 같은 키는 두 언어에서 같은 치환자를 써야 한다
  const params = (s) => [...s.matchAll(/\{(\w+)[},]/g)].map((x) => x[1]).sort();
  for (const k of ko) {
    const raw = (lang) => t(k, new Proxy({}, { has: () => false }), lang);
    assert.deepEqual([...new Set(params(raw('en')))], [...new Set(params(raw('ko')))], `${k} 치환자 불일치`);
  }
});

test('코드가 쓰는 키는 사전에 있고, 사전의 키는 코드가 쓴다', async () => {
  const code = (await Promise.all(SOURCES.map((f) => readFile(resolve(root, f), 'utf8')))).join('\n');
  const keys = new Set(dictKeys('en'));
  const used = new Set([...code.matchAll(/(?:\b[mtT]\(|data-i18n(?:-\w+)?=|request\()\s*['"`]([a-z]+\.[A-Za-z_]+)['"`]/g)].map((x) => x[1]));
  for (const k of code.matchAll(/['"]((?:result|req)\.[A-Za-z]+)['"]/g)) used.add(k[1]);
  for (const k of used) assert.ok(keys.has(k), `사전에 없는 키: ${k}`);
  for (const k of keys) {
    if (DYNAMIC.some((p) => k.startsWith(p))) continue;
    assert.ok(used.has(k) || code.includes(`'${k}'`), `쓰지 않는 키: ${k}`);
  }
  for (const cls of Object.keys(JOB_PRESETS)) assert.ok(keys.has(`class.${cls}`) && keys.has(`prompt.${cls}`), `직업 ${cls} 번역 누락`);
});

test('번역: 치환, 중첩 메시지, 복수형, 예전 문자열, 팩 값', () => {
  const before = getLang();
  try {
    setLang('en');
    assert.equal(tx(m('log.hired', { name: 'Bo', cls: m('class.writer') })), 'Hired a new teammate: Bo (Writer)!');
    assert.equal(tx(m('log.hired', { name: '보', cls: m('class.writer') }), 'ko'), '새 동료 보(라이터)을(를) 고용했어요!');
    assert.equal(t('task.tools', { count: 1 }), '1 tool call');
    assert.equal(t('task.tools', { count: 3 }), '3 tool calls');
    assert.equal(tx('예전 로그 문장'), '예전 로그 문장');
    assert.equal(tx(null), '');
    assert.equal(loc({ ko: '조사 슬라임', en: 'Investigation Slime' }), 'Investigation Slime');
    assert.equal(loc({ ko: '조사 슬라임' }), '조사 슬라임');
    assert.equal(loc('Slime'), 'Slime');
    assert.equal(normalizeLang('ko-KR'), 'ko');
    assert.equal(normalizeLang('en_US'.replace('_', '-')), 'en');
    assert.equal(normalizeLang('fr'), null);
    assert.equal(setLang('fr'), 'en', '모르는 언어는 무시');
  } finally { setLang(before); }
});

test('줄인 글(clip): 평소에는 줄여서, 원문 보기에서는 전부 보여 준다', () => {
  assert.equal(clip('짧은 글', 10), '짧은 글', '짧으면 그냥 문자열');
  const long = '첫 줄 '.repeat(30) + '\n둘째 줄';
  const v = clip(long, 20);
  assert.equal(tx(v).length, 20);
  assert.ok(tx(v).endsWith('…'));
  assert.equal(tx(v, 'ko', true), long.trim(), '원문은 줄바꿈까지 그대로');
  // 메시지 안에 들어 있어도 full이 전달된다
  const msg = m('log.says', { name: '보', text: v });
  assert.equal(tx(msg, 'ko'), `보: ${tx(v)}`);
  assert.equal(tx(msg, 'ko', true), `보: ${long.trim()}`);
  assert.ok(tx(clip('가'.repeat(CLIP_MAX + 50), 10), 'ko', true).length <= CLIP_MAX, '원문도 상한까지만 남긴다');
});
