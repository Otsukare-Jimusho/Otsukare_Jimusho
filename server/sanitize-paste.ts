// 붙여 넣기 정리: writePrompt(index.js)가 PTY에 넣는 모든 글을 이 함수에 거친다.
//   sanitizePaste(text) → string
//     - 지운다: \x1b(ESC), C0 제어 문자(\t·\n 제외), \x7f(DEL), C1(\x80-\x9f)
//     - 바꾼다: \r\n → \n, 남은 \r → \n
//     - 문자열이 아니면 String()으로 바꾼다(null·undefined → ''). 예외를 던지지 않는다.
//     - 지울 것이 없는 입력은 바이트 동일. 순서: 줄바꿈 정리 → 제어 문자 제거

// \t(09)·\n(0a)를 뺀 C0, ESC(1b, C0에 포함), DEL(7f), C1(80-9f)
const CONTROL_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

export function sanitizePaste(text: unknown): string {
  let s = text == null ? '' : String(text);
  if (s.includes('\r')) s = s.replace(/\r\n?/g, '\n');
  s = s.replace(CONTROL_RE, '');
  return s;
}
