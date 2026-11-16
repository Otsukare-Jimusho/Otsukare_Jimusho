// 에셋 팩 로더. packs/<id>/manifest.json(계약 v1)을 읽어 검증하고, 파일 경로를 /packs/<id>/... URL로 바꾼다.
// 명세: packs/README.md
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { ALL_CUES } from './hook-events.js';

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

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

export function listPacks(packsDir) {
  if (!existsSync(packsDir)) return [];
  return readdirSync(packsDir).filter((id) => ID_RE.test(id) && existsSync(join(packsDir, id, 'manifest.json')));
}

// 팩 폴더 안의 상대 경로만 허용한다. 성공하면 공개 URL, 실패하면 null
function fileUrl(packsDir, id, src, problems, where) {
  if (typeof src !== 'string' || !src || src.startsWith('/') || src.includes('\\')) {
    problems.push(`${where}: 잘못된 경로 "${src}"`);
    return null;
  }
  const root = resolve(packsDir, id);
  const abs = resolve(root, src);
  if (!abs.startsWith(root + sep)) { problems.push(`${where}: 팩 폴더 밖 경로 "${src}"`); return null; }
  if (!existsSync(abs) || !statSync(abs).isFile()) { problems.push(`${where}: 파일 없음 "${src}"`); return null; }
  return `/packs/${id}/${src.split('/').map(encodeURIComponent).join('/')}`;
}

function checkSteps(steps, where, warnings) {
  if (!Array.isArray(steps)) { warnings.push(`${where}: 단계 목록은 배열이어야 해요`); return []; }
  return steps.filter((s, i) => {
    if (!isObj(s) || !PRIMITIVES.includes(s.do)) { warnings.push(`${where}[${i}]: 알 수 없는 동작 "${s?.do}"`); return false; }
    if (s.motion && !MOTIONS.includes(s.motion)) warnings.push(`${where}[${i}]: 알 수 없는 움직임 "${s.motion}"`);
    if (s.do === 'monster' && !MONSTER_OPS.includes(s.op)) { warnings.push(`${where}[${i}]: 알 수 없는 monster op "${s.op}"`); return false; }
    if (s.do === 'pose' && !HERO_POSES.includes(s.pose)) { warnings.push(`${where}[${i}]: 알 수 없는 포즈 "${s.pose}"`); return false; }
    return true;
  });
}

/**
 * @returns {{ ok: boolean, errors: string[], warnings: string[], pack: any }}
 *   errors가 있으면 사용할 수 없는 팩이다. warnings는 해당 항목만 빼고 계속 쓴다.
 */
