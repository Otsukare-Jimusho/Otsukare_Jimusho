// UserPromptSubmit으로 들어오지만 사람이 맡긴 의뢰가 아닌 시스템 메시지 판별 (qa-report F-3)
// Claude Code는 백그라운드 서브에이전트 완료 알림·작업 알림·다른 세션 메시지를 대화에 "사용자 차례"로 넣는다.
// 이런 메시지는 새 과업으로 세지 않는다(새 과업 시작·이전 과업 종료·"과업을 받았어요" 로그 없음).
// 쉬는 중에 오면 이번 출근의 마지막 과업을 같은 id로 다시 열어 최신 결과로 갱신한다(index.js reopenLastTask).
// 방 규칙 주입 판정(/hook 응답)은 이 판별과 무관하게 그대로 한다.
export const SYSTEM_PROMPT_TAGS = ['agent-message', 'task-notification', 'cross-session-message'];

const RE = new RegExp(`^\\s*<(?:${SYSTEM_PROMPT_TAGS.join('|')})(?=[\\s>/])`);

export function isSystemPrompt(prompt) {
  return typeof prompt === 'string' && RE.test(prompt);
}
