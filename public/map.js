// 지도 화면(1a): 팩 ui.map 배경 위에 방 카드 격자를 그리고, 방 만들기·이름 바꾸기·삭제(되돌리기)·동료 옮기기를 한다.
//  - 방 목록은 서버가 snapshot.rooms / {type:'rooms'}로 보내는 전체 목록(삭제된 방 포함)이다 (v4-work-plan 3.6)
//  - 확인·입력은 브라우저 confirm()/prompt() 대신 앱 안의 작은 창(#map-ask)을 쓴다
//  - 위쪽 순수 함수는 DOM을 쓰지 않아 node 테스트에서 바로 불러 쓴다 (tests/map.test.js)
import { t, getLang } from './i18n.js';
// 로비 id·방 표시 이름(로비 null → room.lobby)과 방 설정·받는 지시 보기 창은 public/room-ui.js(dev6)와 같이 쓴다
import { LOBBY_ID, roomName, openRoomSettings, openPromptView } from './room-ui.js';
import { templatesHtml, attachTemplates } from './map-templates.js'; // 1b 빈 지도 템플릿 (dev2)

export { LOBBY_ID, roomName };
export const NAME_MAX = 20; // grapheme (server/rooms.js와 같은 규칙)

const graphemes = (s) => {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) return [...new Intl.Segmenter().segment(s)].length;
  return [...s].length;
};

// 규칙이 있는 방 (로비에는 규칙 칸이 없다)
export const hasRules = (room) => !!room && room.id !== LOBBY_ID && !room.deletedAt && !!String(room.rules ?? '').trim();

// 살아 있는 방만, 로비를 맨 앞에 두고 order 순. 서버 목록에 로비가 없어도 로비는 항상 있다
export function liveRooms(rooms = []) {
  const list = (rooms || []).filter((r) => r && !r.deletedAt);
  if (!list.some((r) => r.id === LOBBY_ID)) list.push({ id: LOBBY_ID, name: null, order: 0 });
  return list.sort((a, b) => (a.id === LOBBY_ID ? -1 : b.id === LOBBY_ID ? 1 : (a.order ?? 0) - (b.order ?? 0)));
}

// 동료가 있는 방: 없거나, 없는 방이거나, 삭제된 방이면 로비
export function roomIdOf(agent, rooms = []) {
  const id = agent?.roomId;
  return id && (rooms || []).some((r) => r.id === id && !r.deletedAt) ? id : LOBBY_ID;
}

// 방별 동료 목록 { roomId: [agent, ...] } (살아 있는 방 전부 키가 있다)
export function groupAgents(agents, rooms = []) {
  const groups = Object.fromEntries(liveRooms(rooms).map((r) => [r.id, []]));
  for (const a of agents) groups[roomIdOf(a, rooms)].push(a);
  return groups;
}

// '방 옮기기 ▸' 메뉴의 미리보기 줄 → { here } | { keys: [i18n 키...], name }
//  지금 따르는 규칙(현재 방)과 옮길 방의 규칙을 비교한다. 규칙 없는 방끼리면 "규칙 변화 없음"을 붙인다
export function movePreview(agent, target, rooms = []) {
  const curId = roomIdOf(agent, rooms);
  if (target.id === curId) return { here: true };
  const cur = (rooms || []).find((r) => r.id === curId);
  if (hasRules(target)) return { keys: ['map.moveFollow'], name: roomName(target) };
  return { keys: hasRules(cur) ? ['map.moveNoRules'] : ['map.moveNoRules', 'map.moveNoChange'] };
}
export function movePreviewText(agent, target, rooms) {
  const p = movePreview(agent, target, rooms);
  if (p.here) return t('map.moveHere');
  const [first, ...rest] = p.keys;
  return t(first, { name: p.name }) + rest.map((k) => ` (${t(k)})`).join('');
}

