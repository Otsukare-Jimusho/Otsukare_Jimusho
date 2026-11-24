// 규칙 묶음 관리 창 (업무 계획 7장): 만들기 · 고치기 · 지우기(쓰는 방이 있으면 확인창) · 쓰는 방 표시
//  - 방 설정 패널(public/room-ui.js)의 "묶음 관리"에서 연다. 방에 붙이고 떼는 일은 방 설정 패널이 한다
//  - 서버 계약: state.bundles([{ id, name, rules, rev, history }]) · WS createBundle {name, rules} / updateBundle {bundleId, name?, rules?} / deleteBundle {bundleId}
//    성공 결과는 따로 오지 않는다 → 다음 bundles 방송에서 이름·rev가 바뀐 것을 보고 안내한다. 실패는 같은 requestId의 error
//  - 이 파일 최상위에서는 DOM을 만지지 않는다
import { t, tx } from './i18n.js';
import type { Room, Limits } from './room-ui.js';
import { checkName, checkRules, normalizeRules, RULES_MAX, NAME_MAX, bundleUsers, roomName, hasTemplateNamed, roomTotals, maxTotal, totalMaxOf } from './room-ui.js';

export type Bundle = { id: string; name: string; rules?: string; rev?: number };
// room-ui.js가 넘기는 ctx 중 여기서 쓰는 것
export type BundleCtx = {
  state: { bundles?: Bundle[]; rooms?: Room[]; office?: { rules?: string } | null; connected?: boolean; [k: string]: unknown } & NonNullable<Limits>;
  send: (msg: Record<string, unknown>) => boolean;
};
// room-ui.js가 .js인 동안은 기본값(null, () => true)에서 추론한 좁은 타입이라 여기서 쓰는 모양으로 적는다
//  room-ui.js와 서로 import하므로 최상위에서 값을 읽지 않고 부르는 자리에서 캐스트한다
type RoomTotal = { room: { id: string }; total: number };
type RoomTotalsFn = (rooms: unknown, bundles: Bundle[], officeRules: string, opts?: { bundle?: { id?: string | null; name: string; rules: string } | null }) => RoomTotal[];
type MaxTotalFn = (totals: RoomTotal[], filter?: (x: RoomTotal) => boolean) => RoomTotal | null;
type Pending = { kind: 'create' | 'update' | 'delete'; requestId?: string; id?: string; name: string; rev?: number; before?: string; users?: number };
type BundleDialog = HTMLDialogElement & { renderedFor?: string | null; editorFor?: string | null };

export const BUNDLES_MAX = 30;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
const fmtNum = (n: unknown) => Number(n).toLocaleString('en-US');
// 이 창의 칸은 render()가 만든 뒤에만 찾는다 (없을 수 있는 곳은 ?.로 부른다)
const $ = <T extends Element | null = HTMLElement>(s: string) => document.querySelector(s) as T;

let ctx: BundleCtx | null = null;
const ui: { editing: { id: string | null } | null; pending: Pending | null; timer: ReturnType<typeof setTimeout> | undefined; notice: string } = { editing: null, pending: null, timer: undefined, notice: '' }; // editing: null | { id: null(새 묶음)|묶음 id }
let seq = 0;

export function initBundleUI(c: BundleCtx) {
  ctx = c;
  if ($('#bundle-dialog')) return;
  const dlg = document.createElement('dialog');
  dlg.id = 'bundle-dialog';
  dlg.className = 'modal room-modal bundle-modal';
  document.body.append(dlg);
  dlg.addEventListener('click', onClick);
  dlg.addEventListener('input', onInput);
  dlg.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  dlg.addEventListener('close', () => { if (!dlg.open) Object.assign(ui, { editing: null, pending: null, notice: '' }); });
}

export function openBundleManager() {
  if (!ctx) return;
  Object.assign(ui, { editing: null, pending: null, notice: '' });
  const dlg = $<BundleDialog>('#bundle-dialog');
  dlg.renderedFor = null;
  render();
  if (!dlg.open) dlg.showModal();
  $('#bundle-new')?.focus();
}

// 상태가 바뀌면(room-ui refreshRoomUI) 다시 그린다
export function refreshBundleUI() {
  const dlg = $<BundleDialog | null>('#bundle-dialog');
  if (!ctx || !dlg?.open) return;
  checkPending();
  render();
}

const bundles = (): Bundle[] => ctx!.state.bundles || [];
const find = (id: string) => bundles().find((b) => b.id === id);

