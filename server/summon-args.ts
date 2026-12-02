// 출근(summon) 때 claude에 넘기는 인자를 만든다. 부작용 없는 순수 함수라 테스트에서 바로 부를 수 있다.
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