// 방 이름 검사 → null(통과) | i18n 키. 서버도 같은 규칙으로 다시 검사한다
export function nameError(name, rooms = [], exceptId = null) {
  const s = String(name ?? '').trim();
  if (!s) return 'map.errEmpty';
  if (/[\r\n#]/.test(s)) return 'map.errChars';
  if (graphemes(s) > NAME_MAX) return 'map.errLong';
  const low = s.toLocaleLowerCase();
  if (liveRooms(rooms).some((r) => r.id !== exceptId && roomName(r).toLocaleLowerCase() === low)) return 'map.errDup';
  return null;
}

// 한국어 주격 조사: 받침 있는 한글로 끝나면 '이', 숫자는 읽는 소리(영·일·삼·육·칠·팔·십은 받침), 그 밖은 '가'
const josaGa = (s) => {
  const last = String(s).trim().slice(-1);
  if (/\d/.test(last)) return '013678'.includes(last) ? '이' : '가';
  const c = last.charCodeAt(0);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '이' : '가';
};
// 삭제 확인창 문구 (v4-final 4.4). 동료가 없거나 규칙이 없으면 해당 문장을 뺀다
export function deleteConfirmText(room, members) {
  const name = roomName(room);
  if (!members.length) return t('map.deleteConfirmEmpty', { name });
  const names = members.map((a) => a.name).join(', ');
  const who = getLang() === 'ko' ? names + josaGa(names) : names;
  return t(hasRules(room) ? 'map.deleteConfirm' : 'map.deleteConfirmMove', { name, who });
}

// ───────── 화면 ─────────
// deps: { send, getAgents():Map, getRooms():[], portraitImg(hero,alt), heroName(hero), statusOf(agent)→{color,label},
//         openHire(roomId), isConnected() }
export function createMap(deps) {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dialog = $('#map-dialog'), body = $('#map-body'), menu = $('#map-menu'), ask = $('#map-ask'), toastEl = $('#map-toast');
  // menu: null | { kind:'room', roomId } | { kind:'agent', agentId }
  const ui = { menu: null, anchor: null, ask: null, undo: null };

  const rooms = () => deps.getRooms() || [];
  const agents = () => [...deps.getAgents().values()];
  const findRoom = (id) => liveRooms(rooms()).find((r) => r.id === id);

  function open() { dialog.showModal(); render(); body.scrollTop = 0; }
  function close() { closeMenu(); dialog.close(); }

  function render() {
    if (!dialog.open) return;
    const list = liveRooms(rooms());
    const groups = groupAgents(agents(), rooms());
    const online = deps.isConnected() ? '' : ' disabled';
    const cards = list.map((r) => {
      const members = groups[r.id];
      const lobby = r.id === LOBBY_ID, name = roomName(r);
      const people = members.map((a) => {
        const st = deps.statusOf(a);
        const label = esc(t('map.portraitLabel', { name: a.name, status: st.label }));
        return `<button type="button" class="map-agent${a.status === 'offline' ? ' off' : ''}" data-map-agent="${esc(a.id)}" title="${label}" aria-label="${label}" aria-haspopup="menu">`
          + `<span class="map-portrait">${deps.portraitImg(a.hero, '')}</span><i class="dot" style="background:${st.color}"></i><span class="map-agent-name">${esc(a.name)}</span></button>`;
      }).join('');
      return `<section class="room-card${lobby ? ' lobby' : ''}" data-room="${esc(r.id)}" aria-label="${esc(name)}">
        <header class="room-head">
          <h3 class="room-name">${esc(name)}</h3>
          ${hasRules(r) ? `<span class="room-rules" title="${esc(t('map.rulesBadge'))}" aria-label="${esc(t('map.rulesBadge'))}">📜</span>` : ''}
          <span class="room-count">${esc(t('map.members', { count: members.length }))}</span>
          <button type="button" class="btn small room-more" data-map-room-menu="${esc(r.id)}" aria-haspopup="menu" aria-label="${esc(t('map.roomMenu', { name }))}" title="${esc(t('map.roomMenu', { name }))}">⋯</button>
        </header>
        <div class="room-people">${people || `<p class="room-empty">${esc(t('map.emptyRoom'))}</p>`}</div>
        <button type="button" class="btn small room-hire" data-map-hire="${esc(r.id)}"${online}>${esc(t('map.hireHere'))}</button>
      </section>`;
    }).join('');
    const intro = list.length === 1 ? `<p class="map-intro">${esc(t('map.lobbyOnly'))}${templatesHtml(esc, online)}</p>` : '';
    const html = `<div class="map-tools"><button type="button" class="btn small primary" data-map-create${online}>${esc(t('map.newRoom'))}</button></div>${intro}<div class="map-grid">${cards}</div>`;
    if (body.renderedHTML !== html) { body.innerHTML = html; body.renderedHTML = html; }
    // 열린 메뉴·입력 창의 대상이 사라졌으면 닫고, 아니면 내용을 새로 그린다 (다른 탭의 변경도 rooms 방송이 덮어쓴다)
    if (ui.menu) renderMenu();
    if (ui.ask?.roomId && !findRoom(ui.ask.roomId)) ask.close();
  }

  // ───────── 팝업 메뉴 (⋯ / 초상화 → 방 옮기기 ▸) ─────────
  function openMenu(spec, anchor) {
    ui.menu = spec; ui.anchor = anchor;
    renderMenu();
    if (!ui.menu) return;
    menu.hidden = false;
    place();
    menu.querySelector('button:not([disabled])')?.focus();
  }
  function closeMenu() {
    if (!ui.menu) return;
    ui.menu = null; menu.hidden = true; menu.innerHTML = ''; menu.renderedHTML = '';
    ui.anchor = null;
  }
  // 메뉴를 누른 버튼 아래에 붙이고, 화면 밖으로 나가면 안쪽으로 당긴다
  // 메뉴를 연 버튼 (다시 그려져 노드가 바뀌었어도 data 속성으로 다시 찾는다)
  const anchorOf = (spec) => (!spec ? null : spec.kind === 'room' ? body.querySelector(`[data-map-room-menu="${CSS.escape(spec.roomId)}"]`)
    : body.querySelector(`[data-map-agent="${CSS.escape(spec.agentId)}"]`));
  function place() {
    const r = (anchorOf(ui.menu) || ui.anchor)?.getBoundingClientRect();
    if (!r) return;
    const m = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, innerWidth - m.width - 8));
    const top = r.bottom + 4 + m.height > innerHeight - 8 ? Math.max(8, r.top - 4 - m.height) : r.bottom + 4;
    menu.style.left = `${left}px`; menu.style.top = `${top}px`;
  }
  function renderMenu() {
    const spec = ui.menu;
    let html = '';
    if (spec.kind === 'room') {
      const r = findRoom(spec.roomId);
      if (!r) return closeMenu();
      const item = (act, key, cls = '') => `<button type="button" role="menuitem" class="map-menu-item ${cls}" data-map-act="${act}">${esc(t(key))}</button>`;
      html = item('rename', 'map.rename') + (r.id === LOBBY_ID ? '' : item('settings', 'map.settings') + item('delete', 'map.delete', 'danger'));
    } else {
      const a = deps.getAgents().get(spec.agentId);
      if (!a) return closeMenu();
      const all = rooms();
      html = `<p class="map-menu-title">${esc(a.name)} · ${esc(t('map.moveTitle'))}</p>` + liveRooms(all).map((r) => {
        const here = roomIdOf(a, all) === r.id;
        return `<button type="button" role="menuitem" class="map-menu-item move${here ? ' here' : ''}" data-map-move="${esc(r.id)}"${here ? ' disabled aria-current="true"' : ''}>`
          + `<span class="move-name">${hasRules(r) ? '📜 ' : ''}${esc(roomName(r))}</span><small class="move-preview">${esc(movePreviewText(a, r, all))}</small></button>`;
      }).join('')
        + `<hr class="map-menu-sep"><button type="button" role="menuitem" class="map-menu-item" data-map-prompt="${esc(a.id)}">${esc(t('map.viewPrompt'))}</button>`;
    }
    if (menu.renderedHTML !== html) {
      const focused = document.activeElement && menu.contains(document.activeElement) ? [...menu.querySelectorAll('button')].indexOf(document.activeElement) : -1;
      menu.innerHTML = html; menu.renderedHTML = html;
      if (focused >= 0) menu.querySelectorAll('button')[focused]?.focus();
    }
  }

  // ───────── 앱 안 입력·확인 창 (#map-ask) ─────────
  // spec: { kind:'create'|'rename'|'delete', roomId? }
  function openAsk(spec) {
    ui.ask = spec;
    const r = spec.roomId && findRoom(spec.roomId);
    const input = $('#map-ask-name'), err = $('#map-ask-error');
    const del = spec.kind === 'delete';
    $('#map-ask-title').textContent = t(del ? 'map.deleteTitle' : spec.kind === 'create' ? 'map.createTitle' : 'map.renameTitle');
    $('#map-ask-text').textContent = del ? deleteConfirmText(r, groupAgents(agents(), rooms())[r.id]) : spec.kind === 'create' ? t('map.nameHint') : '';
    $('#map-ask-text').hidden = !$('#map-ask-text').textContent;
    $('#map-ask-field').hidden = del;
    input.value = spec.kind === 'rename' ? roomName(r) : '';
    input.required = !del;
    err.textContent = '';
    const ok = $('#map-ask-ok');
    ok.textContent = t(del ? 'map.deleteOk' : spec.kind === 'create' ? 'map.create' : 'map.save');
    ok.classList.toggle('danger', del); ok.classList.toggle('primary', !del);
    ask.showModal();
    (del ? $('#map-ask-cancel') : input).focus();
    if (!del) input.select();
  }
  function submitAsk() {
    const spec = ui.ask;
    if (!spec) return;
    const r = spec.roomId && findRoom(spec.roomId);
    if (spec.kind === 'delete') {
      if (r && deps.send({ type: 'deleteRoom', roomId: r.id })) showUndo(r);
      return ask.close();
    }
    const name = $('#map-ask-name').value.trim();
    if (spec.kind === 'rename' && name === roomName(r)) return ask.close();
    const errKey = nameError(name, rooms(), spec.kind === 'rename' ? spec.roomId : null);
    if (errKey) { $('#map-ask-error').textContent = t(errKey); $('#map-ask-name').focus(); return; }
    const sent = spec.kind === 'create' ? deps.send({ type: 'createRoom', name }) : deps.send({ type: 'updateRoom', roomId: spec.roomId, name });
    if (sent) ask.close();
  }

  // ───────── 지도 안 토스트 (모달 위에 보여야 해서 #map-dialog 안에 둔다) ─────────
  function showToast(text, undoRoom = null) {
    clearTimeout(ui.undo?.timer);
    toastEl.innerHTML = `<span>${esc(text)}</span>` + (undoRoom ? `<button type="button" class="btn small" data-map-undo>${esc(t('map.undo'))}</button>` : '');
    toastEl.hidden = false;
    ui.undo = { roomId: undoRoom?.id ?? null, timer: setTimeout(hideToast, undoRoom ? 10000 : 4000) };
  }
  function hideToast() { clearTimeout(ui.undo?.timer); ui.undo = null; toastEl.hidden = true; toastEl.innerHTML = ''; }
  const showUndo = (room) => showToast(t('map.deleted', { name: roomName(room) }), room);
  // 마우스를 올려 둔 동안은 되돌리기 토스트가 사라지지 않는다
  toastEl.addEventListener('mouseenter', () => clearTimeout(ui.undo?.timer));
  toastEl.addEventListener('mouseleave', () => { if (ui.undo) ui.undo.timer = setTimeout(hideToast, 4000); });

  // ───────── 이벤트 ─────────
  body.addEventListener('click', (e) => {
    const roomMenu = e.target.closest('[data-map-room-menu]');
    if (roomMenu) {
      const same = ui.menu?.kind === 'room' && ui.menu.roomId === roomMenu.dataset.mapRoomMenu;
      closeMenu();
      if (!same) openMenu({ kind: 'room', roomId: roomMenu.dataset.mapRoomMenu }, roomMenu);
      return;
    }
    const agent = e.target.closest('[data-map-agent]');
    if (agent) {
      const same = ui.menu?.kind === 'agent' && ui.menu.agentId === agent.dataset.mapAgent;
      closeMenu();
      if (!same) openMenu({ kind: 'agent', agentId: agent.dataset.mapAgent }, agent);
      return;
    }
    closeMenu();
    const hire = e.target.closest('[data-map-hire]');
    if (hire) return deps.openHire(hire.dataset.mapHire);
    if (e.target.closest('[data-map-create]')) return openAsk({ kind: 'create' });
  });
  menu.addEventListener('click', (e) => {
    const spec = ui.menu;
    const move = e.target.closest('[data-map-move]');
    if (move && spec?.kind === 'agent') {
      if (!move.disabled) deps.send({ type: 'moveAgent', id: spec.agentId, roomId: move.dataset.mapMove });
      return closeMenu();
    }
    const prompt = e.target.closest('[data-map-prompt]');
    if (prompt) { closeMenu(); return openPromptView(prompt.dataset.mapPrompt); }
    const act = e.target.closest('[data-map-act]')?.dataset.mapAct;
    if (!act || spec?.kind !== 'room') return;
    const roomId = spec.roomId;
    closeMenu();
    if (act === 'rename') openAsk({ kind: 'rename', roomId });
    else if (act === 'delete') openAsk({ kind: 'delete', roomId });
    else if (act === 'settings') openRoomSettings(roomId);
  });
  // 메뉴 안 위아래 화살표로 항목 이동
  menu.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const items = [...menu.querySelectorAll('button:not([disabled])')];
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    e.preventDefault();
  });
  toastEl.addEventListener('click', (e) => {
    if (!e.target.closest('[data-map-undo]') || !ui.undo?.roomId) return;
    if (deps.send({ type: 'restoreRoom', roomId: ui.undo.roomId })) hideToast();
  });
  attachTemplates({ body, send: deps.send, getRooms: rooms, notify: (text) => showToast(text) }); // 1b 빈 지도 템플릿 (dev2)
  $('#map-close').onclick = close;
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close(); // 바깥(배경) 클릭으로 닫기
    else if (ui.menu && !menu.contains(e.target) && !body.contains(e.target)) closeMenu();
  });
  // Esc: 메뉴가 열려 있으면 메뉴만 닫는다. cancel 이벤트는 사용자 활성화가 없으면 취소되지 않아 keydown에서 먼저 막는다
  const escMenu = (e) => {
    if (!ui.menu) return false;
    e.preventDefault(); e.stopPropagation();
    const back = anchorOf(ui.menu); closeMenu();
    back?.focus();
    return true;
  };
  dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') escMenu(e); });
  dialog.addEventListener('cancel', escMenu);
  dialog.addEventListener('close', () => { closeMenu(); hideToast(); });
  body.addEventListener('scroll', () => closeMenu(), { passive: true });
  addEventListener('resize', () => { if (ui.menu) place(); });
  $('#map-ask-form').addEventListener('submit', (e) => { e.preventDefault(); submitAsk(); });
  $('#map-ask-name').addEventListener('input', () => { $('#map-ask-error').textContent = ''; });
  $('#map-ask-cancel').onclick = () => ask.close();
  ask.addEventListener('close', () => { ui.ask = null; });

  return {
    open, close, render,
    get isOpen() { return dialog.open; },
    // 지도가 열려 있을 때 서버 오류는 모달 뒤의 전역 토스트 대신 지도 안에 보여 준다
    showError(text) { if (dialog.open) showToast(text); },
  };
}
