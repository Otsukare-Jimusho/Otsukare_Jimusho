// 방(워크스페이스) 화면: 방 설정 패널 · 고용 창 `방` 드롭다운 · 파티 카드 방 칩 · 받는 지시 보기 (기획서 v4 4.5·4.6)
//  - app.js는 initRoomUI(ctx)로 상태·send·toast·hire를 넘기고, renderAll()에서 refreshRoomUI()를 부른다
//  - 지도 화면(public/map.js, dev5)은 openRoomSettings(roomId)를 부른다
//  - 서버 계약(업무 계획 3.5·3.6): state.rooms(snapshot.rooms / {type:'rooms'}), 에이전트 공개 필드
//    roomId · rulesPending · promptState · injected · recordedPrompt · promptPending · promptInjected (1.5). 저장 후 적용 인원은 화면이 rooms+agents로 계산한다
//  - 이 파일 최상위에서는 DOM을 만지지 않는다 (순수 함수는 node 테스트에서 불러 쓴다)
import { t, tx } from './i18n.js';

export const LOBBY_ID = 'lobby';
export const RULES_MAX = 4000; // server/rooms.js와 같은 값
export const NAME_MAX = 20; // grapheme
const FAKE_LINE = [/^\[\s*오츠카레 사무소\s*·/, /^\[\s*otsukare jimusho\s*·/i, /^===\s*방 규칙/, /^===\s*room rules/i];
const EXAMPLES = ['conclusion', 'polite', 'planFirst', 'dont'];
const BLANK = '___';
const NAME_BAD = new RegExp(`[\r\n${String.fromCharCode(0x2028, 0x2029)}#]`); // 줄바꿈 문자(LS/PS 포함)와 # (server/rooms.js와 같음)

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemeCount = (s) => (segmenter ? [...segmenter.segment(s)].length : [...s].length);
const fmtNum = (n) => Number(n).toLocaleString('en-US');

// ───────── 순수 함수 (테스트 대상) ─────────
const LOBBY = { id: LOBBY_ID, name: null, order: 0 };
// 살아 있는 방 목록(로비 먼저, order 순). 서버가 아직 rooms를 보내지 않으면 로비만
export function liveRooms(rooms) {
  const list = (Array.isArray(rooms) ? rooms : []).filter((r) => r && !r.deletedAt);
  if (!list.some((r) => r.id === LOBBY_ID)) list.unshift(LOBBY);
  return list.sort((a, b) => (a.id === LOBBY_ID ? -1 : b.id === LOBBY_ID ? 1 : (a.order ?? 0) - (b.order ?? 0)));
}
export const roomName = (room) => (!room || room.id === LOBBY_ID ? room?.name || t('room.lobby') : room.name);
// 동료가 실제로 있는 방: 없거나, 없는 방이거나, 삭제된 방이면 로비 (server/rooms.js roomIdOf와 같은 규칙)
export function roomOfAgent(agent, rooms) {
  const room = agent?.roomId && (rooms || []).find((r) => r.id === agent.roomId);
  return room && !room.deletedAt ? room : (rooms || []).find((r) => r.id === LOBBY_ID) || LOBBY;
}
export const membersOf = (roomId, agents) => [...agents].filter((a) => (a.roomId || LOBBY_ID) === roomId);

// 규칙 입력 정리: 서버 validateRules와 같은 정규화 (줄바꿈 \n, 앞뒤 공백 제거)
export const normalizeRules = (text) => String(text ?? '').replace(/\r\n?/g, '\n').trim();
// 화면에서 먼저 막는 검사. 서버도 같은 검사를 한다. 통과하면 null, 아니면 메시지 키
export function checkName(name) {
  const v = String(name ?? '').trim();
  if (!v) return 'room.err.nameEmpty';
  if (NAME_BAD.test(v)) return 'room.err.nameChars';
  if (graphemeCount(v) > NAME_MAX) return 'room.err.nameTooLong';
  return null;
}
export function checkRules(text) {
  const rules = normalizeRules(text);
  if (rules.length > RULES_MAX) return 'room.err.rulesTooLong';
  if (rules.split('\n').some((l) => FAKE_LINE.some((re) => re.test(l.trimStart())))) return 'room.err.rulesFake';
  return null;
}

// 저장 후 안내: 이 방 동료를 일하는(출근한) 동료와 퇴근한 동료로 나눈다
export function applySummary(roomId, agents) {
  const list = membersOf(roomId, agents);
  const off = list.filter((a) => a.status === 'offline').length;
  return { total: list.length, active: list.length - off, off };
}
export function summaryText(kind, roomId, agents, rev) {
  const s = applySummary(roomId, agents);
  const head = kind === 'revert' ? t('room.reverted', { rev }) : t('room.saved');
  if (!s.total) return `${head} ${t('room.savedNobody')}`;
  const parts = [];
  if (s.active) parts.push(t('room.savedActive', { count: s.active }));
  if (s.off) parts.push(t('room.savedOff', { count: s.off }));
  return `${head} ${t('room.savedApplied', { count: s.total, detail: parts.join(', ') })}`;
}

// 파티 카드 칩 상태. pending: null | 'rules'(새 규칙 대기) | 'release'(규칙 해제 대기 — 로비로 옮겼거나 방 규칙을 비움)
//   | 'prompt'(바뀐 직업·추가 지시 대기) | 'promptRevert'(원래 지시로 되돌림 대기) — 1.5
//   ↻는 rulesPending || promptPending. 둘 다면 칩 문구는 방 규칙 쪽 (툴팁은 roomChipHTML이 둘 다 적는다)
export const promptPendingKind = (agent) => (!agent?.promptPending ? null : agent.promptState === 'current' ? 'promptRevert' : 'prompt');
export function chipModel(agent, rooms) {
  const room = roomOfAgent(agent, rooms);
  const pending = agent?.rulesPending ? (room.id !== LOBBY_ID && room.rules ? 'rules' : 'release') : promptPendingKind(agent);
  return { lobby: room.id === LOBBY_ID, name: roomName(room), pending };
}

// 직업·추가 지시 원본 값 비교 (server/recorded-prompt.js partsOf·sameParts와 같은 규칙: 키 순서 무시)
const partsOf = (a) => ({ job: a?.job ?? null, role: a?.role || '' });
const stable = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
  : JSON.stringify(v ?? null));
export const sameParts = (x, y) => stable(partsOf(x || {})) === stable(partsOf(y || {}));

// 지금 저장된 직업·추가 지시 (server/summon-args.js systemPromptOf와 같은 조합, 화면 언어로)
export function savedPromptOf(agent) {
  const job = agent?.job;
  const jp = job?.preset ? t(`prompt.${job.preset}`) : job?.prompt || t('prompt.custom', { name: job?.name || '' });
  return [jp, agent?.role].filter(Boolean).join('\n');
}

// 받는 지시 보기 내용
//  job: 직업·추가 지시 ({ state, text, change, fresh }) · room: 받은 방 규칙 ({ text } | null) · pending: 대기 중인 새 규칙
//  job.change (1.5, 업무 계획 5.1·5.6):
//    출근 중:
//    'pending'   — 바뀐 지시를 다음 의뢰부터 덧붙인다 (promptPending)
//    'applied'   — 바뀐 지시를 대화에 덧붙여 따르는 중 (promptInjected.parts가 지금 저장값과 같음) · injectedText에 본문
//    'revert'    — 원래 지시로 되돌렸고, 덧붙였던 지시를 무시하라는 안내가 다음 의뢰에 나간다
//    퇴근 중 (promptInjected는 보지 않는다 — 다음 출근 때 SessionStart가 다시 판단, PM 결정 11-19):
//    'nextShift'       — stale: 다음 출근 때 덧붙인다
//    'nextShiftRevert' — current인데 덧붙인 지시가 남아 있음: 다음 출근 때 원래 지시로 되돌린다고 알린다
//  job.fresh: 'button'(퇴근 중 → [새 대화로 출근]) | 'online'(출근 중 → 퇴근한 뒤 가능) | null — unknown·stale일 때만
export function promptViewModel(agent, rooms, savedPrompt = savedPromptOf(agent)) {
  const rec = agent?.recordedPrompt;
  const state = agent?.promptState || (rec ? 'current' : 'unknown');
  const job = state === 'unknown' || !rec ? { state: 'unknown', text: savedPrompt } : { state, text: rec.text || '' };
  const pi = agent?.promptInjected?.parts ? agent.promptInjected : null;
  const offline = agent?.status === 'offline';
  job.change = null;
  if (job.state === 'stale') {
    if (offline) job.change = 'nextShift';
    else if (agent?.promptPending) job.change = 'pending';
    else if (pi && sameParts(pi.parts, agent)) Object.assign(job, { change: 'applied', injectedText: pi.text || '' });
  } else if (job.state === 'current') {
    if (offline) job.change = pi ? 'nextShiftRevert' : null;
    else if (agent?.promptPending) job.change = 'revert';
  }
  job.fresh = job.state === 'current' ? null : offline ? 'button' : 'online';
  const inj = agent?.injected?.text ? agent.injected : null;
  let pending = null;
  if (agent?.rulesPending) {
    const room = roomOfAgent(agent, rooms);
    pending = room.id !== LOBBY_ID && room.rules
      ? { kind: 'rules', name: room.name, rev: room.rulesRev, rules: room.rules }
      : { kind: 'release' };
  }
  return { job, room: inj ? { text: inj.text, rev: inj.rulesRev } : null, pending };
}

// ───────── 화면 ─────────
let ctx = null; // { state, send, toast, hire }
const $ = (s) => document.querySelector(s);
const settings = { roomId: null, dirty: false, pending: null, notice: '', timer: 0, blankAck: null, conflict: false };
const view = { agentId: null };

export function initRoomUI(c) {
  ctx = c;
  const dlg = $('#room-dialog'), pv = $('#prompt-dialog');
  dlg.addEventListener('click', onSettingsClick);
  dlg.addEventListener('input', onSettingsInput);
  dlg.addEventListener('submit', (e) => { e.preventDefault(); saveSettings(); });
  // close 이벤트는 비동기로 온다 → 닫자마자 다른 방을 열었으면(지도에서 연달아 열기 등) 새 상태를 지우지 않는다
  dlg.addEventListener('close', () => { if (!dlg.open) Object.assign(settings, { roomId: null, pending: null, notice: '' }); });
  pv.addEventListener('click', (e) => {
    if (e.target === pv || e.target.closest('[data-prompt-close]')) pv.close();
    else if (e.target.closest('[data-prompt-fresh]')) startFresh();
  });
  pv.addEventListener('close', () => { if (!pv.open) view.agentId = null; });
  // 파티 카드의 방 칩: 카드 선택(app.js document 클릭)보다 먼저 받아서 받는 지시 보기를 연다. 일괄 고르기 중에는 카드 동작 그대로
  $('#party').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-room-chip]');
    if (!chip || $('#party').classList.contains('picking')) return;
    e.stopPropagation();
    openPromptView(chip.dataset.roomChip);
  }, true);
  mountHireRoomSelect();
}