function render() {
  const dlg = $<BundleDialog>('#bundle-dialog');
  const c = ctx!;
  const key = document.documentElement.lang;
  if (dlg.renderedFor !== key) { // 뼈대는 처음·언어가 바뀔 때만
    dlg.innerHTML = `<form method="dialog" id="bundle-form" novalidate>
      <h3>📚 ${esc(t('room.bundleMgrTitle'))}</h3>
      <p class="hint">${esc(t('room.bundleMgrNote'))}</p>
      <ul class="bundle-list" id="bundle-list"></ul>
      <div id="bundle-editor"></div>
      <p class="room-notice" id="bundle-notice" role="status" aria-live="polite"></p>
      <p class="room-err" id="bundle-list-err" role="alert"></p>
      <div class="modal-actions">
        <button type="button" class="btn small" id="bundle-new" data-bundle-new>${esc(t('room.bundleNew'))}</button>
        <span class="room-spacer"></span>
        <button type="button" class="btn" data-bundle-close>${esc(t('common.close'))}</button>
      </div>
    </form>`;
    dlg.renderedFor = key;
    dlg.editorFor = undefined;
  }
  renderList();
  renderEditor();
  const busy = !c.state.connected || !!ui.pending;
  const neu = $<HTMLButtonElement>('#bundle-new');
  neu.disabled = busy || bundles().length >= BUNDLES_MAX || ui.editing?.id === null;
  neu.title = bundles().length >= BUNDLES_MAX ? t('room.bundleMgrFull', { max: BUNDLES_MAX }) : '';
  for (const b of document.querySelectorAll<HTMLButtonElement>('#bundle-list button')) b.disabled = busy;
  const ok = $<HTMLButtonElement | null>('#bundle-save');
  if (ok) ok.disabled = busy;
  $('#bundle-notice').textContent = ui.notice;
}

function renderList() {
  const box = $<HTMLElement & { renderedHTML?: string }>('#bundle-list');
  const rooms = ctx!.state.rooms || [];
  const html = bundles().map((b) => {
    const users = bundleUsers(b.id, rooms);
    return `<li class="bundle-item${ui.editing?.id === b.id ? ' editing' : ''}">
      <div class="bundle-head"><b class="bundle-name">${esc(b.name)}</b> <small>v${esc(b.rev ?? 1)}</small>
        <span class="room-spacer"></span>
        <button type="button" class="btn small" data-bundle-edit="${esc(b.id)}">${esc(t('room.bundleEdit'))}</button>
        <button type="button" class="btn small danger" data-bundle-delete="${esc(b.id)}">${esc(t('room.bundleDelete'))}</button></div>
      <small class="bundle-users">${esc(users.length ? t('room.bundleUsers', { rooms: users.map(roomName).join(', ') }) : t('room.bundleUsersNone'))}</small>
      <span class="bundle-preview">${esc(String(b.rules || '').split('\n')[0].slice(0, 60))}</span>
    </li>`;
  }).join('') || `<li class="hint">${esc(t('room.bundleEmpty'))}</li>`;
  if (box.renderedHTML !== html) { box.innerHTML = html; box.renderedHTML = html; }
}

