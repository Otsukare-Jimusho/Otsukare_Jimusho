// 퀘스트 하위 의뢰 투영·감시·재시작 복구 (기획서 5.2·5.3·11.6·11.9·11.19, 담당 dev6)
// index.js를 import하지 않는다. 필요한 것은 인자로 받고, 부작용은 { events, effects }로 돌려준다(contracts.md 원칙).
// 저장(퀘스트 상태 변경)은 dev2 store의 서버 전이 함수(subTerminal·block·unblock·linkTask)로만 한다.
// PM 결정(decisions.md): D-Z1·Z2·Z3·Z7·Z8·Z14·Z17·Z19·Z20·W1.
//
// ───────────────────────── export ─────────────────────────
// QUEST_HEADER_RE                  머리말 정규식. `[퀘스트 q_xxx · s_yyy · n_<8hex> · '<방>' 게시판]` (11.6)
// formatQuestHeader({ questId, subId, nonce, roomName }) → string
// parseQuestHeader(prompt) → { questId, subId, nonce } | null
//     UserPromptSubmit의 prompt 맨 앞(앞쪽 공백·줄바꿈은 건너뜀)에서 머리말을 읽는다. 형식이 다르면 null. 던지지 않는다.
//     stripPasteWrapper를 먼저 거친다(긴 붙여 넣기의 <pasted_content> 한 겹, D-P5).
// stripPasteWrapper(prompt) → string   D-P5. 앞 공백 + id가 맞는 <pasted_content id="hex"> 한 겹만 벗긴 안쪽 글(dev4·dev5도 쓴다)
// matchPending(header, pending) → boolean
//     (subId, nonce)가 pending(flushQueue가 꺼낸 큐 항목의 questRef = { questId, subId, nonce })과 같을 때만 true(11.6)
// linkFromPrompt(prompt, pending, store, { taskId, cwd, branch }) → Result | null
//     parseQuestHeader + matchPending이 맞으면 store.linkTask(subId, …) 결과, 아니면 null(아무것도 바꾸지 않음, AC4-07)
// NO_ATTEMPT_CODES: Set           attempt에서 빼는 failCode: rate_limit·overloaded·server_error·interrupted·notStarted·lost·shutdown
// FAIL_ATTEMPT_MAX = 2, FAIL_TOTAL_MAX = 3   (E17, AC9)
// failLimitReached({ attempts, total }) → boolean
// countFailures(quest, planKey) → { attempts, total }
//     D-Z2: 지금 차수의 (round, planKey) 단위. store.failCounts가 없을 때 쓰는 대체 계산(sub.failReset이 있는 것은 뺀다).
// deriveSubStatus(sub, agent) → 'queued' | 'working' | 'waiting' | null
//     저장하지 않는 파생 상태(5.3). 저장값이 'queued'(종결 전)일 때만 파생한다. 종결(reported·failed·cancelled·done)이면 null.
//     단, reported인데 같은 과업이 다시 열려 돌고 있으면 working/waiting(5.3 "다시 열리면 working").
//     동료가 지금 그 sub를 처리 중(currentTask.questRef.subId 또는 currentTask.id === sub.taskId)이면 승인 대기면 waiting, 아니면 working.
//     held(소환수 대기)도 working. 보냈지만(dispatchedAt) 아직 연결 전이면 working. 그 밖엔 queued.
// observe(agent, store, ctx) → { events, effects }
//     동료 상태가 바뀔 때마다(hook 처리·finishTask·출근·퇴근 뒤) index.js가 부른다.
//     ① ctx.finished/notStarted가 있으면 그 sub의 종결 전이(11.6 표)를 store.subTerminal로 반영
//        review → reported(sub.completed), 이미 reported면 sub.updated(taskRev+1), failed → failed(failCode=ev.error 원문),
//        interrupted·replaced → failed(interrupted), notStarted → failed(notStarted)
//        퀘스트가 cancelled면 보고·파일만 저장하고 이벤트를 outbox에 넣지 않는다(R2-3-09, AC10d)
//        실패 뒤 store.failCounts가 한도면 store.block(repeatedFailure)
//        D-Z19: 실패·취소로 뒤 항목을 depFailed로 만들지 않는다
//     ② 그 동료와 관련된 활성 퀘스트(큐·현재 과업의 questRef, 같은 방 참여 퀘스트)마다 syncBlocked
//     ③ 파생 상태가 바뀐 퀘스트는 effects broadcastQuest(createObserver 인스턴스가 지난 값을 기억. 기록 없는 observe는 매번 낸다)
// createObserver() → { observe(agent, store, ctx), forget(subId), size() }   index.js는 이것을 하나 만들어 쓴다
//     D-C1: dev4는 그 사건의 effects(summon → scheduler.add 등)를 다 실행한 뒤 observe를 부른다(memberOffline 깜빡임 방지)
//     ctx = {
//       finished?: { taskId, result: 'review'|'failed'|'interrupted'|'replaced', error?, summary?, files?, held?, questRef? },
//                  // 방금 finishTask한 과업. questRef가 없으면 agent.currentTask?.questRef를 본다
//       notStarted?: { subId },     // flushQueue 시작 시간 초과 → failed(notStarted)
//       agent(id) → Agent | undefined,
//       scheduled(agentId) → boolean,   // boards.scheduler.has(동료 키). 크래시 백오프 대기 중도 참(D-Z17)
//       roomOf?(agent) → roomId,        // roomIdOf. 없으면 agent.roomId ?? lobbyId
//       lobbyId?: 'lobby',
//     }
// deriveBlocked(quest, ctx) → { want, info, alerts, holds }
//     holds = { repeatedFailure, noAdventurer, memberPaused, memberOffline } 각 사유가 지금 성립하는지
//     순수 함수. want = 지금 있어야 할 서버 판정 사유 또는 null. 우선순위 repeatedFailure > noAdventurer > memberPaused > memberOffline.
//     - repeatedFailure: 지금 차수의 계획 항목 중 살아 있는 sub·skipped·abandoned가 없고 실패 한도(attempts≥2 또는 total≥3)인 것.
//                        info = { subId, planKey, count }
//     - noAdventurer: 참여 0명 + 계획 저장됨(plan.items ≥ 1) + working·waiting sub 없음(D-Z1, E1). info = { suggestJobs, nonParticipants }
//                     (게시판이 건 byBoard 사유는 여기서 만들지도 풀지도 않는다, D-Z3)
//     - memberPaused / memberOffline (D-Z8): 지금 차수의 남은 sub(저장 'queued')가 1건 이상이고 전부 움직이지 못함.
//         움직이지 못함 = 파생 queued이면서 동료 대기열 일시정지(paused) 또는 퇴근 상태 + scheduled 아님(offline).
//         일시정지면 퇴근 상태여도 paused로만 센다(AC19-17). 하나라도 paused면 memberPaused.
//         info = { paused: agentId[], offline: [{ id, why: 'dismissed'|'crash'|'idle'|null }] }
//         why: dismissedByUser → dismissed, 아니면 agent.offlineReason(dev4: 백오프 소진 'crash', 유휴 퇴근 'idle', 출근하면 지움)
//     alerts(D-W1) = [{ kind: 'memberPaused'|'memberOffline'|'memberWaiting', agentId, name }] 카드 ❗.
//         want가 memberPaused·memberOffline이면 그 동료들은 blockedInfo로 가므로 alerts에서 뺀다(중복 없음).
//         전부 승인 대기여도 blocked로 만들지 않는다(E5, memberWaiting만).
//     ctx = { agent(id), scheduled(agentId), failCounts?(questId, planKey), roomMembers?(roomId) }
// DERIVED_REASONS = ['noAdventurer', 'memberPaused', 'memberOffline']
// syncBlocked(quest, store, ctx) → { events, effects }
//     in_progress이고 want가 있으면 store.block(want, info).
//     blocked이고 지금 사유가 서버 파생 사유(byBoard noAdventurer 제외)인데 그 사유가 더는 성립하지 않으면(holds) store.unblock(지금 사유)
//     (다른 사유가 새로 생겨도 지금 사유가 성립하는 동안은 그대로 둔다, D-Z7)
//     → 저장소가 재판정해 새 사유로 옮기거나 blockedFrom으로 돌린다(D-Z7·Z20). 다른 사유로 blocked면 아무것도 하지 않는다.
// makeStoreHooks({ agent, scheduled, failCounts, roomMembers }) → { deriveSub(sub, quest), deriveBlocked(quest), deriveWarnings(quest) }
//     dev2 createQuestStore deps에 그대로 넣는 어댑터. deriveBlocked는 { reason, info } | null.
// createWatchdog({ store, boards, agent, emit, now, setInterval, clearInterval, env }) → { start(), stop(), tick(), planArrived(questId) }
//     store: dev2 저장소, boards: dev5 createBoards 결과(list·publicBoard·inflight), agent(id) → Agent,
//     emit({ events, effects }) → index.js가 실행. env: JIMUSHO_QUEST_PLAN_MS(10분)·JIMUSHO_QUEST_STALL_MS(5분)·JIMUSHO_BOARD_WAIT_MS(10분).
//     간격은 min(세 값)/4 (50ms~5초). tick()은 테스트에서 직접 부른다.
//     - 계획 시간 초과: planning이 max(planningAt, 게시판이 준비된 시각)부터 PLAN_MS → block(question, { question:null, planTimeout:true }) (E8)
//       D-C7b: 게시판이 down·offline인 동안은 세지 않는다. 다시 준비되면(그 밖 상태) 그 시각부터 센다(replan·reopen 등으로 down 중 planning이 돼도 question으로 가지 않게)
//     - 정체(5.2·E8b): 게시판이 idle(down·sleeping·waiting·transient·working이면 멈추고 초기화)이고, outbox·inflight가 비었고,
//       in_progress 퀘스트(blocked는 세지 않음, D-Z8) 중 움직이는 sub가 없는 것이 있으면 STALL_MS 뒤 nudge 1회(system),
//       그 뒤 STALL_MS 더 → 그 퀘스트들 block(boardStalled). 움직이는 = 파생 working·waiting, 출근 중 동료 큐의 queued.
//     - boardWaiting(E8c): 게시판 status 'waiting'이 WAIT_MS 이어지면 planning·in_progress 퀘스트 block(boardWaiting).
//       waiting이 풀리면 boardWaiting 퀘스트 unblock.
//     planArrived(questId): 시간 초과 뒤 늦게 온 계획을 받았을 때 dev3이 부른다(A-11) → blocked(question, planTimeout)이면 unblock.
//       반환 { events, effects }(emit하지 않는다. 부른 쪽이 실행).
// reconcileOnStart(store, agents, doneTasks, ctx) → { events, effects }
//     11.9 대조(로드 직후, 출근 전). agents는 Map·배열·객체 모두 받는다. 활성 퀘스트의 저장 'queued' sub마다:
//       동료 큐에 그 questRef → 그대로 / doneTasks에 그 과업(id === sub.taskId 또는 questRef.subId === sub.id) → 그 결과로 종결 /
//       그 밖(dispatchedAt만 있거나 흔적 없음) → failed(lost)(attempt 제외, AC11c)
//     그다음 queued sub가 남은 참여 동료 중 summonAllowed인 동료마다 effects { t:'summon', agentId, questId, questOnly:true } (동료당 1번)
//     blocked 판정은 하지 않는다(이 시점엔 모두 퇴근 상태라 memberOffline으로 잘못 간다). 출근 예약 뒤 observe가 한다.
//     D-S2: 저장소에 없는 sub를 가리키는 큐 항목(고아 questRef)은 effects { t:'dequeue', agentId, questId, subId } + 동료마다
//       { t:'log', icon:'📜', msg: m('qb.observe.orphanDropped', { name, n }), extra:{ agentId } }. 고아 동료는 출근 대상이 아니다.
//     ctx = { roomIds?: string[] } — 없으면 store.publicList()의 id로 퀘스트를 찾는다
//
// ───────── 읽는 동료(Agent) 필드 — dev4가 맞춰 준다 ─────────
//   id, name, roomId, status('offline'|'booting'|'idle'|'working'|'waiting'), waitingKind,
//   queue[] (항목 { id, text, questRef?: { questId, subId, nonce } }), queuePaused, dismissedByUser, offlineReason?('crash'|'idle'),
//   currentTask { id, held?, questRef?: { questId, subId } }
// ───────── 읽는 퀘스트 필드 (dev2) ─────────
//   Quest: id, roomId, status, blockedReason, blockedInfo, round, participants[], planningAt, suggestJobs, plan.items[{ key, abandoned }], subs[]
//   Sub: id, round, planKey, agentId, status('queued'|'reported'|'failed'|'cancelled'|'done'), dispatchedAt, taskId, taskRev,
//        failCode, failReset, skipped, cancelReason
// ───────── 부르는 store API (dev2) ─────────
//   get, findSub, activeByRoom, publicList, linkTask, subTerminal, failCounts, block, unblock — 변경 함수는 { events, effects }
// 이벤트는 { type, origin, roomId, questId, subId?, taskRev?, data? }. id·at·tries는 boards.enqueue(dev5)가 붙인다.

