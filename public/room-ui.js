// 방(워크스페이스) 화면: 방 설정 패널 · 사무소 규칙 설정 · 고용 창 `방` 드롭다운과 폴더 추천 · 파티 카드 방 칩 · 받는 지시 보기 (기획서 v4 4.5·4.6, 업무 계획 6장)
//  - app.js는 initRoomUI(ctx)로 상태·send·toast·hire를 넘기고, renderAll()에서 refreshRoomUI()를 부른다
//  - 지도 화면(public/map.js, dev5)은 openRoomSettings(roomId)와 openOfficeSettings()를 부른다
//  - 2단계: state.office(null | {rules, rulesRev, prevRules, history}) · state.roomTemplates · 방의 defaultCwd·history · 에이전트 officePending·officeInjected
//  - 서버 계약(업무 계획 3.5·3.6): state.rooms(snapshot.rooms / {type:'rooms'}), 에이전트 공개 필드
//    roomId · rulesPending · promptState · injected · recordedPrompt · promptPending · promptInjected (1.5). 저장 후 적용 인원은 화면이 rooms+agents로 계산한다
//  - 이 파일 최상위에서는 DOM을 만지지 않는다 (순수 함수는 node 테스트에서 불러 쓴다)
import { t, tx, getLang, LOCALES } from './i18n.js';

