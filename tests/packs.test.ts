import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPack as loadPackOf, resolveActivePack, skinCss, PRIMITIVES, BUTTON_SLOTS } from '../server/packs.js';
import type { LoadResult, Pack, Scene, QuestBoard, PackUi, RoomUi, Frame } from '../server/packs.js';
import { JOB_PRESETS, resolveHero } from '../server/jobs.js';
import { MONSTER_KEYS } from '../server/describe.js';
import { ALL_CUES } from '../server/hook-events.js';

// 테스트는 읽은 팩을 바로 들여다본다: null·선택 항목 검사 없이 읽도록 타입만 넓힌다 (값은 그대로)
type TestScene = Scene & { questBoard: QuestBoard; byLang: Record<string, Scene & { questBoard: QuestBoard }> };
type TestPack = Pack & { scene: TestScene; ui: PackUi & { panel: Frame; buttons: Record<string, Frame>; logo: { url: string }; room: RoomUi } };
const loadPack = (dir: string, id: string) => loadPackOf(dir, id) as Omit<LoadResult, 'pack'> & { pack: TestPack };

const PACKS = resolve(import.meta.dirname, '..', '..', 'packs');
const silent = { warn() {} };

test('기본 팩 quest-guild가 경고 없이 계약 v1을 통과한다', async () => {
  const r = loadPack(PACKS, 'quest-guild');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  const p = r.pack;
  // 모든 캐릭터에 모든 포즈·초상화·이름이 있고, 기본 직업마다 그 직업을 별칭으로 가진 추천 캐릭터가 하나씩 있다
  for (const [key, h] of Object.entries(p.heroes)) {
    for (const k of ['idle', 'attack', 'cast', 'hurt', 'cheer', 'sleep', 'portrait', 'strikeFx', 'summon']) assert.ok(p.sprites[h[k] as string], `heroes.${key}.${k}`);
    const name = h.name as Record<string, string>;
    assert.ok(name.ko && name.en, `heroes.${key}.name`);
  }
  for (const job of Object.keys(JOB_PRESETS)) assert.ok(resolveHero(p, job), `기본 직업 ${job}의 추천 캐릭터`);
  for (const key of MONSTER_KEYS) assert.ok(p.sprites[p.monsters[key]?.sprite as string], `monsters.${key}`);
  // 원본 manifest의 이벤트 이름·동작이 모두 알려진 것이다 (오타 검출)
  const raw = JSON.parse(await readFile(join(PACKS, 'quest-guild', 'manifest.json'), 'utf8'));
  for (const [name, def] of Object.entries(raw.events as Record<string, { do: string }[] | Record<string, { do: string }[]>>)) {
    assert.ok(ALL_CUES.includes(name), `알 수 없는 이벤트 ${name}`);
    for (const steps of Array.isArray(def) ? [def] : Object.values(def)) {
      for (const s of steps) assert.ok(PRIMITIVES.includes(s.do), `${name}: ${s.do}`);
    }
  }
  for (const slot of BUTTON_SLOTS) assert.ok(p.ui.buttons[slot], `ui.buttons.${slot}`);
  assert.ok(p.ui.panel && p.ui.topbar && p.ui.logo.url && p.scene.background);
  assert.match(p.sprites['fx.slash'].url, /^\/packs\/quest-guild\/sprites\/effects\/slash\.png$/);
  // 생각·정리 중에는 공격 대신 시전 포즈, 퇴근은 수면 포즈
  assert.equal(p.states.working.byAction.think.pose, 'cast');
  assert.equal(p.states.working.byAction.compact.pose, 'cast');
  assert.equal(p.states.offline.pose, 'sleep');
});

