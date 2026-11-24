// 이 대화에 실제로 기록된 시스템 프롬프트(직업·추가 지시)를 추적한다 (기획서 v4 1.2·4.1·4.3).
//
// Claude Code는 기본값(--system-prompt-snapshot on)에서 대화의 첫 요청 때 시스템 프롬프트를 기록하고,
// 이후 요청과 resume에는 다른 --append-system-prompt를 넘겨도 그 기록을 그대로 쓴다.
// 다시 기록되는 때는 /clear(새 대화)와 압축 뒤뿐이다. (0단계 실측 ①, 부록 A)
//
// 그래서 recordedPrompt는 다음 때에만 "그 PTY의 실행 인자"로 갱신한다.
//   - 기록 없이 출근할 때(새 대화를 시작할 때)
//   - SessionStart compact / clear 때
// resume·startup(기록 있음)에서는 유지한다. 이 기능 이전에 시작한 대화는 필드가 없고, 추측해서 채우지 않는다(unknown).
//
// 알려진 한계(0단계 ① 보완): 실제로 다시 기록되는 시점은 "압축 뒤 첫 API 요청"이고, 그 요청을 보내는 프로세스의 인자를 쓴다.
// 앱 PTY에서는 압축과 다음 요청이 같은 프로세스여서 맞는다. 하지만 압축 직후 요청 없이 퇴근하면,
// 실제로는 다음 출근 인자로 기록되는데 여기서는 압축 때의 인자를 기록해 둔다. 드문 경우라 그대로 둔다.
import { systemPromptOf, promptTextOf, labeledFor } from './summon-args.js';
import type { Effective } from './rooms.js';

export const PROMPT_STATES = ['current', 'stale', 'unknown'];
export type PromptState = 'current' | 'stale' | 'unknown';
export type Translate = (key: string, params?: Record<string, unknown>) => string;
// job은 { preset } 또는 { name, prompt } (jobs.js)
export type PromptParts = { job: unknown; role: string };
export type Launch = { parts: PromptParts; text: string; labeled?: boolean };
export type RecordedPrompt = { sessionId: string; parts: PromptParts; text: string; labeled: boolean; at: number };
// 이 모듈이 읽는 동료(agents.json) 필드만
// recordedPrompt는 저장값 그대로(모양을 확인하지 않은 값)도 받는다. 모르는 필드는 무시한다
export type PromptAgent = { name?: string; job?: unknown; role?: string; sessionId?: string | null; hasHistory?: boolean; recordedPrompt?: unknown; [k: string]: unknown };
export type LogLine = { icon: string; key: string; params: Record<string, unknown> };
type RoomLocks = { presets?: unknown; rules?: unknown };

// 비교에 쓰는 원본 값. 번역된 text가 아니라 저장된 job/role을 쓴다(언어를 바꿔도 stale이 되지 않게)
export function partsOf(a: { job?: unknown; role?: string; [k: string]: unknown }): PromptParts {
  return { job: a.job ?? null, role: a.role || '' };
}

// 출근할 때 PTY에 넘기는 값: 원본 parts와 실제로 넘긴 text·형식 (summonArgs와 같은 systemPromptOf·labeledFor를 쓴다)
export function launchOf(a: PromptAgent, t: Translate): Launch {
  const labeled = labeledFor(a as Parameters<typeof labeledFor>[0]); // labeledFor는 sessionId 없음·모양 모를 기록도 false로 처리한다
  return { parts: partsOf(a), text: systemPromptOf(a, t, { labeled }), labeled };
}

// labeled: 이 대화에 기록된 시스템 프롬프트가 이름표 형식인지 (resume 때 같은 형식을 쓰려고 보존한다)
export function makeRecord(sessionId: string, launch: Launch, at = Date.now()): RecordedPrompt {
  return { sessionId, parts: launch.parts, text: launch.text, labeled: launch.labeled === true, at };
}

// summon(): 기록 없이 출근하면 새 대화이므로 이 실행 인자가 기록된다. 기록이 있으면(resume) 지금 값을 유지한다
export function recordOnLaunch(a: PromptAgent, launch: Launch, now = Date.now()): RecordedPrompt | null {
  if (a.hasHistory) return (a.recordedPrompt ?? null) as RecordedPrompt | null;
  return makeRecord(a.sessionId as string, launch, now); // 출근 전에 index가 sessionId를 정한다
}

// SessionStart: compact·clear는 그 PTY의 실행 인자로 다시 기록된다. 나머지(startup·resume·fork)는 유지한다.
// sessionId는 SessionStart가 따라간 뒤의 값(/clear는 새 session_id)
export function recordOnSessionStart<R = RecordedPrompt>(record: R | null | undefined, { source, sessionId, launch, now = Date.now() }: { source?: string; sessionId?: string | null; launch?: unknown; now?: number }): R | RecordedPrompt | null {
  // 부르는 쪽(hook-inject)은 저장값·PTY 실행 인자를 그대로 넘긴다. 모양은 makeRecord가 쓰는 만큼만 믿는다
  if ((source === 'compact' || source === 'clear') && launch) return makeRecord(sessionId as string, launch as Launch, now);
  return record ?? null;
}