// 상태가 바뀌면(app.js renderAll) 열린 창과 드롭다운을 다시 그린다
export function refreshRoomUI() {
  if (!ctx) return;
  renderHireRoomSelect();
  if ($('#room-dialog').open) {
    checkPendingSave();
    renderSettings();
  }
  if ($('#prompt-dialog').open) renderPromptView();
}

// ── 파티 카드 칩 ──
export function roomChipHTML(agent) {
  if (!ctx) return '';
  const c = chipModel(agent, ctx.state.rooms);
  const TIP = { rules: 'party.roomChipTip', release: 'party.roomChipReleaseTip', prompt: 'party.roomChipPromptTip', promptRevert: 'party.roomChipPromptRevertTip' };
  const WAIT = { rules: 'party.roomChipPending', release: 'party.roomChipRelease', prompt: 'party.roomChipPrompt', promptRevert: 'party.roomChipPromptRevert' };
  // 방 규칙과 지시가 둘 다 대기 중이면 칩 문구는 방 규칙 쪽, 툴팁에는 둘 다
  const pk = promptPendingKind(agent);
  const tips = c.pending ? [TIP[c.pending], pk && pk !== c.pending && TIP[pk]].filter(Boolean) : [];
  const tip = tips.length ? tips.map((k) => t(k)).join('\n') : t('party.roomChipOpen', { name: agent.name });
  const wait = c.pending ? t(WAIT[c.pending]) : '';
  const label = wait ? `${esc(c.name)} · <span class="room-chip-wait">${esc(wait)}</span>` : esc(c.name);
  return `<button type="button" class="room-chip${c.lobby ? ' lobby' : ''}${c.pending ? ' pending' : ''}" data-room-chip="${esc(agent.id)}" title="${esc(tip)}" aria-label="${esc(`${c.name}${wait ? ` · ${wait}` : ''} — ${t('party.roomChipOpen', { name: agent.name })}`)}">${label}</button>`;
}

