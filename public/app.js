import { normalizeAgent } from './agent-state.js';
import { loadPack, createEngine } from './pack-engine.js';

// 오츠카레 사무소 프론트엔드: 서버 상태를 받아 게임 화면으로 그린다.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (t) => new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  const fmtDur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  const STATUS = {
    offline: { label: '퇴근', color: '#6b7280' },
    booting: { label: '출근 중', color: '#93c5fd' },
    idle: { label: '대기', color: '#34d399' },
    working: { label: '작업 중', color: '#8ba8a0' },
    waiting: { label: '확인 필요', color: '#fbbf24' },
  };
  // 그림·연출은 모두 활성 에셋 팩(public/pack-engine.js)이 정한다. 몬스터 = 지금 처리 중인 하위 작업(서버 describe.js의 계약 키)
  let engine = null;
  const portraitImg = (cls, alt = '') => engine?.portraitHTML(cls, alt) || '';
  const thumbHTML = (cls) => `<span class="thumb">${portraitImg(cls)}</span>`;

  function readLocal(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  }
  const state = { classes: {}, agents: new Map(), logs: [], doneTasks: [], selected: null, defaultCwd: '',
    connected: false, drafts: readLocal('jimusho.drafts', {}), pending: readLocal('jimusho.pending', {}),
    orderView: 'order', panel: 'order', logAgent: false, unread: 0,
    quiet: readLocal('jimusho.quiet', matchMedia('(prefers-reduced-motion: reduce)').matches) };
  function persistDrafts() {
    try {
      localStorage.setItem('jimusho.drafts', JSON.stringify(state.drafts));
      localStorage.setItem('jimusho.pending', JSON.stringify(state.pending));
    } catch { $('#order-feedback').textContent = '이 브라우저에서는 초안을 저장할 수 없어요. 창을 닫기 전에 복사해 주세요.'; }
  }
  const setHTML = (el, html) => { if (el.renderedHTML !== html) { el.innerHTML = html; el.renderedHTML = html; } };
  const lanes = new Map(); // id -> { hero, monster, action, refs, pos, timers } (pack-engine이 연출에 사용)
  let ws;

  // ───────── 연결 ─────────
  function connect() {
    ws = new WebSocket(`ws://${location.host}`);
    ws.onopen = () => setConn('동기화 중…', '');
    ws.onclose = () => { setConn('연결 끊김 — 재시도 중…', 'bad'); setTimeout(connect, 1500); };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  }
  const send = (msg) => {
    if (!state.connected || ws?.readyState !== 1) {
      if (!['resize', 'attach', 'ptyInput'].includes(msg.type)) toast('연결을 기다려 주세요. 작성한 의뢰는 보관되어 있어요.');
      return false;
    }
    try { ws.send(JSON.stringify(msg)); return true; }
    catch { setConn('연결 끊김 — 재시도 중…', 'bad'); return false; }
  };
  function setConn(text, cls) {
    state.connected = cls === 'ok';
    const el = $('#conn'); el.textContent = text; el.className = `conn ${cls}`;
    renderConnection();
  }
  function renderConnection() {
    document.querySelectorAll('[data-online]').forEach((el) => { el.disabled = !state.connected || el.hasAttribute('data-unavailable'); });
    const pending = state.pending[state.selected];
    const order = document.querySelector('[data-act=order]');
    if (order) { order.disabled = !state.connected || !!pending; order.textContent = pending ? '접수 확인 중…' : '＋ 과업 의뢰'; }
    const retry = document.querySelector('[data-act=retryOrder]');
    if (retry) { retry.hidden = !pending; retry.disabled = !state.connected; }
  }

  function onMessage(m) {
    switch (m.type) {
      case 'snapshot':
        setConn('연결됨', 'ok');
        state.classes = m.classes;
        state.defaultCwd = m.defaultCwd;
        state.doneTasks = m.doneTasks;
        state.agents = new Map(m.agents.map((a) => [a.id, normalizeAgent(a, state.doneTasks)]));
        state.logs = m.logs;
        state.doneTasks = m.doneTasks;
        if (state.selected && !state.agents.has(state.selected)) state.selected = null;
        if (!state.selected && m.agents[0]) state.selected = m.agents[0].id;
        for (const l of lanes.values()) l.remove();
        lanes.clear();
        renderAll();
        $('#log').innerHTML = '';
        state.logs = [];
        m.logs.forEach(addLog);
        state.unread = 0; updateLogButton();
        for (const [id, pending] of Object.entries(state.pending)) {
          if (state.agents.has(id)) send({ type: 'order', id, text: pending.text, requestId: pending.requestId });
          else { delete state.pending[id]; persistDrafts(); }
        }
        break;
      case 'agent':
        state.agents.set(m.agent.id, normalizeAgent(m.agent, state.doneTasks));
        if (!state.selected) state.selected = m.agent.id;
        renderAll();
        break;
      case 'agentRemoved':
        state.agents.delete(m.id);
        lanes.get(m.id)?.remove();
        lanes.delete(m.id);
        if (state.selected === m.id) state.selected = state.agents.keys().next().value ?? null;
        renderAll();
        break;
      case 'log': addLog(m.entry); break;
      case 'cue': engine?.play(m, lanes.get(m.id), state.agents.get(m.id)); break;
      case 'doneTasks':
        state.doneTasks = m.doneTasks;
        for (const [id, agent] of state.agents) state.agents.set(id, normalizeAgent(agent, state.doneTasks));
        renderAll();
        break;
      case 'pty': if (term.id === m.id) term.xt.write(m.data); break;
      case 'ptyReplay': if (term.id === m.id) { term.xt.reset(); term.xt.write(m.data); } break;
      case 'orderAccepted': {
        const pending = state.pending[m.id];
        if (!pending || pending.requestId !== m.requestId) break;
        if (state.drafts[m.id] === pending.text) {
          state.drafts[m.id] = '';
          if (state.selected === m.id && $('#order-text')) $('#order-text').value = '';
        }
        delete state.pending[m.id];
        persistDrafts();
        $('#order-feedback').textContent = '과업을 접수했어요. 진행 중이면 대기열에 보관됩니다.';
        renderConnection();
        break;
      }
      case 'error':
        if (m.requestId) for (const [id, pending] of Object.entries(state.pending)) {
          if (pending.requestId === m.requestId) delete state.pending[id];
        }
        persistDrafts(); renderConnection(); toast(m.message); break;
    }
  }

  // ───────── 렌더링 ─────────
  function renderAll() {
    renderStats();
    renderParty();
    renderField();
    renderOrder();
    renderQuest();
    renderGuild();
    renderConnection();
    renderSelection();
    applyView();
  }

  function renderStats() {
    const list = [...state.agents.values()];
    $('#stat-active').textContent = list.filter((a) => a.status === 'working').length;
    $('#stat-total').textContent = list.length;
    $('#stat-done').textContent = state.doneTasks.filter((t) => t.result === 'done').length;
    const waiting = list.filter((a) => a.status === 'waiting');
    const reviews = state.doneTasks.filter((t) => t.result === 'review' && state.agents.has(t.agentId));
    $('#waiting-count').textContent = waiting.length;
    $('#btn-waiting').disabled = !waiting.length;
    $('#btn-waiting').classList.toggle('needs-attention', !!waiting.length);
    $('#review-count').textContent = reviews.length;
    $('#btn-reviews').disabled = !reviews.length;
  }

  function renderParty() {
    const list = [...state.agents.values()];
    $('#party-count').textContent = `(${list.length})`;
    $('#party').innerHTML = list.map((a) => {
      const c = state.classes[a.cls] || {};
      const st = STATUS[a.status];
      return `<button type="button" aria-pressed="${a.id === state.selected}" aria-label="${esc(a.name)} · ${esc(st.label)}" class="card ${a.id === state.selected ? 'selected' : ''} ${a.status === 'offline' ? 'off' : ''}" data-id="${a.id}">
        <i class="dot" style="background:${st.color}" title="${st.label}"></i>
        <div class="portrait" data-edit title="클릭해서 ${esc(a.name)}의 설정 바꾸기">${portraitImg(a.cls, c.label)}</div>
        <div class="name">${esc(a.name)}</div>
        <div class="sub">${esc(c.label)}</div>
        <div class="sub status-label">${st.label}${a.queue.length ? ` · 대기 ${a.queue.length}` : ''}</div>
      </button>`;
    }).join('') + `<button type="button" class="card add" id="btn-hire" data-online><span><b>＋</b>에이전트 고용</span></button>`;
  }

  // ───────── 장면 배치 ─────────
  // 배경 이미지를 페이지 뒤 전체에 cover 크기로 깔고(왼쪽·아래 기준 → 길드 건물과 풀밭 유지),
  // 유닛 영역(#field-zone)이 이미지의 어느 % 구간에 보이는지 계산해 그 안의 풀밭에 유닛을 세운다.
  // 배경 이미지 기준 위치(%)는 팩 scene에서 온다: grassTop = 풀밭이 시작되는 높이, houseRight = 길드 건물 오른쪽 끝
  const sceneGeo = () => engine?.scene || { size: [2, 1], grassTop: 40, houseRight: 0 };
  const geo = { zone: null, unitH: 7, plateH: 2.5 };

  const MAX_ZOOM = 1.2; // 넓은 화면에서 아래 레터박스를 줄이려고 허용하는 최대 확대 (1 = 확대 없음)
  function layoutScene() {
    const clip = $('#scene-clip'), scene = $('#scene');
    const docW = document.documentElement.clientWidth;
    const zr = $('#field-zone').getBoundingClientRect();
    const zoneTop = zr.top + scrollY, zoneBottom = zr.bottom + scrollY;
    // 장면(배경 전체)은 원본 비율을 지킨 채 다 보이게 그린다. 늘려 확대하거나 잘라내지 않고, 남는 곳은 검은 레터박스(html 배경).
    //  - 넓은 화면: 페이지 높이(최소 유닛 영역 아래까지) 안에 맞추고 가로 가운데·위쪽 기준. 화면 비율에 따라 양옆 또는 아래가 빈다 (아래는 MAX_ZOOM만큼 줄임)
    //  - 좁은 화면(세로 배치): 유닛 영역이 배경 비율 상자(style.css)라 그 상자에 맞춘다
    const narrow = docW <= 900;
    const coverH = narrow ? zoneBottom + 10 : Math.max(innerHeight, zoneBottom + 10);
    const [imgW, imgH] = sceneGeo().size, ratio = imgW / imgH;
    // 화면이 배경보다 세로로 길면(일반 16:9·16:10 모니터) 아래 레터박스가 커지므로,
    // 화면 폭의 MAX_ZOOM배까지는 키워 아래를 더 덮는다. 넘치는 부분은 전장 오른쪽 끝을 잘라 길드 건물을 남긴다
    const w = narrow ? docW : Math.min(coverH * ratio, docW * MAX_ZOOM), h = w / ratio;
    const left = Math.max(0, (docW - w) / 2), top = narrow ? zoneBottom - h : 0;
    clip.style.width = `${docW}px`;
    clip.style.height = `${coverH}px`;
    scene.style.width = `${w}px`;
    scene.style.left = `${left}px`;
    scene.style.top = `${top}px`;
    document.body.style.setProperty('--house-w', `${left + (sceneGeo().houseRight / 100) * w}px`);

    const toX = (px) => ((px - left) / w) * 100, toY = (py) => ((py - top) / h) * 100;
    const u = Math.min(w / 100, docW * 0.0075); // CSS의 --u와 동일
    // 화면에 맞는 기본 배율을 정하고, 줄 수에 따른 완만한 축소는 slotsFor에서 적용한다.
    // 실제 배율은 인원수에 맞춰 slotsFor에서 정한다(다 안 들어가면 한 단계씩 줄임)
    const spriteScale = 0.7;
    geo.maxSc = (u < 8.5 ? 1.25 : u < 18 ? 2.25 : 3.25) * spriteScale;
    geo.minSc = geo.maxSc * 0.8;
    geo.scaleStep = geo.maxSc * 0.05;
    geo.w = w;
    geo.centerX = toX(docW / 2);
    geo.h = h;
    geo.plateH = (24 / h) * 100;            // 발 아래 이름표 높이
    geo.edge = ((12 * u + 16) / w) * 100;   // 몬스터 아래 행동 설명(최대 폭 24u)의 절반 — 오른쪽 끝에서 잘리지 않게
    geo.zone = { l: toX(zr.left), r: toX(zr.right), t: toY(zoneTop), b: toY(zoneBottom) };
    renderField();
  }

  function slotsFor(n) {
    const z = geo.zone;
    if (!z || !n) return [];
    const xa = Math.max(z.l, sceneGeo().houseRight) + 3, xr = Math.min(z.r, 100) - Math.max(4, geo.edge || 0);
    const span = Math.max(10, xr - xa);
    const heroL = xa, heroR = xa + span * 0.4, monL = xa + span * 0.58, monR = xr;
    // 위에서부터 3·2·3 포메이션. 8명을 넘으면 같은 패턴을 반복한다.
    const formation = [3, 2, 3];
    // 빈 자리도 남겨 두어 1~8명 사이에서는 기존 에이전트의 좌표가 바뀌지 않는다.
    const rowCounts = Array.from({ length: Math.ceil(n / 8) * 3 }, (_, row) => formation[row % 3]);
    const centerX = geo.centerX ?? (z.l + z.r) / 2;
    const middleSlots = [0.25, 0.75].sort((a, b) =>
      Math.abs(heroL + (heroR - heroL) * a - centerX) - Math.abs(heroL + (heroR - heroL) * b - centerX));
    // 공간이 부족하면 기본 크기의 5%씩, 최대 20%까지만 축소한다.
    let sc = geo.maxSc || 1, top, bot, perCol;
    for (;;) {
      geo.unitH = ((70 * sc + 16) / geo.h) * 100; // 발 위로 올라가는 높이: 스프라이트(투명 여백 제외) + 체력바
      top = Math.max(z.t + geo.unitH + 1, sceneGeo().grassTop + 2);
      bot = Math.max(top, Math.min(z.b, 100) - geo.plateH - 1.5); // 유닛 영역이 장면 아래로 넘쳐도 풀밭 안에 세운다
      perCol = Math.max(1, Math.floor((bot - top) / (geo.unitH + geo.plateH + 0.5) + 1e-6) + 1);
      const minSc = geo.minSc || 1;
      if (sc <= minSc || rowCounts.length <= perCol) break;
      sc = Math.max(minSc, sc - geo.scaleStep);
    }
    // 실제로 채워진 줄이 늘어날 때마다 15%씩 추가 축소한다.
    // 빈 자리를 예약한 3줄 자체는 인원 증가로 계산하지 않는다.
    const remainder = (n - 1) % 8 + 1;
    const occupiedRows = Math.floor((n - 1) / 8) * 3 + (remainder <= 3 ? 1 : remainder <= 5 ? 2 : 3);
    const rowScale = Math.max(0.7, 1 - (occupiedRows - 1) * 0.15);
    sc = Math.max(geo.maxSc * 0.7, sc * rowScale);
    // 발 위치는 위에서 계산한 고정 좌표를 유지하고 그림 크기만 줄인다.
    geo.unitH = ((70 * sc + 16) / geo.h) * 100;
    $('#scene').style.setProperty('--s', sc);
    const rows = rowCounts.length;
    const rowGap = rows > 1 ? (bot - top) / (rows - 1) : 0;
    return rowCounts.flatMap((count, row) => Array.from({ length: count }, (_, col) => {
      // 둘째 줄은 고정된 두 자리 중 화면 중앙에 가까운 자리를 먼저 채운다.
      const x = count === 3 ? col / 2 : middleSlots[col];
      const hy = rows === 1 ? (top + bot) / 2 : top + rowGap * row;
      return { hx: heroL + (heroR - heroL) * x, hy, mx: monL + (monR - monL) * x, my: hy - 0.5 };
    })).slice(0, n);
  }
  new ResizeObserver(layoutScene).observe($('#field-zone'));
  window.addEventListener('resize', layoutScene);

  function renderField() {
    const scene = $('#scene');
    const empty = state.agents.size === 0;
    const slots = slotsFor(state.agents.size);
    $('#empty-field').classList.toggle('hidden', !empty);
    scene.classList.toggle('no-agents', empty);
    [...state.agents.values()].forEach((a, i) => {
      let lane = lanes.get(a.id);
      if (!lane) {
        const hero = document.createElement('div');
        hero.className = 'unit hero';
        hero.dataset.id = a.id;
        hero.tabIndex = 0; hero.setAttribute('role', 'button');
        hero.innerHTML = `<div class="hpbar"><span class="tag">AI</span><span class="bar"><i></i></span></div>
          <div class="summon" aria-hidden="true"><div class="summon-art"></div></div><div class="avatar"></div><div class="plate"></div><div class="badge"></div>`;
        const monster = document.createElement('div');
        monster.className = 'unit monster gone';
        monster.innerHTML = `<div class="hpbar"><span class="bar"><i></i></span></div><div class="mon-art" role="img"></div><div class="plate"></div>`;
        const action = document.createElement('div');
        action.className = 'action-text';
        scene.append(hero, monster, action);
        const q = (el, s) => el.querySelector(s);
        lane = {
          hero, monster, action, cls: null, monKey: null, fighting: false, timers: new Set(),
          remove() { engine?.cancel(this); hero.remove(); monster.remove(); action.remove(); },
          refs: {
            bar: q(hero, '.bar i'), avatar: q(hero, '.avatar'), summon: q(hero, '.summon'), plate: q(hero, '.plate'), badge: q(hero, '.badge'),
            mBar: q(monster, '.bar i'), mArt: q(monster, '.mon-art'), mPlate: q(monster, '.plate'),
          },
        };
        lanes.set(a.id, lane);
      }
      if (!slots[i]) return; // 배치 계산 전
      lane.pos = slots[i];
      updateLane(lane, a);
    });
  }

  function place(el, x, y) {
    el.style.setProperty('--x', x);
    el.style.setProperty('--y', y);
    el.style.setProperty('--z', Math.round(y * 10));
  }

  function updateLane(lane, a) {
    const { refs, hero, monster, action, pos } = lane;
    const c = state.classes[a.cls] || {};
    const st = STATUS[a.status];
    place(hero, pos.hx, pos.hy);
    place(monster, pos.mx, pos.my);
    monster.classList.toggle('selected', a.id === state.selected);
    action.classList.toggle('selected', a.id === state.selected);
    // 현재 행동 설명은 몬스터 이름표 바로 아래에 붙인다 (다른 유닛과 겹치지 않게)
    action.style.left = `${pos.mx}%`;
    action.style.top = `${pos.my + geo.plateH + 0.6}%`;

    // 작업 중이던 장면이 끝나면 남은 지연 연출(공격 이펙트 등)을 취소한다. 이후 오는 cue(예: Stop)는 그대로 재생된다
    const active = a.status === 'working' && !!a.currentTask;
    if (lane.active && !active) engine?.cancel(lane);
    lane.active = active;
    hero.classList.toggle('selected', a.id === state.selected);
    if (lane.cls !== a.cls) {
      refs.avatar.innerHTML = engine?.heroHTML(a.cls) || '';
      lane.cls = a.cls;
    }
    engine?.applyState(lane, a);
    refs.plate.textContent = a.name;
    hero.querySelector('.tag').textContent = st.label;
    // HP = 남은 컨텍스트 (100 − 사용률). 아직 모르면 가득 찬 채 흐리게
    const used = a.context?.used;
    const hp = used == null ? 100 : 100 - used;
    refs.bar.style.width = `${hp}%`;
    refs.bar.style.background = hp > 50 ? '#4ade80' : hp > 20 ? '#facc15' : '#ef4444';
    refs.bar.parentElement.classList.toggle('dim', used == null || a.status === 'offline');
    const hpText = used == null ? '컨텍스트 측정 전' : `HP ${hp}% (컨텍스트 ${used}% 사용)`;
    refs.bar.parentElement.title = hpText;
    hero.title = `${a.name} (${c.label}) — ${st.label} · ${hpText}`;
    hero.setAttribute('aria-label', hero.title);
    hero.setAttribute('aria-pressed', a.id === state.selected);
    refs.mBar.parentElement.hidden = true;

    const fighting = !!a.currentTask && (a.status === 'working' || a.status === 'waiting');
    monster.classList.toggle('gone', !fighting);
    if (fighting) {
      const key = a.monster;
      if (lane.monKey !== key) {
        // 교체 연출은 팩의 PreToolUse 이벤트(monster swap)가 맡는다
        refs.mArt.innerHTML = engine?.monsterHTML(key) || '';
        lane.monKey = key;
      }
      const monName = engine?.monsterName(key) || '';
      refs.mArt.setAttribute('aria-label', monName);
      monster.title = a.currentTask?.text ? `${monName} — 과업: ${a.currentTask.text}` : monName;
      // 남은 작업량을 알 수 없으므로 가상의 체력/진행률은 표시하지 않는다.
      refs.mPlate.textContent = `${monName} · ${a.status === 'waiting' ? '확인 대기' : '진행 중'}`;
      action.textContent = a.status === 'waiting' ? `${refs.badge.textContent || '❗'} ${a.waitingMessage || '확인이 필요해요'}` : a.action?.text || '';
    } else {
      action.textContent = a.status === 'booting' ? '출근 준비 중…' : a.status === 'idle' && a.queue.length ? `${a.queuePaused ? '⏸️' : '⏳'} 대기열 ${a.queue.length}건${a.queuePaused ? ' · 일시정지' : ''}` : '';
    }
  }

  function renderQuest() {
    const a = state.agents.get(state.selected);
    const title = $('#quest-title');
    if (a?.currentTask) {
      title.textContent = `📋 과업: ${a.currentTask.text}`;
      title.title = a.currentTask.text;
    } else {
      title.textContent = a ? `📋 ${a.name} — 진행 중인 과업 없음` : '📋 과업을 선택하거나 의뢰해 보세요';
      title.title = '';
    }
    updateTimers();
  }

  function renderGuild() {
    const waiting = [...state.agents.values()].filter((a) => a.status === 'waiting');
    $('#recept-bubble').classList.toggle('hidden', waiting.length === 0);
    $('#guild-msg').textContent = waiting.length
      ? `${waiting.map((a) => a.name).join(', ')}이(가) 확인을 기다리고 있어요!`
      : !state.agents.size ? '어서 오세요! 동료를 고용해 보세요.'
      : [...state.agents.values()].some((a) => a.status === 'working') ? '모두 열심히 일하는 중이에요.'
      : [...state.agents.values()].every((a) => a.status === 'offline') ? '모두 퇴근했어요. 과업을 의뢰하면 자동으로 출근해요.'
      : '동료들이 다음 과업을 기다리고 있어요.';
  }

  function renderSelection() {
    const a = state.agents.get(state.selected);
    $('#selection-summary').innerHTML = a
      ? `${thumbHTML(a.cls)}<strong>${esc(a.name)}</strong><span class="status-chip ${a.status}">${STATUS[a.status].label}</span><span class="selection-detail">${esc(a.action?.text || (a.status === 'waiting' ? '요청 내용을 확인해 주세요' : '새 의뢰를 기다리고 있어요'))}</span>`
      : '<strong>첫 동료를 고용해 보세요</strong><span>동료 선택 → 과업 의뢰 → 결과 확인</span>';
  }

  function applyView() {
    document.body.dataset.panel = state.panel;
    document.body.dataset.orderView = state.orderView;
    document.querySelectorAll('button[data-panel]').forEach((button) => button.setAttribute('aria-pressed', button.dataset.panel === state.panel && (state.panel !== 'order' || button.dataset.view === state.orderView)));
    document.querySelectorAll('button[data-order-view]').forEach((button) => button.setAttribute('aria-pressed', button.dataset.orderView === state.orderView));
    document.body.classList.toggle('quiet-motion', state.quiet);
    $('#btn-motion').setAttribute('aria-pressed', state.quiet);
    $('#btn-motion').textContent = state.quiet ? '연출 최소' : '연출 기본';
  }

  function renderOrder() {
    const body = $('#order-body');
    const a = state.agents.get(state.selected);
    $('#order-target').innerHTML = a ? `→ ${esc(a.name)}` : '';
    if (!a) {
      body.innerHTML = '<p class="hint">동료를 고용하고 첫 과업을 맡겨 보세요.</p><button class="btn primary" id="btn-hire-first" data-online>＋ 첫 동료 고용</button>';
      body.dataset.for = ''; $('#results-body').innerHTML = '<p class="hint">실행이 끝나면 결과가 여기에 모여요.</p>'; return;
    }
    if (body.dataset.for !== a.id) {
      body.dataset.for = a.id;
      body.innerHTML = `
        <div data-slot="permission"></div>
        <label class="input-label" for="order-text">${esc(a.name)}에게 맡길 일</label>
        <textarea id="order-text" rows="3" maxlength="20000" placeholder="목표와 원하는 결과물을 적어 주세요. 예: README를 읽고 실행 방법을 정리해 줘."></textarea>
        <div class="row order-actions">
          <button class="btn primary" data-act="order" data-online>＋ 과업 의뢰</button>
          <button class="btn small" data-act="retryOrder" data-online hidden>접수 다시 확인</button>
          <button class="btn" data-act="terminal" data-online>터미널</button>
          <span class="agent-controls" data-slot="controls"></span>
        </div>
        <p class="hint input-help">⌘/Ctrl+Enter로 의뢰 · 초안 자동 저장</p>
        <div data-slot="detail"></div>`;
      $('#order-text').value = state.drafts[a.id] || '';
    }
    const permission = body.querySelector('[data-slot=permission]');
    setHTML(permission, a.status === 'waiting' && a.waitingKind === 'elicitation'
      ? `<section class="task waiting" aria-label="입력 요청"><strong>📝 외부 도구가 입력을 요청했어요</strong><p class="request-message">${esc(a.waitingMessage || '터미널에서 요청 내용을 확인해 주세요.')}</p><p class="hint">입력은 터미널에서 해 주세요. 취소하면 Esc를 전달합니다.</p><div class="row"><button class="btn primary" data-act="terminal" data-online>터미널에서 입력하기</button><button class="btn small" data-act="deny" data-online>취소</button></div></section>`
      : a.status === 'waiting' && a.waitingKind === 'question'
      ? `<section class="task waiting" aria-label="질문"><strong>❓ 질문에 답해 주세요</strong><p class="request-message">${esc(a.waitingMessage || '터미널에서 질문을 확인해 주세요.')}</p><p class="hint">선택지는 터미널에서 골라 주세요. 거절하면 질문을 건너뛰도록 Esc를 전달합니다.</p><div class="row"><button class="btn primary" data-act="terminal" data-online>터미널에서 답하기</button><button class="btn small" data-act="deny" data-online>건너뛰기</button></div></section>`
      : a.status === 'waiting' ? `<section class="task waiting" aria-label="확인 요청"><strong>확인이 필요해요</strong><p class="request-message">${esc(a.waitingMessage || '터미널에서 요청 내용을 확인해 주세요.')}</p><p class="hint">승인·거절은 터미널에 Enter·Esc를 전달합니다. 요청을 먼저 확인해 주세요.</p><div class="row"><button class="btn primary" data-act="terminal" data-online>요청 자세히 보기</button><button class="btn small" data-act="approve" data-online>승인</button><button class="btn small" data-act="deny" data-online>거절</button></div></section>` : '');
    setHTML(body.querySelector('[data-slot=controls]'), `${a.status === 'working' ? '<button class="btn warn" data-act="interrupt" data-online>작업 중단</button>' : ''}<button class="btn" data-act="${a.status === 'offline' ? 'summon' : 'dismiss'}" data-online>${a.status === 'offline' ? '출근' : '퇴근'}</button><button class="btn danger" data-act="fire" data-online>동료 해고</button>`);
    const subtasks = a.currentTask?.subtasks || [];
    const doneSubtasks = subtasks.filter((t) => t.done).length;
    const taskMeta = a.currentTask ? [`도구 ${a.currentTask.tools}회`, subtasks.length && `할 일 ${doneSubtasks}/${subtasks.length}`, a.subagents?.length && `🧚 소환수 ${a.subagents.length}`].filter(Boolean).join(' · ') : '';
    let html = a.currentTask ? `<div class="section-label">진행 중 · ${esc(a.action?.text || '작업 중')}</div><div class="task running"><div class="t-head"><span>${esc(taskMeta)}</span><span data-since="${a.currentTask.startedAt}"></span></div><div class="task-text">${esc(a.currentTask.text)}</div>${subtasks.length ? `<ul class="subtask-list">${subtasks.map((t) => `<li class="${t.done ? 'done' : ''}">${t.done ? '✅' : '▫️'} ${esc(t.subject || '할 일')}</li>`).join('')}</ul>` : ''}</div>` : '';
    if (!a.currentTask && a.subagents?.length) html += `<p class="hint">🧚 소환수 ${a.subagents.length}명이 아직 임무 중이에요.</p>`;
    if (a.queue.length && a.queuePaused) html += `<div class="task waiting queue-paused"><div class="t-head"><strong>⏸️ 대기열 일시정지</strong><button class="btn primary small" data-act="resumeQueue" data-online>재개</button></div><p class="hint">${esc(a.queuePaused.reason)} 뒤로 다음 과업을 보내지 않았어요. 터미널에서 상태를 확인한 뒤 재개해 주세요.</p></div>`;
    if (a.queue.length) html += '<div class="section-label">대기열</div>' + a.queue.map((q) => `<div class="task"><div class="t-head"><span>접수됨 · 대기 중</span><button class="btn small" data-act="cancelQueued" data-qid="${q.id}" data-online>취소</button></div><div class="task-text">${esc(q.text)}</div></div>`).join('');
    setHTML(body.querySelector('[data-slot=detail]'), html);
    const tasks = state.doneTasks.filter((t) => t.agentId === a.id);
    const resultHTML = tasks.length ? tasks.map((t) => `<article class="task result-card ${t.result === 'review' ? 'review' : ''}"><div class="t-head"><strong>${({ review: '결과 확인 필요', done: '완료 확인됨', interrupted: '중단됨', replaced: '다른 지시로 전환됨', failed: '실행 실패' })[t.result] || '실행 종료'}</strong><span>${fmtTime(t.endedAt)} · ${fmtDur(t.endedAt - t.startedAt)}</span></div><p class="task-text">${esc(t.text)}</p><details><summary>결과 요약과 파일</summary><p class="result-summary">${esc(t.summary || '에이전트가 결과 요약을 전달하지 않았어요. 터미널에서 실행 결과를 확인해 주세요.')}</p>${(t.files || []).length ? '<p class="hint">편집한 파일 · 링크는 현재 파일을 다운로드합니다.</p><ul class="artifact-list">' + t.files.map((file) => `<li><a href="/artifacts/${encodeURIComponent(t.id)}?path=${encodeURIComponent(file)}" download>${esc(file)}</a></li>`).join('') + '</ul>' : '<p class="hint">기록된 편집 파일이 없어요. 명령으로 생성한 파일은 작업 폴더에서 확인해 주세요.</p>'}</details><div class="row">${t.result === 'review' ? `<button class="btn primary small" data-act="confirmTask" data-task-id="${t.id}" data-online>결과 확인 · 의뢰 완료 (+5 경험치)</button>` : ''}<button class="btn small" data-act="terminal" data-online>터미널 보기</button></div></article>`).join('') : '<p class="hint">실행이 끝나면 결과 요약과 편집 파일이 여기에 모여요.</p>';
    setHTML($('#results-body'), resultHTML);
    renderConnection(); updateTimers();
  }

  function updateTimers() {
    for (const el of document.querySelectorAll('[data-since]')) el.textContent = `⏱ ${fmtDur(Date.now() - Number(el.dataset.since))}`;
    const a = state.agents.get(state.selected);
    $('#quest-meta').textContent = a?.currentTask ? `⚔️ 도구 ${a.currentTask.tools}회 · ⏱ ${fmtDur(Date.now() - a.currentTask.startedAt)}` : '';
  }
  setInterval(updateTimers, 1000);

  function updateLogButton() {
    $('#new-logs').hidden = !state.unread;
    $('#new-logs').textContent = `새 로그 ${state.unread}개 ↓`;
  }
  function appendLog(e) {
    const li = document.createElement('li');
    li.innerHTML = `<time>[${fmtTime(e.t)}]</time><span>${esc(e.icon)}</span><span class="${esc(e.level)}">${esc(e.text)}</span>`;
    $('#log').appendChild(li);
  }
  function renderLogs() {
    $('#log').innerHTML = '';
    state.logs.filter((e) => !state.logAgent || e.agentId === state.selected).forEach(appendLog);
    state.unread = 0; updateLogButton(); $('#log').scrollTop = $('#log').scrollHeight;
  }
  function addLog(e) {
    const ul = $('#log');
    const following = ul.scrollHeight - ul.scrollTop - ul.clientHeight < 32;
    state.logs.push(e); if (state.logs.length > 300) state.logs.shift();
    if (!state.logAgent || e.agentId === state.selected) {
      appendLog(e);
      const oldHeight = ul.scrollHeight;
      while (ul.children.length > 300) ul.firstChild.remove();
      if (following) ul.scrollTop = ul.scrollHeight;
      else { ul.scrollTop -= oldHeight - ul.scrollHeight; state.unread++; updateLogButton(); }
    }
    if (e.level === 'warn' || e.level === 'success') renderGuild();
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.add('hidden'), 4000);
  }

  // ───────── 상호작용 ─────────
  function select(id) {
    state.selected = id;
    renderAll();
    if (state.logAgent) renderLogs();
  }

  document.addEventListener('click', (e) => {
    const panelButton = e.target.closest('button[data-panel]');
    if (panelButton) { state.panel = panelButton.dataset.panel; if (panelButton.dataset.view) state.orderView = panelButton.dataset.view; applyView(); return; }
    const orderTab = e.target.closest('button[data-order-view]');
    if (orderTab) { state.orderView = orderTab.dataset.orderView; applyView(); return; }
    const card = e.target.closest('.card[data-id], .hero[data-id]');
    if (card && e.target.closest('.card [data-edit]')) { select(card.dataset.id); return openEdit(card.dataset.id); }
    if (card) return select(card.dataset.id);
    if (e.target.closest('#btn-hire, #btn-hire-first, #btn-hire-2, #guild-spot')) return openHire();

    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = state.selected;
    const a = state.agents.get(id);
    if (!a) return;
    switch (btn.dataset.act) {
      case 'order': return submitOrder();
      case 'retryOrder': {
        const pending = state.pending[id];
        if (pending) send({ type: 'order', id, text: pending.text, requestId: pending.requestId });
        return;
      }
      case 'confirmTask': return send({ type: 'confirmTask', id, taskId: btn.dataset.taskId });
      case 'terminal': return openTerminal(id);
      case 'fire':
        if (confirm(`${a.name}을(를) 해고할까요? 실행 중인 세션도 종료됩니다.`)) send({ type: 'fire', id });
        return;
      case 'cancelQueued': return send({ type: 'cancelQueued', id, queueId: btn.dataset.qid });
      default: return send({ type: btn.dataset.act, id });
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.id === 'order-text' && state.selected) {
      state.drafts[state.selected] = e.target.value; persistDrafts();
      $('#order-feedback').textContent = '초안을 저장했어요.';
    }
  });
  document.addEventListener('keydown', (e) => {
    const hero = e.target.closest('.hero[data-id]');
    if (hero && ['Enter', ' '].includes(e.key)) { e.preventDefault(); select(hero.dataset.id); return; }
    if (e.target.id === 'order-text' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitOrder(); }
  });

  function submitOrder() {
    const ta = $('#order-text');
    const text = ta?.value.trim(), id = state.selected;
    if (!text || !id || state.pending[id]) return;
    state.drafts[id] = ta.value;
    if (!state.connected) { persistDrafts(); toast('연결이 끊겨 있어요. 초안을 보관했어요.'); return; }
    // 확인 응답 전에는 내용을 지우지 않는다. 재연결 시 동일 ID로 재전송한다.
    const pending = { requestId: crypto.randomUUID(), text, createdAt: Date.now() };
    state.drafts[id] = text;
    state.pending[id] = pending;
    persistDrafts();
    send({ type: 'order', id, ...pending });
    $('#order-feedback').textContent = '서버의 접수 확인을 기다리고 있어요. 초안은 보관 중입니다.';
    renderConnection();
  }

  $('#btn-waiting').onclick = () => {
    const waiting = [...state.agents.values()].filter((a) => a.status === 'waiting');
    if (!waiting.length) return;
    const index = waiting.findIndex((a) => a.id === state.selected);
    state.panel = 'order'; state.orderView = 'order'; select(waiting[(index + 1) % waiting.length].id);
    $('#order-body').scrollTop = 0;
    $('#order-body [data-slot=permission] button')?.focus();
  };
  $('#btn-reviews').onclick = () => {
    const tasks = state.doneTasks.filter((t) => t.result === 'review' && state.agents.has(t.agentId));
    if (!tasks.length) return;
    const index = tasks.findIndex((t) => t.agentId === state.selected);
    state.panel = 'order'; state.orderView = 'results'; select(tasks[(index + 1) % tasks.length].agentId);
  };
  $('#btn-motion').onclick = () => {
    state.quiet = !state.quiet; applyView();
    try { localStorage.setItem('jimusho.quiet', JSON.stringify(state.quiet)); } catch {}
  };
  $('#new-logs').onclick = () => { $('#log').scrollTop = $('#log').scrollHeight; state.unread = 0; updateLogButton(); };
  $('#log').addEventListener('scroll', () => { if ($('#log').scrollHeight - $('#log').scrollTop - $('#log').clientHeight < 32) { state.unread = 0; updateLogButton(); } });
  $('#log-filter').onchange = (e) => { state.logAgent = e.target.checked; renderLogs(); };

  // 고용 모달
  let pickedClass = 'researcher';
  function openHire() {
    if (!state.connected) { toast('연결 후 동료를 고용할 수 있어요.'); return; }
    const picker = $('#class-picker');
    picker.innerHTML = classPickerHTML(pickedClass);
    $('#hire-cwd').value = $('#hire-cwd').value || state.defaultCwd;
    $('#hire-dialog').showModal();
  }
  $('#class-picker').addEventListener('click', (e) => {
    const opt = e.target.closest('.class-opt');
    if (!opt) return;
    pickedClass = opt.dataset.cls;
    for (const o of $('#class-picker').querySelectorAll('.class-opt')) { o.classList.toggle('on', o === opt); o.setAttribute('aria-pressed', o === opt); }
  });
  $('#hire-cancel').onclick = () => $('#hire-dialog').close();
  $('#hire-form').addEventListener('submit', (e) => {
    if (!state.connected) { e.preventDefault(); toast('연결을 기다려 주세요. 입력은 유지했어요.'); return; }
    const f = new FormData(e.target);
    send({ type: 'hire', name: f.get('name'), cls: pickedClass, role: f.get('role'), cwd: f.get('cwd'), worktree: f.get('worktree') === 'on' });
    e.target.reset();
  });

  // 에이전트 설정 모달 (파티 썸네일 클릭)
  const edit = { id: null, cls: null };
  const classPickerHTML = (picked) => Object.entries(state.classes).map(([k, c]) =>
    `<button type="button" aria-pressed="${k === picked}" class="class-opt ${k === picked ? 'on' : ''}" data-cls="${k}"><span class="pick-art">${portraitImg(k)}</span>${esc(c.label)}</button>`).join('');
  function updateEditNote() {
    const a = state.agents.get(edit.id);
    if (!a) return;
    const f = $('#edit-form');
    const notes = [];
    if (a.status !== 'offline') notes.push('지금 출근 중이라 직업·역할 지시·작업 폴더 변경은 퇴근 후 다시 출근할 때 적용돼요.');
    if (f.cwd.value.trim() && f.cwd.value.trim() !== a.cwd && a.hasHistory) notes.push('작업 폴더를 바꾸면 이전 대화 기록을 이어 가지 않고 새 세션으로 시작해요.');
    $('#edit-note').textContent = notes.join(' ');
  }
  function openEdit(id) {
    const a = state.agents.get(id);
    if (!a) return;
    edit.id = id; edit.cls = a.cls;
    const f = $('#edit-form');
    $('#edit-title').innerHTML = `${thumbHTML(a.cls)}⚙️ ${esc(a.name)} 설정`;
    f.name.value = a.name;
    f.role.value = a.role || '';
    f.cwd.value = a.cwd || '';
    $('#edit-class-picker').innerHTML = classPickerHTML(a.cls);
    updateEditNote();
    $('#edit-dialog').showModal();
  }
  $('#edit-class-picker').addEventListener('click', (e) => {
    const opt = e.target.closest('.class-opt');
    if (!opt) return;
    edit.cls = opt.dataset.cls;
    for (const o of $('#edit-class-picker').querySelectorAll('.class-opt')) { o.classList.toggle('on', o === opt); o.setAttribute('aria-pressed', o === opt); }
  });
  $('#edit-form').addEventListener('input', updateEditNote);
  $('#edit-cancel').onclick = () => $('#edit-dialog').close();
  $('#edit-form').addEventListener('submit', (e) => {
    if (!state.agents.has(edit.id)) { toast('이 동료는 이미 파티를 떠났어요.'); return; }
    if (!state.connected) { e.preventDefault(); toast('연결을 기다려 주세요. 입력은 유지했어요.'); return; }
    const f = new FormData(e.target);
    send({ type: 'updateAgent', id: edit.id, name: f.get('name'), cls: edit.cls, role: f.get('role'), cwd: f.get('cwd') });
  });

  // 실시간 로그 크게 보기: 패널의 로그 영역(#log-wrap)을 모달로 옮겼다가 닫으면 되돌린다 (스크롤·필터·새 로그 상태 유지)
  function moveLog(target) {
    const ul = $('#log');
    // DOM을 옮기면 스크롤이 처음으로 돌아가므로 '맨 아래에서 떨어진 거리'를 기억해 되살린다
    const fromBottom = ul.scrollHeight - ul.scrollTop - ul.clientHeight;
    target.appendChild($('#log-wrap'));
    ul.scrollTop = fromBottom < 32 ? ul.scrollHeight : ul.scrollHeight - ul.clientHeight - fromBottom;
  }
  $('#btn-log-expand').onclick = () => { $('#log-dialog').showModal(); moveLog($('#log-modal-body')); };
  $('#log-close').onclick = () => $('#log-dialog').close();
  $('#log-dialog').addEventListener('close', () => moveLog($('.log-panel')));

  // ───────── 터미널 ─────────
  const term = { id: null, xt: null, fit: null };
  function ensureXterm() {
    if (term.xt) return;
    term.xt = new Terminal({ fontSize: 13, cursorBlink: true, theme: { background: '#000000' }, scrollback: 5000 });
    term.fit = new FitAddon.FitAddon();
    term.xt.loadAddon(term.fit);
    term.xt.open($('#term'));
    term.xt.onData((d) => term.id && send({ type: 'ptyInput', id: term.id, data: d }));
    term.xt.onResize(({ cols, rows }) => term.id && send({ type: 'resize', id: term.id, cols, rows }));
    window.addEventListener('resize', () => $('#term-dialog').open && term.fit.fit());
  }
  function openTerminal(id) {
    const a = state.agents.get(id);
    if (!a) return;
    if (a.status === 'offline') return toast(`${a.name}은(는) 퇴근 상태예요. 먼저 출근시켜 주세요.`);
    $('#term-title').innerHTML = `${thumbHTML(a.cls)}${esc(a.name)}의 터미널`;
    $('#term-dialog').showModal();
    ensureXterm();
    term.id = id;
    term.xt.reset();
    requestAnimationFrame(() => {
      term.fit.fit();
      send({ type: 'resize', id, cols: term.xt.cols, rows: term.xt.rows });
      send({ type: 'attach', id });
      term.xt.focus();
    });
  }
  $('#term-close').onclick = () => $('#term-dialog').close();
  $('#term-dialog').addEventListener('close', () => { term.id = null; });
  // Esc는 Claude Code에서 '중단' 키라서, 모달이 닫히지 않고 터미널로 전달되게 한다
  $('#term-dialog').addEventListener('cancel', (e) => e.preventDefault());

  applyView();
  renderConnection();
  // 에셋 팩을 먼저 불러온 뒤 연결한다 (그림·연출·장면 비율이 모두 팩에 있음)
  loadPack().catch((e) => {
    toast(e.message);
    return { sprites: {}, heroes: { none: {} }, monsters: { none: { name: '' } }, states: {}, events: {}, ui: {} };
  }).then((pack) => {
    engine = createEngine(pack, { scene: $('#scene'), isQuiet: () => state.quiet });
    engine.preload();
    const logo = $('#logo-img');
    if (pack.ui?.logo?.url) { logo.src = pack.ui.logo.url; logo.alt = pack.ui.logo.alt; logo.hidden = false; }
    layoutScene();
    connect();
  });
})();
