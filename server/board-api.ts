// 게시판 도구 API: /board/api 인증 · 턴 검증 · 도구 6종 분배 (기획서 11.3 · 11.10 · 11.12 · E21 · AC12 · AC19). 소유: dev3
//  - index.js를 import하지 않는다. HTTP 읽기·쓰기는 dev4(index.js)가 하고, 여기서는 { secret, tool, args } → { status, body }만 한다
//  - 부작용을 직접 하지 않는다: store 변경 함수가 돌려준 events·effects를 응답과 함께 돌려주고 dev4가 실행한다
//
// ── HTTP 모양 (dev1 hooks/board-mcp.js와 약속) ─────────────────────────────────────
//   POST /board/api   헤더 x-jimusho-board-secret: <비밀값>   본문 { tool, args }
//   → 200 { ok: true, result }      → 200 { ok: false, error: { code, message, key?, detail? } }      → 403 { ok: false, error: { code: 'auth' } }
//   - 인증은 이 헤더 하나뿐. x-agent-id·HOOK 토큰은 보지 않는다(AC12-6)
//   - message는 게시판 LLM이 읽는 짧은 영문 설명(사람 화면 문구가 아니다). MCP 쪽은 code·message를 도구 오류 본문으로 넘긴다
//   - 본문 JSON 파싱 실패·tool 없음은 dev4가 400으로 돌려준다(여기에 오지 않는다)
//
// ── 확정 시그니처 (W0) ─────────────────────────────────────────────────────────────
// BOARD_API_PATH = '/board/api', BOARD_SECRET_HEADER = 'x-jimusho-board-secret'
// TOOLS: 조회 READ_TOOLS = ['roster','quest_list','quest_get'], 변경 WRITE_TOOLS = ['quest_plan','assign','cancel_sub','quest_update','integrate','quest_next_round']
//        특수 'hello': MCP 자식이 기동 직후 1번 부른다. 인증만 하고 boards.onHello(roomId)(비밀 파일 삭제, dev5) → result { roomId }
//                      noteCall은 하지 않는다(11.3 "출근 때의 hello는 제외")
// LOBBY_ROSTER_MAX = 30
// TOOL_SCHEMAS: { [tool]: { description, inputSchema } } — MCP tools/list용 인자 이름·필수 여부의 단일 출처(dev1이 import, 파일 끝)
//
// createBoardApi({ store, boards, rosterOf, now, settings, integrate }) → { handle }
//   assignGate: ({ roomId, quest, planKey }) → { ok } | { ok: false, keys }   (작업 방식 git의 '합친 뒤 배정' 게이트)
//   integrate: ({ roomId, quest, sub }) → { ok: true, result } | { ok: false, error }   (index.js — 검증·병합은 비동기로 하고
//              끝나면 게시판 outbox에 integration.merged / integration.failed 이벤트를 넣는다)
//   store    : dev2 createQuestStore — get, activeByRoom, byRoom, publicQuest, applyPlan, createSub, cancelSub, boardUpdate, budgetBlock
//   boards   : dev5 createBoards — authenticate(secret) → roomId|null, inflight(roomId) → rt.inflight|null,
//              noteCall(roomId), onHello(roomId), humanOnly(roomId, questId) → boolean
//   rosterOf : (roomId) → 방 소속 동료(roomIdOf 기준) [{ id, name, job, status, queue, queuePaused, hp, cwd, branch }]
//   now      : () → ms
//   settings : () → boardSettings (budget 상수 = settings().budget)
//
// handle({ secret, tool, args }) → { status, body, events?, effects? }
//   1. roomId = boards.authenticate(secret). null → 403
//   2. tool이 hello가 아니면 boards.noteCall(roomId) (조회 포함, 실패 응답도 센다)
//   3. 변경 도구는 boards.inflight(roomId)가 있을 때만. 없으면 { code: 'notBatchTurn' } (외부 입력 턴, E21)
//   4. questId는 그 방 퀘스트여야 한다(아니면 'noSuchQuest'). 변경 도구는 args.rev가 quest.rev와 같아야 한다('staleRev')
//   성공 응답의 result에는 변경 도구마다 budgetLeft(남은 양)를 싣는다
//
// 도구 인자 → result
//   roster({ questId? })
//     → { agents: [{ id, name, job, status, queueQuest, queueOther, queuePaused, hp, cwd, branch }],   참여 동료만
//         nonParticipants: [{ id, name, job }],                                                       상태·큐 없음(AC12-1)
//         total, shown }                                                                               로비는 합쳐 30명(출근 중 우선, 부록 A-3)
//     questId가 없으면 그 방 활성 퀘스트 참여자 합집합을 참여 동료로 본다
//   quest_list({}) → { quests: [{ id, title, status, blockedReason, round, planFirst, approved, rev, bodyRev, budgetLeft }] } (활성 + 최근 종료 5건)
//   quest_get({ questId }) → { quest, rev, bodyRev }   publicQuest + 요약 전문 + 타임라인 + 지난 차수 sub(조회 전용). rev·bodyRev는 최상위에도 싣는다
//   quest_plan({ questId, rev, items }) → { rev, changed: key[], budgetLeft }
//     받는 상태: planning · blocked(question|planApproval|noAdventurer)만(D-Z15, 아니면 'badStatus')
//     예산(D-Z25): humanOnly가 아닌 턴에서 plan.used ≥ 상한이면 'budgetPlan' + store.budgetBlock(questId, 'plan')
//     validatePlan → store.applyPlan(questId, items, { rev, humanTurn }). humanTurn = boards.humanOnly(roomId, questId)
//   assign({ questId, planKey, text?, bodyRev, rev, agentId? }) → { subId, existing, budgetLeft }
//     예산(D-Z25): assignCheck가 budgetAssign이고 아직 blocked(budget)이 아니면 store.budgetBlock(questId, 'assign'). 응답은 거부 + 그 events·effects
//     assignCheck → 기존 sub면 existing:true(변경 없음, rev 검사 전에 판정: 같은 묶음 재전송 AC11a)
//     아니면 rev 검사 → store.createSub(questId, { planKey, agentId, text, rev }). text가 없으면 항목 text(그것도 없으면 title)
//   cancel_sub({ questId, subId, rev }) → { budgetLeft }   미시작 건만('subStarted', 종결이면 'subClosed')
//     → store.cancelSub(questId, subId, { rev })
//   cancel_sub({ questId, planKey, abandon: true, rev }) → { budgetLeft }   그 항목을 지금 차수에서 접는다(D-Z19·D-Z19b)
//     지금 차수 그 항목 sub가 없음·queued·failed·cancelled일 때만. working·waiting·reported면 'subStarted'
//     → store.cancelSub(questId, queuedSubId|null, { rev, abandon: true, planKey })  (queued sub를 빼고 항목 abandoned, 뒤 항목 depFailed — dev2)
//   quest_update({ questId, rev, status?, reason?, question?, result?, suggestJobs?, suggestParticipants?, note?, title?, error? })
//     → { rev, budgetLeft }
//     status ∈ 'reviewing' | 'blocked' | 'failed'. done·cancelled 등 그 밖은 'badStatus'(AC12-2). failed는 planning·in_progress·blocked에서만(5.2)
//     blocked의 reason ∈ 'question' | 'noAdventurer'. noAdventurer는 info.byBoard=true로 건다(D-Z3)
//     reviewing은 지금 차수에 살아 있는 sub(queued·working·waiting)가 0일 때만('subsAlive', D-Z6)
//     result.files(경로 문자열)는 이 퀘스트 하위 보고 파일 중에서만('badResultFile'). store에는 [{ subId, path }]로 넘긴다
//     suggestParticipants에서 같은 방 비참여 동료가 아닌 id는 조용히 뺀다(AC12-7)
//   quest_next_round({ questId, rev, reason }) → { rev, round, loopLeft, budgetLeft }   자동 반복 퀘스트(loop)만('noLoop')
//     지금 차수에 살아 있는 sub가 0일 때만('subsAlive'). loop.used ≥ loop.max면 'loopLimit'. → store.nextRound
//
// 오류 code (quest-plan.js PLAN_ERRORS·ASSIGN_ERRORS 외)
//   'auth' | 'unknownTool' | 'badArgs' | 'notBatchTurn' | 'noSuchQuest' | 'staleRev' | 'noSuchSub' | 'subStarted'
//   | 'badStatus' | 'badReason' | 'badResultFile' | 'subsAlive' | 'subClosed' | 'budgetPlan' | store가 돌려준 code
// ──────────────────────────────────────────────────────────────────────────────────

