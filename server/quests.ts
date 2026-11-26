// 퀘스트 저장소·상태 기계 (dev2 소유). 기획서 5장, 11.10(상태 전이·예산 상태), 11.11, 11.13 WS 명령의 도메인 처리, 11.19 참여자 검증.
// PM 결정(workspace/pm-quest/decisions.md, 기획서보다 우선): D-Z1~Z27, D-U3~U5, D-W1, D-C3, D-E1 을 따른다(해당 줄에 표시).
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
//      roomMembers(roomId) → agentId[],       // roomIdOf 기준 실제 소속 동료(게시판 제외). 없으면 0명으로 본다(경고 로그)
//      boardReady?(roomId) → boolean,         // D-C7: 게시판이 down·offline이면 false → promote 안 함. 없으면 true
//      agent(id) → { id, name, job, status, queuePaused, dismissedByUser } | null,
//    },
//    deriveSub?: (sub, quest) → 'queued'|'working'|'waiting'|null,  // dev6 투영. 저장 안 하는 파생 상태(5.3). 저장값이 reported여도
//                                   다시 열려 돌면 working·waiting을 돌려준다. null이면 저장값을 그대로 보인다
//    deriveBlocked?: (quest) → { reason, info, alerts } | null,  // dev6. 해제 때 파생 사유(memberPaused·memberOffline) 재판정(D-Z7),
//    deriveWarnings?: (quest) → [{ kind, agentId, name }],  // dev6. 카드 ❗ → PublicQuest.warnings (D-W1)
//    (dev6 makeStoreHooks가 위 셋을 만든다)
//  }
//  → store (아래 메서드). 오류는 던지지 않는다(파일 손상은 로그용 deps.log?.(…) 후 빈 저장소로 시작, 원본은 .bad로 남긴다).
//
//  수명·저장
//    load()                          → string[] 아카이브로 옮긴 id. quests.json·outbox 읽기. 퀘스트마다 normalizeQuest로 빠진 필드를
//                                      채우고, id·roomId·status를 읽을 수 없는 항목은 버리고 로그를 남긴다(D-S1). 버린 퀘스트 원본은
//                                      quests.dropped.json에 덧붙인다(D-S2, 최근 500개). 7일 지난 종결은 아카이브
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
//                                                   agentId가 계획 담당과 다르면 계획 담당을 그 동료로 바꾸고 history에 남긴다.
//                                                   plan.edited는 보내지 않는다(D-Z22).
//                                                   멱등 11.10: **지금 차수**에서 같은 planKey에 failed·cancelled가 아닌
//                                                   sub가 있으면 그것을 existing:true로. 지난 차수 sub는 보지 않는다)
//    cancelSub(questId, subId | null, { rev, abandon?, planKey? }) → Result            cancel_sub
//                                                   abandon 없음: subId의 미시작 sub만 cancelled(removed) + dequeue
//                                                   abandon:true: planKey로 지정(D-Z19b). 지금 차수 그 항목 sub가 없음·queued·failed·
//                                                   cancelled일 때만(queued면 빼고) 접는다 → 뒤 항목 연쇄 depFailed (D-Z19)
//    예산 산식은 dev3 quest-plan.js의 newBudget·bumpPlanItems·budgetCfg·budgetLimits·budgetLeft·budgetExhausted를 쓴다
//    boardUpdate(questId, patch, { rev }) → Result & { budgetLeft }                    quest_update
//    nextRound(questId, { rev, reason }) → Result & { round, loopLeft, budgetLeft }     quest_next_round (자동 반복 퀘스트만)
//      in_progress·planning + 지금 차수 살아 있는 sub 0 + loop.used < loop.max일 때만. 차수+1, 계획 자리로(toPlanning).
//      이렇게 연 차수의 계획은 planFirst여도 승인 없이 진행한다(첫 차수만 사람이 승인)
//      patch = { status?: 'reviewing'|'blocked'|'failed', result?: { markdown, files:[{subId,path}] },
//                reason?: 'question'|'noAdventurer', question?, suggestJobs?: string[], suggestParticipants?: agentId[],
//                info?: { byBoard }, note?, title? }   (done·cancelled 불가, suggestParticipants는 같은 방 비참여 동료만 남긴다)
//
//  서버 전이 (dev5·dev6·dev4가 부른다)
//    promote(roomId) → Result              posted → planning. world.boardReady(roomId)가 false면 아무것도 안 한다(D-C7, AC3-09).
//                                          게시판이 다시 출근하면 dev4가 부른다. 진행 슬롯(D-Z9, 방당 D-Z21) = planning·in_progress·blocked·reviewing 3건 미만,
//                                          계획 자리 = planning 1건. 대기열 맨 앞(D-Z10 재계획분) 먼저. 대기하던 퀘스트가 올라가면
//                                          quest.promoted(system) 이벤트(게시 즉시 올라간 것은 quest.posted 하나로 충분)
//                                          (게시·종결·계획 저장 등 자리가 바뀌는 처리 안에서 저장소가 스스로도 부른다)
//    block(questId, reason, info?) → Result         reason ∈ BLOCK_REASONS. repeatedFailure의 info에는 planKey가 있어야 한다
//                                                   (없고 subId만 있으면 저장소가 채운다, D-Z23). D-Z7: 사유는 하나, blockedFrom은 늘 blocked가 아닌 상태.
//                                                   이미 blocked면 지금 사유를 유지하고 ok:true, 변화 없음
//    unblock(questId, reason) → Result              지금 사유가 reason일 때만. 풀 때 재판정(D-Z7·D-Z20): 참여 0명(noAdventurer)
//                                                   → 예산 소진(budget) → 실패 한도 planKey(repeatedFailure) → deriveBlocked 파생 사유
//                                                   순으로 보고, 남은 것이 있으면 그 사유로 바로 옮기고, 없으면 blockedFrom으로
//    countTurn(roomId, { [questId]: 'human'|'system' }) → Result   턴 예산(11.10). 증가 직후 used ≥ 상한이면 blocked(budget)
//    budgetBlock(questId, 'assign'|'plan') → Result  D-Z25: 배정·계획은 상한을 **넘는 시도**에서 막는다. dev3 board-api가 예산 거부
//                                                   (budgetAssign·계획 예산 초과) 때 부른다. 상한에 닿는 순간에는 막지 않는다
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
//    type·origin (D-Z12):
//      human : quest.note · quest.answer · plan.edited · plan.approved · plan.replan · sub.retry · sub.skipped · budget.continued ·
//              nudge · roster.changed · quest.reopened · quest.retry · quest.edited(본문 수정) (외부 입력 external은 dev5)
//      system: quest.posted · quest.promoted(대기 → planning) · sub.completed · sub.updated · sub.failed · sub.cancelled
//    sub.* 이벤트는 subTerminal·cancelSub·dropMember가 만든다(dev6 observe는 subTerminal을 부르고 이벤트를 따로 만들지 않는다)
//    data (D-E1, 글은 EVENT_TEXT_MAX=300자 발췌):
//      quest.posted{title, text} · quest.promoted{title} · quest.note/answer, plan.replan, quest.reopened/retry/edited{text}
//      plan.approved{rev} · plan.edited{key, change:'assignee'|'remove', assignee?} · roster.changed{add[], remove[]}
//      sub.completed/updated{planKey, round, agentId, summary, files:개수} · sub.failed{planKey, round, agentId, failCode}
//      sub.cancelled{planKey, reason} · sub.skipped/sub.retry{planKey} · budget.continued·nudge는 data 없음
//
//  Effect (dev4가 실행, contracts 1.2):
//    { t:'enqueue', agentId, questId, subId, nonce, text, requestId, fresh? }   fresh = 랄프 모드로 새 세션에서 시작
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
//  저장 Quest에서 남이 읽는 필드: status, blockedReason, blockedFrom, blockedInfo, round, participants, planFirst, bodyRev, rev,
//    planningAt(planning에 들어간 시각, dev6 계획 시간 초과), planSaved, plan{items[{key,title,text,assignee,deps,abandoned,depFailed}],
//    approved, rev}, subs[], budget(newBudget 모양), failures{[planKey]:{attempts,total}}(지금 차수)
//  저장 Sub: { id, planKey, round, agentId, text, nonce, status, skipped?, dispatchedAt, taskId, taskRev, failCode, cancelReason,
//    summary, files, cwd, branch, createdAt, endedAt }   status 저장값 = 'queued'(종결 전) | 'reported' | 'failed' | 'cancelled' | 'done'
//
//  PublicQuest (snapshot.quests·방송. 화면 dev7이 이 모양으로 그린다):
//    { id, roomId, title, text, status, blockedReason, blockedFrom, blockedInfo, round, planFirst,
//      participants: agentId[], queuePos: number|null (posted일 때 1부터),
//      holdsSlot: boolean (posted이면서 D-Z10으로 진행 슬롯을 쥔 것, D-U4. 대기 상한 10에 세지 않는다),
//      plan: { items: [{ key, title, text, assignee, deps: key[], changed: boolean, abandoned: boolean, depFailed: boolean }],
//              // abandoned = 지금 차수에서 cancel_sub abandon으로 접힘(D-Z19). retrySub가 풀고 뒤 depFailed를 미배정으로 되돌린다
//              approved: boolean, rev },
//      subs: [{ id, planKey, round, agentId, status, failCode, cancelReason, skipped, summary, files: string[], cwd, branch, taskId }],
//        // skipped:true = skipSub로 뺀 것(cancelReason 'removed'). 뒤 항목 의존 충족으로 본다(D-Z5)
//        // status ∈ SUB_STATUSES. queued/working/waiting은 deriveSub로 파생. 지난 차수 sub도 싣는다(round로 구분)
//      budgetLeft: { assign, plan, turns },
//      budget: { round, planItemsMax, extensions, used: { assign, plan, turns }, human, limits: { assign, plan, turns } },
//      alert: null|'blocked'|'reviewing', warnings: [{ kind:'memberOffline'|'memberPaused'|'memberWaiting', agentId, name }] (D-W1),
//      timeline: TimelineEntry[] (최근 100), result: { markdown, files:[{subId,path}] } | null,
//      suggestJobs: string[], suggestParticipants: agentId[], cancelReason: null|'user'|'roomDeleted',
//      rev, bodyRev, createdAt, updatedAt, endedAt }
//    blockedInfo 예: question → { question }, budget → { kind:'assign'|'plan'|'turns', used, limits }, repeatedFailure → { planKey, subId, count? } (D-U3),
//                    memberPaused/memberOffline → { paused: agentId[], offline: [{ id, why:'dismissed'|'crash'|'idle'|null }] } (D-Z8, dev6),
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
//  addQuestNote     { questId, text, requestId }        어느 상태에서도 상태·차수·예산 불변(AC20, AC20-07). rev 검사 없음.
//                   blocked(question)에서도 quest.note만 남긴다(답은 answerQuest로만, E22). done·cancelled 거부, failed는 받는다(D-Z11)
//  answerQuest      { questId, text, rev }              blocked(question) → blockedFrom
//  requestReplan    { questId, text, rev }              blocked(planApproval) → planning (글 필수)
//  reopenQuest      { questId, text, rev }              reviewing → planning, round+1 (글 필수)
//                   (requestReplan·reopenQuest: 게시판에 다른 planning이 있으면 posted로 대기열 맨 앞, 슬롯은 유지 D-Z10)
//  approvePlan      { questId, rev }                    blocked(planApproval) → in_progress, 이어서 남은 사유 재판정(D-Z20)
//  editPlanItem     { questId, rev, key, assignee?: agentId|null, remove?: true }   계획 반영 + DAG 재검사 + plan.edited
//                   (plan.items[].changed는 다음 quest_plan까지 누적 D-Z27)
//                   (빼기로 다른 항목 deps가 깨지면 planInvalid로 거부 D-Z16)
//  setQuestParticipants { questId, rev, add: agentId[], remove: agentId[] }   roster.changed, noAdventurer 해제
//  continueBudget   { questId, rev }                    blocked(budget) → blockedFrom, extensions+1
//  retrySub         { questId, rev, subId? , planKey? }             blocked(repeatedFailure) → blockedFrom, 실패 횟수 0, abandon 해제 +
//                                                       뒤 depFailed를 미배정으로(연쇄, plan.used 불변, D-Z19)
//  skipSub          { questId, rev, subId? , planKey? }             그 sub cancelled(removed) + skipped:true(뒤 항목 의존 충족 D-Z5) → blockedFrom.
//                                                       이미 reported인 항목은 거부(D-Z27)
//  nudgeBoard       { questId, rev }                    blocked(boardStalled) → blockedFrom, nudge 이벤트
//  editQuest        { questId, rev, text }              posted·planning + 배정 0건만, bodyRev+1
//  renameQuest      { questId, rev, title }             언제든(done·cancelled 포함, D-U5)
//  cancelQuest      { questId, rev }                    done·cancelled 제외(failed 포함 D-Z18) → cancelled(user). dequeue / cancelRunning
//  confirmQuest     { questId, rev }                    reviewing → done. reported sub만 done + grantXp (AC7)
//  retryQuest       { questId, rev, text? }             failed → planning, round+1. 계획 자리·진행 슬롯이 없으면 일반 대기
//  (postQuest의 loop: 1~LOOP_MAX 정수면 자동 반복 퀘스트. 게시판이 nextRound로 다음 차수를 연다. reopen·retry는 사용 횟수를 0으로)
//                                                       (holdsSlot 없음, D-Z26)
//  (모두 requestId를 실을 수 있다)
import { readFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { m } from '../public/i18n.js';
import { writeFileAtomic } from './safe-write.js';
import { validatePlan, diffPlan, newBudget, bumpPlanItems, budgetLimits, budgetLeft as calcLeft, budgetExhausted, assignCheck } from './quest-plan.js';
import type { PlanItem, PlanError, Budget, BudgetCounts, BudgetKind } from './quest-plan.js';
import type { BoardEvent } from './boards.js';

// ── 타입 (모양 설명은 위 머리 주석) ──
export type Msg = ReturnType<typeof m>;
export type StoredItem = PlanItem & { abandoned: boolean; depFailed: boolean };
export type Sub = {
  id: string; planKey: string; round: number; agentId: string | null; text: string; nonce: string | null; status: string; skipped?: boolean;
  dispatchedAt?: number | null; taskId?: string | null; taskRev?: number; failCode?: string | null; cancelReason: string | null;
  summary?: string; files?: string[]; cwd?: string | null; branch?: string | null; createdAt: number; endedAt: number | null;
};
export type BlockedInfo = Record<string, unknown>;
export type FailCount = { attempts: number; total: number };
export type TimelineEntry = { at: number; kind: string; by: string; [k: string]: unknown };
export type QuestResultFile = { subId: string; path: string };
export type Quest = {
  id: string; roomId: string; title: string; titleBy: 'human' | 'board' | null; text: string; bodyRev: number; status: string;
  blockedReason: string | null; blockedFrom: string | null; blockedInfo: BlockedInfo | null;
  round: number; planFirst: boolean; participants: string[];
  loop: QuestLoop | null; // 자동 반복: max = 게시판이 열 수 있는 차수 수, used = 연 수, boardRound = 지금 차수를 게시판이 열었음
  plan: { items: StoredItem[]; approved: boolean; rev: number; changed: string[] };
  planSaved: boolean; history: { at: number; rev: number; items: StoredItem[] }[];
  subs: Sub[]; budget: Budget; failures: Record<string, FailCount>; timeline: TimelineEntry[];
  result: { markdown: string; files: QuestResultFile[] } | null;
  suggestJobs: string[]; suggestParticipants: string[]; cancelReason: 'user' | 'roomDeleted' | null;
  slotHeld: boolean; queuedAt: number; planningAt: number | null; rev: number; createdAt: number; updatedAt: number; endedAt: number | null;
  postedTx?: Tx | null; // 열거하지 않는 속성(저장하지 않음)
};
// fresh = 랄프 모드: 차수마다 동료의 첫 하위 의뢰를 새 세션(/clear)에서 시작하고, 지난 차수 기록을 배정 글에 붙인다(index.js)
export type QuestLoop = { max: number; used: number; boardRound: boolean; fresh: boolean };
export type QuestEvent = {
  id: string; roomId: string; type: string; origin: 'human' | 'system'; questId: string; subId?: string; taskRev?: number;
  at: number; tries: number; data?: Record<string, unknown>;
};
export type Effect =
  | { t: 'enqueue'; agentId: string; questId: string; subId: string; nonce: string; text: string; requestId: string; fresh?: boolean }
  | { t: 'dequeue'; agentId: string; questId: string; subId: string }
  | { t: 'cancelRunning'; agentId: string; questId: string; subId: string; taskId: string | null }
  | { t: 'summon'; agentId: string; questId: string; questOnly: true }
  | { t: 'clearDismissed'; agentId: string }
  | { t: 'grantXp'; agentId: string; taskId: string }
  | { t: 'log'; icon: string; msg: Msg; extra: { roomId: string; questId: string } }
  | { t: 'broadcastQuest'; questId: string }
  | { t: 'broadcastQuestRemoved'; questId: string };
export type Result = {
  ok: boolean; error?: Msg | PlanError; questId?: string; quest?: Quest; rev?: number; duplicate?: boolean;
  subId?: string; existing?: boolean; budgetLeft?: BudgetCounts; depFailed?: string[]; round?: number; loopLeft?: number;
  events: QuestEvent[]; effects: Effect[];
};
type Ack = { ok: boolean; questId?: string; rev?: number };
type Tx = { events: QuestEvent[]; effects: Effect[]; touched: Set<string>; rooms: Set<string>; immediate: boolean };
export type QuestAgent = { id: string; name?: string | null; job?: string; status?: string | null; queuePaused?: unknown; dismissedByUser?: boolean };
export type World = {
  lobbyId: string;
  roomExists(roomId: string): boolean;
  roomName(roomId: string): string;
  roomMembers(roomId: string): string[] | null | undefined;
  boardReady(roomId: string): boolean;
  agent(id: string): QuestAgent | null | undefined;
};
type Timer = unknown; // 테스트는 가짜 타이머를 넣는다. 핸들 모양은 넣은 쪽만 안다
export type QuestStoreDeps = {
  dataDir?: string | null;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => Timer;
  clearTimeout?(t: Timer): void; // 메서드 모양: 전역 clearTimeout(좁은 인자)도 받는다
  log?: (msg: string) => void;
  settings?: () => { budget?: unknown } | null | undefined;
  world?: Partial<World>;
  deriveSub?: (sub: Sub, quest: Quest) => string | null | undefined;
  deriveBlocked?: (quest: Quest) => { reason: string; info?: BlockedInfo | null } | null;
  deriveWarnings?: (quest: Quest) => QuestWarning[];
};
export type QuestWarning = { kind: string; agentId?: string | null; name?: string | null }; // 카드 ❗ (D-W1)
export type QuestCommandMsg = Record<string, any>; // WS로 온 JSON(외부 입력)
// quest_update patch (board-api.js가 검증해서 만든다)
export type BoardPatch = {
  status?: string; result?: { markdown?: string; files?: QuestResultFile[] }; reason?: string; question?: string;
  suggestJobs?: string[]; suggestParticipants?: string[]; info?: Record<string, unknown>; note?: string; title?: string; error?: string;
};
export type SubTerminalPatch = {
  status?: string; failCode?: string; cancelReason?: string; summary?: unknown; files?: unknown; taskRev?: number; taskId?: string | null;
};

export const QUESTS_FILE = 'quests.json';
export const ARCHIVE_FILE = 'quests-archive.json';
export const DROPPED_FILE = 'quests.dropped.json'; // load에서 버린 퀘스트 원본을 덧붙여 보존(D-S2)
export const DROPPED_MAX = 500; // 오래된 것부터 버린다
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
export const LOOP_MAX = 20; // 자동 반복 최대 차수 상한
export const LOOP_DEFAULT = 5;
// 저장·WS 입력의 loop → QuestLoop | null. 숫자 하나(max)나 { max, used, boardRound }를 받는다
export function normalizeLoop(v: unknown): QuestLoop | null {
  const o = v != null && typeof v === 'object' ? v as Record<string, unknown> : { max: v };
  const max = Number(o.max);
  if (!Number.isInteger(max) || max < 1) return null;
  const used = Number.isInteger(o.used) && (o.used as number) > 0 ? o.used as number : 0;
  return { max: Math.min(max, LOOP_MAX), used, boardRound: o.boardRound === true, fresh: o.fresh === true };
}
export const PARTICIPANTS_MAX = 8;
export const PARTICIPANTS_MAX_LOBBY = 30;
export const RECEIPTS_MAX = 200;
export const EVENT_TEXT_MAX = 300; // 이벤트 data의 글 발췌(D-E1)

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
  textTooLong: 'qb.quests.err.textTooLong', titleTooLong: 'qb.quests.err.titleTooLong', full: 'qb.quests.err.full', badLoop: 'qb.quests.err.badLoop',
  participantsEmpty: 'qb.quests.err.participantsEmpty', participantsForeign: 'qb.quests.err.participantsForeign',
  participantsTooMany: 'qb.quests.err.participantsTooMany', notParticipant: 'qb.quests.err.notParticipant',
  planInvalid: 'qb.quests.err.planInvalid', notApproved: 'qb.quests.err.notApproved', bodyRev: 'qb.quests.err.bodyRev',
  budget: 'qb.quests.err.budget', started: 'qb.quests.err.started', notImplemented: 'qb.quests.err.notImplemented',
});