// ── 고용 창 방 드롭다운 ──
// 고용 창(#hire-form .hire-only) 맨 앞에 넣는다. 정보 수정일 때는 .hire-only가 숨겨지므로 같이 숨는다 (방 옮기기는 지도에서)
function mountHireRoomSelect() {
  const box = $('#hire-form .hire-only');
  if (!box || $('#hire-room')) return;
  const label = document.createElement('label');
  label.className = 'hire-room';
  label.innerHTML = `<span id="hire-room-label"></span> <select name="roomId" id="hire-room"></select>`;
  box.prepend(label);
  $('#hire-room').addEventListener('change', (e) => { ctx.hire.roomId = e.target.value; });
  // 창이 열릴 때 hire.roomId(방 카드 ＋ 고용이면 그 방, 상단 고용 버튼이면 로비)를 기본값으로
  new MutationObserver(() => { if ($('#hire-dialog').open) renderHireRoomSelect(); })
    .observe($('#hire-dialog'), { attributes: true, attributeFilter: ['open'] });
  // 고용 후 form.reset()이 select를 첫 항목으로 되돌리므로 hire.roomId도 로비로 맞춘다
  $('#hire-form').addEventListener('reset', () => { ctx.hire.roomId = LOBBY_ID; });
  renderHireRoomSelect();
}
function renderHireRoomSelect() {
  const sel = $('#hire-room');
  if (!sel) return;
  $('#hire-room-label').textContent = t('room.field');
  const rooms = liveRooms(ctx.state.rooms);
  const want = rooms.some((r) => r.id === ctx.hire.roomId) ? ctx.hire.roomId : LOBBY_ID;
  const html = rooms.map((r) => `<option value="${esc(r.id)}">${esc(roomName(r))}${r.rules ? ' 📜' : ''}</option>`).join('');
  if (sel.renderedHTML !== html) { sel.innerHTML = html; sel.renderedHTML = html; }
  sel.value = want;
  ctx.hire.roomId = want;
}

