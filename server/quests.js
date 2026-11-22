// 퀘스트 저장소·상태 기계 (dev2 소유). 기획서 5장, 11.10(상태 전이·예산 상태), 11.11, 11.13 WS 명령의 도메인 처리, 11.19 참여자 검증.
// PM 결정(workspace/pm-quest/decisions.md, 기획서보다 우선): D-Z1·2·3·4·5·7·9·10·11·12·14·16·18·19 를 따른다(해당 줄에 표시).
//
// ── 원칙 ──────────────────────────────────────────────────────────────────────────────────────
//  - index.js를 import하지 않는다. 바깥 세상은 deps.world로만 본다(아래). 시계·타이머도 deps로 받는다.
//  - 도메인 함수는 부작용을 직접 하지 않고 돌려준다: Result = { ok, error?, questId?, quest?, events: Event[], effects: Effect[] }
//    · events  → dev4가 boards.enqueue(ev.roomId, ev)로 outbox에 넣는다(모양은 아래 Event).
//    · effects → dev4가 실제 동작으로 옮긴다(모양은 아래 Effect). 순서대로 실행한다.
//    · 저장(data/quests.json)만은 저장소가 스스로 한다(디바운스·즉시 규칙 11.11).
//  - 사람에게 보일 문장은 m('qb.quests.…', {…}) 메시지 객체(public/i18n.js `m`). 키는 public/i18n-qb.js의 dev2 구역.
//  - 핸들러는 모두 동기다. 같은 틱에서 연달아 불러도 안전하다.
//
// ── createQuestStore(deps) ────────────────────────────────────────────────────────────────────
//  deps = {
//    dataDir,                       // 'data' 폴더 경로. quests.json·quests-archive.json을 여기에 쓴다
//    now = Date.now, setTimeout, clearTimeout,
//    settings: () => boardSettings, // dev5 readBoardSettings 결과. budget 상수(assignMin·planMax·turnMin·ratio·step)를 읽는다
//    world: {                       // dev4가 채운다. command()의 3번째 인자 ctx로 덮어쓸 수 있다(같은 모양)
//      lobbyId,                     // 'lobby'
//      roomExists(roomId) → boolean,          // 삭제되지 않은 방(로비 포함)
//      roomName(roomId) → string,             // 머리말·로그용 표시 이름
//      roomMembers(roomId) → agentId[],       // roomIdOf 기준 실제 소속 동료(게시판 제외)
//      agent(id) → { id, name, job, status, queuePaused, dismissedByUser } | null,
//    },
//    deriveSub?: (sub, quest) → 'queued'|'working'|'waiting'|null,  // dev6 투영. 저장 안 하는 파생 상태(5.3). 없으면 'queued'
//    deriveBlocked?: (quest) → { reason, info } | null,  // dev6. 해제 때 서버 파생 사유(noAdventurer·memberPaused·memberOffline) 재판정(D-Z7)
//  }
//  → store (아래 메서드). 오류는 던지지 않는다(파일 손상은 로그용 deps.log?.(…) 후 빈 저장소로 시작, 원본은 .bad로 남긴다).
//
//  수명·저장
//    load()                          → void. quests.json·outbox 읽기. 7일 지난 종결 퀘스트를 아카이브로 옮긴다
//    flushNow()                      → void. 디바운스 중인 저장을 즉시 쓴다(SIGTERM·테스트)
//    touch(immediate = false)        → void. 바깥(dev5 outbox)에서 바꾼 뒤 저장 예약
//    archive()                       → string[] 옮긴 questId(→ dev4가 questRemoved 방송). load()와 dev4의 주기 호출(1시간)
//    close()                         → void. 타이머 정리 + flushNow
//
//  조회 (모두 저장된 객체 참조를 돌려준다. 바꾸지 말 것)
//    get(questId) → Quest | null
//    byRoom(roomId) → Quest[]         활성 + 최근 종료(방당 50)
//    activeByRoom(roomId) → Quest[]   done·cancelled·failed 제외
//    findSub(subId) → { quest, sub } | null
//    outboxOf(roomId) → Event[]       (dev5가 push/splice 후 touch())
//    (D-Z4 보류는 dev5 boards.flush가 get(questId)의 { status, blockedReason }을 보고 한다. 저장소는 origin만 바르게 채운다)
//    publicQuest(q) → PublicQuest
//    publicList() → PublicQuest[]     snapshot.quests (활성 전부 + 방당 최근 종료 10)
//    budgetLeft(q) → { assign, plan, turns }
//
//  사용자 명령 (WS, 도메인 처리 = 여기, 라우팅 = dev4)
//    command(type, msg, ctx?) → Result
//      dev4는 결과로 보낸 창에만 { type:'questAck', requestId: msg.requestId, ok, error?, questId?, rev? } 를 보낸다
//      (rev = 처리 뒤 퀘스트 rev). 방송은 effects의 broadcastQuest로 한다.
//    type ∈ QUEST_COMMANDS (아래 표). 모든 변경 명령은 msg.rev(= PublicQuest.rev)를 싣는다.
//      · rev 검사(E22): msg.rev !== q.rev 이면 staleRev. 단 (questId, type, rev)가 방금 처리한 것이면 그때 결과를
//        ok:true, duplicate:true로 다시 돌려주고 events·effects는 비운다(한 번만 처리).
//      · requestId(≤100자) 멱등(AC3): 같은 requestId는 처음 결과를 돌려준다(최근 200개 기억, 저장됨).
//      · addQuestNote는 상태를 바꾸지 않으므로 rev를 검사하지 않는다(requestId 멱등만).
//
//  게시판 도구가 부르는 변경 (dev3 board-api.js가 부른다. 턴 검증·인증은 dev3)
//    applyPlan(questId, items, { rev, humanTurn }) → Result & { budgetLeft }        quest_plan (검증은 dev3 validatePlan 뒤)
//    createSub(questId, { planKey, agentId, text, rev }) → Result & { subId, existing, budgetLeft }   assign (dev3 assignCheck 뒤.
//                                                   멱등 11.10: failed·cancelled가 아닌 저장 sub가 있으면 그것을 existing:true로)
//    cancelSub(questId, subId, { rev, abandon? }) → Result                             cancel_sub (미시작만).
//                                                   abandon:true면 그 planKey를 접는다 → 뒤 항목 depFailed (D-Z19)
//    예산 산식은 dev3 quest-plan.js의 newBudget·bumpPlanItems·budgetCfg·budgetLimits·budgetLeft·budgetExhausted를 쓴다
//    boardUpdate(questId, patch, { rev }) → Result & { budgetLeft }                    quest_update
//      patch = { status?: 'reviewing'|'blocked'|'failed', result?: { markdown, files:[{subId,path}] },
//                reason?: 'question'|'noAdventurer', question?, suggestJobs?: string[], suggestParticipants?: agentId[],
//                note?, title? }   (done·cancelled 불가, suggestParticipants는 같은 방 비참여 동료만 남긴다)
//
//  서버 전이 (dev5·dev6·dev4가 부른다)
//    promote(roomId) → Result              posted → planning. 진행 슬롯(D-Z9) = planning·in_progress·blocked·reviewing 3건 미만,
//                                          계획 자리 = planning 1건. 대기열 맨 앞(D-Z10 재계획분) 먼저. quest.posted 이벤트
//                                          (게시·종결·계획 저장 등 자리가 바뀌는 처리 안에서 저장소가 스스로도 부른다)
//    block(questId, reason, info?) → Result         reason ∈ BLOCK_REASONS. D-Z7: 사유는 하나, blockedFrom은 늘 blocked가 아닌 상태.
//                                                   이미 blocked면 지금 사유를 유지하고 ok:true, 변화 없음
//    unblock(questId, reason) → Result              지금 사유가 reason일 때만. 풀 때 deriveBlocked로 재판정해 남은 파생 사유가
//                                                   있으면 그 사유로 바로 옮기고, 없으면 blockedFrom으로(D-Z7)
//    countTurn(roomId, { [questId]: 'human'|'system' }) → Result   턴 예산(11.10), 초과면 blocked(budget)
//    markDispatched(subId) → void                   dispatchedAt 기록 + 즉시 저장(11.9, writePrompt 전에)
//    linkTask(subId, { taskId, cwd, branch }) → Result      머리말 연결(dev6 parseQuestHeader 뒤)
//    subTerminal(subId, { status:'reported'|'failed'|'cancelled', failCode?, cancelReason?, summary?, files?, taskRev?, taskId? }) → Result
//      요약 4,000자로 자름. 차수별 (planKey) 실패 횟수 { attempts, total } 를 저장만 한다(규칙 판정·block은 dev6).
//      D-Z19: 일반 failed·removed·moved·fired는 뒤 항목을 그대로 둔다(재배정 대기). depFailed는 abandon 때만.
//      퀘스트가 cancelled면 보고·파일만 저장(R2-3-09).
//    failCounts(questId, planKey) → { attempts, total }   지금 차수의 (round, planKey) 단위(D-Z2). retrySub·차수 변경 때 0
//    onHired(agentId, roomId, questId?) → Result    11.19 자동 추가(noAdventurer 퀘스트에만), roster.changed
//    dropMember(agentId, roomId, cancelReason: 'moved'|'fired') → Result   소속 변경(dev6 onMembershipChange가 쓴다):
//                                                   그 방 활성 퀘스트 참여자에서 빼고 미시작 sub는 dequeue + cancelled(…)
//    roomDeleted(roomId) → Result                   활성 퀘스트 cancelled(roomDeleted), 미시작 sub dequeue + cancelled(quest) (E13, D-Z14)
//    purgeRoom(roomId) → string[]                   영구 삭제: 그 방 퀘스트·아카이브·outbox 기록 삭제
//
// ── 모양 ──────────────────────────────────────────────────────────────────────────────────────
//  Event (outbox, dev5 1.1 모양 + roomId). dev4가 boards.enqueue(ev.roomId, ev)로 넣는다(id·at·tries는 boards가 채워도 된다):
//    { id:'e_<hex>', roomId, type, origin:'human'|'system', questId?, subId?, taskRev?, at, tries:0, data? }
//    origin(D-Z12): human = 말하기·답·계획 편집/승인/다시 계획·retrySub·skipSub·continueBudget·nudgeBoard·참여자 변경·
//    reopenQuest·retryQuest(·외부 입력은 dev5). 나머지(quest.posted·sub.*·depFailed 등)는 system
//
//  Effect (dev4가 실행, contracts 1.2):
//    { t:'enqueue', agentId, questId, subId, nonce, text, requestId }
//        enqueueOrder(a, text, requestId) + 큐 항목에 questRef:{questId, subId, nonce}. requestId = 'quest:'+subId.
//        text 첫 줄은 이미 머리말 `[퀘스트 q_… · s_… · n_<8hex> · '<방>' 게시판]`(11.6). 본문은 원문 그대로이므로
//        writePrompt에서 questRef 항목은 sanitizePaste(text, { quest: true })를 쓴다(11.5).
//    { t:'dequeue', agentId, questId, subId }            큐에서 그 questRef 항목 제거(cancelQueued)
//    { t:'cancelRunning', agentId, questId, subId, taskId }   11.7 취소 중단
//    { t:'summon', agentId, questId, questOnly:true }    enqueue 뒤 붙는다. dev4가 퇴근 중이고 dev6 summonAllowed일 때만 scheduler로 출근
//    { t:'clearDismissed', agentId }                     게시할 때 참여 목록에 든 dismissedByUser 동료(11.19)
//    { t:'grantXp', agentId, taskId }                    confirmTask와 같은 규칙(rewardedTasks, 과업당 1번)
//    { t:'log', icon:'📜', msg: m(…), extra:{ roomId, questId } }   퀘스트 단위 로그 한 줄(6.4: 게시·계획·완료·결정 필요)
//    { t:'broadcastQuest', questId }                     {type:'quest', quest: publicQuest}
//    { t:'broadcastQuestRemoved', questId }              {type:'questRemoved', id}
//
//  PublicQuest (snapshot.quests·방송. 화면 dev7이 이 모양으로 그린다):
//    { id, roomId, title, text, status, blockedReason, blockedFrom, blockedInfo, round, planFirst,
//      participants: agentId[], queuePos: number|null (posted일 때 1부터),
//      plan: { items: [{ key, title, text, assignee, deps: key[], changed: boolean, abandoned: boolean }],
//              // abandoned = 지금 차수에서 cancel_sub abandon으로 접힘(D-Z19). retrySub가 풀고 뒤 depFailed를 미배정으로 되돌린다
//              approved: boolean, rev },
//      subs: [{ id, planKey, round, agentId, status, failCode, cancelReason, skipped, summary, files: string[], cwd, branch, taskId }],
//        // skipped:true = skipSub로 뺀 것(cancelReason 'removed'). 뒤 항목 의존 충족으로 본다(D-Z5)
//        // status ∈ SUB_STATUSES. queued/working/waiting은 deriveSub로 파생. 지난 차수 sub도 싣는다(round로 구분)
//      budgetLeft: { assign, plan, turns },
//      budget: { round, planItemsMax, extensions, used: { assign, plan, turns }, human, limits: { assign, plan, turns } },
//      alert: null|'blocked'|'reviewing', timeline: TimelineEntry[] (최근 100), result: { markdown, files:[{subId,path}] } | null,
//      suggestJobs: string[], suggestParticipants: agentId[], cancelReason: null|'user'|'roomDeleted',
//      rev, bodyRev, createdAt, updatedAt, endedAt }
//    blockedInfo 예: question → { question }, budget → { used, limits }, repeatedFailure → { subId, planKey, count },
//                    memberPaused/memberOffline → { paused: agentId[], offline: agentId[] } (D-Z8, dev6),
//                    noAdventurer → { suggestJobs, nonParticipants: agentId[], byBoard?: true } (byBoard는 add·고용 자동 추가로만 해제, D-Z3)
//    TimelineEntry = { at, kind, by:'human'|'board'|'system', msg?: m(…), text?, subId?, agentId? }
//      kind ∈ posted|note|answer|boardNote|question|plan|assign|report|participants|status|budget|title|edit
//
//  오류 메시지 키 (error = m(key, p)):
//    qb.quests.err.notFound / staleRev / badState / roomGone / invalid / textRequired / textTooLong / titleTooLong /
//    full (E11, 진행 3 + 대기 10) / participantsEmpty / participantsForeign / participantsTooMany / notParticipant /
//    planInvalid (dev3 validatePlan 오류를 p.reason으로) / notApproved / bodyRev / budget / started / notImplemented
//
// ── WS 명령 (11.13, msg 모양) ──────────────────────────────────────────────────────────────────
//  postQuest        { roomId, text, title?, planFirst, participants[], requestId }   → 새 퀘스트(posted, 곧 promote).
//                   참여 0명(방 동료 0명일 때만 허용)도 planning을 거치고, 계획 저장 뒤 noAdventurer(D-Z1)
//  addQuestNote     { questId, text, requestId }        상태·차수·예산 불변(AC20). blocked(question)이면 답으로 처리.
//                   done·cancelled에서는 거부, failed에서는 받는다(D-Z11)
//  answerQuest      { questId, text, rev }              blocked(question) → blockedFrom
//  requestReplan    { questId, text, rev }              blocked(planApproval) → planning (글 필수)
//  reopenQuest      { questId, text, rev }              reviewing → planning, round+1 (글 필수)
//                   (requestReplan·reopenQuest·retryQuest: 게시판에 다른 planning이 있으면 posted로 대기열 맨 앞, 슬롯은 유지 D-Z10)
//  approvePlan      { questId, rev }                    blocked(planApproval) → in_progress
//  editPlanItem     { questId, rev, key, assignee?: agentId|null, remove?: true }   계획 반영 + DAG 재검사 + plan.edited
//                   (빼기로 다른 항목 deps가 깨지면 planInvalid로 거부 D-Z16)
//  setQuestParticipants { questId, rev, add: agentId[], remove: agentId[] }   roster.changed, noAdventurer 해제
//  continueBudget   { questId, rev }                    blocked(budget) → blockedFrom, extensions+1
//  retrySub         { questId, rev, subId }             blocked(repeatedFailure) → blockedFrom, 실패 횟수 0, abandon 해제 +
//                                                       뒤 depFailed를 미배정으로(연쇄, plan.used 불변, D-Z19)
//  skipSub          { questId, rev, subId }             그 sub cancelled(removed) + skipped:true(뒤 항목 의존 충족 D-Z5) → blockedFrom
//  nudgeBoard       { questId, rev }                    blocked(boardStalled) → blockedFrom, nudge 이벤트
//  editQuest        { questId, rev, text }              posted·planning + 배정 0건만, bodyRev+1
//  renameQuest      { questId, rev, title }             언제든(종결 제외)
//  cancelQuest      { questId, rev }                    done·cancelled 제외(failed 포함 D-Z18) → cancelled(user). dequeue / cancelRunning
//  confirmQuest     { questId, rev }                    reviewing → done. reported sub만 done + grantXp (AC7)
//  retryQuest       { questId, rev, text? }             failed → planning, round+1
//  (모두 requestId를 실을 수 있다)
import { m } from '../public/i18n.js';

