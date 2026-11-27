// 에셋 팩 엔진: 서버가 정규화한 manifest(/pack/manifest.json)를 받아
//  - 지속 상태(states)를 영웅 클래스·배지로 그리고
//  - 서버 cue(hook 이벤트·앱 이벤트)를 manifest events에 적힌 단계로 재생한다.
// 팩은 아래 기본 동작(primitive)만 조합한다. 명세: packs/README.md
//   fx · strike · projectile · react · monster(spawn|despawn|swap) · pose(일회성 영웅 포즈)
// 대상(at·target·from·to): hero · monster · summon(소환수가 나와 있을 때, 없으면 영웅 자리)

import { t, loc, setOverrides } from './i18n.js';

// manifest 모양 (server/packs.js가 검사·정규화해서 내려 준다)
export type LocText = string | Record<string, string>;
export type Sprite = { url: string; frames?: number; fps?: number; loop?: boolean };
export type Visual = { sprite?: string; text?: LocText; style?: string };
export type Hero = { name?: LocText; aliases?: string[]; portrait?: string; summon?: string; strikeFx?: string; [pose: string]: unknown };
export type MonsterDef = { name?: LocText; sprite?: string };
export type Step = {
  do: string; when?: string; delay?: number; duration?: number;
  sprite?: string; text?: LocText; motion?: string; offsetY?: number | string;
  at?: string; from?: string; to?: string; target?: string; pose?: string; op?: string;
};
export type StateLook = { pose?: string; motion?: string; badge?: Visual | Record<string, Visual>; byAction?: Record<string, StateLook> };
export type RoomNames = Record<string, { map?: string; lobby?: string }>;
export type Pack = {
  sampling?: string;
  sprites?: Record<string, Sprite>;
  heroes: Record<string, Hero>;
  monsters: Record<string, MonsterDef>;
  states?: Record<string, StateLook>;
  events?: Record<string, Record<string, Step[]>>;
  ui?: { logo?: { url?: string; alt?: LocText }; room?: { frame?: unknown; names?: RoomNames }; buttons?: Record<string, unknown>; [k: string]: unknown };
  scene?: { size: number[]; grassTop: number; houseRight: number; [k: string]: unknown };
  [k: string]: unknown;
};
// 엔진이 읽는 동료 필드만 (서버 agents 메시지)
export type EngineAgent = {
  status: string; hero?: string; waitingKind?: string; compacting?: boolean;
  action?: { kind?: string } | null; subagents?: { type?: string }[]; monster?: string | null;
};
export type Cue = { event: string; variant?: string | null; ctx?: { monster?: string; icon?: string; [k: string]: unknown } };
type Timer = ReturnType<typeof setTimeout>;
// app.js의 lane 중 엔진이 쓰는 부분 (badge.renderedHTML·summonKey 등은 엔진이 붙여 둔다)
export type EngineLane = {
  hero: HTMLElement; monster: HTMLElement;
  refs: { badge: HTMLElement & { renderedHTML?: string }; summon: HTMLElement | null; mArt: HTMLElement };
  pos?: { hx: number; hy: number; mx: number; my: number };
  timers: Set<Timer>;
  summonKey?: string; summonTimer?: Timer; flashTimer?: Timer; projectile?: HTMLElement;
};
type Ctx = Record<string, unknown> & { icon?: string; hero?: Hero; monsterDef?: MonsterDef };

