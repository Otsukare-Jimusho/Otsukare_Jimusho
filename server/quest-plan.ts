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
//   agentId: null/undefined면 항목 assignee를 쓴다. 다르면 재배정(D-Z22): 참여 동료이고 지금 차수에 살아 있는 sub가 없으면 받는다.
//            반환 agentId가 항목 assignee와 다르면 store.createSub가 항목 assignee를 갱신한다(dev2)
//   판정 순서: 멱등(지금 차수 같은 planKey에 살아 있는 sub → existingSubId, 다른 검사 없이 ok) → 상태 → 항목 → 승인(planFirst) → bodyRev
//             → 담당(참여 동료) → 의존(지금 차수에서 전부 reported, 또는 skipSub로 뺀 항목 = sub.skipped, D-Z5) → 배정 예산
//   예산 판정은 used ≥ 상한이면 거부(D-Z4)
//   error.code: 'questClosed' | 'noSuchItem' | 'notApproved' | 'bodyRevMismatch' | 'noAssignee'
//               | 'notParticipant' | 'depsNotReported' | 'depAbandoned' | 'itemAbandoned' | 'needsDecision' | 'budgetAssign'
//   blocked(repeatedFailure)이면 blockedInfo.planKey 항목은 needsDecision(사람의 retrySub·skipSub 전까지). 다른 항목은 통과
//   상태: done·cancelled·failed·reviewing·posted → questClosed, blocked(planApproval) → notApproved, blocked(budget) → budgetAssign.
//         planning·in_progress·그 밖의 blocked는 통과(나머지 검사로 판정)
//
// 의존 판정 (D-Z5·D-Z19). "지금 차수" sub만 본다. 저장 sub 상태: reported·done·failed·cancelled는 종결, 그 밖은 살아 있음
// depsSatisfied(quest, planKey) → { ok, pending: key[] }   dep마다 지금 차수 sub 중 reported·done 또는 (cancelled && skipped)가 있으면 충족.
//   일반 failed·removed·moved·fired는 "아직 안 끝남"(재배정 대기)
// abandonedKeys(quest) → string[]   plan.items[].abandoned === true인 key(지금 차수에 cancel_sub abandon으로 접음, dev2 저장)
// depBlockers(quest, planKey) → key[]   이 항목이 의존하는(연쇄 포함) key 중 abandon된 것. 비어 있지 않으면 depFailed 대상
// depFailedKeys(quest) → key[]   abandon된 key에 의존하는(연쇄) 모든 항목 key. abandon된 key 자신은 빼고 정렬 (dev2가 depFailed 전이에 쓴다)
// holdsKey(sub): 멱등 판정의 "살아 있는" sub = failed·cancelled가 아님(reported·done 포함)
// isLiveSub(sub): 아직 안 끝남 = 종결(reported·done·failed·cancelled) 아님 (D-Z6 reviewing 판정용)
// isStartedSub(sub): 시작됨 = dispatchedAt 있음 또는 종결
// ──────────────────────────────────────────────────────────────────────────────────

// 정규화한 계획 항목 (validatePlan 결과)
export type PlanItem = { key: string; title: string; text: string; assignee: string | null; deps: string[] };
export type PlanError = { code: string; key?: string; detail?: unknown };
export type PlanFail = { ok: false; error: PlanError };
export type Budget = { round: number; planItemsMax: number; extensions: number; assign: { used: number }; plan: { used: number }; turns: { used: number; human: number } };
export type BudgetCfg = { assignMin: number; planMax: number; turnMin: number; ratio: number; step: number };
export type BudgetCounts = { assign: number; plan: number; turns: number };
export type BudgetKind = keyof BudgetCounts;
// 판정 함수가 읽는 모양. 저장 Quest(quests.js)도, 테스트의 부분 객체도 받도록 필드를 모두 느슨하게 둔다
export type BudgetLike = { planItemsMax?: number; extensions?: number; assign?: { used?: number }; plan?: { used?: number }; turns?: { used?: number } };
export type ItemLike = { key: string; title?: string; text?: string; assignee?: string | null; deps?: string[]; abandoned?: boolean; depFailed?: boolean };
export type SubLike = { id?: string; planKey?: string; round?: number; status?: string; agentId?: string | null; skipped?: boolean; dispatchedAt?: number | null };
export type QuestLike = {
  status?: string; blockedReason?: string | null; blockedInfo?: Record<string, unknown> | null; round?: number; planFirst?: boolean;
  participants?: string[]; bodyRev?: number; plan?: { items?: ItemLike[]; approved?: boolean; abandoned?: string[] }; subs?: SubLike[]; budget?: BudgetLike | null;
};