import { summonAllowed } from './quest-runtime.js';
import { m } from '../public/i18n.js';

// ── 타입: 읽는 필드만 느슨하게 (위 "읽는 … 필드" 주석). 저장소 Quest(quests.js)도 dev6 가짜도 받는다 ──
export type QuestRef = { questId?: string | null; subId?: string; nonce?: string };
export type QueueItem = { id?: string; text?: string; questRef?: QuestRef | null };
export type ObsAgent = {
  id: string; name?: string | null; roomId?: string | null; status?: string | null; waitingKind?: string | null;
  queue?: QueueItem[]; queuePaused?: unknown; dismissedByUser?: boolean; offlineReason?: string | null;
  currentTask?: { id?: string; held?: boolean; questRef?: QuestRef | null } | null;
};
export type ObsSub = {
  id: string; round?: number; planKey?: string; agentId?: string | null; status: string; dispatchedAt?: number | null;
  taskId?: string | null; taskRev?: number; failCode?: string | null; failReset?: boolean; skipped?: boolean; cancelReason?: string | null;
};
export type ObsQuest = {
  id: string; roomId: string; status: string; blockedReason?: string | null; blockedInfo?: Record<string, unknown> | null; round?: number;
  participants?: string[]; planningAt?: number | null; suggestJobs?: string[];
  plan?: { items?: { key: string; abandoned?: boolean; depFailed?: boolean }[] }; subs?: ObsSub[];
};
// id·at·tries는 boards.enqueue(dev5)가 붙인다
export type ObsEvent = { type: string; questId?: string; subId?: string | null; [k: string]: unknown };
export type ObsEffect = { t: string; questId?: string | null; [k: string]: unknown };
export type Acc = { events: ObsEvent[]; effects: ObsEffect[] };
export type Fx = { events?: readonly ObsEvent[]; effects?: readonly ObsEffect[] };
export type FailCount = { attempts: number; total: number };
export type TerminalPatch = {
  status: string; failCode?: string; attempt?: boolean; updated?: boolean; taskRev?: number; summary?: unknown; files?: unknown; taskId?: string | null;
};
// 부르는 store API (dev2). 메서드 모양으로 둬서 실제 저장소와 가짜 모두 받는다
export type ObsStore = {
  get(id: string): ObsQuest | null | undefined;
  findSub(subId: string): { quest: ObsQuest; sub: ObsSub } | null;
  activeByRoom?(roomId: string): ObsQuest[];
  publicList?(): { id: string }[];
  outboxOf?(roomId: string): unknown[];
  linkTask(subId: string, t: { taskId?: string | null; cwd?: string | null; branch?: string | null }): Fx;
  subTerminal(subId: string, patch: TerminalPatch): Fx | null | undefined;
  failCounts?(questId: string, planKey: string): FailCount;
  block(questId: string, reason: string, info?: Record<string, unknown> | null): Fx | null | undefined;
  unblock(questId: string, reason: string): Fx | null | undefined;
};
export type SyncStore = Pick<ObsStore, 'block' | 'unblock' | 'failCounts'>;
type AgentFn = (id: string) => ObsAgent | null | undefined;
export type DeriveCtx = {
  agent?: AgentFn;
  scheduled?: (agentId: string) => boolean;
  failCounts?: ((questId: string, planKey: string) => FailCount) | null;
  roomMembers?: (roomId: string) => string[] | null | undefined;
};
export type Finished = {
  taskId?: string | null; result?: string; error?: unknown; summary?: unknown; files?: unknown; held?: boolean; questRef?: QuestRef | null;
};
export type ObserveCtx = DeriveCtx & {
  finished?: Finished | null; notStarted?: { subId?: string } | null; lobbyId?: string;
  roomOf?(agent: ObsAgent): string; // 메서드 모양: index.js의 더 자세한 Agent 인자도 받는다
};
export type Alert = { kind: string; agentId: string | null | undefined; name: string | null };
type Memo = Map<string, string> | null | undefined;