// 키 순서와 상관없이 같은 값인지 (job은 { preset } 또는 { name, prompt })
const stable = (v: unknown): string => (v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v ?? null));
export const sameParts = (x: unknown, y: unknown) => stable(partsOf((x || {}) as Partial<PromptParts>)) === stable(partsOf((y || {}) as Partial<PromptParts>));

// current: 기록된 지시 = 지금 저장값 / stale: 바꿨지만 아직 대화에 반영되지 않음 / unknown: 기록 없음(이 기능 이전의 대화)
export function promptState(a: PromptAgent): PromptState {
  const r = a.recordedPrompt as Partial<RecordedPrompt> | null | undefined;
  if (!r || !r.parts || (a.sessionId && r.sessionId !== a.sessionId)) return 'unknown';
  return sameParts(r.parts, partsOf(a)) ? 'current' : 'stale';
}

// 지시 변경 주입의 목표 (계약 5.1): stale일 때만 지금 값의 이름표 붙은 본문. current·unknown이면 null(unknown은 추측해서 넣지 않는다)
export function promptTargetOf(a: PromptAgent, t: Translate): { parts: PromptParts; text: string } | null {
  return promptState(a) === 'stale' ? { parts: partsOf(a), text: promptTextOf(a, t) } : null;
}

// 화면에 보내는 값 (계약 3.5: sessionId는 내보내지 않는다)
export function publicRecordedPrompt(r: RecordedPrompt | null | undefined) {
  return r ? { parts: r.parts, text: r.text, at: r.at } : null;
}

// 저장값을 읽을 때: 모양이 틀린 값은 버린다(unknown으로 표시된다)
export function normalizeRecord(r: any): RecordedPrompt | null { // 저장 파일에서 읽은 값(모양을 모름)
  if (!r || typeof r !== 'object' || typeof r.sessionId !== 'string' || typeof r.text !== 'string' || !r.parts || typeof r.parts !== 'object') return null;
  return { sessionId: r.sessionId, parts: { job: r.parts.job ?? null, role: typeof r.parts.role === 'string' ? r.parts.role : '' }, text: r.text, labeled: r.labeled === true, at: Number(r.at) || 0 };
}

// 직업·추가 지시를 바꿨을 때의 로그 키 (기획서 4.6 거짓 안내 수정, 1.5 계약 5.5)
//   기록된 지시를 아는 대화(current·stale): 지시 변경 블록이 주입된다
//     출근 중 → 다음 의뢰(UserPromptSubmit)부터 "다음 의뢰부터 적용돼요"
//     퇴근 중 → 다음 출근(SessionStart)부터. 기록 없는 동료는 다음 출근이 새 대화라 그냥 "바꿨어요"
//   unknown(이 기능 이전의 대화): 주입하지 않는다 → 기록이 있으면 "새 대화를 시작하거나 대화가 정리될 때"
export function updateLogKey(a: PromptAgent, { promptChanged, online }: { promptChanged?: boolean; online?: boolean }): string {
  if (!promptChanged) return 'log.updated';
  if (promptState(a) !== 'unknown') {
    if (online) return 'log.updatedNextPrompt';
    return a.hasHistory ? 'log.updatedNextShift' : 'log.updated';
  }
  if (a.hasHistory) return 'log.updatedNextConversation';
  return online ? 'log.updatedNextShift' : 'log.updated';
}

// 출근 로그: 따를 방 규칙이 있으면 "📏 '블로그팀' 규칙(v2)과 함께 출근" (effective: rooms.effectiveOf() 결과)
//   fresh(새 대화로 출근)면 "새 대화로 출근했어요" (방 규칙은 SessionStart가 그대로 넣는다)
// 잠금 개수는 화면 기준: 켠 프리셋 수 + 직접 쓴 규칙 수 (방 설정 체크 수·지도 카드 🔒N과 같게, 펼친 deny 규칙 수 아님)
export function lockCountOf(roomLocks: RoomLocks | null | undefined): number {
  const n = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  return roomLocks && typeof roomLocks === 'object' ? n(roomLocks.presets) + n(roomLocks.rules) : 0;
}
// 잠금과 함께 출근하면 출근 로그 다음에 한 줄 더: "🔒 {name}이(가) 잠금 N개와 함께 출근했어요" (잠금 없으면 null → 로그 없음)
//   roomLocks: 지금 방의 { presets, rules } (rooms.json 모양)
export function locksArrivalLog(a: { name?: string }, roomLocks: RoomLocks | null | undefined): LogLine | null {
  const count = lockCountOf(roomLocks);
  return count ? { icon: '🔒', key: 'log.arrivedWithLocks', params: { name: a.name, count } } : null;
}

export function arrivalLog(a: { name?: string }, effective: Effective | null | undefined, { fresh = false } = {}): LogLine {
  if (fresh) return { icon: '🌱', key: 'log.arrivedFresh', params: { name: a.name } };
  return effective
    ? { icon: '📏', key: 'log.arrivedWithRules', params: { name: a.name, room: effective.name, rev: effective.rulesRev } }
    : { icon: '🚪', key: 'log.arrived', params: { name: a.name } };
}
