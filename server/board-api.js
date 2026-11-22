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
// TOOLS: 조회 READ_TOOLS = ['roster','quest_list','quest_get'], 변경 WRITE_TOOLS = ['quest_plan','assign','cancel_sub','quest_update']
//        특수 'hello': MCP 자식이 기동 직후 1번 부른다. 인증만 하고 boards.onHello(roomId)(비밀 파일 삭제, dev5) → result { roomId }
//                      noteCall은 하지 않는다(11.3 "출근 때의 hello는 제외")
// LOBBY_ROSTER_MAX = 30
//
// createBoardApi({ store, boards, rosterOf, now, settings }) → { handle }
//   store    : dev2 createQuestStore — get, activeByRoom, byRoom, publicQuest, applyPlan, createSub, cancelSub, boardUpdate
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
//   quest_get({ questId }) → { quest }   publicQuest + 요약 전문 + 타임라인 + 지난 차수 sub(조회 전용)
//   quest_plan({ questId, rev, items }) → { rev, changed: key[], budgetLeft }
//     받는 상태: planning · blocked(question|planApproval|noAdventurer)만(D-Z15, 아니면 'badStatus')
//     validatePlan → store.applyPlan(questId, items, { rev, humanTurn }). humanTurn = boards.humanOnly(roomId, questId)
//   assign({ questId, planKey, text, bodyRev, rev, agentId? }) → { subId, existing, budgetLeft }
//     assignCheck → 기존 sub면 existing:true(변경 없음) / 아니면 store.createSub(questId, { planKey, agentId, text, rev })
//   cancel_sub({ questId, subId, rev }) → { budgetLeft }   미시작 건만('subStarted')
//   quest_update({ questId, rev, status?, reason?, question?, result?, suggestJobs?, suggestParticipants?, note?, title?, error? })
//     → { rev, budgetLeft }
//     status ∈ 'reviewing' | 'blocked' | 'failed'. done·cancelled 등 그 밖은 'badStatus'(AC12-2)
//     blocked의 reason ∈ 'question' | 'noAdventurer'. noAdventurer는 info.byBoard=true로 건다(D-Z3)
//     reviewing은 지금 차수에 살아 있는 sub(queued·working·waiting)가 0일 때만('subsAlive', D-Z6)
//     result.files는 이 퀘스트 하위 보고 파일 중에서만('badResultFile')
//     suggestParticipants에서 같은 방 비참여 동료가 아닌 id는 조용히 뺀다(AC12-7)
//
// 오류 code (quest-plan.js PLAN_ERRORS·ASSIGN_ERRORS 외)
//   'auth' | 'unknownTool' | 'badArgs' | 'notBatchTurn' | 'noSuchQuest' | 'staleRev' | 'noSuchSub' | 'subStarted'
//   | 'badStatus' | 'badReason' | 'badResultFile' | 'subsAlive' | store가 돌려준 code
// ──────────────────────────────────────────────────────────────────────────────────

export const BOARD_API_PATH = '/board/api';
export const BOARD_SECRET_HEADER = 'x-jimusho-board-secret';
export const READ_TOOLS = Object.freeze(['roster', 'quest_list', 'quest_get']);
export const WRITE_TOOLS = Object.freeze(['quest_plan', 'assign', 'cancel_sub', 'quest_update']);
export const HELLO_TOOL = 'hello';
export const LOBBY_ROSTER_MAX = 30;
export const API_ERRORS = Object.freeze(['auth', 'unknownTool', 'badArgs', 'notBatchTurn', 'noSuchQuest', 'staleRev', 'noSuchSub', 'subStarted', 'badStatus', 'badReason', 'badResultFile', 'subsAlive']);

// W0 뼈대: 인증 실패만 흉내 내고 나머지는 아직 처리하지 않는다 (W1에서 구현)
export function createBoardApi({ store, boards, rosterOf, now = Date.now, settings = () => ({}) } = {}) {
  function handle({ secret, tool, args } = {}) {
    const roomId = boards?.authenticate ? boards.authenticate(secret) : null;
    if (!roomId) return { status: 403, body: { ok: false, error: { code: 'auth', message: 'board secret rejected' } } };
    return { status: 200, body: { ok: false, error: { code: 'unknownTool', message: 'not implemented' } } };
  }
  return { handle };
}
