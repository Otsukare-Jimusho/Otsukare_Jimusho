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

    // ── dev3 ── 계획 검증 · 게시판 도구 API (server/quest-plan.js, server/board-api.js)

    // ── dev4 ── index.js 연결 · 로그 (server/index.js)

    // ── dev5 ── 게시판 세션 · outbox · 설정 (server/boards.js, server/board-settings.js)

    // ── dev6 ── 하위 의뢰 투영 · 감시 · 복구 (server/quest-observe.js, server/quest-runtime.js)

    // ── dev7 ── 퀘스트 보기 화면 (public/quest-ui.js)

    // ── dev8 ── 화면 틀 · 알림 · 지도 · 게시판 설정 창 (public/app.js, alerts.js, map.js, room-ui.js, board-settings-ui.js)
  },
  en: {
    // ── dev1 ── board launch args · MCP · prompt · paste sanitizing (server/board-prompt.js etc.)

    // ── dev2 ── quest store · state machine · WS command errors (server/quests.js)

    // ── dev3 ── plan validation · board tool API (server/quest-plan.js, server/board-api.js)

    // ── dev4 ── index.js wiring · logs (server/index.js)

    // ── dev5 ── board session · outbox · settings (server/boards.js, server/board-settings.js)

    // ── dev6 ── sub-order projection · watchdog · recovery (server/quest-observe.js, server/quest-runtime.js)

    // ── dev7 ── quest view (public/quest-ui.js)

    // ── dev8 ── shell · alerts · map · board settings window (public/app.js, alerts.js, map.js, room-ui.js, board-settings-ui.js)
  },
};
