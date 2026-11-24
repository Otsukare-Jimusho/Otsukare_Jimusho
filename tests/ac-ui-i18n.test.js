// qa3 AC14 — 새 문구는 모두 한·영 사전에 있다, 지운 `map.order*` 키가 남아 있지 않다 (qa3-ui-checklist I절, D-U1 Q8)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { QB } from '../public/i18n-qb.js';
import { t, setLang, hasKey, getLang } from '../public/i18n.js';

// 소스 글을 읽는다: dist/tests에서 두 단계 위 = 저장소 루트 (dist는 tsc가 다시 쓴 코드라 모양이 다르다)
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// .js → .ts 변환 중: .js가 .ts로 바뀌었으면 그 파일을 읽는다
const read = (p) => { const ts = p.replace(/\.js$/, '.ts'); return readFileSync(join(root, ts !== p && existsSync(join(root, ts)) ? ts : p), 'utf8'); };
const HANGUL = /[가-힣]/;
// ICU plural 안쪽 낱말({count, plural, one {item} …})을 빼고 바깥 자리 이름만 모은다
function slots(s) {
  const out = new Set(); let depth = 0, i = 0; s = String(s);
  while (i < s.length) {
    if (s[i] === '{') { if (depth === 0) { const m = /^\{(\w+)/.exec(s.slice(i)); if (m) out.add(m[1]); } depth++; }
    else if (s[i] === '}') depth--;
    i++;
  }
  return [...out].sort().join(',');
}
const REMOVED = ['map.orderRoom', 'map.orderTitle', 'map.orderWho', 'map.orderNobody', 'map.orderWillArrive', 'map.orderSkipped', 'map.orderWaking', 'map.orderSkipNote',
  'map.orderOnlineOnly', 'map.orderTextLabel', 'map.orderPlaceholder', 'map.orderSend', 'map.orderSending', 'map.orderEmpty', 'map.orderNoReply', 'map.orderDone', 'log.roomOrder'];

test('AC14-01 qb.* 키는 ko·en 양쪽에 있고 비어 있지 않다', () => {
  const ko = Object.keys(QB.ko), en = Object.keys(QB.en);
  assert.deepEqual(ko.filter((k) => !(k in QB.en)), [], 'en에 없는 키');
  assert.deepEqual(en.filter((k) => !(k in QB.ko)), [], 'ko에 없는 키');
  assert.deepEqual(ko.filter((k) => !String(QB.ko[k]).trim() || !String(QB.en[k]).trim()), [], '빈 값');
  for (const k of ko) assert.ok(k.startsWith('qb.'), `접두사 qb.* 아님: ${k}`);
});
test('AC14-02 en 값에 한글이 없다', () => {
  assert.deepEqual(Object.keys(QB.en).filter((k) => HANGUL.test(QB.en[k])), []);
});
test('AC14-03 같은 키의 자리 이름이 ko·en에서 같다 (plural 안쪽 제외)', () => {
  assert.deepEqual(Object.keys(QB.ko).filter((k) => slots(QB.ko[k]) !== slots(QB.en[k])).map((k) => `${k}: ${slots(QB.ko[k])} | ${slots(QB.en[k])}`), []);
});
test('AC14-04 화면 코드가 부르는 qb.* 키는 사전에 있다', () => {
  const files = readdirSync(join(root, 'public')).filter((f) => /\.(js|ts)$/.test(f) && f !== 'i18n-qb.ts').map((f) => `public/${f}`);
  const missing = [];
  for (const f of files) for (const m of read(f).matchAll(/['"`](qb\.[A-Za-z0-9_.]+[A-Za-z0-9_])['"`]/g)) if (!(m[1] in QB.ko)) missing.push(`${f}: ${m[1]}`);
  assert.deepEqual(missing, []);
});
test('AC14-05 3장 용어: en은 Board keeper(clerk 등 다른 말 없음)', () => {
  const en = Object.values(QB.en).join('\n');
  assert.ok(!/\bclerk\b/i.test(en), 'clerk');
  assert.ok(!/\badventurer/i.test(en), 'adventurer');
  assert.ok(!/모험가/.test(Object.values(QB.ko).join('\n')), 'ko 화면에 모험가');
});
test('AC14-06 영어 개인 의뢰 문구에 Quest가 남지 않는다 (3장: 개인 의뢰 Order · 과업 Task)', () => {
  const prev = getLang(); setLang('en');
  try {
    const keys = ['tabs.order', 'order.title', 'order.label', 'order.submit', 'order.accepted', 'result.confirm', 'result.title', 'quest.current', 'mon.task'];
    assert.deepEqual(keys.filter((k) => hasKey(k) && /\bquests?\b/i.test(t(k, { name: 'X', text: 'Y', monster: 'Z' }))), []);
  } finally { setLang(prev); }
  // en 사전 전체: qb.*(새 퀘스트)·Q3에서 지울 키·팩 폴더 이름(packs/quest-guild) 밖에는 quest가 없다
  const src = read('public/i18n.js');
  const en = src.slice(src.indexOf('\n  en: {'));
  const allow = new Set([...REMOVED, 'console.noPack']);
  const left = [...en.matchAll(/'([a-zA-Z][\w.]*)':\s*(['"`])((?:\\.|(?!\2).)*)\2/g)]
    .filter((m) => !m[1].startsWith('qb.') && !allow.has(m[1]) && /\bquests?\b/i.test(m[3])).map((m) => `${m[1]}: ${m[3]}`);
  assert.deepEqual(left, []);
});
const q3Done = !/map\.orderRoom/.test(read('public/map.js'));
test('AC14-07 지운 키(map.order* 16 + log.roomOrder)가 사전·코드에 없다 (Q3, D-U1 Q8)', { skip: !q3Done && 'Q3 제거 묶음 전(public/map.js가 아직 map.orderRoom을 씀)' }, () => {
  const dict = read('public/i18n.js') + read('public/i18n-qb.js');
  const code = ['public/map.js', 'public/app.js', 'server/index.js'].map(read).join('\n');
  assert.deepEqual(REMOVED.filter((k) => dict.includes(`'${k}'`)), [], '사전에 남은 키');
  assert.deepEqual(REMOVED.filter((k) => code.includes(k)), [], '코드에 남은 키');
});
