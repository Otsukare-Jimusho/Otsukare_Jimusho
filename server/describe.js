// hook 이벤트를 게임 로그 문장과 "공격 종류"로 바꾸는 매핑 계층.
// 화면 연출은 여기서 나온 kind 값만 보고 결정한다 (도구가 늘어도 이 파일만 고치면 됨).

const short = (s, n = 60) => {
  if (s == null) return '';
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

const base = (p) => (p ? String(p).split('/').pop() : '');

// 하위 작업 종류 → 몬스터 계약 키 (실제 그림과 이름은 에셋 팩 manifest의 monsters.<키>가 정한다)
//   investigation: 조사(읽기·검색)   implementation: 구현(코드 수정·일반 명령)
//   testing: 테스트·빌드·린트        documentation: 문서 작성
export const MONSTER_KEYS = ['investigation', 'implementation', 'testing', 'documentation'];
const DOC_EXT = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const TEST_CMD = /\b(test|tests|jest|vitest|pytest|mocha|playwright|cypress|lint|eslint|tsc|typecheck|build|check)\b/i;
const docOrCode = (path) => (DOC_EXT.test(path || '') ? 'documentation' : 'implementation');

// kind: search | read | write | run | think | delegate | ask | other  (ask: 사람의 답을 기다리는 도구 → waiting 상태)
//   서버가 실패 시 kind: 'fail' 행동을 따로 만든다 (PostToolUseFailure)
// monster: 위 4종 중 하나, 또는 null (생각·위임 등 → 화면은 직전 몬스터 유지)
export function describeTool(toolName, input = {}) {
  const d = describe(toolName, input);
  return { ...d, monster: d.monster === undefined ? null : d.monster };
}

function describe(toolName, input) {
  switch (toolName) {
    case 'Read':
      return { kind: 'read', icon: '📖', text: `${base(input.file_path)} 파일을 읽고 있어요`, monster: 'investigation' };
    case 'Glob':
      return { kind: 'search', icon: '🗺️', text: `파일을 찾고 있어요 (${short(input.pattern, 40)})`, monster: 'investigation' };
    case 'Grep':
      return { kind: 'search', icon: '🔎', text: `코드에서 "${short(input.pattern, 40)}"를 찾고 있어요`, monster: 'investigation' };
    case 'Edit':
    case 'MultiEdit':
      return { kind: 'write', icon: '✏️', text: `${base(input.file_path)} 파일을 고치고 있어요`, monster: docOrCode(input.file_path) };
    case 'Write':
      return { kind: 'write', icon: '📝', text: `${base(input.file_path)} 파일을 작성하고 있어요`, monster: docOrCode(input.file_path) };
    case 'NotebookEdit':
      return { kind: 'write', icon: '📓', text: `노트북을 편집하고 있어요`, monster: 'implementation' };
    case 'Bash':
      return {
        kind: 'run', icon: '⚙️', text: `명령 실행: ${short(input.description || input.command, 50)}`,
        monster: TEST_CMD.test(input.command || '') ? 'testing' : 'implementation',
      };
    case 'WebSearch':
      return { kind: 'search', icon: '🌐', text: `웹 검색: "${short(input.query, 40)}"`, monster: 'investigation' };
    case 'WebFetch':
      return { kind: 'read', icon: '📡', text: `웹 페이지를 읽고 있어요 (${short(input.url, 40)})`, monster: 'investigation' };
    case 'Task':
    case 'Agent':
      return { kind: 'delegate', icon: '🧚', text: `소환수에게 맡김: ${short(input.description, 40)}` };
    case 'AskUserQuestion': {
      const q = Array.isArray(input.questions) ? input.questions[0]?.question : input.question;
      return { kind: 'ask', icon: '❓', text: '질문에 대한 답을 기다리고 있어요', waitingKind: 'question', waitingMessage: q ? short(q, 200) : '질문에 답해 주세요' };
    }
    case 'ExitPlanMode':
      return { kind: 'ask', icon: '🗺️', text: '작전 계획 승인을 기다리고 있어요', waitingKind: 'plan', waitingMessage: '작전 계획을 확인하고 승인해 주세요' };
    case 'TodoWrite':
      return { kind: 'think', icon: '📋', text: `작업 계획을 정리하고 있어요` };
    default:
      if (toolName?.startsWith('mcp__')) {
        return { kind: 'other', icon: '🔌', text: `외부 도구 사용: ${toolName.split('__').slice(1).join('/')}` };
      }
      return { kind: 'other', icon: '✨', text: `${toolName} 사용 중` };
  }
}

// 권한 대화상자에 띄울 구체적인 요청 내용 (예: "Bash: rm -rf build")
export function permissionDetail(toolName, input = {}) {
  const target = input.command || input.file_path || input.notebook_path || input.url || input.pattern || input.query || input.description;
  const name = toolName?.startsWith('mcp__') ? toolName.split('__').slice(1).join('/') : toolName || '도구';
  return target ? `${name}: ${short(target, 120)}` : name;
}

export { short };