// 편집 칸은 고칠 묶음이 바뀔 때만 새로 만든다 (쓰던 글이 지워지지 않게)
function renderEditor() {
  const box = $('#bundle-editor');
  const dlg = $<BundleDialog>('#bundle-dialog');
  const c = ctx!;
  const ed = ui.editing;
  const key = ed ? `${ed.id ?? '__new'}` : null;
  if (dlg.editorFor !== key) {
    const b = ed?.id ? find(ed.id) : null;
    box.innerHTML = !ed ? '' : `<fieldset class="bundle-edit">
      <legend>${esc(ed.id ? t('room.bundleEditTitle', { name: b?.name ?? '' }) : t('room.bundleNewTitle'))}</legend>
      <label><span>${esc(t('room.bundleName'))}</span><input id="bundle-name" autocomplete="off" value="${esc(b?.name ?? '')}" /></label>
      <p class="room-err" id="bundle-name-err" role="alert"></p>
      <label for="bundle-rules"><span>${esc(t('room.bundleRules'))}</span></label>
      <textarea id="bundle-rules" rows="6" placeholder="${esc(t('room.bundleRulesPlaceholder'))}">${esc(b?.rules ?? '')}</textarea>
      <div class="room-count-row"><small id="bundle-total"></small> <small id="bundle-count"></small></div>
      <p class="room-err" id="bundle-rules-err" role="alert"></p>
      ${ed.id && bundleUsers(ed.id, c.state.rooms).length ? `<p class="hint">${esc(t('room.bundleEditNote', { count: bundleUsers(ed.id, c.state.rooms).length }))}</p>` : ''}
      <div class="modal-actions"><span class="room-spacer"></span>
        <button type="button" class="btn small" data-bundle-cancel>${esc(t('room.templateCancel'))}</button>
        <button type="submit" class="btn small primary" id="bundle-save" data-online>${esc(t('room.bundleSave'))}</button></div>
    </fieldset>`;
    dlg.editorFor = key;
    if (ed) (ed.id ? $<HTMLElement | null>('#bundle-rules') : $<HTMLElement | null>('#bundle-name'))?.focus();
  }
  updateCount();
}
function updateCount() {
  const ta = $<HTMLTextAreaElement | null>('#bundle-rules');
  if (!ta) return;
  const n = normalizeRules(ta.value).length;
  const cnt = $('#bundle-count');
  cnt.textContent = t('room.rulesCount', { count: fmtNum(n), max: fmtNum(RULES_MAX) });
  cnt.classList.toggle('over', n > RULES_MAX);
  const tot = bundleTotal();
  const el = $('#bundle-total');
  el.textContent = tot ? t('room.totalBundleUsers', { room: roomName(tot.room), count: fmtNum(tot.total), max: fmtNum(tot.max) }) : '';
  el.classList.toggle('over', !!tot?.over);
}
// 이 묶음을 쓰는 방마다 (방 규칙 + 묶음들 + 사무소 규칙) 합계 중 가장 긴 방 — 지금 쓰는 본문 기준
function bundleTotal() {
  const id = ui.editing?.id;
  const c = ctx!;
  const users: string[] = id ? bundleUsers(id, c.state.rooms).map((r: { id: string }) => r.id) : [];
  if (!users.length) return null;
  const totals = (roomTotals as RoomTotalsFn)(c.state.rooms, bundles(), c.state.office?.rules || '', { bundle: { id, name: $<HTMLInputElement>('#bundle-name').value.trim(), rules: normalizeRules($<HTMLTextAreaElement>('#bundle-rules').value) } });
  const m = (maxTotal as MaxTotalFn)(totals, (x) => users.includes(x.room.id));
  const max = totalMaxOf(c.state);
  if (!m) return null;
  const before = (maxTotal as MaxTotalFn)((roomTotals as RoomTotalsFn)(c.state.rooms, bundles(), c.state.office?.rules || ''), (x) => x.room.id === m.room.id)?.total ?? 0; // 저장된 묶음 기준 그 방 합계
  return { ...m, max, before, over: m.total > max };
}

function onInput(e: Event) {
  const target = e.target as Element;
  if (target.id === 'bundle-rules') { $('#bundle-rules-err').textContent = ''; updateCount(); }
  if (target.id === 'bundle-name') { $('#bundle-name-err').textContent = ''; updateCount(); } // 이름도 합친 글자 수에 들어간다
  ui.notice = '';
  $('#bundle-notice').textContent = '';
}

function onClick(e: MouseEvent) {
  const dlg = $<BundleDialog>('#bundle-dialog');
  const target = e.target as Element;
  if (target === dlg || target.closest('[data-bundle-close]')) { dlg.close(); return; }
  if (target.closest('[data-bundle-new]')) { startEdit(null); return; }
  if (target.closest('[data-bundle-cancel]')) { ui.editing = null; render(); $('#bundle-new')?.focus(); return; }
  const ed = target.closest<HTMLElement>('[data-bundle-edit]');
  if (ed) { startEdit(ed.dataset.bundleEdit!); return; }
  const del = target.closest<HTMLElement>('[data-bundle-delete]');
  if (del) remove(del.dataset.bundleDelete!);
}

function startEdit(id: string | null) {
  if (ui.pending) return;
  ui.editing = { id };
  ui.notice = '';
  $('#bundle-list-err').textContent = '';
  render();
}

function send(msg: Record<string, unknown>, p: Pending) {
  p.requestId = `bundle-${Date.now()}-${++seq}`;
  if (!ctx!.send({ ...msg, requestId: p.requestId })) return false;
  clearTimeout(ui.timer);
  ui.pending = p;
  ui.notice = t('room.saving');
  ui.timer = setTimeout(() => { if (ui.pending === p) { ui.pending = null; ui.notice = ''; refreshBundleUI(); } }, 5000);
  render();
  return true;
}