export const QUEST_HEADER_RE = /^\[퀘스트 (q_[A-Za-z0-9_-]+) · (s_[A-Za-z0-9_-]+) · (n_[0-9a-f]{8}) · '([^\n]*)' 게시판\]/;
// D-P5: claude 2.1.330은 4줄 이상·약 1000자 이상 붙여 넣기를 UserPromptSubmit prompt에서
//   `\n\n<pasted_content id="xxxx">\n원문\n</pasted_content id="xxxx">\n` 로 감싼다(dev1 실측, id는 hex)
const PASTE_WRAP_RE = /^<pasted_content id="([0-9a-f]+)">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">\s*$/;
// stripPasteWrapper(prompt) → string: 앞 공백을 지우고, 여는·닫는 태그의 id가 같은 한 겹이면 그 안쪽 글을 그대로 돌려준다.
// 감싸지 않았거나 id가 다르거나 닫는 태그가 없으면 앞 공백만 지운 원문. 안쪽 글은 바꾸지 않는다(한 겹만). 문자열이 아니면 ''.
// D-P5b 한계: claude는 원문 끝이 \n이 아니면 \n을 붙인 뒤 닫는다. 그래서 원문 "a"와 "a\n"은 같은 모양으로 감싸지고,
//   벗긴 결과는 원문 끝 \n 하나가 빠진 형태다("a\n" → "a", "a\n\n" → "a\n"). 되살릴 수 없다(실측 dev1).
//   보낸 글과 비교할 때(E16 가로챔 판정 등)는 양쪽을 trimEnd한 값끼리 비교한다. 안쪽의 앞 줄바꿈·공백·중간 줄은 그대로 남는다.
export function stripPasteWrapper(prompt: unknown): string {
  if (typeof prompt !== 'string') return '';
  const body = prompt.replace(/^\s+/, '');
  const m = PASTE_WRAP_RE.exec(body);
  return m ? m[2] : body;
}
export const NO_ATTEMPT_CODES = new Set(['rate_limit', 'overloaded', 'server_error', 'interrupted', 'notStarted', 'lost', 'shutdown']);
export const FAIL_ATTEMPT_MAX = 2;
export const FAIL_TOTAL_MAX = 3;
export const DERIVED_REASONS = ['noAdventurer', 'memberPaused', 'memberOffline'];

