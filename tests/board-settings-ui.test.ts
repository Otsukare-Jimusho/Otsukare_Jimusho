// public/board-settings-ui.js — 게시판 설정 창 (기획서 6.8·11.20)
import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsView, formPatch, settingsHTML, DEFAULTS, MODES, MODEL_ALIASES, BUDGET_RANGES, MAX_RESIDENT_RANGE, type SettingsValues, type PatchResult } from '../public/board-settings-ui.js';
import * as server from '../server/board-settings.js';
import { t } from '../public/i18n.js';

const saved: SettingsValues = { model: 'sonnet', mode: 'onDemand', maxResident: null, budget: { assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 } };
// 실패 결과에는 patch가, 성공 결과에는 field가 없다 (없으면 undefined)
const patchOf = (r: PatchResult) => (r.ok ? r.patch : undefined);
const fieldOf = (r: PatchResult) => (r.ok ? undefined : r.field);
const on = { features: { boards: true }, boardSettings: saved, connected: true };
const form = (v: SettingsValues) => ({ model: v.model, mode: v.mode, maxResident: v.maxResident ?? '', ...Object.fromEntries(Object.entries(v.budget).map(([k, x]) => [k, String(x)])) });

test('화면 쪽 기본값·범위는 서버(server/board-settings.js)와 같다', () => {
  assert.deepEqual(DEFAULTS, JSON.parse(JSON.stringify(server.BOARD_DEFAULTS)));
  assert.deepEqual(MODES, [...server.BOARD_MODES]);
  assert.deepEqual(MODEL_ALIASES, [...server.BOARD_MODEL_ALIASES]);
  assert.deepEqual(BUDGET_RANGES, JSON.parse(JSON.stringify(server.BUDGET_RANGES)));
  assert.deepEqual(MAX_RESIDENT_RANGE, [...server.MAX_RESIDENT_RANGE]);
});

test('읽기 전용: 환경 변수로 꺼짐 / 옛 서버 / 연결 끊김. 끄는 스위치는 없다', () => {
  assert.deepEqual([settingsView(on).readOnly, settingsView(on).reason], [false, null]);
  assert.equal(settingsView({ ...on, features: { boards: false } }).reason, 'envOff');
  assert.equal(settingsView({ ...on, features: undefined }).reason, 'oldServer');
  assert.equal(settingsView({ ...on, connected: false }).readOnly, true);
  assert.deepEqual(settingsView({ features: { boards: true }, connected: true }).values, DEFAULTS, '설정을 아직 못 받았으면 기본값');
  const html = settingsHTML(settingsView({ ...on, features: { boards: false } }), t);
  assert.match(html, /JIMUSHO_BOARDS=0/);
  assert.doesNotMatch(html, /data-bs-act="save"/, '읽기 전용이면 저장 버튼이 없다');
  assert.ok((html.match(/ disabled/g) || []).length >= 9, '칸이 모두 잠긴다');
  assert.doesNotMatch(settingsHTML(settingsView(on), t), /enabled|name="boards"/, '기능 끄기 스위치 없음(6.8)');
});

test('formPatch: 바뀐 항목만, 서버와 같은 범위로 먼저 막는다', () => {
  const cur = settingsView(on).values;
  assert.deepEqual(formPatch(cur, form(saved)), { ok: true, patch: {} });
  assert.deepEqual(formPatch(cur, { ...form(saved), model: ' opus ', ratio: '2', maxResident: '4' }), { ok: true, patch: { model: 'opus', maxResident: 4, budget: { ratio: 2 } } });
  assert.deepEqual(patchOf(formPatch(cur, { ...form(saved), mode: 'always' })), { mode: 'always' });
  assert.deepEqual(patchOf(formPatch(cur, { ...form(saved), model: 'claude-opus-5-5[1m]' })), { model: 'claude-opus-5-5[1m]' });
  assert.deepEqual(formPatch(cur, { ...form(saved), model: 'bad model' }), { ok: false, error: 'qb.boardSettings.badModel', field: 'model' });
  assert.deepEqual(formPatch(cur, { ...form(saved), assignMin: '0' }), { ok: false, error: 'qb.boardSettings.badNumber', field: 'assignMin' });
  assert.deepEqual(formPatch(cur, { ...form(saved), planMax: '2.5' }), { ok: false, error: 'qb.boardSettings.badNumber', field: 'planMax' });
  assert.deepEqual(fieldOf(formPatch(cur, { ...form(saved), step: 'abc' })), 'step');
  assert.deepEqual(fieldOf(formPatch(cur, { ...form(saved), maxResident: '1001' })), 'maxResident');
  assert.deepEqual(patchOf(formPatch({ ...cur, maxResident: 5 }, { ...form(saved), maxResident: '' })), { maxResident: null }, '비우면 무제한');
  // 화면이 통과시킨 patch는 서버 검증도 통과한다
  for (const f of [{ model: 'haiku', ratio: '10', step: '0.1', turnMin: '2000' }, { mode: 'always', maxResident: '1' }]) {
    const r = formPatch(cur, { ...form(saved), ...f });
    assert.equal(r.ok, true);
    assert.equal(server.validatePatch(r.patch).ok, true, JSON.stringify(r.patch));
  }
});

test('settingsHTML: 항목 4가지, 이스케이프, 오류 칸 표시', () => {
  const html = settingsHTML(settingsView({ ...on, boardSettings: { ...saved, model: '"><img src=x>' } }), t, { field: 'turnMin', status: '<b>x</b>' });
  for (const name of ['model', 'mode', 'assignMin', 'ratio', 'planMax', 'turnMin', 'step', 'maxResident']) assert.match(html, new RegExp(`name="${name}"`));
  assert.doesNotMatch(html, /<img src=x>/);
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(html, /name="turnMin"[^>]*aria-invalid="true"/);
  assert.match(html, /value="onDemand" checked/);
});

test('6.6·A-17 안내: 비용 문장, default는 "Claude Code 기본값 따름", 상주 방식 아래 "필요할 때만" 안내', () => {
  const html = settingsHTML(settingsView(on), t);
  assert.ok(html.includes(t('qb.shell.bsCost')));
  assert.match(html, new RegExp(`<option value="default" label="${t('qb.shell.bsModelDefault')}">`));
  assert.match(t('qb.shell.bsModeHint', {}, 'ko'), /필요할 때만/);
  assert.equal(t('qb.shell.bsModeOnDemand', {}, 'ko'), '필요할 때만');
});