export const PLAN_ITEMS_MAX = 20;
export const PLAN_KEY_MAX = 40;
export const PLAN_TITLE_MAX = 120;
export const PLAN_TEXT_MAX = 4000;
export const DEFAULT_BUDGET: Readonly<BudgetCfg> = Object.freeze({ assignMin: 20, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.5 });
export const TURNS_PER_ITEM = 3;
export const LIVE_SUB = Object.freeze(['queued', 'working', 'waiting', 'reported']);
export const PLAN_ERRORS = Object.freeze(['planNotArray', 'planEmpty', 'planTooLarge', 'planBadItem', 'planBadKey', 'planDupKey', 'planUnknownDep', 'planCycle', 'planBadAssignee']);
export const ASSIGN_ERRORS = Object.freeze(['questClosed', 'noSuchItem', 'notApproved', 'bodyRevMismatch', 'noAssignee', 'notParticipant', 'depsNotReported', 'depAbandoned', 'itemAbandoned', 'needsDecision', 'budgetAssign']);
export const TERMINAL_SUB = Object.freeze(['reported', 'done', 'failed', 'cancelled']);

const KEY_RE = /^[A-Za-z0-9_-]+$/;
const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
// 부동소수 오차(예: 3×1.1)로 올림이 한 칸 튀지 않게
const ceil = (v: number) => Math.ceil(v - 1e-9);
const err = (code: string, extra?: Omit<PlanError, 'code'>): PlanFail => ({ ok: false, error: { code, ...extra } });

// items는 게시판이 보낸 JSON(외부 입력)
export function validatePlan(items: unknown, { participants = [] }: { participants?: readonly string[] } = {}): { ok: true; items: PlanItem[] } | PlanFail {
  if (!Array.isArray(items)) return err('planNotArray');
  if (items.length === 0) return err('planEmpty');
  if (items.length > PLAN_ITEMS_MAX) return err('planTooLarge', { detail: { max: PLAN_ITEMS_MAX, got: items.length } });
  const out: PlanItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!isObj(it)) return err('planBadItem', { detail: { index: i } });
    const key = isStr(it.key) ? it.key.trim() : it.key;
    if (!isStr(key) || !key || key.length > PLAN_KEY_MAX || !KEY_RE.test(key)) return err('planBadKey', { key: isStr(key) ? key : undefined, detail: { index: i } });
    const title = isStr(it.title) ? it.title.trim() : null;
    if (!title || title.length > PLAN_TITLE_MAX) return err('planBadItem', { key, detail: { field: 'title' } });
    if (it.text != null && !isStr(it.text)) return err('planBadItem', { key, detail: { field: 'text' } });
    const text = isStr(it.text) ? it.text.trim() : ''; // 위에서 null·문자열만 남았다
    if (text.length > PLAN_TEXT_MAX) return err('planBadItem', { key, detail: { field: 'text' } });
    const assignee = it.assignee ?? null;
    if (assignee !== null && !isStr(assignee)) return err('planBadItem', { key, detail: { field: 'assignee' } });
    const rawDeps = it.deps ?? [];
    if (!(Array.isArray(rawDeps) && rawDeps.every(isStr))) return err('planBadItem', { key, detail: { field: 'deps' } });
    const deps = [...new Set(rawDeps.map((d) => d.trim()))];
    out.push({ key, title, text, assignee, deps });
  }
  const keys = new Set<string>();
  for (const it of out) {
    if (keys.has(it.key)) return err('planDupKey', { key: it.key });
    keys.add(it.key);
  }
  for (const it of out) {
    if (it.deps.includes(it.key)) return err('planCycle', { key: it.key, detail: [it.key, it.key] });
    const bad = it.deps.find((d) => !keys.has(d));
    if (bad !== undefined) return err('planUnknownDep', { key: it.key, detail: bad });
  }
  const cycle = findCycle(out);
  if (cycle) return err('planCycle', { key: cycle[0], detail: cycle });
  const allowed = new Set(participants);
  for (const it of out) if (it.assignee !== null && !allowed.has(it.assignee)) return err('planBadAssignee', { key: it.key, detail: it.assignee });
  return { ok: true, items: out };
}

