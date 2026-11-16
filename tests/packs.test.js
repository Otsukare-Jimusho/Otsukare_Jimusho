import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPack, resolveActivePack, skinCss, PRIMITIVES, BUTTON_SLOTS } from '../server/packs.js';
import { CLASSES } from '../server/classes.js';
import { MONSTER_KEYS } from '../server/describe.js';
import { ALL_CUES } from '../server/hook-events.js';

const PACKS = resolve(import.meta.dirname, '..', 'packs');
const silent = { warn() {} };

test('기본 팩 quest-guild가 경고 없이 계약 v1을 통과한다', async () => {
  const r = loadPack(PACKS, 'quest-guild');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  const p = r.pack;
  // 모든 직업과 몬스터 계약 키에 그림이 있다
  for (const cls of Object.keys(CLASSES)) {
    for (const k of ['idle', 'attack', 'portrait', 'strikeFx']) assert.ok(p.sprites[p.heroes[cls]?.[k]], `heroes.${cls}.${k}`);
  }
  for (const key of MONSTER_KEYS) assert.ok(p.sprites[p.monsters[key]?.sprite], `monsters.${key}`);
  // 원본 manifest의 이벤트 이름·동작이 모두 알려진 것이다 (오타 검출)
  const raw = JSON.parse(await readFile(join(PACKS, 'quest-guild', 'manifest.json'), 'utf8'));
  for (const [name, def] of Object.entries(raw.events)) {
    assert.ok(ALL_CUES.includes(name), `알 수 없는 이벤트 ${name}`);
    for (const steps of Array.isArray(def) ? [def] : Object.values(def)) {
      for (const s of steps) assert.ok(PRIMITIVES.includes(s.do), `${name}: ${s.do}`);
    }
  }
  for (const slot of BUTTON_SLOTS) assert.ok(p.ui.buttons[slot], `ui.buttons.${slot}`);
  assert.ok(p.ui.panel && p.ui.topbar && p.ui.logo.url && p.scene.background);
  assert.match(p.sprites['fx.slash'].url, /^\/packs\/quest-guild\/sprites\/effects\/slash\.png$/);
});

test('UI 스킨 CSS 변수를 만든다', () => {
  const css = skinCss(loadPack(PACKS, 'quest-guild').pack);
  assert.match(css, /--skin-panel: url\("\/packs\/quest-guild\/ui\/panel-frame\.png"\);/);
  assert.match(css, /--skin-btn-chip-on-slice: 18 16 fill;/);
  assert.match(css, /--scene-ar: 1774 \/ 887;/);
});

test('깨진 팩·없는 파일·팩 밖 경로를 걸러내고 기본 팩으로 돌아간다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-packs-'));
  await cp(join(PACKS, 'quest-guild'), join(dir, 'quest-guild'), { recursive: true });
  // 계약 버전이 다른 팩 → 사용 불가, 기본 팩으로 대체
  await cp(join(PACKS, 'quest-guild'), join(dir, 'broken'), { recursive: true });
  await writeFile(join(dir, 'broken', 'manifest.json'), JSON.stringify({ id: 'broken', contract: 99 }));
  assert.equal(loadPack(dir, 'broken').ok, false);
  assert.equal(resolveActivePack(dir, 'broken', silent).id, 'quest-guild');
  assert.equal(resolveActivePack(dir, '../etc', silent).id, 'quest-guild');

  // 일부만 잘못된 팩 → 해당 항목만 빼고 사용
  await cp(join(PACKS, 'quest-guild'), join(dir, 'partial'), { recursive: true });
  const m = JSON.parse(await readFile(join(dir, 'partial', 'manifest.json'), 'utf8'));
  m.id = 'partial';
  m.sprites['fx.slash'].src = 'missing.png';
  m.sprites['fx.hit'].src = '../quest-guild/sprites/effects/hit.png';
  m.events.PreCompact = [{ do: 'explode' }, { do: 'fx', sprite: 'fx.defeat', at: 'hero' }];
  m.events.NoSuchHook = [];
  await writeFile(join(dir, 'partial', 'manifest.json'), JSON.stringify(m));
  const r = loadPack(dir, 'partial');
  assert.equal(r.ok, true);
  assert.equal(r.pack.sprites['fx.slash'], undefined);
  assert.equal(r.pack.sprites['fx.hit'], undefined);
  assert.equal(r.pack.heroes.researcher.strikeFx, null);
  assert.deepEqual(r.pack.events.PreCompact.default.map((s) => s.do), ['fx']);
  assert.equal(r.pack.events.NoSuchHook, undefined);
  assert.ok(r.warnings.some((w) => w.includes('팩 폴더 밖')));
  assert.ok(r.warnings.some((w) => w.includes('파일 없음')));
});
