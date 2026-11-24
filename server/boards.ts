// 게시판 담당 세션의 수명주기 · outbox (기획서 11.4·11.8·11.15 적용·6.6 적용 시점·11.1 #16·digest)
// 이 모듈은 index.js를 import하지 않는다. 필요한 것은 모두 deps로 받는다(contracts.md 원칙).
//
// ── 계약 ─────────────────────────────────────────────────────────────────────
//
// 식별자: 게시판 id = 'board:' + roomId (로비는 'board:lobby'). 아래 API의 인자는 모두 roomId다.
//
// createBoards(deps) → boards
//   deps = {
//     store,                     // dev2 퀘스트 저장소: outboxOf(roomId) → Event[](배열 참조, 직접 고친다), touch(),
//                                //   countTurn(roomId, { [questId]: 'human'|'system' }), block(questId, reason, info),
//                                //   get(questId) → { status, blockedReason, … }(D-Z4), activeByRoom(roomId) (digest·머리줄),
//                                //   byRoom(roomId)(있으면 digest의 최근 완료 5건)
//     dataDir,                   // boards.json, boards/<roomId>/ 가 들어갈 곳
//     settings: () => boardSettings,   // board-settings.js readBoardSettings 결과를 돌려주는 함수(매번 최신)
//     spawn(board, launch),      // dev4: PTY를 띄운다. launch = { sessionId, resume: boolean, model, promptRev, lang,
//                                //   secretFile }. 실행 인자 조립은 dev4가 dev1 boardSummonArgs로 한다.
//                                //   던지면 '시작 안 됨' → failure·크래시 백오프로 처리한다.
//     kill(board),               // dev4: PTY를 끈다(→ 나중에 onExit(roomId, { byApp:true })로 돌아와야 한다)
//     writePrompt(board, text),  // dev4: sanitizePaste를 거친 붙여 넣기 + Enter
//     writeCommand(board, cmd),  // dev4: 정비 명령('/clear'|'/compact'). inflight·tries·턴 예산과 무관(A-8)
//     issueSecret(roomId) → { secret, file },  revokeSecret(roomId)   // dev1 board-secret.js를 dev4가 감싸서 준다
//                                //   (없으면 메모리 비밀값만 만든다 — 테스트용)
//     batchPrompt({ batchId, active:[{questId,status,open}] }, events, t) → string,  // dev1 board-prompt.js 담당(합의)
//     t,                         // 서버 번역 함수(batchPrompt에 그대로 넘긴다)
//     promptRev: () => BOARD_PROMPT_REV,  lang: () => 서버 언어
//     now, setTimeout, clearTimeout,          // 가짜 시계 주입용
//     log(icon, msg, extra),                  // 로그 한 줄. msg는 m('qb.boards.…') 객체, extra.roomId
//     broadcast(publicBoard),                 // {type:'board', board} 방송(dev4가 감싼다)
//     onDomain(result),                       // store 변경 함수(countTurn·block)가 돌려준 Result({ ok, events, effects })를
//                                             //   그대로 넘긴다(D-C6). dev4가 runQuest로 events → enqueue, effects → 실행(broadcastQuest 등)
//     notice({ kind, … }),                    // {type:'boardNotice', kind, …} 방송(dev4가 감싼다, D-B2). snapshot에는 싣지 않는다
//                                             //   kind 'residentOver': { kind, count, max } — dev8 토스트 + [필요할 때만으로 바꾸기]
//                                             //   (= setBoardSettings{patch:{mode:'onDemand'}}). 방별 mode는 없다
//     env = process.env,                      // 아래 환경 변수
//   }
//   환경 변수: JIMUSHO_BOARD_BACKOFF_MS="5000,30000,120000"(크래시 백오프), JIMUSHO_SUMMON_GAP_MS(700, 차례 출근 간격),
//     JIMUSHO_BOARD_DEBOUNCE_MS(300), JIMUSHO_BOARD_INFLIGHT_MS(30분 안전장치), JIMUSHO_BOARD_TRANSIENT_MS
//     ="30000,120000,300000,600000,1800000"(사용 한도 대기), JIMUSHO_BOARD_CLEAR_MS(10분, /clear),
//     JIMUSHO_BOARD_SLEEP_MS(10분, onDemand 절전), JIMUSHO_BOARD_CRASH_WINDOW_MS(10분)
//
// ─ 게시판 목록
//   ensure(roomId, room) → board        방이 생기거나 서버가 시작될 때. 이미 있으면 room 정보만 갱신.
//                                       startAll 전(서버 시작 중)에는 출근시키지 않는다. startAll 뒤에 새로 생긴 게시판(방 생성·복원)은
//                                       바로 차례 출근에 넣는다(onDemand면 sleeping, 정지 기록이 있으면 down(user)).
//   remove(roomId)                      방 삭제: 퇴근(aborted) + 비밀값 무효 + Map에서 뺀다. boards.json 기록은 남긴다(복원용)
//   purge(roomId)                       영구 삭제: boards.json 기록과 boards/<roomId>/ 까지 지운다
//   get(roomId) → board | undefined     board = { id, roomId, room, sessionId, hasHistory, model, stoppedByUser,
//                                         recordedPrompt, status, downReason, …, rt }  (rt는 저장하지 않는 런타임)
//   list() → board[]
//   publicBoard(roomId) → PublicBoard   = 기획서 11.13 `board` 객체:
//     { roomId, status: 'offline'|'booting'|'idle'|'working'|'waiting'|'sleeping'|'down',
//       waitingKind: null|'trust'|'permission'|…, waitingMessage,
//       downReason: null|'crash'|'trust'|'model'|'user', transientUntil: number|null(ms epoch),
//       model: string (해석된 값, 'default' 포함), modelSource: 'room'|'global'(6.8 "이 방만 ○○"/"전역값 따름"),
//       prevModel: string|null (down(model)일 때만: 마지막으로 정상 턴을 끝낸 모델. 지금 모델과 같거나 모르면 null
//         → 화면의 `이전 모델로`는 boardSetModel{roomId, model: prevModel}), modelPending: boolean, dirsPending: boolean,
//       readScopeLimited: boolean, turnsToday: number, hp: number|null,
//       lastTurn: null | { reason: 'stop'|'failure'|'transient'|'model'|'aborted'|'expired', calls, at, zeroCallStop } (D-B3)
//         zeroCallStop = Stop이었지만 인증 호출 0건이라 failure로 바꾼 턴(11.18-7 오탐률 측정). 저장하지 않는다 }
//   publicList() → PublicBoard[]        snapshot.boards
//   startAll()                          서버 시작(listen 콜백 안): 차례 출근. stoppedByUser는 건너뛰고 down(user).
//                                       mode='onDemand'면 outbox가 빈 게시판은 sleeping으로 둔다.
//                                       상주 수가 maxResident를 넘으면 서버 프로세스당 1번 notice(residentOver) + log(D-B2).
//                                       시작 뒤 방이 늘어 넘을 때도 출근 시점에 같은 규칙으로 1번(이미 안내했으면 다시 안 함).
//                                       상주 = down·sleeping이 아닌 게시판(정지한 게시판은 세지 않는다)
//   watchable(roomId) → boolean         정체 감시 대상인지(dev6): down·sleeping·transient 대기면 false(11.4, AC16)
//
// ─ 수명 (dev4가 hook·PTY 사건을 그대로 넘긴다)
//   onHook(roomId, ev)                  ev = hook 본문 + { hook_event_name } (index.js가 받는 모양 그대로)
//                                       SessionStart(source, session_id) · UserPromptSubmit · Stop · StopFailure(error)
//                                       · SessionEnd · Notification(notification_type) · PermissionRequest
//                                       · PreCompact · PostCompact · PostToolUseFailure(is_interrupt)
//   onExit(roomId, { code, byApp })     byApp: 앱이 kill한 종료. 아니면 크래시로 본다(코드 0 포함, E7)
//   onTrust(roomId, accepted)           폴더 신뢰 응답(WS boardTrust{roomId, accept}). 거부면 바로 down(trust)
//                                       (PTY 정리는 boards가 kill로 한다). 승인이면 booting. PTY에 답을 쓰는 것은 dev4
//   onWaiting(roomId, kind|null, msg)   폴더 신뢰 창 등 PTY 화면에서 알아낸 확인 대기(dev4). null이면 해제
//   onInput(roomId)                     사람이 게시판 터미널에 직접 입력 → 다음 UserPromptSubmit은 '외부 입력' 턴
//   onContext(roomId, { hp })           상태줄 컨텍스트 잔량(0~100). < 30이고 쉬면 /compact
//   크래시 백오프: 5s→30s→2m(연속 크래시 수로 고른다), 10분 안에 3번째 크래시면 down(crash).
//
// ─ outbox (11.4)
//   이벤트 모양(contracts 1.1): { id, type, origin: 'human'|'system', questId?, subId?, taskRev?, at, tries, data? }
//     id = 'e_' + 무작위 8hex. tries는 0에서 시작. enqueue가 id·at·tries를 채운다(넘겨 온 값이 있으면 그대로).
//     origin은 만드는 쪽(dev2·dev6)이 D-Z12대로 채운다. 빠졌으면 'system'.
//   enqueue(roomId, event) → event      store.outboxOf(roomId)에 push + store.touch(). 300ms 디바운스 뒤 flush.
//                                       onDemand·sleeping이면 출근시킨다. stoppedByUser·down이면 쌓아 두기만 한다.
//   flush(roomId) → boolean             쉬는 중(idle) + 압축 중 아님 + inflight 없음 + 사용 한도 대기 아님일 때만:
//                                       미전달분 전부를 batchPrompt 한 개로 writePrompt. needsDigest면 맨 앞에 digest.
//                                       D-Z4: blocked(budget) 퀘스트의 system 이벤트는 outbox에 남기고 이번 묶음에서 뺀다.
//                                       rt.inflight = { batchId:'b_xxxx', eventIds, events, count, startedAt, calls:0 }
//                                       (count = 이벤트 수, dev4 턴 로그용. Stop을 onHook에 넘기기 전에 읽는다 — settle 뒤엔 null)
//   inflight(roomId) → rt.inflight | null   (dev3 board-api 턴 검증. 30분 안전장치로 되돌린 턴도 그 턴이 끝날 때까지
//                                           { …, expired:true }로 돌려준다 — A-16)
//   noteCall(roomId)                    인증된 /board/api 호출 1건(hello 제외). inflight.calls++
//   settleBoardTurn(roomId, reason)     reason: 'stop'|'transient'|'model'|'failure'|'aborted'|'expired' (11.4 표)
//     stop      : calls ≥ 1 → 확정(outbox에서 제거, store.countTurn). calls = 0 → failure로 처리
//     transient : 되돌림, tries 그대로, transientUntil = 30s→2m→5m→10m→30m(상한). 확정되면 단계 초기화
//     model     : 되돌림, tries 그대로, down(model)
//     failure   : 되돌림, tries+1. 3이 된 이벤트는 버리고 그 questId에 store.block(questId, 'boardStalled', info)
//                 (같은 퀘스트는 묶음당 1번). 쉬는 중이면 백오프 간격 뒤 다시 보낸다
//     aborted   : 되돌림, tries 그대로
//     expired   : 30분 안전장치. 되돌림 + 그 턴이 끝나면 재전송, tries 그대로
//   사람 턴 판정: 확정된 묶음의 이벤트를 questId별로 묶어, 전부 origin='human'이면 'human', 아니면 'system'.
//     questId 없는 이벤트는 세지 않는다. → store.countTurn(roomId, map) (map이 비면 부르지 않는다)
//   humanOnly(roomId, questId) → boolean   지금 inflight 묶음에서 그 퀘스트 이벤트가 1건 이상이고 전부 human인지
//                                           (dev3: quest_plan을 plan.used에서 뺄지 판정)
//
// ─ 인증 (dev1 board-secret.js 사용, 11.3)
//   authenticate(secret) → roomId | null    출근마다 새로 발급된 비밀값과 비교(timingSafeEqual)
//   onHello(roomId)                         첫 hello 성공 → 1회용 비밀 파일 삭제
//
// ─ 제어
//   control(roomId | 'all', action: 'start'|'stop'|'restart') → { ok, error? }
//     stop: stoppedByUser=true 저장 + 퇴근(aborted) + down(user). start/restart: stoppedByUser·down 해제 + (재)출근.
//     restart는 일하는 중이어도 퇴근(aborted) 뒤 다시 출근한다(새 비밀값). start는 이미 떠 있으면 그대로 둔다.
//   setModel(roomId | null, model | null) → { ok, error? }
//     roomId가 있으면 방별 값 저장(boards.json). model=null이면 방별 값 삭제(전역 따름). 형식이 틀리면 badModel.
//     roomId=null이면 전역 값이 바뀐 뒤(저장은 dev4가 board-settings로) 영향 받는 게시판을 다시 출근시키는 용도.
//     적용(6.6): 해석된 모델이 기록과 다르면 쉬는 중이고 outbox·inflight가 비었으면 즉시 새 대화 + digest,
//     아니면 modelPending → 턴이 끝난 뒤. down(model)이면 바로 다시 출근한다.
//   onSettingsChanged(prev, next)       model 변경 → setModel(null), mode 변경 → 다음 유휴 시점부터
//   onRoomChanged(roomId, { room?, locksPending?, dirsPending?, readScopeLimited? })   화면 표시 갱신(다음 출근부터 적용)
//   onPromptChanged()                   BOARD_PROMPT_REV·서버 언어가 바뀜 → 모든 게시판에 모델 변경과 같은 규칙 적용
//   onLaunchChanged(roomId) → { ok, relaunch: 'now'|'afterTurn'|'nextStart' }   (D-B5) 실행 인자(--add-dir 소속 폴더·방 잠금)가 바뀜.
//     쉬고 있고(idle·booting) outbox·inflight가 비었으면 곧바로 앱 퇴근 → 같은 대화(--resume)로 다시 출근해 새 인자를 쓴다.
//     일하는 중이면 그 턴이 끝난 뒤(보낼 이벤트가 남아 있어도 먼저 다시 출근 — 새 폴더를 읽을 수 있게). 떠 있지 않으면 다음 출근에 저절로.
//     모델·rev·언어 변경 대기가 같이 있으면 그쪽(새 대화)이 이긴다. dirsPending·locksPending 표시는 dev4가 onRoomChanged로 준다
//   새 대화 조건(--resume 유지 = AC17): 저장된 recordedPrompt의 { sessionId, model, promptRev, lang }가 지금 값과
//     모두 같고 hasHistory면 resume, 아니면 새 sessionId + needsDigest.
//
// ─ 차례 출근 (11.8 ③, 11.19 동료 출근도 사용)
//   scheduler = { add(key, fn, { delayMs }?), has(key), remove(key), size() }
//     JIMUSHO_SUMMON_GAP_MS 간격으로 하나씩 fn(). 같은 key가 이미 있으면 add는 false(중복 없음).
//     delayMs: 그 시간 뒤에 줄을 선다. 크래시 백오프(게시판·동료 모두)는 이것으로 건다 → 대기 중에도 has(key)가 참(D-Z17).
//     key는 게시판 'board:<roomId>', 동료 agentId. fn이 던져도 큐는 멈추지 않는다(log).
//   backoff(key, { run, onGiveUp }) → { scheduled: boolean, delayMs, attempt }   크래시 1번 = 1번 부른다.
//     게시판과 동료(11.19 크래시 재출근)가 같은 규칙을 쓴다. 포기하면 scheduled:false + onGiveUp().
//   resetBackoff(key): 정상 턴(Stop) 때 연속 카운터 초기화(10분 창 기록은 남는다).
//
// ─ 저장: data/boards.json  { version: 1, boards: { [roomId]: { sessionId, hasHistory, model?, stoppedByUser?, goodModel?,
//     recordedPrompt: { sessionId, model, promptRev, lang, at } | null } } }
//   게시판 전용 정규화(11.1 #16): normalizeRecord(recorded-prompt.js)는 쓰지 않는다(normalizeBoardRecord).
//   load() / flushNow()                 load는 createBoards 안에서 1번. 저장은 200ms 디바운스, 종료 때 flushNow.
//   로드 원칙(D-S1): 항목마다 기본값을 채우고, 읽을 수 없는 항목(방 id 형식·sessionId)은 버리고 로그(qb.boards.entryDropped).
//   파일 전체를 읽을 수 없으면(JSON 깨짐·모양 틀림) boards.json.bad로 옮기고 로그(qb.boards.readFail) 뒤 빈 상태로 시작.
//   던지지 않으므로 파일이 손상돼도 서버는 뜬다.
//
// ─ 컨텍스트 정리(11.8): 활성 퀘스트 0 + idle + outbox 빔 + 10분 → writeCommand('/clear').
//   D-B4: 퀘스트가 연달아 오면 위 10분이 오지 않으므로 두 기준을 더한다(정리 = /clear 뒤 새 세션 또는 새 대화 출근부터 센다)
//     A settings.clearAfterQuests(기본 3): 정리 뒤 끝난 퀘스트(묶음에서 본 퀘스트 중 활성에서 빠진 것) ≥ A
//       + 활성 0 + 쉬는 중 + outbox 빔 → JIMUSHO_BOARD_CLEAR_QUICK_MS(1분) 뒤 /clear
//     B settings.clearAfterTurns(기본 40): 정리 뒤 묶음 턴 ≥ B → 다음 쉬는 시점 1분 뒤 /clear(활성이 있어도, planning이 있으면 미룸)
//     onDemand여도 A·B가 맞으면 절전 전에 /clear한다(절전은 같은 대화를 이어 띄우므로 컨텍스트가 줄지 않는다)
//     둘 다 다음 묶음 맨 앞에 digest. 로그 qb.boards.tidyClear { why:'quests'|'turns', count }. 세는 값은 저장하지 않는다(재시작하면 0)
//   HP < 30% + idle → writeCommand('/compact'). compact·clear 뒤 needsDigest.
//
// 오류: 모르는 roomId → 조용히 무시(undefined/null/{ok:false,error:'qb.boards.noBoard'}). 던지지 않는다.
// ─────────────────────────────────────────────────────────────────────────────

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './safe-write.js';
import { isValidModel, resolveModel } from './board-settings.js';
import type { BoardSettings } from './board-settings.js';

