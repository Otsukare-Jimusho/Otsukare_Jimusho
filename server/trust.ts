// Claude Code의 "폴더 신뢰" 확인 화면을 PTY 출력에서 알아보고, 지금 어느 선택지에 커서가 있는지 읽는다.
// 현재 Claude Code는 기본 선택이 "No, exit"이고 목록이 위아래로 순환한다 → Enter만 보내면 신뢰하지 않고 종료되고,
// 아래 화살표를 무작정 보내면 다시 "No"로 돌아갈 수 있다. 그래서 화면에 그려진 커서(❯)를 보고 움직인다.
//
// 확인 화면은 두 종류다(P0 실측 claude 2.1.330, 기획서 11.2 · PM 결정 D-P3, 소유: dev1)
//   'folder' : 시작 폴더(cwd) 신뢰 — "Accessing workspace: … ❯ No, exit / Yes, I trust this folder"
//   'addDir' : --add-dir로 처음 보는 폴더 — "Adding a new directory: … This session hasn't worked here before … ❯ No, exit / Yes, add it"
//              이 세션에만 유효하다. 한 번 cwd로 신뢰한 폴더의 하위 폴더·같은 저장소의 워크트리에는 뜨지 않는다(실측).
//   2.1.330은 단어 사이를 ESC[nG(열 절대 이동)로 그린다 → screenText가 이를 공백으로 바꾸고, 문구는 \s+로 맞춘다.

const TAIL = 8 * 1024; // 신뢰 화면은 시작 직후 한 번 그려진다. 최근 출력만 본다

// ANSI 제어 문자를 지워 화면 글자만 남긴다. 커서 오른쪽 이동(ESC[nC)은 띄어쓰기로, 열 이동(ESC[nG)은 공백 하나로 바꾼다
export function screenText(buffer: unknown): string {
  return String(buffer).slice(-TAIL)
    .replace(/\x1b\[(\d*)C/g, (_, n) => ' '.repeat(Math.min(200, Number(n || 1))))
    .replace(/\x1b\[\d*G/g, ' ')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '\n')
    .replace(/\x1b[=>()][0-9A-Za-z]?/g, '');
}

// 지금(마지막으로 그린 화면) 떠 있는 확인 화면의 종류: 'folder' | 'addDir' | null
export type TrustKind = 'folder' | 'addDir';
export type TrustCursor = 'yes' | 'no';
const KINDS: { kind: TrustKind; head: RegExp; body: RegExp }[] = [
  { kind: 'folder', head: /Accessing\s+workspace/gi, body: /trust\s+this\s+folder/i },
  { kind: 'addDir', head: /Adding\s+a\s+new\s+directory/gi, body: /Yes,\s+add\s+it/i },
];
const CONFIRM_RE = /Enter\s+to\s+confirm/i;
function lastIndex(re: RegExp, text: string): number {
  let at = -1;
  for (const m of text.matchAll(re)) at = m.index ?? at;
  return at;
}
export function trustPromptKind(text: unknown): TrustKind | null {
  const s = String(text ?? '');
  let best: { kind: TrustKind; at: number } | null = null;
  for (const k of KINDS) {
    const at = lastIndex(k.head, s);
    if (at < 0) continue;
    const tail = s.slice(at);
    if (k.body.test(tail) && CONFIRM_RE.test(tail) && (!best || at > best.at)) best = { kind: k.kind, at };
  }
  if (best) return best.kind;
  // 머리줄이 잘린 경우(TAIL 밖): 본문 문구만으로 판단
  for (const k of KINDS) if (k.body.test(s) && CONFIRM_RE.test(s)) return k.kind;
  return null;
}

// 시작 폴더 신뢰 화면인가 (동료 출근 경로가 쓴다 — 'folder'만. --add-dir 화면은 게시판 경로가 trustPromptKind로 본다)
export function isTrustPrompt(text: unknown): boolean {
  return trustPromptKind(text) === 'folder';
}

// 커서가 가리키는 선택지: 'yes' | 'no' | null (모름). 화면은 다시 그릴 때마다 출력 끝에 붙으므로 마지막 ❯를 본다.
// 단 마지막 확인 화면(머리줄 Accessing workspace / Adding a new directory) 뒤의 ❯만 본다 — 폴더 신뢰 직후 --add-dir 화면이
// 이어서 뜨면 버퍼에 남은 앞 화면의 "❯ Yes"를 새 화면 커서로 잘못 읽는다(시연 실측). 새 화면에 ❯가 아직 없으면 null
export function trustCursor(input: unknown): TrustCursor | null {
  const text = String(input ?? '');
  const head = Math.max(...KINDS.map((k) => lastIndex(k.head, text)));
  const at = text.lastIndexOf('❯');
  if (head >= 0 && at < head) return null;
  if (at < 0) return null;
  const option = text.slice(at + 1, at + 80).replace(/^[\s\d.)]+/, '');
  if (/^Yes\b/i.test(option)) return 'yes';
  if (/^No\b/i.test(option)) return 'no';
  return null;
}
