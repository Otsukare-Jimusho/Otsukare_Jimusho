// 방 잠금 hook 겹 (업무 계획 7.1·7.2, 기획서 부록 B 3-0 실측): PreToolUse에서 지금 방의 잠금과 맞으면 deny 응답
//  - 설정 겹(--settings permissions.deny)이 진짜 잠금이다. 출근할 때 이미 건 도구 이름 전체 잠금은 도구가 세션에서 빠져
//    PreToolUse가 오지 않는다(3-0 ①). 이 겹은 출근 중에 새로 건 잠금과 Bash 패턴 잠금을 다음 호출부터 막는 보조다.
//  - 서버가 없거나 응답이 늦으면 emit.js가 통과시킨다(3-0 ③ 예산 초과). 상태를 바꾸지 않으므로 nonce·ack 없음.
//  - 매칭은 Claude Code 규칙과 같은 결과가 확실한 것만 한다. 나머지 모양(Read(./.env), WebFetch(domain:…) 등)은
//    여기서 판단하지 않고 설정 겹에 맡긴다(다음 출근부터).
//      `Tool`              tool_name이 정확히 같다
//                          · Agent ↔ Task: 도우미 부르기는 hook에 'Agent'로 오고, 이 버전 도구 목록 이름은 'Task'다(3-0 이름 확인)
//                          · Bash: 설정 겹의 Bash deny가 PowerShell·Monitor까지 빼므로(3-0 이름 확인) 이 겹도 같이 막는다
//      `Bash(<앞부분> *)`   Bash 명령이 그 앞부분 + 공백으로 시작하거나 앞부분과 같다. 앞의 환경 변수 대입(A=1 …)은 벗기고 비교한다
//                          (3-0 ⑥: Claude Code도 `GIT_TRACE=0 git push`를 막았다. `git -C . push` 같은 우회는 막지 못한다)
//                          복합 명령은 &&·||·;·|·|&·&(백그라운드)·줄바꿈으로 나눠 하위 명령마다 비교한다(따옴표 안은 나누지 않음, PM D4-2).
//                          흔한 경우만 — 서브셸·$(…)·백틱·리디렉션 해석은 하지 않는다