import { validatePlan, diffPlan, budgetLeft, budgetLimits, assignCheck, isLiveSub, isStartedSub } from './quest-plan.js';
import type { QuestLike, ItemLike, SubLike, PlanItem } from './quest-plan.js';
import type { BoardPatch } from './quests.js';

// ── 타입 ──
// board-api가 읽는 퀘스트 필드 (dev2 저장 Quest와 테스트 가짜 모두 받도록 느슨하게)
export type ApiSub = SubLike & { id: string; files?: string[] };
export type ApiQuest = Omit<QuestLike, 'status' | 'plan' | 'subs'> & {
  id: string; roomId: string; status: string; title?: string; rev: number; updatedAt?: number;
  loop?: { max: number; used: number; fresh?: boolean } | null;
  plan?: { items?: ItemLike[]; approved?: boolean }; subs?: ApiSub[];
};
// events·effects는 index.js가 그대로 실행한다(quests.js QuestEvent·Effect를 받는 느슨한 모양)
export type ApiEvent = { type: string; [k: string]: unknown };
export type ApiEffect = { t: string; agentId?: string; [k: string]: unknown };
type Fx = { events?: ApiEvent[]; effects?: ApiEffect[] };
type StoreResult = (Fx & { ok?: boolean; error?: unknown; quest?: ApiQuest | null; subId?: string; sub?: { id: string }; existing?: boolean }) | null | undefined;
// 메서드 모양: 실제 createQuestStore 결과와 테스트 가짜 둘 다 받는다
export type BoardApiStore = {
  get(id: string): ApiQuest | null | undefined;
  byRoom(roomId: string): ApiQuest[] | null | undefined;
  activeByRoom(roomId: string): ApiQuest[] | null | undefined;
  publicQuest(q: ApiQuest): unknown;
  applyPlan(questId: string, items: PlanItem[], opts: { rev?: number; humanTurn?: boolean }): StoreResult;
  createSub(questId: string, opts: { planKey: string; agentId: string; text: string; rev?: number }): StoreResult;
  cancelSub(questId: string, subId: string | null, opts: { rev?: number; abandon?: boolean; planKey?: string }): StoreResult;
  boardUpdate(questId: string, patch: BoardPatch, opts: { rev?: number }): StoreResult;
  budgetBlock?(questId: string, kind: string): StoreResult;
  nextRound?(questId: string, opts: { rev?: number; reason?: string }): StoreResult;
};
export type BoardApiBoards = {
  authenticate(secret: string): string | null | undefined;
  onHello?(roomId: string): void;
  noteCall?(roomId: string): void;
  inflight(roomId: string): unknown;
  humanOnly?(roomId: string, questId: string): boolean;
};
export type RosterAgent = {
  id: string; name?: string; job?: string; status?: string; queue?: ({ questRef?: unknown } | null)[]; queuePaused?: unknown;
  hp?: number | null; cwd?: string | null; branch?: string | null;
};
export type BoardApiDeps = {
  store: BoardApiStore; boards: BoardApiBoards;
  rosterOf?: (roomId: string) => (RosterAgent | null | undefined)[] | null | undefined;
  now?: () => number;
  settings?: () => { budget?: unknown } | null | undefined;
  integrate?: ((x: { roomId: string; quest: ApiQuest; sub: ApiSub }) => { ok?: boolean; error?: unknown; result?: Record<string, unknown> } | null | undefined) | null;
  assignGate?: ((x: { roomId: string; quest: ApiQuest; planKey: string }) => { ok?: boolean; keys?: string[] } | null | undefined) | null;
};
type Args = Record<string, any>; // 게시판 MCP 도구 인자(외부 입력 JSON). handle이 하나씩 검증한다
export type ApiError = { code: string; message: string; [k: string]: unknown };
// 응답 본문은 게시판 LLM에게 가는 JSON
export type ApiResponse = {
  status: number;
  body: { ok: true; result: Record<string, any> } | { ok: false; error: ApiError };
  events?: ApiEvent[]; effects?: ApiEffect[];
};