const BOARD_NOT_READY = new Set<string | null | undefined>(['down', 'offline', undefined, null]); // D-C7b: 계획 시간 초과를 세지 않는 게시판 상태
const TERMINAL_SUB = new Set(['reported', 'failed', 'cancelled', 'done']);
const MOVING = new Set<string | null | undefined>(['working', 'waiting']);
const EMPTY = (): Acc => ({ events: [], effects: [] });
const isOffline = (a: ObsAgent | null | undefined) => !a || !a.status || a.status === 'offline';
// 퇴근 원인(화면 문구용, dev7): 직접 퇴근 > dev4가 붙인 agent.offlineReason('crash' 백오프 소진 | 'idle' questOnly 유휴 퇴근)
const offlineWhy = (a: ObsAgent | null | undefined) => (a?.dismissedByUser ? 'dismissed' : a?.offlineReason === 'crash' || a?.offlineReason === 'idle' ? a.offlineReason : null);

// r(Result 또는 { events, effects })를 acc에 합친다
function absorb(acc: Acc, r: Fx | null | undefined) {
  if (!r) return acc;
  if (Array.isArray(r.events)) acc.events.push(...r.events);
  if (Array.isArray(r.effects)) acc.effects.push(...r.effects);
  return acc;
}
// 저장소가 같은 이벤트를 이미 만들었으면 다시 넣지 않는다(누가 만들든 한 건)
function ensureEvent(acc: Acc, ev: ObsEvent) {
  if (!acc.events.some((e) => e.type === ev.type && e.questId === ev.questId && (e.subId ?? null) === (ev.subId ?? null))) acc.events.push(ev);
}
function ensureBroadcast(acc: Acc, questId: string) {
  if (!acc.effects.some((f) => f.t === 'broadcastQuest' && f.questId === questId)) acc.effects.push({ t: 'broadcastQuest', questId });
}

// ───────── 머리말 ─────────
export function formatQuestHeader({ questId, subId, nonce, roomName }: { questId: string; subId: string; nonce: string; roomName?: unknown }) {
  return `[퀘스트 ${questId} · ${subId} · ${nonce} · '${String(roomName ?? '').replace(/[\r\n]/g, ' ')}' 게시판]`;
}
export function parseQuestHeader(prompt: unknown) {
  if (typeof prompt !== 'string') return null;
  const m = QUEST_HEADER_RE.exec(stripPasteWrapper(prompt));
  return m ? { questId: m[1], subId: m[2], nonce: m[3] } : null;
}
export function matchPending(header: { questId: string; subId: string; nonce: string } | null | undefined, pending: QuestRef | null | undefined): header is { questId: string; subId: string; nonce: string } {
  if (!header || !pending || !pending.subId || !pending.nonce) return false;
  if (header.subId !== pending.subId || header.nonce !== pending.nonce) return false;
  return !pending.questId || pending.questId === header.questId;
}
type LinkTask = { taskId?: string | null; cwd?: string | null; branch?: string | null };
export function linkFromPrompt<R>(prompt: unknown, pending: QuestRef | null | undefined, store: { linkTask(subId: string, t: LinkTask): R }, task: LinkTask = {}): R | null {
  const h = parseQuestHeader(prompt);
  if (!matchPending(h, pending)) return null;
  return store.linkTask(h.subId, { taskId: task.taskId, cwd: task.cwd, branch: task.branch });
}

// ───────── 실패 횟수 ─────────
export function failLimitReached(c: Partial<FailCount> | null | undefined) {
  return !!c && ((c.attempts || 0) >= FAIL_ATTEMPT_MAX || (c.total || 0) >= FAIL_TOTAL_MAX);
}
export function countFailures(quest: ObsQuest | null | undefined, planKey: string): FailCount {
  let attempts = 0, total = 0;
  for (const s of quest?.subs || []) {
    if (s.round !== quest!.round || s.planKey !== planKey || s.status !== 'failed' || s.failReset) continue;
    total++;
    if (!NO_ATTEMPT_CODES.has(s.failCode as string)) attempts++;
  }
  return { attempts, total };
}
const countsOf = (quest: ObsQuest, key: string, failCounts: DeriveCtx['failCounts']) => (failCounts ? failCounts(quest.id, key) : countFailures(quest, key));

// ───────── 파생 상태 ─────────
function runningThis(sub: ObsSub, agent: ObsAgent | null | undefined) {
  const t = agent?.currentTask;
  if (!t) return false;
  if (t.questRef?.subId) return t.questRef.subId === sub.id;
  return !!sub.taskId && t.id === sub.taskId;
}
export function deriveSubStatus(sub: ObsSub | null | undefined, agent: ObsAgent | null | undefined): 'queued' | 'working' | 'waiting' | null {
  if (!sub) return null;
  const live = runningThis(sub, agent) && !isOffline(agent);
  if (sub.status === 'reported') return live ? (agent!.status === 'waiting' ? 'waiting' : 'working') : null;
  if (TERMINAL_SUB.has(sub.status)) return null;
  if (live) return agent!.status === 'waiting' ? 'waiting' : 'working';
  if (sub.dispatchedAt && !sub.taskId && !isOffline(agent)) return 'working'; // 보낸 순간부터 working(5.3). 퇴근했으면 대조 전 queued로 본다
  return 'queued';
}

