// 퀘스트 계획 검증 · 예산 산식 · assign 판정 (순수 함수, 기획서 11.10 · 5.2 · E18 · AC9b · AC12 · AC18). 소유: dev3
//  - 부작용 없음. 입력을 바꾸지 않는다. index.js·quests.js를 import하지 않는다(quests.js가 이 파일을 import한다)
//  - 오류는 { code, key?, detail? } 객체. code는 아래 PLAN_ERRORS·ASSIGN_ERRORS 중 하나 (게시판 도구 응답에 그대로 실린다)
//
// ── 확정 시그니처 (W0) ─────────────────────────────────────────────────────────────
// 상수
//   PLAN_ITEMS_MAX = 20            계획 항목 상한
//   PLAN_KEY_MAX = 40              key 길이(UTF-16). 형식 /^[A-Za-z0-9_-]+$/
//   PLAN_TITLE_MAX = 120, PLAN_TEXT_MAX = 4000
//   DEFAULT_BUDGET = { assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 }   (= settings.boards.budget 기본값, 11.20)
//   TURNS_PER_ITEM = 3             턴 상한의 항목 배수(11.10 `planItemsMax×3`). 고정 상수(D-Z13). 계획 예산 3은 planMax
//   LIVE_SUB = ['queued','working','waiting','reported']   멱등 판정에서 "살아 있는" sub. 저장 상태가 파생 전이면
//                                  failed·cancelled가 아닌 것은 모두 살아 있다고 본다
//
// validatePlan(items, { participants }) → { ok: true, items } | { ok: false, error }
//   items: [{ key, title, text?, assignee: agentId|null, deps?: key[] }]
//   반환 items는 정규화본(trim, deps 중복 제거, 빠진 필드는 '' / [] / null)
//   검사 순서: 배열·개수(1..20) → 항목 모양 → key 형식·유일 → deps 참조(자기 참조 포함) → DAG(순환) → 담당 ∈ participants ∪ null
//   error.code: 'planNotArray' | 'planEmpty' | 'planTooLarge' | 'planBadItem' | 'planBadKey' | 'planDupKey'
//               | 'planUnknownDep' | 'planCycle' | 'planBadAssignee'   (key = 문제 항목, detail = 순환 경로 key[] 등)
//
// diffPlan(prevItems | null, nextItems) → string[]   바뀐 key (추가 포함, 정렬). title·text·assignee·deps(순서 무시) 비교
//   prev가 null(첫 계획)이면 []. 카드의 `✎ 지난 계획과 달라짐` 표시용
//
// newBudget(round) → { round, planItemsMax: 0, extensions: 0, assign:{used:0}, plan:{used:0}, turns:{used:0, human:0} }
//   (11.10 저장 필드. 차수가 바뀔 때 dev2가 새로 만든다)
// bumpPlanItems(budget, itemCount) → 새 budget (planItemsMax = max(이전, itemCount), R2-3-02)
// budgetCfg(cfg?) → DEFAULT_BUDGET에 cfg(settings.boards.budget)를 덮은 값. 숫자가 아니거나 범위 밖이면 기본값
// budgetLimits(budget, cfg?) → { assign, plan, turns }   (선형, R3-3-01)
//   assign = ⌈max(assignMin, ⌈planItemsMax×ratio⌉) × (1 + step×extensions)⌉
//   plan   = ⌈planMax × (1 + step×extensions)⌉
//   turns  = ⌈max(turnMin, planItemsMax×TURNS_PER_ITEM) × (1 + step×extensions)⌉
// budgetLeft(budget, cfg?) → { assign, plan, turns }   남은 양 = max(0, 상한 − used). turns는 turns.used만 센다(human 제외)
// budgetExhausted(budget, cfg?) → ('assign'|'plan'|'turns')[]   used ≥ 상한인 것. 비어 있지 않으면 blocked(budget) (증가 직후 검사)
//
// assignCheck(quest, planKey, agentId, { bodyRev, cfg? }) → { ok: true, agentId, existingSubId? } | { ok: false, error }
//   quest: dev2 Quest { status, blockedReason, round, planFirst, participants, bodyRev, plan:{ items, approved }, subs:[{id, planKey, round, status}], budget }
//   agentId: null/undefined면 항목 assignee를 쓴다. 항목 assignee가 있는데 다르면 거부(담당 변경은 quest_plan으로)
//   판정 순서: 멱등(지금 차수 같은 planKey에 살아 있는 sub → existingSubId, 다른 검사 없이 ok) → 상태 → 항목 → 승인(planFirst) → bodyRev
//             → 담당(참여 동료) → 의존(지금 차수에서 전부 reported, 또는 skipSub로 뺀 항목 = sub.skipped, D-Z5) → 배정 예산
//   예산 판정은 used ≥ 상한이면 거부(D-Z4)
//   error.code: 'questClosed' | 'noSuchItem' | 'notApproved' | 'bodyRevMismatch' | 'noAssignee' | 'assigneeMismatch'
//               | 'notParticipant' | 'depsNotReported' | 'budgetAssign'
// ──────────────────────────────────────────────────────────────────────────────────

export const PLAN_ITEMS_MAX = 20;
export const PLAN_KEY_MAX = 40;
export const PLAN_TITLE_MAX = 120;
export const PLAN_TEXT_MAX = 4000;
export const DEFAULT_BUDGET = Object.freeze({ assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 });
export const TURNS_PER_ITEM = 3;
export const LIVE_SUB = Object.freeze(['queued', 'working', 'waiting', 'reported']);
export const PLAN_ERRORS = Object.freeze(['planNotArray', 'planEmpty', 'planTooLarge', 'planBadItem', 'planBadKey', 'planDupKey', 'planUnknownDep', 'planCycle', 'planBadAssignee']);
export const ASSIGN_ERRORS = Object.freeze(['questClosed', 'noSuchItem', 'notApproved', 'bodyRevMismatch', 'noAssignee', 'assigneeMismatch', 'notParticipant', 'depsNotReported', 'budgetAssign']);

// W0 뼈대: 아래는 아직 아무것도 하지 않는다 (W1에서 구현)
export function validatePlan(items, { participants = [] } = {}) {
  return { ok: true, items: Array.isArray(items) ? items : [] };
}

export function diffPlan(prevItems, nextItems) {
  return [];
}

export function newBudget(round = 1) {
  return { round, planItemsMax: 0, extensions: 0, assign: { used: 0 }, plan: { used: 0 }, turns: { used: 0, human: 0 } };
}

export function bumpPlanItems(budget, itemCount) {
  return budget;
}

export function budgetCfg(cfg) {
  return { ...DEFAULT_BUDGET };
}

export function budgetLimits(budget, cfg) {
  return { assign: 0, plan: 0, turns: 0 };
}

export function budgetLeft(budget, cfg) {
  return { assign: 0, plan: 0, turns: 0 };
}

export function budgetExhausted(budget, cfg) {
  return [];
}

export function assignCheck(quest, planKey, agentId, { bodyRev, cfg } = {}) {
  return { ok: false, error: { code: 'noSuchItem', key: planKey } };
}