// ── 방 설정 패널 ──
export function openRoomSettings(roomId) {
  if (!ctx) return;
  const room = (ctx.state.rooms || []).find((r) => r.id === roomId) || (roomId === LOBBY_ID ? LOBBY : null);
  if (!room || room.deletedAt) { ctx.toast(t(room ? 'room.err.deleted' : 'room.err.notFound')); return; }
  Object.assign(settings, { roomId, dirty: false, pending: null, notice: '', blankAck: null, conflict: false });
  const dlg = $('#room-dialog');
  dlg.renderedFor = null; // 입력란을 새로 만든다
  renderSettings();
  if (!dlg.open) dlg.showModal();
  $('#room-name')?.focus();
}

function currentRoom() {
  return (ctx.state.rooms || []).find((r) => r.id === settings.roomId) || (settings.roomId === LOBBY_ID ? LOBBY : null);
}

function renderSettings() {
  const dlg = $('#room-dialog');
  const room = currentRoom();
  if (!room || room.deletedAt) { // 다른 탭에서 지웠다
    dlg.close();
    ctx.toast(t('room.err.deleted'));
    return;
  }
  const lobby = room.id === LOBBY_ID;
  // 입력란은 처음 열 때·언어를 바꿨을 때·저장이 끝났을 때, 또는 입력 중이 아닌데 다른 곳에서 바뀌었을 때만 다시 만든다 → 쓰던 글이 지워지지 않게
  const key = `${room.id}|${document.documentElement.lang}`;
  const shown = JSON.stringify([room.name ?? null, room.rules ?? null]);
  if (dlg.renderedFor !== key || (!settings.dirty && dlg.renderedShown !== shown)) {
    if (dlg.renderedFor === key && !settings.pending) settings.notice = t('room.changedReloaded'); // 입력 중이 아니었으면 새 내용으로 바로 바꾸고 알린다
    const keep = settings.dirty && !!$("#room-name"); // 입력 중에 언어를 바꾸면 쓰던 글을 그대로 옮긴다
    dlg.innerHTML = settingsHTML(room, lobby, keep ? $('#room-name').value : room.name ?? '', keep ? $('#room-rules')?.value ?? '' : room.rules ?? '');
    dlg.renderedFor = key; dlg.renderedShown = shown;
  }
  // 입력 중에 다른 곳(다른 탭·다른 사람)에서 이 방 이름·규칙이 바뀌었다 → 쓰던 글은 그대로 두고 안내와 [새 내용 불러오기]
  settings.conflict = settings.dirty && !settings.pending && dlg.renderedShown !== shown;
  updateSettingsStatus(room);
}