// 팩 ui.room.names → i18n 덮어쓰기 { <언어>: { 키: 문구 } } (server/packs.js가 검사한 값)
//  names.map → 지도 버튼·지도 제목(🗺 아이콘은 그대로)·지도 버튼 설명, names.lobby → 로비 기본 이름(사용자가 바꾼 이름이 우선: room-ui.js roomName)
//  조사 문제 때문에 문장 속 "방"·"지도"는 바꾸지 않는다
export function roomTerms(names: RoomNames | null | undefined) {
  const out: Record<string, Record<string, string>> = {};
  for (const [lang, n] of Object.entries(names || {})) {
    const o: Record<string, string> = {};
    if (n?.map) Object.assign(o, { 'top.map': `🗺 ${n.map}`, 'map.title': `🗺 ${n.map}`, 'top.mapLabel': t('pack.mapLabel', { map: n.map }, lang) });
    if (n?.lobby) o['room.lobby'] = n.lobby;
    if (Object.keys(o).length) out[lang] = o;
  }
  return out;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const first = <T>(obj: Record<string, T>): T => obj[Object.keys(obj)[0]];

export async function loadPack(): Promise<Pack> {
  const res = await fetch('/pack/manifest.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(t('toast.packLoad', { status: res.status }));
  return res.json();
}

export type Engine = ReturnType<typeof createEngine>;

export function createEngine(pack: Pack, { scene, isQuiet }: { scene: HTMLElement; isQuiet: () => boolean }) {
  const sprites: Record<string, Sprite> = pack.sprites || {};
  document.body.dataset.sampling = pack.sampling === 'smooth' ? 'smooth' : 'nearest';
  // 방 카드 테두리(--skin-room*)가 있으면 지도가 나무 간판 대신 그 테두리를 쓴다 (style.css 지도 구역, dev5)
  document.documentElement.toggleAttribute('data-room-frame', !!pack.ui?.room?.frame);
  // 팩에 기본 버튼 그림(ui.buttons.default)이 없으면 .btn을 평범한 테두리 버튼으로 그린다 (style.css, U-08)
  document.documentElement.toggleAttribute('data-plain-btn', !pack.ui?.buttons?.default);
  setOverrides(roomTerms(pack.ui?.room?.names));

  // 캐릭터 id → 팩 영웅. 키가 없으면 aliases(예전 직업 id 등)로 찾고, 그래도 없으면 첫 캐릭터
  const heroKey = (key: string | undefined): string => (key && pack.heroes[key] ? key : Object.keys(pack.heroes).find((k) => key != null && pack.heroes[k].aliases?.includes(key)) || Object.keys(pack.heroes)[0]);
  const hero = (key: string | undefined): Hero => pack.heroes[heroKey(key)] || {};
  // 영웅 포즈 → 아바타 안 스프라이트 클래스 (style.css가 보이는 포즈를 고른다)
  const POSE_CLASS = { idle: 'idle', attack: 'atk', cast: 'p-cast', hurt: 'p-hurt', cheer: 'p-cheer', sleep: 'p-sleep' };
  // 팩에 그림이 없는 포즈는 대기 포즈로 그린다
  const drawablePose = (cls: string | undefined, pose: string | undefined) => {
    const h = hero(cls);
    if (pose === 'attackLoop') return h.attack ? 'attackLoop' : 'idle';
    return pose && h[pose] ? pose : 'idle';
  };
  const monster = (key: string | null | undefined): MonsterDef => (key && pack.monsters[key]) || first(pack.monsters);

  // 스프라이트 키 → HTML. 프레임이 여러 장이면 가로 시트를 steps()로 넘긴다
  function spriteHTML(key: unknown, cls = '') {
    const s = typeof key === 'string' ? sprites[key] : undefined;
    if (!s) return '';
    if ((s.frames ?? 1) > 1) {
      return `<span class="spr sheet anim ${cls}" style="background-image:url('${s.url}');--frames:${s.frames};--fps:${s.fps};--iter:${s.loop ? 'infinite' : 1}"></span>`;
    }
    return `<img class="spr ${cls}" src="${s.url}" alt="" draggable="false">`;
  }
  // 스프라이트가 없으면 text로 대체, 둘 다 없으면 빈 문자열
  const visualHTML = (spec: { sprite?: unknown; text?: unknown } | null | undefined, cls = '') => (typeof spec?.sprite === 'string' && sprites[spec.sprite] ? spriteHTML(spec.sprite, cls) : spec?.text ? esc(loc(spec.text)) : ''); // text는 문자열 또는 { ko, en }

  function preload() {
    for (const s of Object.values(sprites)) new Image().src = s.url;
  }

  // ───────── 지속 상태 ─────────
  function badgeFor(agent: EngineAgent): Visual | null {
    const b = pack.states?.[agent.status]?.badge;
    if (!b) return null;
    if ('text' in b || 'sprite' in b) return b as Visual;
    const byKind = b as Record<string, Visual>;
    return (agent.waitingKind && byKind[agent.waitingKind]) || byKind.default || null;
  }
  // 상태 표현 + 행동 종류별 덮어쓰기 (states.<상태>.byAction.<행동>, 기억 정리 중이면 compact)
  function lookFor(agent: EngineAgent): StateLook {
    const st: StateLook = pack.states?.[agent.status] || {};
    const kind = agent.compacting ? 'compact' : agent.action?.kind;
    return { ...st, ...(kind && st.byAction?.[kind]) };
  }
  function applyState(lane: EngineLane, agent: EngineAgent) {
    const st = lookFor(agent);
    lane.hero.classList.remove(...[...lane.hero.classList].filter((c) => c.startsWith('pose-') || c.startsWith('motion-')));
    lane.hero.classList.add(`pose-${drawablePose(agent.hero, st.pose)}`);
    if (st.motion && st.motion !== 'none') lane.hero.classList.add(`motion-${st.motion}`);
    const b = badgeFor(agent);
    const html = visualHTML(b);
    if (lane.refs.badge.renderedHTML !== html) { lane.refs.badge.innerHTML = html; lane.refs.badge.renderedHTML = html; }
    lane.refs.badge.className = `badge ${b?.style === 'plain' ? 'plain' : html ? 'bubble' : ''}`;
    applySummon(lane, agent);
  }

  // 소환수: 서브에이전트가 하나라도 일하는 동안 영웅 곁에 머문다 (둘 이상이면 ×N). 팩에 그림이 없으면 그리지 않는다
  function applySummon(lane: EngineLane, agent: EngineAgent) {
    const el = lane.refs.summon;
    if (!el) return;
    const key = hero(agent.hero).summon;
    if (lane.summonKey !== key) {
      el.firstElementChild!.innerHTML = key ? spriteHTML(key) : '';
      lane.summonKey = key;
    }
    const subs = agent.subagents || [];
    const on = !!key && subs.length > 0;
    if (on) {
      el.dataset.count = subs.length > 1 ? `×${subs.length}` : '';
      el.title = subs.map((x) => x.type || t('summon.default')).join(', ');
    }
    if (on === el.classList.contains('on')) return;
    clearTimeout(lane.summonTimer);
    el.classList.toggle('on', on);
    el.classList.toggle('leaving', !on);
    if (!on) lane.summonTimer = setTimeout(() => el.classList.remove('leaving'), 600);
  }

  // ───────── 이벤트 재생 ─────────
  function stepsFor(event: string, variant: string | null | undefined): Step[] {
    const def = pack.events?.[event];
    if (!def) return [];
    if (variant != null && Object.hasOwn(def, variant)) return def[variant];
    return def.default || [];
  }
  function value(v: unknown, ctx: Ctx): unknown {
    if (typeof v !== 'string' || !v.startsWith('$')) return v;
    if (v === '$icon') return ctx.icon;
    if (v === '$hero.strikeFx') return ctx.hero?.strikeFx;
    if (v === '$hero.summon') return ctx.hero?.summon;
    if (v === '$monster.sprite') return ctx.monsterDef?.sprite;
    return undefined;
  }
  const passes = (when: string | undefined, ctx: Ctx) => !when || (when.startsWith('!') ? !ctx[when.slice(1)] : !!ctx[when]);
  // 일회성 연출 클래스: 다시 붙여 애니메이션을 재시작하고, 끝나면 떼어 원래 상태 애니메이션(bob 등)으로 돌아간다
  const restart = (el: HTMLElement, cls: string) => {
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
    const target = cls.startsWith('react-') ? el.querySelector('.mon-art, .avatar, .summon-art') || el : el;
    const done = (e?: Event) => {
      if (e && e.target !== target) return; // 안쪽 스프라이트 시트 애니메이션 종료는 무시
      el.classList.remove(cls); clearTimeout(t); target.removeEventListener('animationend', done);
    };
    const t = setTimeout(done, 1500);
    target.addEventListener('animationend', done);
  };
  const later = (lane: EngineLane, ms: number | undefined, fn: () => void) => {
    const t = setTimeout(() => { lane.timers.delete(t); fn(); }, ms || 0);
    lane.timers.add(t);
  };

  function at(lane: EngineLane, target: string) {
    const pos = lane.pos!; // play()가 pos 없는 lane을 거른다
    const sm = lane.refs.summon;
    if (target === 'summon' && sm && (sm.classList.contains('on') || sm.classList.contains('leaving'))) {
      // 소환수는 영웅 유닛 안에 붙어 있어 화면 좌표를 직접 잰다 (발 위치)
      const r = sm.getBoundingClientRect(), b = scene.getBoundingClientRect();
      if (b.width && b.height) return { x: ((r.left + r.width / 2 - b.left) / b.width) * 100, y: ((r.bottom - r.height / 8 - b.top) / b.height) * 100 };
    }
    return target === 'hero' || target === 'summon' ? { x: pos.hx, y: pos.hy } : { x: pos.mx, y: pos.my };
  }

  const PRIMITIVES: Record<string, (lane: EngineLane, s: Step, ctx: Ctx) => void> = {
    fx(lane, s, ctx) {
      const html = visualHTML({ sprite: value(s.sprite, ctx), text: value(s.text, ctx) });
      if (!html) return;
      const el = document.createElement('div');
      el.className = `fx m-${s.motion || 'pop'}`;
      el.innerHTML = html;
      const p = at(lane, s.at || 'monster');
      el.style.left = `${p.x}%`; el.style.top = `${p.y}%`;
      if (s.offsetY) el.style.setProperty('--oy', `${Number(s.offsetY)}px`);
      (el.firstElementChild as HTMLElement | null)?.style.setProperty('width', '100%');
      (el.firstElementChild as HTMLElement | null)?.style.setProperty('height', '100%');
      el.addEventListener('animationend', (e) => { if (e.target === el) el.remove(); });
      scene.appendChild(el);
      setTimeout(() => el.remove(), 2500); // 연출 옵션 변경 등으로 애니메이션이 멈춰도 남지 않게
    },
    strike(lane, s) {
      clearFlash(lane);
      lane.hero.classList.add('strike');
      later(lane, s.duration || 550, () => lane.hero.classList.remove('strike'));
    },
    projectile(lane, s, ctx) {
      const html = visualHTML({ sprite: value(s.sprite, ctx), text: value(s.text, ctx) || '✨' });
      const from = at(lane, s.from || 'hero'), to = at(lane, s.to || 'monster');
      const p = document.createElement('div');
      p.className = 'projectile';
      p.innerHTML = html;
      p.style.setProperty('--x0', String(from.x + 2)); p.style.setProperty('--y0', String(from.y - 5));
      p.style.setProperty('--x1', String(to.x)); p.style.setProperty('--y1', String(to.y - 6));
      p.style.setProperty('--dur', `${(s.duration || 650) / 1000}s`);
      lane.projectile?.remove();
      lane.projectile = p;
      scene.appendChild(p);
      later(lane, (s.duration || 650) - 30, () => p.remove());
    },
    react(lane, s) {
      const el = s.target === 'hero' ? lane.hero : s.target === 'summon' ? lane.refs.summon : lane.monster;
      if (el) restart(el, `react-${s.motion || 'shake'}`);
    },
    // 잠깐 다른 포즈를 보여 주고 상태 포즈로 돌아간다 (예: 실패 hurt, 완료 cheer). 그림이 없으면 건너뛴다
    pose(lane, s, ctx) {
      if (!s.pose || !ctx.hero?.[s.pose]) return;
      clearFlash(lane);
      lane.hero.classList.remove('strike');
      lane.hero.dataset.flash = s.pose;
      lane.flashTimer = setTimeout(() => clearFlash(lane), s.duration || 700);
    },
    monster(lane, s) {
      const motion = s.motion || (s.op === 'despawn' ? 'smoke' : 'pop');
      for (const c of ['m-pop', 'm-smoke']) lane.refs.mArt.classList.remove(c);
      restart(lane.refs.mArt, `m-${motion}`);
    },
  };

  function clearFlash(lane: EngineLane) {
    clearTimeout(lane.flashTimer);
    delete lane.hero.dataset.flash;
  }

  function play(cue: Cue, lane: EngineLane | null | undefined, agent?: EngineAgent | null) {
    if (!lane?.pos || isQuiet()) return;
    const h = hero(agent?.hero);
    const ctx: Ctx = { ...cue.ctx, hero: h, monsterDef: monster(cue.ctx?.monster || agent?.monster) };
    for (const s of stepsFor(cue.event, cue.variant)) {
      if (!passes(s.when, ctx)) continue;
      const fn = PRIMITIVES[s.do];
      if (!fn) { console.warn(`[pack] 알 수 없는 동작 "${s.do}" (${cue.event})`); continue; }
      const run = () => { try { fn(lane, s, ctx); } catch (e) { console.warn('[pack] 연출 실패', e); } };
      if (s.delay) later(lane, s.delay, run); else run();
    }
  }

  // 과업이 끝나는 등 장면이 바뀌면 아직 남은 지연 연출을 취소한다
  function cancel(lane: EngineLane) {
    for (const t of lane.timers) clearTimeout(t);
    lane.timers.clear();
    lane.projectile?.remove();
    lane.hero.classList.remove('strike');
    clearFlash(lane);
    lane.monster.classList.remove('react-shake');
  }

  return {
    pack,
    preload, applyState, play, cancel, spriteHTML,
    heroHTML: (key: string | undefined) => Object.entries(POSE_CLASS).map(([pose, c]) => (hero(key)[pose] ? spriteHTML(hero(key)[pose], c) : '')).join(''),
    // 캐릭터 선택 화면용: 팩의 캐릭터 id 목록, 실제로 그려질 캐릭터 id, 이름
    heroKeys: () => Object.keys(pack.heroes),
    heroKey,
    heroName: (key: string) => loc(hero(key).name) || heroKey(key),
    heroPoseHTML: (key: string, pose = 'idle') => (hero(key)[pose] ? spriteHTML(hero(key)[pose]) : ''),
    portraitHTML: (key: string, alt = '') => {
      const s = sprites[hero(key).portrait ?? ''];
      return s ? `<img src="${s.url}" alt="${esc(alt)}" draggable="false">` : '';
    },
    monsterHTML: (key: string | null | undefined) => spriteHTML(monster(key).sprite),
    monsterName: (key: string | null | undefined) => loc(monster(key).name),
    scene: pack.scene || { size: [2, 1], grassTop: 40, houseRight: 0 },
  };
}
