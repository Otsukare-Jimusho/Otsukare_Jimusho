// 출근(summon) 때 claude에 넘기는 인자를 만든다. 부작용 없는 순수 함수라 테스트에서 바로 부를 수 있다.
import path from 'node:path';
import { jobPrompt } from './jobs.js';

// 번역 함수 (public/i18n.js t의 모양)
export type Translate = (key: string, params?: Record<string, unknown>) => string;
// 실행 인자에 쓰는 동료 필드 (index의 동료 객체 중 일부)
export type RecordedPromptRef = { labeled?: boolean; sessionId?: string | null } | null | undefined;
export type SummonAgent = {
  job?: unknown; role?: string; name: string; sessionId: string; hasHistory?: boolean;
  recordedPrompt?: RecordedPromptRef;
};
// claude --settings JSON (hook·statusLine·permissions)
export type ClaudeSettings = { permissions?: { deny?: unknown; [k: string]: unknown }; [k: string]: unknown };

// 시스템 프롬프트 끝에 붙일 직업 지시 + 추가 지시 (t: 지금 서버 언어의 번역 함수)
//   labeled=false: 예전 형식 "직업\n추가 지시" — 이 기능 이전에 시작한 대화를 resume할 때 바이트 동일하게 유지한다
//   labeled=true : "## 직업\n<직업>\n\n## 추가 지시\n<추가 지시>" (추가 지시가 없으면 그 절은 뺀다, 계약 5.4)
export function systemPromptOf(a: Pick<SummonAgent, 'job' | 'role'>, t: Translate, { labeled = false }: { labeled?: boolean } = {}): string {
  const job: string = jobPrompt(a.job as Parameters<typeof jobPrompt>[0], t);
  if (!labeled) return [job, a.role].filter(Boolean).join('\n');
  return [
    job && `${t('prompt.label.job')}\n${job}`,
    a.role && `${t('prompt.label.role')}\n${a.role}`,
  ].filter(Boolean).join('\n\n');
}

// 지시 변경 블록 안에 넣는 본문: 항상 이름표 붙은 형식 (dev3 instructions-overlay가 쓴다)
export function promptTextOf(a: Pick<SummonAgent, 'job' | 'role'>, t: Translate): string {
  return systemPromptOf(a, t, { labeled: true });
}

// 이번 출근에 이름표 형식을 쓸지
//   새 대화(기록 없음) → 이름표
//   resume → 그 대화가 이름표 형식으로 기록됐을 때만(압축 뒤 다시 기록되는 형식이 대화 안에서 바뀌지 않게).
//   이 기능 이전의 대화·다른 대화의 기록(unknown)은 예전 형식 그대로
export function labeledFor(a: Pick<SummonAgent, 'hasHistory' | 'recordedPrompt' | 'sessionId'>): boolean {
  if (!a.hasHistory) return true;
  const r = a.recordedPrompt;
  return !!r && r.labeled === true && r.sessionId === a.sessionId;
}

// 방 잠금(3단계, 계약 7.2): 잠금이 있으면 --settings에 permissions.deny로 싣는다 → Claude Code가 직접 막는다(설정 겹)
//   잠금이 없으면 settings를 그대로 돌려준다 → --settings JSON이 지금과 바이트 동일(S1, permissions 키를 넣지 않는다)
//   locks: rooms.js locksOf()가 만든 정렬·중복 제거된 deny 규칙. 혹시 settings에 이미 deny가 있으면 지우지 않고 뒤에 붙인다
export function settingsWithLocks<S extends ClaudeSettings>(settings: S, locks: unknown = []): S {
  const list = normalizeLocks(locks);
  if (!list.length) return settings;
  const prev = Array.isArray(settings?.permissions?.deny) ? settings.permissions.deny : [];
  return { ...settings, permissions: { ...settings?.permissions, deny: [...new Set([...prev, ...list])] } };
}
// 문자열만, 앞뒤 공백 제거, 빈 값·중복 제거, 정렬 (비교·표시용으로 모양을 하나로)
export function normalizeLocks(locks: unknown): string[] {
  return [...new Set((Array.isArray(locks) ? locks : []).filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean))].sort();
}
export function sameLocks(x: unknown, y: unknown): boolean {
  const a = normalizeLocks(x), b = normalizeLocks(y);
  return a.length === b.length && a.every((s, i) => s === b[i]);
}
// 공개 필드 locksPending: 출근 중이고, 이번 출근 실행 인자의 잠금(launchLocks)이 지금 방 잠금과 다르면 true
//   퇴근 중이면 다음 출근 때 지금 잠금으로 뜨므로 false. launchLocks가 없으면(잠금 없이 출근) 빈 목록으로 본다
export function locksPendingOf({ online, launchLocks, locks }: { online?: unknown; launchLocks?: unknown; locks?: unknown }): boolean {
  return !!online && !sameLocks(launchLocks, locks);
}

// 대화 기록이 있으면 resume, 없으면 정해 둔 새 세션 ID로 시작한다 (sessionId는 호출하는 쪽이 미리 정한다)
export function summonArgs(a: SummonAgent, { settings, t, locks = [] }: { settings: ClaudeSettings; t: Translate; locks?: unknown }): string[] {
  return [
    '--settings', JSON.stringify(settingsWithLocks(settings, locks)),
    '--append-system-prompt', systemPromptOf(a, t, { labeled: labeledFor(a) }),
    '-n', a.name,
    ...(a.hasHistory ? ['--resume', a.sessionId] : ['--session-id', a.sessionId]),
  ];
}

