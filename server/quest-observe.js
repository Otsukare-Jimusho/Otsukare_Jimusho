// 퀘스트 하위 의뢰 투영·감시·재시작 복구 (기획서 5.2·5.3·11.6·11.9·11.19, 담당 dev6)
// index.js를 import하지 않는다. 필요한 것은 인자로 받고, 부작용은 { events, effects }로 돌려준다(contracts.md 원칙).
// W0 뼈대: 시그니처만 확정하고 아무 일도 하지 않는다. 본 구현은 W1.
//
// ───────────────────────── export ─────────────────────────
// QUEST_HEADER_RE                  머리말 정규식. `[퀘스트 q_xxx · s_yyy · n_<8hex> · '<방>' 게시판]` (11.6)
// formatQuestHeader({ questId, subId, nonce, roomName }) → string
//     하위 의뢰 본문 맨 앞에 붙일 머리말 한 줄(파싱과 같은 모양을 한 곳에서 지키려고 함께 둔다. 계약 추가)
// parseQuestHeader(prompt) → { questId, subId, nonce } | null
//     UserPromptSubmit의 prompt 첫 줄에서 머리말을 읽는다. 형식이 다르면 null. 오류를 던지지 않는다.
// matchPending(header, pending) → boolean
//     (subId, nonce)가 pending(flushQueue가 꺼낸 큐 항목의 questRef = { questId, subId, nonce })과 같을 때만 true(11.6)
// NO_ATTEMPT_CODES: Set           attempt에서 빼는 failCode: rate_limit·overloaded·server_error·interrupted·notStarted·lost·shutdown
// FAIL_ATTEMPT_MAX = 2, FAIL_TOTAL_MAX = 3   (E17, AC9)
// countFailures(quest, planKey) → { attempts, total }
//     D-Z2: (round, planKey) 단위. 지금 차수·같은 planKey의 failed sub 중 sub.failReset이 없는 것만 센다
//     (retrySub가 그 key의 failed sub에 failReset:true를 세워 0으로 되돌린다 — dev2 요청)
// deriveSubStatus(sub, agent) → 'queued' | 'working' | 'waiting' | null
//     저장하지 않는 파생 상태(5.3). 종결 상태(reported·failed·cancelled·done)면 null(저장된 값을 쓴다).
//     held(소환수 대기)는 working, agent.status==='waiting'(승인 대기)은 waiting, 큐에 questRef가 있으면 queued.
// observe(agent, store, ctx) → { events, effects }
//     동료 상태가 바뀔 때마다 index.js가 부른다. 그 동료가 맡은 sub의 종결 전이(11.6 표)를 store.subTerminal로 반영하고,
//     실패 횟수 규칙 → store.block(repeatedFailure), 취소된 퀘스트의 늦은 보고(R2-3-09, outbox에 안 넣음),
//     그 동료가 속한 퀘스트들의 deriveBlocked 진입·해제까지 한 번에 처리한다.
//     D-Z19: sub가 failed·removed·moved·fired로 끝나도 뒤 항목을 depFailed로 만들지 않는다(재배정 대기, depFailed는 dev2 cancel_sub{abandon}).
//     ctx = {
//       finished?: { taskId, result: 'review'|'failed'|'interrupted'|'replaced', error?, summary?, files?, held? },
//                  // 방금 finishTask한 과업. result==='failed'면 error = StopFailure ev.error 원문(failCode로 그대로 감)
//       reopened?: { taskId },      // reopenLastTask로 같은 과업이 다시 열림 → 다음 review는 sub.updated(taskRev+1)
//       notStarted?: { subId },     // flushQueue 시작 시간 초과(시작 안 됨) → failed(notStarted)
//       agent(id) → Agent | undefined,
//       scheduled(agentId) → boolean,   // boards.scheduler.has(동료 키: 출근·backoff에 쓰는 키와 같게, dev4). 크래시 백오프 대기 중도 참(D-Z17) — memberOffline 판정
//       now() → number,
//     }
// deriveBlocked(quest, ctx) → { want: null | 'memberPaused' | 'memberOffline' | 'noAdventurer', info, alerts }
//     순수 함수. want는 지금 있어야 할 서버 판정 사유(없으면 null).
//     D-Z8: 남은 sub 전부가 움직이지 못하면(일시정지 또는 출근 못 함) blocked, 하나라도 일시정지면 memberPaused, 아니면 memberOffline.
//     info = { paused: [{ agentId, name }], offline: [{ agentId, name, why }] } (두 그룹을 다 싣는다).
//     noAdventurer: 참여 0명 + 계획 저장 뒤(D-Z1), 진행 중 sub가 남아 있으면 그것이 끝난 뒤. info.byBoard(D-Z3)는 자동 해제하지 않는다.
//     alerts = 카드 ❗ 목록 [{ kind: 'memberOffline'|'memberPaused'|'memberWaiting', agentId, name }, …]
//     (D-W1: 문구 대신 객체. dev2가 publicQuest.warnings로 싣고 화면이 번역한다. 전부 승인 대기여도 in_progress 유지, E5)
//     ctx = { agent(id), scheduled(agentId) }
// syncBlocked(quest, store, ctx) → { events, effects }
//     deriveBlocked 결과와 quest.blockedReason을 비교해 store.block/unblock을 부른다(서버 판정 사유만 건드린다).
//     D-Z7: 다른 사유로 blocked 중이면 지금 사유를 유지한다. 해제될 때 dev2가 이 판정을 다시 불러 남은 파생 사유로 바로 옮긴다.
// createWatchdog({ store, boards, agent, emit, now, setInterval, clearInterval, env }) → { start(), stop(), tick(), planArrived(questId) }
//     store: dev2 퀘스트 저장소, boards: dev5 createBoards 결과, agent(id) → Agent, emit({ events, effects }) → index.js가 실행.
//     env: JIMUSHO_QUEST_PLAN_MS(10분)·JIMUSHO_QUEST_STALL_MS(5분)·JIMUSHO_BOARD_WAIT_MS(10분). 간격은 min(위 값들)/4, 최소 50ms.
//     tick(): 계획 시간 초과 → block(question) / 정체 재촉 1회(nudge, system) → 5분 더 → block(boardStalled)
//             (게시판 down·sleeping·transient면 감시 멈춤) / 게시판 waiting N분 → block(boardWaiting), 풀리면 unblock.
//             D-Z8: blocked 퀘스트는 정체 감시에서 세지 않는다.
//     planArrived(questId): 시간 초과 뒤 늦게 온 계획을 받았을 때 dev3이 부른다 → question 카드 닫기(A-11)
// reconcileOnStart(store, agents, doneTasks, ctx) → { events, effects }
//     11.9 대조. agents: Map<id, Agent>(로드 직후, 전부 offline), doneTasks: 로드한 결과 목록.
//     큐에 questRef 있음 → queued 그대로 / doneTasks에 sub.taskId 결과 → 그 결과로 종결 / dispatchedAt만 → failed(lost)
//     effects에 출근 대상 { t:'summon', agentId, questOnly:true } (quest-runtime summonAllowed 조건, 동료당 1번).
//     ctx = { now() }
//
// ───────── 읽는 동료(Agent) 필드 — dev4가 맞춰 준다 ─────────
//   id, name, roomId, status('offline'|'booting'|'idle'|'working'|'waiting'), waitingKind,
//   queue[] (항목 { id, text, questRef?: { questId, subId, nonce } }), queuePaused, dismissedByUser,
//   currentTask { id, held?, questRef?: { questId, subId } }  ← 연결된 sub를 알 수 있게 UserPromptSubmit 연결 때 dev4가 붙인다
// ───────── 읽는 퀘스트 필드 (dev2) ─────────
//   Quest: id, roomId, status, blockedReason, blockedFrom, round, participants[], planningAt(planning 진입 시각), subs[]
//   Sub: id, questId, round, planKey, agentId, status, nonce, dispatchedAt, taskId, taskRev, failCode, failReset, cancelReason
// ───────── 부르는 store API (dev2) ─────────
//   store.get(id), store.findSub(subId), store.activeByRoom(roomId), store.list?() 또는 publicList 대신 활성 전체 순회,
//   store.subTerminal(subId, { status, failCode, summary, files, taskRev, attempt }), store.block(questId, reason, info),
//   store.unblock(questId, reason) — 셋 다 { events, effects }를 돌려준다고 가정
// ───────── 부르는 boards API (dev5) ─────────
//   boards.list(), boards.publicBoard(roomId) → { status, waitingKind, transientUntil }, boards.inflight(roomId),
//   store.outboxOf(roomId).length, boards.scheduler.has(key)
//
// 이벤트는 { type, origin, questId, subId?, taskRev?, data? }까지만 채운다. id·at·tries는 boards.enqueue(dev5)가 붙인다.

