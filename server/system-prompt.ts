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
