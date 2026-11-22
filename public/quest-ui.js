// 퀘스트 보기 화면 (dev7 소유) — 기획서 6.2·6.3·6.5·6.6, S2·S3·S10
//
// ── 확정 시그니처 (W0 뼈대: 아직 화면에 아무것도 그리지 않는다) ─────────────
//
// mountQuestView(root, { send, t, state }) → { render(), destroy() }
//   root  : 퀘스트 보기 컨테이너 요소(#quest-body). null이면 아무것도 하지 않는다.
//   send  : (msg) => void. WS 명령(11.13 표)을 서버로 보낸다. 변경 명령은 rev를 싣는다.
//   t     : (key, vars?) => string. public/i18n.js의 t. 문구 키는 qb.questUi.* (i18n-qb.js dev7 구역).
//   state : app.js 상태 객체 참조(dev8이 quests·boards·features·boardSettings를 채운다).
//           읽기만 한다. 화면 전용 상태(펼침·초안·선택)는 이 모듈 안에 둔다.
//   오류  : 던지지 않는다. 렌더 중 예외는 잡아서 컨테이너에 한 줄로 표시하고 나머지 화면은 그대로 둔다.
//   두 번 부르면 앞의 것을 destroy하고 다시 붙인다.
//
// renderQuests(state) → void
//   붙여 둔 보기를 state로 다시 그린다. mount 전이거나 questsEnabled(state)가 false이면
//   보기 전환 버튼(#order-view-quest)과 컨테이너를 숨기고 끝낸다.
//
// focusQuest(questId) → boolean
//   그 퀘스트 카드로 스크롤하고 강조한다(dev8의 `확인 필요` 순환·결과 검토 `열기`가 부른다).
//   방 필터·보기 전환은 부르는 쪽(app.js)이 먼저 맞춘다. 카드가 없으면 false.
//
// openPost(roomId) → boolean
//   게시 입력칸에 커서를 둔다(지도 방 메뉴 `📜 퀘스트 게시판에 의뢰`가 부른다).
//   기능이 꺼져 있거나 그 방 보기가 아니면 false.
//
// ── 순수 함수 (node 테스트용, DOM을 만지지 않는다) ─────────────────────────
//
// questsEnabled(state) → boolean
//   state.features?.boards === true 일 때만 true. 옛 서버(features 없음)는 false → 퀘스트 기능을 숨긴다.
//
// questViewModel(state, roomId) → ViewModel | null
//   화면에 그릴 값을 계산한다(담당 줄, 상태 묶음 줄 개수, 카드별 머리줄·사유 줄·버튼 목록).
//   카드 버튼은 { id, kind:'primary'|'secondary', cmd, needsText, disabled, reason? } 목록.
//   데이터 모양: PublicQuest(dev2), PublicBoard(dev5) — contracts.md 1.3.
//
// questViewHTML(model, t) → string
//   ViewModel을 HTML 문자열로 바꾼다(이스케이프 포함). 상태별 버튼·문구 테스트(AC15·AC20)는 이것을 검사한다.
//
// ────────────────────────────────────────────────────────────────────────

let mounted = null; // { root, send, t, state }

export function questsEnabled(state) {
  return state?.features?.boards === true;
}

export function questViewModel(_state, _roomId) {
  return null; // W1에서 구현
}

export function questViewHTML(_model, _t) {
  return ''; // W1에서 구현
}

export function mountQuestView(root, { send, t, state } = {}) {
  if (mounted) mounted.destroy();
  if (!root) return { render() {}, destroy() {} };
  const view = {
    root, send, t, state,
    render() { renderQuests(view.state); },
    destroy() { if (mounted === view) mounted = null; },
  };
  mounted = view;
  return view;
}

export function renderQuests(state) {
  if (!mounted) return;
  if (state) mounted.state = state;
  // W0: 아무것도 그리지 않는다. 버튼·컨테이너는 index.html에서 hidden 상태 그대로 둔다.
}

export function focusQuest(_questId) {
  return false; // W1에서 구현
}

export function openPost(_roomId) {
  return false; // W1에서 구현
}
