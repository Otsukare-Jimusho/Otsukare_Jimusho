// 붙여 넣기 정리 (기획서 11.5) — 소유: dev1. dev4가 writePrompt(index.js) 맨 앞에 둔다(모든 경로).
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
//   sanitizePaste(text, { quest = false } = {}) → string
//     - 지운다: \x1b(ESC), C0 제어 문자(\t·\n 제외), \x7f(DEL), C1(\x80-\x9f)
//     - 바꾼다: \r\n → \n, 남은 \r → \n
//     - quest: true(퀘스트 경로)면 각 줄 맨 앞(앞 공백 뒤)의 '/'·'!'를 무력화한다(앞에 공백 하나를 붙인다 — W1 확정)
//     - 문자열이 아니면 String()으로 바꾼다(null·undefined → ''). 예외를 던지지 않는다.
//     - 지울 것이 없는 입력은 바이트 동일(AC13c).
// ───────────────────────────────────────────────────────────────────────────────

// W0: 아무것도 하지 않는 구현 (지금 writePrompt와 바이트 동일)
export function sanitizePaste(text, _opts = {}) {
  return text == null ? '' : String(text);
}