export type BoardStatus = 'offline' | 'booting' | 'idle' | 'working' | 'waiting' | 'sleeping' | 'down';
export type DownReason = 'crash' | 'trust' | 'model' | 'user';
export type SettleReason = 'stop' | 'transient' | 'model' | 'failure' | 'aborted' | 'expired';
export type Origin = 'human' | 'system';
export type Msg = { k: string; p?: Record<string, unknown> };
// 가짜 시계는 숫자 id를 돌려준다 → 타이머 핸들은 모양을 가리지 않는다
export type Timer = unknown;
type SetT = (fn: () => void, ms: number) => Timer;
type ClearT = (id: Timer) => void;
type Env = Record<string, string | undefined>;
type Obj = Record<string, unknown>;
// 서버 시작 뒤에 바뀔 수 있어 매번 읽는다. 테스트는 일부 키만 준다
export type BoardsSettings = Partial<BoardSettings>;

// outbox 이벤트(contracts 1.1). enqueue가 id·at·tries·origin을 채운다
export type BoardEvent = {
  id: string; type: string; origin: Origin; questId?: string; subId?: string; taskRev?: number;
  at: number; tries: number; data?: unknown; [k: string]: unknown;
};
export type Inflight = {
  batchId: string; eventIds: string[]; events: BoardEvent[]; count: number; startedAt: number; calls: number;
  counted?: boolean; expired?: boolean;
};
export type RecordedPrompt = { sessionId: string; model: string; promptRev: string | number; lang: string; at: number };
export type BoardEntry = {
  sessionId: string; hasHistory: boolean; model?: string; stoppedByUser?: boolean; goodModel?: string;
  recordedPrompt: RecordedPrompt | null;
};
export type LastTurn = { reason: SettleReason; calls: number; at: number; zeroCallStop: boolean };
export type BoardRoom = { name?: string; [k: string]: unknown };
type TimerName = 'debounce' | 'retryTimer' | 'idleTimer' | 'transientTimer' | 'inflightTimer' | 'maintTimer';
export type BoardRuntime = {
  running: boolean; inflight: Inflight | null; expired: Inflight | null; needsDigest: boolean; compacting: boolean;
  external: boolean; maintenance: string | null; dismissed: boolean; afterExit: (() => void) | null; forceNew: boolean;
  secret: string | null; secretFile: string | null; transientStep: number;
  turnsSinceClear?: number; seenQuests?: Set<string>;
} & { [K in TimerName]?: Timer | null };
// 확인 대기 문구: hook이 준 글(문자열) 또는 서버가 만든 메시지 키(onWaiting, i18n m())
export type WaitingMessage = string | { k: string; p?: Record<string, unknown> };
export type Board = {
  id: string; roomId: string; room: BoardRoom | null; sessionId: string; hasHistory: boolean; model?: string;
  stoppedByUser: boolean; goodModel: string | null; recordedPrompt: RecordedPrompt | null;
  status: BoardStatus; downReason: DownReason | null; waitingKind: string | null; waitingMessage: WaitingMessage | null;
  transientUntil: number | null; modelPending: boolean; launchPending: boolean; dirsPending: boolean;
  locksPending: boolean; readScopeLimited: boolean; hp: number | null; turns: { day: string; n: number } | null;
  lastTurn: LastTurn | null; rt: BoardRuntime;
};
export type PublicBoard = {
  roomId: string; status: BoardStatus; waitingKind: string | null; waitingMessage: WaitingMessage | null;
  downReason: DownReason | null; transientUntil: number | null; model: string; modelSource: 'room' | 'global';
  prevModel: string | null; modelPending: boolean; dirsPending: boolean; locksPending: boolean;
  readScopeLimited: boolean; turnsToday: number; hp: number | null; lastTurn: LastTurn | null;
};
// dev2 퀘스트 저장소에서 boards가 쓰는 부분
export type BoardQuest = {
  id: string; status: string; blockedReason?: string | null; title?: string; round?: number;
  subs?: { round?: number; status: string }[];
};
export type BoardStore = {
  outboxOf?(roomId: string): BoardEvent[];
  touch?(): void;
  countTurn?(roomId: string, turns: Record<string, Origin>): unknown;
  block?(questId: string, reason: string, info: unknown): unknown;
  get?(questId: string): BoardQuest | null | undefined;
  activeByRoom?(roomId: string): BoardQuest[];
  byRoom?(roomId: string): BoardQuest[];
};
export type LogFn = (icon: string, msg: Msg, extra: Obj) => void;
export type Launch = { sessionId: string; resume: boolean; model: string; promptRev: string | number; lang: string; secretFile: string | null };
export type BatchHeader = { batchId: string; active: { questId: string; status: string; open: number }[] };
export type SchedulerDeps = {
  now?: () => number; setTimeout?: SetT; clearTimeout?(id: Timer): void; env?: Env; log?: LogFn;
};
export type BoardsDeps = SchedulerDeps & {
  store?: BoardStore;
  dataDir?: string | null;
  settings?: BoardsSettings | (() => BoardsSettings);
  spawn?(board: Board, launch: Launch): void;
  kill?(board: Board): void;
  writePrompt?(board: Board, text: string): void;
  writeCommand?(board: Board, cmd: string): void;
  issueSecret?(roomId: string): { secret: string; file?: string | null } | null | undefined;
  revokeSecret?(roomId: string): void;
  batchPrompt?(header: BatchHeader, events: BoardEvent[], t: unknown): string;
  t?: unknown;
  promptRev?: string | number | (() => string | number);
  lang?: string | (() => string);
  broadcast?(board: PublicBoard): void;
  onDomain?(result: unknown): void;
  notice?(n: { kind: string; [k: string]: unknown }): void;
};
// 훅 본문은 claude가 보내는 JSON 그대로다
export type HookEvent = { hook_event_name?: unknown; event?: unknown; [k: string]: unknown };