export function loadPack(packsDir, id) {
  const errors = [], warnings = [];
  const fail = (msg) => ({ ok: false, errors: [...errors, msg], warnings, pack: null });
  if (!ID_RE.test(id || '')) return fail(`잘못된 팩 id "${id}"`);
  const file = join(packsDir, id, 'manifest.json');
  if (!existsSync(file)) return fail(`manifest.json 없음: packs/${id}`);
  let m;
  try { m = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return fail(`manifest.json 파싱 실패: ${e.message}`); }
  if (m.contract !== CONTRACT) return fail(`지원하지 않는 계약 버전 ${m.contract} (필요: ${CONTRACT})`);
  if (m.id !== id) return fail(`manifest id "${m.id}"가 폴더 이름 "${id}"와 달라요`);
  for (const k of ['sprites', 'heroes', 'monsters']) if (!isObj(m[k]) || !Object.keys(m[k]).length) errors.push(`"${k}" 섹션이 비어 있어요`);
  if (errors.length) return { ok: false, errors, warnings, pack: null };

  // 스프라이트: 파일이 없으면 그 키만 뺀다 (엔진이 text로 대체하거나 단계를 건너뜀)
  const sprites = {};
  for (const [key, s] of Object.entries(m.sprites)) {
    if (!isObj(s)) { warnings.push(`sprites.${key}: 객체가 아니에요`); continue; }
    const url = fileUrl(packsDir, id, s.src, warnings, `sprites.${key}`);
    if (!url) continue;
    const frames = Number.isInteger(s.frames) && s.frames > 1 ? s.frames : 1;
    sprites[key] = { url, size: s.size || [96, 96], origin: s.origin || null, frames, fps: s.fps || 8, loop: !!s.loop };
  }
  const ref = (key, where) => {
    if (key == null) return null;
    if (!sprites[key]) { warnings.push(`${where}: 스프라이트 "${key}" 없음`); return null; }
    return key;
  };

  const heroes = {};
  for (const [k, h] of Object.entries(m.heroes)) {
    if (!isObj(h)) continue;
    // summon: 서브에이전트가 일하는 동안 영웅 곁에 나타나는 소환수 (선택)
    heroes[k] = { portrait: ref(h.portrait, `heroes.${k}.portrait`), strikeFx: ref(h.strikeFx, `heroes.${k}.strikeFx`), summon: ref(h.summon, `heroes.${k}.summon`) };
    for (const pose of HERO_POSES) heroes[k][pose] = ref(h[pose], `heroes.${k}.${pose}`);
  }
  const monsters = {};
  for (const [k, mo] of Object.entries(m.monsters)) {
    if (!isObj(mo)) continue;
    monsters[k] = { sprite: ref(mo.sprite, `monsters.${k}.sprite`), name: String(mo.name || k) };
  }

  const states = {};
  for (const [k, st] of Object.entries(isObj(m.states) ? m.states : {})) {
    if (!STATES.includes(k)) { warnings.push(`states.${k}: 알 수 없는 상태`); continue; }
    if (!isObj(st)) { warnings.push(`states.${k}: 객체가 아니에요`); continue; }
    const look = (v, where) => {
      if (v.pose && !POSES.includes(v.pose)) warnings.push(`${where}.pose: 알 수 없는 포즈 "${v.pose}"`);
      if (v.motion && !MOTIONS.includes(v.motion)) warnings.push(`${where}.motion: 알 수 없는 움직임 "${v.motion}"`);
    };
    look(st, `states.${k}`);
    const { byAction, ...rest } = st;
    states[k] = rest;
    if (byAction != null) {
      // 행동 종류별 덮어쓰기 (예: 생각·정리 중에는 공격 대신 시전 포즈)
      if (!isObj(byAction)) { warnings.push(`states.${k}.byAction: 객체여야 해요`); continue; }
      states[k].byAction = {};
      for (const [kind, v] of Object.entries(byAction)) {
        if (!ACTION_KINDS.includes(kind)) { warnings.push(`states.${k}.byAction.${kind}: 알 수 없는 행동 종류`); continue; }
        if (!isObj(v)) { warnings.push(`states.${k}.byAction.${kind}: 객체여야 해요`); continue; }
        look(v, `states.${k}.byAction.${kind}`);
        states[k].byAction[kind] = v;
      }
    }
  }

  const events = {};
  for (const [name, def] of Object.entries(isObj(m.events) ? m.events : {})) {
    if (!ALL_CUES.includes(name)) { warnings.push(`events.${name}: 알 수 없는 이벤트`); continue; }
    if (Array.isArray(def)) events[name] = { default: checkSteps(def, `events.${name}`, warnings) };
    else if (isObj(def)) events[name] = Object.fromEntries(Object.entries(def).map(([v, steps]) => [v, checkSteps(steps, `events.${name}.${v}`, warnings)]));
    else warnings.push(`events.${name}: 배열 또는 객체여야 해요`);
  }

  let scene = null;
  if (isObj(m.scene)) {
    const bg = m.scene.background ? fileUrl(packsDir, id, m.scene.background, warnings, 'scene.background') : null;
    const size = Array.isArray(m.scene.size) && m.scene.size.length === 2 ? m.scene.size : [2, 1];
    scene = { background: bg, size, grassTop: Number(m.scene.grassTop ?? 40), houseRight: Number(m.scene.houseRight ?? 0) };
  }

  const ui = {};
  if (isObj(m.ui)) {
    const frame = (f, where) => {
      if (!isObj(f)) return null;
      const url = fileUrl(packsDir, id, f.src, warnings, where);
      return url ? { url, slice: String(f.slice || '0 fill'), width: String(f.width || '0') } : null;
    };
    ui.panel = frame(m.ui.panel, 'ui.panel');
    ui.topbar = frame(m.ui.topbar, 'ui.topbar');
    ui.buttons = {};
    for (const slot of BUTTON_SLOTS) {
      const b = m.ui.buttons?.[slot];
      if (b) ui.buttons[slot] = frame(b, `ui.buttons.${slot}`);
    }
    if (isObj(m.ui.logo)) ui.logo = { url: fileUrl(packsDir, id, m.ui.logo.src, warnings, 'ui.logo'), alt: String(m.ui.logo.alt || m.name || '') };
  }

  return {
    ok: true, errors, warnings,
    pack: { id, name: String(m.name || id), version: String(m.version || '0.0.0'), author: m.author || '', sampling: m.sampling || 'nearest', sprites, heroes, monsters, states, events, scene, ui },
  };
}

// 활성 팩 결정: 요청한 팩 → 실패하면 기본 팩. 경고는 콘솔에 남긴다
export function resolveActivePack(packsDir, wanted, logger = console) {
  for (const id of [...new Set([wanted, DEFAULT_PACK].filter(Boolean))]) {
    const r = loadPack(packsDir, id);
    for (const w of r.warnings) logger.warn(`[pack:${id}] ${w}`);
    if (r.ok) return r.pack;
    for (const e of r.errors) logger.warn(`[pack:${id}] 사용할 수 없어요 — ${e}`);
  }
  return null;
}

// UI 스킨을 CSS 변수로 내보낸다 (public/style.css가 var(--skin-*)로 사용)
export function skinCss(pack) {
  const vars = [];
  const u = (url) => `url("${url}")`;
  const frame = (name, f) => {
    if (!f) return;
    vars.push(`--skin-${name}: ${u(f.url)};`, `--skin-${name}-slice: ${f.slice};`, `--skin-${name}-width: ${f.width};`);
  };
  const ui = pack?.ui || {};
  frame('panel', ui.panel);
  frame('topbar', ui.topbar);
  for (const [slot, f] of Object.entries(ui.buttons || {})) frame(`btn-${slot.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`, f);
  const scene = pack?.scene;
  if (scene?.background) vars.push(`--skin-bg: ${u(scene.background)};`);
  if (scene) vars.push(`--scene-ar: ${scene.size[0]} / ${scene.size[1]};`);
  const clean = vars.map((v) => v.replace(/[<>{}]/g, '')).join('\n  ');
  return `/* 활성 에셋 팩: ${pack ? `${pack.id}@${pack.version}` : '없음'} (server/packs.js가 생성) */\n:root {\n  ${clean}\n}\n`;
}