// 지금 차수의 남은 sub(저장 'queued')
const remainingSubs = (q: ObsQuest) => (q.subs || []).filter((s) => s.round === q.round && s.status === 'queued');

// ───────── blocked 판정 ─────────
export function deriveBlocked(quest: ObsQuest | null | undefined, ctx: DeriveCtx = {}) {
  const out: { want: string | null; info: Record<string, unknown> | null; alerts: Alert[]; holds: Record<string, boolean> } = { want: null, info: null, alerts: [], holds: {} };
  if (!quest) return out;
  const agentOf = (id: string | null | undefined) => ctx.agent?.(id as string);
  const scheduled = (id: string) => !!ctx.scheduled?.(id);
  const subs = quest.subs || [];
  const cur = subs.filter((s) => s.round === quest.round);
  const remaining = remainingSubs(quest);
  const derived = new Map(remaining.map((s) => [s.id, deriveSubStatus(s, agentOf(s.agentId))]));
  const anyMoving = cur.some((s) => MOVING.has(s.status === 'queued' ? derived.get(s.id) : deriveSubStatus(s, agentOf(s.agentId))));

  // 카드 ❗ 후보와 움직이지 못하는 동료
  const paused: (string | null | undefined)[] = [], offline: { id: string | null | undefined; why: string | null }[] = [], seen = new Set<string>();
  let stuckAll = remaining.length > 0;
  for (const s of remaining) {
    const a = agentOf(s.agentId);
    const d = derived.get(s.id);
    let kind = null;
    if (d === 'waiting') kind = 'memberWaiting';
    else if (d === 'queued' && a?.queuePaused) kind = 'memberPaused';
    else if (d === 'queued' && a && isOffline(a) && !scheduled(a.id)) kind = 'memberOffline';
    if (kind !== 'memberPaused' && kind !== 'memberOffline') stuckAll = false;
    if (!kind) continue;
    if (kind === 'memberPaused' && !paused.includes(s.agentId)) paused.push(s.agentId);
    if (kind === 'memberOffline' && !offline.some((o) => o.id === s.agentId)) offline.push({ id: s.agentId, why: offlineWhy(a) });
    const k = kind + ':' + s.agentId;
    if (seen.has(k)) continue;
    seen.add(k);
    out.alerts.push({ kind, agentId: s.agentId, name: a?.name ?? null });
  }

  // 각 사유가 지금 성립하는지(holds) — syncBlocked는 지금 사유가 더는 성립하지 않을 때만 푼다(D-Z7: 사유 유지)
  const holds = { repeatedFailure: false, noAdventurer: false, memberPaused: false, memberOffline: false };
  let rf: { subId: string | null; planKey: string; count: number } | null = null;
  // 1) repeatedFailure
  for (const item of quest.plan?.items || []) {
    if (item.abandoned || item.depFailed) continue;
    const mine = cur.filter((s) => s.planKey === item.key);
    if (mine.some((s) => s.skipped || (s.status !== 'failed' && s.status !== 'cancelled'))) continue;
    const c = countsOf(quest, item.key, ctx.failCounts);
    if (!failLimitReached(c)) continue;
    const lastFailed = mine.filter((s) => s.status === 'failed').at(-1);
    rf = { subId: lastFailed?.id ?? null, planKey: item.key, count: c.total };
    holds.repeatedFailure = true;
    break;
  }
  // 2) noAdventurer (D-Z1: 계획 저장 뒤, E1: 진행 중 sub가 끝난 뒤)
  holds.noAdventurer = !(quest.participants || []).length && (quest.plan?.items || []).length > 0 && !anyMoving;
  // 3·4) memberPaused / memberOffline (D-Z8)
  holds.memberPaused = stuckAll && paused.length > 0;
  holds.memberOffline = stuckAll && paused.length === 0;
  out.holds = holds;

  if (holds.repeatedFailure) { out.want = 'repeatedFailure'; out.info = rf; }
  else if (holds.noAdventurer) {
    const members = ctx.roomMembers?.(quest.roomId) || [];
    out.want = 'noAdventurer';
    out.info = { suggestJobs: quest.suggestJobs || [], nonParticipants: members.filter((id) => !(quest.participants || []).includes(id)) };
  } else if (stuckAll) {
    out.want = paused.length ? 'memberPaused' : 'memberOffline';
    out.info = { paused, offline };
  }
  if (stuckAll) out.alerts = out.alerts.filter((x) => x.kind === 'memberWaiting'); // blockedInfo로 가는 동료는 빼고
  return out;
}

export function syncBlocked(quest: ObsQuest | null | undefined, store: SyncStore, ctx: DeriveCtx = {}) {
  const acc = EMPTY();
  if (!quest) return acc;
  const c = { ...ctx, failCounts: ctx.failCounts ?? (store.failCounts ? (id: string, k: string) => store.failCounts!(id, k) : undefined) };
  const d = deriveBlocked(quest, c);
  if (quest.status === 'in_progress') {
    if (d.want) absorb(acc, store.block(quest.id, d.want, d.info));
  } else if (quest.status === 'blocked') {
    const r = quest.blockedReason;
    const mine = r != null && DERIVED_REASONS.includes(r) && !(r === 'noAdventurer' && quest.blockedInfo?.byBoard);
    if (mine && !d.holds[r!]) absorb(acc, store.unblock(quest.id, r)); // 지금 사유가 더는 성립하지 않을 때만(D-Z7)
  }
  return acc;
}

