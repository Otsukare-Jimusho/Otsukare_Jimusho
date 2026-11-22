// 알림 집계 · `확인 필요` 순환 대상 (기획서 6.1, AC9c). 순수 함수 — DOM·전역 상태·i18n을 쓰지 않는다(node 테스트 가능).
//  app.js(상단 숫자·#btn-waiting·결과 검토 모달·방 필터 배지)와 map.js(방 카드 배지)가 같은 결과를 쓴다.
//  옛 서버(snapshot에 boards·quests 없음)에서도 그대로 동작해야 한다: 빠진 인자는 빈 값으로 본다.
//
// export
//  countAlerts({ agents, boards, quests, doneTasks, rooms }) → { needsYou, review, byRoom }
//    agents    : 동료 목록(배열 또는 Map의 values). 화면 정규화(normalizeAgent)를 거친 값. { id, roomId?, status, ... }
//    boards    : PublicBoard[] (contracts 1.3, 기획서 11.13) | undefined
//    quests    : PublicQuest[] (contracts 1.3) | undefined
//    doneTasks : 기존 완료 과업 목록(결과 검토 대상 판정에 쓰는 것과 같은 배열) | undefined
//    rooms     : 방 목록(삭제된 방 포함 가능, 순서 = 지도 순서) | undefined
//    반환
//      needsYou : 상단 `확인 필요` 숫자 (동료 승인 대기 + 퀘스트 blocked(boardWaiting 제외) + 게시판 확인 대기·정지(사용자 정지 제외))
//      review   : 상단 `결과 검토` 숫자 (퀘스트 reviewing 1건당 1 + 퀘스트 밖 review 과업 + 종료(cancelled·failed) 퀘스트의 남은 review 하위 과업)
//      byRoom   : { [roomId]: { questBlocked: n, questReview: n, questWarn: n, boardAlert: bool, boardStopped: bool } }
//                 → 방 필터 `📜❗`(questBlocked+questWarn) · `📜▤`(questReview) · `📜🔴`(boardAlert||boardStopped), 지도 방 카드 배지
//    오류: 던지지 않는다. 모양이 이상한 항목은 건너뛴다.
//
//  cycleTargets(state) → [{ kind: 'agent'|'quest'|'board', id, roomId }]
//    state: { agents, boards, quests, rooms } (countAlerts와 같은 모양)
//    순서: 방 순서(rooms) → 같은 방 안에서 동료 → 퀘스트 → 게시판. 사용자 정지 게시판·boardWaiting 퀘스트 제외 규칙은 countAlerts와 같다.
//    app.js의 `#btn-waiting`이 누를 때마다 다음 항목을 고른다(퀘스트·게시판이면 방 필터를 바꾸고 quest-ui.js focusQuest).
//    오류: 던지지 않는다.
//
// W0 뼈대: 아직 아무것도 세지 않는다(app.js는 기존 집계를 그대로 쓴다). W1에서 구현.

export function countAlerts({ agents, boards, quests, doneTasks, rooms } = {}) {
  void agents; void boards; void quests; void doneTasks; void rooms;
  return { needsYou: 0, review: 0, byRoom: {} };
}

export function cycleTargets(state = {}) {
  void state;
  return [];
}