test('UI 스킨 CSS 변수를 만든다', () => {
  const css = skinCss(loadPack(PACKS, 'quest-guild').pack);
  assert.match(css, /--skin-panel: url\("\/packs\/quest-guild\/ui\/panel-frame\.png"\);/);
  assert.match(css, /--skin-btn-chip-on-slice: 18 16 fill;/);
  assert.match(css, /--skin-map: url\("\/packs\/quest-guild\/ui\/unfolded-map-bg\.png"\);/);
  assert.match(css, /--scene-ar: 1774 \/ 887;/);
  // 영문 화면에서는 간판이 영어인 배경과 그 크기·배치 기준을 쓴다
  const p = loadPack(PACKS, 'quest-guild').pack;
  assert.deepEqual(p.scene.byLang.en, { background: '/packs/quest-guild/ui/field-bg.en.png', size: [1774, 887], grassTop: 42, houseRight: 26, questBoard: p.scene.questBoard });
  assert.match(css, /:root\[lang="en"\] \{\s*--skin-bg: url\("\/packs\/quest-guild\/ui\/field-bg\.en\.png"\);\s*--scene-ar: 1774 \/ 887;/);
});

test('깨진 팩·없는 파일·팩 밖 경로를 걸러내고 기본 팩으로 돌아간다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-packs-'));
  await cp(join(PACKS, 'quest-guild'), join(dir, 'quest-guild'), { recursive: true });
  // 계약 버전이 다른 팩 → 사용 불가, 기본 팩으로 대체
  await cp(join(PACKS, 'quest-guild'), join(dir, 'broken'), { recursive: true });
  await writeFile(join(dir, 'broken', 'manifest.json'), JSON.stringify({ id: 'broken', contract: 99 }));
  assert.equal(loadPack(dir, 'broken').ok, false);
  assert.equal(resolveActivePack(dir, 'broken', silent)!.id, 'quest-guild');
  assert.equal(resolveActivePack(dir, '../etc', silent)!.id, 'quest-guild');

  // 일부만 잘못된 팩 → 해당 항목만 빼고 사용
  await cp(join(PACKS, 'quest-guild'), join(dir, 'partial'), { recursive: true });
  const m = JSON.parse(await readFile(join(dir, 'partial', 'manifest.json'), 'utf8'));
  m.id = 'partial';
  m.sprites['fx.slash'].src = 'missing.png';
  m.sprites['fx.hit'].src = '../quest-guild/sprites/effects/hit.png';
  m.events.PreCompact = [{ do: 'explode' }, { do: 'fx', sprite: 'fx.defeat', at: 'hero' }];
  m.events.NoSuchHook = [];
  // 추가 포즈는 선택: 없으면 경고 없이 null(엔진이 대기 포즈로 그림), 없는 스프라이트를 가리키면 경고
  for (const pose of ['cast', 'hurt', 'cheer', 'sleep', 'summon']) delete m.heroes.mage[pose];
  m.heroes.guardian.cheer = 'hero.nope';
  m.heroes.tinkerer.aliases = 'developer'; // 별칭은 문자열 배열이어야 한다
  m.events.Stop.noTask = [{ do: 'pose', pose: 'dance' }, { do: 'pose', pose: 'cheer' }];
  m.states.working.byAction.dreaming = { pose: 'cast' };
  m.states.working.byAction.read = { pose: 'moonwalk' };
  await writeFile(join(dir, 'partial', 'manifest.json'), JSON.stringify(m));
  const r = loadPack(dir, 'partial');
  assert.equal(r.ok, true);
  assert.equal(r.pack.sprites['fx.slash'], undefined);
  assert.equal(r.pack.sprites['fx.hit'], undefined);
  assert.equal(r.pack.heroes.scout.strikeFx, null);
  assert.deepEqual(r.pack.events.PreCompact.default.map((s) => s.do), ['fx']);
  assert.equal(r.pack.events.NoSuchHook, undefined);
  assert.equal(r.pack.heroes.mage.cast, null);
  assert.equal(r.pack.heroes.mage.summon, null);
  assert.ok(!r.warnings.some((w) => /heroes\.analyst\.(cast|hurt|cheer|sleep|summon)/.test(w)));
  assert.equal(r.pack.heroes.guardian.cheer, null);
  assert.ok(r.warnings.some((w) => w.includes('heroes.guardian.cheer')));
  assert.equal(r.pack.heroes.tinkerer.aliases, undefined);
  assert.ok(r.warnings.some((w) => w.includes('heroes.tinkerer.aliases')));
  assert.deepEqual(r.pack.events.Stop.noTask.map((s) => s.pose), ['cheer']);
  assert.equal(r.pack.states.working.byAction.dreaming, undefined);
  assert.ok(r.warnings.some((w) => w.includes('byAction.read.pose')));
  assert.ok(r.warnings.some((w) => w.includes('outside the pack folder')));
  assert.ok(r.warnings.some((w) => w.includes('file not found')));
});

// 2단계: 팩 ui.room (방 카드 테두리·방 명칭) — v4-work-plan 6.1
test('ui.room: 기본 팩 예시의 테두리·이름을 읽고 --skin-room 변수를 만든다', () => {
  const p = loadPack(PACKS, 'quest-guild').pack;
  assert.deepEqual(p.ui.room.frame, { url: '/packs/quest-guild/ui/panel-frame.png', slice: '80 fill', width: '14px' });
  assert.deepEqual(p.ui.room.names, { ko: { map: '길드 지도' }, en: { map: 'Guild Map' } }); // 기본 팩은 로비 이름을 바꾸지 않는다(문장 속 '로비'와 어긋나지 않게)
  const css = skinCss(p);
  assert.match(css, /--skin-room: url\("\/packs\/quest-guild\/ui\/panel-frame\.png"\);/);
  assert.match(css, /--skin-room-slice: 80 fill;/);
  assert.match(css, /--skin-room-width: 14px;/);
});