function save() {
  const ed = ui.editing;
  if (!ed || ui.pending) return;
  const name = $<HTMLInputElement>('#bundle-name').value.trim();
  const rules = normalizeRules($<HTMLTextAreaElement>('#bundle-rules').value);
  const nerr = checkName(name);
  if (nerr) { $('#bundle-name-err').textContent = t(nerr === 'room.err.nameEmpty' ? 'room.bundleNameEmpty' : nerr, { max: NAME_MAX }); $('#bundle-name').focus(); return; }
  const others = bundles().filter((b) => b.id !== ed.id);
  if (hasTemplateNamed(others, name)) { $('#bundle-name-err').textContent = t('room.bundleNameTaken', { name }); $('#bundle-name').focus(); return; }
  if (!rules) { $('#bundle-rules-err').textContent = t('room.bundleRulesEmpty'); $('#bundle-rules').focus(); return; }
  const rerr = checkRules(rules);
  if (rerr) { $('#bundle-rules-err').textContent = t(rerr, { max: RULES_MAX }); $('#bundle-rules').focus(); return; }
  const tot = bundleTotal(); // 쓰는 방 중 사무소 규칙과 합쳐 한도를 넘는 방이 생기면 서버가 거절한다 (room.err.totalTooLong) → 먼저 알린다
  if (tot?.over && tot.total > tot.before) { $('#bundle-rules-err').textContent = t('room.totalTooLongBundle', { room: roomName(tot.room), count: fmtNum(tot.total), max: fmtNum(tot.max) }); $('#bundle-rules').focus(); return; }
  if (ed.id == null) { send({ type: 'createBundle', name, rules }, { kind: 'create', name }); return; }
  const b = find(ed.id);
  if (!b) return;
  const msg: { type: string; bundleId: string; name?: string; rules?: string } = { type: 'updateBundle', bundleId: b.id };
  if (name !== b.name) msg.name = name;
  if (rules !== (b.rules ?? '')) msg.rules = rules;
  if (!('name' in msg) && !('rules' in msg)) { ui.notice = t('room.noChange'); render(); return; }
  send(msg, { kind: 'update', id: b.id, rev: b.rev ?? 0, name, before: b.name });
}

// 쓰는 방이 있으면 방 이름을 보여 주고 확인한다 (서버가 떼고 지운다. 30일 복원 없음)
function remove(id: string) {
  const b = find(id);
  if (!b || ui.pending) return;
  const users = bundleUsers(id, ctx!.state.rooms);
  const text = users.length
    ? t('room.bundleDeleteConfirmUsed', { name: b.name, count: users.length, rooms: users.map(roomName).join(', ') })
    : t('room.bundleDeleteConfirm', { name: b.name });
  if (!confirm(text)) return;
  send({ type: 'deleteBundle', bundleId: id }, { kind: 'delete', id, name: b.name, users: users.length });
}

function checkPending() {
  const p = ui.pending;
  if (!p) return;
  const b = p.id ? find(p.id) : null;
  let notice: string | null = null;
  if (p.kind === 'create' && hasTemplateNamed(bundles(), p.name)) notice = t('room.bundleCreated', { name: p.name });
  if (p.kind === 'update' && b && ((b.rev ?? 0) !== p.rev || b.name !== p.before)) {
    const n = bundleUsers(b.id, ctx!.state.rooms).length;
    notice = n ? t('room.bundleUpdatedUsed', { name: b.name, count: n }) : t('room.bundleUpdated', { name: b.name });
  }
  if (p.kind === 'delete' && !b) notice = t('room.bundleDeleted', { name: p.name });
  if (notice == null) return;
  clearTimeout(ui.timer);
  ui.pending = null;
  ui.notice = notice;
  if (p.kind !== 'delete') ui.editing = null;
}

// room-ui의 onRoomError가 먼저 부른다. 이 창이 보낸 요청의 오류면 알맞은 칸에 이유를 적고 true
export function onBundleError(m: { requestId?: string; message?: unknown } | null | undefined) {
  const p = ui.pending;
  if (!p || !m || m.requestId !== p.requestId) return false;
  clearTimeout(ui.timer);
  ui.pending = null;
  ui.notice = '';
  const k = String((m.message as { k?: unknown } | null | undefined)?.k || '');
  const box = (/name|Name/.test(k) && $<HTMLElement | null>('#bundle-name-err')) || $<HTMLElement | null>('#bundle-rules-err') || $<HTMLElement | null>('#bundle-list-err');
  if (box) box.textContent = tx(m.message);
  render();
  return true;
}
