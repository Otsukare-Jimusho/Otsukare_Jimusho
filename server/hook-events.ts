// Claude Code hook 이벤트 목록과 에이전트 실행 시 넘기는 --settings 생성.
// 모든 hook은 hooks/emit.js로 대시보드에 전달되고, 서버는 각 이벤트를 화면 연출 신호(cue)로 내보낸다.
// emit.js는 항상 exit 0 한다. stdout은 방 규칙 주입 3종(SessionStart·UserPromptSubmit·SubagentStart)의
// additionalContext 외에는 쓰지 않으므로 권한 대화상자·elicitation 등 Claude Code 기본 동작은 바뀌지 않는다.

// 상태를 바꾸는 이벤트 (server/index.js onHook에서 처리)
export const ACTIVE_HOOKS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'Notification', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'SessionEnd',
  'PermissionRequest', 'PermissionDenied', 'Elicitation', 'ElicitationResult',
  'PreCompact', 'PostCompact', 'TaskCreated', 'TaskCompleted', 'CwdChanged',
];

// 받기만 하는 이벤트: 상태는 바꾸지 않고 cue만 내보낸다 (에셋 팩이 연출을 붙일 수 있음)
export const PASSIVE_HOOKS = [
  'PostToolBatch', 'WorktreeRemove', 'UserPromptExpansion', 'MessageDisplay',
  'InstructionsLoaded', 'ConfigChange', 'TeammateIdle', 'Setup',
];

// 등록하면 안 되는 이벤트
//   WorktreeCreate: command hook을 달면 git worktree 생성을 대체한다. 경로를 출력하지 않으면 worktree 생성이 실패한다.
//   FileChanged: matcher에 감시할 파일 이름을 직접 나열해야 한다 (와일드카드 없음) → 감시할 대상이 없어 등록하지 않는다.
export const EXCLUDED_HOOKS = ['WorktreeCreate', 'FileChanged'];

// 도구 이름으로 matcher를 거는 이벤트 (기존 설정 유지)
const TOOL_MATCHER_HOOKS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

// 대시보드 앱이 직접 내보내는 cue (hook이 아닌 앱 이벤트)
export const APP_CUES = ['app.summon', 'app.offline', 'app.confirm', 'app.interrupt'];

export const ALL_HOOKS = [...ACTIVE_HOOKS, ...PASSIVE_HOOKS];
export const ALL_CUES = [...ALL_HOOKS, ...APP_CUES];

export type HookCommand = { type: 'command'; command: string; timeout: number };
export type HookMatcher = { matcher?: string; hooks: HookCommand[] };

export function hookSettings(command: string): { hooks: Record<string, HookMatcher[]> } {
  const h: HookCommand[] = [{ type: 'command', command, timeout: 5 }];
  const hooks: Record<string, HookMatcher[]> = {};
  for (const name of ALL_HOOKS) {
    hooks[name] = TOOL_MATCHER_HOOKS.has(name) ? [{ matcher: '*', hooks: h }] : [{ hooks: h }];
  }
  return { hooks };
}