export const LOBBY_ID = 'lobby';
export const OFFICE_ID = '__office'; // 방 설정 패널을 사무소 규칙 설정으로 쓸 때의 표시 (rooms.json의 방 id가 아님)
export const RULES_MAX = 4000; // server/rooms.js와 같은 값
export const NAME_MAX = 20; // grapheme
const FAKE_LINE = [/^\[\s*오츠카레 사무소\s*·/, /^\[\s*otsukare jimusho\s*·/i, /^===\s*방 규칙/, /^===\s*room rules/i, /^===\s*사무소 규칙/, /^===\s*office rules/i];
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
//  roomId가 OFFICE_ID면 모든 동료 (사무소 규칙은 로비 포함 전원에게 간다)
export function applySummary(roomId, agents) {
  const list = roomId === OFFICE_ID ? [...agents] : membersOf(roomId, agents);
  const off = list.filter((a) => a.status === 'offline').length;
  return { total: list.length, active: list.length - off, off };
}
// kind: 'save' | 'revert'(직전 버전) | 'revertRev'(이력의 그 버전 → 새 rev, from = 고른 버전)
export function summaryText(kind, roomId, agents, rev, from) {
  const s = applySummary(roomId, agents);
  const head = kind === 'revert' ? t('room.reverted', { rev }) : kind === 'revertRev' ? t('room.revertedTo', { from, rev }) : t('room.saved');
  if (!s.total) return `${head} ${t(roomId === OFFICE_ID ? 'room.savedNobodyOffice' : 'room.savedNobody')}`;
  const parts = [];
  if (s.active) parts.push(t('room.savedActive', { count: s.active }));
  if (s.off) parts.push(t('room.savedOff', { count: s.off }));
  return `${head} ${t('room.savedApplied', { count: s.total, detail: parts.join(', ') })}`;
}

// 파티 카드 칩 상태. pending: null | 'rules'(새 규칙 대기) | 'release'(규칙 해제 대기 — 로비로 옮겼거나 방 규칙을 비움)
//   | 'prompt'(바뀐 직업·추가 지시 대기) | 'promptRevert'(원래 지시로 되돌림 대기) — 1.5
//   | 'office'(새 사무소 규칙 대기) | 'officeRelease'(사무소 규칙 해제 대기) — 2단계
//   ↻는 rulesPending || promptPending || officePending. 여럿이면 칩 문구는 방 규칙 → 지시 → 사무소 순으로 하나, 툴팁은 pendings 전부
export const promptPendingKind = (agent) => (!agent?.promptPending ? null : agent.promptState === 'current' ? 'promptRevert' : 'prompt');
export const officePendingKind = (agent, office) => (!agent?.officePending ? null : office?.rules ? 'office' : 'officeRelease');
export function chipModel(agent, rooms, office = null) {
  const room = roomOfAgent(agent, rooms);
  const pendings = [
    agent?.rulesPending ? (room.id !== LOBBY_ID && room.rules ? 'rules' : 'release') : null,
    promptPendingKind(agent),
    officePendingKind(agent, office),
  ].filter(Boolean);
  return { lobby: room.id === LOBBY_ID, name: roomName(room), pending: pendings[0] ?? null, pendings };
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
//  office (2단계): { shown, injected: {text, rev} | null, pending: {kind:'rules', rev, rules} | {kind:'release'} | null }
//    shown — 사무소 규칙이 있거나, 대화에 들어갔거나, 대기 중일 때만 절을 보여 준다 (설정하지 않은 사용자에게는 지금 그대로)
export function promptViewModel(agent, rooms, { savedPrompt = savedPromptOf(agent), office = null } = {}) {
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
  const oi = agent?.officeInjected?.text ? agent.officeInjected : null;
  const opk = officePendingKind(agent, office);
  const officePending = opk === 'office' ? { kind: 'rules', rev: office.rulesRev, rules: office.rules } : opk ? { kind: 'release' } : null;
  return {
    job, room: inj ? { text: inj.text, rev: inj.rulesRev } : null, pending,
    office: { shown: !!(office?.rules || oi || officePending), injected: oi ? { text: oi.text, rev: oi.rulesRev } : null, pending: officePending },
  };
}

// 사무소 규칙을 방 설정 패널이 다루는 모양으로 (이름 없음, 규칙 없으면 rev 0)
export function officeAsRoom(office) {
  return { id: OFFICE_ID, name: null, rules: office?.rules ?? '', rulesRev: office?.rulesRev ?? 0, prevRules: office?.prevRules ?? null, history: office?.history ?? [] };
}

// 변경 이력 목록: 최신이 위. 규칙 항목은 지금 본문과 다르면 "이 버전으로 되돌리기"를 할 수 있다
export function historyModel(history, current) {
  const curRules = current?.rules ?? '';
  return (Array.isArray(history) ? history : [])
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => h && typeof h.kind === 'string')
    .sort((x, y) => (Number(y.h.at) || 0) - (Number(x.h.at) || 0) || y.i - x.i)
    .map(({ h }) => {
      const hasRules = h.kind === 'rules' && typeof h.rules === 'string';
      return {
        kind: h.kind, at: h.at ?? null, rev: h.rev ?? null, rules: hasRules ? h.rules : null,
        current: hasRules && h.rev === current?.rulesRev,
        canRevert: hasRules && h.rev != null && h.rev !== current?.rulesRev && h.rules !== curRules,
        before: h.before ?? null, after: h.after ?? null,
      };
    });
}
// 이력 한 줄 문구
export function historyText(e, { lobby = false } = {}) {
  const none = t('room.hist.none');
  switch (e.kind) {
    case 'created': return t('room.hist.created');
    case 'rules': return e.rules ? t('room.hist.rules', { rev: e.rev ?? '?' }) : t('room.hist.rulesCleared', { rev: e.rev ?? '?' });
    case 'name': {
      const nm = (v) => (v == null ? (lobby ? t('room.lobby') : none) : v);
      return t('room.hist.name', { before: nm(e.before), after: nm(e.after) });
    }
    case 'cwd': return t('room.hist.cwd', { before: e.before || none, after: e.after || none });
    case 'deleted': return t('room.hist.deleted');
    case 'restored': return t('room.hist.restored');
    default: return e.kind;
  }
}

// 고용 창 폴더 추천 칩: 방 기본 폴더 + 소속 동료 폴더(worktree면 원래 저장소) — 중복 없이 최대 max개
const folderKey = (p) => String(p).trim().replace(/[\\/]+$/, '').replace(/\\/g, '/');
export function folderSuggestions(roomId, rooms, agents, max = 3) {
  const room = (rooms || []).find((r) => r.id === roomId && !r.deletedAt);
  // 소속은 roomOfAgent 기준: 없는 방·지운 방에 남은 동료는 로비 (server/rooms.js roomIdOf와 같음)
  const members = [...(agents || [])].filter((a) => roomOfAgent(a, rooms).id === roomId);
  const cands = [{ path: room?.defaultCwd, room: true }, ...members.map((a) => ({ path: a.worktree?.repo || a.cwd, room: false }))];
  const seen = new Set(), out = [];
  for (const c of cands) {
    if (typeof c.path !== 'string' || !c.path.trim()) continue;
    const k = folderKey(c.path);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}
// 방을 고를 때 작업 폴더 칸에 넣을 값. 사용자가 쓴 값이면 null(덮지 않음)
//  value: 지금 칸 · auto: 직전에 화면이 채운 값 · fallback: 서버 기본 폴더(창을 열 때 app.js가 채운 값) · target: 고른 방의 기본 폴더
export function folderFill({ value, auto, fallback, target }) {
  const v = String(value ?? '').trim();
  if (v && v !== auto && v !== fallback) return null;
  return target || fallback || v;
}
// 템플릿 목록에 그 이름이 있는지 (앞뒤 공백·대소문자 무시 — 서버 templateNameTaken과 같은 기준)
const nameKey = (s) => String(s ?? '').trim().normalize('NFC').toLowerCase();
export const hasTemplateNamed = (templates, name) => !!nameKey(name) && (Array.isArray(templates) ? templates : []).some((x) => nameKey(x?.name) === nameKey(name));
// 폴더 경로의 마지막 이름 (칩 글자)
export const folderLabel = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p);
const fmtTime = (at) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(LOCALES[getLang()] || undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

// ───────── 화면 ─────────
let ctx = null; // { state, send, toast, hire }
const $ = (s) => document.querySelector(s);
const settings = { roomId: null, dirty: false, pending: null, notice: '', timer: 0, blankAck: null, conflict: false, tpl: null, tplName: null, pickReq: null }; // tplName: 템플릿 이름 칸이 열려 있으면 쓰던 이름
const view = { agentId: null };
const hireFolder = { auto: null }; // 고용 창 작업 폴더 칸에 화면이 마지막으로 채운 값 (사용자가 바꾸면 그 뒤로는 덮지 않는다)

export function initRoomUI(c) {
  ctx = c;
  const dlg = $('#room-dialog'), pv = $('#prompt-dialog');
  dlg.addEventListener('click', onSettingsClick);
  dlg.addEventListener('input', onSettingsInput);
  // 템플릿 이름 칸: Enter는 방 저장(form submit)이 아니라 템플릿 저장, Esc는 창을 닫지 않고 칸만 닫는다
  dlg.addEventListener('keydown', (e) => {
    if (e.target.id !== 'room-tpl-name' || e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); saveTemplate(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeTemplateName(); }
  });
  dlg.addEventListener('submit', (e) => { e.preventDefault(); saveSettings(); });
  // close 이벤트는 비동기로 온다 → 닫자마자 다른 방을 열었으면(지도에서 연달아 열기 등) 새 상태를 지우지 않는다
  dlg.addEventListener('close', () => { if (!dlg.open) Object.assign(settings, { roomId: null, pending: null, notice: '', tpl: null, tplName: null }); });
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
  if ($('#hire-dialog')?.open) renderHireSuggest();
  if ($('#room-dialog').open) {
    if (!ctx.state.connected && settings.pickReq) settings.pickReq = null; // 끊기면 폴더 선택 응답은 오지 않는다
    checkPendingSave();
    checkTemplateSaved();
    renderSettings();
  }
  if ($('#prompt-dialog').open) renderPromptView();
}

// ── 파티 카드 칩 ──
const CHIP_TIP = {
  rules: 'party.roomChipTip', release: 'party.roomChipReleaseTip', prompt: 'party.roomChipPromptTip', promptRevert: 'party.roomChipPromptRevertTip',
  office: 'party.roomChipOfficeTip', officeRelease: 'party.roomChipOfficeReleaseTip',
};
const CHIP_WAIT = {
  rules: 'party.roomChipPending', release: 'party.roomChipRelease', prompt: 'party.roomChipPrompt', promptRevert: 'party.roomChipPromptRevert',
  office: 'party.roomChipOffice', officeRelease: 'party.roomChipOfficeRelease',
};
export function roomChipHTML(agent) {
  if (!ctx) return '';
  const c = chipModel(agent, ctx.state.rooms, ctx.state.office);
  // 여러 가지가 대기 중이면 칩 문구는 하나(c.pending), 툴팁에는 전부
  const tip = c.pendings.length ? c.pendings.map((k) => t(CHIP_TIP[k])).join('\n') : t('party.roomChipOpen', { name: agent.name });
  const wait = c.pending ? t(CHIP_WAIT[c.pending]) : '';
  const label = wait ? `${esc(c.name)} · <span class="room-chip-wait">${esc(wait)}</span>` : esc(c.name);
  return `<button type="button" class="room-chip${c.lobby ? ' lobby' : ''}${c.pending ? ' pending' : ''}" data-room-chip="${esc(agent.id)}" title="${esc(tip)}" aria-label="${esc(`${c.name}${wait ? ` · ${wait}` : ''} — ${t('party.roomChipOpen', { name: agent.name })}`)}">${label}</button>`;
}

// ── 고용 창 방 드롭다운 · 폴더 추천 ──
// 고용 창(#hire-form .hire-only) 맨 앞에 넣는다. 정보 수정일 때는 .hire-only가 숨겨지므로 같이 숨는다 (방 옮기기는 지도에서)
function mountHireRoomSelect() {
  const box = $('#hire-form .hire-only');
  if (!box || $('#hire-room')) return;
  const label = document.createElement('label');
  label.className = 'hire-room';
  label.innerHTML = `<span id="hire-room-label"></span> <select name="roomId" id="hire-room"></select>`;
  box.prepend(label);
  // 작업 폴더 칸 아래 추천 칩 (방 기본 폴더 + 이 방 동료 폴더)
  const suggest = document.createElement('div');
  suggest.className = 'cwd-suggest';
  suggest.id = 'hire-cwd-suggest';
  box.querySelector('.cwd-row')?.after(suggest);
  suggest.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cwd-suggest]');
    if (!b) return;
    $('#hire-cwd').value = b.dataset.cwdSuggest; // 사용자가 고른 값 → 방을 바꿔도 덮지 않는다
    renderHireSuggest();
  });
  $('#hire-cwd').addEventListener('input', renderHireSuggest);
  $('#hire-room').addEventListener('change', (e) => { ctx.hire.roomId = e.target.value; fillHireFolder(); renderHireSuggest(); });
  // 창이 열릴 때 hire.roomId(방 카드 ＋ 고용이면 그 방, 상단 고용 버튼이면 로비)를 기본값으로, 폴더 칸도 그 방 기본 폴더로
  new MutationObserver(() => {
    if (!$('#hire-dialog').open) return;
    renderHireRoomSelect();
    fillHireFolder();
    renderHireSuggest();
  }).observe($('#hire-dialog'), { attributes: true, attributeFilter: ['open'] });
  // 고용 후 form.reset()이 select를 첫 항목으로 되돌리므로 hire.roomId도 로비로 맞춘다
  $('#hire-form').addEventListener('reset', () => { ctx.hire.roomId = LOBBY_ID; hireFolder.auto = null; });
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
// 폴더 칸이 비었거나 직전에 화면이 채운 값일 때만 고른 방의 기본 폴더로 (방에 없으면 서버 기본 폴더로 돌아간다)
function fillHireFolder() {
  const input = $('#hire-cwd');
  if (!input || ctx.hire.editId) return;
  const room = liveRooms(ctx.state.rooms).find((r) => r.id === ctx.hire.roomId);
  const next = folderFill({ value: input.value, auto: hireFolder.auto, fallback: ctx.state.defaultCwd, target: room?.defaultCwd });
  if (next == null) return;
  input.value = next;
  hireFolder.auto = next;
}
function renderHireSuggest() {
  const box = $('#hire-cwd-suggest');
  if (!box) return;
  const list = folderSuggestions(ctx.hire.roomId, ctx.state.rooms, ctx.state.agents.values());
  const cur = $('#hire-cwd').value.trim();
  const html = list.length ? `<small>${esc(t('hire.folderSuggest'))}</small> ${list.map((s) => {
    const tip = `${s.path}\n${t(s.room ? 'hire.folderSuggestRoom' : 'hire.folderSuggestMember')}`;
    return `<button type="button" class="btn small cwd-chip${s.path === cur ? ' on' : ''}" data-cwd-suggest="${esc(s.path)}" title="${esc(tip)}" aria-label="${esc(t('hire.folderSuggestUse', { path: s.path }))}">${s.room ? '🏠 ' : ''}${esc(folderLabel(s.path))}</button>`;
  }).join('')}` : '';
  if (box.renderedHTML !== html) { box.innerHTML = html; box.renderedHTML = html; }
  box.hidden = !list.length;
}

// ── 방 설정 패널 (사무소 규칙 설정도 같은 패널) ──
export function openRoomSettings(roomId) {
  if (!ctx) return;
  const room = (ctx.state.rooms || []).find((r) => r.id === roomId) || (roomId === LOBBY_ID ? LOBBY : null);
  if (!room || room.deletedAt) { ctx.toast(t(room ? 'room.err.deleted' : 'room.err.notFound')); return; }
  openSettings(roomId);
}
// 지도 맨 위 "🏢 사무소 규칙" 카드 (public/map.js)
export function openOfficeSettings() {
  if (!ctx) return;
  openSettings(OFFICE_ID);
}
function openSettings(id) {
  Object.assign(settings, { roomId: id, dirty: false, pending: null, notice: '', blankAck: null, conflict: false, tpl: null, tplName: null, pickReq: null });
  const dlg = $('#room-dialog');
  dlg.renderedFor = null; // 입력란을 새로 만든다
  renderSettings();
  if (!dlg.open) dlg.showModal();
  (id === OFFICE_ID ? $('#room-rules') : $('#room-name'))?.focus();
}

const isOffice = () => settings.roomId === OFFICE_ID;
function currentRoom() {
  if (isOffice()) return officeAsRoom(ctx.state.office);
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
  const kind = isOffice() ? 'office' : room.id === LOBBY_ID ? 'lobby' : 'room';
  // 입력란은 처음 열 때·언어를 바꿨을 때·저장이 끝났을 때, 또는 입력 중이 아닌데 다른 곳에서 바뀌었을 때만 다시 만든다 → 쓰던 글이 지워지지 않게
  const key = `${room.id}|${document.documentElement.lang}`;
  const shown = JSON.stringify([room.name ?? null, room.rules ?? null, room.defaultCwd ?? null]);
  if (dlg.renderedFor !== key || (!settings.dirty && dlg.renderedShown !== shown)) {
    if (dlg.renderedFor === key && !settings.pending) settings.notice = t('room.changedReloaded'); // 입력 중이 아니었으면 새 내용으로 바로 바꾸고 알린다
    const keep = settings.dirty && dlg.renderedFor != null; // 입력 중에 언어를 바꾸면 쓰던 글을 그대로 옮긴다
    const val = (id, saved) => (keep && $(id) ? $(id).value : saved ?? '');
    dlg.innerHTML = settingsHTML(room, kind, { name: val('#room-name', room.name), rules: val('#room-rules', room.rules), cwd: val('#room-cwd', room.defaultCwd) });
    dlg.renderedFor = key; dlg.renderedShown = shown;
  }
  // 입력 중에 다른 곳(다른 탭·다른 사람)에서 이 방 이름·규칙·폴더가 바뀌었다 → 쓰던 글은 그대로 두고 안내와 [새 내용 불러오기]
  settings.conflict = settings.dirty && !settings.pending && dlg.renderedShown !== shown;
  showTemplateRow();
  renderHistory(room, kind);
  updateSettingsStatus(room);
}

function settingsHTML(room, kind, vals) {
  const office = kind === 'office', lobby = kind === 'lobby';
  const chips = EXAMPLES.map((k) => `<button type="button" class="btn small room-example" data-room-example="${k}">${esc(t(`room.ex.${k}`))}</button>`).join('');
  const notes = office
    ? [t('room.officeNote'), t('room.officeNoteScope'), t('room.noteRequest')]
    : [t('room.noteRequest'), t('room.noteScope'), t('room.noteHabit')];
  const nameField = office ? `<p class="hint room-office-note">${esc(t('room.officeNote'))}</p>` : `
    <label><span>${esc(t('room.name'))}</span>
      <input id="room-name" name="name" autocomplete="off" value="${esc(vals.name)}" placeholder="${esc(lobby ? t('room.lobby') : '')}" />
      ${lobby ? `<small>${esc(t('room.lobbyNameHint'))}</small>` : ''}
    </label>
    <p class="room-err" id="room-name-err" role="alert"></p>`;
  // 기본 폴더는 로비에도 둘 수 있다 (dev2 계약). 템플릿 저장은 로비 제외 (room.err.lobbyTemplate)
  const cwdField = office ? '' : `
    <label for="room-cwd"><span>${esc(t('room.cwd'))}</span> <small>${esc(t('hire.optional'))}</small></label>
    <div class="cwd-row room-cwd-row">
      <input id="room-cwd" name="defaultCwd" autocomplete="off" value="${esc(vals.cwd)}" placeholder="${esc(t('room.cwdPlaceholder'))}" />
      <button type="button" class="btn small" id="room-cwd-pick" data-room-cwd-pick>${esc(t('dir.browse'))}</button>
      <button type="button" class="btn small" id="room-cwd-clear" data-room-cwd-clear>${esc(t('room.cwdClear'))}</button>
    </div>
    <small class="room-cwd-hint">${esc(t('room.cwdHint'))}</small>
    <p class="room-err" id="room-cwd-err" role="alert"></p>`;
  return `<form method="dialog" id="room-form" novalidate>
    <h3>${esc(office ? t('room.officeTitle') : t('room.settingsTitle', { name: roomName(room) }))}</h3>
    ${nameField}
    ${lobby ? `<p class="hint room-lobby-note">${esc(t('room.lobbyNote'))}</p>` : `
    <label for="room-rules"><span>${esc(t(office ? 'room.officeRules' : 'room.rules'))}</span> <small>${esc(t('hire.optional'))}</small>
      <span class="room-ver" id="room-ver"></span></label>
    <textarea id="room-rules" name="rules" rows="7" placeholder="${esc(t(office ? 'room.officePlaceholder' : 'room.rulesPlaceholder'))}">${esc(vals.rules)}</textarea>
    <div class="room-count-row"><small id="room-count"></small></div>
    <p class="room-err" id="room-rules-err" role="alert"></p>
    <p class="room-warn" id="room-blank-warn" role="alert"></p>
    <div class="room-examples" aria-label="${esc(t('room.examples'))}"><small>${esc(t('room.examples'))}</small> ${chips}</div>
    <ul class="room-notes">${notes.slice(office ? 1 : 0).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`}
    ${cwdField}
    <div class="room-history" id="room-history"></div>
    <div class="room-conflict" id="room-conflict" role="alert" hidden><span id="room-conflict-text"></span>
      <button type="button" class="btn small" data-room-reload>${esc(t('room.reloadLatest'))}</button></div>
    <p class="room-notice" id="room-notice" role="status" aria-live="polite"></p>
    <p class="room-err" id="room-action-err" role="alert"></p>
    ${kind === 'room' ? `<div class="room-tpl-row" id="room-tpl-row" hidden>
      <label for="room-tpl-name">${esc(t('room.templateName'))}</label>
      <input id="room-tpl-name" autocomplete="off" placeholder="${esc(roomName(room))}" />
      <button type="button" class="btn small primary" id="room-tpl-ok" data-room-tpl-ok>${esc(t('room.templateSave'))}</button>
      <button type="button" class="btn small" data-room-tpl-cancel>${esc(t('room.templateCancel'))}</button>
    </div>` : ''}
    <div class="modal-actions">
      ${lobby ? '' : `<button type="button" class="btn small" id="room-revert" data-room-revert>${esc(t('room.revert'))}</button>`}
      ${kind === 'room' ? `<button type="button" class="btn small" id="room-template" data-room-template>${esc(t('room.template'))}</button>` : ''}
      <span class="room-spacer"></span>
      <button type="button" class="btn" data-room-close>${esc(t('common.close'))}</button>
      <button type="submit" class="btn primary" id="room-save" data-online>${esc(t('room.save'))}</button>
    </div>
  </form>`;
}

// 변경 이력: 접어 둔 목록. 다시 그려도 펼쳐 둔 항목은 그대로
function renderHistory(room, kind) {
  const box = $('#room-history');
  if (!box) return;
  const list = historyModel(room.history, room);
  const items = list.map((e, i) => {
    const k = `${e.kind}-${e.rev ?? ''}-${e.at ?? i}`;
    const when = e.at != null ? `<time class="room-hist-at">${esc(fmtTime(e.at))}</time>` : '';
    const line = `${when} <span class="room-hist-text">${esc(historyText(e, { lobby: kind === 'lobby' }))}</span>${e.current ? ` <span class="room-hist-cur">${esc(t('room.hist.current'))}</span>` : ''}`;
    if (!e.rules) return `<li class="room-hist-item">${line}</li>`;
    return `<li class="room-hist-item"><details data-hist-key="${esc(k)}"><summary>${line} <span class="room-hist-preview">${esc(e.rules.split('\n')[0].slice(0, 40))}</span></summary>
      <pre class="prompt-text">${esc(e.rules)}</pre>
      ${e.canRevert ? `<button type="button" class="btn small" data-room-hist-revert="${esc(e.rev)}" data-online title="${esc(t('room.hist.revertTip'))}">${esc(t('room.hist.revert'))}</button>` : ''}
    </details></li>`;
  }).join('');
  const html = `<details class="room-hist" data-hist-key="__root"><summary>${esc(list.length ? t('room.historyCount', { count: list.length }) : t('room.history'))}</summary>
    ${list.length ? `<ul class="room-hist-list">${items}</ul>` : `<p class="hint">${esc(t('room.historyEmpty'))}</p>`}</details>`;
  if (box.renderedHTML === html) return;
  const open = new Set([...box.querySelectorAll('details[open]')].map((d) => d.dataset.histKey));
  box.innerHTML = html;
  box.renderedHTML = html;
  for (const d of box.querySelectorAll('details')) if (open.has(d.dataset.histKey)) d.open = true;
}

function updateSettingsStatus(room) {
  const busy = !ctx.state.connected || !!settings.pending;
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
    revert.disabled = busy;
    revert.title = t('room.revertTip');
  }
  for (const b of document.querySelectorAll('#room-history [data-room-hist-revert]')) b.disabled = busy;
  const pick = $('#room-cwd-pick');
  if (pick) {
    pick.disabled = busy || !!settings.pickReq;
    pick.textContent = t(settings.pickReq ? 'dir.opening' : 'dir.browse');
    $('#room-cwd-clear').disabled = !$('#room-cwd').value.trim();
  }
  const tpl = $('#room-template');
  if (tpl) {
    tpl.disabled = busy || !!settings.tpl || settings.dirty;
    tpl.title = t(settings.dirty ? 'room.templateDirty' : 'room.templateTip');
    tpl.setAttribute('aria-expanded', String(settings.tplName != null));
    const ok = $('#room-tpl-ok');
    ok.disabled = busy || !!settings.tpl || settings.dirty;
    ok.title = settings.dirty ? t('room.templateDirty') : '';
  }
  const save = $('#room-save');
  if (save) {
    save.disabled = busy;
    save.textContent = t(settings.blankAck != null ? 'room.saveAnyway' : 'room.save');
  }
  const warn = $('#room-blank-warn');
  if (warn) warn.textContent = settings.blankAck != null ? t('room.blankWarn') : '';
  $('#room-conflict').hidden = !settings.conflict;
  if (settings.conflict) $('#room-conflict-text').textContent = room.rulesRev ? t('room.changedElsewhereRev', { rev: room.rulesRev }) : t('room.changedElsewhere');
  $('#room-notice').textContent = settings.notice;
}

const FIELDS = { 'room-rules': 'rules', 'room-name': 'name', 'room-cwd': 'cwd' };
function onSettingsInput(e) {
  if (e.target.id === 'room-tpl-name') { settings.tplName = e.target.value; $('#room-action-err').textContent = ''; return; } // 방 입력이 아니다 (dirty 아님)
  const f = FIELDS[e.target.id];
  if (!f) return;
  settings.dirty = true;
  settings.notice = '';
  if (f === 'rules') settings.blankAck = null; // 고쳐 쓰면 빈칸 경고를 다시 판단한다
  const err = $(`#room-${f}-err`);
  if (err) err.textContent = '';
  $('#room-action-err').textContent = '';
  updateSettingsStatus(currentRoom());
}

function onSettingsClick(e) {
  const dlg = $('#room-dialog');
  if (e.target === dlg || e.target.closest('[data-room-close]')) { dlg.close(); return; }
  const ex = e.target.closest('[data-room-example]');
  if (ex) { insertExample(t(`room.ex.${ex.dataset.roomExample}`)); return; }
  const hist = e.target.closest('[data-room-hist-revert]');
  if (hist) { revertRules(Number(hist.dataset.roomHistRevert)); return; }
  if (e.target.closest('[data-room-revert]')) revertRules();
  if (e.target.closest('[data-room-reload]')) reloadLatest();
  if (e.target.closest('[data-room-cwd-pick]')) pickRoomFolder();
  if (e.target.closest('[data-room-cwd-clear]')) { $('#room-cwd').value = ''; onSettingsInput({ target: $('#room-cwd') }); }
  if (e.target.closest('[data-room-template]')) { if (settings.tplName == null) openTemplateName(); else closeTemplateName(); }
  if (e.target.closest('[data-room-tpl-ok]')) saveTemplate();
  if (e.target.closest('[data-room-tpl-cancel]')) closeTemplateName();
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

// 기본 폴더 찾아보기: 고용 창과 같은 pickFolder (서버가 한 번에 하나만 띄운다). 응답은 app.js가 onRoomFolderPicked로 넘긴다
function pickRoomFolder() {
  if (!ctx.state.connected || settings.pickReq) return;
  settings.pickReq = `room-pick-${Date.now()}-${++reqSeq}`;
  ctx.send({ type: 'pickFolder', path: $('#room-cwd').value.trim() || ctx.state.defaultCwd, requestId: settings.pickReq });
  updateSettingsStatus(currentRoom());
}
// 이 패널이 보낸 폴더 선택의 응답이면 처리하고 true
export function onRoomFolderPicked(m) {
  if (!settings.pickReq || m?.requestId !== settings.pickReq) return false;
  settings.pickReq = null;
  if ($('#room-dialog').open && $('#room-cwd')) {
    if (m.error) $('#room-cwd-err').textContent = tx(m.error);
    else if (m.path) { $('#room-cwd').value = m.path; onSettingsInput({ target: $('#room-cwd') }); } // 취소하면 그대로
    updateSettingsStatus(currentRoom());
  }
  return true;
}

function saveSettings() {
  const room = currentRoom();
  if (!room || settings.pending) return;
  const office = isOffice(), lobby = room.id === LOBBY_ID;
  const msg = {};
  if (!office) {
    // 로비는 이름을 비우면 언어별 기본 이름(null)으로 돌아간다
    const nameVal = $('#room-name').value.trim();
    if (lobby && !nameVal) { if (room.name != null) msg.name = null; }
    else if (nameVal !== (room.name ?? '')) {
      const err = checkName(nameVal);
      if (err) { $('#room-name-err').textContent = t(err, { max: NAME_MAX }); $('#room-name').focus(); return; }
      msg.name = nameVal;
    }
  }
  if (!lobby) {
    const rules = normalizeRules($('#room-rules').value);
    let err = checkRules(rules);
    if (office && err === 'room.err.rulesTooLong') err = 'room.err.officeTooLong'; // 서버(rooms.js updateOffice)와 같은 문구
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
  // 기본 폴더: 비우면 해제(null). 절대 경로·있는 폴더인지는 서버가 본다 (room.err.cwdInvalid)
  const cwdEl = $('#room-cwd');
  if (cwdEl) {
    const cwd = cwdEl.value.trim();
    if (cwd !== (room.defaultCwd ?? '')) msg.defaultCwd = cwd || null;
  }
  if (!Object.keys(msg).length) { settings.notice = t('room.noChange'); updateSettingsStatus(room); return; }
  if (office) { sendPending({ type: 'updateOffice', rules: msg.rules }, { kind: 'save', rev: room.rulesRev ?? 0, rulesChanged: true }); return; }
  sendPending({ type: 'updateRoom', roomId: room.id, ...msg }, {
    kind: 'save', rev: room.rulesRev ?? 0, name: msg.name, rulesChanged: 'rules' in msg,
    cwd: msg.defaultCwd, cwdBefore: room.defaultCwd ?? null,
  });
}

// rev 없음: 직전 버전(prevRules) · rev: 이력의 그 버전 본문으로 새 버전
function revertRules(rev) {
  const room = currentRoom();
  if (!room || settings.pending) return;
  if (rev == null && room.prevRules == null) return;
  const msg = isOffice() ? { type: 'revertOffice' } : { type: 'revertRoomRules', roomId: room.id };
  if (rev != null) msg.rev = rev;
  sendPending(msg, { kind: rev != null ? 'revertRev' : 'revert', from: rev, rev: room.rulesRev ?? 0, rulesChanged: true });
}

// [템플릿으로 저장]: 패널 안 이름 칸을 연다 (기본값은 방 이름). 저장된 이름·규칙·기본 폴더를 템플릿으로 (서버가 roomTemplates를 방송한다)
function openTemplateName() {
  const room = currentRoom();
  if (!room || isOffice() || room.id === LOBBY_ID || settings.dirty || settings.tpl) return;
  settings.tplName = room.name ?? '';
  showTemplateRow();
  const input = $('#room-tpl-name');
  input.focus();
  input.select();
}
function closeTemplateName() {
  settings.tplName = null;
  showTemplateRow();
  $('#room-template')?.focus();
}
// 입력란을 다시 만들어도(renderSettings) 열려 있던 이름 칸과 쓰던 이름을 그대로 둔다
function showTemplateRow() {
  const row = $('#room-tpl-row');
  if (!row) return;
  const open = settings.tplName != null;
  row.hidden = !open;
  const input = $('#room-tpl-name');
  if (open && input.value !== settings.tplName) input.value = settings.tplName;
}
function saveTemplate() {
  const room = currentRoom();
  if (!room || isOffice() || room.id === LOBBY_ID || settings.dirty || settings.tpl || !ctx.state.connected || settings.tplName == null) return;
  const name = settings.tplName.trim();
  const bad = name && checkName(name); // 템플릿 이름도 방 이름 규칙 (server/rooms.js saveTemplate → validateName)
  if (bad) { $('#room-action-err').textContent = t(bad, { max: NAME_MAX }); $('#room-tpl-name').focus(); return; }
  const requestId = `room-tpl-${Date.now()}-${++reqSeq}`;
  const msg = { type: 'saveRoomTemplate', roomId: room.id, requestId };
  if (name) msg.name = name; // 비우면 서버가 방 이름으로
  if (!ctx.send(msg)) return;
  const tpl = { requestId, name: name || room.name };
  settings.tpl = tpl;
  settings.notice = '';
  $('#room-action-err').textContent = '';
  setTimeout(() => { if (settings.tpl === tpl) { settings.tpl = null; refreshRoomUI(); } }, 5000);
  updateSettingsStatus(room);
}
function checkTemplateSaved() {
  const p = settings.tpl;
  if (!p || !hasTemplateNamed(ctx.state.roomTemplates, p.name)) return; // 같은 이름은 서버가 거절하므로, 그 이름이 목록에 생기면 저장된 것
  settings.tpl = null;
  const hadFocus = !!document.activeElement?.closest?.('#room-tpl-row');
  settings.tplName = null;
  showTemplateRow();
  settings.notice = t('room.templateSaved', { name: p.name });
  if (hadFocus) { updateSettingsStatus(currentRoom()); $('#room-template')?.focus(); } // 숨긴 칸에 있던 키보드 포커스를 버튼으로 (대기 중 잠금을 먼저 푼다)
}

// 서버는 성공 결과를 따로 보내지 않는다 → 다음 rooms(사무소면 office) 방송에서 rev·이름·폴더가 바뀐 것을 보고 안내한다.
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
  if (!m?.requestId) return false;
  const msg = tx(m.message);
  if (settings.tpl && m.requestId === settings.tpl.requestId) {
    settings.tpl = null;
    if ($('#room-action-err')) $('#room-action-err').textContent = msg;
    updateSettingsStatus(currentRoom());
    return true;
  }
  const p = settings.pending;
  if (!p || m.requestId !== p.requestId) return false;
  clearTimeout(settings.timer);
  settings.pending = null;
  settings.notice = '';
  const k = String(m.message?.k || '');
  const box = (k.startsWith('room.err.name') && $('#room-name-err')) || (k.startsWith('room.err.cwd') && $('#room-cwd-err'))
    || $('#room-rules-err') || $('#room-name-err') || $('#room-action-err');
  if (box) box.textContent = msg;
  updateSettingsStatus(currentRoom());
  return true;
}
function checkPendingSave() {
  const p = settings.pending, room = currentRoom();
  if (!p || !room) return;
  const revDone = (room.rulesRev ?? 0) !== p.rev;
  const nameDone = p.name === undefined || (room.name ?? null) === p.name;
  // 서버가 경로를 정리해서 저장할 수 있으므로 "바뀌었으면" 끝난 것으로 본다
  const cwdNow = room.defaultCwd ?? null;
  const cwdDone = p.cwd === undefined || cwdNow === p.cwd || cwdNow !== p.cwdBefore;
  if ((p.rulesChanged && !revDone) || !nameDone || !cwdDone) return;
  clearTimeout(settings.timer);
  settings.pending = null;
  settings.dirty = false;
  settings.blankAck = null;
  $('#room-dialog').renderedFor = null; // 저장된 값으로 입력란을 다시 채운다 (되돌리기면 그 본문)
  settings.notice = p.rulesChanged
    ? summaryText(p.kind, room.id, ctx.state.agents.values(), room.rulesRev, p.from)
    : p.name !== undefined && p.cwd === undefined ? t('room.savedName')
      : p.name === undefined ? t('room.savedCwd') : t('room.saved');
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
  const vm = promptViewModel(a, ctx.state.rooms, { office: ctx.state.office });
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
  const pendingSec = (title, hint, body = '') => `<section class="prompt-sec pending"><h4>${esc(title)}</h4><p class="hint">${esc(hint)}</p>${body}</section>`;
  let pending = '';
  // 사무소(일반) → 방(구체) 순서 — 동료가 받는 블록 순서와 같다
  const op = vm.office.pending;
  if (op?.kind === 'rules') pending += pendingSec(t('prompt.view.officePending', { rev: op.rev }), t('party.roomChipOfficeTip'), pre(op.rules));
  else if (op?.kind === 'release') pending += pendingSec(t('prompt.view.officePendingReleaseTitle'), t('prompt.view.officePendingRelease'));
  if (vm.pending?.kind === 'rules') pending += pendingSec(t('prompt.view.pending', { name: vm.pending.name, rev: vm.pending.rev }), t('party.roomChipTip'), pre(vm.pending.rules));
  else if (vm.pending?.kind === 'release') pending += pendingSec(t('prompt.view.pendingReleaseTitle'), t('prompt.view.pendingRelease'));
  const officeSec = !vm.office.shown ? '' : `<section class="prompt-sec"><h4>${esc(vm.office.injected ? t('prompt.view.office', { rev: vm.office.injected.rev }) : t('prompt.view.officeTitle'))}</h4>
        ${vm.office.injected ? pre(vm.office.injected.text) : `<p class="hint">${esc(t('prompt.view.officeNone'))}</p>`}</section>`;
  const html = `<div class="term-head">
      <span class="log-modal-title">${esc(t('prompt.view.title', { name: a.name }))}</span>
      <span class="term-hint">${esc(t('prompt.view.hint', { room: roomName(room) }))}</span>
      <button type="button" class="btn small" data-prompt-close>${esc(t('common.close'))}</button>
    </div>
    <div class="log-modal-body prompt-body">
      <section class="prompt-sec"><h4>${esc(t('prompt.view.job'))}</h4>${jobNote}${applied ? sub('prompt.view.recordedTitle') : ''}${pre(vm.job.text)}${applied}${fresh}</section>
      ${officeSec}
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