export const BOARD_API_PATH = '/board/api';
export const BOARD_SECRET_HEADER = 'x-jimusho-board-secret';
export const READ_TOOLS = Object.freeze(['roster', 'quest_list', 'quest_get']);
export const WRITE_TOOLS = Object.freeze(['quest_plan', 'assign', 'cancel_sub', 'quest_update', 'integrate', 'quest_next_round']);
export const HELLO_TOOL = 'hello';
export const LOBBY_ROSTER_MAX = 30;
export const API_ERRORS = Object.freeze(['auth', 'unknownTool', 'badArgs', 'notBatchTurn', 'noSuchQuest', 'staleRev', 'noSuchSub', 'subStarted', 'badStatus', 'badReason', 'badResultFile', 'subsAlive', 'subClosed', 'budgetPlan', 'subNotReported', 'integrationOff', 'noWorktree', 'noTarget', 'integrationBusy', 'noSuchAgent', 'depsNotIntegrated', 'noLoop', 'loopLimit']);

export const QUEST_TITLE_MAX = 80;
export const NOTE_MAX = 4000;
export const SUGGEST_JOBS_MAX = 5;
const PLAN_STATES_BLOCKED = ['question', 'planApproval', 'noAdventurer']; // D-Z15
const BOARD_STATUSES = ['reviewing', 'blocked', 'failed']; // AC12-2: done·cancelled 불가
const BOARD_REASONS = ['question', 'noAdventurer'];
const ENDED = ['done', 'cancelled'];
const FAILABLE = ['planning', 'in_progress', 'blocked'];
const RECENT_ENDED = 5;