const EMPTY = () => ({ events: [], effects: [] });

export const QUEST_HEADER_RE = /^\[퀘스트 (q_[A-Za-z0-9_-]+) · (s_[A-Za-z0-9_-]+) · (n_[0-9a-f]{8}) · '([^\n]*)' 게시판\]/;
export const NO_ATTEMPT_CODES = new Set(['rate_limit', 'overloaded', 'server_error', 'interrupted', 'notStarted', 'lost', 'shutdown']);
export const FAIL_ATTEMPT_MAX = 2;
export const FAIL_TOTAL_MAX = 3;

export function formatQuestHeader({ questId, subId, nonce, roomName }) {
  return `[퀘스트 ${questId} · ${subId} · ${nonce} · '${roomName}' 게시판]`;
}
export function parseQuestHeader(_prompt) { return null; }
export function matchPending(_header, _pending) { return false; }
export function countFailures(_quest, _planKey) { return { attempts: 0, total: 0 }; }
export function deriveSubStatus(_sub, _agent) { return null; }
export function observe(_agent, _store, _ctx) { return EMPTY(); }
export function deriveBlocked(_quest, _ctx) { return { want: null, info: null, alerts: [] }; }
export function syncBlocked(_quest, _store, _ctx) { return EMPTY(); }
export function createWatchdog(_deps) {
  return { start() {}, stop() {}, tick() {}, planArrived() {} };
}
export function reconcileOnStart(_store, _agents, _doneTasks, _ctx) { return EMPTY(); }
