// UserPromptSubmit으로 들어오지만 사람이 맡긴 의뢰가 아닌 시스템 메시지 판별 (qa-report F-3)
// Claude Code는 백그라운드 서브에이전트 완료 알림·작업 알림을 대화에 "사용자 차례"로 넣는다.
// 이런 메시지는 새 과업으로 세지 않는다(새 과업 시작·이전 과업 종료·"과업을 받았어요" 로그 없음).
// 쉬는 중에 오면 이번 출근의 마지막 과업을 같은 id로 다시 열어 최신 결과로 갱신한다(index.js reopenLastTask).
// 방 규칙 주입 판정(/hook 응답)은 이 판별과 무관하게 그대로 한다.
//
// 다른 Claude 세션이 보낸 메시지(<cross-session-message>)는 여기에 넣지 않는다: PM 등 동료가 새로 맡긴 일이므로
// 사람 의뢰처럼 새 과업이 된다. 과업 이름은 peerTaskText로 태그를 벗겨 "[보낸 이] 본문"으로 만든다.
export const SYSTEM_PROMPT_TAGS = ['agent-message', 'task-notification'];

const RE = new RegExp(`^\\s*<(?:${SYSTEM_PROMPT_TAGS.join('|')})(?=[\\s>/])`);

export function isSystemPrompt(prompt: unknown): boolean {
  return typeof prompt === 'string' && RE.test(prompt);
}

// <cross-session-message from="…" from-name="pm" …>본문</cross-session-message>로 시작하는 prompt.
// 과업 이름에는 첫 블록만 쓴다 (뒤에 다른 블록·글이 붙어도 태그가 이름에 섞이지 않게, qa N-1)
const PEER_RE = /^\s*<cross-session-message(?=[\s>])([^>]*)>([\s\S]*?)<\/cross-session-message>/;
const ATTR = (attrs: string, name: string): string => attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] || '';

// 다른 세션 메시지면 과업 이름으로 쓸 "[보낸 이] 본문", 아니면 null
export function peerTaskText(prompt: unknown): string | null {
  const mt = typeof prompt === 'string' ? prompt.match(PEER_RE) : null;
  if (!mt) return null;
  const from = ATTR(mt[1], 'from-name').trim();
  const body = mt[2].trim();
  return from ? `[${from}] ${body}` : body;
}

// 긴 붙여 넣기(줄바꿈 3개 이상 또는 801자 이상)는 claude가 <pasted_content id="hex">로 감싸 UserPromptSubmit에 보낸다.
// stripPasteWrapper(prompt) → string: 앞 공백을 지우고, 여는·닫는 태그의 id가 같은 한 겹이면 그 안쪽 글을 그대로 돌려준다.
// 감싸지 않았거나 id가 다르거나 닫는 태그가 없으면 앞 공백만 지운 원문. 안쪽 글은 바꾸지 않는다(한 겹만). 문자열이 아니면 ''.
// 한계: claude는 원문 끝이 \n이 아니면 \n을 붙인 뒤 닫는다. 그래서 원문 "a"와 "a\n"은 같은 모양으로 감싸지고,
//   벗긴 결과는 원문 끝 \n 하나가 빠진 형태다("a\n" → "a", "a\n\n" → "a\n"). 되살릴 수 없다.
const PASTE_WRAP_RE = /^<pasted_content id="([0-9a-f]+)">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">\s*$/;
export function stripPasteWrapper(prompt: unknown): string {
  if (typeof prompt !== 'string') return '';
  const body = prompt.replace(/^\s+/, '');
  const m = PASTE_WRAP_RE.exec(body);
  return m ? m[2] : body;
}