// 게시판 LLM이 읽는 짧은 영문 (사람 화면 문구가 아니다)
const MESSAGES: Record<string, string> = {
  auth: 'board secret rejected',
  unknownTool: 'unknown tool',
  badArgs: 'invalid arguments',
  notBatchTurn: 'write tools are only allowed while handling a server event batch (external input turn: read-only)',
  noSuchQuest: 'no such quest on this board',
  staleRev: 'quest changed; call quest_get and retry with the new rev',
  noSuchSub: 'no such sub',
  subStarted: 'sub already started; only unstarted subs can be cancelled',
  subClosed: 'sub already finished',
  badStatus: 'status not allowed here',
  badReason: 'blocked reason must be question or noAdventurer',
  badResultFile: 'result.files must come from sub reports of this quest',
  subsAlive: 'subs of this round are still queued or running',
  planNotArray: 'items must be an array',
  planEmpty: 'plan has no items',
  planTooLarge: 'plan has more than 20 items',
  planBadItem: 'plan item is malformed',
  planBadKey: 'plan key must match [A-Za-z0-9_-]{1,40}',
  planDupKey: 'duplicate plan key',
  planUnknownDep: 'dependency refers to an unknown key',
  planCycle: 'dependencies form a cycle',
  planBadAssignee: 'assignee must be a participant or null',
  questClosed: 'quest is not accepting assignments in its current status',
  noSuchItem: 'no such plan item',
  notApproved: 'plan is waiting for user approval',
  bodyRevMismatch: 'quest text changed; call quest_get and use the new bodyRev',
  noAssignee: 'plan item has no assignee',
  notParticipant: 'agent is not a participant of this quest',
  depsNotReported: 'dependencies are not reported yet in this round',
  depAbandoned: 'a dependency was abandoned in this round',
  itemAbandoned: 'this plan item was abandoned in this round',
  budgetAssign: 'assignment budget of this round is used up; the user must press continue',
  budgetPlan: 'plan budget of this round is used up; the user must press continue',
  needsDecision: 'this item failed repeatedly; waiting for the user to retry or skip it',
  subNotReported: 'only reported subs can be integrated',
  integrationOff: "this room's work mode is not git integration; results stay where each teammate made them",
  noWorktree: 'this teammate has no worktree (works directly in the shared folder); there is no branch to merge',
  noTarget: 'no integration branch found (set it in room settings or create the base branch)',
  integrationBusy: 'another integration is running in this room; wait for its integration event',
  noSuchAgent: 'the teammate of this sub no longer exists',
  depsNotIntegrated: 'dependencies are reported but not merged into the integration branch yet; integrate them first (detail = keys)',
  noLoop: 'this quest is not an auto-loop quest; report the result with quest_update status:"reviewing"',
  loopLimit: 'auto-loop round limit reached; report what is done and what is left with quest_update status:"reviewing"',
  badState: 'not allowed in the current quest status',
};

const isObj = (v: unknown): v is Record<string, any> => v != null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const ok = (result: Record<string, unknown>, extra?: Fx | null): ApiResponse => ({ status: 200, body: { ok: true, result }, ...(extra?.events?.length ? { events: extra.events } : {}), ...(extra?.effects?.length ? { effects: extra.effects } : {}) });
const fail = (code: string, extra?: Record<string, unknown>): ApiResponse => ({ status: 200, body: { ok: false, error: { code, message: MESSAGES[code] ?? code, ...extra } } });
const failErr = (e: unknown) => {
  const o = isObj(e) ? e : { code: isStr(e) ? e : 'badArgs' };
  const { code, ...rest } = o;
  return fail(code, rest);
};

