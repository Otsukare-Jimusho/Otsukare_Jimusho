// 에셋 팩 엔진: 서버가 정규화한 manifest(/pack/manifest.json)를 받아
//  - 지속 상태(states)를 영웅 클래스·배지로 그리고
//  - 서버 cue(hook 이벤트·앱 이벤트)를 manifest events에 적힌 단계로 재생한다.
// 팩은 아래 기본 동작(primitive)만 조합한다. 명세: packs/README.md
//   fx · strike · projectile · react · monster(spawn|despawn|swap)

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const first = (obj) => obj[Object.keys(obj)[0]];

export async function loadPack() {
  const res = await fetch('/pack/manifest.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(`에셋 팩을 불러오지 못했어요 (${res.status})`);
  return res.json();
}

export function createEngine(pack, { scene, isQuiet }) {
  const sprites = pack.sprites || {};
  document.body.dataset.sampling = pack.sampling === 'smooth' ? 'smooth' : 'nearest';

  const hero = (cls) => pack.heroes[cls] || first(pack.heroes);
  const monster = (key) => pack.monsters[key] || first(pack.monsters);

  // 스프라이트 키 → HTML. 프레임이 여러 장이면 가로 시트를 steps()로 넘긴다
  function spriteHTML(key, cls = '') {
    const s = sprites[key];
    if (!s) return '';
    if (s.frames > 1) {
      return `<span class="spr sheet anim ${cls}" style="background-image:url('${s.url}');--frames:${s.frames};--fps:${s.fps};--iter:${s.loop ? 'infinite' : 1}"></span>`;
    }
    return `<img class="spr ${cls}" src="${s.url}" alt="" draggable="false">`;
  }
  // 스프라이트가 없으면 text로 대체, 둘 다 없으면 빈 문자열
  const visualHTML = (spec, cls = '') => (spec?.sprite && sprites[spec.sprite] ? spriteHTML(spec.sprite, cls) : spec?.text ? esc(spec.text) : '');

  function preload() {
    for (const s of Object.values(sprites)) new Image().src = s.url;
  }

  // ───────── 지속 상태 ─────────
  function badgeFor(agent) {
    const b = pack.states?.[agent.status]?.badge;
    if (!b) return null;
    if ('text' in b || 'sprite' in b) return b;
    return b[agent.waitingKind] || b.default || null;
  }
  function applyState(lane, agent) {
    const st = pack.states?.[agent.status] || {};
    lane.hero.classList.remove(...[...lane.hero.classList].filter((c) => c.startsWith('pose-') || c.startsWith('motion-')));
    lane.hero.classList.add(`pose-${st.pose || 'idle'}`);
    if (st.motion && st.motion !== 'none') lane.hero.classList.add(`motion-${st.motion}`);
    const b = badgeFor(agent);
    const html = visualHTML(b);
    if (lane.refs.badge.renderedHTML !== html) { lane.refs.badge.innerHTML = html; lane.refs.badge.renderedHTML = html; }
    lane.refs.badge.className = `badge ${b?.style === 'plain' ? 'plain' : html ? 'bubble' : ''}`;
  }

  // ───────── 이벤트 재생 ─────────
  function stepsFor(event, variant) {
    const def = pack.events?.[event];
    if (!def) return [];
    if (variant != null && Object.hasOwn(def, variant)) return def[variant];
    return def.default || [];
  }
  function value(v, ctx) {
    if (typeof v !== 'string' || !v.startsWith('$')) return v;
    if (v === '$icon') return ctx.icon;
    if (v === '$hero.strikeFx') return ctx.hero?.strikeFx;
    if (v === '$monster.sprite') return ctx.monsterDef?.sprite;
    return undefined;
  }
  const passes = (when, ctx) => !when || (when.startsWith('!') ? !ctx[when.slice(1)] : !!ctx[when]);
  // 일회성 연출 클래스: 다시 붙여 애니메이션을 재시작하고, 끝나면 떼어 원래 상태 애니메이션(bob 등)으로 돌아간다
  const restart = (el, cls) => {
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
    const target = cls.startsWith('react-') ? el.querySelector('.mon-art, .avatar') || el : el;
    const done = (e) => {
      if (e && e.target !== target) return; // 안쪽 스프라이트 시트 애니메이션 종료는 무시
      el.classList.remove(cls); clearTimeout(t); target.removeEventListener('animationend', done);
    };
    const t = setTimeout(done, 1500);
    target.addEventListener('animationend', done);
  };
  const later = (lane, ms, fn) => {
    const t = setTimeout(() => { lane.timers.delete(t); fn(); }, ms || 0);
    lane.timers.add(t);
  };

  function at(lane, target) {
    const { pos } = lane;
    return target === 'hero' ? { x: pos.hx, y: pos.hy } : { x: pos.mx, y: pos.my };
  }

  const PRIMITIVES = {
    fx(lane, s, ctx) {
      const html = visualHTML({ sprite: value(s.sprite, ctx), text: value(s.text, ctx) });
      if (!html) return;
      const el = document.createElement('div');
      el.className = `fx m-${s.motion || 'pop'}`;
      el.innerHTML = html;
      const p = at(lane, s.at || 'monster');
      el.style.left = `${p.x}%`; el.style.top = `${p.y}%`;
      if (s.offsetY) el.style.setProperty('--oy', `${Number(s.offsetY)}px`);
      el.firstElementChild?.style.setProperty('width', '100%');
      el.firstElementChild?.style.setProperty('height', '100%');
      el.addEventListener('animationend', (e) => { if (e.target === el) el.remove(); });
      scene.appendChild(el);
      setTimeout(() => el.remove(), 2500); // 연출 옵션 변경 등으로 애니메이션이 멈춰도 남지 않게
    },
    strike(lane, s) {
      lane.hero.classList.add('strike');
      later(lane, s.duration || 550, () => lane.hero.classList.remove('strike'));
    },
    projectile(lane, s, ctx) {
      const html = visualHTML({ sprite: value(s.sprite, ctx), text: value(s.text, ctx) || '✨' });
      const from = at(lane, s.from || 'hero'), to = at(lane, s.to || 'monster');
      const p = document.createElement('div');
      p.className = 'projectile';
      p.innerHTML = html;
      p.style.setProperty('--x0', from.x + 2); p.style.setProperty('--y0', from.y - 5);
      p.style.setProperty('--x1', to.x); p.style.setProperty('--y1', to.y - 6);
      p.style.setProperty('--dur', `${(s.duration || 650) / 1000}s`);
      lane.projectile?.remove();
      lane.projectile = p;
      scene.appendChild(p);
      later(lane, (s.duration || 650) - 30, () => p.remove());
    },
    react(lane, s) {
      const el = s.target === 'hero' ? lane.hero : lane.monster;
      restart(el, `react-${s.motion || 'shake'}`);
    },
    monster(lane, s) {
      const motion = s.motion || (s.op === 'despawn' ? 'smoke' : 'pop');
      for (const c of ['m-pop', 'm-smoke']) lane.refs.mArt.classList.remove(c);
      restart(lane.refs.mArt, `m-${motion}`);
    },
  };

  function play(cue, lane, agent) {
    if (!lane?.pos || isQuiet()) return;
    const h = hero(agent?.cls);
    const ctx = { ...cue.ctx, hero: h, monsterDef: monster(cue.ctx?.monster || agent?.monster) };
    for (const s of stepsFor(cue.event, cue.variant)) {
      if (!passes(s.when, ctx)) continue;
      const fn = PRIMITIVES[s.do];
      if (!fn) { console.warn(`[pack] 알 수 없는 동작 "${s.do}" (${cue.event})`); continue; }
      const run = () => { try { fn(lane, s, ctx); } catch (e) { console.warn('[pack] 연출 실패', e); } };
      if (s.delay) later(lane, s.delay, run); else run();
    }
  }

  // 과업이 끝나는 등 장면이 바뀌면 아직 남은 지연 연출을 취소한다
  function cancel(lane) {
    for (const t of lane.timers) clearTimeout(t);
    lane.timers.clear();
    lane.projectile?.remove();
    lane.hero.classList.remove('strike');
    lane.monster.classList.remove('react-shake');
  }

  return {
    pack,
    preload, applyState, play, cancel, spriteHTML,
    heroHTML: (cls) => `${spriteHTML(hero(cls).idle, 'idle')}${spriteHTML(hero(cls).attack, 'atk')}`,
    portraitHTML: (cls, alt = '') => {
      const s = sprites[hero(cls).portrait];
      return s ? `<img src="${s.url}" alt="${esc(alt)}" draggable="false">` : '';
    },
    monsterHTML: (key) => spriteHTML(monster(key).sprite),
    monsterName: (key) => monster(key).name,
    scene: pack.scene || { size: [2, 1], grassTop: 40, houseRight: 0 },
  };
}
