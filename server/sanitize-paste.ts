// 붙여 넣기 정리 (기획서 11.5) — 소유: dev1. dev4가 writePrompt(index.js) 맨 앞에 둔다(모든 경로).
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
//   sanitizePaste(text, { quest = false } = {}) → string
//     - 지운다: \x1b(ESC), C0 제어 문자(\t·\n 제외), \x7f(DEL), C1(\x80-\x9f)
//     - 바꾼다: \r\n → \n, 남은 \r → \n
//     - quest: true(퀘스트 경로)면 각 줄 맨 앞(앞 공백 뒤 — 탭·NBSP·전각 공백 등 \n을 뺀 모든 유니코드 공백)의 '/'·'!' 앞에 '\'를 넣는다: "/help" → "\/help", "  !ls" → "  \!ls"
//       (P0 실측 claude 2.1.330, bracketed paste: 입력 맨 앞의 "/x"·" /x"는 명령, "!x"는 셸 모드로 실제 실행된다
//        — Bash 도구가 없는 게시판에서도. "\/x"·"\!x"는 글자 그대로 전달된다. 둘째 줄부터의 /·!는 명령이 아니지만 같이 막는다.
//        탭·NBSP·전각 공백 + "/help"도 명령으로 실행됐다. '#'는 글자 그대로 전달 — 건드리지 않는다)
//     - 문자열이 아니면 String()으로 바꾼다(null·undefined → ''). 예외를 던지지 않는다.
//     - 지울 것이 없는 입력은 바이트 동일(AC13c). 순서: 줄바꿈 정리 → 제어 문자 제거 → (quest) 줄 머리 무력화
// ───────────────────────────────────────────────────────────────────────────────

// \t(09)·\n(0a)를 뺀 C0, ESC(1b, C0에 포함), DEL(7f), C1(80-9f)
const CONTROL_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const LINE_HEAD_RE = /^([^\S\n]*)([/!])/gm; // 줄 머리 공백 = \n을 뺀 모든 공백(탭·NBSP·전각 공백 포함, 실측)

export type SanitizeOptions = { quest?: boolean };

export function sanitizePaste(text: unknown, opts?: SanitizeOptions | null): string {
  const quest = !!(opts && opts.quest);
  let s = text == null ? '' : String(text);
  if (s.includes('\r')) s = s.replace(/\r\n?/g, '\n');
  s = s.replace(CONTROL_RE, '');
  if (quest) s = s.replace(LINE_HEAD_RE, '$1\\$2');
  return s;
}