export function createBoardApi({ store, boards, rosterOf = () => [], now = Date.now, settings = () => ({}), integrate: integrateFn = null, assignGate = null }: BoardApiDeps = {} as BoardApiDeps) {
  const cfg = () => settings()?.budget;
  const left = (q: ApiQuest | null | undefined) => budgetLeft(q?.budget, cfg());
  const roundOf = (q: ApiQuest) => q.round ?? 1;
  // 자동 반복 퀘스트면 { max, used, left }, 아니면 null (게시판이 다음 차수를 열 수 있는지 판단할 때 본다)
  const loopView = (q: ApiQuest) => (q.loop ? { max: q.loop.max, used: q.loop.used, left: Math.max(0, q.loop.max - q.loop.used), fresh: !!q.loop.fresh } : null);

  function questOf(roomId: string, questId: unknown) {
    if (!isStr(questId)) return null;
    const q = store.get(questId);
    return q && q.roomId === roomId ? q : null;
  }

  // store 변경 결과 → 응답. 성공이면 최신 quest의 rev·budgetLeft를 싣는다
  function fromStore(r: StoreResult, questId: string, result: Record<string, unknown> = {}) {
    if (!r || r.ok === false) return failErr(r?.error ?? 'badArgs');
    const q = r.quest ?? store.get(questId);
    return ok({ ...result, rev: q?.rev, budgetLeft: left(q) }, r);
  }

  // D-Z25: 예산 소진으로 거부할 때 blocked(budget)으로 바꾼다. 이미 blocked(budget)이면 부르지 않는다.
  // 다른 사유로 blocked면 store가 지금 사유를 유지한다(D-Z7) — 거부만으로 시도는 멈춘다
  function budgetBlocked(q: ApiQuest, kind: string, res: ApiResponse): ApiResponse {
    if ((q.status === 'blocked' && q.blockedReason === 'budget') || !store.budgetBlock) return res;
    const r = store.budgetBlock(q.id, kind);
    return { ...res, ...(r?.events?.length ? { events: r.events } : {}), ...(r?.effects?.length ? { effects: r.effects } : {}) };
  }

  function roster(roomId: string, args: Args) {
    let participants: Set<string>;
    if (args.questId !== undefined) {
      const q = questOf(roomId, args.questId);
      if (!q) return fail('noSuchQuest');
      participants = new Set(q.participants ?? []);
    } else {
      participants = new Set((store.activeByRoom(roomId) ?? []).flatMap((q) => q.participants ?? []));
    }
    const all = (rosterOf(roomId) ?? []).filter((a): a is RosterAgent => !!a && isStr(a.id));
    // 로비 30명 상한(부록 A-3): 참여 동료 → 출근 중 → 나머지, 같은 묶음 안에서는 원래 순서
    const rank = (a: RosterAgent) => (participants.has(a.id) ? 0 : 2) + (a.status && a.status !== 'offline' ? 0 : 1);
    const picked = all.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i).slice(0, LOBBY_ROSTER_MAX).sort((x, y) => x.i - y.i).map((x) => x.a);
    const agents: Record<string, unknown>[] = [];
    const nonParticipants: Record<string, unknown>[] = [];
    for (const a of picked) {
      if (participants.has(a.id)) {
        const queue = Array.isArray(a.queue) ? a.queue : [];
        const queueQuest = queue.filter((it) => it?.questRef).length;
        agents.push({ id: a.id, name: a.name, job: a.job, status: a.status, queueQuest, queueOther: queue.length - queueQuest, queuePaused: !!a.queuePaused, hp: a.hp ?? null, cwd: a.cwd ?? null, branch: a.branch ?? null });
      } else {
        nonParticipants.push({ id: a.id, name: a.name, job: a.job });
      }
    }
    return ok({ agents, nonParticipants, total: all.length, shown: picked.length });
  }

  function questList(roomId: string) {
    const list = store.byRoom(roomId) ?? [];
    const active = list.filter((q) => !ENDED.includes(q.status));
    const ended = list.filter((q) => ENDED.includes(q.status)).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, RECENT_ENDED);
    const quests = [...active, ...ended].map((q) => ({ id: q.id, title: q.title, status: q.status, blockedReason: q.blockedReason ?? null, round: roundOf(q), planFirst: !!q.planFirst, approved: !!q.plan?.approved, loop: loopView(q), rev: q.rev, bodyRev: q.bodyRev ?? 0, budgetLeft: left(q) }));
    return ok({ quests });
  }

  function questGet(roomId: string, args: Args) {
    const q = questOf(roomId, args.questId);
    if (!q) return fail('noSuchQuest');
    return ok({ quest: store.publicQuest(q), rev: q.rev, bodyRev: q.bodyRev ?? 0 });
  }

  function questPlan(roomId: string, q: ApiQuest, args: Args) {
    if (!(q.status === 'planning' || (q.status === 'blocked' && PLAN_STATES_BLOCKED.includes(q.blockedReason as string)))) return fail('badStatus', { detail: q.status === 'blocked' ? `blocked(${q.blockedReason})` : q.status });
    const v = validatePlan(args.items, { participants: q.participants ?? [] });
    if (!v.ok) return failErr(v.error);
    const prev = q.plan?.items?.length ? q.plan.items : null;
    const changed = diffPlan(prev, v.items);
    const humanTurn = !!boards.humanOnly?.(roomId, q.id);
    // D-Z25: 계획 예산을 넘는 시도에서 막는다(사람 행동만인 턴은 예산에서 빠지므로 막지 않는다)
    if (!humanTurn && (q.budget?.plan?.used || 0) >= budgetLimits(q.budget, cfg()).plan) return budgetBlocked(q, 'plan', fail('budgetPlan', { detail: left(q) }));
    return fromStore(store.applyPlan(q.id, v.items, { rev: args.rev, humanTurn }), q.id, { changed });
  }

  function assign(roomId: string, q: ApiQuest, args: Args) {
    if (!isStr(args.planKey)) return fail('badArgs', { detail: 'planKey' });
    if (args.text != null && !isStr(args.text)) return fail('badArgs', { detail: 'text' });
    const ac = assignCheck(q, args.planKey, args.agentId ?? null, { bodyRev: args.bodyRev, cfg: cfg() });
    if (!ac.ok && ac.error.code === 'budgetAssign') return budgetBlocked(q, 'assign', failErr(ac.error)); // D-Z25
    if (!ac.ok) return failErr(ac.error);
    if (ac.existingSubId) return ok({ subId: ac.existingSubId, existing: true, rev: q.rev, budgetLeft: left(q) });
    if (args.rev !== q.rev) return fail('staleRev', { detail: { rev: q.rev } });
    // 작업 방식 git: 앞 항목(deps)이 통합 브랜치에 들어가기 전에는 배정하지 않는다(index.js assignGate)
    const gate = assignGate?.({ roomId, quest: q, planKey: args.planKey });
    if (gate && gate.ok === false) return fail('depsNotIntegrated', { detail: gate.keys ?? [] });
    const item = q.plan!.items!.find((it) => it.key === args.planKey)!; // assignCheck가 항목이 있음을 확인했다
    const text = args.text?.trim() || item.text || item.title;
    // 새 배정이면 assignCheck가 담당을 정했다(없으면 noAssignee로 거부)
    const r = store.createSub(q.id, { planKey: args.planKey, agentId: ac.agentId as string, text, rev: args.rev });
    return fromStore(r, q.id, { subId: r?.subId ?? r?.sub?.id ?? null, existing: r?.existing === true });
  }

  function cancelSub(roomId: string, q: ApiQuest, args: Args) {
    if (args.abandon === true) {
      if (!isStr(args.planKey)) return fail('badArgs', { detail: 'planKey' });
      if (!(q.plan?.items ?? []).some((it) => it.key === args.planKey)) return fail('noSuchItem', { key: args.planKey });
      const subs = (q.subs ?? []).filter((s) => (s.round ?? 1) === roundOf(q) && s.planKey === args.planKey);
      // D-Z19b: 없음·queued·failed·cancelled만. working·waiting(시작됨)·reported·done은 거부
      if (subs.some((s) => (isLiveSub(s) && isStartedSub(s)) || s.status === 'reported' || s.status === 'done')) return fail('subStarted', { key: args.planKey });
      const queued = subs.find((s) => isLiveSub(s) && !isStartedSub(s));
      return fromStore(store.cancelSub(q.id, queued?.id ?? null, { rev: args.rev, abandon: true, planKey: args.planKey }), q.id);
    }
    if (args.abandon !== undefined && args.abandon !== false) return fail('badArgs', { detail: 'abandon' });
    const sub = isStr(args.subId) ? (q.subs ?? []).find((s) => s.id === args.subId) : null;
    if (!sub) return fail('noSuchSub');
    if (!isLiveSub(sub)) return fail('subClosed');
    if (isStartedSub(sub)) return fail('subStarted');
    return fromStore(store.cancelSub(q.id, sub.id, { rev: args.rev }), q.id);
  }

  function questUpdate(roomId: string, q: ApiQuest, args: Args) {
    if (ENDED.includes(q.status)) return fail('questClosed', { detail: q.status });
    const patch: BoardPatch = {};
    if (args.status !== undefined) {
      if (!BOARD_STATUSES.includes(args.status)) return fail('badStatus', { detail: args.status });
      patch.status = args.status;
    }
    if (patch.status === 'blocked') {
      if (!BOARD_REASONS.includes(args.reason)) return fail('badReason');
      patch.reason = args.reason;
      if (args.reason === 'question') {
        if (!isStr(args.question) || !args.question.trim()) return fail('badArgs', { detail: 'question' });
        patch.question = args.question.trim().slice(0, NOTE_MAX);
      } else {
        patch.info = { byBoard: true }; // D-Z3: 참여 동료 ≥1 자동 해제를 하지 않는다
      }
    } else if (args.reason !== undefined) return fail('badReason');
    if (patch.status === 'reviewing') {
      const alive = (q.subs ?? []).filter((s) => (s.round ?? 1) === roundOf(q) && isLiveSub(s));
      if (alive.length) return fail('subsAlive', { detail: alive.map((s) => s.id) });
      const r = args.result;
      if (!isObj(r) || (r.markdown != null && !isStr(r.markdown)) || (r.files != null && !(Array.isArray(r.files) && r.files.every(isStr)))) return fail('badArgs', { detail: 'result' });
      // 같은 경로를 여러 sub가 보고했으면 나중 sub(지금 차수 우선)를 쓴다
      const owner = new Map<string, string>();
      for (const s of q.subs ?? []) for (const f of Array.isArray(s.files) ? s.files : []) owner.set(f, s.id);
      const files: string[] = r.files ?? [];
      const bad = files.filter((f) => !owner.has(f));
      if (bad.length) return fail('badResultFile', { detail: bad });
      patch.result = { markdown: r.markdown ?? '', files: [...new Set(files)].map((path) => ({ subId: owner.get(path)!, path })) };
    } else if (args.result !== undefined) return fail('badArgs', { detail: 'result' });
    // 5.2: failed는 planning·in_progress·blocked에서만
    if (patch.status === 'failed' && !FAILABLE.includes(q.status)) return fail('badStatus', { detail: q.status });
    if (patch.status === 'failed' && args.error !== undefined) {
      if (!isStr(args.error)) return fail('badArgs', { detail: 'error' });
      patch.error = args.error.trim().slice(0, NOTE_MAX);
    }
    if (args.suggestJobs !== undefined) {
      if (!Array.isArray(args.suggestJobs) || !args.suggestJobs.every(isStr)) return fail('badArgs', { detail: 'suggestJobs' });
      patch.suggestJobs = [...new Set((args.suggestJobs as string[]).map((j) => j.trim()).filter(Boolean))].slice(0, SUGGEST_JOBS_MAX);
    }
    if (args.suggestParticipants !== undefined) {
      // AC12-7: 같은 방 비참여 동료가 아닌 id는 오류 없이 뺀다
      const room = new Set((rosterOf(roomId) ?? []).map((a) => a?.id));
      const part = new Set(q.participants ?? []);
      const ids: unknown[] = Array.isArray(args.suggestParticipants) ? args.suggestParticipants : [];
      patch.suggestParticipants = [...new Set(ids.filter((id): id is string => isStr(id) && room.has(id) && !part.has(id)))];
    }
    if (args.note !== undefined) {
      if (!isStr(args.note) || !args.note.trim()) return fail('badArgs', { detail: 'note' });
      patch.note = args.note.trim().slice(0, NOTE_MAX);
    }
    if (args.title !== undefined) {
      if (!isStr(args.title) || !args.title.trim() || args.title.trim().length > QUEST_TITLE_MAX) return fail('badArgs', { detail: 'title' });
      patch.title = args.title.trim();
    }
    if (!Object.keys(patch).length) return fail('badArgs', { detail: 'empty update' });
    return fromStore(store.boardUpdate(q.id, patch, { rev: args.rev }), q.id);
  }

  // integrate({ questId, subId, rev }): 보고된 sub의 동료 브랜치를 방 통합 브랜치에 합치도록 서버에 요청한다(작업 방식 git).
  //  퀘스트 상태는 바꾸지 않는다(rev 그대로). 결과는 나중에 이벤트로 온다
  function integrate(roomId: string, q: ApiQuest, args: Args) {
    if (!isStr(args.subId)) return fail('badArgs', { detail: 'subId' });
    const sub = (q.subs ?? []).find((s) => s.id === args.subId);
    if (!sub) return fail('noSuchSub');
    if (sub.status !== 'reported' && sub.status !== 'done') return fail('subNotReported', { detail: sub.status });
    if (!integrateFn) return fail('integrationOff');
    const r = integrateFn({ roomId, quest: q, sub });
    if (!r?.ok) return failErr(r?.error ?? 'integrationOff');
    return ok({ ...(r.result ?? {}), rev: q.rev, budgetLeft: left(q) });
  }

  // quest_next_round({ questId, rev, reason }): 자동 반복 퀘스트에서 게시판이 다음 차수를 연다.
  //  지금 차수 살아 있는 sub가 0이어야 한다. 횟수 판정·승인 생략은 store.nextRound가 한다
  function questNextRound(roomId: string, q: ApiQuest, args: Args) {
    if (!store.nextRound) return fail('noLoop');
    if (!isStr(args.reason) || !args.reason.trim()) return fail('badArgs', { detail: 'reason' });
    const alive = (q.subs ?? []).filter((s) => (s.round ?? 1) === roundOf(q) && isLiveSub(s));
    if (alive.length) return fail('subsAlive', { detail: alive.map((s) => s.id) });
    const r = store.nextRound(q.id, { rev: args.rev, reason: args.reason.trim().slice(0, NOTE_MAX) });
    const x = (r ?? {}) as { round?: number; loopLeft?: number };
    return fromStore(r, q.id, { round: x.round, loopLeft: x.loopLeft, next: 'the quest is back in planning (or waiting for a planning slot): call quest_get, then quest_plan for the new round' });
  }

  const WRITE: Record<string, (roomId: string, q: ApiQuest, args: Args) => ApiResponse> = { quest_plan: questPlan, assign, cancel_sub: cancelSub, quest_update: questUpdate, integrate, quest_next_round: questNextRound };

  function handle({ secret, tool, args }: { secret?: unknown; tool?: unknown; args?: unknown } = {}): ApiResponse {
    const roomId = isStr(secret) && secret ? boards.authenticate(secret) : null;
    if (!roomId) return { status: 403, body: { ok: false, error: { code: 'auth', message: MESSAGES.auth } } };
    if (tool === HELLO_TOOL) {
      boards.onHello?.(roomId);
      return ok({ roomId });
    }
    boards.noteCall?.(roomId);
    const a = args ?? {};
    if (!isObj(a)) return fail('badArgs');
    if (tool === 'roster') return roster(roomId, a);
    if (tool === 'quest_list') return questList(roomId);
    if (tool === 'quest_get') return questGet(roomId, a);
    const fn = WRITE[tool as string];
    if (!fn) return fail('unknownTool', { detail: tool });
    if (!boards.inflight(roomId)) return fail('notBatchTurn'); // E21
    const q = questOf(roomId, a.questId);
    if (!q) return fail('noSuchQuest');
    if (tool !== 'assign' && a.rev !== q.rev) return fail('staleRev', { detail: { rev: q.rev } });
    return fn(roomId, q, a);
  }

  return { handle };
}

