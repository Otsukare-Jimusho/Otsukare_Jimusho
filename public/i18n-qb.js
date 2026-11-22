// 퀘스트·게시판(qb.*) 문구 사전. public/i18n.js가 자기 사전(DICT)에 합친다 — 서버(node)와 브라우저가 같이 쓴다.
//  export: QB = { ko: { 키: 문장 }, en: { 키: 문장 } }   (함수 없음, 다른 모듈을 import하지 않는다 — i18n.js와 순환 금지)
//  규칙 (team-plan 1절)
//  - 키 이름은 `qb.<담당 모듈>.<이름>` (예: 'qb.quests.errRev', 'qb.boards.down'). 기존 i18n.js 사전 키와 겹치면 안 된다(테스트가 검사)
//  - 각자 **자기 구역(// ── devN ──)에만** 넣는다. ko와 en에 같은 키를 같은 치환자({name} 등)로 함께 넣는다(tests/i18n.test.js가 검사)
//  - 서버 문구도 여기 넣는다. 서버는 완성 문장 대신 m('qb.…', {…}) 메시지 객체만 보낸다
//  - 쓰는 코드 파일은 tests/i18n.test.js의 SOURCES(또는 QB_SOURCES)에 한 줄 있어야 "쓰지 않는 키" 검사를 통과한다

