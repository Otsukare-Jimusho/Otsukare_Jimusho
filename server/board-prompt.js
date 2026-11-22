// 게시판 담당 프롬프트 (기획서 7.3 행동 원칙 1~10, 11.4 프롬프트 모양) — 소유: dev1
// 이 모듈은 index.js를 import하지 않는다. 순수 함수만 둔다.
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
//   BOARD_PROMPT_REV: number
//     게시판 시스템 프롬프트 판. 값이 바뀌면 boards가 새 대화로 출근시키고 digest를 보낸다(11.2·T3-11).
//   boardPrompt(room, t) → string
//     room = { id, name }, t = 서버 언어 번역 함수. --append-system-prompt 값.
//     systemPromptOf·jobPrompt를 거치지 않는다. 7.3 원칙 1~10 전부를 담는다. 예외를 던지지 않는다.
//     + D-Z19: "더 진행하지 않을 항목은 cancel_sub에 abandon:true(뒤 항목 취소). 실패 항목은 보통 다른 동료에게 다시 assign".
//   batchPrompt(header, events, t) → string   (dev5와 합의: dev1 담당, boards.js가 deps.batchPrompt로 부른다)
//     header = { batchId, active: [{ questId, status, open }] }   open = 미완료 하위 의뢰 수
//     events = outbox 이벤트 배열(contracts 1.1: { id, type, origin, questId?, subId?, taskRev?, at, tries, data? })
//       data 출발점(dev5): text(사람 글), summary(하위 보고 원문), failCode, title
//     첫 줄: 상태 한 줄 `[오츠카레 사무소 · 게시판 이벤트 · 묶음 <batchId> · 활성 퀘스트 n건(…)]`
//     그다음 이벤트마다 한 줄. summary·text는 300자 발췌, 줄바꿈은 공백으로. 사람·동료 글은 인용(데이터)으로 표시.
//     결과는 writePrompt 전에 sanitizePaste(…, { quest: true })를 거친다(호출하는 쪽 또는 여기서 — W1에서 확정).
//     빈 events여도 상태 한 줄은 만든다. 예외를 던지지 않는다.
// ───────────────────────────────────────────────────────────────────────────────

export const BOARD_PROMPT_REV = 1;

// W0: 빈 구현 (W1에서 채운다)
export function boardPrompt(_room, _t) {
  return '';
}

export function batchPrompt(_header, _events, _t) {
  return '';
}