export function makeStoreHooks({ agent, scheduled, failCounts, roomMembers }: DeriveCtx = {}) {
  const ctx = { agent, scheduled, failCounts, roomMembers };
  return {
    deriveSub: (sub: ObsSub) => deriveSubStatus(sub, agent?.(sub?.agentId as string)),
    deriveBlocked: (quest: ObsQuest) => {
      const d = deriveBlocked(quest, ctx);
      return d.want ? { reason: d.want, info: d.info } : null;
    },
    deriveWarnings: (quest: ObsQuest) => deriveBlocked(quest, ctx).alerts,
  };
}

// ───────── 종결 전이 (11.6) ─────────
// memo: subId → 마지막으로 방송한 파생 상태(화면 갱신 중복 방지, 저장하지 않음). createObserver 인스턴스마다 하나, 없으면 null
function terminal(acc: Acc, store: ObsStore, quest: ObsQuest, sub: ObsSub, patch: TerminalPatch, memo: Memo) {
  const cancelled = quest.status === 'cancelled';
  const r: Fx = store.subTerminal(sub.id, patch) || {};
  memo?.delete(sub.id);
  if (cancelled) {
    // R2-3-09·AC10d: 보고·파일만 저장. outbox에는 넣지 않는다
    absorb(acc, { events: [], effects: r.effects });
    ensureBroadcast(acc, quest.id);
    return;
  }
  absorb(acc, r);
  const base = { origin: 'system', roomId: quest.roomId, questId: quest.id, subId: sub.id };
  if (patch.status === 'reported') {
    ensureEvent(acc, { ...base, type: patch.updated ? 'sub.updated' : 'sub.completed', taskRev: patch.taskRev, data: { planKey: sub.planKey, agentId: sub.agentId } });
  } else if (patch.status === 'failed') {
    ensureEvent(acc, { ...base, type: 'sub.failed', taskRev: sub.taskRev, data: { planKey: sub.planKey, agentId: sub.agentId, failCode: patch.failCode } });
    const q = store.get(quest.id) || quest;
    if (q.round === sub.round && q.status !== 'cancelled') {
      const c = countsOf(q, sub.planKey as string, store.failCounts ? (id, k) => store.failCounts!(id, k) : null);
      if (failLimitReached(c)) absorb(acc, store.block(q.id, 'repeatedFailure', { subId: sub.id, planKey: sub.planKey, count: c.total }));
    }
  }
  ensureBroadcast(acc, quest.id);
}

function finishSub(acc: Acc, store: ObsStore, f: Finished, agent: ObsAgent | null, memo: Memo) {
  const ref = f.questRef || agent?.currentTask?.questRef;
  const found = ref?.subId ? store.findSub(ref.subId) : null;
  if (!found) return null;
  const { quest, sub } = found;
  if (sub.taskId && f.taskId && sub.taskId !== f.taskId) return quest; // 다른 과업(늦게 온 이전 결과)
  const keep = { summary: f.summary, files: f.files, taskId: f.taskId ?? sub.taskId };
  if (f.result === 'review') {
    if (f.held) return quest; // 소환수 대기: working 유지
    if (sub.status === 'reported') {
      terminal(acc, store, quest, sub, { status: 'reported', ...keep, taskRev: (sub.taskRev || 1) + 1, updated: true }, memo);
    } else if (sub.status === 'queued' || (sub.status === 'cancelled' && quest.status === 'cancelled')) {
      terminal(acc, store, quest, sub, { status: 'reported', ...keep, taskRev: sub.taskRev || 1 }, memo);
    }
    return quest;
  }
  if (sub.status !== 'queued' && !(sub.status === 'cancelled' && quest.status === 'cancelled')) return quest; // 이미 종결(다시 연 보고의 실패 등)
  const failCode = f.result === 'failed' ? String(f.error || 'unknown') : 'interrupted';
  terminal(acc, store, quest, sub, { status: 'failed', failCode, attempt: !NO_ATTEMPT_CODES.has(failCode), ...keep }, memo);
  return quest;
}

function observeWith(memo: Memo, agent: ObsAgent | null | undefined, store: ObsStore | null | undefined, ctx: ObserveCtx = {}) {
  const acc = EMPTY();
  if (!agent || !store) return acc;
  const touched = new Set<string>();
  if (ctx.finished) {
    const q = finishSub(acc, store, ctx.finished, agent, memo);
    if (q) touched.add(q.id);
  }
  if (ctx.notStarted?.subId) {
    const found = store.findSub(ctx.notStarted.subId);
    if (found && found.sub.status === 'queued') {
      terminal(acc, store, found.quest, found.sub, { status: 'failed', failCode: 'notStarted', attempt: false }, memo);
      touched.add(found.quest.id);
    }
  }
  // 관련 퀘스트: 큐·현재 과업의 questRef + 같은 방의 참여 퀘스트
  for (const it of agent.queue || []) if (it.questRef?.questId) touched.add(it.questRef.questId);
  if (agent.currentTask?.questRef?.questId) touched.add(agent.currentTask.questRef.questId);
  const roomId = ctx.roomOf ? ctx.roomOf(agent) : (agent.roomId ?? ctx.lobbyId ?? 'lobby');
  for (const q of store.activeByRoom?.(roomId) || []) {
    if ((q.participants || []).includes(agent.id) || (q.subs || []).some((s) => s.agentId === agent.id)) touched.add(q.id);
  }
  const sctx = { agent: ctx.agent || ((id: string) => (id === agent.id ? agent : undefined)), scheduled: ctx.scheduled, roomMembers: ctx.roomMembers };
  for (const id of touched) {
    const q = store.get(id);
    if (!q || q.status === 'done' || q.status === 'cancelled') continue;
    absorb(acc, syncBlocked(q, store, sctx));
    // 파생 상태가 바뀐 sub가 있으면 화면 갱신
    for (const s of q.subs || []) {
      if (s.agentId !== agent.id) continue;
      const d = deriveSubStatus(s, agent);
      if (d == null) { memo?.delete(s.id); continue; }
      if (!memo) { ensureBroadcast(acc, q.id); continue; }
      if (memo.get(s.id) !== d) { memo.set(s.id, d); ensureBroadcast(acc, q.id); }
    }
  }
  return acc;
}