function settingsHTML(room, lobby, nameVal, rulesVal) {
  const chips = EXAMPLES.map((k) => `<button type="button" class="btn small room-example" data-room-example="${k}">${esc(t(`room.ex.${k}`))}</button>`).join('');
  return `<form method="dialog" id="room-form" novalidate>
    <h3>${esc(t('room.settingsTitle', { name: roomName(room) }))}</h3>
    <label><span>${esc(t('room.name'))}</span>
      <input id="room-name" name="name" autocomplete="off" value="${esc(nameVal)}" placeholder="${esc(lobby ? t('room.lobby') : '')}" />
      ${lobby ? `<small>${esc(t('room.lobbyNameHint'))}</small>` : ''}
    </label>
    <p class="room-err" id="room-name-err" role="alert"></p>
    ${lobby ? `<p class="hint room-lobby-note">${esc(t('room.lobbyNote'))}</p>` : `
    <label for="room-rules"><span>${esc(t('room.rules'))}</span> <small>${esc(t('hire.optional'))}</small>
      <span class="room-ver" id="room-ver"></span></label>
    <textarea id="room-rules" name="rules" rows="7" placeholder="${esc(t('room.rulesPlaceholder'))}">${esc(rulesVal)}</textarea>
    <div class="room-count-row"><small id="room-count"></small></div>
    <p class="room-err" id="room-rules-err" role="alert"></p>
    <p class="room-warn" id="room-blank-warn" role="alert"></p>
    <div class="room-examples" aria-label="${esc(t('room.examples'))}"><small>${esc(t('room.examples'))}</small> ${chips}</div>
    <ul class="room-notes">
      <li>${esc(t('room.noteRequest'))}</li>
      <li>${esc(t('room.noteScope'))}</li>
      <li>${esc(t('room.noteHabit'))}</li>
    </ul>`}
    <div class="room-conflict" id="room-conflict" role="alert" hidden><span id="room-conflict-text"></span>
      <button type="button" class="btn small" data-room-reload>${esc(t('room.reloadLatest'))}</button></div>
    <p class="room-notice" id="room-notice" role="status" aria-live="polite"></p>
    <div class="modal-actions">
      ${lobby ? '' : `<button type="button" class="btn small" id="room-revert" data-room-revert>${esc(t('room.revert'))}</button>`}
      <span class="room-spacer"></span>
      <button type="button" class="btn" data-room-close>${esc(t('common.close'))}</button>
      <button type="submit" class="btn primary" id="room-save" data-online>${esc(t('room.save'))}</button>
    </div>
  </form>`;
}

