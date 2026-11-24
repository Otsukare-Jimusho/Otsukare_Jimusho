// 게시판 설정 창 (기획서 6.8, 11.20). 진입점: 퀘스트 보기 ⚙ → `모든 게시판 설정…`(dev7 quest-ui.js), 지도 사무소 카드(map.js).
//  항목: 기본 모델 · 상주 방식(always/onDemand) · 차수 예산 기본 수치 · (고급) 상주 권장 기준
//  화면에서 게시판 기능을 끄는 스위치는 두지 않는다(6.8). `snapshot.features.boards`가 false면 "환경 변수로 꺼짐" 읽기 전용(11.20).
//
// export
//  openBoardSettings({ send, state }) → void
//    send  : app.js의 send(msg) → boolean (연결 끊김이면 false)
//    state : app.js 상태 객체 (state.boardSettings, state.features, state.connected 를 읽는다)
//    열 때 {type:'getBoardSettings'}를 보내 최신 값을 받는다. 저장은 {type:'setBoardSettings', patch, requestId} — 바뀐 항목만.
//    오류: 던지지 않는다. 창 틀(#board-settings-dialog, index.html dev7)이 없으면 아무것도 하지 않는다.
//  refreshBoardSettings(state) → void   boardSettings 방송을 받았을 때 열린 창을 다시 그린다(고치던 칸이 있으면 값은 그대로 두고 안내만).
//  onBoardSettingsAck(msg) → void       {type:'boardSettingsAck', requestId, ok, error?, field?} (dev4와 맞춘 제안 모양)
//
//  순수 함수 (node 테스트용)
//  settingsView(state) → { readOnly, reason: null|'envOff'|'oldServer', values: { model, mode, maxResident, budget:{…} }, loaded }
//  formPatch(current, form) → { ok: true, patch } | { ok: false, error: i18n 키, field }
//    current: 지금 설정(settingsView().values) · form: 칸 글자 { model, mode, maxResident, assignMin, planMax, turnMin, ratio, step }
//    서버(server/board-settings.js validatePatch)와 같은 범위로 먼저 막는다. 최종 검증은 서버가 한다.
//  settingsHTML(view, t) → string

import { t, tx, hasKey } from './i18n.js';

// server/board-settings.js와 같은 값 (tests/board-settings-ui.test.js가 비교한다)
export type BoardMode = 'always' | 'onDemand';
export type BudgetKey = 'assignMin' | 'planMax' | 'turnMin' | 'ratio' | 'step';
export type Budget = Record<BudgetKey, number>;
export type SettingsValues = { model: string; mode: BoardMode; maxResident: number | null; budget: Budget };
type Range = readonly [min: number, max: number, int: boolean];
// app.js 상태 중 여기서 읽는 것 (서버 snapshot에서 오므로 모양은 settingsView가 확인한다)
export type BoardSettingsState = { features?: unknown; boardSettings?: unknown; connected?: boolean };
export type SettingsView = { readOnly: boolean; reason: 'envOff' | 'oldServer' | null; offline: boolean; values: SettingsValues; loaded: boolean };
export type SettingsForm = Partial<Record<'model' | 'mode' | 'maxResident' | BudgetKey, unknown>>;
export type SettingsPatch = { model?: string; mode?: BoardMode; maxResident?: number | null; budget?: Partial<Budget> };
export type PatchResult = { ok: true; patch: SettingsPatch } | { ok: false; error: string; field: string };
export type Translate = (key: string, params?: Record<string, unknown>) => string;
export type Send = (msg: Record<string, unknown>) => boolean;

export const MODEL_ALIASES = ['opus', 'sonnet', 'haiku'];
export const MODES: BoardMode[] = ['always', 'onDemand'];
export const DEFAULTS: SettingsValues = { model: 'opus', mode: 'always', maxResident: null, budget: { assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 } };
export const BUDGET_RANGES: Record<BudgetKey, Range> = { assignMin: [1, 500, true], planMax: [1, 50, true], turnMin: [1, 2000, true], ratio: [1, 10, false], step: [0.1, 5, false] };
export const MAX_RESIDENT_RANGE: [number, number] = [1, 1000];
const MODEL_RE = /^[A-Za-z0-9._:\-[\]]{1,100}$/;
const BUDGET_KEYS = Object.keys(BUDGET_RANGES) as BudgetKey[];
const MODE_KEYS: Record<BoardMode, string> = { always: 'qb.shell.bsModeAlways', onDemand: 'qb.shell.bsModeOnDemand' };
const ACK_WAIT_MS = 8000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);