// index.js는 이것을 하나 만들어 쓴다(파생 상태 방송 중복 방지 기록을 인스턴스에 둔다)
export function createObserver() {
  const memo = new Map<string, string>();
  return {
    observe: (agent: ObsAgent | null | undefined, store: ObsStore | null | undefined, ctx?: ObserveCtx) => observeWith(memo, agent, store, ctx),
    forget: (subId: string) => memo.delete(subId), // 퀘스트를 지울 때(선택)
    size: () => memo.size,
  };
}
// 기록 없는 형태: 살아 있는 sub가 있으면 부를 때마다 broadcastQuest를 낸다(테스트·일회성용)
export function observe(agent: ObsAgent | null | undefined, store: ObsStore | null | undefined, ctx: ObserveCtx = {}) {
  return observeWith(null, agent, store, ctx);
}

// ───────── 감시 (5.2 타이머) ─────────
const envMs = (env: Record<string, string | undefined> | null | undefined, key: string, dflt: number) => {
  const n = Number(env?.[key]);
  return Number.isFinite(n) && n > 0 ? n : dflt;
};

type BoardView = { status?: string | null; transientUntil?: number | null };
export type WatchBoards = {
  list?(): ({ roomId?: string; id?: string } | null | undefined)[];
  publicBoard?(roomId: string): BoardView | null | undefined;
  inflight?(roomId: string): unknown;
  watchable?(roomId: string): boolean;
};
type Timer = { unref?: () => void } | null | undefined;
export type WatchdogDeps = {
  store: ObsStore; boards?: WatchBoards; agent?: AgentFn; emit?: (acc: Acc) => void; now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown; clearInterval?: (t: unknown) => void; env?: Record<string, string | undefined>;
};

export function createWatchdog(deps: WatchdogDeps = {} as WatchdogDeps) {
  const { store, boards, emit = () => {}, env = {} } = deps;
  const now = deps.now || Date.now;
  const agentOf = (id: string | null | undefined) => deps.agent?.(id as string);
  const PLAN_MS = envMs(env, 'JIMUSHO_QUEST_PLAN_MS', 10 * 60 * 1000);
  const STALL_MS = envMs(env, 'JIMUSHO_QUEST_STALL_MS', 5 * 60 * 1000);
  const WAIT_MS = envMs(env, 'JIMUSHO_BOARD_WAIT_MS', 10 * 60 * 1000);
  const INTERVAL = Math.min(5000, Math.max(50, Math.floor(Math.min(PLAN_MS, STALL_MS, WAIT_MS) / 4)));
  type RoomState = { stallSince: number | null; nudgedAt: number | null; waitSince: number | null; readySince: number | null };
  const rooms = new Map<string, RoomState>(); // roomId → { stallSince, nudgedAt, waitSince, waitBlocked }
  const planTimedOut = new Set<string>(); // questId:planningAt
  let timer: Timer = null;

  const stateOf = (roomId: string): RoomState => {
    let s = rooms.get(roomId);
    // readySince: 처음 보았을 때 이미 준비돼 있으면 -Infinity(planningAt부터 센다). 준비 안 됨 → null → 준비됨을 본 시각
    if (!s) rooms.set(roomId, (s = { stallSince: null, nudgedAt: null, waitSince: null, readySince: -Infinity }));
    return s;
  };
  const roomIds = () => (boards?.list?.() || []).map((b) => b?.roomId ?? b?.id).filter((x): x is string => !!x);

  // 움직이는 sub: 파생 working·waiting, 또는 출근 중인 동료 큐의 queued
  function hasMoving(q: ObsQuest) {
    return remainingSubs(q).some((s) => {
      const a = agentOf(s.agentId);
      const d = deriveSubStatus(s, a);
      if (MOVING.has(d)) return true;
      return d === 'queued' && !!a && !isOffline(a) && !a.queuePaused;
    });
  }

  function tick() {
    const acc = EMPTY();
    const t = now();
    for (const roomId of roomIds()) { // boards가 없으면 roomIds()가 비어 돌지 않는다
      const st = stateOf(roomId);
      const pb: BoardView = boards!.publicBoard?.(roomId) || {};
      const quests = store.activeByRoom?.(roomId) || [];

      // 계획 시간 초과 (E8, AC16). D-C7b: 게시판이 준비되지 않은(down·offline) 동안은 세지 않고, 다시 준비되면 그때부터 센다
      const ready = !BOARD_NOT_READY.has(pb.status);
      if (!ready) st.readySince = null;
      else st.readySince ??= t;
      for (const q of quests) {
        if (!ready || q.status !== 'planning' || !q.planningAt) continue;
        const k = q.id + ':' + q.planningAt;
        const since = Math.max(q.planningAt, st.readySince as number); // ready면 위에서 채웠다
        if (planTimedOut.has(k) || t - since < PLAN_MS) continue;
        planTimedOut.add(k);
        absorb(acc, store.block(q.id, 'question', { question: null, planTimeout: true }));
      }

      // 게시판 확인 대기 (E8c)
      if (pb.status === 'waiting') {
        st.waitSince ??= t;
        if (t - st.waitSince >= WAIT_MS) {
          for (const q of quests) if (q.status === 'planning' || q.status === 'in_progress') absorb(acc, store.block(q.id, 'boardWaiting'));
        }
      } else if (st.waitSince != null) {
        st.waitSince = null;
        for (const q of store.activeByRoom?.(roomId) || []) if (q.status === 'blocked' && q.blockedReason === 'boardWaiting') absorb(acc, store.unblock(q.id, 'boardWaiting'));
      }

      // 정체 (5.2, E8b) — 게시판이 쉬는 중일 때만
      // 감시 예외(down·sleeping·transient)는 dev5 boards.watchable. 그 위에 "쉬는 중"(idle)이어야 정체로 본다
      const watchable = boards!.watchable ? boards!.watchable(roomId) : !(pb.status === 'down' || pb.status === 'sleeping' || (pb.transientUntil && pb.transientUntil > t));
      const resting = watchable && pb.status === 'idle';
      const pending = (store.outboxOf?.(roomId)?.length || 0) > 0 || !!boards!.inflight?.(roomId);
      const stalled = resting && !pending
        ? (store.activeByRoom?.(roomId) || []).filter((q) => q.status === 'in_progress' && !hasMoving(q))
        : [];
      if (!stalled.length) { st.stallSince = null; st.nudgedAt = null; continue; }
      st.stallSince ??= t;
      if (st.nudgedAt == null) {
        if (t - st.stallSince >= STALL_MS) {
          st.nudgedAt = t;
          acc.events.push({ type: 'nudge', origin: 'system', roomId, data: { questIds: stalled.map((q) => q.id) } });
        }
      } else if (t - st.nudgedAt >= STALL_MS) {
        for (const q of stalled) absorb(acc, store.block(q.id, 'boardStalled'));
        st.stallSince = null; st.nudgedAt = null;
      }
    }
    if (acc.events.length || acc.effects.length) emit(acc);
    return acc;
  }

  function planArrived(questId: string) {
    const q = store.get?.(questId);
    if (q?.status === 'blocked' && q.blockedReason === 'question' && q.blockedInfo?.planTimeout) return absorb(EMPTY(), store.unblock(questId, 'question'));
    return EMPTY();
  }

  return {
    start() {
      if (timer) return;
      timer = (deps.setInterval || setInterval)(tick, INTERVAL) as Timer;
      timer?.unref?.();
    },
    stop() {
      if (!timer) return;
      (deps.clearInterval || ((t: unknown) => clearInterval(t as NodeJS.Timeout)))(timer);
      timer = null;
    },
    tick,
    planArrived,
    intervalMs: INTERVAL,
  };
}