function updateSettingsStatus(room) {
  const rules = $('#room-rules');
  if (rules) {
    const n = normalizeRules(rules.value).length;
    const cnt = $('#room-count');
    cnt.textContent = t('room.rulesCount', { count: fmtNum(n), max: fmtNum(RULES_MAX) });
    cnt.classList.toggle('over', n > RULES_MAX);
    $('#room-ver').textContent = room.rulesRev ? t('room.ver', { rev: room.rulesRev }) : '';
  }
  const revert = $('#room-revert');
  if (revert) {
    revert.hidden = room.prevRules == null;
    revert.disabled = !ctx.state.connected || !!settings.pending;
    revert.title = t('room.revertTip');
  }
  const save = $('#room-save');
  if (save) {
    save.disabled = !ctx.state.connected || !!settings.pending;
    save.textContent = t(settings.blankAck != null ? 'room.saveAnyway' : 'room.save');
  }
  const warn = $('#room-blank-warn');
  if (warn) warn.textContent = settings.blankAck != null ? t('room.blankWarn') : '';
  $('#room-conflict').hidden = !settings.conflict;
  if (settings.conflict) $('#room-conflict-text').textContent = room.rulesRev ? t('room.changedElsewhereRev', { rev: room.rulesRev }) : t('room.changedElsewhere');
  $('#room-notice').textContent = settings.notice;
}

function onSettingsInput(e) {
  if (e.target.id === 'room-rules' || e.target.id === 'room-name') {
    settings.dirty = true;
    settings.notice = '';
    if (e.target.id === 'room-rules') settings.blankAck = null; // 고쳐 쓰면 빈칸 경고를 다시 판단한다
    $(`#room-${e.target.id === 'room-name' ? 'name' : 'rules'}-err`).textContent = '';
    updateSettingsStatus(currentRoom());
  }
}

function onSettingsClick(e) {
  const dlg = $('#room-dialog');
  if (e.target === dlg || e.target.closest('[data-room-close]')) { dlg.close(); return; }
  const ex = e.target.closest('[data-room-example]');
  if (ex) { insertExample(t(`room.ex.${ex.dataset.roomExample}`)); return; }
  if (e.target.closest('[data-room-revert]')) revertRules();
  if (e.target.closest('[data-room-reload]')) reloadLatest();
}

// 빈칸 위치 (없으면 -1)
export const blankAt = (text) => String(text ?? '').indexOf(BLANK);
function selectBlank(ta) {
  const at = blankAt(ta.value);
  if (at < 0) return;
  ta.focus();
  ta.setSelectionRange(at, at + BLANK.length);
}

// 예시 칩: 규칙 끝에 한 줄로 붙인다. 빈칸(___)이 있으면 그 부분을 골라 바로 고쳐 쓰게 한다
function insertExample(text) {
  const ta = $('#room-rules');
  if (!ta) return;
  const base = ta.value.replace(/\s+$/, '');
  const start = base ? base.length + 1 : 0;
  ta.value = base ? `${base}\n${text}` : text;
  ta.focus();
  const at = text.indexOf(BLANK);
  if (at >= 0) ta.setSelectionRange(start + at, start + at + BLANK.length);
  else ta.setSelectionRange(ta.value.length, ta.value.length);
  onSettingsInput({ target: ta });
}

// [새 내용 불러오기]: 쓰던 글을 버리고 지금 서버 값으로 다시 채운다
function reloadLatest() {
  Object.assign(settings, { dirty: false, blankAck: null, conflict: false, notice: t('room.reloaded') });
  $('#room-dialog').renderedFor = null;
  renderSettings();
}