export function settingsView(state: BoardSettingsState = {}): SettingsView {
  const f = state.features;
  const known = isObj(f) && typeof f.boards === 'boolean';
  const s = isObj(state.boardSettings) ? state.boardSettings : null;
  const b = isObj(s?.budget) ? s.budget : {};
  const values: SettingsValues = {
    model: typeof s?.model === 'string' ? s.model : DEFAULTS.model,
    mode: MODES.includes(s?.mode as BoardMode) ? s!.mode as BoardMode : DEFAULTS.mode,
    maxResident: Number.isInteger(s?.maxResident) ? s!.maxResident as number : null,
    budget: Object.fromEntries(BUDGET_KEYS.map((k) => [k, typeof b[k] === 'number' ? b[k] : DEFAULTS.budget[k]])) as Budget,
  };
  const reason = !known ? 'oldServer' : f.boards !== true ? 'envOff' : null;
  return { readOnly: !!reason || !state.connected, reason, offline: !state.connected, values, loaded: !!s };
}

export function formPatch(current: SettingsValues, form: SettingsForm = {}): PatchResult {
  const patch: SettingsPatch = {};
  const str = (v: unknown) => String(v ?? '').trim();
  const model = str(form.model);
  if (model !== current.model) {
    if (!(model === 'default' || MODEL_ALIASES.includes(model) || MODEL_RE.test(model))) return { ok: false, error: 'qb.boardSettings.badModel', field: 'model' };
    patch.model = model;
  }
  if (form.mode !== undefined && form.mode !== current.mode) {
    if (!MODES.includes(form.mode as BoardMode)) return { ok: false, error: 'qb.boardSettings.badMode', field: 'mode' };
    patch.mode = form.mode as BoardMode;
  }
  const num = (raw: string, [min, max, int]: Range) => {
    if (!/^-?\d+(\.\d+)?$/.test(raw)) return null;
    const n = Number(raw);
    return n >= min && n <= max && (!int || Number.isInteger(n)) ? n : null;
  };
  const mr = str(form.maxResident);
  const maxResident = mr === '' ? null : num(mr, [...MAX_RESIDENT_RANGE, true] as const);
  if (mr !== '' && maxResident === null) return { ok: false, error: 'qb.boardSettings.badNumber', field: 'maxResident' };
  if (maxResident !== current.maxResident) patch.maxResident = maxResident;
  const budget: Partial<Budget> = {};
  for (const k of BUDGET_KEYS) {
    if (form[k] === undefined) continue;
    const n = num(str(form[k]), BUDGET_RANGES[k]);
    if (n === null) return { ok: false, error: 'qb.boardSettings.badNumber', field: k };
    if (n !== current.budget[k]) budget[k] = n;
  }
  if (Object.keys(budget).length) patch.budget = budget;
  return { ok: true, patch };
}