test('ui.room: 없으면 지금과 같고, 잘못된 항목만 빼고 경고한다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-packs-room-'));
  const make = async (id: string, room?: unknown) => {
    await cp(join(PACKS, 'quest-guild'), join(dir, id), { recursive: true });
    const m = JSON.parse(await readFile(join(dir, id, 'manifest.json'), 'utf8'));
    m.id = id;
    if (room === undefined) delete m.ui.room; else m.ui.room = room;
    await writeFile(join(dir, id, 'manifest.json'), JSON.stringify(m));
    return loadPack(dir, id);
  };
  // 없는 팩: ui.room 없음, CSS 변수 없음, 경고 없음
  const none = await make('noroom');
  assert.equal(none.ok, true);
  assert.equal(none.pack.ui.room, undefined);
  assert.doesNotMatch(skinCss(none.pack), /--skin-room/);
  assert.deepEqual(none.warnings, []);

  // 이름만 있는 팩: 테두리 변수 없음
  const namesOnly = await make('names', { names: { ko: { lobby: '  광장 ' } } });
  assert.deepEqual(namesOnly.pack.ui.room, { names: { ko: { lobby: '광장' } } });
  assert.doesNotMatch(skinCss(namesOnly.pack), /--skin-room/);

  // 잘못된 값들: 없는 파일, 모르는 키, 너무 긴 값, 줄바꿈·꺾쇠·중괄호, 잘못된 언어, 객체 아님
  const bad = await make('badroom', {
    frame: { src: 'ui/nope.png', slice: '10' },
    names: { ko: { map: '지'.repeat(21), lobby: '<b>홀</b>', room: '방' }, en: { map: 'Guild\nMap', lobby: 'Hall {x}' }, xx_YY: { map: 'A' }, ja: 'ロビー', es: { map: 'Mapa' } },
  });
  assert.equal(bad.ok, true);
  assert.deepEqual(bad.pack.ui.room, { names: { es: { map: 'Mapa' } } });
  for (const where of ['ui.room.frame', 'ui.room.names.ko.map', 'ui.room.names.ko.lobby', 'ui.room.names.ko.room', 'ui.room.names.en.map', 'ui.room.names.en.lobby', 'ui.room.names.xx_YY', 'ui.room.names.ja']) {
    assert.ok(bad.warnings.some((w) => w.includes(where)), `${where} 경고 없음: ${bad.warnings.join(' | ')}`);
  }
  // 모양이 틀리면 통째로 없음
  const wrong = await make('wrongroom', 'frame.png');
  assert.equal(wrong.pack.ui.room, undefined);
  assert.ok(wrong.warnings.some((w) => w.includes('ui.room')));
  const emptyNames = await make('emptyroom', { names: { ko: { map: ' ' } }, frame: 'x' });
  assert.equal(emptyNames.pack.ui.room, undefined);
});

test('scene.questBoard: 배경 속 게시판 그림과 자리(%)를 읽고, 잘못된 값은 경고하고 뺀다', async () => {
  const p = loadPack(PACKS, 'quest-guild').pack;
  assert.match(p.scene.questBoard.url, /^\/packs\/quest-guild\/ui\/quest-board\.png$/);
  assert.equal(p.scene.questBoard.rect.length, 4);
  assert.deepEqual(p.scene.byLang.en.questBoard, p.scene.questBoard, '언어별 배경은 적지 않으면 기본 게시판을 이어 쓴다');
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-packs-qb-'));
  const make = async (id: string, qb?: unknown) => {
    await cp(join(PACKS, 'quest-guild'), join(dir, id), { recursive: true });
    const m = JSON.parse(await readFile(join(dir, id, 'manifest.json'), 'utf8'));
    m.id = id;
    if (qb === undefined) delete m.scene.questBoard; else m.scene.questBoard = qb;
    await writeFile(join(dir, id, 'manifest.json'), JSON.stringify(m));
    return loadPack(dir, id);
  };
  const none = await make('noqb');
  assert.equal(none.pack.scene.questBoard, undefined);
  assert.deepEqual(none.warnings, []);
  for (const bad of [{ src: 'ui/quest-board.png', rect: [1, 2, 3] }, { src: 'ui/quest-board.png', rect: [1, 2, 3, 101] }, { src: 'ui/quest-board.png' }, 'x']) {
    const r = await make('badqb', bad);
    assert.equal(r.ok, true);
    assert.equal(r.pack.scene.questBoard, undefined);
    assert.equal(r.warnings.length, 1, JSON.stringify(bad));
  }
  const missing = await make('missingqb', { src: 'ui/nope.png', rect: [1, 2, 3, 4] });
  assert.equal(missing.pack.scene.questBoard, undefined);
  assert.equal(missing.warnings.length, 1);
});