function saveSettings() {
  const room = currentRoom();
  if (!room || settings.pending) return;
  const lobby = room.id === LOBBY_ID;
  const nameRaw = $('#room-name').value;
  const msg = {};
  // 로비는 이름을 비우면 언어별 기본 이름(null)으로 돌아간다
  const nameVal = nameRaw.trim();
  if (lobby && !nameVal) { if (room.name != null) msg.name = null; }
  else if (nameVal !== (room.name ?? '')) {
    const err = checkName(nameVal);
    if (err) { $('#room-name-err').textContent = t(err, { max: NAME_MAX }); $('#room-name').focus(); return; }
    msg.name = nameVal;
  }
  if (!lobby) {
    const rules = normalizeRules($('#room-rules').value);
    const err = checkRules(rules);
    if (err) { $('#room-rules-err').textContent = t(err, { max: RULES_MAX }); $('#room-rules').focus(); return; }
    if (rules !== (room.rules ?? '')) {
      // 예시 칩의 빈칸(___)이 남아 있으면 한 번 경고한다. 같은 글로 다시 누르면(그대로 저장) 저장한다
      if (blankAt(rules) >= 0 && settings.blankAck !== rules) {
        settings.blankAck = rules;
        updateSettingsStatus(room);
        selectBlank($('#room-rules'));
        return;
      }
      msg.rules = rules;
    }
  }
  if (!('name' in msg) && !('rules' in msg)) { settings.notice = t('room.noChange'); updateSettingsStatus(room); return; }
  sendPending({ type: 'updateRoom', roomId: room.id, ...msg }, { kind: 'save', rev: room.rulesRev ?? 0, name: msg.name, rulesChanged: 'rules' in msg });
}

function revertRules() {
  const room = currentRoom();
  if (!room || room.prevRules == null || settings.pending) return;
  sendPending({ type: 'revertRoomRules', roomId: room.id }, { kind: 'revert', rev: room.rulesRev ?? 0, rulesChanged: true });
}

// 서버는 성공 결과를 따로 보내지 않는다 → 다음 rooms 방송에서 rev(또는 이름)가 바뀐 것을 보고 안내한다.
// 실패하면 서버가 같은 requestId로 {type:'error'}를 돌려준다 → onRoomError가 바로 대기를 풀고 패널에 이유를 보여 준다.
// 응답이 아예 없으면(연결 끊김 등) 5초 뒤 대기를 푼다
let reqSeq = 0;
function sendPending(msg, p) {
  p.requestId = `room-${Date.now()}-${++reqSeq}`;
  if (!ctx.send({ ...msg, requestId: p.requestId })) return;
  clearTimeout(settings.timer);
  settings.pending = p;
  settings.notice = t('room.saving');
  settings.timer = setTimeout(() => { if (settings.pending === p) { settings.pending = null; settings.notice = ''; refreshRoomUI(); } }, 5000);
  updateSettingsStatus(currentRoom());
}
// app.js의 error 처리에서 부른다. 이 패널이 보낸 요청의 오류면 대기를 풀고 알맞은 칸 아래에 이유를 적는다. 처리했으면 true
export function onRoomError(m) {
  const p = settings.pending;
  if (!p || !m?.requestId || m.requestId !== p.requestId) return false;
  clearTimeout(settings.timer);
  settings.pending = null;
  settings.notice = '';
  const msg = tx(m.message);
  const box = String(m.message?.k || '').startsWith('room.err.name') ? $('#room-name-err') : $('#room-rules-err') || $('#room-name-err');
  if (box) box.textContent = msg;
  updateSettingsStatus(currentRoom());
  return true;
}
function checkPendingSave() {
  const p = settings.pending, room = currentRoom();
  if (!p || !room) return;
  const revDone = (room.rulesRev ?? 0) !== p.rev;
  const nameDone = p.name === undefined || (room.name ?? null) === p.name;
  if (p.rulesChanged ? !(revDone && nameDone) : !nameDone) return;
  clearTimeout(settings.timer);
  settings.pending = null;
  settings.dirty = false;
  settings.blankAck = null;
  $('#room-dialog').renderedFor = null; // 저장된 값으로 입력란을 다시 채운다 (되돌리기면 직전 본문)
  settings.notice = p.rulesChanged
    ? summaryText(p.kind, room.id, ctx.state.agents.values(), room.rulesRev)
    : t('room.savedName');
}

// ── 받는 지시 보기 ──
export function openPromptView(agentId) {
  if (!ctx || !ctx.state.agents.has(agentId)) return;
  view.agentId = agentId;
  renderPromptView();
  const pv = $('#prompt-dialog');
  if (!pv.open) pv.showModal();
}