const TOOL_RE = /^[A-Za-z_][\w-]*$/;
const BOARD_ALLOWED_RE = /^(?:Read|Grep|Glob|mcp__jimusho-board__[\w-]+)$/;
export function boardToolAllowed(toolName: unknown): boolean {
  return typeof toolName === 'string' && BOARD_ALLOWED_RE.test(toolName);
}
const BASH_PREFIX_RE = /^Bash\((.+) \*\)$/;
const ALIASES: Record<string, string[] | undefined> = { Agent: ['Agent', 'Task'], Task: ['Agent', 'Task'], Bash: ['Bash', 'PowerShell', 'Monitor'] };
const ENV_ASSIGN_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|[^\s'"]*)\s+)+/;

// 명령 앞의 공백과 환경 변수 대입을 벗긴다
export function stripEnvPrefix(command: unknown): string {
  const c = String(command ?? '').trimStart();
  return c.replace(ENV_ASSIGN_RE, '');
}

// 복합 명령 → 하위 명령들. '…'·"…" 안의 구분자는 그대로 두고, 따옴표 밖의 &&·||·;·|·|&·&·줄바꿈에서 나눈다
export function splitCommand(command: unknown): string[] {
  const s = String(command ?? '');
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i]; // "…" 안의 \" 는 따옴표를 닫지 않는다
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; } // \; \| 같은 이스케이프는 구분자가 아니다
    const two = s.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '|&') { out.push(cur); cur = ''; i++; continue; }
    // 백그라운드 &는 구분자. 리디렉션의 &(2>&1 · >&2 · &>file · &>>file)는 아니다
    if (c === '&') {
      const prev = cur.at(-1);
      if (prev === '>' || prev === '<' || s[i + 1] === '>') { cur += c; continue; }
      out.push(cur); cur = ''; continue;
    }
    if (c === ';' || c === '|' || c === '\n' || c === '\r') { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

// rules(locksOf 결과: 정렬·중복 제거된 deny 규칙) 중 이 호출에 걸리는 첫 규칙 → 그 규칙 문자열 | null
export function matchLock(rules: unknown, toolName: unknown, toolInput?: Record<string, unknown> | null): string | null {
  if (!Array.isArray(rules) || !rules.length || typeof toolName !== 'string' || !toolName) return null;
  const names = (rules as unknown[]).filter((r): r is string => typeof r === 'string' && (TOOL_RE.test(r) || r.startsWith('mcp__')));
  // 이름이 정확히 같은 규칙을 먼저(이유 문구에 그 규칙이 나오게), 그다음 연결(Agent↔Task, Bash→PowerShell·Monitor)
  const exact = names.find((r) => r === toolName);
  if (exact) return exact;
  const alias = names.find((r) => ALIASES[r]?.includes(toolName));
  if (alias) return alias;
  for (const rule of rules) {
    if (typeof rule !== 'string') continue;
    const m = BASH_PREFIX_RE.exec(rule);
    if (m && toolName === 'Bash') {
      const prefix = m[1].trim();
      if (!prefix) continue;
      for (const part of splitCommand(toolInput?.command)) {
        const cmd = stripEnvPrefix(part);
        if (cmd === prefix || cmd.startsWith(prefix + ' ')) return rule;
      }
    }
  }
  return null;
}

// 게시판 분기(기획서 11.2, 소유: dev1) — 계약 (W0 확정):
//   createLockGuard({ …, isBoard(a) → boolean }) — isBoard(a)가 true면 잠금과 관계없이
//   Read|Grep|Glob|mcp__jimusho-board__* 가 아닌 PreToolUse를 deny(이유 qb.lockGuard.boardDenied, blocked.rule='board').
//   허용 도구면 동료와 같은 방 잠금 검사를 이어서 한다. isBoard가 없거나 false면 지금과 똑같다(동료 바이트 동일).
//   보조 장치: 예외가 나면 204(통과). 진짜 차단은 실행 인자(--tools·dontAsk·settings deny).
//   주의(P0): 빌트인 플러그인 MCP 도구는 PreToolUse가 오지 않으므로 이 가드로 못 막는다(BOARD_DENY_MCP).
// locksFor(agent) → string[] (rooms.js locksOf),  roomNameFor(agent) → 방 이름(로그·이유 문구),
// t(key, vars) → 서버 언어 번역(이유 문구는 모델이 읽는다 — 주입 블록과 같은 서버 언어)
// 이 모듈이 읽는 PreToolUse hook 페이로드 필드 (외부 JSON)
export type LockHookEvent = { hook_event_name?: unknown; tool_name?: unknown; tool_input?: Record<string, unknown> | null };
export type LockReply = { status: 204; body?: undefined; blocked?: undefined } | { status: 200; body: string; blocked: { rule: string; tool: unknown; room: string } };
export type LockGuardOpts<A> = {
  locksFor?: (a: A) => string[] | null | undefined;
  roomNameFor?: (a: A) => string | null | undefined;
  t?: (key: string, vars?: Record<string, unknown>) => string;
  onError?: (e: unknown) => void;
  isBoard?: (a: A) => boolean;
};
export function createLockGuard<A = unknown>({ locksFor = () => [], roomNameFor = () => '', t = (k) => k, onError = () => {}, isBoard = () => false }: LockGuardOpts<A> = {}) {
  // → { status: 204 } | { status: 200, body, blocked: { rule, tool, room } }
  //   어떤 예외가 나도 204(통과) — 이 겹은 보조이고, 진짜 잠금은 설정 겹이다
  function reply(a: A | null | undefined, ev: LockHookEvent | null | undefined): LockReply {
    try {
      if (!a || !ev || ev.hook_event_name !== 'PreToolUse') return { status: 204 };
      if (isBoard(a) === true && !boardToolAllowed(ev.tool_name)) {
        const room = roomNameFor(a) || '';
        const reason = t('qb.lockGuard.boardDenied', { room, tool: String(ev.tool_name ?? '') });
        const body = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
        return { status: 200, body, blocked: { rule: 'board', tool: ev.tool_name, room } };
      }
      const rules = locksFor(a);
      if (!rules?.length) return { status: 204 }; // 잠금 없는 동료: 지금과 똑같이 204 먼저 (S1)
      const rule = matchLock(rules, ev.tool_name, ev.tool_input);
      if (!rule) return { status: 204 };
      const room = roomNameFor(a) || '';
      const reason = t('hook.lockDenied', { room, tool: rule });
      const body = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
      return { status: 200, body, blocked: { rule, tool: ev.tool_name, room } };
    } catch (e) {
      try { onError(e); } catch {}
      return { status: 204 };
    }
  }
  return { reply };
}
