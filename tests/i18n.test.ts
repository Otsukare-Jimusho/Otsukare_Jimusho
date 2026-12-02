import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { t, tx, loc, m, clip, CLIP_MAX, setLang, getLang, normalizeLang, dictKeys, LANGS, setOverrides } from '../public/i18n.js';
import { JOB_PRESETS } from '../server/jobs.js';

// 소스 글을 읽는다: dist/tests에서 두 단계 위 = 저장소 루트 (dist는 tsc가 다시 쓴 코드라 모양이 다르다)
const root = resolve(import.meta.dirname, '..', '..');
// .js → .ts 변환 중: 목록의 .js가 .ts로 바뀌었으면 그 파일을 읽는다 (목록은 .js 이름 그대로 둔다)
const src = (f: string) => { const ts = f.replace(/\.js$/, '.ts'); return resolve(root, ts !== f && existsSync(resolve(root, ts)) ? ts : f); };
// 한 줄에 한 파일씩 (여러 사람이 동시에 추가해도 병합 충돌이 나지 않게)
const SOURCES = [
  'public/agents-md.js',
  'public/alerts.js',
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
// 있으면 읽는 파일 (없으면 건너뛴다). 한 줄에 한 파일씩
const OPTIONAL_SOURCES = [
  'server/sanitize-paste.js',
  'server/summon-args.js',
];
const readOptional = (f: string) => readFile(src(f), 'utf8').catch((e) => ((e as NodeJS.ErrnoException).code === 'ENOENT' ? '' : Promise.reject(e)));
// 코드에서 `접두사.${값}`처럼 이어 붙여 쓰는 키 묶음
const DYNAMIC = ['class.', 'room.ex.', 'room.lockPreset.', 'room.importDropped.', 'room.importIssue.', 'mergeFail.', 'status.', 'prompt.', 'stopFail.', 'sessionEnd.', 'elicit.'];

test('모든 언어의 사전 키가 같고 빈 문장이 없다', () => {
  const ko = dictKeys('ko').sort();
  for (const lang of LANGS) {
    assert.deepEqual(dictKeys(lang).sort(), ko, `${lang} 사전 키가 ko와 다름`);
    for (const k of dictKeys(lang)) assert.ok(t(k, {}, lang).trim(), `${lang}.${k} 비어 있음`);
  }
  // 같은 키는 두 언어에서 같은 치환자를 써야 한다
  const params = (s: string) => [...s.matchAll(/\{(\w+)[},]/g)].map((x) => x[1]).sort();
  for (const k of ko) {
    const raw = (lang: string) => t(k, new Proxy({}, { has: () => false }), lang);
    assert.deepEqual([...new Set(params(raw('en')))], [...new Set(params(raw('ko')))], `${k} 치환자 불일치`);
  }
});

test('코드가 쓰는 키는 사전에 있고, 사전의 키는 코드가 쓴다', async () => {
  const code = [
    ...(await Promise.all(SOURCES.map((f) => readFile(src(f), 'utf8')))),
    ...(await Promise.all(OPTIONAL_SOURCES.map(readOptional))),
  ].join('\n');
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

test('3장 용어: 영어 개인 의뢰·과업은 Order/Task — Quest라는 말을 쓰지 않는다', () => {
  // console.noPack은 폴더 이름(packs/quest-guild)
  const allow = (k: string) => k === 'console.noPack';
  const left = dictKeys('en').filter((k) => !allow(k) && /\bquests?\b/i.test(t(k, new Proxy({}, { has: () => false }), 'en')));
  assert.deepEqual(left, [], `영어 개인 의뢰 문구에 Quest가 남음: ${left.join(', ')}`);
  assert.equal(t('tabs.order', {}, 'en'), 'Order');
  assert.equal(t('result.confirm', {}, 'en'), 'Confirm results · complete task (+5 XP)');
  // 개인 의뢰 패널·결과 제목에는 📜를 쓰지 않는다 (qa3 A-1)
  for (const lang of LANGS) for (const k of ['order.title', 'result.title']) assert.ok(!t(k, {}, lang).includes('📜'), `${lang}.${k}`);
});

test('Q3 제거(11.14, AC14): 지운 map.order*·log.roomOrder 키가 남아 있지 않고 지도에 방에 의뢰가 없다', async () => {
  for (const lang of LANGS) assert.deepEqual(dictKeys(lang).filter((k) => k.startsWith('map.order') || k === 'log.roomOrder'), [], lang);
  const map = await readFile(src('public/map.js'), 'utf8');
  const html = await readFile(resolve(root, 'public/index.html'), 'utf8');
  assert.doesNotMatch(map, /\broomOrderPlan\b|\borderRoom\b|map-order|onRoomOrderAccepted/, 'reorderRooms(방 순서)는 남는다');
  assert.doesNotMatch(html, /map-order/);
});

test('번역: 치환, 중첩 메시지, 복수형, 예전 문자열, 팩 값', () => {
  const before = getLang();
  try {
    setLang('en');
    assert.equal(tx(m('log.hired', { name: 'Bo', cls: m('class.writer') })), 'Hired a new teammate: Bo (Writer)!');
    assert.equal(tx(m('log.hired', { name: '보', cls: m('class.writer') }), 'ko'), '새 동료 보(라이터)을(를) 고용했어요!');
    assert.equal(t('task.tools', { count: 1 }), '1 tool call');
    assert.equal(t('task.tools', { count: 3 }), '3 tool calls');
    // 복수형 안의 치환자 (other {{count} …}) — 원문 '{count, plural, …}'이 그대로 보이면 안 된다 (V-07)
    setOverrides({ en: { 'test.plural': '{count, plural, one {{count} item needs you} other {{count} items need you}}' } });
    try {
      assert.equal(t('test.plural', { count: 1 }), '1 item needs you');
      assert.equal(t('test.plural', { count: 4 }), '4 items need you');
    } finally { setOverrides({}); }
    for (const k of dictKeys('en')) {
      for (const count of [1, 4]) assert.doesNotMatch(t(k, { count }), /plural,/, `${k} count=${count}`);
    }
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