export const BOARD_ID_PREFIX = 'board:';
export const boardIdOf = (roomId: string) => BOARD_ID_PREFIX + roomId;
export const roomIdOfBoard = (id: unknown) =>
  typeof id === 'string' && id.startsWith(BOARD_ID_PREFIX) ? id.slice(BOARD_ID_PREFIX.length) : null;

export const BOARD_STATUSES: readonly BoardStatus[] = Object.freeze(['offline', 'booting', 'idle', 'working', 'waiting', 'sleeping', 'down']);
export const DOWN_REASONS: readonly DownReason[] = Object.freeze(['crash', 'trust', 'model', 'user']);
export const SETTLE_REASONS: readonly string[] = Object.freeze(['stop', 'transient', 'model', 'failure', 'aborted', 'expired']);
export const TRANSIENT_ERRORS: readonly unknown[] = Object.freeze(['rate_limit', 'overloaded', 'server_error']);
export const MAX_TRIES = 3;
export const HP_COMPACT = 30;
// i18n 키는 글자 그대로 둔다(tests/i18n.test.js가 코드에서 키를 찾는다)
const DOWN_KEYS: Readonly<Record<DownReason, string>> = Object.freeze({
  crash: 'qb.boards.downCrash', trust: 'qb.boards.downTrust', model: 'qb.boards.downModel', user: 'qb.boards.downUser',
});

const MIN = 60_000;
const ROOM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/; // rooms.js: 'lobby' | 'r_<hex>'
const m = (k: string, p?: Record<string, unknown> | null): Msg => (p ? { k, p } : { k });
const hex = (n: number) => randomBytes(n).toString('hex');
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const errText = (e: unknown) => String((e as Error | null)?.message || e);

function msList(raw: unknown, fallback: number[]): number[] {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const l = raw.split(',').map((s) => Number(s.trim()));
  return l.length && l.every((n) => Number.isFinite(n) && n >= 0) ? l : fallback;
}
function msOne(raw: unknown, fallback: number): number {
  const n = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
}

// boards.json 한 칸의 recordedPrompt — 게시판 전용 정규화(11.1 #16)
// 동료용 normalizeRecord는 parts(job/role)를 요구해 게시판 기록을 버린다 → 그러면 재시작마다 새 대화가 된다
export function normalizeBoardRecord(rec: unknown, sessionId: unknown): RecordedPrompt | null {
  if (!isObj(rec)) return null;
  if (typeof rec.sessionId !== 'string' || !rec.sessionId || rec.sessionId !== sessionId) return null;
  if (typeof rec.model !== 'string' || !rec.model) return null;
  if (!(typeof rec.promptRev === 'string' || typeof rec.promptRev === 'number')) return null;
  if (typeof rec.lang !== 'string' || !rec.lang) return null;
  return { sessionId: rec.sessionId, model: rec.model, promptRev: rec.promptRev, lang: rec.lang, at: Number(rec.at) || 0 };
}

export function normalizeBoardEntry(raw: unknown): BoardEntry | null {
  if (!isObj(raw) || typeof raw.sessionId !== 'string' || !raw.sessionId) return null;
  const e = { sessionId: raw.sessionId, hasHistory: raw.hasHistory === true } as BoardEntry; // recordedPrompt는 아래에서(키 순서 유지)
  if (isValidModel(raw.model)) e.model = raw.model;
  if (raw.stoppedByUser === true) e.stoppedByUser = true;
  if (isValidModel(raw.goodModel)) e.goodModel = raw.goodModel; // 마지막으로 정상 턴을 끝낸 모델(`이전 모델로`)
  e.recordedPrompt = normalizeBoardRecord(raw.recordedPrompt, raw.sessionId);
  if (!e.recordedPrompt) e.hasHistory = false; // 기록 없는 대화는 무엇으로 시작했는지 모른다 → 새 대화
  return e;
}

// 차례 출근 큐 (11.8 ③, 11.19, D-Z17)
export type Scheduler = ReturnType<typeof createScheduler>;
export function createScheduler(deps: SchedulerDeps = {}) {
  const now = deps.now || Date.now;
  const setT = (deps.setTimeout || setTimeout) as SetT;
  const clearT = (deps.clearTimeout || clearTimeout) as ClearT;
  const gap = msOne(deps.env?.JIMUSHO_SUMMON_GAP_MS, 700);
  const log = deps.log || (() => {});
  const entries = new Map<string, { fn: () => unknown; delayTimer: Timer | null }>();
  const order: string[] = []; // 줄 선 key
  let tick: Timer | null = null;
  let lastRun = -Infinity;

  function pump() {
    if (tick || !order.length) return;
    const wait = Math.max(0, lastRun + gap - now());
    tick = setT(() => {
      tick = null;
      const key = order.shift()!;
      const e = entries.get(key);
      entries.delete(key);
      if (e) {
        lastRun = now();
        try { e.fn(); } catch (err) { log('⚠️', m('qb.boards.schedulerError', { key, error: errText(err) }), {}); }
      }
      pump();
    }, wait);
  }

  return {
    add(key: string, fn: () => unknown, opts: { delayMs?: number } | null = {}): boolean {
      if (entries.has(key) || typeof fn !== 'function') return false;
      const delayMs = Number(opts?.delayMs) > 0 ? Number(opts!.delayMs) : 0;
      const e: { fn: () => unknown; delayTimer: Timer | null } = { fn, delayTimer: null };
      entries.set(key, e);
      if (delayMs) {
        e.delayTimer = setT(() => { e.delayTimer = null; if (entries.get(key) === e) { order.push(key); pump(); } }, delayMs);
      } else {
        order.push(key);
        pump();
      }
      return true;
    },
    has(key: string) { return entries.has(key); },
    remove(key: string) {
      const e = entries.get(key);
      if (!e) return false;
      if (e.delayTimer) clearT(e.delayTimer);
      entries.delete(key);
      const i = order.indexOf(key);
      if (i >= 0) order.splice(i, 1);
      return true;
    },
    size() { return entries.size; },
  };
}

