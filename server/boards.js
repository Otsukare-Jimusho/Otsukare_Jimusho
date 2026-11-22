// 게시판 담당 세션의 수명주기 · outbox (기획서 11.4·11.8·11.15 적용·6.6 적용 시점·11.1 #16·digest)
// 이 모듈은 index.js를 import하지 않는다. 필요한 것은 모두 deps로 받는다(contracts.md 원칙).
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
//
// 식별자: 게시판 id = 'board:' + roomId (로비는 'board:lobby'). 아래 API의 인자는 모두 roomId다.
//
// createBoards(deps) → boards
//   deps = {
//     store,                     // dev2 퀘스트 저장소: outboxOf(roomId) → Event[](배열 참조, 직접 고친다), touch(),
//                                //   countTurn(roomId, { [questId]: 'human'|'system' }), block(questId, reason, info),
//                                //   activeByRoom(roomId), publicQuest(q)  (digest용)
//     dataDir,                   // boards.json, boards/<roomId>/ 가 들어갈 곳
//     settings: () => boardSettings,   // board-settings.js readBoardSettings 결과를 돌려주는 함수(매번 최신)
//     spawn(board, launch),      // dev4: PTY를 띄운다. launch = { sessionId, resume: boolean, model, promptRev, lang,
//                                //   secretFile }. 실행 인자 조립은 dev4가 dev1 boardSummonArgs로 한다.
//     kill(board),               // dev4: PTY를 끈다(앱이 끄는 종료 → onExit에 byApp:true로 돌아와야 한다)
//     writePrompt(board, text),  // dev4: sanitizePaste를 거친 붙여 넣기 + Enter
//     writeCommand(board, cmd),  // dev4: 정비 명령('/clear'|'/compact'). inflight·tries·턴 예산과 무관(A-8)
//     issueSecret(roomId) → { secret, file },  revokeSecret(roomId)   // dev1 board-secret.js를 dev4가 감싸서 준다
//     batchPrompt({ batchId, active:[{questId,status,open}] }, events, t) → string,  // dev1 board-prompt.js 담당(합의)
//     promptRev: () => BOARD_PROMPT_REV,  lang: () => 서버 언어
//     now, setTimeout, clearTimeout,          // 가짜 시계 주입용
//     log(icon, msg, extra),                  // 로그 한 줄
//     broadcast(publicBoard),                 // {type:'board', board} 방송(dev4가 감싼다)
//     env = process.env,                      // JIMUSHO_BOARD_BACKOFF_MS="5000,30000,120000" 등
//   }
//
// ─ 게시판 목록
//   ensure(roomId, room) → board        방이 생기거나 서버가 시작될 때. 이미 있으면 room 정보만 갱신. 출근은 하지 않는다.
//   remove(roomId)                      방 삭제: 퇴근(aborted) + 비밀값 무효 + Map에서 뺀다. boards.json 기록은 남긴다(복원용)
//   purge(roomId)                       영구 삭제: boards.json 기록과 boards/<roomId>/ 까지 지운다
//   get(roomId) → board | undefined     board = { id, roomId, room, sessionId, hasHistory, model, stoppedByUser,
//                                         recordedPrompt, status, downReason, rt }  (rt는 저장하지 않는 런타임)
//   list() → board[]
//   publicBoard(roomId) → PublicBoard   = 기획서 11.13 `board` 객체:
//     { roomId, status: 'offline'|'booting'|'idle'|'working'|'waiting'|'sleeping'|'down',
//       waitingKind: null|'trust'|'permission', waitingMessage: string|null,
//       downReason: null|'crash'|'trust'|'model'|'user', transientUntil: number|null(ms epoch),
//       model: string (해석된 값, 'default' 포함), modelPending: boolean, dirsPending: boolean,
//       readScopeLimited: boolean, turnsToday: number, hp: number|null }
//   publicList() → PublicBoard[]        snapshot.boards
//   startAll()                          서버 시작(listen 콜백 안): 차례 출근. stoppedByUser는 건너뛰고 down(user).
//                                       mode='onDemand'면 outbox가 빈 게시판은 sleeping으로 둔다.
//
// ─ 수명 (dev4가 hook·PTY 사건을 그대로 넘긴다)
//   onHook(roomId, ev)                  ev = { event: 'SessionStart'|'UserPromptSubmit'|'Stop'|'StopFailure'|'SessionEnd'
//                                         |'Notification'|'PreCompact'|'PostCompact'|'PermissionRequest', ...payload }
//                                       StopFailure는 ev.error('rate_limit'|'overloaded'|'server_error'|'model_not_found'|…)
//                                       SessionStart는 ev.source('startup'|'resume'|'clear'|'compact'), ev.session_id
//   onExit(roomId, { code, byApp })     byApp: 앱이 kill한 종료. 아니면 크래시로 본다(코드 0 포함, E7)
//   onTrust(roomId, accepted)           폴더 신뢰 응답. 거부면 바로 down(trust)
//   onInput(roomId)                     사람이 게시판 터미널에 직접 입력 → 다음 턴은 '외부 입력' 턴(external)
//   크래시 백오프: JIMUSHO_BOARD_BACKOFF_MS(기본 5000,30000,120000). 10분 안에 3번이면 down(crash).
//   down 사유: 'crash' | 'trust' | 'model' | 'user'. down 중에는 outbox를 비우지 않는다.
//
// ─ outbox (11.4)
//   이벤트 모양(contracts 1.1): { id, type, origin: 'human'|'system', questId?, subId?, taskRev?, at, tries, data? }
//     id = 'e_' + 무작위 8hex. tries는 0에서 시작. enqueue가 id·at·tries를 채운다(넘겨 온 값이 있으면 그대로).
//   enqueue(roomId, event) → event      store.outboxOf(roomId)에 push + store.touch(). 300ms 디바운스 뒤 flush.
//                                       onDemand·sleeping이면 출근시킨다. stoppedByUser면 쌓아 두기만 한다.
//   flush(roomId)                       쉬는 중(idle) + 압축 중 아님 + inflight 없음 + down 아님일 때만:
//                                       미전달분 전부를 batchPrompt 한 개로 writePrompt. needsDigest면 맨 앞에 digest.
//                                       rt.inflight = { batchId:'b_xxxx', eventIds:[], startedAt, calls:0, humanByQuest }
//                                       D-Z4: store.get(questId)가 blocked(budget)인 퀘스트의 origin='system' 이벤트는
//                                       outbox에 남겨 두고 이번 묶음에서 뺀다(human은 보낸다). `계속` 뒤 다음 flush에 실린다.
//                                       → store.get(questId) → { status, blockedReason } 이 필요하다(dev2).
//                                       origin은 만드는 쪽(dev2·dev6)이 D-Z12 목록대로 채운다. boards는 판정하지 않는다.
//   inflight(roomId) → rt.inflight | null   (dev3 board-api 턴 검증. 30분 안전장치로 되돌린 턴도 그 턴이 끝날 때까지
//                                           { …, expired:true }로 돌려준다 — A-16)
//   noteCall(roomId)                    인증된 /board/api 호출 1건(hello 제외). rt.inflight.calls++
//   settleBoardTurn(roomId, reason)     reason: 'stop'|'transient'|'model'|'failure'|'aborted'|'expired' (11.4 표)
//     stop      : calls ≥ 1 → 확정(outbox에서 제거, store.countTurn). calls = 0 → failure로 처리
//     transient : 되돌림, tries 그대로, transientUntil = 30s→2m→5m→10m→30m(상한)
//     model     : 되돌림, tries 그대로, down(model)
//     failure   : 되돌림, tries+1. 3이 된 이벤트는 버리고 그 questId에 store.block(questId, 'boardStalled')
//     aborted   : 되돌림, tries 그대로
//     expired   : 30분 안전장치(inflight.startedAt + 30분). 되돌림 + 재전송 예약, tries 그대로
//   사람 턴 판정: 확정된 묶음의 이벤트를 questId별로 묶어, 전부 origin='human'이면 'human', 아니면 'system'.
//     questId 없는 이벤트는 세지 않는다. → store.countTurn(roomId, map)
//   humanOnly(roomId, questId) → boolean   지금 inflight 묶음에서 그 퀘스트 이벤트가 전부 human인지
//                                           (dev3: quest_plan을 plan.used에서 뺄지 판정)
//
// ─ 인증 (dev1 board-secret.js 사용, 11.3)
//   authenticate(secret) → roomId | null    출근마다 새로 발급된 비밀값과 비교(timingSafeEqual)
//   onHello(roomId)                         첫 hello 성공 → 1회용 비밀 파일 삭제(dev4가 board-api에서 부른다)
//
// ─ 제어
//   control(roomId | 'all', action: 'start'|'stop'|'restart') → { ok, error? }
//     stop: stoppedByUser=true 저장 + 퇴근(aborted) + down(user). start/restart: stoppedByUser 해제 + (재)출근
//   setModel(roomId | null, model | null) → { ok, error? }
//     roomId=null이면 전역 변경이 일어난 뒤 영향 받는 게시판을 다시 출근시키는 용도(값 저장은 board-settings + dev4).
//     방별 값 저장은 boards.json. model=null이면 방별 값 삭제(전역 따름).
//     적용: 쉬는 중이고 outbox·inflight가 비었으면 즉시 새 대화 + digest, 아니면 modelPending → Stop 뒤.
//   onSettingsChanged(prev, next)       mode·model 변경 반영(mode는 다음 유휴 시점부터)
//   onRoomChanged(roomId, { locks?, dirs? })   locksPending·dirsPending 표시(다음 출근부터 적용)
//   새 대화 조건(--resume 유지 = AC17): 저장된 recordedPrompt의 { model, promptRev, lang }가 지금 값과 모두 같으면 resume,
//     하나라도 다르면 새 sessionId + needsDigest.
//
// ─ 차례 출근 (11.8 ③, 11.19 동료 출근도 사용)
//   scheduler = { add(key, fn, { delayMs }?), has(key), remove(key), size() }
//     0.5~1초 간격(JIMUSHO_SUMMON_GAP_MS, 기본 700)으로 하나씩 fn(). 같은 key가 이미 있으면 add는 false(중복 없음).
//     delayMs: 그 시간 뒤에 줄을 선다. 크래시 백오프(게시판·동료 모두)는 이것으로 건다 → 대기 중에도 has(key)가 참(D-Z17).
//     key는 게시판 'board:<roomId>', 동료 agentId. fn이 던져도 큐는 멈추지 않는다(log).
//   backoff(key, { onGiveUp }) → { scheduled: boolean, delayMs, attempt }   크래시 백오프 계산 + scheduler.add(delay).
//     게시판과 동료(11.19 크래시 재출근)가 같은 규칙을 쓴다: 5s→30s→2m, 10분 안에 3번이면 scheduled:false + onGiveUp().
//     resetBackoff(key): 정상 출근(SessionStart 뒤 첫 Stop 등) 때 카운터 초기화.
//
// ─ 저장: data/boards.json  { version: 1, boards: { [roomId]: { sessionId, hasHistory, model?, stoppedByUser?,
//     recordedPrompt: { sessionId, model, promptRev, lang, at } } } }
//   게시판 전용 정규화(11.1 #16): normalizeRecord(recorded-prompt.js)는 쓰지 않는다.
//   load() / flushNow()                 load는 createBoards 안에서 1번. 저장은 200ms 디바운스, 종료 때 flushNow.
//
// ─ 컨텍스트 정리(11.8): 활성 퀘스트 0 + idle + outbox 빔 + 10분 → writeCommand('/clear').
//   HP < 30% + idle → writeCommand('/compact'). compact·clear 뒤 needsDigest.
//   상주 권장 기준(maxResident) 초과 시 1번만 log + broadcast 안내.
//
// 오류: 모르는 roomId → 조용히 무시(undefined/null/{ok:false,error:'qb.boards.noBoard'}). 던지지 않는다.
// ─────────────────────────────────────────────────────────────────────────────