export const QUESTS_FILE = 'quests.json';
export const ARCHIVE_FILE = 'quests-archive.json';
export const SAVE_DEBOUNCE_MS = 200;
export const ARCHIVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
export const SUMMARY_MAX = 4000;
export const HISTORY_MAX = 100;
export const TIMELINE_MAX = 100;
export const RECENT_ENDED_PER_ROOM = 50; // quests.json에 남기는 방당 최근 종료
export const PUBLIC_ENDED_PER_ROOM = 10; // snapshot에 싣는 방당 최근 종료
export const ARCHIVE_PER_ROOM = 500;
export const MAX_RUNNING = 3; // 방당 진행(planning·in_progress·blocked·reviewing)
export const MAX_WAITING = 10; // 방당 대기(posted)
export const TITLE_MAX = 80;
export const TEXT_MAX = 20000;
export const PARTICIPANTS_MAX = 8;
export const PARTICIPANTS_MAX_LOBBY = 30;
export const RECEIPTS_MAX = 200;

export const QUEST_STATUSES = ['posted', 'planning', 'in_progress', 'blocked', 'reviewing', 'done', 'failed', 'cancelled'];
export const TERMINAL_STATUSES = ['done', 'cancelled'];
export const RUNNING_STATUSES = ['planning', 'in_progress', 'blocked', 'reviewing'];
export const BLOCK_REASONS = ['planApproval', 'question', 'noAdventurer', 'repeatedFailure', 'memberPaused', 'budget', 'boardStalled', 'boardWaiting', 'memberOffline'];
export const SUB_STATUSES = ['queued', 'working', 'waiting', 'reported', 'failed', 'cancelled', 'done'];
export const CANCEL_REASONS = ['moved', 'fired', 'removed', 'depFailed', 'quest'];
// 실패 횟수(attempts)에서 빼는 failCode (11.6, E17). total은 전부 센다
export const ATTEMPT_EXEMPT = ['rate_limit', 'overloaded', 'server_error', 'interrupted', 'notStarted', 'lost', 'shutdown'];
export const QUEST_COMMANDS = ['postQuest', 'addQuestNote', 'answerQuest', 'requestReplan', 'reopenQuest', 'approvePlan', 'editPlanItem',
  'setQuestParticipants', 'continueBudget', 'retrySub', 'skipSub', 'nudgeBoard', 'editQuest', 'renameQuest', 'cancelQuest', 'confirmQuest', 'retryQuest'];