// ───────── 재시작 대조 (11.9) ─────────
function questsForReconcile(store: ObsStore, ctx: ReconcileCtx | null | undefined) {
  const ids = new Set<string>();
  const out: ObsQuest[] = [];
  const add = (q: ObsQuest | null | undefined) => { if (q && !ids.has(q.id)) { ids.add(q.id); out.push(q); } };
  if (Array.isArray(ctx?.roomIds)) for (const r of ctx.roomIds) for (const q of store.activeByRoom?.(r) || []) add(q);
  else for (const p of store.publicList?.() || []) add(store.get(p.id));
  return out.filter((q) => !['done', 'cancelled', 'failed'].includes(q.status));
}

type ReconcileCtx = { roomIds?: string[] };
export type DoneTask = { id: string; result?: string; failCode?: string | null; error?: unknown; summary?: unknown; files?: unknown; questRef?: QuestRef | null };
type AgentsIn = Map<string, ObsAgent> | Iterable<ObsAgent | null | undefined> | Record<string, ObsAgent> | null | undefined;

export function reconcileOnStart(store: ObsStore, agents: AgentsIn, doneTasks: DoneTask[] | null | undefined, ctx: ReconcileCtx = {}) {
  const acc = EMPTY();
  // agents: Map<id, Agent> · Agent[](또는 iterable) · { id: Agent } 모두 받는다
  const byId: Map<string, ObsAgent> = agents instanceof Map ? agents
    : agents && typeof (agents as Iterable<ObsAgent>)[Symbol.iterator] === 'function'
      ? new Map([...(agents as Iterable<ObsAgent | null | undefined>)].filter((x): x is ObsAgent => !!x).map((x) => [x.id, x]))
      : new Map(Object.entries((agents || {}) as Record<string, ObsAgent>));
  const agentOf = (id: string | null | undefined) => byId.get(id as string);
  const done = Array.isArray(doneTasks) ? doneTasks : [];
  const qs = questsForReconcile(store, ctx);
  for (const q of qs) {
    for (const s of (q.subs || []).filter((x) => x.status === 'queued')) {
      const a = agentOf(s.agentId);
      if (a?.queue?.some((it) => it.questRef?.subId === s.id)) continue; // 대기 중 → queued 그대로
      const rec = done.find((d) => (s.taskId && d.id === s.taskId) || d.questRef?.subId === s.id);
      if (rec) {
        finishSub(acc, store, { taskId: rec.id, result: rec.result, error: rec.failCode ?? rec.error, summary: rec.summary, files: rec.files, questRef: { questId: q.id, subId: s.id } }, null, null);
      } else {
        terminal(acc, store, q, s, { status: 'failed', failCode: 'lost', attempt: false }, null); // AC11(c)
      }
    }
  }
  // D-S2: 고아 questRef — 저장소에 없는 sub(로드 때 버린 퀘스트)를 가리키는 큐 항목은 큐에서 뺀다(동료마다 로그 한 줄)
  for (const a of byId.values()) {
    const orphans = (a?.queue || []).filter((it) => it?.questRef?.subId && !store.findSub(it.questRef.subId));
    if (!orphans.length) continue;
    const seen = new Set<string>();
    for (const it of orphans) {
      const ref = it.questRef as QuestRef & { subId: string }; // 위 filter가 subId 있는 것만 남겼다
      if (seen.has(ref.subId)) continue;
      seen.add(ref.subId);
      acc.effects.push({ t: 'dequeue', agentId: a.id, questId: ref.questId ?? null, subId: ref.subId });
    }
    acc.effects.push({ t: 'log', icon: '📜', msg: m('qb.observe.orphanDropped', { name: a.name ?? a.id, n: seen.size }), extra: { agentId: a.id } });
  }
  // 출근 대상: queued sub가 남은 참여 동료 (11.9 끝, 11.19 조건)
  const summoned = new Set();
  for (const q0 of qs) {
    const q = store.get(q0.id) || q0;
    if (['done', 'cancelled', 'failed'].includes(q.status)) continue;
    for (const s of remainingSubs(q)) {
      const a = agentOf(s.agentId);
      if (!a || summoned.has(a.id) || !summonAllowed(a, q)) continue;
      if (!a.queue?.some((it) => it.questRef?.subId === s.id)) continue;
      summoned.add(a.id);
      acc.effects.push({ t: 'summon', agentId: a.id, questId: q.id, questOnly: true });
    }
  }
  return acc;
}