export const ERROR_MESSAGES = MESSAGES;


// ── MCP 도구 inputSchema (dev1 hooks/board-mcp.js가 import해 tools/list에 그대로 쓴다. hello는 내놓지 않는다) ──
// 인자 이름·필수 여부의 단일 출처. 검증은 handle이 다시 한다(스키마는 안내용)
const S: Record<string, { type: string }> = { str: { type: 'string' }, int: { type: 'integer' } };
const planItem = {
  type: 'object',
  properties: {
    key: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$', description: 'unique key in this plan' },
    title: { type: 'string', maxLength: 120 },
    text: { type: 'string', maxLength: 4000, description: 'instruction for the assignee' },
    assignee: { type: ['string', 'null'], description: 'participant agent id or null' },
    deps: { type: 'array', items: S.str, description: 'keys that must be reported first' },
  },
  required: ['key', 'title'],
};
export type ToolSchema = { description: string; inputSchema: { type: string; properties: Record<string, unknown>; required: string[] } };
export const TOOL_SCHEMAS: Readonly<Record<string, ToolSchema>> = Object.freeze({
  roster: {
    description: 'Participants of a quest with status and queue; other room members only as nonParticipants (not assignable).',
    inputSchema: { type: 'object', properties: { questId: S.str }, required: [] },
  },
  quest_list: { description: 'Active quests of this board and the 5 most recently ended ones.', inputSchema: { type: 'object', properties: {}, required: [] } },
  quest_get: { description: 'Full quest: plan, subs (incl. past rounds, read-only), summaries, timeline. Returns { quest, rev, bodyRev }: use the top-level rev/bodyRev for write tools.', inputSchema: { type: 'object', properties: { questId: S.str }, required: ['questId'] } },
  quest_plan: {
    description: 'Save the plan (max 20 items, DAG). Allowed in planning or blocked(question|planApproval|noAdventurer).',
    inputSchema: { type: 'object', properties: { questId: S.str, rev: S.int, items: { type: 'array', maxItems: 20, items: planItem } }, required: ['questId', 'rev', 'items'] },
  },
  assign: {
    description: 'Dispatch a plan item to its assignee. Idempotent per (quest, round, planKey): returns existing:true if already assigned.',
    inputSchema: { type: 'object', properties: { questId: S.str, planKey: S.str, text: S.str, bodyRev: S.int, rev: S.int, agentId: { type: 'string', description: 'participant to assign; defaults to the item assignee. A different participant reassigns the item (no live sub of this round)' } }, required: ['questId', 'planKey', 'bodyRev', 'rev'] },
  },
  cancel_sub: {
    description: 'Cancel an unstarted sub (subId), or abandon a plan item for this round (planKey + abandon:true; dependents fail).',
    inputSchema: { type: 'object', properties: { questId: S.str, rev: S.int, subId: S.str, planKey: S.str, abandon: { type: 'boolean' } }, required: ['questId', 'rev'] },
  },
  integrate: {
    description: 'Git-integration rooms only: ask the server to verify and merge (--no-ff) the branch of a reported sub into the room integration branch. Async: the outcome arrives later as an integration.merged or integration.failed event. Does not change rev.',
    inputSchema: { type: 'object', properties: { questId: S.str, subId: S.str, rev: S.int }, required: ['questId', 'subId', 'rev'] },
  },
  quest_update: {
    description: 'Request reviewing (with result), blocked(question|noAdventurer), failed, or add note/title. done and cancelled are not allowed.',
    inputSchema: {
      type: 'object',
      properties: {
        questId: S.str, rev: S.int,
        status: { type: 'string', enum: ['reviewing', 'blocked', 'failed'] },
        reason: { type: 'string', enum: ['question', 'noAdventurer'] },
        question: S.str,
        result: { type: 'object', properties: { markdown: S.str, files: { type: 'array', items: S.str } } },
        suggestJobs: { type: 'array', items: S.str, maxItems: 5 },
        suggestParticipants: { type: 'array', items: S.str },
        note: S.str, title: { type: 'string', maxLength: 80 }, error: S.str,
      },
      required: ['questId', 'rev'],
    },
  },
  quest_next_round: {
    description: 'Auto-loop quests only (quest.loop is not null): when every sub of this round has ended but the completion condition in the quest text is not met yet, open the next round instead of reviewing. The quest goes back to planning and the new plan runs without user approval. reason (required) = what is still missing; it is shown to the user. Fails with loopLimit when loop.left is 0.',
    inputSchema: { type: 'object', properties: { questId: S.str, rev: S.int, reason: S.str }, required: ['questId', 'rev', 'reason'] },
  },
});
