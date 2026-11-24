// 에셋 팩 로더. packs/<id>/manifest.json(계약 v1)을 읽어 검증하고, 파일 경로를 /packs/<id>/... URL로 바꾼다.
// 명세: packs/README.md
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { ALL_CUES } from './hook-events.js';
import { t } from '../public/i18n.js';

export const CONTRACT = 1;
export const DEFAULT_PACK = 'quest-guild';
// 팩이 조합할 수 있는 기본 동작과 움직임 프리셋 (public/pack-engine.js가 구현)
export const PRIMITIVES = ['fx', 'strike', 'projectile', 'react', 'monster', 'pose'];
export const MONSTER_OPS = ['spawn', 'despawn', 'swap'];
export const MOTIONS = ['none', 'pop', 'smoke', 'rise', 'shake', 'bob', 'bobFast', 'blink', 'dim'];
// 영웅 포즈: idle·attack은 필수, 나머지는 선택 (없으면 대기 포즈로 그린다). attackLoop는 대기·공격을 번갈아 보여 주는 지속 표현
export const HERO_POSES = ['idle', 'attack', 'cast', 'hurt', 'cheer', 'sleep'];
export const POSES = [...HERO_POSES, 'attackLoop'];
// states.working.byAction 키: 서버 describe.js의 행동 종류 + 기억 정리 중(compact)
export const ACTION_KINDS = ['think', 'read', 'search', 'write', 'run', 'delegate', 'ask', 'other', 'fail', 'skip', 'compact'];
export const STATES = ['offline', 'booting', 'idle', 'working', 'waiting'];
export const BUTTON_SLOTS = ['default', 'hover', 'primary', 'warn', 'danger', 'chip', 'chipOn', 'chipDanger', 'chipWarn'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// manifest.json은 팩 작성자가 쓴 외부 JSON이다. 항목마다 모양을 검사하며 읽으므로 객체 안의 값은 any로 둔다
type Json = Record<string, any>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export type Label = string | Record<string, string>;
export type Sprite = { url: string; size: [number, number]; origin: [number, number] | null; frames: number; fps: number; loop: boolean };
export type Frame = { url: string; slice: string; width: string };
export type Hero = { name: Label; portrait: string | null; strikeFx: string | null; summon: string | null; aliases?: string[] } & Record<string, unknown>;
export type Monster = { sprite: string | null; name: Label };
export type Step = Json & { do: string };
export type QuestBoard = { url: string; rect: number[] };
export type Scene = { background: string | null; size: number[]; grassTop: number; houseRight: number; questBoard?: QuestBoard; byLang?: Record<string, Scene> };
export type RoomUi = { frame?: Frame; names?: Record<string, Record<string, string>> };
export type PackUi = { panel?: Frame | null; topbar?: Frame | null; buttons?: Record<string, Frame | null>; map?: { url: string }; logo?: { url: string | null; alt: Label }; room?: RoomUi };
export type Pack = {
  id: string; name: Label; version: string; author: string; sampling: string;
  sprites: Record<string, Sprite>; heroes: Record<string, Hero>; monsters: Record<string, Monster>;
  states: Record<string, Json>; events: Record<string, Record<string, Step[]>>; scene: Scene | null; ui: PackUi;
};
export type LoadResult = { ok: true; errors: string[]; warnings: string[]; pack: Pack } | { ok: false; errors: string[]; warnings: string[]; pack: null };
// 다국어 표시 값: 문자열 또는 { ko: '…', en: '…' } (화면이 현재 언어로 고른다 → public/i18n.js loc)
const label = (v: unknown, fallback: unknown): Label => {
  if (isObj(v)) {
    const out = Object.fromEntries(Object.entries(v).filter(([, s]) => typeof s === 'string' && s)) as Record<string, string>;
    return Object.keys(out).length ? out : String(fallback);
  }
  return String(v || fallback);
};

export function listPacks(packsDir: string): string[] {
  if (!existsSync(packsDir)) return [];
  return readdirSync(packsDir).filter((id) => ID_RE.test(id) && existsSync(join(packsDir, id, 'manifest.json')));
}

// 팩 폴더 안의 상대 경로만 허용한다. 성공하면 공개 URL, 실패하면 null
function fileUrl(packsDir: string, id: string, src: unknown, problems: string[], where: string): string | null {
  if (typeof src !== 'string' || !src || src.startsWith('/') || src.includes('\\')) {
    problems.push(t('pack.badPath', { where, src }));
    return null;
  }
  const root = resolve(packsDir, id);
  const abs = resolve(root, src);
  if (!abs.startsWith(root + sep)) { problems.push(t('pack.outside', { where, src })); return null; }
  if (!existsSync(abs) || !statSync(abs).isFile()) { problems.push(t('pack.noFile', { where, src })); return null; }
  return `/packs/${id}/${src.split('/').map(encodeURIComponent).join('/')}`;
}

function checkSteps(steps: unknown, where: string, warnings: string[]): Step[] {
  if (!Array.isArray(steps)) { warnings.push(t('pack.stepsArray', { where })); return []; }
  return (steps as unknown[]).filter((s, i): s is Step => {
    if (!isObj(s) || !PRIMITIVES.includes(s.do)) { warnings.push(t('pack.unknownDo', { where: `${where}[${i}]`, value: (s as Json | null)?.do })); return false; }
    if (s.motion && !MOTIONS.includes(s.motion)) warnings.push(t('pack.unknownMotion', { where: `${where}[${i}]`, value: s.motion }));
    if (s.do === 'monster' && !MONSTER_OPS.includes(s.op)) { warnings.push(t('pack.unknownOp', { where: `${where}[${i}]`, value: s.op })); return false; }
    if (s.do === 'pose' && !HERO_POSES.includes(s.pose)) { warnings.push(t('pack.unknownPose', { where: `${where}[${i}]`, value: s.pose })); return false; }
    return true;
  });
}

// ui.room = { frame?: 9-slice(ui.panel과 같은 모양), names?: { <언어>: { map?, lobby? } } }
//  frame → 방 카드 테두리, names.map → 지도 제목·지도 버튼, names.lobby → 로비 기본 이름. 잘못된 항목만 빼고 경고
export const ROOM_NAME_KEYS: string[] = ['map', 'lobby'];
export const ROOM_TERM_MAX = 20; // 글자 (지도 버튼·방 카드 머리에 들어갈 길이)
const BAD_TERM = new RegExp(`[\r\n${String.fromCharCode(0x2028, 0x2029)}<>{}]`); // 줄바꿈(LS/PS 포함)·꺾쇠·중괄호
function parseRoom(r: unknown, frame: (f: unknown, where: string) => Frame | null, warnings: string[]): RoomUi | null {
  if (!isObj(r)) { warnings.push(t('pack.mustObject', { where: 'ui.room' })); return null; }
  const out: RoomUi = {};
  if (r.frame != null) {
    const f = isObj(r.frame) ? frame(r.frame, 'ui.room.frame') : (warnings.push(t('pack.mustObject', { where: 'ui.room.frame' })), null);
    if (f) out.frame = f;
  }
  if (r.names != null) {
    if (!isObj(r.names)) warnings.push(t('pack.mustObject', { where: 'ui.room.names' }));
    else {
      const names: Record<string, Record<string, string>> = {};
      for (const [lang, v] of Object.entries(r.names)) {
        const where = `ui.room.names.${lang}`;
        if (!/^[a-z]{2,3}$/.test(lang) || !isObj(v)) { warnings.push(t('pack.mustObject', { where })); continue; }
        const one: Record<string, string> = {};
        for (const [k, s] of Object.entries(v)) {
          // 한 줄 글자만 (줄바꿈·꺾쇠는 화면 문구에 섞이면 안 됨), 앞뒤 공백 제거, 비면 없음
          const text = typeof s === 'string' ? s.trim() : '';
          if (!ROOM_NAME_KEYS.includes(k) || !text || [...text].length > ROOM_TERM_MAX || BAD_TERM.test(text)) {
            warnings.push(t('pack.roomName', { where: `${where}.${k}`, max: ROOM_TERM_MAX }));
            continue;
          }
          one[k] = text;
        }
        if (Object.keys(one).length) names[lang] = one;
      }
      if (Object.keys(names).length) out.names = names;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * errors가 있으면 사용할 수 없는 팩이다. warnings는 해당 항목만 빼고 계속 쓴다.
 */
export function loadPack(packsDir: string, id: string): LoadResult {
  const errors: string[] = [], warnings: string[] = [];
  const fail = (msg: string): LoadResult => ({ ok: false, errors: [...errors, msg], warnings, pack: null });
  if (!ID_RE.test(id || '')) return fail(t('pack.badId', { id }));
  const file = join(packsDir, id, 'manifest.json');
  if (!existsSync(file)) return fail(t('pack.noManifest', { id }));
  let m: Json;
  try { m = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return fail(t('pack.parseFail', { error: (e as Error).message })); }
  if (m.contract !== CONTRACT) return fail(t('pack.contract', { got: m.contract, want: CONTRACT }));
  if (m.id !== id) return fail(t('pack.idMismatch', { got: m.id, id }));
  for (const k of ['sprites', 'heroes', 'monsters']) if (!isObj(m[k]) || !Object.keys(m[k]).length) errors.push(t('pack.emptySection', { section: k }));
  if (errors.length) return { ok: false, errors, warnings, pack: null };

  // 스프라이트: 파일이 없으면 그 키만 뺀다 (엔진이 text로 대체하거나 단계를 건너뜀)
  const sprites: Record<string, Sprite> = {};
  for (const [key, s] of Object.entries(m.sprites)) {
    if (!isObj(s)) { warnings.push(t('pack.notObject', { where: `sprites.${key}` })); continue; }
    const url = fileUrl(packsDir, id, s.src, warnings, `sprites.${key}`);
    if (!url) continue;
    const frames = Number.isInteger(s.frames) && s.frames > 1 ? s.frames : 1;
    sprites[key] = { url, size: s.size || [96, 96], origin: s.origin || null, frames, fps: s.fps || 8, loop: !!s.loop };
  }
  const ref = (key: string | null | undefined, where: string): string | null => {
    if (key == null) return null;
    if (!sprites[key]) { warnings.push(t('pack.noSprite', { where, key })); return null; }
    return key;
  };

  const heroes: Record<string, Hero> = {};
  for (const [k, h] of Object.entries(m.heroes)) {
    if (!isObj(h)) continue;
    // summon: 서브에이전트가 일하는 동안 영웅 곁에 나타나는 소환수 (선택)
    // name: 캐릭터 선택 화면에 보일 이름 (없으면 키). aliases: 같은 캐릭터를 가리키는 다른 id (예전 계약의 직업 id 등)
    heroes[k] = { name: label(h.name, k), portrait: ref(h.portrait, `heroes.${k}.portrait`), strikeFx: ref(h.strikeFx, `heroes.${k}.strikeFx`), summon: ref(h.summon, `heroes.${k}.summon`) };
    if (h.aliases != null) {
      if (Array.isArray(h.aliases) && h.aliases.every((x: unknown) => typeof x === 'string')) heroes[k].aliases = h.aliases;
      else warnings.push(t('pack.aliases', { where: `heroes.${k}.aliases` }));
    }
    for (const pose of HERO_POSES) heroes[k][pose] = ref(h[pose], `heroes.${k}.${pose}`);
  }
  const monsters: Record<string, Monster> = {};
  for (const [k, mo] of Object.entries(m.monsters)) {
    if (!isObj(mo)) continue;
    monsters[k] = { sprite: ref(mo.sprite, `monsters.${k}.sprite`), name: label(mo.name, k) };
  }

  const states: Record<string, Json> = {};
  for (const [k, st] of Object.entries(isObj(m.states) ? m.states : {})) {
    if (!STATES.includes(k)) { warnings.push(t('pack.unknownState', { where: `states.${k}` })); continue; }
    if (!isObj(st)) { warnings.push(t('pack.notObject', { where: `states.${k}` })); continue; }
    const look = (v: Json, where: string) => {
      if (v.pose && !POSES.includes(v.pose)) warnings.push(t('pack.unknownPose', { where: `${where}.pose`, value: v.pose }));
      if (v.motion && !MOTIONS.includes(v.motion)) warnings.push(t('pack.unknownMotion', { where: `${where}.motion`, value: v.motion }));
    };
    look(st, `states.${k}`);
    const { byAction, ...rest } = st;
    states[k] = rest;
    if (byAction != null) {
      // 행동 종류별 덮어쓰기 (예: 생각·정리 중에는 공격 대신 시전 포즈)
      if (!isObj(byAction)) { warnings.push(t('pack.mustObject', { where: `states.${k}.byAction` })); continue; }
      states[k].byAction = {};
      for (const [kind, v] of Object.entries(byAction)) {
        if (!ACTION_KINDS.includes(kind)) { warnings.push(t('pack.unknownAction', { where: `states.${k}.byAction.${kind}` })); continue; }
        if (!isObj(v)) { warnings.push(t('pack.mustObject', { where: `states.${k}.byAction.${kind}` })); continue; }
        look(v, `states.${k}.byAction.${kind}`);
        states[k].byAction[kind] = v;
      }
    }
  }

  const events: Record<string, Record<string, Step[]>> = {};
  for (const [name, def] of Object.entries(isObj(m.events) ? m.events : {})) {
    if (!ALL_CUES.includes(name)) { warnings.push(t('pack.unknownEvent', { where: `events.${name}` })); continue; }
    if (Array.isArray(def)) events[name] = { default: checkSteps(def, `events.${name}`, warnings) };
    else if (isObj(def)) events[name] = Object.fromEntries(Object.entries(def).map(([v, steps]) => [v, checkSteps(steps, `events.${name}.${v}`, warnings)]));
    else warnings.push(t('pack.eventShape', { where: `events.${name}` }));
  }

  // scene.byLang.<언어>: 그 언어일 때 덮어쓸 배경 (간판 글자 등이 언어별로 다른 그림). 적지 않은 값은 기본 scene 값을 쓴다
  const parseScene = (s: Json, base: Scene, where: string): Scene => {
    const bg = s.background ? fileUrl(packsDir, id, s.background, warnings, `${where}.background`) : base.background;
    const size = Array.isArray(s.size) && s.size.length === 2 ? s.size : base.size;
    const out: Scene = { background: bg, size, grassTop: Number(s.grassTop ?? base.grassTop), houseRight: Number(s.houseRight ?? base.houseRight) };
    const qb = s.questBoard != null ? parseQuestBoard(s.questBoard, `${where}.questBoard`) : base.questBoard;
    if (qb) out.questBoard = qb;
    return out;
  };
  // scene.questBoard(선택): 배경 속 게시판 자리에 덮어 그릴 퀘스트 게시판 그림. rect = [x, y, 폭, 높이] (이미지 기준 %)
  //  없으면 화면이 📜 상자를 그린다
  const parseQuestBoard = (q: Json | null | undefined, where: string): QuestBoard | null => {
    const rect = q?.rect;
    if (!isObj(q) || !Array.isArray(rect) || rect.length !== 4 || !rect.every((n: number) => Number.isFinite(n) && n >= 0 && n <= 100)) {
      warnings.push(t('pack.questBoard', { where })); return null;
    }
    const url = fileUrl(packsDir, id, q.src, warnings, where);
    return url ? { url, rect: rect.map(Number) } : null;
  };
  let scene: Scene | null = null;
  if (isObj(m.scene)) {
    scene = parseScene(m.scene, { background: null, size: [2, 1], grassTop: 40, houseRight: 0 }, 'scene');
    if (m.scene.byLang != null) {
      if (!isObj(m.scene.byLang)) warnings.push(t('pack.mustObject', { where: 'scene.byLang' }));
      else {
        scene!.byLang = {};
        for (const [lang, s] of Object.entries(m.scene.byLang)) {
          if (!/^[a-z]{2,3}$/.test(lang) || !isObj(s)) { warnings.push(t('pack.mustObject', { where: `scene.byLang.${lang}` })); continue; }
          scene!.byLang![lang] = parseScene(s, scene!, `scene.byLang.${lang}`);
        }
      }
    }
  }

  const ui: PackUi = {};
  if (isObj(m.ui)) {
    const frame = (f: unknown, where: string): Frame | null => {
      if (!isObj(f)) return null;
      const url = fileUrl(packsDir, id, f.src, warnings, where);
      return url ? { url, slice: String(f.slice || '0 fill'), width: String(f.width || '0') } : null;
    };
    ui.panel = frame(m.ui.panel, 'ui.panel');
    ui.topbar = frame(m.ui.topbar, 'ui.topbar');
    ui.buttons = {};
    for (const slot of BUTTON_SLOTS) {
      const b = m.ui.buttons?.[slot];
      if (b) ui.buttons![slot] = frame(b, `ui.buttons.${slot}`);
    }
    if (isObj(m.ui.map)) { const url = fileUrl(packsDir, id, m.ui.map.src, warnings, 'ui.map'); if (url) ui.map = { url }; }
    if (isObj(m.ui.logo)) ui.logo = { url: fileUrl(packsDir, id, m.ui.logo.src, warnings, 'ui.logo'), alt: label(m.ui.logo.alt || m.name, '') };
    if (m.ui.room != null) {
      const room = parseRoom(m.ui.room, frame, warnings);
      if (room) ui.room = room;
    }
  }

  return {
    ok: true, errors, warnings,
    pack: { id, name: label(m.name, id), version: String(m.version || '0.0.0'), author: m.author || '', sampling: m.sampling || 'nearest', sprites, heroes, monsters, states, events, scene, ui },
  };
}

// 활성 팩 결정: 요청한 팩 → 실패하면 기본 팩. 경고는 콘솔에 남긴다
export function resolveActivePack(packsDir: string, wanted: string | null | undefined, logger: { warn: (msg: string) => void } = console): Pack | null {
  for (const id of [...new Set([wanted, DEFAULT_PACK].filter((x): x is string => !!x))]) {
    const r = loadPack(packsDir, id);
    for (const w of r.warnings) logger.warn(`[pack:${id}] ${w}`);
    if (r.ok) return r.pack;
    for (const e of r.errors) logger.warn(`[pack:${id}] ${t('pack.unusable', { error: e })}`);
  }
  return null;
}

// UI 스킨을 CSS 변수로 내보낸다 (public/style.css가 var(--skin-*)로 사용)
export function skinCss(pack: Pack | null | undefined): string {
  const vars: string[] = [];
  const u = (url: string | null) => `url("${url}")`;
  const frame = (name: string, f: Frame | null | undefined) => {
    if (!f) return;
    vars.push(`--skin-${name}: ${u(f.url)};`, `--skin-${name}-slice: ${f.slice};`, `--skin-${name}-width: ${f.width};`);
  };
  const ui: PackUi = pack?.ui || {};
  frame('panel', ui.panel);
  frame('topbar', ui.topbar);
  frame('room', ui.room?.frame); // 지도 방 카드 테두리 (style.css :root[data-room-frame] .room-card)
  if (ui.map) vars.push(`--skin-map: ${u(ui.map.url)};`);
  for (const [slot, f] of Object.entries(ui.buttons || {})) frame(`btn-${slot.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`, f);
  const scene = pack?.scene;
  if (scene?.background) vars.push(`--skin-bg: ${u(scene.background)};`);
  if (scene) vars.push(`--scene-ar: ${scene.size[0]} / ${scene.size[1]};`);
  const clean = (list: string[]) => list.map((v) => v.replace(/[<>{}]/g, '')).join('\n  ');
  // 언어별 배경: 화면이 <html lang>을 현재 언어로 바꾸므로 그 속성으로 덮어쓴다
  const byLang = Object.entries(scene?.byLang || {}).map(([lang, s]) => {
    const v: string[] = [];
    if (s.background) v.push(`--skin-bg: ${u(s.background)};`);
    v.push(`--scene-ar: ${s.size[0]} / ${s.size[1]};`);
    return `:root[lang="${lang}"] {\n  ${clean(v)}\n}\n`;
  }).join('');
  return `/* active asset pack: ${pack ? `${pack.id}@${pack.version}` : 'none'} (generated by server/packs.js) */\n:root {\n  ${clean(vars)}\n}\n${byLang}`;
}