// ── 게시판 실행 인자 (기획서 11.2·11.15, 소유: dev1) — 계약 (W0 확정) ──────────────────
//   boardSummonArgs(board, { settings, locks = [], mcpConfigPath, addDirs = [], model, prompt, name }) → string[]
//     board  = { sessionId, hasHistory }   (boards.js의 board 객체. 다른 필드는 보지 않는다)
//     settings = hookSettings()(hook + statusLine). 여기에 방 잠금(locks)과 BOARD_DENY_MCP를 permissions.deny로 합산한다
//     순서: --settings <JSON> --tools "Read,Grep,Glob" --mcp-config <mcpConfigPath> --strict-mcp-config
//           --allowedTools "mcp__jimusho-board" --permission-mode dontAsk [--add-dir <d>]… [--model <m>]
//           --append-system-prompt <prompt> -n <name> (--resume <sid> | --session-id <sid>)
//     addDirs: 호출하는 쪽이 boardAddDirs로 거른 목록(최대 20). 방 잠금에 경로 지정 규칙이 있으면 빈 배열을 넘긴다.
//     model: resolveModel 결과. 비었거나 'default'면 --model을 붙이지 않는다(Q11).
//     name: 화면 이름 "<방 이름> 게시판"(서버 언어로 호출하는 쪽이 만든다)
//     순수 함수. 예외를 던지지 않는다. 일반 동료의 summonArgs는 바이트 동일(AC13).
//   BOARD_DENY_MCP: 빌트인 플러그인 MCP 도구(PreToolUse hook·dontAsk를 거치지 않는다 — P0 실측) → 설정 deny로만 막힌다
//   boardAddDirs(candidates, { locks, home }) → { dirs: string[], limited: boolean }
//     11.2 --add-dir 조건: 경로 지정 잠금(Read(…)·Grep(…)·Glob(…))이 하나라도 있으면 dirs=[] · limited=true.
//     사용자 홈·드라이브 루트·깊이 1 이하 폴더 제외, 중복 제거, 최대 20.
export const BOARD_TOOLS = 'Read,Grep,Glob';
export const BOARD_MCP_ALLOW = 'mcp__jimusho-board';
// 빌트인 플러그인 MCP(사용자가 설치하지 않아도 뜬다). P0: easel은 연결되면 hook·dontAsk 없이 실행됨. computer-use는 9.3 /mcp에
// 미연결(◯)로 보였고, 데스크톱 앱 등에서 연결되면 같은 위험이라 미리 막는다(PM D-P1b). claude를 올리면 /mcp로 다시 확인한다
export const BOARD_DENY_MCP = ['mcp__computer-use', 'mcp__easel'];

export type BoardSummonOptions = {
  settings?: ClaudeSettings; locks?: unknown; mcpConfigPath?: string | null; addDirs?: unknown;
  model?: unknown; prompt?: string | null; name?: string | null;
};
export function boardSummonArgs(board: { sessionId: string; hasHistory?: boolean } | null | undefined, { settings = {}, locks = [], mcpConfigPath, addDirs = [], model, prompt = '', name = '' }: BoardSummonOptions = {}): string[] {
  const dirs = (Array.isArray(addDirs) ? addDirs : []).filter((d): d is string => typeof d === 'string' && !!d).slice(0, BOARD_MAX_ADD_DIRS);
  const m = typeof model === 'string' ? model.trim() : '';
  return [
    '--settings', JSON.stringify(settingsWithLocks(settings, [...normalizeLocks(locks), ...BOARD_DENY_MCP])),
    '--tools', BOARD_TOOLS,
    '--mcp-config', String(mcpConfigPath ?? ''), '--strict-mcp-config',
    '--allowedTools', BOARD_MCP_ALLOW,
    '--permission-mode', 'dontAsk',
    ...dirs.flatMap((d) => ['--add-dir', d]),
    ...(m && m !== 'default' ? ['--model', m] : []),
    '--append-system-prompt', String(prompt ?? ''),
    '-n', String(name ?? ''),
    ...(board?.hasHistory ? ['--resume', board.sessionId] : ['--session-id', board?.sessionId as string]),
  ];
}

export const BOARD_MAX_ADD_DIRS = 20;
// 경로 지정 잠금: 괄호가 있는 Read(…)·Grep(…)·Glob(…) (rooms.js:35 모양)
const PATH_LOCK_RE = /^(?:Read|Grep|Glob)\(.+\)$/;
export function hasPathLock(locks: unknown): boolean {
  return normalizeLocks(locks).some((r) => PATH_LOCK_RE.test(r));
}
export function boardAddDirs(candidates: unknown, { locks = [], home = '', max = BOARD_MAX_ADD_DIRS }: { locks?: unknown; home?: string; max?: number } = {}): { dirs: string[]; limited: boolean } {
  if (hasPathLock(locks)) return { dirs: [], limited: true };
  const out: string[] = [];
  const seen = new Set();
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (typeof c !== 'string' || !c.trim()) continue;
    const P = /^[A-Za-z]:[\\/]/.test(c) || c.startsWith('\\\\') ? path.win32 : path.posix;
    const d = P.resolve(c.trim());
    const key = P === path.win32 ? d.toLowerCase() : d;
    if (seen.has(key)) continue;
    const root = P.parse(d).root;
    const depth = d.slice(root.length).split(P.sep).filter(Boolean).length;
    if (d === root || depth <= 1) continue; // 드라이브 루트·깊이 1 이하(/Users, C:\\work)
    if (home && (P === path.win32 ? P.resolve(home).toLowerCase() === key : P.resolve(home) === d)) continue; // 사용자 홈
    seen.add(key);
    out.push(d);
    if (out.length >= max) break;
  }
  return { dirs: out, limited: false };
}