const OPEN_SUB = 'queued'; // 저장값: 아직 종결 전(working·waiting은 저장하지 않고 deriveSub로 파생)
const hex = (n = 4) => randomBytes(n).toString('hex');
const strLen = (s: string) => Array.from(s).length;
const clipText = (s: unknown, n: number) => (typeof s === 'string' ? (s.length > n ? s.slice(0, n) : s) : '');
const isClosed = (q: Quest) => TERMINAL_STATUSES.includes(q.status);
type ErrKey = keyof typeof ERR;
const fail = (key: ErrKey, p?: Record<string, unknown>): Result => ({ ok: false, error: m(ERR[key], p), events: [], effects: [] });
const toolFail = (code: string, extra?: Record<string, unknown>): Result => ({ ok: false, error: { code, ...extra }, events: [], effects: [] });
// 사람 행동에서 나온 이벤트 (D-Z12)
const HUMAN_EVENTS = new Set(['quest.note', 'quest.answer', 'plan.edited', 'plan.approved', 'plan.replan', 'sub.retry', 'sub.skipped',
  'budget.continued', 'nudge', 'roster.changed', 'quest.reopened', 'quest.retry', 'quest.edited']);

// ── 저장 파일 정규화 (D-S1): 빠진 필드는 기본값으로 채우고, id·roomId·status를 읽을 수 없으면 버린다(null) ──
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
// 저장 파일 JSON(외부 입력)을 읽는 도우미라 any로 돌려준다
const obj = (v: unknown): any => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
function normalizeBudget(raw: unknown, round: number): Budget {
  const b = obj(raw) || {};
  return {
    round: num(b.round, round), planItemsMax: num(b.planItemsMax), extensions: num(b.extensions),
    assign: { used: num(obj(b.assign)?.used) }, plan: { used: num(obj(b.plan)?.used) },
    turns: { used: num(obj(b.turns)?.used), human: num(obj(b.turns)?.human) },
  };
}
function normalizeItem(raw: unknown): StoredItem | null {
  const it = obj(raw);
  if (!it || typeof it.key !== 'string' || !it.key) return null;
  return { key: it.key, title: str(it.title), text: str(it.text), assignee: typeof it.assignee === 'string' ? it.assignee : null,
    deps: strs(it.deps), abandoned: !!it.abandoned, depFailed: !!it.depFailed };
}
const SUB_STORED = ['queued', 'reported', 'failed', 'cancelled', 'done'];
function normalizeSub(raw: unknown, round: number): Sub | null {
  const s = obj(raw);
  if (!s || typeof s.id !== 'string' || !s.id) return null;
  const out: Sub = { ...s, planKey: str(s.planKey), round: num(s.round, round), agentId: typeof s.agentId === 'string' ? s.agentId : null,
    text: str(s.text), nonce: typeof s.nonce === 'string' ? s.nonce : null, status: SUB_STORED.includes(s.status) ? s.status : 'failed',
    dispatchedAt: typeof s.dispatchedAt === 'number' ? s.dispatchedAt : null, taskId: typeof s.taskId === 'string' ? s.taskId : null,
    taskRev: num(s.taskRev), failCode: typeof s.failCode === 'string' ? s.failCode : null,
    cancelReason: typeof s.cancelReason === 'string' ? s.cancelReason : null, summary: str(s.summary), files: strs(s.files),
    cwd: typeof s.cwd === 'string' ? s.cwd : null, branch: typeof s.branch === 'string' ? s.branch : null,
    createdAt: num(s.createdAt), endedAt: typeof s.endedAt === 'number' ? s.endedAt : null };
  if (!SUB_STORED.includes(s.status)) out.failCode = out.failCode || 'lost'; // 모르는 상태는 lost 실패로 본다
  return out;
}
export function normalizeQuest(raw: unknown): Quest | null {
  const q = obj(raw);
  if (!q || typeof q.id !== 'string' || !q.id || typeof q.roomId !== 'string' || !q.roomId || !QUEST_STATUSES.includes(q.status)) return null;
  const round = Math.max(1, num(q.round, 1));
  const plan = obj(q.plan) || {};
  const items = (Array.isArray(plan.items) ? plan.items : []).map(normalizeItem).filter((x: StoredItem | null) => x !== null);
  const createdAt = num(q.createdAt);
  const out: Quest = {
    ...q,
    title: str(q.title), titleBy: q.titleBy === 'human' || q.titleBy === 'board' ? q.titleBy : null, text: str(q.text),
    bodyRev: num(q.bodyRev, 1), round, planFirst: q.planFirst !== false, participants: strs(q.participants), loop: normalizeLoop(q.loop),
    blockedReason: BLOCK_REASONS.includes(q.blockedReason) ? q.blockedReason : null,
    blockedFrom: typeof q.blockedFrom === 'string' && q.blockedFrom !== 'blocked' ? q.blockedFrom : null,
    blockedInfo: obj(q.blockedInfo),
    plan: { items, approved: !!plan.approved, rev: num(plan.rev), changed: strs(plan.changed) },
    planSaved: typeof q.planSaved === 'boolean' ? q.planSaved : items.length > 0,
    history: Array.isArray(q.history) ? q.history.filter(obj).slice(-HISTORY_MAX) : [],
    subs: (Array.isArray(q.subs) ? q.subs : []).map((s: unknown) => normalizeSub(s, round)).filter((x: Sub | null) => x !== null),
    budget: normalizeBudget(q.budget, round),
    failures: Object.fromEntries(Object.entries(obj(q.failures) || {}).filter(([, v]) => obj(v)).map(([k, v]: [string, any]) => [k, { attempts: num(v.attempts), total: num(v.total) }])),
    timeline: Array.isArray(q.timeline) ? q.timeline.filter(obj).slice(-TIMELINE_MAX) : [],
    result: obj(q.result) ? { markdown: str(q.result.markdown), files: (Array.isArray(q.result.files) ? q.result.files : []).filter((f: any) => obj(f) && typeof f.subId === 'string' && typeof f.path === 'string') } : null,
    suggestJobs: strs(q.suggestJobs), suggestParticipants: strs(q.suggestParticipants),
    cancelReason: q.cancelReason === 'user' || q.cancelReason === 'roomDeleted' ? q.cancelReason : null,
    slotHeld: !!q.slotHeld, queuedAt: num(q.queuedAt, createdAt), planningAt: typeof q.planningAt === 'number' ? q.planningAt : null,
    rev: num(q.rev), createdAt, updatedAt: num(q.updatedAt, createdAt), endedAt: typeof q.endedAt === 'number' ? q.endedAt : null,
  };
  // blocked인데 사유가 없으면 쓸 수 없는 상태 → 사람이 보도록 question으로 둔다
  if (out.status === 'blocked' && !out.blockedReason) { out.blockedReason = 'question'; out.blockedInfo = { question: '' }; }
  if (out.status === 'blocked' && !out.blockedFrom) out.blockedFrom = items.length ? 'in_progress' : 'planning';
  if (out.status !== 'blocked') { out.blockedReason = null; out.blockedFrom = null; out.blockedInfo = null; }
  if (TERMINAL_STATUSES.includes(out.status) && out.endedAt == null) out.endedAt = out.updatedAt;
  return out;
}