export function settingsHTML(view: SettingsView, tr: Translate = t, ui: { status?: string; field?: string | null; saving?: boolean } = {}): string {
  const v = view.values, ro = view.readOnly;
  const dis = ro ? ' disabled' : '';
  const T = (k: string, p?: Record<string, unknown>) => esc(tr(k, p));
  const field = (name: string, key: string, value: unknown, [min, max, int]: Range, hintKey?: string) => `<label class="bs-field"><span>${T(key)}</span>`
    + `<input name="${name}" type="number" inputmode="${int ? 'numeric' : 'decimal'}" min="${min}" max="${max}" step="${int ? 1 : 0.1}" value="${esc(value)}"${dis}${ui.field === name ? ' aria-invalid="true"' : ''}>`
    + (hintKey ? `<small>${T(hintKey)}</small>` : '') + '</label>';
  const notice = view.reason === 'envOff' ? T('qb.shell.bsEnvOff') : view.reason === 'oldServer' ? T('qb.shell.bsOldServer') : view.offline ? T('qb.shell.bsOffline') : '';
  return `<form method="dialog" class="bs-form" data-bs-form novalidate>`
    + `<h2 class="bs-title">${T('qb.shell.bsTitle')}</h2>`
    + `<p class="hint">${T('qb.shell.bsHint')}</p>`
    + (notice ? `<p class="bs-notice" role="status">${notice}</p>` : '')
    + (!view.loaded && !view.reason ? `<p class="hint">${T('qb.shell.bsLoading')}</p>` : '')
    + `<fieldset class="bs-group"><legend>${T('qb.shell.bsModel')}</legend>`
    + `<input name="model" list="bs-models" value="${esc(v.model)}" autocomplete="off" spellcheck="false"${dis}${ui.field === 'model' ? ' aria-invalid="true"' : ''}>`
    + `<datalist id="bs-models">${MODEL_ALIASES.map((m) => `<option value="${m}">`).join('')}<option value="default" label="${T('qb.shell.bsModelDefault')}"></datalist>`
    + `<small>${T('qb.shell.bsModelHint')}</small><small class="bs-cost">${T('qb.shell.bsCost')}</small></fieldset>`
    + `<fieldset class="bs-group"><legend>${T('qb.shell.bsMode')}</legend>`
    + MODES.map((m) => `<label class="bs-radio"><input type="radio" name="mode" value="${m}"${v.mode === m ? ' checked' : ''}${dis}> ${T(MODE_KEYS[m])}</label>`).join('')
    + `<small>${T('qb.shell.bsModeHint')}</small></fieldset>`
    + `<fieldset class="bs-group"><legend>${T('qb.shell.bsBudget')}</legend>`
    + field('assignMin', 'qb.shell.bsAssignMin', v.budget.assignMin, BUDGET_RANGES.assignMin)
    + field('ratio', 'qb.shell.bsRatio', v.budget.ratio, BUDGET_RANGES.ratio)
    + field('planMax', 'qb.shell.bsPlanMax', v.budget.planMax, BUDGET_RANGES.planMax)
    + field('turnMin', 'qb.shell.bsTurnMin', v.budget.turnMin, BUDGET_RANGES.turnMin)
    + field('step', 'qb.shell.bsStep', v.budget.step, BUDGET_RANGES.step, 'qb.shell.bsStepHint')
    + `<small>${T('qb.shell.bsBudgetHint')}</small></fieldset>`
    + `<details class="bs-group"${ui.field === 'maxResident' ? ' open' : ''}><summary>${T('qb.shell.bsAdvanced')}</summary>`
    + `<label class="bs-field"><span>${T('qb.shell.bsMaxResident')}</span><input name="maxResident" type="number" inputmode="numeric" min="${MAX_RESIDENT_RANGE[0]}" max="${MAX_RESIDENT_RANGE[1]}" step="1" value="${v.maxResident ?? ''}" placeholder="${T('qb.shell.bsUnlimited')}"${dis}${ui.field === 'maxResident' ? ' aria-invalid="true"' : ''}></label>`
    + `<small>${T('qb.shell.bsMaxResidentHint')}</small></details>`
    + `<p class="bs-status" role="status" data-bs-status>${ui.status ? esc(ui.status) : ''}</p>`
    + `<div class="row bs-actions">`
    + (ro ? '' : `<button type="button" class="btn small" data-bs-act="defaults">${T('qb.shell.bsDefaults')}</button><button type="submit" class="btn primary small" data-bs-act="save"${ui.saving ? ' disabled' : ''}>${T('qb.shell.bsSave')}</button>`)
    + `<button type="button" class="btn small" data-bs-act="close">${T('qb.shell.bsClose')}</button></div>`
    + '</form>';
}

// ───────── DOM ─────────
const ui: { send: Send | null | undefined; state: BoardSettingsState | null; dirty: boolean; saving: string | null; status: string; field: string | null; timer: ReturnType<typeof setTimeout> | undefined } = { send: null, state: null, dirty: false, saving: null, status: '', field: null, timer: undefined };
const dlg = () => (typeof document !== 'undefined' ? document.getElementById('board-settings-dialog') as HTMLDialogElement | null : null);

