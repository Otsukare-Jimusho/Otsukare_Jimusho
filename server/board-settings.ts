// 게시판 설정 (기획서 11.20·11.15·6.6·6.8) — 순수 함수만 둔다. 파일 읽기·쓰기는 부르는 쪽(index.js, dev4)이 한다.
//
// ── 계약 ─────────────────────────────────────────────────────────────────────
// 저장 위치: data/settings.json 의 `boards` 키
//   boards: { model, mode, maxResident, budget: { assignMin, planMax, turnMin, ratio, step } }
//   `enabled`·`consented`는 두지 않는다(Q10, Q16).
//
// export const BOARD_MODEL_ALIASES = ['opus', 'sonnet', 'haiku']
// export const BOARD_MODES = ['always', 'onDemand']
// export const BOARD_DEFAULTS = { model:'opus', mode:'always', maxResident:null(무제한),
//                                 budget:{ assignMin:20, planMax:3, turnMin:40, ratio:1.5, step:0.5 } }
// export const BUDGET_RANGES = { 키: [최소, 최대, 정수만?] }
//
// readBoardSettings(settingsJson) → { model, mode, maxResident, clearAfterQuests, clearAfterTurns, budget:{…} }
//   clearAfterQuests(1..100, 기본 3)·clearAfterTurns(5..1000, 기본 40): D-B4 컨텍스트 정리 기준. 화면에 노출하지 않는다(settings.json 고급)
//   settingsJson: settings.json 전체 객체(없거나 깨졌으면 {}). 빠지거나 잘못된 값은 기본값으로 채운다. 던지지 않는다.
//   model: 저장값 그대로(별칭·'default'·형식이 맞는 id). 키가 없거나 형식이 틀리면 'opus'.
//
// ensureBoardModelKey(settingsJson) → { changed: boolean, settings }   (11.15 "키가 없으면 opus를 기록")
//   settings.boards.model 키가 없을 때만 'opus'를 넣은 새 객체를 돌려준다. 'default'·다른 값은 덮어쓰지 않는다.
//   changed=true면 부르는 쪽이 settings.json에 저장한다(서버 시작 때 1회). 입력 객체는 고치지 않는다.
//
// isValidModel(v) → boolean   별칭 3개 | 'default' | /^[A-Za-z0-9._:\-\[\]]{1,100}$/  (형식만 검사)
//
// validatePatch(patch) → { ok: true, patch: 정규화된 부분 객체 } | { ok: false, error: 'qb.boardSettings.<code>', field }
//   허용 키: model, mode, maxResident(null | 정수 1..1000), budget.{assignMin, planMax, turnMin, ratio, step}(BUDGET_RANGES).
//   오류 코드: 'badPatch'(객체 아님) | 'unknownKey' | 'badModel' | 'badMode' | 'badNumber'. 빈 patch도 ok(바뀐 것 없음).
//
// applyPatch(settingsJson, patch) → 새 settingsJson   (validatePatch를 통과한 patch만. budget은 키 단위로 합친다)
//
// resolveModel(roomId, boardsJson, settings) → string   (11.15 순서)
//   방별(boardsJson.boards[roomId].model) → 전역(settings.model, readBoardSettings 결과) → 'default'.
//   반환값이 'default'면 `--model`을 붙이지 않는다(dev1 boardSummonArgs가 판단). null은 돌려주지 않는다.
//
// featureEnabled(env = process.env) → boolean
//   출시 기본값 켬(11.17·R2-3-08): env.JIMUSHO_BOARDS === '0'일 때만 false(테스트·문제 해결용, Q10). 그 밖은 모두 true.
//   테스트 하니스는 HARNESS_ENV로 '0'을 고정하고, 퀘스트 테스트만 startServer({ boards: true })로 켠다(11.16).
// ─────────────────────────────────────────────────────────────────────────────

export type BoardMode = 'always' | 'onDemand';
export type Range = readonly [min: number, max: number, int: boolean];
export type BudgetKey = 'assignMin' | 'planMax' | 'turnMin' | 'ratio' | 'step';
export type Budget = Record<BudgetKey, number>;
export type ClearKey = 'clearAfterQuests' | 'clearAfterTurns';
export type BoardSettings = { model: string; mode: BoardMode; maxResident: number | null; clearAfterQuests: number; clearAfterTurns: number; budget: Budget };
// validatePatch를 통과한 부분 객체
export type BoardSettingsPatch = Partial<Omit<BoardSettings, 'budget'>> & { budget?: Partial<Budget> };
export type PatchResult = { ok: true; patch: BoardSettingsPatch } | { ok: false; error: string; field: string | null };
type Obj = Record<string, unknown>;

export const BOARD_MODEL_ALIASES: readonly string[] = Object.freeze(['opus', 'sonnet', 'haiku']);
export const BOARD_MODES: readonly string[] = Object.freeze(['always', 'onDemand']);
export const BOARD_DEFAULTS = Object.freeze({
  model: 'opus',
  mode: 'always' as BoardMode,
  maxResident: null as number | null,
  budget: Object.freeze<Budget>({ assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 }),
});
// D-B4 컨텍스트 정리 기준(고급, settings.json에서만). 화면 기본값(BOARD_DEFAULTS, dev8 board-settings-ui와 같아야 함)과 따로 둔다
//   clearAfterQuests: 정리 뒤 끝난 퀘스트 n건 + 활성 0이면 /clear · clearAfterTurns: 정리 뒤 묶음 턴 n번이면 /clear
export const CLEAR_DEFAULTS: Readonly<Record<ClearKey, number>> = Object.freeze({ clearAfterQuests: 3, clearAfterTurns: 40 });
export const CLEAR_RANGES: Readonly<Record<ClearKey, Range>> = Object.freeze({ clearAfterQuests: [1, 100, true], clearAfterTurns: [5, 1000, true] });
// [최소, 최대, 정수만]
export const BUDGET_RANGES: Readonly<Record<BudgetKey, Range>> = Object.freeze({
  assignMin: [1, 500, true],
  planMax: [1, 50, true],
  turnMin: [1, 2000, true],
  ratio: [1, 10, false],
  step: [0.1, 5, false],
});
export const MAX_RESIDENT_RANGE: readonly [number, number] = Object.freeze([1, 1000] as const);