// 오류 메시지 키 (public/i18n-qb.js dev2 구역). error = m(ERR.xxx, p)
export const ERR = Object.freeze({
  notFound: 'qb.quests.err.notFound', staleRev: 'qb.quests.err.staleRev', badState: 'qb.quests.err.badState',
  roomGone: 'qb.quests.err.roomGone', invalid: 'qb.quests.err.invalid', textRequired: 'qb.quests.err.textRequired',
  textTooLong: 'qb.quests.err.textTooLong', titleTooLong: 'qb.quests.err.titleTooLong', full: 'qb.quests.err.full',
  participantsEmpty: 'qb.quests.err.participantsEmpty', participantsForeign: 'qb.quests.err.participantsForeign',
  participantsTooMany: 'qb.quests.err.participantsTooMany', notParticipant: 'qb.quests.err.notParticipant',
  planInvalid: 'qb.quests.err.planInvalid', notApproved: 'qb.quests.err.notApproved', bodyRev: 'qb.quests.err.bodyRev',
  budget: 'qb.quests.err.budget', started: 'qb.quests.err.started', notImplemented: 'qb.quests.err.notImplemented',
});

// W0 뼈대: 모양만 있고 아무것도 하지 않는다(W1에서 채운다)
const empty = () => ({ events: [], effects: [] });
const notImplemented = () => ({ ok: false, error: m(ERR.notImplemented), ...empty() });

export function createQuestStore(deps = {}) {
  void deps;
  return {
    load() {},
    flushNow() {},
    touch() {},
    archive: () => [],
    close() {},
    get: () => null,
    byRoom: () => [],
    activeByRoom: () => [],
    findSub: () => null,
    outboxOf: () => [],
    publicQuest: () => null,
    publicList: () => [],
    budgetLeft: () => ({ assign: 0, plan: 0, turns: 0 }),
    command: () => notImplemented(),
    applyPlan: () => notImplemented(),
    createSub: () => notImplemented(),
    cancelSub: () => notImplemented(),
    boardUpdate: () => notImplemented(),
    promote: () => ({ ok: true, ...empty() }),
    block: () => notImplemented(),
    unblock: () => notImplemented(),
    countTurn: () => ({ ok: true, ...empty() }),
    markDispatched() {},
    linkTask: () => notImplemented(),
    subTerminal: () => notImplemented(),
    failCounts: () => ({ attempts: 0, total: 0 }),
    onHired: () => ({ ok: true, ...empty() }),
    dropMember: () => ({ ok: true, ...empty() }),
    roomDeleted: () => ({ ok: true, ...empty() }),
    purgeRoom: () => [],
  };
}