function readForm(form: HTMLFormElement): SettingsForm {
  const fd = new FormData(form);
  const out: SettingsForm = {};
  for (const k of ['model', 'mode', 'maxResident', ...BUDGET_KEYS] as const) if (fd.has(k)) out[k] = fd.get(k);
  return out;
}
function render() {
  const d = dlg();
  if (!d || !ui.state) return;
  d.innerHTML = settingsHTML(settingsView(ui.state), t, { status: ui.status, field: ui.field, saving: !!ui.saving });
  const form = d.querySelector<HTMLFormElement>('[data-bs-form]')!;
  form.addEventListener('input', () => { ui.dirty = true; });
  form.addEventListener('submit', (e) => { e.preventDefault(); save(form); });
  form.addEventListener('click', (e) => {
    const act = (e.target as Element).closest<HTMLElement>('[data-bs-act]')?.dataset.bsAct;
    if (act === 'close') d.close();
    if (act === 'defaults') { // 칸에만 채운다 — 저장을 눌러야 적용
      const set = (n: string, v: unknown) => { const el = form.elements.namedItem(n) as HTMLInputElement | RadioNodeList | null; if (el && !(el as RadioNodeList).length) el.value = String(v ?? ''); };
      set('model', DEFAULTS.model); set('maxResident', DEFAULTS.maxResident);
      for (const k of BUDGET_KEYS) set(k, DEFAULTS.budget[k]);
      for (const r of form.querySelectorAll<HTMLInputElement>('input[name=mode]')) r.checked = r.value === DEFAULTS.mode;
      ui.dirty = true;
    }
  });
}
function setStatus(text: string, field: string | null = null) {
  ui.status = text; ui.field = field;
  const el = dlg()?.querySelector('[data-bs-status]');
  if (el) el.textContent = text;
  for (const inp of dlg()?.querySelectorAll('[aria-invalid]') || []) inp.removeAttribute('aria-invalid');
  if (field) dlg()?.querySelector(`[name="${field}"]`)?.setAttribute('aria-invalid', 'true');
}
function save(form: HTMLFormElement) {
  const view = settingsView(ui.state!);
  if (view.readOnly) return;
  const r = formPatch(view.values, readForm(form));
  if (!r.ok) { setStatus(t(r.error), r.field); dlg()?.querySelector<HTMLElement>(`[name="${r.field}"]`)?.focus(); return; }
  if (!Object.keys(r.patch).length) { setStatus(t('qb.shell.bsNoChange')); return; }
  const requestId = `bs_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  if (!ui.send?.({ type: 'setBoardSettings', patch: r.patch, requestId })) { setStatus(t('qb.shell.bsOffline')); return; }
  ui.saving = requestId;
  setStatus(t('qb.shell.bsSaving'));
  dlg()?.querySelector('[data-bs-act=save]')?.setAttribute('disabled', '');
  clearTimeout(ui.timer);
  ui.timer = setTimeout(() => { // 옛 서버: 응답이 없어도 창은 멈추지 않는다
    if (ui.saving !== requestId) return;
    ui.saving = null;
    setStatus(t('qb.shell.bsNoReply'));
    dlg()?.querySelector('[data-bs-act=save]')?.removeAttribute('disabled');
  }, ACK_WAIT_MS);
}

export function openBoardSettings({ send, state }: { send?: Send; state?: BoardSettingsState } = {}) {
  try {
    const d = dlg();
    if (!d || !state) return;
    Object.assign(ui, { send, state, dirty: false, saving: null, status: '', field: null });
    const view = settingsView(state);
    if (!view.reason && state.connected) send?.({ type: 'getBoardSettings' });
    render();
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('input:not([disabled]), [data-bs-act=close]')?.focus();
  } catch (e) { console.error('openBoardSettings', e); }
}

export function refreshBoardSettings(state?: BoardSettingsState) {
  try {
    const d = dlg();
    if (!d?.open) return;
    if (state) ui.state = state;
    if (ui.dirty && !ui.saving) { setStatus(t('qb.shell.bsChangedElsewhere')); return; } // 고치던 칸은 지우지 않는다
    render();
  } catch (e) { console.error('refreshBoardSettings', e); }
}

export function onBoardSettingsAck(msg: { requestId?: string; ok?: boolean; error?: unknown; field?: string } | null | undefined) {
  try {
    if (!msg || msg.requestId !== ui.saving) return;
    clearTimeout(ui.timer);
    ui.saving = null;
    if (msg.ok) { ui.dirty = false; ui.status = t('qb.shell.bsSaved'); ui.field = null; render(); return; }
    // error: validatePatch 키('qb.boardSettings.*') 또는 'err.saveFailed'(dev4). 사전에 없는 키면 일반 문구
    const err = (typeof msg.error === 'string' ? { k: msg.error } : msg.error) as { k?: unknown } | null | undefined;
    setStatus(typeof err?.k === 'string' && hasKey(err.k) ? tx(err) : t('qb.shell.bsFailed'), msg.field || null);
    dlg()?.querySelector('[data-bs-act=save]')?.removeAttribute('disabled');
  } catch (e) { console.error('onBoardSettingsAck', e); }
}