export type QuestStore = ReturnType<typeof createQuestStore>;
export type PublicQuest = ReturnType<typeof publicQuestOf>;
// publicQuest 반환 모양만 뽑기 위한 선언(실제 구현은 createQuestStore 안)
declare function publicQuestOf(q: Quest): {
  id: string; roomId: string; title: string; text: string; status: string;
  blockedReason: string | null; blockedFrom: string | null; blockedInfo: BlockedInfo | null;
  round: number; planFirst: boolean; participants: string[]; loop: { max: number; used: number; boardRound: boolean } | null; queuePos: number | null; holdsSlot: boolean;
  plan: { items: (PlanItem & { changed: boolean; abandoned: boolean; depFailed: boolean })[]; approved: boolean; rev: number };
  subs: { id: string; planKey: string; round: number; agentId: string | null; status: string; failCode: string | null; cancelReason: string | null;
    skipped: boolean; summary: string; files: string[]; cwd: string | null; branch: string | null; taskId: string | null }[];
  budgetLeft: BudgetCounts;
  budget: { round: number; planItemsMax: number; extensions: number; used: BudgetCounts; human: number; limits: BudgetCounts };
  alert: 'blocked' | 'reviewing' | null; warnings: QuestWarning[]; timeline: TimelineEntry[];
  result: { markdown: string; files: QuestResultFile[] } | null;
  suggestJobs: string[]; suggestParticipants: string[]; cancelReason: 'user' | 'roomDeleted' | null;
  rev: number; bodyRev: number; createdAt: number; updatedAt: number; endedAt: number | null;
};

