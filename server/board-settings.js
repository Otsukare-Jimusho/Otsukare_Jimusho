// 게시판 설정 (기획서 11.20·11.15·6.6·6.8) — 순수 함수만 둔다. 파일 읽기·쓰기는 부르는 쪽(index.js, dev4)이 한다.
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
// 저장 위치: data/settings.json 의 `boards` 키
//   boards: { model, mode, maxResident, budget: { assignMin, planMax, turnMin, ratio, step } }
//   `enabled`·`consented`는 두지 않는다(Q10, Q16).
//
// export const BOARD_MODEL_ALIASES = ['opus', 'sonnet', 'haiku']
// export const BOARD_MODES = ['always', 'onDemand']
// export const BOARD_DEFAULTS = { model:'opus', mode:'always', maxResident:null(무제한),
//                                 budget:{ assignMin:20, planMax:3, turnMin:40, ratio:1.5, step:0.5 } }
//
// readBoardSettings(settingsJson) → { model, mode, maxResident, budget:{…} }
//   settingsJson: settings.json 전체 객체(없거나 깨졌으면 {}). 빠지거나 잘못된 값은 기본값으로 채운다. 던지지 않는다.
//   model: 저장값 그대로(별칭·'default'·형식이 맞는 id). 키가 없으면 'opus'.
//
// ensureBoardModelKey(settingsJson) → { changed: boolean, settings }   (11.15 "키가 없으면 opus를 기록")
//   settings.boards.model 키가 없을 때만 'opus'를 넣은 새 객체를 돌려준다. 'default'·다른 값은 덮어쓰지 않는다.
//   changed=true면 부르는 쪽이 settings.json에 저장한다(서버 시작 때 1회).
//
// isValidModel(v) → boolean   별칭 3개 | 'default' | /^[A-Za-z0-9._:\-\[\]]{1,100}$/
//
// validatePatch(patch) → { ok: true, patch: 정규화된 부분 객체 } | { ok: false, error: 'qb.boardSettings.<code>', field }
//   허용 키: model, mode, maxResident(null | 정수 1..100), budget.{assignMin 1..200, planMax 1..50, turnMin 1..1000,
//   ratio 1..10, step 0.1..5}. 모르는 키 → error 'unknownKey'. 형식 오류 → 'badModel' | 'badMode' | 'badNumber'.
//
// applyPatch(settingsJson, patch) → 새 settingsJson   (validatePatch 통과한 patch만. budget은 키 단위로 합친다)
//
// resolveModel(roomId, boardsJson, settings) → string | null   (11.15 순서)
//   방별(boardsJson.boards[roomId].model) → 전역(settings.model, readBoardSettings 결과) → 'default'.
//   반환값이 'default'면 `--model`을 붙이지 않는다(dev1 boardSummonArgs가 판단). null은 돌려주지 않는다.
//
// featureEnabled(env = process.env) → boolean
//   개발 중 기본값 0(11.17): env.JIMUSHO_BOARDS === '1'일 때만 true. 출시 커밋에서 기본 1로 바꾼다(PM 결정).
// ─────────────────────────────────────────────────────────────────────────────

export const BOARD_MODEL_ALIASES = Object.freeze(['opus', 'sonnet', 'haiku']);
export const BOARD_MODES = Object.freeze(['always', 'onDemand']);
export const BOARD_DEFAULTS = Object.freeze({
  model: 'opus',
  mode: 'always',
  maxResident: null,
  budget: Object.freeze({ assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 }),
});

// W0 뼈대: 기본값만 돌려준다. 본 구현은 W1.
export function readBoardSettings(_settingsJson) {
  return { ...BOARD_DEFAULTS, budget: { ...BOARD_DEFAULTS.budget } };
}

export function ensureBoardModelKey(settingsJson) {
  return { changed: false, settings: settingsJson || {} };
}

export function isValidModel(_v) {
  return false;
}

export function validatePatch(_patch) {
  return { ok: false, error: 'qb.boardSettings.notImplemented' };
}

export function applyPatch(settingsJson, _patch) {
  return settingsJson || {};
}

export function resolveModel(_roomId, _boardsJson, _settings) {
  return 'default';
}

export function featureEnabled(env = process.env) {
  return env.JIMUSHO_BOARDS === '1';
}