export const QB = {
  ko: {
    // ── dev1 ── 게시판 실행 인자 · MCP · 프롬프트 · 붙여 넣기 정리 (server/board-prompt.js 등)

    // ── dev2 ── 퀘스트 저장소 · 상태 기계 · WS 명령 오류 (server/quests.js)
    'qb.quests.err.notFound': '퀘스트를 찾을 수 없어요',
    'qb.quests.err.staleRev': '다른 곳에서 먼저 바뀌었어요. 화면을 새로 보고 다시 해 주세요',
    'qb.quests.err.badState': '지금 상태에서는 할 수 없어요',
    'qb.quests.err.roomGone': '방이 없어졌어요',
    'qb.quests.err.invalid': '요청 형식이 올바르지 않아요',
    'qb.quests.err.textRequired': '내용을 적어 주세요',
    'qb.quests.err.textTooLong': '내용이 너무 길어요 (최대 {max}자)',
    'qb.quests.err.titleTooLong': '제목이 너무 길어요 (최대 {max}자)',
    'qb.quests.err.full': '퀘스트가 가득 찼어요 (진행 {running} + 대기 {waiting})',
    'qb.quests.err.participantsEmpty': '참여 동료를 한 명 이상 골라 주세요',
    'qb.quests.err.participantsForeign': '이 방 소속이 아닌 동료가 있어요',
    'qb.quests.err.participantsTooMany': '참여 동료는 최대 {max}명이에요',
    'qb.quests.err.notParticipant': '참여 동료가 아니에요',
    'qb.quests.err.planInvalid': '계획을 바꿀 수 없어요: {reason}',
    'qb.quests.err.notApproved': '계획이 아직 승인되지 않았어요',
    'qb.quests.err.bodyRev': '퀘스트 본문이 바뀌었어요',
    'qb.quests.err.budget': '이번 차수 예산을 다 썼어요',
    'qb.quests.err.started': '이미 시작한 하위 의뢰예요',
    'qb.quests.err.notImplemented': '아직 준비 중인 기능이에요',

    // ── dev3 ── 계획 검증 · 게시판 도구 API (server/quest-plan.js, server/board-api.js)

    // ── dev4 ── index.js 연결 · 로그 (server/index.js)
    'qb.board.turnLog': "'{room}' 게시판: 이벤트 {count}건 처리",

    // ── dev5 ── 게시판 세션 · outbox · 설정 (server/boards.js, server/board-settings.js)
    'qb.boards.summonNew': "'{room}' 게시판 담당이 새 대화로 출근했어요",
    'qb.boards.summonResume': "'{room}' 게시판 담당이 이어서 출근했어요",
    'qb.boards.renew': "'{room}' 게시판 담당이 설정이 바뀌어 새 대화로 다시 출근해요",
    'qb.boards.crash': "'{room}' 게시판 담당이 예기치 않게 종료됐어요. 잠시 뒤 다시 출근해요",
    'qb.boards.downCrash': "'{room}' 게시판 담당이 계속 종료돼 정지했어요. 다시 출근을 눌러 주세요",
    'qb.boards.downTrust': "'{room}' 게시판 담당이 폴더 신뢰를 받지 못해 정지했어요",
    'qb.boards.downModel': "'{room}' 게시판 담당의 모델을 쓸 수 없어 정지했어요",
    'qb.boards.downUser': "'{room}' 게시판 담당을 정지했어요",
    'qb.boards.started': "'{room}' 게시판 정지를 풀었어요",
    'qb.boards.sleep': "'{room}' 게시판 담당이 일이 없어 쉬러 갔어요",
    'qb.boards.external': "'{room}' 게시판 담당에게 외부 입력이 들어왔어요. 이 턴에서는 배정하지 않아요",
    'qb.boards.transient': '사용 한도 대기 — 약 {minutes}분 뒤 다시 보내요',
    'qb.boards.noCalls': '게시판 담당이 서버 도구를 쓰지 않고 턴을 끝냈어요(묶음 {batchId}). 다시 보내요',
    'qb.boards.inflightExpired': '게시판 담당의 턴이 30분을 넘어 묶음 {batchId}을(를) 다시 보내기로 했어요',
    'qb.boards.dropped': '게시판 담당이 이벤트 {count}건을 3번 처리하지 못해 버렸어요',
    'qb.boards.residentOver': '상주하는 게시판 담당이 {count}명으로 권장 기준({max}명)을 넘었어요. 게시판 설정에서 일부를 필요할 때만 출근하게 할 수 있어요',
    'qb.boards.spawnFail': '게시판 담당을 띄우지 못했어요: {error}',
    'qb.boards.secretFail': '게시판 비밀값을 만들지 못했어요: {error}',
    'qb.boards.promptFail': '게시판 이벤트 글을 만들지 못했어요: {error}',
    'qb.boards.writeFail': '게시판 담당에게 이벤트를 보내지 못했어요: {error}',
    'qb.boards.countFail': '게시판 턴을 세지 못했어요: {error}',
    'qb.boards.blockFail': '퀘스트를 게시판 무응답으로 바꾸지 못했어요: {error}',
    'qb.boards.readFail': 'boards.json을 읽지 못했어요: {error}',
    'qb.boards.saveFail': 'boards.json을 저장하지 못했어요: {error}',
    'qb.boards.schedulerError': '차례 출근 중 오류({key}): {error}',
    'qb.boards.noBoard': '그 방의 게시판이 없어요',
    'qb.boards.badAction': '알 수 없는 게시판 명령이에요',
    'qb.boards.badModel': '모델 이름 형식이 올바르지 않아요',
    'qb.boardSettings.badPatch': '설정 값이 올바르지 않아요',
    'qb.boardSettings.unknownKey': '알 수 없는 설정 항목이에요',
    'qb.boardSettings.badModel': '모델 이름 형식이 올바르지 않아요',
    'qb.boardSettings.badMode': '상주 방식은 항상 또는 필요할 때만 중에서 골라 주세요',
    'qb.boardSettings.badNumber': '숫자가 허용 범위를 벗어났어요',

    // ── dev6 ── 하위 의뢰 투영 · 감시 · 복구 (server/quest-observe.js, server/quest-runtime.js)

    // ── dev7 ── 퀘스트 보기 화면 (public/quest-ui.js)

    // ── dev8 ── 화면 틀 · 알림 · 지도 · 게시판 설정 창 (public/app.js, alerts.js, map.js, room-ui.js, board-settings-ui.js)
  },
  en: {
    // ── dev1 ── board launch args · MCP · prompt · paste sanitizing (server/board-prompt.js etc.)

    // ── dev2 ── quest store · state machine · WS command errors (server/quests.js)
    'qb.quests.err.notFound': 'Quest not found',
    'qb.quests.err.staleRev': 'It was changed elsewhere first. Refresh and try again',
    'qb.quests.err.badState': "Can't do that in the current state",
    'qb.quests.err.roomGone': 'The room no longer exists',
    'qb.quests.err.invalid': 'Invalid request',
    'qb.quests.err.textRequired': 'Please write something',
    'qb.quests.err.textTooLong': 'Too long (max {max} characters)',
    'qb.quests.err.titleTooLong': 'Title is too long (max {max} characters)',
    'qb.quests.err.full': 'Too many quests ({running} running + {waiting} waiting)',
    'qb.quests.err.participantsEmpty': 'Pick at least one participant',
    'qb.quests.err.participantsForeign': 'Some agents are not in this room',
    'qb.quests.err.participantsTooMany': 'Up to {max} participants',
    'qb.quests.err.notParticipant': 'Not a participant',
    'qb.quests.err.planInvalid': "Can't change the plan: {reason}",
    'qb.quests.err.notApproved': 'The plan is not approved yet',
    'qb.quests.err.bodyRev': 'The quest text has changed',
    'qb.quests.err.budget': "This round's budget is used up",
    'qb.quests.err.started': 'That sub-task has already started',
    'qb.quests.err.notImplemented': 'Not available yet',

    // ── dev3 ── plan validation · board tool API (server/quest-plan.js, server/board-api.js)

    // ── dev4 ── index.js wiring · logs (server/index.js)
    'qb.board.turnLog': "'{room}' board: handled {count} events",

    // ── dev5 ── board session · outbox · settings (server/boards.js, server/board-settings.js)
    'qb.boards.summonNew': "The '{room}' board keeper started a new conversation",
    'qb.boards.summonResume': "The '{room}' board keeper is back, continuing the conversation",
    'qb.boards.renew': "Settings changed: the '{room}' board keeper is restarting in a new conversation",
    'qb.boards.crash': "The '{room}' board keeper exited unexpectedly. Restarting shortly",
    'qb.boards.downCrash': "The '{room}' board keeper kept exiting and was stopped. Press Restart",
    'qb.boards.downTrust': "The '{room}' board keeper was stopped because the folder was not trusted",
    'qb.boards.downModel': "The '{room}' board keeper was stopped because its model is unavailable",
    'qb.boards.downUser': "Stopped the '{room}' board keeper",
    'qb.boards.started': "The '{room}' board is no longer stopped",
    'qb.boards.sleep': "The '{room}' board keeper is resting until there is work",
    'qb.boards.external': "Outside input reached the '{room}' board keeper. Nothing will be assigned in this turn",
    'qb.boards.transient': 'Waiting for usage limits — resending in about {minutes} min',
    'qb.boards.noCalls': 'The board keeper ended the turn without using server tools (batch {batchId}). Resending',
    'qb.boards.inflightExpired': 'The board keeper turn ran over 30 minutes; batch {batchId} will be resent',
    'qb.boards.dropped': 'The board keeper failed {count} event(s) 3 times; they were dropped',
    'qb.boards.residentOver': '{count} board keepers are resident, above the recommended {max}. Board settings can make some start only when needed',
    'qb.boards.spawnFail': 'Could not start the board keeper: {error}',
    'qb.boards.secretFail': 'Could not create the board secret: {error}',
    'qb.boards.promptFail': 'Could not build the board event text: {error}',
    'qb.boards.writeFail': 'Could not send events to the board keeper: {error}',
    'qb.boards.countFail': 'Could not count the board turn: {error}',
    'qb.boards.blockFail': 'Could not mark the quest as board not responding: {error}',
    'qb.boards.readFail': 'Could not read boards.json: {error}',
    'qb.boards.saveFail': 'Could not save boards.json: {error}',
    'qb.boards.schedulerError': 'Error while starting in turn ({key}): {error}',
    'qb.boards.noBoard': 'That room has no board',
    'qb.boards.badAction': 'Unknown board command',
    'qb.boards.badModel': 'The model name is not in a valid format',
    'qb.boardSettings.badPatch': 'The settings value is not valid',
    'qb.boardSettings.unknownKey': 'Unknown settings item',
    'qb.boardSettings.badModel': 'The model name is not in a valid format',
    'qb.boardSettings.badMode': 'Choose Always or Only when needed for the resident mode',
    'qb.boardSettings.badNumber': 'The number is out of the allowed range',

    // ── dev6 ── sub-order projection · watchdog · recovery (server/quest-observe.js, server/quest-runtime.js)

    // ── dev7 ── quest view (public/quest-ui.js)

    // ── dev8 ── shell · alerts · map · board settings window (public/app.js, alerts.js, map.js, room-ui.js, board-settings-ui.js)
  },
};