const MODEL_RE = /^[A-Za-z0-9._:\-[\]]{1,100}$/;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function isValidModel(v: unknown): v is string {
  return typeof v === 'string' && (v === 'default' || BOARD_MODEL_ALIASES.includes(v) || MODEL_RE.test(v));
}

function numberOk(v: unknown, [min, max, int]: Range): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!int || Number.isInteger(v));
}
const residentOk = (v: unknown): v is number | null => v === null || numberOk(v, [...MAX_RESIDENT_RANGE, true]);

export function readBoardSettings(settingsJson: unknown): BoardSettings {
  const raw = isObj(settingsJson) && isObj(settingsJson.boards) ? settingsJson.boards : {};
  const budgetRaw = isObj(raw.budget) ? raw.budget : {};
  const budget = {} as Budget;
  for (const [k, range] of Object.entries(BUDGET_RANGES) as [BudgetKey, Range][]) {
    budget[k] = numberOk(budgetRaw[k], range) ? budgetRaw[k] : BOARD_DEFAULTS.budget[k];
  }
  return {
    model: isValidModel(raw.model) ? raw.model : BOARD_DEFAULTS.model,
    mode: BOARD_MODES.includes(raw.mode as string) ? raw.mode as BoardMode : BOARD_DEFAULTS.mode,
    maxResident: residentOk(raw.maxResident) ? raw.maxResident : BOARD_DEFAULTS.maxResident,
    clearAfterQuests: numberOk(raw.clearAfterQuests, CLEAR_RANGES.clearAfterQuests) ? raw.clearAfterQuests : CLEAR_DEFAULTS.clearAfterQuests,
    clearAfterTurns: numberOk(raw.clearAfterTurns, CLEAR_RANGES.clearAfterTurns) ? raw.clearAfterTurns : CLEAR_DEFAULTS.clearAfterTurns,
    budget,
  };
}

export function ensureBoardModelKey(settingsJson: unknown): { changed: boolean; settings: Obj } {
  const s = isObj(settingsJson) ? settingsJson : {};
  if (isObj(s.boards) && 'model' in s.boards) return { changed: false, settings: s };
  return { changed: true, settings: { ...s, boards: { ...(isObj(s.boards) ? s.boards : {}), model: BOARD_DEFAULTS.model } } };
}

const ERR = Object.freeze({
  badPatch: 'qb.boardSettings.badPatch', unknownKey: 'qb.boardSettings.unknownKey', badModel: 'qb.boardSettings.badModel',
  badMode: 'qb.boardSettings.badMode', badNumber: 'qb.boardSettings.badNumber',
});
const fail = (code: keyof typeof ERR, field: string | null): PatchResult => ({ ok: false, error: ERR[code], field });

export function validatePatch(patch: unknown): PatchResult {
  if (!isObj(patch)) return fail('badPatch', null);
  const out: BoardSettingsPatch = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'model') {
      if (!isValidModel(v)) return fail('badModel', 'model');
      out.model = v;
    } else if (k === 'mode') {
      if (!BOARD_MODES.includes(v as string)) return fail('badMode', 'mode');
      out.mode = v as BoardMode;
    } else if (k === 'maxResident') {
      if (!residentOk(v)) return fail('badNumber', 'maxResident');
      out.maxResident = v;
    } else if (k in CLEAR_RANGES) {
      if (!numberOk(v, CLEAR_RANGES[k as ClearKey])) return fail('badNumber', k);
      out[k as ClearKey] = v;
    } else if (k === 'budget') {
      if (!isObj(v)) return fail('badNumber', 'budget');
      const b: Partial<Budget> = {};
      for (const [bk, bv] of Object.entries(v)) {
        if (!(bk in BUDGET_RANGES)) return fail('unknownKey', `budget.${bk}`);
        if (!numberOk(bv, BUDGET_RANGES[bk as BudgetKey])) return fail('badNumber', `budget.${bk}`);
        b[bk as BudgetKey] = bv;
      }
      out.budget = b;
    } else {
      return fail('unknownKey', k);
    }
  }
  return { ok: true, patch: out };
}

export function applyPatch(settingsJson: unknown, patch: BoardSettingsPatch | null | undefined): Obj {
  const s = isObj(settingsJson) ? settingsJson : {};
  const prev = isObj(s.boards) ? s.boards : {};
  const next: Obj = { ...prev };
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === 'budget') next.budget = { ...(isObj(prev.budget) ? prev.budget : {}), ...(v as Partial<Budget>) };
    else next[k] = v;
  }
  return { ...s, boards: next };
}

export function resolveModel(roomId: string, boardsJson: unknown, settings: unknown): string {
  const own = isObj(boardsJson) && isObj(boardsJson.boards) ? (boardsJson.boards[roomId] as { model?: unknown } | undefined)?.model : undefined;
  if (isValidModel(own)) return own;
  const global = isObj(settings) ? settings.model : undefined;
  if (isValidModel(global)) return global;
  return 'default';
}

export function featureEnabled(env: Record<string, string | undefined> | null | undefined = process.env): boolean {
  return env?.JIMUSHO_BOARDS !== '0';
}
