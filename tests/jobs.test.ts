import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { normalizeJob, jobLabel, jobPrompt, jobMonster, resolveHero, migrateAgent } from '../server/jobs.js';
import { loadPack } from '../server/packs.js';
import { t, tx } from '../public/i18n.js';

const pack = loadPack(resolve(import.meta.dirname, '..', '..', 'packs'), 'quest-guild').pack;

test('직업: 기본 직업과 사용자 직업을 정규화한다', () => {
  assert.deepEqual(normalizeJob({ preset: 'writer' }), { preset: 'writer' });
  assert.equal(normalizeJob({ preset: 'wizard' }), null);
  assert.deepEqual(normalizeJob({ name: '  번역가 ', prompt: ' 자연스럽게 옮겨 ' }), { name: '번역가', prompt: '자연스럽게 옮겨' });
  assert.equal(normalizeJob({ name: '   ', prompt: '이름 없음' }), null);
  assert.equal(normalizeJob(null), null);
  assert.equal((normalizeJob({ name: 'x'.repeat(50) }) as { name: string }).name.length, 20);
});

test('직업: 이름·지시·기본 몬스터', () => {
  assert.equal(tx(jobLabel({ preset: 'writer' }), 'en'), 'Writer');
  assert.equal(jobLabel({ name: '번역가', prompt: '' }), '번역가');
  assert.equal(jobPrompt({ preset: 'developer' }, t), t('prompt.developer'));
  assert.equal(jobPrompt({ name: 'QA', prompt: '테스트를 꼼꼼히' }, t), '테스트를 꼼꼼히');
  // 지시를 비우면 직업 이름으로 기본 지시를 만든다
  assert.match(jobPrompt({ name: 'QA', prompt: '' }, (k, p) => t(k, p, 'en')), /party's QA\./);
  assert.equal(jobMonster({ preset: 'writer' }), 'documentation');
  assert.equal(jobMonster({ name: 'QA', prompt: '' }), null);
  // 팩이 있으면 사용자 직업도 팩의 첫 몬스터로 첫 과업을 시작한다
  const pack = { monsters: { slime: {}, documentation: {} } };
  assert.equal(jobMonster({ name: 'QA', prompt: '' }, pack), 'slime');
  assert.equal(jobMonster({ preset: 'writer' }, pack), 'documentation');
  assert.equal(jobMonster({ preset: 'developer' }, pack), 'slime');
});

test('캐릭터: 팩 키 또는 별칭으로 찾는다', () => {
  assert.equal(resolveHero(pack, 'mage'), 'mage');
  assert.equal(resolveHero(pack, 'analyst'), 'mage'); // 예전 직업 id
  assert.equal(resolveHero(pack, 'nobody'), null);
  assert.equal(resolveHero(null, 'mage'), null);
});

test('예전 데이터(cls 하나)는 기본 직업 + 별칭 캐릭터로 옮긴다', () => {
  const a = migrateAgent({ id: '1', name: 'Bo', cls: 'writer', role: '' }, pack);
  assert.deepEqual(a.job, { preset: 'writer' });
  assert.equal(a.hero, 'guardian');
  assert.ok(!('cls' in a));
  // 이미 새 형식이면 그대로 둔다 (직업과 캐릭터가 서로 달라도 됨)
  const b = migrateAgent({ id: '2', name: 'Al', job: { name: '번역가', prompt: '' }, hero: 'mage' }, pack);
  assert.deepEqual(b.job, { name: '번역가', prompt: '' });
  assert.equal(b.hero, 'mage');
  // 알 수 없는 직업은 개발자, 팩에 없는 캐릭터는 키를 남겨 둔다 (팩을 바꾸면 다시 보일 수 있게)
  const c = migrateAgent({ id: '3', name: 'Cy', cls: 'pirate' }, pack);
  assert.deepEqual(c.job, { preset: 'developer' });
  assert.equal(c.hero, 'pirate');
});