// 순환이 있으면 [k1, k2, …, k1] 경로, 없으면 null
function findCycle(items: PlanItem[]): string[] | null {
  const deps = new Map(items.map((it) => [it.key, it.deps]));
  const state = new Map<string, number>(); // 1 = 방문 중, 2 = 끝
  const stack: string[] = [];
  const visit = (k: string): string[] | null => {
    state.set(k, 1);
    stack.push(k);
    for (const d of deps.get(k) ?? []) {
      if (state.get(d) === 1) return [...stack.slice(stack.indexOf(d)), d];
      if (!state.get(d)) {
        const c = visit(d);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(k, 2);
    return null;
  };
  for (const it of items) if (!state.get(it.key)) {
    const c = visit(it.key);
    if (c) return c;
  }
  return null;
}

export function diffPlan(prevItems: readonly ItemLike[] | null | undefined, nextItems: readonly ItemLike[]): string[] {
  if (!Array.isArray(prevItems) || !Array.isArray(nextItems)) return [];
  const isItem = (v: ItemLike) => isObj(v); // 좁히지 않는 판정(ItemLike 모양 유지)
  const prev = new Map(prevItems.filter(isItem).map((it) => [it.key, it]));
  const norm = (d: unknown) => [...new Set((d ?? []) as string[])].sort().join('\n');
  const changed: string[] = [];
  for (const it of nextItems) {
    if (!isItem(it)) continue;
    const p = prev.get(it.key);
    if (!p || (p.title ?? '') !== (it.title ?? '') || (p.text ?? '') !== (it.text ?? '') || (p.assignee ?? null) !== (it.assignee ?? null) || norm(p.deps) !== norm(it.deps)) changed.push(it.key);
  }
  return changed.sort();
}

export function newBudget(round = 1): Budget {
  return { round, planItemsMax: 0, extensions: 0, assign: { used: 0 }, plan: { used: 0 }, turns: { used: 0, human: 0 } };
}

export function bumpPlanItems(budget: Budget | null | undefined, itemCount: number): Budget {
  const b = budget ?? newBudget();
  const n = Math.max(b.planItemsMax || 0, Number.isFinite(itemCount) ? itemCount : 0);
  return n === b.planItemsMax ? b : { ...b, planItemsMax: n };
}

const POS_INT = ['assignMin', 'planMax', 'turnMin'] as const;
// cfg = settings.boards.budget (설정 파일 JSON)
export function budgetCfg(cfg: unknown): BudgetCfg {
  const out: BudgetCfg = { ...DEFAULT_BUDGET };
  if (!isObj(cfg)) return out;
  for (const k of POS_INT) { const v = cfg[k]; if (typeof v === 'number' && Number.isInteger(v) && v >= 1) out[k] = v; }
  for (const k of ['ratio', 'step'] as const) { const v = cfg[k]; if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v; }
  return out;
}

export function budgetLimits(budget: BudgetLike | null | undefined, cfg?: unknown): BudgetCounts {
  const c = budgetCfg(cfg);
  const n = budget?.planItemsMax || 0;
  const mult = 1 + c.step * (budget?.extensions || 0);
  return {
    assign: ceil(Math.max(c.assignMin, ceil(n * c.ratio)) * mult),
    plan: ceil(c.planMax * mult),
    turns: ceil(Math.max(c.turnMin, n * TURNS_PER_ITEM) * mult),
  };
}

const usedOf = (budget: BudgetLike | null | undefined): BudgetCounts => ({ assign: budget?.assign?.used || 0, plan: budget?.plan?.used || 0, turns: budget?.turns?.used || 0 });

export function budgetLeft(budget: BudgetLike | null | undefined, cfg?: unknown): BudgetCounts {
  const lim = budgetLimits(budget, cfg);
  const used = usedOf(budget);
  return { assign: Math.max(0, lim.assign - used.assign), plan: Math.max(0, lim.plan - used.plan), turns: Math.max(0, lim.turns - used.turns) };
}

export function budgetExhausted(budget: BudgetLike | null | undefined, cfg?: unknown): BudgetKind[] {
  const lim = budgetLimits(budget, cfg);
  const used = usedOf(budget);
  return (['assign', 'plan', 'turns'] as const).filter((k) => used[k] >= lim[k]);
}

// 멱등 판정용: failed·cancelled가 아니면 그 key를 쥐고 있다(reported·done 포함, R2-3-01)
type MaybeSub = SubLike | null | undefined;
type MaybeQuest = QuestLike | null | undefined;
export const holdsKey = (sub: MaybeSub) => !!sub && sub.status !== 'failed' && sub.status !== 'cancelled';
export const isLiveSub = (sub: MaybeSub) => !!sub && !TERMINAL_SUB.includes(sub.status as string);
export const isStartedSub = (sub: MaybeSub) => !!sub && (sub.dispatchedAt != null || TERMINAL_SUB.includes(sub.status as string));
const roundOf = (quest: MaybeQuest) => quest?.round ?? 1;
const subsNow = (quest: MaybeQuest, key?: string) => (quest?.subs ?? []).filter((s) => (s.round ?? 1) === roundOf(quest) && (key === undefined || s.planKey === key));
const itemsOf = (quest: MaybeQuest) => quest?.plan?.items ?? [];
const satisfies = (s: SubLike) => s.status === 'reported' || s.status === 'done' || (s.status === 'cancelled' && s.skipped === true);

export function depsSatisfied(quest: MaybeQuest, planKey: string) {
  const item = itemsOf(quest).find((it) => it.key === planKey);
  const pending = (item?.deps ?? []).filter((d) => !subsNow(quest, d).some(satisfies));
  return { ok: pending.length === 0, pending };
}

export function abandonedKeys(quest: MaybeQuest): string[] {
  const keys = new Set(itemsOf(quest).filter((it) => it?.abandoned === true).map((it) => it.key));
  const extra = quest?.plan?.abandoned;
  if (Array.isArray(extra)) for (const k of extra) keys.add(k);
  return [...keys].sort();
}

// key가 (연쇄로) 의존하는 모든 key
function ancestors(quest: MaybeQuest, key: string) {
  const deps = new Map(itemsOf(quest).map((it) => [it.key, it.deps ?? []]));
  const seen = new Set<string>();
  const walk = (k: string) => {
    for (const d of deps.get(k) ?? []) if (!seen.has(d)) { seen.add(d); walk(d); }
  };
  walk(key);
  return seen;
}

export function depBlockers(quest: MaybeQuest, planKey: string): string[] {
  const ab = new Set(abandonedKeys(quest));
  return [...ancestors(quest, planKey)].filter((k) => ab.has(k)).sort();
}

export function depFailedKeys(quest: MaybeQuest): string[] {
  const ab = new Set(abandonedKeys(quest));
  if (!ab.size) return [];
  return itemsOf(quest).map((it) => it.key).filter((k) => !ab.has(k) && depBlockers(quest, k).length > 0).sort();
}

const CLOSED = ['done', 'cancelled', 'failed', 'reviewing', 'posted'];

export function assignCheck(quest: MaybeQuest, planKey: string, agentId: unknown, { bodyRev, cfg }: { bodyRev?: unknown; cfg?: unknown } = {}): { ok: true; agentId: string | null; existingSubId?: string } | PlanFail {
  if (!isObj(quest)) return err('questClosed');
  const live = subsNow(quest, planKey).find(holdsKey);
  if (live) return { ok: true, agentId: live.agentId ?? null, existingSubId: live.id };
  if (CLOSED.includes(quest.status as string)) return err('questClosed', { detail: quest.status });
  if (quest.status === 'blocked' && quest.blockedReason === 'planApproval') return err('notApproved');
  if (quest.status === 'blocked' && quest.blockedReason === 'budget') return err('budgetAssign', { detail: budgetLeft(quest.budget, cfg) });
  const item = itemsOf(quest).find((it) => it.key === planKey);
  if (!item) return err('noSuchItem', { key: planKey });
  // 사람이 다시 맡기기/빼고 진행을 정할 때까지 그 항목은 배정하지 않는다(차단 무력화 방지)
  if (quest.status === 'blocked' && quest.blockedReason === 'repeatedFailure' && quest.blockedInfo?.planKey === planKey) return err('needsDecision', { key: planKey });
  if (quest.planFirst && !quest.plan?.approved) return err('notApproved', { key: planKey });
  if (bodyRev !== (quest.bodyRev ?? 0)) return err('bodyRevMismatch', { detail: { expected: quest.bodyRev ?? 0, got: bodyRev ?? null } });
  if (abandonedKeys(quest).includes(planKey)) return err('itemAbandoned', { key: planKey });
  if (agentId != null && !isStr(agentId)) return err('notParticipant', { key: planKey });
  const who = agentId ?? item.assignee ?? null;
  if (!who) return err('noAssignee', { key: planKey });
  if (!(quest.participants ?? []).includes(who)) return err('notParticipant', { key: planKey, detail: who });
  const blockers = depBlockers(quest, planKey);
  if (blockers.length) return err('depAbandoned', { key: planKey, detail: blockers });
  const deps = depsSatisfied(quest, planKey);
  if (!deps.ok) return err('depsNotReported', { key: planKey, detail: deps.pending });
  if (budgetLeft(quest.budget, cfg).assign <= 0) return err('budgetAssign', { detail: budgetLeft(quest.budget, cfg) });
  return { ok: true, agentId: who };
}
