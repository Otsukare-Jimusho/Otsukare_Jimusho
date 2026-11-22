// 게시판 설정 창 (기획서 6.8, 11.20). 진입점: 퀘스트 보기 ⚙ → `모든 게시판 설정…`(dev7 quest-ui.js), 지도 사무소 카드(map.js).
//  항목: 기본 모델 · 상주 방식(always/onDemand) · 차수 예산 기본 수치 · (고급) 상주 권장 기준
//  `snapshot.features.boards`가 false·없음(JIMUSHO_BOARDS=0 또는 옛 서버)이면 읽기 전용 안내만 보여 준다.
//
// export
//  openBoardSettings({ send, state }) → void
//    send  : app.js의 send(msg) → boolean (연결 끊김이면 false)
//    state : app.js 상태 객체 (state.boardSettings, state.features 를 읽는다)
//    저장 시 보낼 WS 명령 모양은 기획서 11.13 표를 따른다(W1에서 dev5 board-settings.js와 맞춘다).
//    오류: 던지지 않는다. 창 틀(index.html, dev7)이 없으면 아무것도 하지 않는다.
//  refreshBoardSettings(state) → void   — boardSettings 방송을 받았을 때 열린 창을 다시 그린다. 닫혀 있으면 아무것도 안 한다.
//
// W0 뼈대: 아무것도 하지 않는다. W1에서 구현.

export function openBoardSettings({ send, state } = {}) {
  void send; void state;
}

export function refreshBoardSettings(state) {
  void state;
}