export type Boards = ReturnType<typeof createBoards>;
export function createBoards(deps: BoardsDeps = {}) {
  const store = deps.store;
  const now = deps.now || Date.now;
  const setT = (deps.setTimeout || setTimeout) as SetT;
  const clearT = (deps.clearTimeout || clearTimeout) as ClearT;
  const env = deps.env || process.env;
  const settings = (): BoardsSettings => (typeof deps.settings === 'function' ? deps.settings() : deps.settings) || { model: 'opus', mode: 'always', maxResident: null };
  const promptRev = (): string | number => (typeof deps.promptRev === 'function' ? deps.promptRev() : deps.promptRev ?? 0);
  const lang = (): string => (typeof deps.lang === 'function' ? deps.lang() : deps.lang || 'ko');
  const logFn: LogFn = deps.log || (() => {});
  const broadcastFn: (b: PublicBoard) => void = deps.broadcast || (() => {});
  const dataDir = deps.dataDir || null;
  const file = dataDir ? join(dataDir, 'boards.json') : null;

  const BACKOFF = msList(env.JIMUSHO_BOARD_BACKOFF_MS, [5000, 30000, 120000]);
  const TRANSIENT = msList(env.JIMUSHO_BOARD_TRANSIENT_MS, [30000, 2 * MIN, 5 * MIN, 10 * MIN, 30 * MIN]);
  const DEBOUNCE = msOne(env.JIMUSHO_BOARD_DEBOUNCE_MS, 300);
  const INFLIGHT_MAX = msOne(env.JIMUSHO_BOARD_INFLIGHT_MS, 30 * MIN);
  const CLEAR_AFTER = msOne(env.JIMUSHO_BOARD_CLEAR_MS, 10 * MIN);
  const SLEEP_AFTER = msOne(env.JIMUSHO_BOARD_SLEEP_MS, 10 * MIN);
  const CLEAR_QUICK = msOne(env.JIMUSHO_BOARD_CLEAR_QUICK_MS, MIN);
  const MAINT_MAX = msOne(env.JIMUSHO_BOARD_MAINT_MS, 2 * MIN); // 정비 명령이 끝났다는 hook이 오지 않을 때 기다리는 상한
  const CRASH_WINDOW = msOne(env.JIMUSHO_BOARD_CRASH_WINDOW_MS, 10 * MIN);

  const scheduler = createScheduler({ now, setTimeout: setT, clearTimeout: clearT, env, log: logFn });
  const map = new Map<string, Board>(); // roomId → board
  let saved: { version: number; boards: Record<string, BoardEntry> } = { version: 1, boards: {} }; // boards.json 내용(지워진 방의 기록 포함)
  let saveTimer: Timer | null = null;
  let residentNoticed = false;
  let started = false; // startAll을 불렀는지(서버 listen 뒤)
  function checkResident() {
    if (residentNoticed) return;
    const s = settings();
    if (typeof s.maxResident !== 'number' || s.mode === 'onDemand') return;
    const count = [...map.values()].filter((b) => b.status !== 'down' && b.status !== 'sleeping' && !b.stoppedByUser).length;
    if (count <= s.maxResident) return;
    residentNoticed = true;
    logFn('ℹ️', m('qb.boards.residentOver', { count, max: s.maxResident }), { notice: 'residentOver' });
    try { deps.notice?.({ kind: 'residentOver', count, max: s.maxResident }); } catch { /* 방송 실패는 무시 */ }
  }

  // store 변경 Result를 dev4에게 넘긴다(D-C6). 넘기는 쪽의 오류는 boards 흐름을 끊지 않는다
  const domain = (r: unknown) => {
    if (!r || typeof deps.onDomain !== 'function') return r;
    try { deps.onDomain(r); } catch (e) { logFn('⚠️', m('qb.boards.domainFail', { error: errText(e) }), {}); }
    return r;
  };
  const log = (b: Board | null | undefined, icon: string, k: string, p?: Record<string, unknown> | null, extra: Obj = {}) => logFn(icon, m(k, p), { roomId: b?.roomId, ...extra });
  const outbox = (roomId: string): BoardEvent[] => (store?.outboxOf ? store.outboxOf(roomId) : []) || [];
  const touch = () => { try { store?.touch?.(); } catch { /* 저장 실패는 store가 기록한다 */ } };

  // ── 크래시 백오프 (게시판·동료 공통, D-Z17)
  const crashes = new Map<string, { times: number[]; streak: number }>(); // key → { times: [], streak }
  function backoff(key: string, { run, onGiveUp }: { run?: () => unknown; onGiveUp?: () => unknown } = {}) {
    const c = crashes.get(key) || { times: [], streak: 0 };
    crashes.set(key, c);
    const t = now();
    c.times = c.times.filter((x) => t - x < CRASH_WINDOW);
    c.times.push(t);
    c.streak++;
    const attempt = c.times.length;
    if (attempt >= 3) {
      c.times = [];
      c.streak = 0;
      scheduler.remove(key);
      try { onGiveUp?.(); } catch { /* 부르는 쪽 오류는 무시 */ }
      return { scheduled: false, delayMs: 0, attempt };
    }
    const delayMs = BACKOFF[Math.min(c.streak - 1, BACKOFF.length - 1)] ?? 0;
    scheduler.remove(key);
    scheduler.add(key, run || (() => {}), { delayMs });
    return { scheduled: true, delayMs, attempt };
  }
  function resetBackoff(key: string) {
    const c = crashes.get(key);
    if (c) c.streak = 0;
  }

  // ── 저장
  function load() {
    saved = { version: 1, boards: {} };
    if (!file || !existsSync(file)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
      if (!isObj(raw) || (raw.boards !== undefined && !isObj(raw.boards))) throw new Error('unexpected shape');
    } catch (e) {
      // 다음 저장이 손상된 원본을 덮어쓰지 않게 옮겨 둔다(dev2 quests.json과 같은 규칙)
      let moved = false;
      try { renameSync(file, file + '.bad'); moved = true; } catch { /* 옮기지 못해도 빈 상태로 시작 */ }
      logFn('⚠️', m('qb.boards.readFail', { error: errText(e) + (moved ? ' (→ boards.json.bad)' : '') }), {});
      return;
    }
    for (const [roomId, entry] of Object.entries((raw as Obj).boards || {})) {
      const e = ROOM_ID_RE.test(roomId) ? normalizeBoardEntry(entry) : null;
      if (e) saved.boards[roomId] = e;
      else logFn('⚠️', m('qb.boards.entryDropped', { roomId: String(roomId).slice(0, 64) }), {});
    }
  }
  function entryOf(b: Board): BoardEntry {
    const e = { sessionId: b.sessionId, hasHistory: !!b.hasHistory } as BoardEntry; // recordedPrompt는 아래에서(키 순서 유지)
    if (b.model) e.model = b.model;
    if (b.stoppedByUser) e.stoppedByUser = true;
    if (b.goodModel) e.goodModel = b.goodModel;
    e.recordedPrompt = b.recordedPrompt || null;
    return e;
  }
  function writeNow() {
    if (saveTimer) { clearT(saveTimer); saveTimer = null; }
    for (const b of map.values()) saved.boards[b.roomId] = entryOf(b);
    if (!file) return true;
    try {
      mkdirSync(dataDir!, { recursive: true });
      writeFileAtomic(file, JSON.stringify(saved, null, 2));
      return true;
    } catch (e) {
      logFn('⚠️', m('qb.boards.saveFail', { error: errText(e) }), {});
      return false;
    }
  }
  function persist() {
    if (saveTimer) return;
    saveTimer = setT(() => { saveTimer = null; writeNow(); }, 200);
  }

  // ── 공개 모양
  const modelOf = (b: Board) => resolveModel(b.roomId, { boards: { [b.roomId]: { model: b.model } } }, settings());
  function turnsToday(b: Board) {
    const day = new Date(now()).toDateString();
    return b.turns?.day === day ? b.turns.n : 0;
  }
  function publicOf(b: Board): PublicBoard {
    const transient = b.transientUntil && b.transientUntil > now() ? b.transientUntil : null;
    return {
      roomId: b.roomId,
      status: b.status,
      waitingKind: b.waitingKind || null,
      waitingMessage: b.waitingMessage || null,
      downReason: b.status === 'down' ? b.downReason || null : null,
      transientUntil: transient,
      model: modelOf(b),
      modelSource: b.model ? 'room' : 'global',
      prevModel: b.status === 'down' && b.downReason === 'model' && b.goodModel && b.goodModel !== modelOf(b) ? b.goodModel : null,
      modelPending: !!b.modelPending,
      dirsPending: !!b.dirsPending,
      locksPending: !!b.locksPending,
      readScopeLimited: !!b.readScopeLimited,
      turnsToday: turnsToday(b),
      hp: typeof b.hp === 'number' ? b.hp : null,
      lastTurn: b.lastTurn ? { ...b.lastTurn } : null,
    };
  }
  const push = (b: Board) => { try { broadcastFn(publicOf(b)); } catch { /* 방송 실패는 무시 */ } };

  // ── 상태 헬퍼
  function clearTimers(b: Board, ...names: TimerName[]) {
    for (const n of names) { const t = b.rt[n]; if (t) { clearT(t); b.rt[n] = null; } }
  }
  function setStatus(b: Board, status: BoardStatus) {
    b.status = status;
    if (status !== 'waiting') { b.waitingKind = null; b.waitingMessage = null; }
    if (status !== 'down') b.downReason = null;
  }
  function revoke(b: Board) {
    if (b.rt.secret || b.rt.secretFile) {
      try { deps.revokeSecret?.(b.roomId); } catch { /* 이미 지워졌다 */ }
      if (b.rt.secretFile && !deps.revokeSecret) { try { unlinkSync(b.rt.secretFile); } catch { /* 없음 */ } }
    }
    b.rt.secret = null;
    b.rt.secretFile = null;
  }
  // 앱이 시작한 퇴근. afterExit는 onExit 뒤에 부른다
  function dismiss(b: Board, afterExit: (() => void) | null = null) {
    clearTimers(b, 'idleTimer', 'retryTimer');
    if (!b.rt.running) { if (afterExit) afterExit(); return; }
    b.rt.dismissed = true;
    b.rt.afterExit = afterExit;
    try { deps.kill?.(b); } catch { /* 이미 끝났다 */ }
  }
  function down(b: Board, reason: DownReason) {
    scheduler.remove(b.id);
    clearTimers(b, 'debounce', 'retryTimer', 'idleTimer', 'transientTimer');
    b.transientUntil = null;
    setStatus(b, 'down');
    b.downReason = reason;
    if (b.rt.running) dismiss(b);
    log(b, reason === 'user' ? '⏸️' : '🔴', DOWN_KEYS[reason], { room: b.room?.name || b.roomId });
    push(b);
  }

  // ── 출근
  function launchTarget(b: Board) {
    return { model: modelOf(b), promptRev: promptRev(), lang: lang() };
  }
  function sameRecord(b: Board) {
    const r = b.recordedPrompt;
    const cur = launchTarget(b);
    return !!r && r.sessionId === b.sessionId && r.model === cur.model && r.promptRev === cur.promptRev && r.lang === cur.lang;
  }
  function summon(b: Board, { force = false } = {}) {
    if (!map.has(b.roomId) || b.rt.running) return false;
    if (b.stoppedByUser && !force) { if (b.status !== 'down') down(b, 'user'); return false; }
    if (b.status === 'down' && !force) return false;
    scheduler.remove(b.id);
    // 비밀값부터 만든다(D-C5). 실패하면 세션 기록을 건드리지 않고 '시작 안 됨'(failure) + 크래시 백오프 — 비밀값 없이 띄우지 않는다
    revoke(b);
    // revoke()는 이번 실행에서 발급한 것만 안다. 이전 실행이 남긴 secret-* 파일도 지우도록 조건 없이 한 번 더 부른다
    try { deps.revokeSecret?.(b.roomId); } catch { /* 지울 것이 없다 */ }
    let secret: { secret: string; file?: string | null } | null | undefined = null;
    try { secret = deps.issueSecret ? deps.issueSecret(b.roomId) : { secret: hex(32), file: null }; }
    catch (e) { log(b, '⚠️', 'qb.boards.secretFail', { error: errText(e) }); secret = null; }
    if (!secret?.secret) {
      if (secret) log(b, '⚠️', 'qb.boards.secretFail', { error: 'empty secret' });
      crashed(b);
      return false;
    }
    const cur = launchTarget(b);
    const resume = b.hasHistory && sameRecord(b) && !b.rt.forceNew;
    if (!resume) {
      const hadConversation = b.hasHistory || !!b.recordedPrompt;
      b.sessionId = randomUUID();
      b.hasHistory = false;
      if (hadConversation || b.rt.forceNew) b.rt.needsDigest = true;
      b.recordedPrompt = { sessionId: b.sessionId, ...cur, at: now() };
      resetTidy(b);
    }
    b.rt.forceNew = false;
    b.modelPending = false;
    b.launchPending = false; // 이번 출근이 새 인자를 쓴다(D-B5)
    b.rt.secret = secret.secret;
    b.rt.secretFile = secret.file || null;
    b.rt.dismissed = false;
    b.rt.afterExit = null;
    b.rt.compacting = false;
    b.rt.external = false;
    clearMaint(b);
    setStatus(b, 'booting');
    b.transientUntil = b.transientUntil && b.transientUntil > now() ? b.transientUntil : null;
    persist();
    b.rt.running = true;
    try {
      deps.spawn?.(b, { sessionId: b.sessionId, resume, ...cur, secretFile: b.rt.secretFile });
    } catch (e) {
      // 시작 안 됨 = failure(11.4) + 크래시 백오프
      b.rt.running = false;
      log(b, '💥', 'qb.boards.spawnFail', { error: errText(e) });
      crashed(b);
      return false;
    }
    log(b, '📜', resume ? 'qb.boards.summonResume' : 'qb.boards.summonNew', { room: b.room?.name || b.roomId });
    push(b);
    checkResident();
    return true;
  }
  function queueSummon(b: Board, opts?: { force?: boolean }) {
    if (scheduler.has(b.id) || b.rt.running) return;
    scheduler.add(b.id, () => summon(b, opts));
  }
  function crashed(b: Board) {
    revoke(b);
    if (b.stoppedByUser) { down(b, 'user'); return; }
    if (b.status === 'down') { push(b); return; }
    setStatus(b, 'offline');
    backoff(b.id, { run: () => summon(b), onGiveUp: () => down(b, 'crash') });
    push(b);
  }

  // 새 대화 + digest로 다시 출근 (모델·프롬프트 rev·언어 변경, 11.8)
  function renew(b: Board) {
    b.modelPending = false;
    b.rt.forceNew = true;
    if (!b.rt.running) {
      if (b.status === 'down' && b.downReason === 'model') { setStatus(b, 'offline'); queueSummon(b, { force: true }); }
      push(b);
      return;
    }
    log(b, '🔁', 'qb.boards.renew', { room: b.room?.name || b.roomId });
    dismiss(b, () => queueSummon(b));
  }
  function requestRenew(b: Board) {
    if (b.stoppedByUser) { b.rt.forceNew = true; push(b); return; }
    if (!b.rt.running) {
      // 떠 있지 않다: 다음 출근이 기록과 비교해 새 대화로 시작한다. 모델 정지는 바로 다시 출근
      if (b.status === 'down' && b.downReason === 'model') renew(b);
      else if (started && b.status === 'offline' && !scheduler.has(b.id)) { push(b); queueSummon(b); }
      else push(b);
      return;
    }
    if (sameRecord(b)) { b.modelPending = false; push(b); return; }
    // 출근 중(booting)도 진행 중인 턴이 없으므로 바로 다시 띄운다(폴더 신뢰 대기 waiting은 기다린다)
    const quiet = (b.status === 'idle' || b.status === 'booting') && !b.rt.inflight && !b.rt.expired && pending(b).length === 0 && !b.rt.compacting;
    if (quiet) renew(b);
    else { b.modelPending = true; push(b); }
  }

  // ── outbox
  function holdForBudget(ev: BoardEvent) {
    if (ev.origin === 'human' || !ev.questId || !store?.get) return false;
    try {
      const q = store.get(ev.questId);
      return !!q && q.status === 'blocked' && q.blockedReason === 'budget';
    } catch { return false; }
  }
  const pending = (b: Board) => outbox(b.roomId).filter((ev) => !holdForBudget(ev));

  function scheduleFlush(b: Board, delay = DEBOUNCE) {
    if (b.rt.debounce) return;
    b.rt.debounce = setT(() => { b.rt.debounce = null; flush(b.roomId); }, delay);
  }
  function digestText(b: Board) {
    let quests: BoardQuest[] = [];
    try { quests = store?.activeByRoom?.(b.roomId) || []; } catch { quests = []; }
    let recent: BoardQuest[] = [];
    try {
      recent = (store?.byRoom?.(b.roomId) || []).filter((q) => q.status === 'done').slice(-5);
    } catch { recent = []; }
    const en = lang() === 'en';
    const lines = [en ? `[Otsukare Office · board state digest · active quests ${quests.length}]`
      : `[오츠카레 사무소 · 게시판 상태 요약 · 활성 퀘스트 ${quests.length}건]`];
    for (const q of quests) {
      const subs = Array.isArray(q.subs) ? q.subs : [];
      const by: Record<string, number> = {};
      for (const s of subs) if (s.round === undefined || s.round === q.round) by[s.status] = (by[s.status] || 0) + 1;
      const counts = Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ');
      lines.push(`- ${q.id} · ${q.status}${q.blockedReason ? `(${q.blockedReason})` : ''} · ${q.title || ''}${counts ? ` · ${counts}` : ''}`);
    }
    if (recent.length) {
      lines.push(en ? 'Recently done:' : '최근 완료:');
      for (const q of recent) lines.push(`- ${q.id} · ${q.title || ''}`);
    }
    lines.push(en ? 'Use quest_get for details.' : '자세한 내용은 quest_get으로 확인하세요.');
    return lines.join('\n');
  }
  function headerOf(batchId: string) {
    return (b: Board): BatchHeader => {
      let quests: BoardQuest[] = [];
      try { quests = store?.activeByRoom?.(b.roomId) || []; } catch { quests = []; }
      const active = quests.map((q) => ({
        questId: q.id,
        status: q.status,
        open: (q.subs || []).filter((s) => (s.round === undefined || s.round === q.round) && ['queued', 'working', 'waiting'].includes(s.status)).length,
      }));
      return { batchId, active };
    };
  }
  function flush(roomId: string) {
    const b = map.get(roomId);
    if (!b) return false;
    clearTimers(b, 'debounce');
    // 정비 명령(/clear·/compact) 중에는 보내지 않는다 — 비워질 세션에 digest 없이 닿지 않게(qa1). 끝나면 afterIdle이 다시 부른다
    if (!b.rt.running || b.status !== 'idle' || b.rt.compacting || b.rt.inflight || b.rt.expired || b.rt.maintenance) return false;
    if (b.transientUntil && b.transientUntil > now()) return false;
    if (b.rt.retryTimer) return false;
    const events = pending(b);
    if (!events.length) return false;
    const batchId = 'b_' + hex(4);
    const header = headerOf(batchId)(b);
    const fallback = () => [`[batch ${batchId}]`, ...events.map((e) => `${e.type} ${e.questId || ''}`)].join('\n');
    let text: unknown;
    try {
      text = typeof deps.batchPrompt === 'function' ? deps.batchPrompt(header, events, deps.t) : fallback();
      if (typeof text !== 'string' || !text.trim()) text = fallback(); // 빈 프롬프트는 턴이 되지 않는다
    } catch (e) {
      // 던져도 이벤트가 멈추지 않게 기본 형식으로 보낸다(다음 enqueue까지 기다리지 않는다)
      log(b, '⚠️', 'qb.boards.promptFail', { error: errText(e) });
      text = fallback();
    }
    if (b.rt.needsDigest) text = digestText(b) + '\n\n' + text;
    b.rt.inflight = { batchId, eventIds: events.map((e) => e.id), events: events.slice(), count: events.length, startedAt: now(), calls: 0 };
    b.rt.inflightTimer = setT(() => { b.rt.inflightTimer = null; settle(b, 'expired'); }, INFLIGHT_MAX);
    clearTimers(b, 'idleTimer');
    setStatus(b, 'working');
    try {
      deps.writePrompt?.(b, text as string);
    } catch (e) {
      log(b, '⚠️', 'qb.boards.writeFail', { error: errText(e) });
      settle(b, 'failure');
      return false;
    }
    push(b);
    return true;
  }
  function enqueue(roomId: string, event: Partial<BoardEvent> | unknown): BoardEvent {
    const ev = (isObj(event) ? event : {}) as BoardEvent; // 아래에서 빠진 칸을 채운다
    if (typeof ev.id !== 'string' || !ev.id) ev.id = 'e_' + hex(4);
    if (typeof ev.at !== 'number') ev.at = now();
    if (typeof ev.tries !== 'number') ev.tries = 0;
    if (ev.origin !== 'human') ev.origin = 'system';
    const b = map.get(roomId);
    if (!store?.outboxOf) return ev;
    const box = outbox(roomId);
    if (box.some((x) => x.id === ev.id)) return ev;
    box.push(ev);
    touch();
    if (!b) return ev;
    if (b.stoppedByUser || b.status === 'down') return ev;
    if (!b.rt.running) {
      if ((b.status === 'sleeping' || settings().mode === 'onDemand') && !holdForBudget(ev)) queueSummon(b);
      return ev;
    }
    clearTimers(b, 'idleTimer');
    scheduleFlush(b);
    return ev;
  }

  function removeEvents(b: Board, ids: string[]) {
    const box = outbox(b.roomId);
    const set = new Set(ids);
    for (let i = box.length - 1; i >= 0; i--) if (set.has(box[i].id)) box.splice(i, 1);
    touch();
  }
  function countTurns(b: Board, events: BoardEvent[]) {
    const byQuest = new Map<string, Origin>();
    for (const e of events) {
      if (!e.questId) continue;
      const prev = byQuest.get(e.questId);
      byQuest.set(e.questId, prev === 'system' ? 'system' : e.origin === 'human' ? 'human' : 'system');
    }
    if (!byQuest.size || !store?.countTurn) return;
    try { domain(store.countTurn(b.roomId, Object.fromEntries(byQuest))); } catch (e) {
      log(b, '⚠️', 'qb.boards.countFail', { error: errText(e) });
    }
  }
  function bumpTurns(b: Board) {
    b.rt.turnsSinceClear = (b.rt.turnsSinceClear || 0) + 1;
    const day = new Date(now()).toDateString();
    b.turns = b.turns?.day === day ? { day, n: b.turns.n + 1 } : { day, n: 1 };
  }

  // 11.4 표
  function settle(b: Board, reason: string) {
    if (!SETTLE_REASONS.includes(reason)) return;
    const inf = b.rt.inflight;
    if (!inf) return;
    clearTimers(b, 'inflightTimer');
    b.rt.inflight = null;
    let zeroCallStop = false;
    if (reason === 'stop' && inf.calls < 1) {
      log(b, '⚠️', 'qb.boards.noCalls', { batchId: inf.batchId });
      reason = 'failure';
      zeroCallStop = true;
    }
    // 턴 결과(D-B3): 측정은 board.lastTurn. 화면 로그는 턴마다 한 줄(11.1 #5, D-B3b) —
    // 정상 stop은 dev4 turnLog, 인증 0건은 noCalls, transient·expired·model은 각자 로그가 이미 한 줄이므로
    // turnEnd는 그 밖의 failure(StopFailure·크래시·시작 안 됨)와 aborted에만 남긴다
    b.lastTurn = { reason: reason as SettleReason, calls: inf.calls, at: now(), zeroCallStop };
    if ((reason === 'failure' && !zeroCallStop) || reason === 'aborted') {
      log(b, '🧾', 'qb.boards.turnEnd', { reason, calls: inf.calls, batchId: inf.batchId, events: inf.count ?? inf.eventIds.length });
    }
    if (reason !== 'aborted' && reason !== 'expired' && !inf.counted) { inf.counted = true; bumpTurns(b); }
    for (const e of inf.events) if (e.questId) (b.rt.seenQuests ||= new Set()).add(e.questId); // D-B4 A
    if (reason === 'stop') {
      const used = b.recordedPrompt?.model;
      if (used && used !== b.goodModel) { b.goodModel = used; persist(); }
      removeEvents(b, inf.eventIds);
      countTurns(b, inf.events);
      b.rt.needsDigest = false;
      b.rt.transientStep = 0;
      push(b);
      return;
    }
    if (reason === 'expired') {
      // 되돌림 + 재전송 예약. 그 턴이 끝날 때까지 그 턴의 변경 호출은 계속 받는다(A-16)
      b.rt.expired = inf;
      log(b, '⏱️', 'qb.boards.inflightExpired', { batchId: inf.batchId });
      push(b);
      return;
    }
    if (reason === 'transient') {
      const step = Math.min(b.rt.transientStep || 0, TRANSIENT.length - 1);
      b.rt.transientStep = (b.rt.transientStep || 0) + 1;
      const delay = TRANSIENT[step];
      b.transientUntil = now() + delay;
      clearTimers(b, 'transientTimer');
      b.rt.transientTimer = setT(() => {
        b.rt.transientTimer = null;
        b.transientUntil = null;
        push(b);
        flush(b.roomId);
      }, delay);
      log(b, '⏳', 'qb.boards.transient', { minutes: Math.max(1, Math.ceil(delay / 60_000)) });
      push(b);
      return;
    }
    if (reason === 'model') {
      down(b, 'model');
      return;
    }
    if (reason === 'failure') {
      const box = outbox(b.roomId);
      const ids = new Set(inf.eventIds);
      const dropped: BoardEvent[] = [];
      let maxTries = 0;
      for (const ev of box) {
        if (!ids.has(ev.id)) continue;
        ev.tries = (ev.tries || 0) + 1;
        if (ev.tries >= MAX_TRIES) dropped.push(ev);
        else maxTries = Math.max(maxTries, ev.tries);
      }
      if (dropped.length) {
        removeEvents(b, dropped.map((e) => e.id));
        const quests = [...new Set(dropped.map((e) => e.questId).filter((q): q is string => !!q))];
        for (const qid of quests) {
          try { domain(store?.block?.(qid, 'boardStalled', { events: dropped.filter((e) => e.questId === qid).map((e) => e.type) })); }
          catch (e) { log(b, '⚠️', 'qb.boards.blockFail', { error: errText(e) }); }
        }
        log(b, '🛑', 'qb.boards.dropped', { count: dropped.length });
      } else touch();
      if (maxTries > 0 && box.some((e) => ids.has(e.id))) {
        const delay = BACKOFF[Math.min(maxTries - 1, BACKOFF.length - 1)] ?? 0;
        clearTimers(b, 'retryTimer');
        b.rt.retryTimer = setT(() => { b.rt.retryTimer = null; flush(b.roomId); }, delay);
      }
      push(b);
      return;
    }
    // aborted: 되돌림, tries 그대로
    push(b);
  }

  // 쉬게 된 뒤: 모델 변경 대기·재전송·정리 타이머
  function afterIdle(b: Board) {
    if (!b.rt.running || b.status !== 'idle') return;
    if (b.modelPending && !b.rt.inflight && !b.rt.expired) { renew(b); return; }
    if (b.launchPending && !b.rt.inflight && !b.rt.expired && !b.rt.maintenance && !b.rt.compacting) { relaunch(b); return; }
    if (pending(b).length) { scheduleFlush(b); return; }
    if (b.rt.maintenance) return; // 정비 명령(/compact·/clear)이 끝날 때까지 다시 보내지 않는다
    if (typeof b.hp === 'number' && b.hp < HP_COMPACT && !b.rt.compacting) {
      startMaint(b, '/compact');
      return;
    }
    armTidy(b);
  }
  function resetTidy(b: Board) {
    b.rt.turnsSinceClear = 0;
    b.rt.seenQuests = new Set();
  }
  const ENDED = new Set(['done', 'cancelled', 'failed']);
  // D-B4 A·B 중 지금 맞는 기준 → 'quests' | 'turns' | null
  function quickTidy(b: Board, active: BoardQuest[]): { why: 'quests' | 'turns'; count: number } | null {
    if (!b.hasHistory) return null;
    const s = settings();
    const needQuests = Number.isInteger(s.clearAfterQuests) ? s.clearAfterQuests as number : 3;
    const needTurns = Number.isInteger(s.clearAfterTurns) ? s.clearAfterTurns as number : 40;
    if (active.length === 0) {
      let ended = 0;
      for (const qid of b.rt.seenQuests || []) {
        let q: BoardQuest | null = null;
        try { q = store?.get?.(qid) ?? null; } catch { q = null; }
        if (!q || ENDED.has(q.status)) ended++;
      }
      if (ended >= needQuests) return { why: 'quests', count: ended };
    }
    if ((b.rt.turnsSinceClear || 0) >= needTurns && !active.some((q) => q.status === 'planning')) {
      return { why: 'turns', count: b.rt.turnsSinceClear! };
    }
    return null;
  }
  function activeOf(b: Board): BoardQuest[] {
    try { return store?.activeByRoom?.(b.roomId) || []; } catch { return []; }
  }
  // 정비 명령 시작·끝. 끝 신호(SessionStart·PostCompact·Stop·idle_prompt)가 MAINT_MAX 안에 안 오면 스스로 푼다 —
  // 묶음이 영영 막히지 않게. /clear였으면 실제로 지워졌는지 모르므로 다음 묶음에 digest를 붙인다
  function startMaint(b: Board, cmd: string) {
    b.rt.maintenance = cmd;
    clearTimers(b, 'maintTimer');
    b.rt.maintTimer = setT(() => {
      b.rt.maintTimer = null;
      if (b.rt.maintenance !== cmd) return;
      b.rt.maintenance = null;
      b.rt.needsDigest = true;
      if (cmd === '/clear') resetTidy(b); // 정리된 것으로 본다 — 끝 신호가 계속 안 와도 /clear를 되풀이하지 않게
      log(b, '⚠️', 'qb.boards.maintTimeout', { cmd });
      afterIdle(b);
    }, MAINT_MAX);
    try { deps.writeCommand?.(b, cmd); } catch { clearMaint(b); }
  }
  function clearMaint(b: Board) {
    b.rt.maintenance = null;
    clearTimers(b, 'maintTimer');
  }
  function sendClear(b: Board, quick: { why: string; count: number } | null) {
    if (quick) log(b, '🧹', 'qb.boards.tidyClear', quick);
    startMaint(b, '/clear');
  }
  // 쉬는 동안의 정리(11.8, D-B4): 활성 퀘스트가 없을 때 onDemand면 절전, 아니면 /clear. A·B 기준이 맞으면 1분 뒤 /clear.
  // 퀘스트가 게시판 턴 없이 끝날 수 있으므로(사람의 confirmQuest 등) 활성이 있으면 1분마다 다시 보고, 활성이 0이 된 때부터 10분(onDemand면 절전 대기)을 잰다
  function armTidy(b: Board) {
    clearTimers(b, 'idleTimer');
    const onDemand = settings().mode === 'onDemand';
    const activeNow = activeOf(b);
    const quickNow = quickTidy(b, activeNow);
    // 활성이 있는 동안은 1분마다 다시 본다(퀘스트가 게시판 턴 없이 끝나도 A·10분 규칙이 제때 시작되게)
    const poll = !quickNow && activeNow.length > 0;
    b.rt.idleTimer = setT(() => {
      b.rt.idleTimer = null;
      if (!b.rt.running || b.status !== 'idle' || pending(b).length || b.rt.inflight || b.rt.expired || b.rt.maintenance) return;
      const active = activeOf(b);
      const quick = quickTidy(b, active);
      if (quick) { sendClear(b, quick); return; }
      if (quickNow || poll) { armTidy(b); return; } // 짧은 타이머였는데 기준이 풀렸거나 활성 확인 → 다시 판단
      if (active.length > 0) { armTidy(b); return; }
      if (settings().mode === 'onDemand') { sleep(b); return; }
      if (!b.hasHistory) return; // 비어 있는 대화는 정리할 것이 없다
      sendClear(b, null);
    }, quickNow || poll ? CLEAR_QUICK : onDemand ? SLEEP_AFTER : CLEAR_AFTER);
  }
  function sleep(b: Board) {
    log(b, '💤', 'qb.boards.sleep', { room: b.room?.name || b.roomId });
    dismiss(b, () => { setStatus(b, 'sleeping'); push(b); });
  }

  // ── hook
  function onHook(roomId: string, ev: HookEvent = {}) {
    const b = map.get(roomId);
    if (!b) return;
    const name = ev.hook_event_name || ev.event;
    switch (name) {
      case 'SessionStart': {
        if (typeof ev.session_id === 'string' && ev.session_id && ev.session_id !== b.sessionId) {
          b.sessionId = ev.session_id;
          if (b.recordedPrompt) b.recordedPrompt = { ...b.recordedPrompt, sessionId: b.sessionId };
          if (ev.source === 'clear') b.hasHistory = false;
          persist();
        }
        if (ev.source === 'clear') resetTidy(b);
        if (ev.source === 'clear' || ev.source === 'compact') {
          b.rt.needsDigest = true;
          b.hp = null; // 옛 잔량으로 다시 /compact하지 않게. 다음 상태줄이 다시 알려 준다
          b.rt.compacting = false;
          b.recordedPrompt = { sessionId: b.sessionId, ...launchTarget(b), at: now() };
          persist();
        }
        clearMaint(b);
        if (b.status === 'booting' || b.status === 'offline' || (b.status === 'waiting' && b.waitingKind === 'trust')
          || (b.status === 'working' && !b.rt.inflight)) setStatus(b, 'idle');
        push(b);
        afterIdle(b);
        return;
      }
      case 'UserPromptSubmit': {
        if (!b.hasHistory) { b.hasHistory = true; persist(); }
        if (b.rt.maintenance) return; // 정비 명령 자체의 제출. 끝(SessionStart·PostCompact·Stop·idle_prompt)에서 푼다
        if (!b.rt.inflight) {
          // 서버 묶음이 아닌 턴 = 외부 입력(E21). 변경 도구는 board-api가 inflight로 거른다
          b.rt.external = true;
          log(b, '⌨️', 'qb.boards.external', { room: b.room?.name || b.roomId });
        }
        clearTimers(b, 'idleTimer');
        setStatus(b, 'working');
        push(b);
        return;
      }
      case 'Stop': {
        b.rt.external = false;
        clearMaint(b);
        if (b.rt.inflight) settle(b, 'stop');
        if (b.rt.expired) b.rt.expired = null; // 되돌린 턴이 실제로 끝났다
        resetBackoff(b.id);
        if (b.status === 'down' || b.status === 'sleeping') return;
        setStatus(b, 'idle');
        push(b);
        afterIdle(b);
        return;
      }
      case 'StopFailure': {
        b.rt.external = false;
        const err = ev.error;
        const reason: SettleReason = TRANSIENT_ERRORS.includes(err) ? 'transient' : err === 'model_not_found' ? 'model' : 'failure';
        // 30분 안전장치로 되돌린 턴이 실패로 끝났으면 그 사유도 반영한다(사용 한도 대기·tries)
        if (!b.rt.inflight && b.rt.expired) b.rt.inflight = b.rt.expired;
        b.rt.expired = null;
        if (reason === 'model') {
          if (b.rt.inflight) settle(b, 'model');
          else down(b, 'model');
          return;
        }
        if (b.rt.inflight) settle(b, reason);
        if (b.status === 'down' || b.status === 'sleeping') return;
        setStatus(b, 'idle');
        push(b);
        if (reason !== 'transient') afterIdle(b);
        return;
      }
      case 'PostToolUseFailure': {
        if (ev.is_interrupt && b.rt.inflight) {
          settle(b, 'aborted');
          setStatus(b, 'idle');
          push(b);
          afterIdle(b);
        }
        return;
      }
      case 'SessionEnd': {
        if (b.rt.inflight) settle(b, 'aborted');
        if (b.rt.expired) b.rt.expired = null;
        if (b.status !== 'down' && b.status !== 'sleeping') setStatus(b, 'idle');
        push(b);
        return;
      }
      case 'Notification': {
        const type = ev.notification_type;
        if (type === 'permission_prompt') {
          setStatus(b, 'waiting');
          b.waitingKind = 'permission';
          b.waitingMessage = typeof ev.message === 'string' ? ev.message.slice(0, 200) : null;
          push(b);
        } else if (type === 'idle_prompt') {
          // hook 없이 끝난 턴(터미널에서 거절 등) → idle_prompt 정리 = aborted
          if (b.rt.inflight) settle(b, 'aborted');
          if (b.rt.expired) b.rt.expired = null;
          clearMaint(b);
          if (b.status === 'working' || b.status === 'waiting') { setStatus(b, 'idle'); push(b); afterIdle(b); }
        }
        return;
      }
      case 'PermissionRequest': {
        setStatus(b, 'waiting');
        b.waitingKind = 'permission';
        b.waitingMessage = typeof ev.tool_name === 'string' ? ev.tool_name : null;
        push(b);
        return;
      }
      case 'PreCompact': {
        b.rt.compacting = true;
        return;
      }
      case 'PostCompact': {
        b.rt.compacting = false;
        b.rt.needsDigest = true;
        b.hp = null;
        clearMaint(b);
        if (b.status === 'working' && !b.rt.inflight) setStatus(b, 'idle');
        push(b);
        afterIdle(b);
        return;
      }
      default:
        return;
    }
  }

  function onExit(roomId: string, { byApp = false }: { byApp?: boolean; code?: number | null } = {}) {
    const b = map.get(roomId);
    if (!b) return;
    const wasRunning = b.rt.running;
    b.rt.running = false;
    b.rt.compacting = false;
    b.rt.external = false;
    clearTimers(b, 'idleTimer', 'retryTimer', 'debounce');
    const app = byApp || b.rt.dismissed;
    if (b.rt.inflight) settle(b, app ? 'aborted' : 'failure');
    b.rt.expired = null;
    revoke(b);
    if (app) {
      const after = b.rt.afterExit;
      b.rt.dismissed = false;
      b.rt.afterExit = null;
      if (b.status !== 'down' && b.status !== 'sleeping') setStatus(b, 'offline');
      push(b);
      if (after) after();
      // down(model) 뒤 퇴근이 끝나기 전에 모델을 바꿨으면(requestRenew가 running이라 modelPending만 켰다) 여기서 다시 출근(qa1 경합)
      if (!b.rt.running && b.status === 'down' && b.downReason === 'model' && b.modelPending) renew(b);
      return;
    }
    if (!wasRunning && b.status === 'down') return;
    log(b, '💥', 'qb.boards.crash', { room: b.room?.name || b.roomId });
    crashed(b);
  }

  function onTrust(roomId: string, accepted: unknown) {
    const b = map.get(roomId);
    if (!b) return;
    if (accepted) {
      if (b.status === 'waiting' && b.waitingKind === 'trust') setStatus(b, 'booting');
      push(b);
      return;
    }
    down(b, 'trust');
  }
  function onWaiting(roomId: string, kind: string | null | undefined, message?: WaitingMessage | null) {
    const b = map.get(roomId);
    if (!b) return;
    if (kind) {
      setStatus(b, 'waiting');
      b.waitingKind = kind;
      b.waitingMessage = message ?? null;
    } else if (b.status === 'waiting') {
      setStatus(b, b.rt.inflight ? 'working' : 'idle');
    }
    push(b);
  }
  function onInput(roomId: string) {
    const b = map.get(roomId);
    if (b) b.rt.external = true;
  }
  function onContext(roomId: string, { hp }: { hp?: unknown } = {}) {
    const b = map.get(roomId);
    if (!b || typeof hp !== 'number') return;
    const changed = b.hp !== hp;
    b.hp = hp;
    if (changed) push(b); // 화면의 게시판 HP(11.13 board.hp)
    if (hp < HP_COMPACT && b.status === 'idle') afterIdle(b);
  }

  // ── 목록
  function make(roomId: string, room: BoardRoom | null | undefined): Board {
    const e = saved.boards[roomId] as BoardEntry | undefined;
    const b: Board = {
      id: boardIdOf(roomId),
      roomId,
      room: room || null,
      sessionId: e?.sessionId || randomUUID(),
      hasHistory: !!e?.hasHistory,
      model: e?.model,
      stoppedByUser: !!e?.stoppedByUser,
      goodModel: e?.goodModel || null,
      recordedPrompt: e?.recordedPrompt || null,
      status: e?.stoppedByUser ? 'down' : 'offline',
      downReason: e?.stoppedByUser ? 'user' : null,
      waitingKind: null,
      waitingMessage: null,
      transientUntil: null,
      modelPending: false,
      launchPending: false,
      dirsPending: false,
      locksPending: false,
      readScopeLimited: false,
      hp: null,
      turns: null,
      lastTurn: null,
      rt: { running: false, inflight: null, expired: null, needsDigest: false, compacting: false, external: false,
        maintenance: null, dismissed: false, afterExit: null, forceNew: false, secret: null, secretFile: null, transientStep: 0 },
    };
    if (!b.model) delete b.model;
    return b;
  }
  function ensure(roomId: string, room?: BoardRoom | null) {
    if (typeof roomId !== 'string' || !roomId) return undefined;
    let b = map.get(roomId);
    if (b) { if (room) b.room = room; return b; }
    b = make(roomId, room);
    map.set(roomId, b);
    persist();
    push(b);
    if (started) bootOne(b);
    return b;
  }
  function remove(roomId: string) {
    const b = map.get(roomId);
    if (!b) return;
    scheduler.remove(b.id);
    clearTimers(b, 'debounce', 'retryTimer', 'idleTimer', 'transientTimer', 'inflightTimer');
    if (b.rt.inflight) settle(b, 'aborted');
    if (b.rt.running) { b.rt.dismissed = true; try { deps.kill?.(b); } catch { /* 이미 끝남 */ } }
    revoke(b);
    saved.boards[roomId] = entryOf(b);
    map.delete(roomId);
    writeNow();
  }
  function purge(roomId: string) {
    if (!ROOM_ID_RE.test(String(roomId))) return; // 폴더를 지우므로 경로가 될 수 있는 값은 받지 않는다
    if (map.has(roomId)) remove(roomId);
    try { deps.revokeSecret?.(roomId); } catch { /* 지울 것이 없다 */ }
    delete saved.boards[roomId];
    crashes.delete(boardIdOf(roomId));
    writeNow();
    if (dataDir) { try { rmSync(join(dataDir, 'boards', roomId), { recursive: true, force: true }); } catch { /* 없음 */ } }
  }

  // 출근 시작 규칙 하나: 정지 기록 → down(user), onDemand + 보낼 것 없음 → sleeping, 그 밖 → 차례 출근
  function bootOne(b: Board) {
    if (b.stoppedByUser) { if (b.status !== 'down') down(b, 'user'); else push(b); return; }
    if (b.status === 'down' || b.rt.running) return;
    if (settings().mode === 'onDemand' && !pending(b).length) { setStatus(b, 'sleeping'); push(b); return; }
    queueSummon(b);
  }
  function startAll() {
    started = true;
    for (const b of map.values()) bootOne(b);
    checkResident();
  }

  // ── 인증
  function authenticate(secret: unknown) {
    if (typeof secret !== 'string' || !secret) return null;
    const got = Buffer.from(secret);
    for (const b of map.values()) {
      if (!b.rt.secret) continue;
      const want = Buffer.from(b.rt.secret);
      if (want.length === got.length && timingSafeEqual(want, got)) return b.roomId;
    }
    return null;
  }
  function onHello(roomId: string) {
    const b = map.get(roomId);
    if (!b?.rt.secretFile) return;
    try { unlinkSync(b.rt.secretFile); } catch { /* 이미 없다 */ }
    b.rt.secretFile = null;
  }

  // ── 제어
  function controlOne(b: Board, action: string) {
    if (action === 'stop') {
      b.stoppedByUser = true;
      persist();
      down(b, 'user');
      return;
    }
    const wasStopped = b.stoppedByUser;
    b.stoppedByUser = false;
    persist();
    crashes.delete(b.id);
    if (b.status === 'down') setStatus(b, 'offline');
    if (action === 'restart' && b.rt.running) {
      dismiss(b, () => queueSummon(b));
      push(b);
      return;
    }
    if (!b.rt.running) {
      scheduler.remove(b.id);
      queueSummon(b, { force: true });
    }
    if (wasStopped) log(b, '▶️', 'qb.boards.started', { room: b.room?.name || b.roomId });
    push(b);
  }
  function control(target: string, action: string): { ok: boolean; error?: string } {
    if (!['start', 'stop', 'restart'].includes(action)) return { ok: false, error: 'qb.boards.badAction' };
    if (target === 'all') { for (const b of map.values()) controlOne(b, action); return { ok: true }; }
    const b = map.get(target);
    if (!b) return { ok: false, error: 'qb.boards.noBoard' };
    controlOne(b, action);
    return { ok: true };
  }
  function setModel(roomId: string | null | undefined, model: string | null | undefined): { ok: boolean; error?: string } {
    if (model !== null && model !== undefined && !isValidModel(model)) return { ok: false, error: 'qb.boards.badModel' };
    if (roomId === null || roomId === undefined) {
      for (const b of map.values()) if (!b.model) requestRenew(b);
      return { ok: true };
    }
    const b = map.get(roomId);
    if (!b) return { ok: false, error: 'qb.boards.noBoard' };
    if (model) b.model = model; else delete b.model;
    persist();
    requestRenew(b);
    return { ok: true };
  }
  function onSettingsChanged(prev: BoardsSettings = {}, next: BoardsSettings = {}) {
    if (prev.model !== next.model) setModel(null, null);
    if (prev.mode !== next.mode) {
      for (const b of map.values()) {
        if (next.mode === 'always' && b.status === 'sleeping') queueSummon(b);
        else if (next.mode === 'onDemand' && b.status === 'idle') afterIdle(b);
      }
    }
  }
  function onRoomChanged(roomId: string, info: { room?: BoardRoom | null; locksPending?: unknown; dirsPending?: unknown; readScopeLimited?: unknown } = {}) {
    const b = map.get(roomId);
    if (!b) return;
    if (info.room) b.room = info.room;
    for (const k of ['locksPending', 'dirsPending', 'readScopeLimited'] as const) if (k in info) b[k] = !!info[k];
    push(b);
  }
  function onPromptChanged() {
    for (const b of map.values()) requestRenew(b);
  }
  // 같은 대화(--resume)로 다시 출근해 새 실행 인자를 쓴다(D-B5). renew와 달리 forceNew·digest 없음
  function relaunch(b: Board) {
    b.launchPending = false;
    log(b, '🔁', 'qb.boards.relaunch', { room: b.room?.name || b.roomId });
    dismiss(b, () => queueSummon(b));
  }
  function onLaunchChanged(roomId: string): { ok: boolean; error?: string; relaunch?: 'now' | 'afterTurn' | 'nextStart' } {
    const b = map.get(roomId);
    if (!b) return { ok: false, error: 'qb.boards.noBoard' };
    if (!b.rt.running) return { ok: true, relaunch: 'nextStart' }; // 다음 출근 인자가 새로 만들어진다
    if (b.modelPending) return { ok: true, relaunch: 'afterTurn' }; // 새 대화로 다시 출근할 때 함께 적용
    b.launchPending = true;
    const quiet = (b.status === 'idle' || b.status === 'booting') && !b.rt.inflight && !b.rt.expired
      && pending(b).length === 0 && !b.rt.compacting && !b.rt.maintenance;
    if (quiet) { relaunch(b); return { ok: true, relaunch: 'now' }; }
    return { ok: true, relaunch: 'afterTurn' };
  }

  function watchable(roomId: string) {
    const b = map.get(roomId);
    if (!b) return false;
    if (b.status === 'down' || b.status === 'sleeping') return false;
    if (b.transientUntil && b.transientUntil > now()) return false;
    return true;
  }

  load();

  return {
    scheduler,
    backoff,
    resetBackoff,
    ensure,
    remove,
    purge,
    get: (roomId: string) => map.get(roomId),
    list: () => [...map.values()],
    publicBoard: (roomId: string) => (map.has(roomId) ? publicOf(map.get(roomId)!) : null),
    publicList: () => [...map.values()].map(publicOf),
    startAll,
    watchable,
    onHook,
    onExit,
    onTrust,
    onWaiting,
    onInput,
    onContext,
    enqueue,
    flush,
    inflight(roomId: string): Inflight | null {
      const b = map.get(roomId);
      if (!b) return null;
      if (b.rt.inflight) return b.rt.inflight;
      if (b.rt.expired) return { ...b.rt.expired, expired: true };
      return null;
    },
    noteCall(roomId: string) {
      const b = map.get(roomId);
      if (!b) return;
      if (b.rt.inflight) b.rt.inflight.calls++;
      else if (b.rt.expired) b.rt.expired.calls++;
    },
    settleBoardTurn(roomId: string, reason: SettleReason | string) {
      const b = map.get(roomId);
      if (b) settle(b, reason);
    },
    humanOnly(roomId: string, questId: unknown) {
      const b = map.get(roomId);
      const inf = b?.rt.inflight || b?.rt.expired;
      if (!inf || !questId) return false;
      const evs = inf.events.filter((e) => e.questId === questId);
      return evs.length > 0 && evs.every((e) => e.origin === 'human');
    },
    digest: (roomId: string) => (map.has(roomId) ? digestText(map.get(roomId)!) : ''),
    authenticate,
    onHello,
    control,
    setModel,
    onSettingsChanged,
    onRoomChanged,
    onPromptChanged,
    onLaunchChanged,
    load,
    flushNow: writeNow,
  };
}
