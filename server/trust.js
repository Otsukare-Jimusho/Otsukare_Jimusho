// Claude Code의 "폴더 신뢰" 확인 화면을 PTY 출력에서 알아보고, 지금 어느 선택지에 커서가 있는지 읽는다.
// 현재 Claude Code는 기본 선택이 "No, exit"이고 목록이 위아래로 순환한다 → Enter만 보내면 신뢰하지 않고 종료되고,
// 아래 화살표를 무작정 보내면 다시 "No"로 돌아갈 수 있다. 그래서 화면에 그려진 커서(❯)를 보고 움직인다.

const TAIL = 8 * 1024; // 신뢰 화면은 시작 직후 한 번 그려진다. 최근 출력만 본다

// ANSI 제어 문자를 지워 화면 글자만 남긴다. 커서 오른쪽 이동(ESC[nC)은 띄어쓰기로 바꾼다
export function screenText(buffer) {
  return String(buffer).slice(-TAIL)
    .replace(/\x1b\[(\d*)C/g, (_, n) => ' '.repeat(Math.min(200, Number(n || 1))))
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '\n')
    .replace(/\x1b[=>()][0-9A-Za-z]?/g, '');
}

// 신뢰 확인 화면인가 (마지막으로 그린 화면 기준)
export function isTrustPrompt(text) {
  const start = text.lastIndexOf('Accessing workspace');
  const tail = start >= 0 ? text.slice(start) : text;
  return /trust this folder/i.test(tail) && /Enter to confirm/i.test(tail);
}

// 커서가 가리키는 선택지: 'yes' | 'no' | null (모름). 화면은 다시 그릴 때마다 출력 끝에 붙으므로 마지막 ❯를 본다
export function trustCursor(text) {
  const at = text.lastIndexOf('❯');
  if (at < 0) return null;
  const option = text.slice(at + 1, at + 80).replace(/^[\s\d.)]+/, '');
  if (/^Yes\b/i.test(option)) return 'yes';
  if (/^No\b/i.test(option)) return 'no';
  return null;
}