export const BOARD_ID_PREFIX = 'board:';
export const boardIdOf = (roomId) => BOARD_ID_PREFIX + roomId;
export const roomIdOfBoard = (id) =>
  typeof id === 'string' && id.startsWith(BOARD_ID_PREFIX) ? id.slice(BOARD_ID_PREFIX.length) : null;

export const BOARD_STATUSES = Object.freeze(['offline', 'booting', 'idle', 'working', 'waiting', 'sleeping', 'down']);
export const DOWN_REASONS = Object.freeze(['crash', 'trust', 'model', 'user']);
export const SETTLE_REASONS = Object.freeze(['stop', 'transient', 'model', 'failure', 'aborted', 'expired']);
export const MAX_TRIES = 3;

// 차례 출근 큐 — W0 뼈대(아무것도 실행하지 않는다)
export function createScheduler(_deps = {}) {
  return {
    add(_key, _fn, _opts) { return false; },
    has(_key) { return false; },
    remove(_key) { return false; },
    size() { return 0; },
  };
}

// W0 뼈대: 모든 함수는 아무 일도 하지 않는다. 본 구현은 W1.
export function createBoards(deps = {}) {
  const scheduler = createScheduler(deps);
  const none = { ok: false, error: 'qb.boards.notImplemented' };
  return {
    scheduler,
    backoff(_key, _opts) { return { scheduled: false, delayMs: 0, attempt: 0 }; },
    resetBackoff(_key) {},
    ensure(_roomId, _room) { return undefined; },
    remove(_roomId) {},
    purge(_roomId) {},
    get(_roomId) { return undefined; },
    list() { return []; },
    publicBoard(_roomId) { return null; },
    publicList() { return []; },
    startAll() {},
    onHook(_roomId, _ev) {},
    onExit(_roomId, _info) {},
    onTrust(_roomId, _accepted) {},
    onInput(_roomId) {},
    enqueue(_roomId, event) { return event; },
    flush(_roomId) {},
    inflight(_roomId) { return null; },
    noteCall(_roomId) {},
    settleBoardTurn(_roomId, _reason) {},
    humanOnly(_roomId, _questId) { return false; },
    authenticate(_secret) { return null; },
    onHello(_roomId) {},
    control(_target, _action) { return none; },
    setModel(_roomId, _model) { return none; },
    onSettingsChanged(_prev, _next) {},
    onRoomChanged(_roomId, _info) {},
    load() {},
    flushNow() {},
  };
}