function renderPromptView() {
  const pv = $('#prompt-dialog');
  const a = ctx.state.agents.get(view.agentId);
  if (!a) { pv.close(); return; }
  const vm = promptViewModel(a, ctx.state.rooms);
  const room = roomOfAgent(a, ctx.state.rooms);
  const pre = (s) => `<pre class="prompt-text">${esc(s || t('prompt.view.empty'))}</pre>`;
  const note = (key, cls = '') => `<p class="prompt-note${cls}">${esc(t(key))}</p>`;
  const CHANGE = { pending: 'prompt.view.changePending', applied: 'prompt.view.changeApplied', nextShift: 'prompt.view.changeNextShift', revert: 'prompt.view.changeRevert', nextShiftRevert: 'prompt.view.changeNextShiftRevert' };
  const jobNote = (vm.job.state === 'stale' ? note('prompt.view.stale', ' warn') : vm.job.state === 'unknown' ? note('prompt.view.unknown') : '')
    + (vm.job.change ? note(CHANGE[vm.job.change], vm.job.change === 'applied' ? ' ok' : '') : '');
  const sub = (key) => `<h5 class="prompt-sub">${esc(t(key))}</h5>`;
  const applied = vm.job.change === 'applied' ? sub('prompt.view.injectedTitle') + pre(vm.job.injectedText) : '';
  const fresh = vm.job.fresh === 'button'
    ? `<div class="prompt-fresh"><button type="button" class="btn small" data-prompt-fresh>${esc(t('prompt.view.fresh'))}</button><span class="hint">${esc(t('prompt.view.freshHint'))}</span></div>`
    : vm.job.fresh === 'online' ? `<div class="prompt-fresh">${note('prompt.view.freshOnline')}</div>` : '';
  let pending = '';
  if (vm.pending?.kind === 'rules') {
    pending = `<section class="prompt-sec pending"><h4>${esc(t('prompt.view.pending', { name: vm.pending.name, rev: vm.pending.rev }))}</h4>
      <p class="hint">${esc(t('party.roomChipTip'))}</p>${pre(vm.pending.rules)}</section>`;
  } else if (vm.pending?.kind === 'release') {
    pending = `<section class="prompt-sec pending"><h4>${esc(t('prompt.view.pendingReleaseTitle'))}</h4><p class="hint">${esc(t('prompt.view.pendingRelease'))}</p></section>`;
  }
  const html = `<div class="term-head">
      <span class="log-modal-title">${esc(t('prompt.view.title', { name: a.name }))}</span>
      <span class="term-hint">${esc(t('prompt.view.hint', { room: roomName(room) }))}</span>
      <button type="button" class="btn small" data-prompt-close>${esc(t('common.close'))}</button>
    </div>
    <div class="log-modal-body prompt-body">
      <section class="prompt-sec"><h4>${esc(t('prompt.view.job'))}</h4>${jobNote}${applied ? sub('prompt.view.recordedTitle') : ''}${pre(vm.job.text)}${applied}${fresh}</section>
      <section class="prompt-sec"><h4>${esc(vm.room ? t('prompt.view.room', { rev: vm.room.rev }) : t('prompt.view.roomTitle'))}</h4>
        ${vm.room ? pre(vm.room.text) : `<p class="hint">${esc(t('prompt.view.roomNone'))}</p>`}</section>
      ${pending}
    </div>`;
  if (pv.renderedHTML !== html) { pv.innerHTML = html; pv.renderedHTML = html; }
  const btn = pv.querySelector('[data-prompt-fresh]');
  if (btn) btn.disabled = !ctx.state.connected; // app.js renderConnection이 먼저 돌므로 여기서 직접 잠근다
}

// [새 대화로 출근] (업무 계획 5.5: WS newConversation {id}. 서버는 퇴근 중이 아니면 agent.err.freshOnline 오류)
function startFresh() {
  const a = ctx.state.agents.get(view.agentId);
  if (!a || a.status !== 'offline' || !ctx.state.connected) return;
  if (!confirm(t('prompt.view.freshConfirm', { name: a.name }))) return;
  ctx.send({ type: 'newConversation', id: a.id });
}