export function createQuestStore(deps: QuestStoreDeps = {}) {
  const now = deps.now || Date.now;
  const setT: (fn: () => void, ms: number) => Timer = deps.setTimeout || setTimeout;
  const clearT = deps.clearTimeout || ((t: Timer) => clearTimeout(t as NodeJS.Timeout));
  const log = deps.log || (() => {});
  const file = deps.dataDir ? join(deps.dataDir, QUESTS_FILE) : null;
  const archiveFile = deps.dataDir ? join(deps.dataDir, ARCHIVE_FILE) : null;
  const cfg = () => deps.settings?.()?.budget;
  // world가 없으면 방 동료가 0명으로 보인다(참여자 검증·nonParticipants·suggestParticipants가 전부 빈다) → 한 번 경고
  if (!deps.world?.roomMembers) log('quests: deps.world.roomMembers가 없습니다. 방 동료가 0명으로 보입니다(index.js 연결 확인)');
  const worldOf = (ctx?: Partial<World> | null): World => ({ lobbyId: 'lobby', roomExists: () => true, roomName: (id: string) => id, roomMembers: () => [], agent: () => null,
    boardReady: () => true, ...(deps.world || {}), ...(ctx || {}) });

  type OutboxEvent = BoardEvent; // dev5 boards가 넣고 뺀다(모양은 boards.ts)
  let state: { version: number; quests: Quest[]; outbox: Record<string, OutboxEvent[]>; receipts: { key: string; ack: Ack }[] } = { version: 1, quests: [], outbox: {}, receipts: [] };
  const recentCmds = new Map<string, Ack>(); // `${questId}|${type}|${rev}` → ack (E22, 메모리만)
  let saveTimer: Timer = null;

  // ── 저장 ──
  function writeNow() {
    if (saveTimer) { clearT(saveTimer); saveTimer = null; }
    if (!file) return;
    try {
      mkdirSync(deps.dataDir as string, { recursive: true });
      writeFileAtomic(file, JSON.stringify(state));
    } catch (e) { log('quests save failed: ' + (e as Error).message); }
  }
  function schedule(immediate?: boolean) {
    if (immediate) return writeNow();
    if (saveTimer) return;
    saveTimer = setT(() => { saveTimer = null; writeNow(); }, SAVE_DEBOUNCE_MS);
  }
  function readJson(f: string | null, fallback: unknown): any {
    if (!f || !existsSync(f)) return fallback;
    try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) {
      log(`quests: ${f} 읽기 실패, .bad로 옮기고 빈 상태로 시작: ${(e as Error).message}`);
      try { renameSync(f, f + '.bad'); } catch { /* 무시 */ }
      return fallback;
    }
  }

  // ── 조회 도우미 ──
  const get = (id: unknown) => state.quests.find((q) => q.id === id) || null;
  const inRoom = (roomId: string) => state.quests.filter((q) => q.roomId === roomId);
  const findSub = (subId: unknown): { quest: Quest; sub: Sub } | null => {
    for (const quest of state.quests) { const sub = quest.subs.find((s) => s.id === subId); if (sub) return { quest, sub }; }
    return null;
  };
  // 진행 슬롯(D-Z9·D-Z21): planning·in_progress·blocked·reviewing + 슬롯을 쥐고 대기 중인 것(D-Z10). posted에서 막힌 것은 안 셈
  const holdsSlot = (q: Quest) => (RUNNING_STATUSES.includes(q.status) && !(q.status === 'blocked' && q.blockedFrom === 'posted')) || (q.status === 'posted' && q.slotHeld);
  const runningCount = (roomId: string) => inRoom(roomId).filter(holdsSlot).length;
  const planningCount = (roomId: string) => inRoom(roomId).filter((q) => q.status === 'planning').length;
  const waitingList = (roomId: string) => inRoom(roomId).filter((q) => q.status === 'posted')
    .sort((a, b) => (b.slotHeld ? 1 : 0) - (a.slotHeld ? 1 : 0) || a.queuedAt - b.queuedAt);
  const curSubs = (q: Quest) => q.subs.filter((s) => s.round === q.round);
  const started = (s: Sub) => s.status === OPEN_SUB && !!s.dispatchedAt;
  const unstarted = (s: Sub) => s.status === OPEN_SUB && !s.dispatchedAt;
  // 효과(enqueue·dequeue 등)를 내는 sub는 createSub가 만든 것이라 담당이 늘 있다. 담당 null은 skipSub 표시용 sub(cancelled)뿐
  const who = (s: Sub) => s.agentId as string;

  // ── 한 처리(트랜잭션) ──
  function begin(): Tx { return { events: [], effects: [], touched: new Set(), rooms: new Set(), immediate: false }; }
  function touchQ(tx: Tx, q: Quest, { bump = true } = {}) {
    if (bump) q.rev++;
    q.updatedAt = now();
    tx.touched.add(q.id); tx.rooms.add(q.roomId);
  }
  function event(tx: Tx, q: Quest, type: string, extra: { subId?: string; taskRev?: number; data?: Record<string, unknown> } = {}) {
    const ev: QuestEvent = { id: 'e_' + hex(4), roomId: q.roomId, type, origin: HUMAN_EVENTS.has(type) ? 'human' : 'system', questId: q.id, at: now(), tries: 0, ...extra };
    tx.events.push(ev);
  }
  function timeline(q: Quest, entry: { kind: string; by: string; [k: string]: unknown }) {
    q.timeline.push({ at: now(), ...entry });
    if (q.timeline.length > TIMELINE_MAX) q.timeline.splice(0, q.timeline.length - TIMELINE_MAX);
  }
  function logLine(tx: Tx, q: Quest, key: string, p: Record<string, unknown> = {}) {
    tx.effects.push({ t: 'log', icon: '📜', msg: m(key, { title: q.title || clipText(q.text, 40), ...p }), extra: { roomId: q.roomId, questId: q.id } });
  }
  function finish(tx: Tx, extra: Partial<Result> = {}): Result {
    for (const roomId of tx.rooms) promoteInto(tx, roomId);
    for (const id of tx.touched) tx.effects.push(get(id) ? { t: 'broadcastQuest', questId: id } : { t: 'broadcastQuestRemoved', questId: id });
    if (tx.touched.size || tx.immediate) schedule(tx.immediate);
    return { ok: true, ...extra, events: tx.events, effects: tx.effects };
  }

  // ── 상태 전이 도우미 ──
  function setStatus(tx: Tx, q: Quest, status: string) {
    if (status === 'planning') q.planningAt = now();
    q.status = status;
    if (TERMINAL_STATUSES.includes(status)) { q.endedAt = now(); tx.immediate = true; q.slotHeld = false; }
    timeline(q, { kind: 'status', by: 'system', status });
    touchQ(tx, q);
  }
  // planning으로 보낸다. 같은 게시판에 다른 planning이 있으면 posted 대기열 맨 앞, 슬롯 유지(D-Z10)
  //  fresh: 슬롯을 쥐지 않은 상태에서 다시 들어온다(retryQuest, D-Z26) → 계획 자리나 진행 슬롯이 없으면 일반 대기
  function toPlanning(tx: Tx, q: Quest, { fresh = false } = {}) {
    q.blockedReason = null; q.blockedFrom = null; q.blockedInfo = null;
    if (fresh && (planningCount(q.roomId) > 0 || runningCount(q.roomId) >= MAX_RUNNING)) {
      q.slotHeld = false; q.queuedAt = now();
      setStatus(tx, q, 'posted');
      return;
    }
    if (inRoom(q.roomId).some((x) => x !== q && x.status === 'planning')) {
      q.slotHeld = true; q.queuedAt = now();
      setStatus(tx, q, 'posted');
    } else {
      q.slotHeld = false;
      setStatus(tx, q, 'planning');
    }
  }
  function promoteInto(tx: Tx, roomId: string) {
    if (!worldOf().boardReady(roomId)) return; // D-C7: 게시판이 down·offline이면 올리지 않는다. 다시 출근하면 dev4가 promote(roomId)
    for (;;) {
      if (planningCount(roomId) > 0) return;
      const next = waitingList(roomId)[0];
      if (!next) return;
      if (!next.slotHeld && runningCount(roomId) >= MAX_RUNNING) return;
      const wasWaiting = next.postedTx !== tx; // 이번 처리에서 게시된 것은 quest.posted 하나로 충분
      next.slotHeld = false;
      setStatus(tx, next, 'planning');
      if (wasWaiting) event(tx, next, 'quest.promoted', { data: { title: next.title } });
    }
  }
  function block(tx: Tx, q: Quest, reason: string, info: BlockedInfo | null = null) {
    if (isClosed(q) || q.status === 'failed') return false;
    if (q.status === 'blocked') return false; // D-Z7: 사유는 하나, 지금 사유 유지
    q.blockedFrom = q.status; q.blockedReason = reason; q.blockedInfo = info;
    q.status = 'blocked';
    timeline(q, { kind: 'status', by: 'system', status: 'blocked', reason });
    touchQ(tx, q);
    logLine(tx, q, 'qb.quests.log.blocked');
    return true;
  }
  // 방 동료 중 참여자가 아닌 동료 (noAdventurer blockedInfo.nonParticipants, dev6 deriveBlocked와 같은 정의)
  const nonParticipantsOf = (q: Quest, w = worldOf()) => (w.roomMembers(q.roomId) || []).filter((id) => !q.participants.includes(id));
  const noAdvInfo = (q: Quest, extra: Record<string, unknown> = {}) => ({ ...extra, suggestJobs: [...q.suggestJobs], nonParticipants: nonParticipantsOf(q) });
  // 참여 0명 + 계획 저장됨 + 진행 중 sub 없음 → noAdventurer (D-Z1·D-C3)
  const noAdventurerNow = (q: Quest) => !q.participants.length && q.planSaved && !q.subs.some(started);
  // 해제 뒤 남은 사유 재판정 (D-Z7·D-Z20): 참여 0명 → 턴 예산 → dev6 파생(repeatedFailure·noAdventurer·memberPaused·memberOffline)
  //  배정·계획 예산은 상한을 넘는 시도에서만 막으므로(D-Z25, budgetBlock) 여기서는 턴만 본다
  function residual(q: Quest): { reason: string; info?: BlockedInfo | null } | null {
    if (noAdventurerNow(q)) return { reason: 'noAdventurer', info: noAdvInfo(q) };
    if (turnsExhausted(q)) return { reason: 'budget', info: budgetInfo(q, 'turns') };
    return deps.deriveBlocked?.(q) || null;
  }
  const turnsExhausted = (q: Quest) => budgetExhausted(q.budget, cfg()).includes('turns');
  function unblock(tx: Tx, q: Quest, reason: string) {
    if (q.status !== 'blocked' || q.blockedReason !== reason) return false;
    const next = residual(q);
    if (next && next.reason) {
      if (next.reason !== q.blockedReason || JSON.stringify(next.info ?? null) !== JSON.stringify(q.blockedInfo)) {
        q.blockedReason = next.reason; q.blockedInfo = next.info ?? null;
        timeline(q, { kind: 'status', by: 'system', status: 'blocked', reason: next.reason });
        touchQ(tx, q);
      }
      return next.reason !== reason;
    }
    const from = q.blockedFrom || 'in_progress';
    q.blockedReason = null; q.blockedFrom = null; q.blockedInfo = null;
    if (from === 'planning') toPlanning(tx, q);
    else setStatus(tx, q, from);
    return true;
  }
  function budgetInfo(q: Quest, kind: BudgetKind) {
    const limits = budgetLimits(q.budget, cfg());
    return { kind, used: { assign: q.budget.assign.used, plan: q.budget.plan.used, turns: q.budget.turns.used }, limits };
  }
  // 턴 예산: 증가 직후 used ≥ 상한이면 blocked(budget) (D-Z4). 배정·계획은 budgetBlock(D-Z25)
  function checkTurns(tx: Tx, q: Quest) {
    if (turnsExhausted(q)) block(tx, q, 'budget', budgetInfo(q, 'turns'));
  }
  // byBoard: 자동 반복으로 게시판이 연 차수(사용 횟수+1, 승인 생략). 아니면 사람이 연 차수(사용 횟수 0으로)
  function newRound(tx: Tx, q: Quest, { byBoard = false } = {}) {
    for (const s of curSubs(q)) if (unstarted(s)) cancelSubRec(tx, q, s, 'removed');
    if (q.loop) q.loop = { ...q.loop, used: byBoard ? q.loop.used + 1 : 0, boardRound: byBoard };
    q.round++;
    q.budget = newBudget(q.round);
    q.failures = {};
    q.result = null;
    q.plan.approved = false;
    for (const it of q.plan.items) { it.abandoned = false; it.depFailed = false; }
  }
  function cancelSubRec(tx: Tx, q: Quest, s: Sub, reason: string, { dequeue = true } = {}) {
    if (s.status !== OPEN_SUB) return;
    if (dequeue && !s.dispatchedAt) tx.effects.push({ t: 'dequeue', agentId: who(s), questId: q.id, subId: s.id });
    s.status = 'cancelled'; s.cancelReason = reason; s.endedAt = now();
  }
  // abandon 연쇄 (D-Z19): key에 (간접) 의존하는 지금 차수 항목을 depFailed로
  function cascadeDepFailed(tx: Tx, q: Quest, key: string) {
    const out: string[] = [];
    const walk = (k: string) => {
      for (const it of q.plan.items) {
        if (it.depFailed || !it.deps.includes(k)) continue;
        it.depFailed = true; out.push(it.key);
        for (const s of curSubs(q)) if (s.planKey === it.key && s.status === OPEN_SUB) cancelSubRec(tx, q, s, 'depFailed');
        event(tx, q, 'sub.cancelled', { data: { planKey: it.key, reason: 'depFailed' } });
        walk(it.key);
      }
    };
    walk(key);
    return out;
  }
  function restoreDepFailed(q: Quest, key: string) {
    const walk = (k: string) => {
      for (const it of q.plan.items) {
        if (!it.depFailed || !it.deps.includes(k)) continue;
        it.depFailed = false; walk(it.key);
      }
    };
    walk(key);
  }
  function addParticipants(tx: Tx, q: Quest, ids: string[]) {
    const added = ids.filter((id) => !q.participants.includes(id));
    if (!added.length) return [];
    q.participants.push(...added);
    timeline(q, { kind: 'participants', by: 'human', add: added });
    touchQ(tx, q);
    if (q.status === 'blocked' && q.blockedReason === 'noAdventurer') unblock(tx, q, 'noAdventurer'); // byBoard도 add로는 풀린다(D-Z3)
    return added;
  }
  function removeParticipants(tx: Tx, q: Quest, ids: string[], reason: string) {
    const removed = ids.filter((id) => q.participants.includes(id));
    if (!removed.length) return [];
    q.participants = q.participants.filter((id) => !removed.includes(id));
    for (const s of q.subs) if (s.agentId !== null && removed.includes(s.agentId) && unstarted(s)) {
      cancelSubRec(tx, q, s, reason);
      if (reason !== 'removed') event(tx, q, 'sub.cancelled', { subId: s.id, data: { planKey: s.planKey, reason } });
    }
    timeline(q, { kind: 'participants', by: 'human', remove: removed });
    touchQ(tx, q);
    // 참여 0명 + 진행 중 sub 없음 → noAdventurer (E1·E27). 진행 중 sub가 있으면 끝난 뒤 dev6이 판정
    if (['in_progress', 'planning'].includes(q.status) && noAdventurerNow(q)) {
      block(tx, q, 'noAdventurer', noAdvInfo(q));
    }
    return removed;
  }
  function validateParticipants(list: unknown, roomId: string, w: World, { allowEmpty }: { allowEmpty: boolean }):
    { error: ErrKey; p?: Record<string, unknown>; list?: undefined } | { list: string[]; error?: undefined; p?: undefined } {
    if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) return { error: 'invalid' };
    const uniq = [...new Set(list)];
    const members = w.roomMembers(roomId) || [];
    if (uniq.some((id) => !members.includes(id))) return { error: 'participantsForeign' };
    const max = roomId === w.lobbyId ? PARTICIPANTS_MAX_LOBBY : PARTICIPANTS_MAX;
    if (uniq.length > max) return { error: 'participantsTooMany', p: { max } };
    if (!uniq.length && members.length && !allowEmpty) return { error: 'participantsEmpty' };
    return { list: uniq };
  }

  // ── 공개 모양 ──
  function publicQuest(q: Quest): PublicQuest;
  function publicQuest(q: Quest | null | undefined): PublicQuest | null;
  function publicQuest(q: Quest | null | undefined): PublicQuest | null {
    if (!q) return null;
    const left = calcLeft(q.budget, cfg());
    const limits = budgetLimits(q.budget, cfg());
    const wl = q.status === 'posted' ? waitingList(q.roomId) : [];
    // deriveSub는 저장값 위의 파생 상태: queued의 working·waiting, 그리고 다시 열려 도는 reported의 working·waiting(5.3).
    // null이면 저장값(queued는 dispatchedAt로 queued/working)
    const subStatus = (s: Sub) => deps.deriveSub?.(s, q) ?? (s.status === OPEN_SUB ? (s.dispatchedAt ? 'working' : 'queued') : s.status);
    return {
      id: q.id, roomId: q.roomId, title: q.title, text: q.text, status: q.status,
      blockedReason: q.blockedReason, blockedFrom: q.blockedFrom, blockedInfo: q.blockedInfo,
      round: q.round, planFirst: q.planFirst, participants: [...q.participants], loop: q.loop ? { ...q.loop } : null,
      queuePos: q.status === 'posted' ? wl.indexOf(q) + 1 : null,
      holdsSlot: q.status === 'posted' && !!q.slotHeld, // D-U4: D-Z10으로 슬롯을 쥔 대기. 화면의 "대기 꽉 참"은 이것을 빼고 센다
      plan: { items: q.plan.items.map((it) => ({ key: it.key, title: it.title, text: it.text, assignee: it.assignee, deps: [...it.deps],
        changed: q.plan.changed.includes(it.key), abandoned: !!it.abandoned, depFailed: !!it.depFailed })), approved: q.plan.approved, rev: q.plan.rev },
      subs: q.subs.map((s) => ({ id: s.id, planKey: s.planKey, round: s.round, agentId: s.agentId, status: subStatus(s), failCode: s.failCode ?? null,
        cancelReason: s.cancelReason ?? null, skipped: !!s.skipped, summary: s.summary ?? '', files: [...(s.files || [])], cwd: s.cwd ?? null,
        branch: s.branch ?? null, taskId: s.taskId ?? null })),
      budgetLeft: left,
      budget: { round: q.budget.round, planItemsMax: q.budget.planItemsMax, extensions: q.budget.extensions,
        used: { assign: q.budget.assign.used, plan: q.budget.plan.used, turns: q.budget.turns.used }, human: q.budget.turns.human, limits },
      alert: q.status === 'blocked' ? 'blocked' : q.status === 'reviewing' ? 'reviewing' : null,
      warnings: isClosed(q) ? [] : (deps.deriveWarnings?.(q) || []),
      timeline: q.timeline.slice(-TIMELINE_MAX), result: q.result ? { markdown: q.result.markdown, files: [...q.result.files] } : null,
      suggestJobs: [...q.suggestJobs], suggestParticipants: [...q.suggestParticipants], cancelReason: q.cancelReason,
      rev: q.rev, bodyRev: q.bodyRev, createdAt: q.createdAt, updatedAt: q.updatedAt, endedAt: q.endedAt,
    };
  }
  function publicList() {
    const out: Quest[] = [];
    const rooms = [...new Set(state.quests.map((q) => q.roomId))];
    for (const roomId of rooms) {
      const list = inRoom(roomId);
      out.push(...list.filter((q) => !isClosed(q)));
      out.push(...list.filter(isClosed).sort((a, b) => (b.endedAt as number) - (a.endedAt as number)).slice(0, PUBLIC_ENDED_PER_ROOM));
    }
    return out.map((q) => publicQuest(q));
  }

  // 버린 원본 보존 (D-S2): { version, dropped: [{ at, raw }] }에 덧붙인다. 파일이 깨져 있으면 새로 시작한다
  function keepDropped(list: unknown[]) {
    if (!deps.dataDir) return;
    const f = join(deps.dataDir, DROPPED_FILE);
    let prev: unknown[] = [];
    try { const d = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; if (Array.isArray(d?.dropped)) prev = d.dropped; } catch { /* 새로 시작 */ }
    const all = [...prev, ...list.map((raw) => ({ at: now(), raw }))].slice(-DROPPED_MAX);
    try { mkdirSync(deps.dataDir, { recursive: true }); writeFileAtomic(f, JSON.stringify({ version: 1, dropped: all })); } catch (e) { log('quests: 버린 원본 보존 실패: ' + (e as Error).message); }
  }
  // ── 아카이브 (11.11) ──
  function readArchive() {
    const arc = readJson(archiveFile, null);
    const quests: Quest[] = Array.isArray(arc?.quests) ? arc.quests.filter((x: any) => x && typeof x === 'object' && typeof x.roomId === 'string') : [];
    return { version: 1, quests };
  }
  function archive() {
    const t = now();
    const moved: Quest[] = [];
    for (const roomId of [...new Set(state.quests.map((q) => q.roomId))]) {
      const ended = inRoom(roomId).filter(isClosed).sort((a, b) => (b.endedAt as number) - (a.endedAt as number));
      ended.forEach((q, i) => { if (i >= RECENT_ENDED_PER_ROOM || t - (q.endedAt as number) >= ARCHIVE_AFTER_MS) moved.push(q); });
    }
    if (!moved.length) return [];
    const arc = readArchive();
    arc.quests.push(...moved);
    for (const roomId of new Set(moved.map((q) => q.roomId))) {
      const list = arc.quests.filter((q) => q.roomId === roomId).sort((a, b) => (b.endedAt as number) - (a.endedAt as number));
      const drop = new Set(list.slice(ARCHIVE_PER_ROOM));
      if (drop.size) arc.quests = arc.quests.filter((q) => !drop.has(q));
    }
    const ids = new Set(moved.map((q) => q.id));
    state.quests = state.quests.filter((q) => !ids.has(q.id));
    if (archiveFile) {
      try { mkdirSync(deps.dataDir as string, { recursive: true }); writeFileAtomic(archiveFile, JSON.stringify(arc)); } catch (e) { log('quests archive failed: ' + (e as Error).message); }
    }
    writeNow();
    return [...ids];
  }

  // ── 명령 공통 ──
  function receipt(key: string) { return state.receipts.find((r) => r.key === key); }
  function remember(key: string, ack: Ack) {
    state.receipts.push({ key, ack });
    if (state.receipts.length > RECEIPTS_MAX) state.receipts.splice(0, state.receipts.length - RECEIPTS_MAX);
  }
  const ackOf = (r: Result, q: Quest | null | undefined): Ack => ({ ok: r.ok, questId: q?.id, rev: q?.rev });

  type Cmd = (msg: QuestCommandMsg, w: World, q: Quest) => Result;
  const COMMANDS: Record<string, Cmd> = {
    postQuest(msg, w) {
      const roomId = msg.roomId;
      if (typeof roomId !== 'string' || !w.roomExists(roomId)) return fail('roomGone');
      const text = typeof msg.text === 'string' ? msg.text.trim() : '';
      if (!text) return fail('textRequired');
      if (text.length > TEXT_MAX) return fail('textTooLong', { max: TEXT_MAX });
      const title = typeof msg.title === 'string' ? msg.title.trim() : '';
      if (strLen(title) > TITLE_MAX) return fail('titleTooLong', { max: TITLE_MAX });
      const v = validateParticipants(msg.participants ?? [], roomId, w, { allowEmpty: false });
      if (v.error) return fail(v.error, v.p);
      const loop0 = msg.loop == null || msg.loop === false ? null : normalizeLoop(msg.loop);
      const loop = loop0 && { ...loop0, used: 0, boardRound: false }; // 게시 입력은 max·fresh만 받는다
      if (msg.loop != null && msg.loop !== false && !loop) return fail('badLoop', { max: LOOP_MAX });
      if (waitingList(roomId).filter((q) => !q.slotHeld).length >= MAX_WAITING) return fail('full', { running: MAX_RUNNING, waiting: MAX_WAITING });
      const tx = begin();
      const t = now();
      const q: Quest = {
        id: 'q_' + hex(4), roomId, title, titleBy: title ? 'human' : null, text, bodyRev: 1, status: 'posted',
        blockedReason: null, blockedFrom: null, blockedInfo: null, round: 1, planFirst: msg.planFirst !== false,
        participants: v.list, loop, plan: { items: [], approved: false, rev: 0, changed: [] }, planSaved: false, history: [],
        subs: [], budget: newBudget(1), failures: {}, timeline: [], result: null, suggestJobs: [], suggestParticipants: [],
        cancelReason: null, slotHeld: false, queuedAt: t, planningAt: null, rev: 0, createdAt: t, updatedAt: t, endedAt: null,
      };
      Object.defineProperty(q, 'postedTx', { value: tx, writable: true, enumerable: false });
      state.quests.push(q);
      timeline(q, { kind: 'posted', by: 'human' });
      touchQ(tx, q);
      event(tx, q, 'quest.posted', { data: { title: q.title, text: clipText(q.text, EVENT_TEXT_MAX) } });
      for (const id of v.list) if (w.agent(id)?.dismissedByUser) tx.effects.push({ t: 'clearDismissed', agentId: id });
      logLine(tx, q, 'qb.quests.log.posted');
      const r = finish(tx, { questId: q.id });
      q.postedTx = null;
      return { ...r, rev: q.rev };
    },
    addQuestNote(msg, w, q) {
      if (isClosed(q)) return fail('badState');
      const text = typeof msg.text === 'string' ? msg.text.trim() : '';
      if (!text) return fail('textRequired');
      if (text.length > TEXT_MAX) return fail('textTooLong', { max: TEXT_MAX });
      const tx = begin();
      timeline(q, { kind: 'note', by: 'human', text });
      touchQ(tx, q, { bump: false });
      event(tx, q, 'quest.note', { data: { text: clipText(text, EVENT_TEXT_MAX) } });
      return finish(tx);
    },
    answerQuest(msg, w, q) {
      if (q.status !== 'blocked' || q.blockedReason !== 'question') return fail('badState');
      const text = needText(msg); if (!text) return fail('textRequired');
      const tx = begin();
      timeline(q, { kind: 'answer', by: 'human', text });
      event(tx, q, 'quest.answer', { data: { text: clipText(text, EVENT_TEXT_MAX) } });
      unblock(tx, q, 'question');
      return finish(tx);
    },
    requestReplan(msg, w, q) {
      if (q.status !== 'blocked' || q.blockedReason !== 'planApproval') return fail('badState');
      const text = needText(msg); if (!text) return fail('textRequired');
      const tx = begin();
      q.plan.approved = false;
      timeline(q, { kind: 'note', by: 'human', text });
      event(tx, q, 'plan.replan', { data: { text: clipText(text, EVENT_TEXT_MAX) } });
      toPlanning(tx, q);
      return finish(tx);
    },
    reopenQuest(msg, w, q) {
      if (q.status !== 'reviewing') return fail('badState');
      const text = needText(msg); if (!text) return fail('textRequired');
      const tx = begin();
      newRound(tx, q);
      timeline(q, { kind: 'note', by: 'human', text, round: q.round });
      event(tx, q, 'quest.reopened', { data: { text: clipText(text, EVENT_TEXT_MAX) } });
      toPlanning(tx, q);
      return finish(tx);
    },
    approvePlan(msg, w, q) {
      if (q.status !== 'blocked' || q.blockedReason !== 'planApproval') return fail('badState');
      const tx = begin();
      q.plan.approved = true;
      q.blockedReason = null; q.blockedFrom = null; q.blockedInfo = null;
      timeline(q, { kind: 'plan', by: 'human', approved: true });
      event(tx, q, 'plan.approved', { data: { rev: q.plan.rev } });
      setStatus(tx, q, 'in_progress');
      const left = residual(q); // D-Z20: 승인 뒤에도 남은 사유(참여 0명·턴 예산·파생) 재판정
      if (left?.reason) block(tx, q, left.reason, left.info ?? null);
      return finish(tx);
    },
    editPlanItem(msg, w, q) {
      if (isClosed(q) || q.status === 'failed' || !q.planSaved) return fail('badState');
      const it = q.plan.items.find((x) => x.key === msg.key);
      if (!it) return fail('invalid');
      if (curSubs(q).some((s) => s.planKey === it.key && s.status !== 'failed' && s.status !== 'cancelled')) return fail('started');
      let items: StoredItem[];
      if (msg.remove) {
        items = q.plan.items.filter((x) => x !== it);
        if (!items.length) return fail('planInvalid', { reason: 'planEmpty' });
      } else if ('assignee' in msg) {
        if (msg.assignee !== null && !q.participants.includes(msg.assignee)) return fail('notParticipant');
        items = q.plan.items.map((x) => (x === it ? { ...x, assignee: msg.assignee } : x));
      } else return fail('invalid');
      const v = validatePlan(items.map(({ key, title, text, assignee, deps }) => ({ key, title, text, assignee, deps })), { participants: q.participants });
      if (!v.ok) return fail('planInvalid', { reason: v.error.code });
      const tx = begin();
      const keep = new Map(q.plan.items.map((x) => [x.key, x]));
      pushHistory(q);
      q.plan.changed = [...new Set([...q.plan.changed, ...diffPlan(q.plan.items, v.items)])].filter((k) => v.items.some((x) => x.key === k)); // D-Z27: 다음 quest_plan까지 누적
      q.plan.items = v.items.map((x) => ({ ...x, abandoned: !!keep.get(x.key)?.abandoned, depFailed: !!keep.get(x.key)?.depFailed }));
      q.plan.rev++;
      q.budget = bumpPlanItems(q.budget, q.plan.items.length);
      timeline(q, { kind: 'edit', by: 'human', key: it.key, remove: !!msg.remove, assignee: msg.remove ? undefined : msg.assignee });
      touchQ(tx, q);
      event(tx, q, 'plan.edited', { data: msg.remove ? { key: it.key, change: 'remove' } : { key: it.key, change: 'assignee', assignee: msg.assignee } });
      return finish(tx);
    },
    setQuestParticipants(msg, w, q) {
      if (isClosed(q)) return fail('badState');
      const add: unknown = msg.add ?? []; const remove: unknown = msg.remove ?? [];
      if (!Array.isArray(add) || !Array.isArray(remove)) return fail('invalid');
      const members = w.roomMembers(q.roomId) || [];
      if (add.some((id) => typeof id !== 'string' || !members.includes(id))) return fail('participantsForeign');
      const max = q.roomId === w.lobbyId ? PARTICIPANTS_MAX_LOBBY : PARTICIPANTS_MAX;
      const after = new Set([...q.participants.filter((id) => !remove.includes(id)), ...add]);
      if (after.size > max) return fail('participantsTooMany', { max });
      const tx = begin();
      const removed = removeParticipants(tx, q, remove.filter((id) => !add.includes(id)), 'removed');
      const added = addParticipants(tx, q, add);
      if (added.length || removed.length) event(tx, q, 'roster.changed', { data: { add: added, remove: removed } });
      return finish(tx);
    },
    continueBudget(msg, w, q) {
      if (q.status !== 'blocked' || q.blockedReason !== 'budget') return fail('badState');
      const tx = begin();
      q.budget = { ...q.budget, extensions: q.budget.extensions + 1 };
      timeline(q, { kind: 'budget', by: 'human', extensions: q.budget.extensions, turns: q.budget.turns.used });
      touchQ(tx, q);
      event(tx, q, 'budget.continued');
      unblock(tx, q, 'budget');
      return finish(tx);
    },
    retrySub(msg, w, q) {
      const key = keyOf(q, msg); if (!key) return fail('invalid');
      const blockedHere = q.status === 'blocked' && q.blockedReason === 'repeatedFailure';
      const it = q.plan.items.find((x) => x.key === key);
      if (!blockedHere && !it?.abandoned) return fail('badState');
      const tx = begin();
      q.failures[key] = { attempts: 0, total: 0 };
      if (it?.abandoned) { it.abandoned = false; restoreDepFailed(q, key); }
      timeline(q, { kind: 'status', by: 'human', retry: key });
      touchQ(tx, q);
      event(tx, q, 'sub.retry', { data: { planKey: key } });
      if (blockedHere) unblock(tx, q, 'repeatedFailure');
      return finish(tx);
    },
    skipSub(msg, w, q) {
      const key = keyOf(q, msg); if (!key) return fail('invalid');
      if (isClosed(q)) return fail('badState');
      const subs = curSubs(q).filter((s) => s.planKey === key);
      if (subs.some(started)) return fail('started');
      if (subs.some((s) => s.status === 'reported' || s.status === 'done')) return fail('badState'); // D-Z27
      const tx = begin();
      let last = subs[subs.length - 1];
      for (const s of subs) if (s.status === OPEN_SUB) cancelSubRec(tx, q, s, 'removed');
      if (!last) { // sub 없이 접는 경우: 표시용 sub를 남겨 의존 충족 판정에 쓴다(D-Z5)
        last = { id: 's_' + hex(4), planKey: key, round: q.round, agentId: null, text: '', nonce: null, status: 'cancelled', cancelReason: 'removed', createdAt: now(), endedAt: now() };
        q.subs.push(last);
      } else if (last.status === 'failed') { last.status = 'cancelled'; last.cancelReason = 'removed'; }
      last.skipped = true;
      timeline(q, { kind: 'status', by: 'human', skip: key });
      touchQ(tx, q);
      event(tx, q, 'sub.skipped', { subId: last.id, data: { planKey: key } });
      if (q.status === 'blocked' && q.blockedReason === 'repeatedFailure' && q.blockedInfo?.planKey === key) unblock(tx, q, 'repeatedFailure');
      return finish(tx);
    },
    nudgeBoard(msg, w, q) {
      if (q.status !== 'blocked' || q.blockedReason !== 'boardStalled') return fail('badState');
      const tx = begin();
      event(tx, q, 'nudge');
      unblock(tx, q, 'boardStalled');
      return finish(tx);
    },
    editQuest(msg, w, q) {
      if (!['posted', 'planning'].includes(q.status) || q.subs.length) return fail('badState');
      const text = needText(msg); if (!text) return fail('textRequired');
      if (text.length > TEXT_MAX) return fail('textTooLong', { max: TEXT_MAX });
      const tx = begin();
      q.text = text; q.bodyRev++;
      timeline(q, { kind: 'edit', by: 'human' });
      touchQ(tx, q);
      event(tx, q, 'quest.edited', { data: { text: clipText(q.text, EVENT_TEXT_MAX) } });
      return finish(tx);
    },
    renameQuest(msg, w, q) { // D-U5: 모든 상태(done·cancelled 포함)
      const title = typeof msg.title === 'string' ? msg.title.trim() : '';
      if (strLen(title) > TITLE_MAX) return fail('titleTooLong', { max: TITLE_MAX });
      const tx = begin();
      q.title = title; q.titleBy = title ? 'human' : null;
      timeline(q, { kind: 'title', by: 'human', title });
      touchQ(tx, q);
      return finish(tx);
    },
    cancelQuest(msg, w, q) {
      if (isClosed(q)) return fail('badState');
      const tx = begin();
      for (const s of q.subs) {
        if (s.status !== OPEN_SUB) continue;
        if (s.dispatchedAt) tx.effects.push({ t: 'cancelRunning', agentId: who(s), questId: q.id, subId: s.id, taskId: s.taskId ?? null });
        cancelSubRec(tx, q, s, 'quest');
      }
      q.cancelReason = 'user';
      q.blockedReason = null; q.blockedFrom = null; q.blockedInfo = null;
      setStatus(tx, q, 'cancelled');
      logLine(tx, q, 'qb.quests.log.cancelled');
      return finish(tx);
    },
    confirmQuest(msg, w, q) {
      if (q.status !== 'reviewing') return fail('badState');
      const tx = begin();
      for (const s of q.subs) if (s.status === 'reported') {
        s.status = 'done';
        if (s.taskId) tx.effects.push({ t: 'grantXp', agentId: who(s), taskId: s.taskId });
      }
      setStatus(tx, q, 'done');
      logLine(tx, q, 'qb.quests.log.done');
      return finish(tx);
    },
    retryQuest(msg, w, q) {
      if (q.status !== 'failed') return fail('badState');
      const text = typeof msg.text === 'string' ? msg.text.trim() : '';
      const tx = begin();
      newRound(tx, q);
      if (text) timeline(q, { kind: 'note', by: 'human', text, round: q.round });
      event(tx, q, 'quest.retry', { data: { text: clipText(text, EVENT_TEXT_MAX) } });
      toPlanning(tx, q, { fresh: true });
      return finish(tx);
    },
  };
  const needText = (msg: QuestCommandMsg): string => (typeof msg.text === 'string' ? msg.text.trim() : '');
  const keyOf = (q: Quest, msg: QuestCommandMsg): string | null => {
    if (typeof msg.planKey === 'string') return msg.planKey;
    const s = q.subs.find((x) => x.id === msg.subId);
    return s && s.round === q.round ? s.planKey : null;
  };
  function pushHistory(q: Quest) {
    if (!q.planSaved) return;
    q.history.push({ at: now(), rev: q.plan.rev, items: structuredClone(q.plan.items) });
    if (q.history.length > HISTORY_MAX) q.history.splice(0, q.history.length - HISTORY_MAX);
  }

  function command(type: string, msg: QuestCommandMsg = {}, ctx?: Partial<World> | null): Result {
    if (!QUEST_COMMANDS.includes(type) || !msg || typeof msg !== 'object') return fail('invalid');
    const w = worldOf(ctx);
    const requestId = typeof msg.requestId === 'string' && msg.requestId ? msg.requestId.slice(0, 100) : null;
    const rkey = requestId && (type === 'postQuest' ? `post|${msg.roomId}|${requestId}` : `${type}|${requestId}`);
    if (rkey) { const r = receipt(rkey); if (r) return { ...r.ack, duplicate: true, events: [], effects: [] }; }
    if (type === 'postQuest') {
      const r = COMMANDS.postQuest(msg, w, null!); // postQuest는 퀘스트 없이 부른다
      if (r.ok && rkey) remember(rkey, ackOf(r, get(r.questId)));
      return r;
    }
    const q = get(msg.questId);
    if (!q) return fail('notFound');
    if (type !== 'cancelQuest' && type !== 'renameQuest' && !w.roomExists(q.roomId)) return fail('roomGone');
    const ckey = `${q.id}|${type}|${msg.rev}`;
    if (type !== 'addQuestNote') {
      const dup = recentCmds.get(ckey);
      if (dup) return { ...dup, duplicate: true, events: [], effects: [] };
      if (msg.rev !== q.rev) return fail('staleRev');
    }
    const r = COMMANDS[type](msg, w, q);
    if (r.ok) {
      const ack = ackOf(r, q);
      if (type !== 'addQuestNote') {
        recentCmds.set(ckey, ack);
        if (recentCmds.size > RECEIPTS_MAX) recentCmds.delete(recentCmds.keys().next().value!);
      }
      if (rkey) remember(rkey, ack);
      return { ...r, questId: q.id, rev: q.rev };
    }
    return r;
  }

  // ── 게시판 도구 (dev3) ──
  const PLAN_STATES = (q: Quest) => q.status === 'planning' || (q.status === 'blocked' && q.blockedReason !== null && ['question', 'planApproval', 'noAdventurer'].includes(q.blockedReason));
  function toolQuest(questId: string, rev?: number): { q: Quest; err?: undefined } | { q?: undefined; err: Result } {
    const q = get(questId);
    if (!q) return { err: toolFail('noSuchQuest') };
    if (isClosed(q)) return { err: toolFail('questClosed') };
    if (rev !== undefined && rev !== q.rev) return { err: toolFail('staleRev', { rev: q.rev }) };
    return { q };
  }
  // items는 board-api가 validatePlan으로 한 번 거른 값이지만 여기서도 다시 검증한다
  function applyPlan(questId: string, items: unknown, { rev, humanTurn }: { rev?: number; humanTurn?: boolean } = {}) {
    const { q, err } = toolQuest(questId, rev); if (err) return err;
    if (!PLAN_STATES(q)) return toolFail('badState', { status: q.status });
    const v = validatePlan(items, { participants: q.participants });
    if (!v.ok) return { ok: false, error: v.error, events: [], effects: [] };
    const tx = begin();
    pushHistory(q);
    q.plan.changed = diffPlan(q.planSaved ? q.plan.items : null, v.items);
    q.plan.items = v.items.map((x) => ({ ...x, abandoned: false, depFailed: false }));
    q.plan.rev++;
    const autoApprove = !!q.loop?.boardRound; // 자동 반복으로 게시판이 연 차수: 첫 차수만 사람이 승인한다
    q.plan.approved = !q.planFirst || autoApprove;
    q.planSaved = true;
    q.budget = bumpPlanItems(q.budget, q.plan.items.length);
    if (!humanTurn) q.budget = { ...q.budget, plan: { used: q.budget.plan.used + 1 } };
    timeline(q, { kind: 'plan', by: 'board', items: q.plan.items.length });
    logLine(tx, q, 'qb.quests.log.plan', { n: q.plan.items.length });
    // 지금 blocked면(question·planApproval·noAdventurer) 그 카드를 닫고 다시 판정한다
    if (q.status === 'blocked') { q.blockedReason = null; q.blockedInfo = null; q.status = q.blockedFrom || 'planning'; q.blockedFrom = null; }
    if (q.status !== 'planning') q.status = 'planning';
    touchQ(tx, q);
    if (!q.participants.length) {
      block(tx, q, 'noAdventurer', noAdvInfo(q)); // D-Z1
      q.blockedFrom = 'planning';
    } else if (q.planFirst && !autoApprove) {
      block(tx, q, 'planApproval', { items: q.plan.items.length });
      q.blockedFrom = 'planning';
    } else {
      setStatus(tx, q, 'in_progress');
    }
    return finish(tx, { budgetLeft: calcLeft(q.budget, cfg()) });
  }
  function createSub(questId: string, { planKey, agentId, text, rev }: { planKey?: string; agentId?: string | null; text?: unknown; rev?: number } = {}, ctx?: Partial<World> | null) {
    const { q, err } = toolQuest(questId, rev); if (err) return err;
    const it = q.plan.items.find((x) => x.key === planKey);
    if (it && (it.abandoned || it.depFailed)) return toolFail('itemAbandoned', { key: planKey });
    // D-Z22: 담당이 계획과 다르면(참여 동료) 계획 담당을 새 담당으로 바꾼다. 판정은 바꾼 모양으로 한다
    const reassign = it && agentId != null && it.assignee !== agentId && q.participants.includes(agentId);
    const view = reassign ? { ...q, plan: { ...q.plan, items: q.plan.items.map((x) => (x === it ? { ...x, assignee: agentId } : x)) } } : q;
    const chk = assignCheck(view, planKey as string, agentId ?? null, { bodyRev: q.bodyRev, cfg: cfg() }); // board-api가 게시판의 bodyRev를 먼저 검사했다
    if (!chk.ok) return { ok: false, error: chk.error, events: [], effects: [] };
    if (chk.existingSubId) return { ok: true, subId: chk.existingSubId, existing: true, budgetLeft: calcLeft(q.budget, cfg()), events: [], effects: [] };
    const w = worldOf(ctx);
    const tx = begin();
    if (reassign) { // history에 남기고 plan.edited는 보내지 않는다(게시판이 한 일)
      pushHistory(q);
      const from = it.assignee;
      it.assignee = agentId; q.plan.rev++; if (!q.plan.changed.includes(it.key)) q.plan.changed.push(it.key); // D-Z27 (it.key === planKey)
      timeline(q, { kind: 'edit', by: 'board', key: planKey, assignee: agentId, from });
    }
    const sub: Sub & { nonce: string } = { id: 's_' + hex(4), planKey: planKey as string, round: q.round, agentId: chk.agentId, text: String(text ?? ''), nonce: 'n_' + hex(4),
      status: OPEN_SUB, dispatchedAt: null, taskId: null, taskRev: 0, failCode: null, cancelReason: null, summary: '', files: [],
      cwd: null, branch: null, createdAt: now(), endedAt: null };
    // 랄프 모드: 이 동료가 이번 차수에 처음 받는 하위 의뢰면 새 세션에서 시작한다(같은 차수 재배정은 대화를 잇는다)
    const fresh = !!q.loop?.fresh && !curSubs(q).some((s) => who(s) === who(sub));
    q.subs.push(sub);
    q.budget = { ...q.budget, assign: { used: q.budget.assign.used + 1 } };
    const header = `[퀘스트 ${q.id} · ${sub.id} · ${sub.nonce} · '${w.roomName(q.roomId)}' 게시판]`;
    tx.effects.push({ t: 'enqueue', agentId: who(sub), questId: q.id, subId: sub.id, nonce: sub.nonce, text: `${header}\n${sub.text}`, requestId: 'quest:' + sub.id, ...(fresh && { fresh: true }) });
    tx.effects.push({ t: 'summon', agentId: who(sub), questId: q.id, questOnly: true });
    timeline(q, { kind: 'assign', by: 'board', subId: sub.id, agentId: sub.agentId, key: planKey });
    if (q.status === 'planning') setStatus(tx, q, 'in_progress');
    touchQ(tx, q); // 배정 예산이 상한에 닿아도 여기서는 막지 않는다(D-Z25: 넘는 시도에서 budgetBlock)
    return finish(tx, { subId: sub.id, existing: false, budgetLeft: calcLeft(q.budget, cfg()) });
  }
  function cancelSub(questId: string, subId: string | null, { planKey, abandon, rev }: { planKey?: string; abandon?: boolean; rev?: number } = {}) {
    const { q, err } = toolQuest(questId, rev); if (err) return err;
    const tx = begin();
    if (abandon) {
      const it = q.plan.items.find((x) => x.key === planKey);
      if (!it) return toolFail('noSuchItem', { key: planKey });
      const subs = curSubs(q).filter((s) => s.planKey === planKey);
      if (subs.some((s) => started(s) || s.status === 'reported' || s.status === 'done')) return toolFail('subStarted', { key: planKey });
      for (const s of subs) if (s.status === OPEN_SUB) cancelSubRec(tx, q, s, 'removed');
      it.abandoned = true;
      const chained = cascadeDepFailed(tx, q, it.key); // it.key === planKey
      timeline(q, { kind: 'status', by: 'board', abandon: planKey, depFailed: chained });
      touchQ(tx, q);
      return finish(tx, { depFailed: chained });
    }
    const s = q.subs.find((x) => x.id === subId);
    if (!s || s.round !== q.round) return toolFail('noSuchSub');
    if (!unstarted(s)) return toolFail('subStarted');
    cancelSubRec(tx, q, s, 'removed');
    timeline(q, { kind: 'status', by: 'board', cancelSub: s.id });
    touchQ(tx, q);
    return finish(tx);
  }
  function boardUpdate(questId: string, patch: BoardPatch = {}, { rev }: { rev?: number } = {}, ctx?: Partial<World> | null) {
    const { q, err } = toolQuest(questId, rev); if (err) return err;
    const w = worldOf(ctx);
    const tx = begin();
    if (Array.isArray(patch.suggestJobs)) q.suggestJobs = patch.suggestJobs.filter((x) => typeof x === 'string').slice(0, 10);
    if (Array.isArray(patch.suggestParticipants)) { // 같은 방 비참여 동료만(AC12-7)
      const members = w.roomMembers(q.roomId) || [];
      q.suggestParticipants = [...new Set(patch.suggestParticipants)].filter((id) => members.includes(id) && !q.participants.includes(id));
    }
    if (typeof patch.title === 'string' && q.titleBy !== 'human') {
      const title = patch.title.trim();
      if (strLen(title) <= TITLE_MAX) { q.title = title; q.titleBy = title ? 'board' : null; timeline(q, { kind: 'title', by: 'board', title }); }
    }
    if (typeof patch.note === 'string' && patch.note.trim()) timeline(q, { kind: 'boardNote', by: 'board', text: patch.note.trim().slice(0, TEXT_MAX) });
    if (patch.status === 'reviewing') {
      if (!['in_progress', 'planning'].includes(q.status) && !(q.status === 'blocked')) return toolFail('badState', { status: q.status });
      const allowed = new Set(q.subs.flatMap((s) => (s.files || []).map((f) => `${s.id}\u0000${f}`)));
      const files = (patch.result?.files || []).filter((f) => f && allowed.has(`${f.subId}\u0000${f.path}`)).map((f) => ({ subId: f.subId, path: f.path }));
      q.result = { markdown: String(patch.result?.markdown ?? '').slice(0, TEXT_MAX), files };
      q.blockedReason = null; q.blockedFrom = null; q.blockedInfo = null;
      setStatus(tx, q, 'reviewing');
      logLine(tx, q, 'qb.quests.log.reviewing');
    } else if (patch.status === 'blocked') {
      if (patch.reason === 'question') {
        const question = String(patch.question ?? '').trim().slice(0, TEXT_MAX);
        if (question) timeline(q, { kind: 'question', by: 'board', text: question });
        block(tx, q, 'question', { question });
      } else if (patch.reason === 'noAdventurer') {
        block(tx, q, 'noAdventurer', noAdvInfo(q, { ...(patch.info && typeof patch.info === 'object' ? patch.info : {}), byBoard: true })); // D-Z3
      } else return toolFail('badReason');
    } else if (patch.status === 'failed') {
      if (!['planning', 'in_progress', 'blocked'].includes(q.status)) return toolFail('badState', { status: q.status });
      for (const s of q.subs) if (unstarted(s)) cancelSubRec(tx, q, s, 'removed');
      q.blockedReason = null; q.blockedFrom = null; q.blockedInfo = null;
      setStatus(tx, q, 'failed');
      logLine(tx, q, 'qb.quests.log.failed');
    } else if (patch.status !== undefined) return toolFail('badStatus');
    touchQ(tx, q, { bump: patch.status !== undefined || 'title' in patch || 'suggestJobs' in patch || 'suggestParticipants' in patch });
    return finish(tx, { budgetLeft: calcLeft(q.budget, cfg()) });
  }

  function nextRound(questId: string, { rev, reason }: { rev?: number; reason?: unknown } = {}) {
    const { q, err } = toolQuest(questId, rev); if (err) return err;
    if (!q.loop) return toolFail('noLoop');
    if (!['in_progress', 'planning'].includes(q.status)) return toolFail('badState', { status: q.status });
    const alive = curSubs(q).filter((s) => s.status === OPEN_SUB);
    if (alive.length) return toolFail('subsAlive', { detail: alive.map((s) => s.id) });
    if (q.loop.used >= q.loop.max) return toolFail('loopLimit', { max: q.loop.max });
    const text = typeof reason === 'string' ? reason.trim().slice(0, TEXT_MAX) : '';
    if (!text) return toolFail('badArgs', { detail: 'reason' });
    const tx = begin();
    newRound(tx, q, { byBoard: true });
    timeline(q, { kind: 'boardNote', by: 'board', text, round: q.round, loop: q.loop.used });
    logLine(tx, q, 'qb.quests.log.nextRound', { n: q.round, used: q.loop.used, max: q.loop.max });
    toPlanning(tx, q);
    return finish(tx, { round: q.round, loopLeft: q.loop.max - q.loop.used, budgetLeft: calcLeft(q.budget, cfg()) });
  }

  // ── 서버 전이 ──
  function withQuest(questId: string, fn: (tx: Tx, q: Quest) => unknown) {
    const q = get(questId);
    if (!q) return fail('notFound');
    const tx = begin();
    fn(tx, q);
    return finish(tx);
  }
  function subTerminal(subId: string | null | undefined, { status, failCode, cancelReason, summary, files, taskRev, taskId }: SubTerminalPatch = {}) {
    const found = findSub(subId);
    if (!found) return fail('notFound');
    const { quest: q, sub: s } = found;
    const tx = begin();
    if (typeof summary === 'string') s.summary = clipText(summary, SUMMARY_MAX);
    if (Array.isArray(files)) s.files = files.filter((f) => typeof f === 'string');
    if (taskId) s.taskId = taskId;
    tx.immediate = true;
    if (q.status === 'cancelled' || s.cancelReason === 'quest') { // 취소된 퀘스트: 보고·파일만 (R2-3-09)
      touchQ(tx, q, { bump: false });
      return finish(tx);
    }
    const wasReported = s.status === 'reported';
    if (status === 'reported') {
      if (wasReported && !((taskRev as number) > (s.taskRev as number))) { touchQ(tx, q, { bump: false }); return finish(tx); }
      s.status = 'reported'; s.endedAt = now();
      if (typeof taskRev === 'number') s.taskRev = taskRev;
      timeline(q, { kind: 'report', by: 'system', subId: s.id, agentId: s.agentId });
      event(tx, q, wasReported ? 'sub.updated' : 'sub.completed', { subId: s.id, taskRev: s.taskRev,
        data: { planKey: s.planKey, round: s.round, agentId: s.agentId, summary: clipText(s.summary, EVENT_TEXT_MAX), files: (s.files || []).length } });
    } else if (status === 'failed') {
      if (s.status !== OPEN_SUB) { touchQ(tx, q, { bump: false }); return finish(tx); }
      s.status = 'failed'; s.failCode = failCode ?? null; s.endedAt = now();
      if (s.round === q.round) {
        const c = q.failures[s.planKey] || { attempts: 0, total: 0 };
        q.failures[s.planKey] = { attempts: c.attempts + (ATTEMPT_EXEMPT.includes(failCode as string) ? 0 : 1), total: c.total + 1 };
      }
      event(tx, q, 'sub.failed', { subId: s.id, data: { planKey: s.planKey, round: s.round, agentId: s.agentId, failCode: s.failCode } });
    } else if (status === 'cancelled') {
      if (s.status !== OPEN_SUB) { touchQ(tx, q, { bump: false }); return finish(tx); }
      cancelSubRec(tx, q, s, cancelReason || 'removed', { dequeue: false });
      event(tx, q, 'sub.cancelled', { subId: s.id, data: { planKey: s.planKey, reason: s.cancelReason } });
    } else return fail('invalid');
    touchQ(tx, q);
    return finish(tx);
  }
  function onHired(agentId: string, roomId: string, questId?: string | null) {
    const tx = begin();
    for (const q of inRoom(roomId)) {
      if (isClosed(q) || q.participants.includes(agentId)) continue;
      const target = questId ? q.id === questId : q.status === 'blocked' && q.blockedReason === 'noAdventurer';
      if (!target) continue;
      addParticipants(tx, q, [agentId]);
      event(tx, q, 'roster.changed', { data: { add: [agentId], remove: [] } });
    }
    return finish(tx);
  }
  function dropMember(agentId: string, roomId: string, cancelReason: string) {
    const tx = begin();
    for (const q of inRoom(roomId)) {
      if (isClosed(q) || !q.participants.includes(agentId)) continue;
      removeParticipants(tx, q, [agentId], cancelReason);
      event(tx, q, 'roster.changed', { data: { add: [], remove: [agentId] } });
    }
    return finish(tx);
  }
  function roomDeleted(roomId: string) {
    const tx = begin();
    for (const q of inRoom(roomId)) {
      if (isClosed(q)) continue;
      for (const s of q.subs) if (unstarted(s)) cancelSubRec(tx, q, s, 'quest'); // D-Z14. 진행 중 sub는 건드리지 않음(E13)
      q.cancelReason = 'roomDeleted';
      q.blockedReason = null; q.blockedFrom = null; q.blockedInfo = null;
      setStatus(tx, q, 'cancelled');
      logLine(tx, q, 'qb.quests.log.cancelled');
    }
    tx.rooms.delete(roomId);
    return finish(tx);
  }
  function purgeRoom(roomId: string) {
    const ids = inRoom(roomId).map((q) => q.id);
    state.quests = state.quests.filter((q) => q.roomId !== roomId);
    delete state.outbox[roomId];
    if (archiveFile && existsSync(archiveFile)) {
      const arc = readArchive();
      const before = arc.quests.length;
      arc.quests = arc.quests.filter((q) => q.roomId !== roomId);
      if (arc.quests.length !== before) try { writeFileAtomic(archiveFile, JSON.stringify(arc)); } catch (e) { log('quests archive failed: ' + (e as Error).message); }
    }
    writeNow();
    return ids;
  }

  return {
    load() {
      const d = readJson(file, null);
      if (d && typeof d === 'object') {
        const quests: Quest[] = [];
        const dropped: unknown[] = [];
        for (const raw of Array.isArray(d.quests) ? d.quests : []) {
          const x = normalizeQuest(raw);
          if (x) quests.push(x);
          else {
            dropped.push(raw);
            log(`quests: 읽을 수 없는 퀘스트를 버렸습니다(원본은 ${DROPPED_FILE}): ${clipText(JSON.stringify(raw) ?? String(raw), 200)}`);
          }
        }
        if (dropped.length) keepDropped(dropped);
        const outbox: Record<string, OutboxEvent[]> = {};
        if (d.outbox && typeof d.outbox === 'object') for (const [roomId, list] of Object.entries(d.outbox)) {
          if (Array.isArray(list)) outbox[roomId] = list.filter((e: any) => e && typeof e === 'object' && typeof e.type === 'string');
        }
        const receipts = Array.isArray(d.receipts) ? d.receipts.filter((r: any) => r && typeof r.key === 'string' && r.ack && typeof r.ack === 'object') : [];
        state = { version: 1, quests, outbox, receipts };
      }
      return archive();
    },
    flushNow: writeNow,
    touch(immediate = false) { schedule(immediate); },
    archive,
    close() { writeNow(); },
    get,
    byRoom: inRoom,
    activeByRoom: (roomId: string) => inRoom(roomId).filter((q) => !isClosed(q) && q.status !== 'failed'),
    findSub,
    outboxOf(roomId: string) { return (state.outbox[roomId] ||= []); },
    publicQuest,
    publicList,
    budgetLeft: (q: Quest) => calcLeft(q.budget, cfg()),
    command,
    applyPlan, createSub, cancelSub, boardUpdate, nextRound,
    promote(roomId: string) { const tx = begin(); tx.rooms.add(roomId); return finish(tx); },
    block(questId: string, reason: string, info?: BlockedInfo | null) {
      if (!BLOCK_REASONS.includes(reason)) return fail('invalid');
      if (reason === 'repeatedFailure' && info) { // D-Z23·D-U3: { planKey, subId } 둘 다 싣는다
        if (!info.planKey && info.subId) info = { ...info, planKey: findSub(info.subId)?.sub.planKey ?? null };
        if (!info.subId && info.planKey) {
          const x = get(questId);
          const key = info.planKey;
          const last = x ? curSubs(x).filter((s) => s.planKey === key).pop() : null;
          info = { ...info, subId: last?.id ?? null };
        }
      }
      return withQuest(questId, (tx, q) => block(tx, q, reason, info ?? null));
    },
    unblock(questId: string, reason: string) { return withQuest(questId, (tx, q) => unblock(tx, q, reason)); },
    // D-Z25: 배정·계획 예산을 넘는 시도가 거부됐을 때 dev3 board-api가 부른다 → blocked(budget). 이미 blocked면 사유 유지(D-Z7)
    budgetBlock(questId: string, kind: string) {
      if (kind !== 'assign' && kind !== 'plan') return fail('invalid');
      return withQuest(questId, (tx, q) => block(tx, q, 'budget', budgetInfo(q, kind)));
    },
    countTurn(roomId: string, map: Record<string, string> = {}) {
      const tx = begin();
      for (const [questId, kind] of Object.entries(map)) {
        const q = get(questId);
        if (!q || q.roomId !== roomId || isClosed(q)) continue;
        const t = q.budget.turns;
        q.budget = { ...q.budget, turns: kind === 'human' ? { ...t, human: t.human + 1 } : { ...t, used: t.used + 1 } };
        touchQ(tx, q, { bump: false });
        if (kind !== 'human') checkTurns(tx, q);
      }
      return finish(tx);
    },
    markDispatched(subId: string) {
      const f = findSub(subId); if (!f) return;
      f.sub.dispatchedAt = now();
      schedule(true);
    },
    linkTask(subId: string, { taskId, cwd, branch }: { taskId?: string | null; cwd?: string | null; branch?: string | null } = {}) {
      const f = findSub(subId); if (!f) return fail('notFound');
      const tx = begin();
      if (taskId) f.sub.taskId = taskId;
      if (cwd !== undefined) f.sub.cwd = cwd;
      if (branch !== undefined) f.sub.branch = branch;
      if (!f.sub.dispatchedAt) f.sub.dispatchedAt = now();
      touchQ(tx, f.quest, { bump: false });
      return finish(tx);
    },
    subTerminal,
    failCounts(questId: string, planKey: string): FailCount { const q = get(questId); return { attempts: 0, total: 0, ...(q?.failures?.[planKey] || {}) }; },
    onHired, dropMember, roomDeleted, purgeRoom,
  };
}
