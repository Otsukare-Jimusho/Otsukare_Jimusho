// hook 이벤트를 게임 로그 문장과 "공격 종류"로 바꾸는 매핑 계층.
// 화면 연출은 여기서 나온 kind 값만 보고 결정한다 (도구가 늘어도 이 파일만 고치면 됨).
// text·waitingMessage는 메시지 객체 m(키, 값)이고 화면이 현재 언어로 번역한다 (public/i18n.js의 tool.*, wait.*)
import { m, clip } from '../public/i18n.js';

const short = (s: unknown, n = 60): string => {
  if (s == null) return '';
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

const base = (p: unknown) => (p ? String(p).split('/').pop() : '');

// 하위 작업 종류 → 몬스터 계약 키 (실제 그림과 이름은 에셋 팩 manifest의 monsters.<키>가 정한다)
//   investigation: 조사(읽기·검색)   implementation: 구현(코드 수정·일반 명령)
//   testing: 테스트·빌드·린트        documentation: 문서 작성
export const MONSTER_KEYS = ['investigation', 'implementation', 'testing', 'documentation'];
const DOC_EXT = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const TEST_CMD = /\b(test|tests|jest|vitest|pytest|mocha|playwright|cypress|lint|eslint|tsc|typecheck|build|check)\b/i;
const docOrCode = (path: unknown) => (DOC_EXT.test(String(path || '')) ? 'documentation' : 'implementation');

// kind: search | read | write | run | think | delegate | ask | other  (ask: 사람의 답을 기다리는 도구 → waiting 상태)
//   서버가 실패 시 kind: 'fail' 행동을 따로 만든다 (PostToolUseFailure)
// monster: 위 4종 중 하나, 또는 null (생각·위임 등 → 화면은 직전 몬스터 유지)
// 도구 입력은 hook 페이로드의 tool_input(외부 JSON)이라 모양을 모른다
export type ToolInput = Record<string, unknown>;
export type ToolAction = {
  kind: 'search' | 'read' | 'write' | 'run' | 'think' | 'delegate' | 'ask' | 'other';
  icon: string;
  text: ReturnType<typeof m>;
  monster?: string | null;
  waitingKind?: 'question' | 'plan';
  waitingMessage?: string | ReturnType<typeof m>;
};

export function describeTool(toolName: string | undefined, input: ToolInput = {}): ToolAction & { monster: string | null } {
  const d = describe(toolName, input);
  return { ...d, monster: d.monster === undefined ? null : d.monster };
}

function describe(toolName: string | undefined, input: ToolInput): ToolAction {
  switch (toolName) {
    case 'Read':
      return { kind: 'read', icon: '📖', text: m('tool.read', { file: base(input.file_path) }), monster: 'investigation' };
    case 'Glob':
      return { kind: 'search', icon: '🗺️', text: m('tool.glob', { pattern: clip(input.pattern, 40) }), monster: 'investigation' };
    case 'Grep':
      return { kind: 'search', icon: '🔎', text: m('tool.grep', { pattern: clip(input.pattern, 40) }), monster: 'investigation' };
    case 'Edit':
    case 'MultiEdit':
      return { kind: 'write', icon: '✏️', text: m('tool.edit', { file: base(input.file_path) }), monster: docOrCode(input.file_path) };
    case 'Write':
      return { kind: 'write', icon: '📝', text: m('tool.write', { file: base(input.file_path) }), monster: docOrCode(input.file_path) };
    case 'NotebookEdit':
      return { kind: 'write', icon: '📓', text: m('tool.notebook'), monster: 'implementation' };
    case 'Bash':
      return {
        kind: 'run', icon: '⚙️', text: m('tool.bash', { cmd: clip(input.description || input.command, 50) }),
        monster: TEST_CMD.test(String(input.command || '')) ? 'testing' : 'implementation',
      };
    case 'WebSearch':
      return { kind: 'search', icon: '🌐', text: m('tool.webSearch', { query: clip(input.query, 40) }), monster: 'investigation' };
    case 'WebFetch':
      return { kind: 'read', icon: '📡', text: m('tool.webFetch', { url: clip(input.url, 40) }), monster: 'investigation' };
    case 'Task':
    case 'Agent':
      return { kind: 'delegate', icon: '🧚', text: m('tool.delegate', { desc: clip(input.description, 40) }) };
    case 'AskUserQuestion': {
      const q = Array.isArray(input.questions) ? (input.questions[0] as { question?: unknown } | undefined)?.question : input.question;
      return { kind: 'ask', icon: '❓', text: m('tool.ask'), waitingKind: 'question', waitingMessage: q ? short(q, 200) : m('wait.answerQuestion') };
    }
    case 'ExitPlanMode':
      return { kind: 'ask', icon: '🗺️', text: m('tool.plan'), waitingKind: 'plan', waitingMessage: m('wait.approvePlan') };
    case 'TodoWrite':
      return { kind: 'think', icon: '📋', text: m('tool.todo') };
    default:
      if (toolName?.startsWith('mcp__')) {
        return { kind: 'other', icon: '🔌', text: m('tool.mcp', { tool: toolName.split('__').slice(1).join('/') }) };
      }
      return { kind: 'other', icon: '✨', text: m('tool.other', { tool: toolName }) };
  }
}

// 권한 대화상자에 띄울 구체적인 요청 내용 (예: "Bash: rm -rf build")
// n: 대상의 최대 길이 (로그 원문 보기용으로는 Infinity를 넘긴다)
export function permissionDetail(toolName: string | undefined, input: ToolInput = {}, n = 120): string {
  const target = input.command || input.file_path || input.notebook_path || input.url || input.pattern || input.query || input.description;
  const name = toolName?.startsWith('mcp__') ? toolName.split('__').slice(1).join('/') : toolName || 'tool';
  return target ? `${name}: ${n === Infinity ? String(target).trim() : short(target, n)}` : name;
}

export { short };
