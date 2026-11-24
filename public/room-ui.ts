// 방(워크스페이스) 화면: 방 설정 패널 · 사무소 규칙 설정 · 고용 창 `방` 드롭다운과 폴더 추천 · 파티 카드 방 칩 · 받는 지시 보기 (기획서 v4 4.5·4.6, 업무 계획 6장)
//  - app.js는 initRoomUI(ctx)로 상태·send·toast·hire를 넘기고, renderAll()에서 refreshRoomUI()를 부른다
//  - 지도 화면(public/map.js, dev5)은 openRoomSettings(roomId)와 openOfficeSettings()를 부른다
//  - 2단계: state.office(null | {rules, rulesRev, prevRules, history}) · state.roomTemplates · 방의 defaultCwd·history · 에이전트 officePending·officeInjected
//  - 서버 계약(업무 계획 3.5·3.6): state.rooms(snapshot.rooms / {type:'rooms'}), 에이전트 공개 필드
//    roomId · rulesPending · promptState · injected · recordedPrompt · promptPending · promptInjected (1.5). 저장 후 적용 인원은 화면이 rooms+agents로 계산한다
//  - 이 파일 최상위에서는 DOM을 만지지 않는다 (순수 함수는 node 테스트에서 불러 쓴다)
import { t, tx, getLang, LOCALES, hasKey } from './i18n.js';
import { initBundleUI, openBundleManager, refreshBundleUI, onBundleError } from './bundle-ui.js';

export const LOBBY_ID = 'lobby';
export const OFFICE_ID = '__office'; // 방 설정 패널을 사무소 규칙 설정으로 쓸 때의 표시 (rooms.json의 방 id가 아님)
export const RULES_MAX = 4000; // server/rooms.js와 같은 값
export const NAME_MAX = 20; // grapheme
const FAKE_LINE = [/^\[\s*오츠카레 사무소\s*·/, /^\[\s*otsukare jimusho\s*·/i, /^===\s*방 규칙/, /^===\s*room rules/i, /^===\s*사무소 규칙/, /^===\s*office rules/i];
const EXAMPLES = ['conclusion', 'polite', 'planFirst', 'dont'];
const BLANK = '___';
const NAME_BAD = new RegExp(`[\r\n${String.fromCharCode(0x2028, 0x2029)}#]`); // 줄바꿈 문자(LS/PS 포함)와 # (server/rooms.js와 같음)

// 서버가 보내는 모양 (snapshot·rooms·agents 메시지, 업무 계획 3.5·3.6). 화면이 읽는 필드만 적는다
export type Locks = { presets?: string[]; rules?: string[] };
export type Integration = { mode?: string; branch?: string | null; verify?: string | null };
export type HistoryEntry = { kind?: unknown; at?: number | null; rev?: number | null; rules?: unknown; before?: unknown; after?: unknown; op?: string | null; name?: string | null };
export type Room = {
  id: string; name?: string | null; order?: number; deletedAt?: number | null;
  rules?: string; rulesRev?: number; prevRules?: string | null; history?: (HistoryEntry | null)[];
  defaultCwd?: string | null; locks?: Locks; bundleIds?: string[]; integration?: Integration | null;
};
export type Office = { rules?: string; rulesRev?: number; prevRules?: string | null; history?: (HistoryEntry | null)[] };
export type Bundle = { id: string; name: string; rules?: string; rev?: number };
type Injected = { text?: string; rulesRev?: number; roomId?: string | null };
export type Agent = {
  id?: string; name?: string; status?: string; roomId?: string | null; cwd?: string; worktree?: { repo?: string } | null;
  job?: { preset?: string; prompt?: string; name?: string } | null; role?: string;
  rulesPending?: boolean; promptPending?: boolean; officePending?: boolean; locksPending?: boolean; locks?: string[];
  promptState?: string; recordedPrompt?: { text?: string } | null;
  injected?: Injected | null; officeInjected?: Injected | null; promptInjected?: { parts?: Agent; text?: string } | null;
};
export type Limits = { limits?: { roomAgents?: number; effectiveTotal?: number } } | null | undefined;
// app.js가 initRoomUI로 넘기는 것
export type RoomCtx = {
  state: { connected?: boolean; rooms?: Room[]; agents: Map<string, Agent>; office?: Office | null; bundles?: Bundle[]; roomTemplates?: { name?: string }[]; defaultCwd?: string } & Limits & object;
  send: (msg: object) => boolean; toast: (text: string) => void; hire: { roomId: string; editId?: string | null };
};
// $로 찾는 요소: 입력란·선택·창·버튼을 같은 $로 찾으므로 쓰는 속성을 합친 모양 (+ 다시 그리기 캐시). 없으면 null이지만 대부분 있다고 보고 쓴다
type El = HTMLInputElement & HTMLDialogElement & { renderedHTML?: string; renderedFor?: string | null; renderedShown?: string };

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemeCount = (s: string) => (segmenter ? [...segmenter.segment(s)].length : [...s].length);
const fmtNum = (n: unknown) => Number(n).toLocaleString('en-US');

// ───────── 순수 함수 (테스트 대상) ─────────
const LOBBY: Room = { id: LOBBY_ID, name: null, order: 0 };
// 살아 있는 방 목록(로비 먼저, order 순). 서버가 아직 rooms를 보내지 않으면 로비만
export function liveRooms(rooms: Room[] | null | undefined): Room[] {
  const list = (Array.isArray(rooms) ? rooms : []).filter((r) => r && !r.deletedAt);
  if (!list.some((r) => r.id === LOBBY_ID)) list.unshift(LOBBY);
  return list.sort((a, b) => (a.id === LOBBY_ID ? -1 : b.id === LOBBY_ID ? 1 : (a.order ?? 0) - (b.order ?? 0)));
}
export const roomName = (room: Room | null | undefined): string => (!room || room.id === LOBBY_ID ? room?.name || t('room.lobby') : room.name as string);
// 동료가 실제로 있는 방: 없거나, 없는 방이거나, 삭제된 방이면 로비 (server/rooms.js roomIdOf와 같은 규칙)
export function roomOfAgent(agent: Agent | null | undefined, rooms: Room[] | null | undefined): Room {
  const room = agent?.roomId && (rooms || []).find((r) => r.id === agent.roomId);
  return room && !room.deletedAt ? room : (rooms || []).find((r) => r.id === LOBBY_ID) || LOBBY;
}
export const membersOf = (roomId: string, agents: Iterable<Agent>) => [...agents].filter((a) => (a.roomId || LOBBY_ID) === roomId);
// 방 하나에 둘 수 있는 동료 수 (server/rooms.js ROOM_AGENTS_MAX, limits.roomAgents). 로비는 한도 없음
export const ROOM_AGENTS_MAX = 8;
export const roomAgentsMaxOf = (state: Limits) => Number(state?.limits?.roomAgents) || ROOM_AGENTS_MAX;
// 그 방이 가득 찼는지 (소속은 roomOfAgent 기준 — 서버 roomFull과 같다). except: 옮기는 동료 자신은 세지 않는다
export function roomIsFull(roomId: string, rooms: Room[] | null | undefined, agents: Iterable<Agent>, { max = ROOM_AGENTS_MAX, except = null as Agent | null } = {}) {
  if (roomId === LOBBY_ID) return false;
  let n = 0;
  for (const a of agents) if (a !== except && roomOfAgent(a, rooms).id === roomId) n++;
  return n >= max;
}

// 규칙 입력 정리: 서버 validateRules와 같은 정규화 (줄바꿈 \n, 앞뒤 공백 제거)
export const normalizeRules = (text: unknown) => String(text ?? '').replace(/\r\n?/g, '\n').trim();
// 화면에서 먼저 막는 검사. 서버도 같은 검사를 한다. 통과하면 null, 아니면 메시지 키
export function checkName(name: unknown) {
  const v = String(name ?? '').trim();
  if (!v) return 'room.err.nameEmpty';
  if (NAME_BAD.test(v)) return 'room.err.nameChars';
  if (graphemeCount(v) > NAME_MAX) return 'room.err.nameTooLong';
  return null;
}
export function checkRules(text: unknown) {
  const rules = normalizeRules(text);
  if (rules.length > RULES_MAX) return 'room.err.rulesTooLong';
  if (rules.split('\n').some((l) => FAKE_LINE.some((re) => re.test(l.trimStart())))) return 'room.err.rulesFake';
  return null;
}

// 저장 후 안내: 이 방 동료를 일하는(출근한) 동료와 퇴근한 동료로 나눈다
//  roomId가 OFFICE_ID면 모든 동료 (사무소 규칙은 로비 포함 전원에게 간다)
export function applySummary(roomId: string, agents: Iterable<Agent>) {
  const list = roomId === OFFICE_ID ? [...agents] : membersOf(roomId, agents);
  const off = list.filter((a) => a.status === 'offline').length;
  return { total: list.length, active: list.length - off, off };
}
// kind: 'save' | 'revert'(직전 버전) | 'revertRev'(이력의 그 버전 → 새 rev, from = 고른 버전)
export function summaryText(kind: string, roomId: string, agents: Iterable<Agent>, rev?: number, from?: number) {
  const s = applySummary(roomId, agents);
  const head = kind === 'revert' ? t('room.reverted', { rev }) : kind === 'revertRev' ? t('room.revertedTo', { from, rev }) : t('room.saved');
  if (!s.total) return `${head} ${t(roomId === OFFICE_ID ? 'room.savedNobodyOffice' : 'room.savedNobody')}`;
  const parts: string[] = [];
  if (s.active) parts.push(t('room.savedActive', { count: s.active }));
  if (s.off) parts.push(t('room.savedOff', { count: s.off }));
  return `${head} ${t('room.savedApplied', { count: s.total, detail: parts.join(', ') })}`;
}

// 파티 카드 칩 상태. pending: null | 'rules'(새 규칙 대기) | 'release'(규칙 해제 대기 — 로비로 옮겼거나 방 규칙을 비움)
//   | 'prompt'(바뀐 직업·추가 지시 대기) | 'promptRevert'(원래 지시로 되돌림 대기) — 1.5
//   | 'office'(새 사무소 규칙 대기) | 'officeRelease'(사무소 규칙 해제 대기) — 2단계
//   ↻는 rulesPending || promptPending || officePending. 여럿이면 칩 문구는 방 규칙 → 지시 → 사무소 순으로 하나, 툴팁은 pendings 전부
export const promptPendingKind = (agent: Agent | null | undefined) => (!agent?.promptPending ? null : agent.promptState === 'current' ? 'promptRevert' : 'prompt');
export const officePendingKind = (agent: Agent | null | undefined, office: Office | null | undefined) => (!agent?.officePending ? null : office?.rules ? 'office' : 'officeRelease');
//   | 'locks'(잠금이 출근 때와 다름 — 3단계 locksPending). locked: 지금 방 잠금 규칙 수 (0이면 🔒 없음)
export function chipModel(agent: Agent | null | undefined, rooms: Room[] | null | undefined, office: Office | null = null) {
  const room = roomOfAgent(agent, rooms);
  const pendings = [
    agent?.rulesPending ? (room.id !== LOBBY_ID && room.rules ? 'rules' : 'release') : null,
    promptPendingKind(agent),
    officePendingKind(agent, office),
    agent?.locksPending ? (agent.locks?.length ? 'locks' : 'locksRelease') : null, // 잠금을 다 풀었으면 해제 대기
  ].filter((k): k is string => !!k);
  const locked = agentLockCount(agent, room); // 화면 기준 개수(프리셋 수 + 직접 쓴 규칙 수) — PM 11-20
  return { lobby: room.id === LOBBY_ID, name: roomName(room), pending: pendings[0] ?? null, pendings, locked };
}

// 직업·추가 지시 원본 값 비교 (server/recorded-prompt.js partsOf·sameParts와 같은 규칙: 키 순서 무시)
const partsOf = (a: Agent) => ({ job: a?.job ?? null, role: a?.role || '' });
const stable = (v: unknown): string => (v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v ?? null));
export const sameParts = (x: Agent | null | undefined, y: Agent | null | undefined) => stable(partsOf(x || {})) === stable(partsOf(y || {}));

// 지금 저장된 직업·추가 지시 (server/summon-args.js systemPromptOf와 같은 조합, 화면 언어로)
export function savedPromptOf(agent: Agent | null | undefined) {
  const job = agent?.job;
  const jp = job?.preset ? t(`prompt.${job.preset}`) : job?.prompt || t('prompt.custom', { name: job?.name || '' });
  return [jp, agent?.role].filter(Boolean).join('\n');
}

// 받는 지시 보기 내용
//  job: 직업·추가 지시 ({ state, text, change, fresh }) · room: 받은 방 규칙 ({ text } | null) · pending: 대기 중인 새 규칙
//  job.change (1.5, 업무 계획 5.1·5.6):
//    출근 중:
//    'pending'   — 바뀐 지시를 다음 의뢰부터 덧붙인다 (promptPending)
//    'applied'   — 바뀐 지시를 대화에 덧붙여 따르는 중 (promptInjected.parts가 지금 저장값과 같음) · injectedText에 본문
//    'revert'    — 원래 지시로 되돌렸고, 덧붙였던 지시를 무시하라는 안내가 다음 의뢰에 나간다
//    퇴근 중 (promptInjected는 보지 않는다 — 다음 출근 때 SessionStart가 다시 판단, PM 결정 11-19):
//    'nextShift'       — stale: 다음 출근 때 덧붙인다
//    'nextShiftRevert' — current인데 덧붙인 지시가 남아 있음: 다음 출근 때 원래 지시로 되돌린다고 알린다
//  job.fresh: 'button'(퇴근 중 → [새 대화로 출근]) | 'online'(출근 중 → 퇴근한 뒤 가능) | null — unknown·stale일 때만
//  office (2단계): { shown, injected: {text, rev} | null, pending: {kind:'rules', rev, rules} | {kind:'release'} | null }
//    shown — 사무소 규칙이 있거나, 대화에 들어갔거나, 대기 중일 때만 절을 보여 준다 (설정하지 않은 사용자에게는 지금 그대로)
export type PromptJob = { state: string; text: string; change?: string | null; injectedText?: string; fresh?: string | null };
export function promptViewModel(agent: Agent | null | undefined, rooms: Room[] | null | undefined, { savedPrompt = savedPromptOf(agent), office = null as Office | null } = {}) {
  const rec = agent?.recordedPrompt;
  const state = agent?.promptState || (rec ? 'current' : 'unknown');
  const job: PromptJob = state === 'unknown' || !rec ? { state: 'unknown', text: savedPrompt } : { state, text: rec.text || '' };
  const pi = agent?.promptInjected?.parts ? agent.promptInjected : null;
  const offline = agent?.status === 'offline';
  job.change = null;
  if (job.state === 'stale') {
    if (offline) job.change = 'nextShift';
    else if (agent?.promptPending) job.change = 'pending';
    else if (pi && sameParts(pi.parts, agent)) Object.assign(job, { change: 'applied', injectedText: pi.text || '' });
  } else if (job.state === 'current') {
    if (offline) job.change = pi ? 'nextShiftRevert' : null;
    else if (agent?.promptPending) job.change = 'revert';
  }
  job.fresh = job.state === 'current' ? null : offline ? 'button' : 'online';
  const inj = agent?.injected?.text ? agent.injected : null;
  let pending: { kind: 'rules'; name?: string | null; rev?: number; rules?: string } | { kind: 'release' } | null = null;
  if (agent?.rulesPending) {
    const room = roomOfAgent(agent, rooms);
    pending = room.id !== LOBBY_ID && room.rules
      ? { kind: 'rules', name: room.name, rev: room.rulesRev, rules: room.rules }
      : { kind: 'release' };
  }
  const oi = agent?.officeInjected?.text ? agent.officeInjected : null;
  const opk = officePendingKind(agent, office);
  const officePending = opk === 'office' ? { kind: 'rules', rev: office!.rulesRev, rules: office!.rules } : opk ? { kind: 'release' } : null;
  return {
    job, room: inj ? { text: inj.text, rev: inj.rulesRev } : null, pending,
    office: { shown: !!(office?.rules || oi || officePending), injected: oi ? { text: oi.text, rev: oi.rulesRev } : null, pending: officePending },
    // 3단계: 지금 방 잠금(publicAgent.locks)과 출근 때 잠금과 다른지(locksPending). 잠금도 대기도 없으면 절을 보이지 않는다
    locks: { list: Array.isArray(agent?.locks) ? agent.locks : [], count: agentLockCount(agent, roomOfAgent(agent, rooms)), pending: !!agent?.locksPending },
  };
}

// ───────── 3단계: 잠금 · 묶음 ─────────
// 잠금 프리셋 (server/rooms.js LOCK_PRESETS와 같은 값 — 테스트가 비교한다)
export const LOCK_PRESETS: Record<string, string[]> = { noEdit: ['Edit', 'Write', 'NotebookEdit'], noShell: ['Bash', 'PowerShell', 'Monitor'], noWeb: ['WebFetch', 'WebSearch'], noSpawn: ['Agent'] };
export const LOCK_RULES_MAX = 30, LOCK_RULE_LEN = 200;
const LOCK_RULE_RE = /^[A-Za-z_][\w-]*(\(.+\))?$/;
// hook 겹(출근 중 바꾼 잠금도 앱이 바로 막음)이 있는지. G3-0 ③ 결과에 따라 정한다 — 칩 툴팁·저장 안내 문구가 달라진다
export const LOCK_HOOK_LAYER = true; // G3-0 PASS (hook 겹 포함, PM 11-20)
export const BUNDLES_MAX_PER_ROOM = 5; // 합친 길이 한도는 아래 TOTAL_MAX(사무소 규칙 포함 합계)가 맡는다

// 고급 규칙 칸 → 줄 목록 (앞뒤 공백 제거, 빈 줄 제외)
export const parseLockRules = (text: unknown) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
// 비교용 정규화: 프리셋은 정해진 순서, 규칙은 쓴 순서 그대로(중복 제거)
export function normalizeLocks(locks: Locks | null | undefined) {
  const presets = Object.keys(LOCK_PRESETS).filter((k) => (locks?.presets || []).includes(k));
  const rules = [...new Set((locks?.rules || []).map((r) => String(r).trim()).filter(Boolean))];
  return { presets, rules };
}
export const sameLocks = (x: Locks | null | undefined, y: Locks | null | undefined) => JSON.stringify(normalizeLocks(x)) === JSON.stringify(normalizeLocks(y));
export const lockCount = (locks: Locks | null | undefined) => { const n = normalizeLocks(locks); return n.presets.length + n.rules.length; };
// 동료 잠금 개수 (화면 기준: 프리셋 수 + 직접 쓴 규칙 수). publicAgent.locks는 펼친 deny 규칙이라 그대로 세면 프리셋 하나가 여러 개가 된다
//  지금 방의 locks가 있으면 그걸로, 없으면(서버가 아직 rooms를 안 보냄 등) deny 목록을 프리셋으로 묶어 센다. 잠금이 없는 동료는 0
export function agentLockCount(agent: Agent | null | undefined, room: Room | null | undefined) {
  if (!Array.isArray(agent?.locks) || !agent.locks.length) return 0;
  return room?.locks ? lockCount(room.locks) : lockLabels(agent.locks).length;
}
// hook 겹(출근 중에도 바로 막음)이 판단하는 규칙인지 — server/lock-guard.js matchLock과 같은 기준:
//  도구 이름 하나(`Edit`, `mcp__…`) 또는 `Bash(<앞부분> *)`. 그 밖의 모양(Read(./.env) 등)은 설정 겹이 다음 출근부터 막는다
export const hookCovers = (rule: string) => /^[A-Za-z_][\w-]*$/.test(rule) || String(rule).startsWith('mcp__') || /^Bash\((.+) \*\)$/.test(rule);
// 잠금 변경이 언제 걸리는지: 'hook'(바뀐 것이 모두 hook 겹이 판단) · 'nextShift'(hook 겹이 판단하지 않는 고급 규칙만 바뀜) · 'mixed'
//  프리셋은 도구 이름이라 언제나 hook 겹이 판단한다. 바뀐 것 = 더하거나 뺀 프리셋·규칙
export function lockChangeKind(before: Locks | null | undefined, after: Locks | null | undefined) {
  const b = normalizeLocks(before), a = normalizeLocks(after);
  const diff = (x: string[], y: string[]) => x.filter((v) => !y.includes(v));
  const presets = [...diff(a.presets, b.presets), ...diff(b.presets, a.presets)];
  const rules = [...diff(a.rules, b.rules), ...diff(b.rules, a.rules)];
  const covered = presets.length + rules.filter(hookCovers).length;
  const later = rules.filter((r) => !hookCovers(r)).length;
  return later && !covered ? 'nextShift' : later ? 'mixed' : 'hook';
}
// 파일 수정 금지만 걸고 명령 실행 금지는 없을 때 (명령으로도 파일을 고칠 수 있다 — G3-I2 안내)
export const editNeedsShell = (locks: Locks | null | undefined) => { const n = normalizeLocks(locks); return n.presets.includes('noEdit') && !n.presets.includes('noShell'); };
// 화면에서 먼저 막는 검사 (server/rooms.js validateLocks와 같은 규칙). 통과하면 null, 아니면 { k, line? }
export function checkLocks(locks: Locks | null | undefined): { k: string; line?: string } | null {
  if ((locks?.presets || []).some((p) => !(p in LOCK_PRESETS))) return { k: 'room.locksErrPreset' };
  const rules = (locks?.rules || []).map((r) => String(r));
  if (rules.length > LOCK_RULES_MAX) return { k: 'room.locksErrTooMany' };
  for (const r of rules) {
    if (/[\r\n]/.test(r) || r.length > LOCK_RULE_LEN) return { k: 'room.locksErrTooLong', line: r };
    if (!LOCK_RULE_RE.test(r)) return { k: 'room.locksErrShape', line: r };
  }
  return null;
}
// 잠금 deny 목록을 사람이 읽는 꼴로: 프리셋 도구가 모두 있으면 프리셋 이름 하나로, 나머지는 그대로
export function lockLabels(deny: unknown) {
  const left = new Set<string>(Array.isArray(deny) ? deny : []);
  const out: { preset?: string; rule?: string }[] = [];
  for (const [k, tools] of Object.entries(LOCK_PRESETS)) {
    if (tools.every((x) => left.has(x))) { tools.forEach((x) => left.delete(x)); out.push({ preset: k }); }
  }
  for (const r of left) out.push({ rule: r });
  return out;
}

// 방에 붙은 묶음 (bundleIds 순서, 없는 묶음은 뺀다)
export const attachedBundles = (ids: unknown, bundles: Bundle[] | null | undefined) => (Array.isArray(ids) ? ids : []).map((id) => (bundles || []).find((b) => b.id === id)).filter((b): b is Bundle => !!b);
// 동료가 받는 합친 규칙 길이 (server effectiveOf와 같은 모양: 방 규칙 + 묶음마다 "### 이름\n본문")
export function effectiveLength(rules: unknown, ids: unknown, bundles: Bundle[] | null | undefined) {
  const parts = [normalizeRules(rules), ...attachedBundles(ids, bundles).map((b) => `### ${b.name}\n${b.rules ?? ''}`)].filter(Boolean);
  return parts.join('\n\n').length;
}
// 사무소 규칙 + 효과 방 규칙(방 규칙 + 묶음) 합계 한도 (hook additionalContext가 1만 자를 넘으면 모델에 앞 2천 자만 가므로 — PM 계약, server limits.effectiveTotal)
export const TOTAL_MAX = 5000;
export const totalMaxOf = (state: Limits) => Number(state?.limits?.effectiveTotal) || TOTAL_MAX;
// 방마다 합계 (살아 있는 방, 로비 제외 — 로비는 규칙이 없지만 사무소 규칙만으로도 한도를 본다)
//  override: { roomId?, rules?, bundleIds? } 저장 전 방 입력값 · bundle: { id, rules, name } 저장 전 묶음 · office: 저장 전 사무소 규칙
export type RoomTotal = { room: Room; total: number };
export function roomTotals(rooms: Room[] | null | undefined, bundles: Bundle[] | null | undefined, officeRules: unknown,
  { override = null as { roomId?: string; rules?: string; bundleIds?: string[] } | null, bundle = null as Partial<Bundle> | null } = {}): RoomTotal[] {
  const list = bundle ? (bundles || []).map((b) => (b.id === bundle.id ? { ...b, ...bundle } : b)) : bundles;
  const officeLen = normalizeRules(officeRules).length;
  return liveRooms(rooms).map((r) => {
    const o = override && override.roomId === r.id ? override : null;
    const rules = o?.rules ?? r.rules ?? '';
    const ids = o?.bundleIds ?? r.bundleIds ?? [];
    return { room: r, total: officeLen + effectiveLength(rules, ids, list) };
  });
}
// 가장 긴 방 (없으면 null)
export const maxTotal = (totals: RoomTotal[], filter: (x: RoomTotal) => boolean = () => true) => totals.filter(filter).reduce<RoomTotal | null>((m, x) => (!m || x.total > m.total ? x : m), null);
// 그 묶음을 쓰는 살아 있는 방
export const bundleUsers = (bundleId: string, rooms: Room[] | null | undefined) => (rooms || []).filter((r) => !r.deletedAt && (r.bundleIds || []).includes(bundleId));
// 목록에서 i번째를 d(-1/+1)만큼 옮긴 새 배열
export function moveItem<T>(list: T[], i: number, d: number) {
  const j = i + d;
  if (i < 0 || j < 0 || i >= list.length || j >= list.length) return list.slice();
  const out = list.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}
// 다운로드 파일 이름: AGENTS-<방>.md (파일 이름에 못 쓰는 글자는 _)
export const exportFileName = (name: string | null | undefined) => `AGENTS-${String(name || 'room').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'room'}.md`;

// 사무소 규칙을 방 설정 패널이 다루는 모양으로 (이름 없음, 규칙 없으면 rev 0)
export function officeAsRoom(office: Office | null | undefined): Room {
  return { id: OFFICE_ID, name: null, rules: office?.rules ?? '', rulesRev: office?.rulesRev ?? 0, prevRules: office?.prevRules ?? null, history: office?.history ?? [] };
}

// 변경 이력 목록: 최신이 위. 규칙 항목은 지금 본문과 다르면 "이 버전으로 되돌리기"를 할 수 있다
export type HistoryRow = ReturnType<typeof historyModel>[number];
export function historyModel(history: unknown, current: Room | null | undefined) {
  const curRules = current?.rules ?? '';
  return (Array.isArray(history) ? history as HistoryEntry[] : [])
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => h && typeof h.kind === 'string')
    .sort((x, y) => (Number(y.h.at) || 0) - (Number(x.h.at) || 0) || y.i - x.i)
    .map(({ h }) => {
      const rules = h.kind === 'rules' && typeof h.rules === 'string' ? h.rules : null;
      const hasRules = rules != null;
      return {
        kind: h.kind as string, at: h.at ?? null, rev: h.rev ?? null, rules,
        current: hasRules && h.rev === current?.rulesRev,
        canRevert: hasRules && h.rev != null && h.rev !== current?.rulesRev && h.rules !== curRules,
        before: h.before ?? null, after: h.after ?? null,
        op: h.op ?? null, name: h.name ?? null, bundleRules: h.kind === 'bundle' && typeof h.rules === 'string' ? h.rules : null, // 3단계 묶음 이력
      };
    });
}
// 이력 한 줄 문구
export function historyText(e: { kind: string } & Partial<HistoryRow>, { lobby = false, bundles = [] as Bundle[] } = {}) {
  const none = t('room.hist.none');
  switch (e.kind) {
    case 'created': return t('room.hist.created');
    case 'rules': return e.rules ? t('room.hist.rules', { rev: e.rev ?? '?' }) : t('room.hist.rulesCleared', { rev: e.rev ?? '?' });
    case 'name': {
      const nm = (v: unknown) => (v == null ? (lobby ? t('room.lobby') : none) : v);
      return t('room.hist.name', { before: nm(e.before), after: nm(e.after) });
    }
    case 'cwd': return t('room.hist.cwd', { before: e.before || none, after: e.after || none });
    case 'deleted': return t('room.hist.deleted');
    case 'restored': return t('room.hist.restored');
    // 3단계: 잠금은 개수만 (규칙 rev와 별개), 묶음은 붙이기·떼기·고침·지움 (rev +1)
    case 'locks': return t('room.hist.locks', { before: lockCount(e.before as Locks), after: lockCount(e.after as Locks) });
    case 'integration': {
      const mode = (v: unknown) => t(v === 'git' ? 'room.integModeGit' : 'room.integModeNone').split(' — ')[0];
      return t('room.hist.integration', { before: mode(e.before), after: mode(e.after) });
    }
    case 'bundle': {
      if (e.op === 'edit') return t('room.hist.bundleEdit', { rev: e.rev ?? '?', name: e.name ?? '' });
      if (e.op === 'delete') return t('room.hist.bundleDelete', { rev: e.rev ?? '?', name: e.name ?? '' });
      const names = (ids: unknown) => (Array.isArray(ids) && ids.length ? ids.map((id) => bundles.find((b) => b.id === id)?.name ?? '?').join(', ') : none);
      return t('room.hist.bundleAttach', { rev: e.rev ?? '?', before: names(e.before), after: names(e.after) });
    }
    default: return e.kind;
  }
}

// 고용 창 폴더 추천 칩: 방 기본 폴더 + 소속 동료 폴더(worktree면 원래 저장소) — 중복 없이 최대 max개
const folderKey = (p: unknown) => String(p).trim().replace(/[\\/]+$/, '').replace(/\\/g, '/');
export function folderSuggestions(roomId: string, rooms: Room[] | null | undefined, agents: Iterable<Agent> | null | undefined, max = 3) {
  const room = (rooms || []).find((r) => r.id === roomId && !r.deletedAt);
  // 소속은 roomOfAgent 기준: 없는 방·지운 방에 남은 동료는 로비 (server/rooms.js roomIdOf와 같음)
  const members = [...(agents || [])].filter((a) => roomOfAgent(a, rooms).id === roomId);
  const cands: { path: unknown; room: boolean }[] = [{ path: room?.defaultCwd, room: true }, ...members.map((a) => ({ path: a.worktree?.repo || a.cwd, room: false }))];
  const seen = new Set<string>(), out: { path: string; room: boolean }[] = [];
  for (const c of cands) {
    if (typeof c.path !== 'string' || !c.path.trim()) continue;
    const k = folderKey(c.path);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c as { path: string; room: boolean });
    if (out.length >= max) break;
  }
  return out;
}
// 방을 고를 때 작업 폴더 칸에 넣을 값. 사용자가 쓴 값이면 null(덮지 않음)
//  value: 지금 칸 · auto: 직전에 화면이 채운 값 · fallback: 서버 기본 폴더(창을 열 때 app.js가 채운 값) · target: 고른 방의 기본 폴더
export function folderFill({ value, auto, fallback, target }: { value: unknown; auto?: string | null; fallback?: string | null; target?: string | null }) {
  const v = String(value ?? '').trim();
  if (v && v !== auto && v !== fallback) return null;
  return target || fallback || v;
}
// 템플릿 목록에 그 이름이 있는지 (앞뒤 공백·대소문자 무시 — 서버 templateNameTaken과 같은 기준)
const nameKey = (s: unknown) => String(s ?? '').trim().normalize('NFC').toLowerCase();
export const hasTemplateNamed = (templates: unknown, name: unknown) => !!nameKey(name) && (Array.isArray(templates) ? templates : []).some((x) => nameKey(x?.name) === nameKey(name));
// 폴더 경로의 마지막 이름 (칩 글자)
export const folderLabel = (p: string) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p);
const fmtTime = (at: number) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString((LOCALES as Record<string, string>)[getLang()] || undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

// ───────── 화면 ─────────
let ctx = null as unknown as RoomCtx; // initRoomUI 전에는 null (밖에서 부르는 함수는 !ctx를 먼저 본다)
const $ = (s: string) => document.querySelector(s) as El;
type Pending = { kind: string; rev: number; from?: number; rulesChanged: boolean; requestId?: string; name?: string | null; cwd?: string | null; cwdBefore?: string | null; locks?: Locks; locksBefore?: Locks; integ?: Integration; integBefore?: Integration };
const settings = { roomId: null as string | null, dirty: false, pending: null as Pending | null, notice: '', timer: 0 as ReturnType<typeof setTimeout> | 0, blankAck: null as string | null, conflict: false, tpl: null as { requestId: string; name?: string | null } | null, tplName: null as string | null, pickReq: null as string | null, bundleIds: null as string[] | null, importAttach: [] as { name?: string; requestId: string }[] }; // bundleIds: 붙인 묶음(저장 전, null이면 저장된 값) · importAttach: 불러오기로 만든 묶음이 생기면 붙일 이름 · tplName: 템플릿 이름 칸이 열려 있으면 쓰던 이름
const view = { agentId: null as string | null };
const hireFolder = { auto: null as string | null }; // 고용 창 작업 폴더 칸에 화면이 마지막으로 채운 값 (사용자가 바꾸면 그 뒤로는 덮지 않는다)

export function initRoomUI(c: RoomCtx) {
  ctx = c;
  const dlg = $('#room-dialog'), pv = $('#prompt-dialog');
  dlg.addEventListener('click', onSettingsClick);
  dlg.addEventListener('input', onSettingsInput);
  // 템플릿 이름 칸: Enter는 방 저장(form submit)이 아니라 템플릿 저장, Esc는 창을 닫지 않고 칸만 닫는다
  dlg.addEventListener('keydown', (e) => {
    const el = e.target as El;
    if (el.id !== 'room-tpl-name' || e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); saveTemplate(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeTemplateName(); }
  });
  dlg.addEventListener('submit', (e) => { e.preventDefault(); saveSettings(); });
  // close 이벤트는 비동기로 온다 → 닫자마자 다른 방을 열었으면(지도에서 연달아 열기 등) 새 상태를 지우지 않는다
  dlg.addEventListener('close', () => { if (!dlg.open) Object.assign(settings, { roomId: null, pending: null, notice: '', tpl: null, tplName: null, bundleIds: null, importAttach: [] }); });
  pv.addEventListener('click', (e) => {
    const el = e.target as El;
    if (el === pv || el.closest<HTMLElement>('[data-prompt-close]')) pv.close();
    else if (el.closest<HTMLElement>('[data-prompt-fresh]')) startFresh();
  });
  pv.addEventListener('close', () => { if (!pv.open) view.agentId = null; });
  // 파티 카드의 방 칩: 카드 선택(app.js document 클릭)보다 먼저 받아서 받는 지시 보기를 연다. 일괄 고르기 중에는 카드 동작 그대로
  $('#party').addEventListener('click', (e) => {
    const el = e.target as El;
    const chip = el.closest<HTMLElement>('[data-room-chip]');
    if (!chip || $('#party').classList.contains('picking')) return;
    e.stopPropagation();
    openPromptView(chip.dataset.roomChip as string);
  }, true);
  mountHireRoomSelect();
  initBundleUI(ctx); // 묶음 관리 창 (public/bundle-ui.js)
}

// 상태가 바뀌면(app.js renderAll) 열린 창과 드롭다운을 다시 그린다
export function refreshRoomUI() {
  if (!ctx) return;
  renderHireRoomSelect();
  if ($('#hire-dialog')?.open) renderHireSuggest();
  if ($('#room-dialog').open) {
    if (!ctx.state.connected && settings.pickReq) settings.pickReq = null; // 끊기면 폴더 선택 응답은 오지 않는다
    checkPendingSave();
    checkTemplateSaved();
    checkImportAttach();
    renderSettings();
  }
  if ($('#prompt-dialog').open) renderPromptView();
  refreshBundleUI();
}

// ── 파티 카드 칩 ──
const CHIP_TIP: Record<string, string> = {
  rules: 'party.roomChipTip', release: 'party.roomChipReleaseTip', prompt: 'party.roomChipPromptTip', promptRevert: 'party.roomChipPromptRevertTip',
  office: 'party.roomChipOfficeTip', officeRelease: 'party.roomChipOfficeReleaseTip',
  locks: LOCK_HOOK_LAYER ? 'party.lockChipPendingTipHook' : 'party.lockChipPendingTip', // G3-0 ③ 결과에 따라 문구가 다르다
  locksRelease: 'party.lockChipReleaseTip',
};
const CHIP_WAIT: Record<string, string> = {
  rules: 'party.roomChipPending', release: 'party.roomChipRelease', prompt: 'party.roomChipPrompt', promptRevert: 'party.roomChipPromptRevert',
  office: 'party.roomChipOffice', officeRelease: 'party.roomChipOfficeRelease', locks: 'party.lockChipPending', locksRelease: 'party.lockChipRelease',
};
export function roomChipHTML(agent: Agent) {
  if (!ctx) return '';
  const c = chipModel(agent, ctx.state.rooms, ctx.state.office);
  // 여러 가지가 대기 중이면 칩 문구는 하나(c.pending), 툴팁에는 전부
  const tips = c.pendings.map((k) => t(CHIP_TIP[k]));
  if (c.locked) tips.push(t('party.lockChipTip', { count: c.locked })); // 🔒: 이 방 잠금이 걸려 있음
  const tip = tips.length ? tips.join('\n') : t('party.roomChipOpen', { name: agent.name });
  const wait = c.pending ? t(CHIP_WAIT[c.pending]) : '';
  const lock = c.locked ? '<span class="room-chip-lock" aria-hidden="true">🔒</span>' : '';
  const label = `${lock}${esc(c.name)}${wait ? ` · <span class="room-chip-wait">${esc(wait)}</span>` : ''}`;
  const aria = `${c.locked ? `${t('party.lockChipAria', { count: c.locked })} · ` : ''}${c.name}${wait ? ` · ${wait}` : ''} — ${t('party.roomChipOpen', { name: agent.name })}`;
  return `<button type="button" class="room-chip${c.lobby ? ' lobby' : ''}${c.pending ? ' pending' : ''}${c.locked ? ' locked' : ''}" data-room-chip="${esc(agent.id)}" title="${esc(tip)}" aria-label="${esc(aria)}">${label}</button>`;
}

// ── 고용 창 방 드롭다운 · 폴더 추천 ──
// 고용 창(#hire-form .hire-only) 맨 앞에 넣는다. 정보 수정일 때는 .hire-only가 숨겨지므로 같이 숨는다 (방 옮기기는 지도에서)
function mountHireRoomSelect() {
  const box = $('#hire-form .hire-only');
  if (!box || $('#hire-room')) return;
  const label = document.createElement('label');
  label.className = 'hire-room';
  label.innerHTML = `<span id="hire-room-label"></span> <select name="roomId" id="hire-room"></select>`;
  box.prepend(label);
  // 작업 폴더 칸 아래 추천 칩 (방 기본 폴더 + 이 방 동료 폴더)
  const suggest = document.createElement('div');
  suggest.className = 'cwd-suggest';
  suggest.id = 'hire-cwd-suggest';
  box.querySelector('.cwd-row')?.after(suggest);
  suggest.addEventListener('click', (e) => {
    const el = e.target as El;
    const b = el.closest<HTMLElement>('[data-cwd-suggest]');
    if (!b) return;
    $('#hire-cwd').value = b.dataset.cwdSuggest ?? ''; // 사용자가 고른 값 → 방을 바꿔도 덮지 않는다
    renderHireSuggest();
  });
  $('#hire-cwd').addEventListener('input', renderHireSuggest);
  $('#hire-room').addEventListener('change', (e) => { ctx.hire.roomId = (e.target as El).value; fillHireFolder(); renderHireSuggest(); });
  // 창이 열릴 때 hire.roomId(방 카드 ＋ 고용이면 그 방, 상단 고용 버튼이면 로비)를 기본값으로, 폴더 칸도 그 방 기본 폴더로
  new MutationObserver(() => {
    if (!$('#hire-dialog').open) return;
    renderHireRoomSelect();
    fillHireFolder();
    renderHireSuggest();
  }).observe($('#hire-dialog'), { attributes: true, attributeFilter: ['open'] });
  // 고용 후 form.reset()이 select를 첫 항목으로 되돌리므로 hire.roomId도 로비로 맞춘다
  $('#hire-form').addEventListener('reset', () => { ctx.hire.roomId = LOBBY_ID; hireFolder.auto = null; });
  renderHireRoomSelect();
}
function renderHireRoomSelect() {
  const sel = $('#hire-room');
  if (!sel) return;
  $('#hire-room-label').textContent = t('room.field');
  const rooms = liveRooms(ctx.state.rooms);
  const max = roomAgentsMaxOf(ctx.state);
  // 가득 찬 방이어도 다른 방으로 몰래 바꾸지 않는다 (고용 버튼이 app.js에서 막고 안내한다). 다른 가득 찬 방은 고를 수 없다
  const want = rooms.some((r) => r.id === ctx.hire.roomId) ? ctx.hire.roomId : LOBBY_ID;
  const html = rooms.map((r) => {
    const full = roomIsFull(r.id, ctx.state.rooms, ctx.state.agents.values(), { max });
    return `<option value="${esc(r.id)}"${full && r.id !== want ? ' disabled' : ''}>${esc(roomName(r))}${r.rules ? ' 📏' : ''}${full ? ` · ${esc(t('map.roomFull', { max }))}` : ''}</option>`;
  }).join('');
  if (sel.renderedHTML !== html) { sel.innerHTML = html; sel.renderedHTML = html; }
  sel.value = want;
  ctx.hire.roomId = want;
}
// 폴더 칸이 비었거나 직전에 화면이 채운 값일 때만 고른 방의 기본 폴더로 (방에 없으면 서버 기본 폴더로 돌아간다)
function fillHireFolder() {
  const input = $('#hire-cwd');
  if (!input || ctx.hire.editId) return;
  const room = liveRooms(ctx.state.rooms).find((r) => r.id === ctx.hire.roomId);
  const next = folderFill({ value: input.value, auto: hireFolder.auto, fallback: ctx.state.defaultCwd, target: room?.defaultCwd });
  if (next == null) return;
  input.value = next;
  hireFolder.auto = next;
}
function renderHireSuggest() {
  const box = $('#hire-cwd-suggest');
  if (!box) return;
  const list = folderSuggestions(ctx.hire.roomId, ctx.state.rooms, ctx.state.agents.values());
  const cur = $('#hire-cwd').value.trim();
  const html = list.length ? `<small>${esc(t('hire.folderSuggest'))}</small> ${list.map((s) => {
    const tip = `${s.path}\n${t(s.room ? 'hire.folderSuggestRoom' : 'hire.folderSuggestMember')}`;
    return `<button type="button" class="btn small cwd-chip${s.path === cur ? ' on' : ''}" data-cwd-suggest="${esc(s.path)}" title="${esc(tip)}" aria-label="${esc(t('hire.folderSuggestUse', { path: s.path }))}">${s.room ? '🏠 ' : ''}${esc(folderLabel(s.path))}</button>`;
  }).join('')}` : '';
  if (box.renderedHTML !== html) { box.innerHTML = html; box.renderedHTML = html; }
  box.hidden = !list.length;
}

// ── 방 설정 패널 (사무소 규칙 설정도 같은 패널) ──
export function openRoomSettings(roomId: string) {
  if (!ctx) return;
  const room = (ctx.state.rooms || []).find((r) => r.id === roomId) || (roomId === LOBBY_ID ? LOBBY : null);
  if (!room || room.deletedAt) { ctx.toast(t(room ? 'room.err.deleted' : 'room.err.notFound')); return; }
  openSettings(roomId);
}
// 지도 맨 위 "🏢 사무소 규칙" 카드 (public/map.js)
export function openOfficeSettings() {
  if (!ctx) return;
  openSettings(OFFICE_ID);
}
function openSettings(id: string) {
  Object.assign(settings, { roomId: id, dirty: false, pending: null, notice: '', blankAck: null, conflict: false, tpl: null, tplName: null, pickReq: null, bundleIds: null, importAttach: [] });
  const dlg = $('#room-dialog');
  dlg.renderedFor = null; // 입력란을 새로 만든다
  renderSettings();
  if (!dlg.open) dlg.showModal();
  (id === OFFICE_ID ? $('#room-rules') : $('#room-name'))?.focus();
}

const isOffice = () => settings.roomId === OFFICE_ID;
function currentRoom() {
  if (isOffice()) return officeAsRoom(ctx.state.office);
  return (ctx.state.rooms || []).find((r) => r.id === settings.roomId) || (settings.roomId === LOBBY_ID ? LOBBY : null);
}

function renderSettings() {
  const dlg = $('#room-dialog');
  const room = currentRoom();
  if (!room || room.deletedAt) { // 다른 탭에서 지웠다
    dlg.close();
    ctx.toast(t('room.err.deleted'));
    return;
  }
  const kind = isOffice() ? 'office' : room.id === LOBBY_ID ? 'lobby' : 'room';
  // 입력란은 처음 열 때·언어를 바꿨을 때·저장이 끝났을 때, 또는 입력 중이 아닌데 다른 곳에서 바뀌었을 때만 다시 만든다 → 쓰던 글이 지워지지 않게
  const key = `${room.id}|${document.documentElement.lang}`;
  const shown = JSON.stringify([room.name ?? null, room.rules ?? null, room.defaultCwd ?? null, normalizeLocks(room.locks), room.bundleIds || [], normalizeInteg(room.integration)]);
  if (dlg.renderedFor !== key || (!settings.dirty && dlg.renderedShown !== shown)) {
    if (dlg.renderedFor === key && !settings.pending) settings.notice = t('room.changedReloaded'); // 입력 중이 아니었으면 새 내용으로 바로 바꾸고 알린다
    const keep = settings.dirty && dlg.renderedFor != null; // 입력 중에 언어를 바꾸면 쓰던 글을 그대로 옮긴다
    const val = (id: string, saved: string | null | undefined) => (keep && $(id) ? $(id).value : saved ?? '');
    const locks = keep && $('#room-lock-rules') ? formLocks() : normalizeLocks(room.locks);
    if (!keep) settings.bundleIds = null; // 붙인 묶음 목록도 저장된 값으로
    const openSecs = new Set([...dlg.querySelectorAll<HTMLDetailsElement>('details.room-sec[open]')].map((d) => d.dataset.sec)); // 펼쳐 둔 절은 그대로
    const integ = keep && $('#room-integ-mode') ? formInteg() : normalizeInteg(room.integration);
    dlg.innerHTML = settingsHTML(room, kind, { name: val('#room-name', room.name), rules: val('#room-rules', room.rules), cwd: val('#room-cwd', room.defaultCwd), locks, integ });
    for (const d of dlg.querySelectorAll<HTMLDetailsElement>('details.room-sec')) if (openSecs.has(d.dataset.sec)) d.open = true;
    dlg.renderedFor = key; dlg.renderedShown = shown;
  }
  // 입력 중에 다른 곳(다른 탭·다른 사람)에서 이 방 이름·규칙·폴더가 바뀌었다 → 쓰던 글은 그대로 두고 안내와 [새 내용 불러오기]
  settings.conflict = settings.dirty && !settings.pending && dlg.renderedShown !== shown;
  showTemplateRow();
  if (kind === 'room') renderBundles(room);
  renderHistory(room, kind);
  updateSettingsStatus(room);
}

// ── 작업 방식 절 (결과 합치기: 없음 · git 통합) — 서버 server/integration.js와 같은 모양 { mode, branch, verify } ──
export function normalizeInteg(v: Integration | null | undefined) {
  if (!v || v.mode !== 'git') return { mode: 'none', branch: '', verify: '' };
  return { mode: 'git', branch: typeof v.branch === 'string' ? v.branch : '', verify: typeof v.verify === 'string' ? v.verify : '' };
}
function formInteg(): { mode: string; branch: string; verify: string } {
  const mode = $('#room-integ-mode')?.value === 'git' ? 'git' : 'none';
  if (mode === 'none') return normalizeInteg(null);
  return { mode, branch: ($('#room-integ-branch')?.value || '').trim(), verify: ($('#room-integ-verify')?.value || '').trim() };
}
// 서버로 보낼 값: none이면 { mode:'none' }, git이면 빈 칸은 null
export const integMsg = (v: { mode: string; branch?: string; verify?: string }) => (v.mode === 'git' ? { mode: 'git', branch: v.branch || null, verify: v.verify || null } : { mode: 'none' });
type FormVals = { name?: string; rules?: string; cwd?: string; locks: { presets: string[]; rules: string[] }; integ?: { mode: string; branch: string; verify: string } };
function integHTML(room: Room, vals: FormVals) {
  const v = vals.integ || normalizeInteg(null);
  const git = v.mode === 'git';
  const members = (ctx.state.agents ? [...(ctx.state.agents.values?.() ?? ctx.state.agents)] : []).filter((a) => a?.roomId === room.id);
  const noWt = git && members.length > 0 && !members.some((a) => a.worktree);
  return `
    <details class="room-sec" data-sec="integ"><summary>🔀 ${esc(t('room.integ'))} <span class="room-sec-count" id="room-integ-count">${git ? 'git' : ''}</span></summary>
      <p class="hint">${esc(t('room.integNote'))}</p>
      <label for="room-integ-mode"><span>${esc(t('room.integMode'))}</span></label>
      <select id="room-integ-mode">
        <option value="none"${git ? '' : ' selected'}>${esc(t('room.integModeNone'))}</option>
        <option value="git"${git ? ' selected' : ''}>${esc(t('room.integModeGit'))}</option>
      </select>
      <div class="room-integ-git" id="room-integ-git"${git ? '' : ' hidden'}>
        <label for="room-integ-branch"><span>${esc(t('room.integBranch'))}</span> <small>${esc(t('hire.optional'))}</small></label>
        <input id="room-integ-branch" autocomplete="off" spellcheck="false" value="${esc(v.branch)}" placeholder="${esc(t('room.integBranchPlaceholder'))}" />
        <label for="room-integ-verify"><span>${esc(t('room.integVerify'))}</span> <small>${esc(t('hire.optional'))}</small></label>
        <input id="room-integ-verify" autocomplete="off" spellcheck="false" value="${esc(v.verify)}" placeholder="${esc(t('room.integVerifyPlaceholder'))}" />
        <p class="hint">${esc(t('room.integGitNote'))}</p>
        <p class="room-warn" id="room-integ-warn" role="status">${noWt ? esc(t('room.integGitWarnNoWt')) : ''}</p>
      </div>
      <p class="room-err" id="room-integ-err" role="alert"></p>
    </details>`;
}

// ── 3단계 절: 잠금 · 묶음 · AGENTS.md ──
function stage3HTML(room: Room, vals: FormVals) {
  const presets = Object.entries(LOCK_PRESETS).map(([k, tools]) => `<label class="check room-lock-preset">
      <input type="checkbox" id="room-lock-${k}" data-lock-preset="${k}"${vals.locks.presets.includes(k) ? ' checked' : ''} />
      <span>${esc(t(`room.lockPreset.${k}`))}</span> <small>(${esc(tools.join(' · '))})</small></label>`).join('');
  const hasOffice = !!ctx.state.office?.rules;
  return `
    <details class="room-sec" data-sec="locks"><summary>🔒 ${esc(t('room.locks'))} <span class="room-sec-count" id="room-locks-count"></span></summary>
      <p class="hint room-locks-note">${esc(t('room.locksNote'))}</p>
      <div class="room-lock-presets">${presets}</div>
      <label for="room-lock-rules"><span>${esc(t('room.locksRules'))}</span> <small>${esc(t('room.locksRulesHint', { max: LOCK_RULES_MAX }))}</small></label>
      <textarea id="room-lock-rules" rows="3" spellcheck="false" placeholder="${esc(t('room.locksRulesPlaceholder'))}">${esc(vals.locks.rules.join('\n'))}</textarea>
      <p class="room-warn" id="room-locks-warn" role="status"></p>
      <p class="room-err" id="room-locks-err" role="alert"></p>
    </details>
    <details class="room-sec" data-sec="bundles"><summary>📚 ${esc(t('room.bundles'))} <span class="room-sec-count" id="room-bundles-count"></span></summary>
      <p class="hint">${esc(t('room.bundlesNote', { max: BUNDLES_MAX_PER_ROOM }))}</p>
      <ol class="room-bundle-list" id="room-bundle-list"></ol>
      <div class="room-bundle-add">
        <select id="room-bundle-pick" aria-label="${esc(t('room.bundlePick'))}"></select>
        <button type="button" class="btn small" id="room-bundle-add" data-room-bundle-add>${esc(t('room.bundleAttach'))}</button>
        <span class="room-spacer"></span>
        <button type="button" class="btn small" data-room-bundle-manage>${esc(t('room.bundleManage'))}</button>
      </div>
      <small class="room-effective" id="room-effective"></small>
      <p class="room-err" id="room-bundles-err" role="alert"></p>
    </details>
    <details class="room-sec" data-sec="md"><summary>📄 ${esc(t('room.md'))}</summary>
      <div class="room-md-row">
        ${hasOffice ? `<label class="check"><input type="checkbox" id="room-export-office" /> <span>${esc(t('room.exportOffice'))}</span></label>` : ''}
        <span class="room-spacer"></span>
        <button type="button" class="btn small" id="room-export" data-room-export>${esc(t('room.export'))}</button>
      </div>
      <label for="room-import-text"><span>${esc(t('room.import'))}</span> <small>${esc(t('room.importHint'))}</small></label>
      <div class="room-md-row">
        <input type="file" id="room-import-file" accept=".md,.markdown,.txt,text/markdown,text/plain" aria-label="${esc(t('room.importFile'))}" />
        <span class="room-spacer"></span>
        <button type="button" class="btn small" data-room-import-preview>${esc(t('room.importPreview'))}</button>
      </div>
      <textarea id="room-import-text" rows="3" spellcheck="false" placeholder="${esc(t('room.importPlaceholder'))}"></textarea>
      <div class="room-import-preview" id="room-import-preview" hidden></div>
      <p class="room-err" id="room-import-err" role="alert"></p>
    </details>`;
}
// 사무소 규칙과 합친 글자 수 힌트 (지금 입력값 기준). 방: 이 방 규칙 + 붙인 묶음 + 사무소 규칙
//  사무소: 방마다 합쳐 가장 긴 방 — 사무소 규칙 저장이 어느 방 때문에 막히는지 미리 보인다
function totalHint(room: Room): { text: string; over: boolean; total: number; before: number; max: number; room?: Room } | null {
  const max = totalMaxOf(ctx.state);
  const typed = $('#room-rules')?.value ?? '';
  if (isOffice()) {
    const m = maxTotal(roomTotals(ctx.state.rooms, ctx.state.bundles, typed));
    if (!m || m.total <= normalizeRules(typed).length) return null; // 규칙 있는 방이 없으면 사무소 규칙 글자 수만 보면 된다
    const before = m.total - normalizeRules(typed).length + normalizeRules(ctx.state.office?.rules).length; // 그 방의 저장된 사무소 규칙 기준 합계
    return { text: t('room.totalOffice', { room: roomName(m.room), count: fmtNum(m.total), max: fmtNum(max) }), over: m.total > max, total: m.total, before, max, room: m.room };
  }
  const ids = stagedBundleIds(room);
  const office = ctx.state.office?.rules || '';
  if (!ids.length && !office) return null;
  const total = normalizeRules(office).length + effectiveLength(typed, ids, ctx.state.bundles);
  const key = ids.length && office ? 'room.totalBoth' : ids.length ? 'room.totalBundles' : 'room.totalOfficeRoom';
  const before = normalizeRules(office).length + effectiveLength(room.rules, room.bundleIds, ctx.state.bundles); // 저장된 값 기준
  return { text: t(key, { count: fmtNum(total), max: fmtNum(max) }), over: total > max, total, before, max };
}
// 잠금 절의 지금 입력값
function formLocks() {
  const presets = Object.keys(LOCK_PRESETS).filter((k) => $(`#room-lock-${k}`)?.checked);
  return { presets, rules: parseLockRules($('#room-lock-rules')?.value) };
}
const stagedBundleIds = (room: Room) => (settings.bundleIds ?? room.bundleIds ?? []).filter((id) => (ctx.state.bundles || []).some((b) => b.id === id));
function setStagedBundles(ids: string[]) {
  settings.bundleIds = ids;
  settings.dirty = true;
  settings.notice = '';
  $('#room-bundles-err').textContent = '';
  renderBundles(currentRoom()!);
  updateSettingsStatus(currentRoom()!);
}
// 붙인 묶음 목록(순서·떼기)과 붙일 수 있는 묶음 고르기
function renderBundles(room: Room) {
  const list = $('#room-bundle-list');
  if (!list) return;
  const ids = stagedBundleIds(room);
  const att = attachedBundles(ids, ctx.state.bundles);
  const html = att.map((b, i) => `<li class="room-bundle-item"><span class="room-bundle-name">${esc(b.name)}</span> <small>v${esc(b.rev ?? 1)}</small>
      <span class="room-bundle-preview">${esc(String(b.rules || '').split('\n')[0].slice(0, 40))}</span>
      <span class="room-spacer"></span>
      <button type="button" class="btn small" data-bundle-move="${i}" data-dir="-1" aria-label="${esc(t('room.bundleUp', { name: b.name }))}"${i === 0 ? ' disabled' : ''}>↑</button>
      <button type="button" class="btn small" data-bundle-move="${i}" data-dir="1" aria-label="${esc(t('room.bundleDown', { name: b.name }))}"${i === att.length - 1 ? ' disabled' : ''}>↓</button>
      <button type="button" class="btn small" data-bundle-detach="${esc(b.id)}">${esc(t('room.bundleDetach'))}</button></li>`).join('')
    || `<li class="hint room-bundle-none">${esc(t('room.bundleNone'))}</li>`;
  if (list.renderedHTML !== html) { list.innerHTML = html; list.renderedHTML = html; }
  const pick = $('#room-bundle-pick');
  const rest = (ctx.state.bundles || []).filter((b) => !ids.includes(b.id));
  const opts = rest.length ? rest.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('') : `<option value="">${esc(t('room.bundlePickNone'))}</option>`;
  if (pick.renderedHTML !== opts) { pick.innerHTML = opts; pick.renderedHTML = opts; }
}

function settingsHTML(room: Room, kind: string, vals: FormVals) {
  const office = kind === 'office', lobby = kind === 'lobby';
  const chips = EXAMPLES.map((k) => `<button type="button" class="btn small room-example" data-room-example="${k}">${esc(t(`room.ex.${k}`))}</button>`).join('');
  const notes = office
    ? [t('room.officeNote'), t('room.officeNoteScope'), t('room.noteRequest')]
    : [t('room.noteRequest'), t('room.noteScope'), t('room.noteHabit')];
  const nameField = office ? `<p class="hint room-office-note">${esc(t('room.officeNote'))}</p>` : `
    <label><span>${esc(t('room.name'))}</span>
      <input id="room-name" name="name" autocomplete="off" value="${esc(vals.name)}" placeholder="${esc(lobby ? t('room.lobby') : '')}" />
      ${lobby ? `<small>${esc(t('room.lobbyNameHint'))}</small>` : ''}
    </label>
    <p class="room-err" id="room-name-err" role="alert"></p>`;
  // 기본 폴더는 로비에도 둘 수 있다 (dev2 계약). 템플릿 저장은 로비 제외 (room.err.lobbyTemplate)
  const cwdField = office ? '' : `
    <label for="room-cwd"><span>${esc(t('room.cwd'))}</span> <small>${esc(t('hire.optional'))}</small></label>
    <div class="cwd-row room-cwd-row">
      <input id="room-cwd" name="defaultCwd" autocomplete="off" value="${esc(vals.cwd)}" placeholder="${esc(t('room.cwdPlaceholder'))}" />
      <button type="button" class="btn small" id="room-cwd-pick" data-room-cwd-pick>${esc(t('dir.browse'))}</button>
      <button type="button" class="btn small" id="room-cwd-clear" data-room-cwd-clear>${esc(t('room.cwdClear'))}</button>
    </div>
    <small class="room-cwd-hint">${esc(t('room.cwdHint'))}</small>
    <p class="room-err" id="room-cwd-err" role="alert"></p>`;
  return `<form method="dialog" id="room-form" novalidate>
    <h3>${esc(office ? t('room.officeTitle') : t('room.settingsTitle', { name: roomName(room) }))}</h3>
    ${nameField}
    ${lobby ? `<p class="hint room-lobby-note">${esc(t('room.lobbyNote'))}</p>` : `
    <label for="room-rules"><span>${esc(t(office ? 'room.officeRules' : 'room.rules'))}</span> <small>${esc(t('hire.optional'))}</small>
      <span class="room-ver" id="room-ver"></span></label>
    <textarea id="room-rules" name="rules" rows="7" placeholder="${esc(t(office ? 'room.officePlaceholder' : 'room.rulesPlaceholder'))}">${esc(vals.rules)}</textarea>
    <div class="room-count-row"><small id="room-total"></small> <small id="room-count"></small></div>
    <p class="room-err" id="room-rules-err" role="alert"></p>
    <p class="room-warn" id="room-blank-warn" role="alert"></p>
    <div class="room-examples" aria-label="${esc(t('room.examples'))}"><small>${esc(t('room.examples'))}</small> ${chips}</div>
    <ul class="room-notes">${notes.slice(office ? 1 : 0).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`}
    ${cwdField}
    ${kind === 'room' ? integHTML(room, vals) + stage3HTML(room, vals) : ''}
    <div class="room-history" id="room-history"></div>
    <div class="room-conflict" id="room-conflict" role="alert" hidden><span id="room-conflict-text"></span>
      <button type="button" class="btn small" data-room-reload>${esc(t('room.reloadLatest'))}</button></div>
    <p class="room-notice" id="room-notice" role="status" aria-live="polite"></p>
    <p class="room-err" id="room-action-err" role="alert"></p>
    ${kind === 'room' ? `<div class="room-tpl-row" id="room-tpl-row" hidden>
      <label for="room-tpl-name">${esc(t('room.templateName'))}</label>
      <input id="room-tpl-name" autocomplete="off" placeholder="${esc(roomName(room))}" />
      <button type="button" class="btn small primary" id="room-tpl-ok" data-room-tpl-ok>${esc(t('room.templateSave'))}</button>
      <button type="button" class="btn small" data-room-tpl-cancel>${esc(t('room.templateCancel'))}</button>
    </div>` : ''}
    <div class="modal-actions">
      ${lobby ? '' : `<button type="button" class="btn small" id="room-revert" data-room-revert>${esc(t('room.revert'))}</button>`}
      ${kind === 'room' ? `<button type="button" class="btn small" id="room-template" data-room-template>${esc(t('room.template'))}</button>` : ''}
      <span class="room-spacer"></span>
      <button type="button" class="btn" data-room-close>${esc(t('common.close'))}</button>
      <button type="submit" class="btn primary" id="room-save" data-online>${esc(t('room.save'))}</button>
    </div>
  </form>`;
}

// 변경 이력: 접어 둔 목록. 다시 그려도 펼쳐 둔 항목은 그대로
function renderHistory(room: Room, kind: string) {
  const box = $('#room-history');
  if (!box) return;
  const list = historyModel(room.history, room);
  const items = list.map((e, i) => {
    const k = `${e.kind}-${e.rev ?? ''}-${e.at ?? i}`;
    const when = e.at != null ? `<time class="room-hist-at">${esc(fmtTime(e.at))}</time>` : '';
    const line = `${when} <span class="room-hist-text">${esc(historyText(e, { lobby: kind === 'lobby', bundles: ctx.state.bundles || [] }))}</span>${e.current ? ` <span class="room-hist-cur">${esc(t('room.hist.current'))}</span>` : ''}`;
    if (!e.rules) return `<li class="room-hist-item">${line}</li>`;
    return `<li class="room-hist-item"><details data-hist-key="${esc(k)}"><summary>${line} <span class="room-hist-preview">${esc(e.rules.split('\n')[0].slice(0, 40))}</span></summary>
      <pre class="prompt-text">${esc(e.rules)}</pre>
      ${e.canRevert ? `<button type="button" class="btn small" data-room-hist-revert="${esc(e.rev)}" data-online title="${esc(t('room.hist.revertTip'))}">${esc(t('room.hist.revert'))}</button>` : ''}
    </details></li>`;
  }).join('');
  const html = `<details class="room-hist" data-hist-key="__root"><summary>${esc(list.length ? t('room.historyCount', { count: list.length }) : t('room.history'))}</summary>
    ${list.length ? `<ul class="room-hist-list">${items}</ul>` : `<p class="hint">${esc(t('room.historyEmpty'))}</p>`}</details>`;
  if (box.renderedHTML === html) return;
  const open = new Set([...box.querySelectorAll<HTMLDetailsElement>('details[open]')].map((d) => d.dataset.histKey));
  box.innerHTML = html;
  box.renderedHTML = html;
  for (const d of box.querySelectorAll('details')) if (open.has(d.dataset.histKey)) d.open = true;
}

function updateSettingsStatus(room: Room) {
  const busy = !ctx.state.connected || !!settings.pending;
  const rules = $('#room-rules');
  if (rules) {
    const n = normalizeRules(rules.value).length;
    const cnt = $('#room-count');
    cnt.textContent = t('room.rulesCount', { count: fmtNum(n), max: fmtNum(RULES_MAX) });
    cnt.classList.toggle('over', n > RULES_MAX);
    $('#room-ver').textContent = room.rulesRev ? t('room.ver', { rev: room.rulesRev }) : '';
    const tot = totalHint(room);
    $('#room-total').textContent = tot?.text ?? '';
    $('#room-total').classList.toggle('over', !!tot?.over);
  }
  const revert = $('#room-revert');
  if (revert) {
    revert.hidden = room.prevRules == null;
    revert.disabled = busy;
    revert.title = t('room.revertTip');
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('#room-history [data-room-hist-revert]')) b.disabled = busy;
  const pick = $('#room-cwd-pick');
  if (pick) {
    pick.disabled = busy || !!settings.pickReq;
    pick.textContent = t(settings.pickReq ? 'dir.opening' : 'dir.browse');
    $('#room-cwd-clear').disabled = !$('#room-cwd').value.trim();
  }
  const tpl = $('#room-template');
  if (tpl) {
    tpl.disabled = busy || !!settings.tpl || settings.dirty;
    tpl.title = t(settings.dirty ? 'room.templateDirty' : 'room.templateTip');
    tpl.setAttribute('aria-expanded', String(settings.tplName != null));
    const ok = $('#room-tpl-ok');
    ok.disabled = busy || !!settings.tpl || settings.dirty;
    ok.title = settings.dirty ? t('room.templateDirty') : '';
  }
  const save = $('#room-save');
  if (save) {
    save.disabled = busy;
    save.textContent = t(settings.blankAck != null ? 'room.saveAnyway' : 'room.save');
  }
  // 3단계: 잠금 개수 · 묶음 개수와 합친 길이 · 내보내기(저장된 값만 내보내므로 입력 중이면 잠금)
  if ($('#room-lock-rules')) {
    const fl = formLocks();
    const n = lockCount(fl);
    $('#room-locks-warn').textContent = editNeedsShell(fl) ? t('room.locksEditNeedsShell') : ''; // G3-I2: 명령으로도 파일을 고칠 수 있다
    $('#room-locks-count').textContent = n ? `(${n})` : '';
    const ids = stagedBundleIds(room);
    $('#room-bundles-count').textContent = ids.length ? `(${ids.length})` : '';
    const add = $('#room-bundle-add');
    add.disabled = ids.length >= BUNDLES_MAX_PER_ROOM || !$('#room-bundle-pick').value;
    add.title = ids.length >= BUNDLES_MAX_PER_ROOM ? t('room.bundleFull', { max: BUNDLES_MAX_PER_ROOM }) : '';
    const eff = $('#room-effective'); // 묶음 절 안에도 같은 합계 (규칙 칸 아래와 같은 값)
    const tot = ids.length ? totalHint(room) : null;
    eff.textContent = tot?.text ?? '';
    eff.classList.toggle('over', !!tot?.over);
    const exp = $('#room-export');
    exp.disabled = settings.dirty;
    exp.title = settings.dirty ? t('room.exportDirty') : '';
  }
  const warn = $('#room-blank-warn');
  if (warn) warn.textContent = settings.blankAck != null ? t('room.blankWarn') : '';
  $('#room-conflict').hidden = !settings.conflict;
  if (settings.conflict) $('#room-conflict-text').textContent = room.rulesRev ? t('room.changedElsewhereRev', { rev: room.rulesRev }) : t('room.changedElsewhere');
  $('#room-notice').textContent = settings.notice;
}

const FIELDS: Record<string, string> = { 'room-rules': 'rules', 'room-name': 'name', 'room-cwd': 'cwd', 'room-lock-rules': 'locks', 'room-integ-mode': 'integ', 'room-integ-branch': 'integ', 'room-integ-verify': 'integ' };
function onSettingsInput(e: { target: EventTarget | null }) {
  const el = e.target as El;
  if (el.id === 'room-tpl-name') { settings.tplName = el.value; $('#room-action-err').textContent = ''; return; } // 방 입력이 아니다 (dirty 아님)
  if (el.id === 'room-bundle-pick') { updateSettingsStatus(currentRoom()!); return; }
  if (el.id === 'room-import-file') { readImportFile(el); return; }
  if (el.id === 'room-import-text') { $('#room-import-err').textContent = ''; return; }
  const f = el.dataset?.lockPreset ? 'locks' : FIELDS[el.id];
  if (!f) return;
  settings.dirty = true;
  settings.notice = '';
  if (f === 'rules') settings.blankAck = null; // 고쳐 쓰면 빈칸 경고를 다시 판단한다
  if (el.id === 'room-integ-mode') { // git일 때만 통합 브랜치·검증 칸을 보인다
    const git = el.value === 'git';
    $('#room-integ-git').hidden = !git;
    $('#room-integ-count').textContent = git ? 'git' : '';
  }
  const err = $(`#room-${f}-err`);
  if (err) err.textContent = '';
  $('#room-action-err').textContent = '';
  updateSettingsStatus(currentRoom()!);
}

function onSettingsClick(e: Event) {
  const el = e.target as El;
  const dlg = $('#room-dialog');
  if (el === dlg || el.closest<HTMLElement>('[data-room-close]')) { dlg.close(); return; }
  const ex = el.closest<HTMLElement>('[data-room-example]');
  if (ex) { insertExample(t(`room.ex.${ex.dataset.roomExample}`)); return; }
  const hist = el.closest<HTMLElement>('[data-room-hist-revert]');
  if (hist) { revertRules(Number(hist.dataset.roomHistRevert)); return; }
  if (el.closest<HTMLElement>('[data-room-revert]')) revertRules();
  if (el.closest<HTMLElement>('[data-room-reload]')) reloadLatest();
  if (el.closest<HTMLElement>('[data-room-cwd-pick]')) pickRoomFolder();
  if (el.closest<HTMLElement>('[data-room-cwd-clear]')) { $('#room-cwd').value = ''; onSettingsInput({ target: $('#room-cwd') }); }
  if (el.closest<HTMLElement>('[data-room-template]')) { if (settings.tplName == null) openTemplateName(); else closeTemplateName(); }
  if (el.closest<HTMLElement>('[data-room-tpl-ok]')) saveTemplate();
  if (el.closest<HTMLElement>('[data-room-tpl-cancel]')) closeTemplateName();
  // 3단계: 묶음 붙이기·떼기·순서, 묶음 관리, 내보내기·불러오기
  const room = currentRoom();
  const mv = el.closest<HTMLElement>('[data-bundle-move]');
  if (mv && room) setStagedBundles(moveItem(stagedBundleIds(room), Number(mv.dataset.bundleMove), Number(mv.dataset.dir)));
  const det = el.closest<HTMLElement>('[data-bundle-detach]');
  if (det && room) setStagedBundles(stagedBundleIds(room).filter((id) => id !== det.dataset.bundleDetach));
  if (el.closest<HTMLElement>('[data-room-bundle-add]') && room) {
    const id = $('#room-bundle-pick').value;
    const ids = stagedBundleIds(room);
    if (id && !ids.includes(id) && ids.length < BUNDLES_MAX_PER_ROOM) setStagedBundles([...ids, id]);
  }
  if (el.closest<HTMLElement>('[data-room-bundle-manage]')) openBundleManager();
  if (el.closest<HTMLElement>('[data-room-export]')) exportRoom();
  if (el.closest<HTMLElement>('[data-room-import-preview]')) previewImport();
  if (el.closest<HTMLElement>('[data-room-import-apply]')) applyImport();
  if (el.closest<HTMLElement>('[data-room-import-cancel]')) closeImport();
}

// ── AGENTS.md 내보내기 · 불러오기 (public/agents-md.js, dev3 — 순수 함수. 필요할 때만 불러온다) ──
export type ImportIssue = { kind?: string; part?: string; index?: number; line?: number; text?: unknown; length?: number; max?: number };
// 절 하나 (agents-md.js BundleDraft와 같은 모양)
type MdBundle = { name: string; rules: string };
export type ParsedMd = { rules?: string; bundles?: MdBundle[]; dropped?: string[]; issues?: ImportIssue[] };
type JoinFn = (rules: string, bundles: MdBundle[]) => string;
// 필요한 함수만 (public/agents-md.js)
type AgentsMd = { exportAgentsMd?: (o: object) => string; parseAgentsMd?: (text: string, o: { lang?: string }) => ParsedMd; rulesWithBundles: JoinFn };
async function agentsMd() {
  try { return await import('./agents-md.js') as AgentsMd; } catch { return null; }
}
// 저장된 방 규칙·붙은 묶음(·사무소 규칙)을 AGENTS-<방>.md로 내려받는다. 작업 폴더에는 쓰지 않는다
async function exportRoom() {
  const room = currentRoom();
  if (!room || settings.dirty) return;
  const mod = await agentsMd();
  if (!mod?.exportAgentsMd) { $('#room-import-err').textContent = t('room.mdUnavailable'); return; }
  const text = mod.exportAgentsMd({
    room, bundles: attachedBundles(room.bundleIds, ctx.state.bundles), office: ctx.state.office,
    includeOffice: !!$('#room-export-office')?.checked, lang: getLang(), now: new Date(),
  });
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = exportFileName(room.name);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  settings.notice = t('room.exported', { file: a.download });
  updateSettingsStatus(room);
}
async function readImportFile(input: HTMLInputElement) {
  const f = input.files?.[0];
  if (!f) return;
  if (f.size > 256 * 1024) { $('#room-import-err').textContent = t('room.importTooBig'); input.value = ''; return; }
  $('#room-import-text').value = await f.text();
  input.value = '';
  previewImport();
}
// 미리보기: 규칙 칸에 들어갈 본문 · 묶음으로 만들 수 있는 절 · 버린 것(사무소 규칙 절·내보낸 표시)
const importState = { parsed: null as ParsedMd | null, join: null as JoinFn | null };
// G3-F1: 묶음으로 고르지 않은 "## 절"(문제가 있어 고를 수 없는 절 포함)은 버리지 않고 규칙 칸에 원래 순서대로 되붙인다
//  join = agents-md.js rulesWithBundles (방 규칙 + "## 이름" 줄 + 본문 절). picked = 고른 절 번호
export function importedRulesText(parsed: ParsedMd | null | undefined, picked: Iterable<unknown> | null | undefined, join: JoinFn) {
  const chosen = new Set([...(picked || [])].map(Number));
  const unpicked = (parsed?.bundles || []).filter((_, i) => !chosen.has(i));
  return join(parsed?.rules || '', unpicked);
}
const pickedImportIdx = () => [...document.querySelectorAll<HTMLInputElement>('[data-import-bundle]')].filter((c) => c.checked && !c.disabled).map((c) => Number(c.dataset.importBundle));
async function previewImport() {
  const text = $('#room-import-text').value;
  const err = $('#room-import-err');
  err.textContent = '';
  if (!text.trim()) { err.textContent = t('room.importEmpty'); return; }
  const mod = await agentsMd();
  if (!mod?.parseAgentsMd) { err.textContent = t('room.mdUnavailable'); return; }
  const parsed = mod.parseAgentsMd(text, { lang: getLang() });
  importState.parsed = parsed;
  importState.join = mod.rulesWithBundles;
  // F6-1: dev3 parseAgentsMd의 issues를 후보마다 보여 준다. 문제 있는 묶음 후보는 고를 수 없다 (규칙 칸 문제는 저장할 때 다시 막힌다)
  const issues = Array.isArray(parsed.issues) ? parsed.issues : [];
  const issueList = (list: ImportIssue[]) => (list.length ? `<ul class="room-import-issues">${list.map((x) => `<li>${esc(importIssueText(x))}</li>`).join('')}</ul>` : '');
  const ruleIssues = issues.filter((x) => x.part === 'rules');
  const allIssues = issues.filter((x) => x.part === 'all');
  const existing = (name: unknown) => (ctx.state.bundles || []).find((x) => nameKey(x.name) === nameKey(name));
  const bundles = (parsed.bundles || []).map((b, i) => {
    const own = issues.filter((x) => x.part === 'bundle' && x.index === i);
    return `<li class="${own.length ? 'has-issue' : ''}"><label class="check"><input type="checkbox" data-import-bundle="${i}"${own.length ? ' disabled' : ''} />
      <span>${esc(t(existing(b.name) ? 'room.importBundleAttach' : 'room.importBundleCreate', { name: b.name || '?' }))}</span></label>
      ${issueList(own)}${own.length ? `<p class="hint">${esc(t('room.importBundleBlocked'))}</p>` : ''}
      <pre class="prompt-text">${esc(b.rules || t('prompt.view.empty'))}</pre></li>`;
  }).join('');
  const dropped = (parsed.dropped || []).map((d) => `<li>${esc(hasKey(`room.importDropped.${d}`) ? t(`room.importDropped.${d}`) : d)}</li>`).join('');
  const box = $('#room-import-preview');
  box.innerHTML = `<h5 class="prompt-sub">${esc(t('room.importRulesTitle'))}</h5>
    <pre class="prompt-text" id="room-import-rules">${esc(importedRulesText(parsed, [], mod.rulesWithBundles) || t('prompt.view.empty'))}</pre>
    ${issueList(ruleIssues)}
    ${bundles ? `<p class="hint">${esc(t('room.importUnpickedHint'))}</p>` : ''}
    ${bundles ? `<h5 class="prompt-sub">${esc(t('room.importBundlesTitle'))}</h5>${issueList(allIssues)}<ul class="room-import-bundles">${bundles}</ul>` : ''}
    ${dropped ? `<ul class="room-notes">${dropped}</ul>` : ''}
    <div class="room-md-row"><span class="hint">${esc(t('room.importApplyHint'))}</span><span class="room-spacer"></span>
      <button type="button" class="btn small" data-room-import-cancel>${esc(t('room.templateCancel'))}</button>
      <button type="button" class="btn small primary" data-room-import-apply>${esc(t('room.importApply'))}</button></div>`;
  box.hidden = false;
  // 절을 고르거나 풀면 규칙 칸에 들어갈 내용을 바로 다시 보여 준다
  box.onchange = (e) => {
    const el = e.target as El;
    if (!el.closest<HTMLElement>('[data-import-bundle]') || !importState.parsed) return;
    $('#room-import-rules').textContent = importedRulesText(importState.parsed, pickedImportIdx(), importState.join!) || t('prompt.view.empty');
  };
}
// 불러오기 문제 한 줄 (kind별 문구, 줄 번호·글자 수)
export function importIssueText(x: ImportIssue) {
  const k = `room.importIssue.${x.kind}`;
  return hasKey(k) ? t(k, { line: x.line ?? '', text: String(x.text ?? '').slice(0, 60), length: fmtNum(x.length ?? 0), max: fmtNum(x.max ?? 0) }) : String(x.kind);
}
function closeImport() {
  importState.parsed = null;
  importState.join = null;
  const box = $('#room-import-preview');
  box.hidden = true;
  box.innerHTML = '';
}
// [규칙 칸에 넣기]: 규칙 칸을 불러온 본문으로 바꾸고(저장은 사용자가), 고른 절은 묶음으로 — 같은 이름 묶음이 있으면 그걸 붙이고, 없으면 만들어서 붙인다
function applyImport() {
  const parsed = importState.parsed;
  const room = currentRoom();
  if (!parsed || !room) return;
  const idx = pickedImportIdx();
  const picked = idx.map((i) => parsed.bundles?.[i]).filter((b) => !!b);
  $('#room-rules').value = importedRulesText(parsed, idx, importState.join!);
  onSettingsInput({ target: $('#room-rules') });
  let ids = stagedBundleIds(room);
  for (const b of picked) {
    const have = (ctx.state.bundles || []).find((x) => nameKey(x.name) === nameKey(b.name));
    if (have) { if (!ids.includes(have.id)) ids = [...ids, have.id]; continue; }
    const requestId = `room-bundle-${Date.now()}-${++reqSeq}`;
    if (ctx.send({ type: 'createBundle', name: b.name, rules: b.rules, requestId })) settings.importAttach.push({ name: b.name, requestId });
  }
  if (ids.length > BUNDLES_MAX_PER_ROOM) $('#room-bundles-err').textContent = t('room.bundleFull', { max: BUNDLES_MAX_PER_ROOM });
  setStagedBundles(ids.slice(0, BUNDLES_MAX_PER_ROOM));
  closeImport();
  settings.notice = t('room.importApplied');
  updateSettingsStatus(room);
  $('#room-rules').focus();
}
// 불러오기로 만든 묶음이 목록에 생기면 이 방에 붙인다 (저장은 사용자가)
function checkImportAttach() {
  const room = currentRoom();
  if (!settings.importAttach.length || !room) return;
  let ids = stagedBundleIds(room), changed = false;
  settings.importAttach = settings.importAttach.filter((w) => {
    const b = (ctx.state.bundles || []).find((x) => nameKey(x.name) === nameKey(w.name));
    if (!b) return true;
    if (!ids.includes(b.id) && ids.length < BUNDLES_MAX_PER_ROOM) { ids = [...ids, b.id]; changed = true; }
    return false;
  });
  if (changed) setStagedBundles(ids);
}

// 빈칸 위치 (없으면 -1)
export const blankAt = (text: unknown) => String(text ?? '').indexOf(BLANK);
function selectBlank(ta: El) {
  const at = blankAt(ta.value);
  if (at < 0) return;
  ta.focus();
  ta.setSelectionRange(at, at + BLANK.length);
}

// 예시 칩: 규칙 끝에 한 줄로 붙인다. 빈칸(___)이 있으면 그 부분을 골라 바로 고쳐 쓰게 한다
function insertExample(text: string) {
  const ta = $('#room-rules');
  if (!ta) return;
  const base = ta.value.replace(/\s+$/, '');
  const start = base ? base.length + 1 : 0;
  ta.value = base ? `${base}\n${text}` : text;
  ta.focus();
  const at = text.indexOf(BLANK);
  if (at >= 0) ta.setSelectionRange(start + at, start + at + BLANK.length);
  else ta.setSelectionRange(ta.value.length, ta.value.length);
  onSettingsInput({ target: ta });
}

// [새 내용 불러오기]: 쓰던 글을 버리고 지금 서버 값으로 다시 채운다
function reloadLatest() {
  Object.assign(settings, { dirty: false, blankAck: null, conflict: false, notice: t('room.reloaded') });
  $('#room-dialog').renderedFor = null;
  renderSettings();
}

// 기본 폴더 찾아보기: 고용 창과 같은 pickFolder (서버가 한 번에 하나만 띄운다). 응답은 app.js가 onRoomFolderPicked로 넘긴다
function pickRoomFolder() {
  if (!ctx.state.connected || settings.pickReq) return;
  settings.pickReq = `room-pick-${Date.now()}-${++reqSeq}`;
  ctx.send({ type: 'pickFolder', path: $('#room-cwd').value.trim() || ctx.state.defaultCwd, requestId: settings.pickReq });
  updateSettingsStatus(currentRoom()!);
}
// 이 패널이 보낸 폴더 선택의 응답이면 처리하고 true
export function onRoomFolderPicked(m: { requestId?: string; error?: unknown; path?: string } | null | undefined) {
  if (!m || !settings.pickReq || m.requestId !== settings.pickReq) return false;
  settings.pickReq = null;
  if ($('#room-dialog').open && $('#room-cwd')) {
    if (m.error) $('#room-cwd-err').textContent = tx(m.error);
    else if (m.path) { $('#room-cwd').value = m.path; onSettingsInput({ target: $('#room-cwd') }); } // 취소하면 그대로
    updateSettingsStatus(currentRoom()!);
  }
  return true;
}

function saveSettings() {
  const room = currentRoom();
  if (!room || settings.pending) return;
  const office = isOffice(), lobby = room.id === LOBBY_ID;
  const msg: { name?: string | null; rules?: string; defaultCwd?: string | null; locks?: Locks; integration?: Integration; bundleIds?: string[] } = {};
  if (!office) {
    // 로비는 이름을 비우면 언어별 기본 이름(null)으로 돌아간다
    const nameVal = $('#room-name').value.trim();
    if (lobby && !nameVal) { if (room.name != null) msg.name = null; }
    else if (nameVal !== (room.name ?? '')) {
      const err = checkName(nameVal);
      if (err) { $('#room-name-err').textContent = t(err, { max: NAME_MAX }); $('#room-name').focus(); return; }
      msg.name = nameVal;
    }
  }
  if (!lobby) {
    const rules = normalizeRules($('#room-rules').value);
    let err = checkRules(rules);
    if (office && err === 'room.err.rulesTooLong') err = 'room.err.officeTooLong'; // 서버(rooms.js updateOffice)와 같은 문구
    if (err) { $('#room-rules-err').textContent = t(err, { max: RULES_MAX }); $('#room-rules').focus(); return; }
    if (rules !== (room.rules ?? '')) {
      // 예시 칩의 빈칸(___)이 남아 있으면 한 번 경고한다. 같은 글로 다시 누르면(그대로 저장) 저장한다
      if (blankAt(rules) >= 0 && settings.blankAck !== rules) {
        settings.blankAck = rules;
        updateSettingsStatus(room);
        selectBlank($('#room-rules'));
        return;
      }
      msg.rules = rules;
    }
  }
  // 기본 폴더: 비우면 해제(null). 절대 경로·있는 폴더인지는 서버가 본다 (room.err.cwdInvalid)
  const cwdEl = $('#room-cwd');
  if (cwdEl) {
    const cwd = cwdEl.value.trim();
    if (cwd !== (room.defaultCwd ?? '')) msg.defaultCwd = cwd || null;
  }
  // 3단계: 잠금 (규칙 rev와 별개) · 붙인 묶음 (바뀌면 서버가 rev +1)
  if ($('#room-lock-rules')) {
    const locks = formLocks();
    const lerr = checkLocks(locks);
    if (lerr) {
      $('#room-locks-err').textContent = t(lerr.k, { max: LOCK_RULES_MAX, len: LOCK_RULE_LEN, line: lerr.line ?? '' });
      openSec('locks');
      $('#room-lock-rules').focus();
      return;
    }
    if (!sameLocks(locks, room.locks)) msg.locks = locks;
    // 작업 방식: 바뀌었을 때만 (이름·형식 검사는 서버 validateIntegration)
    if ($('#room-integ-mode')) {
      const integ = formInteg();
      if (JSON.stringify(integ) !== JSON.stringify(normalizeInteg(room.integration))) msg.integration = integMsg(integ);
    }
    const ids = stagedBundleIds(room);
    if (JSON.stringify(ids) !== JSON.stringify(room.bundleIds || [])) msg.bundleIds = ids;
  }
  if (!Object.keys(msg).length) { settings.notice = t('room.noChange'); updateSettingsStatus(room); return; }
  // 사무소 규칙과 합친 한도 (서버 room.err.totalTooLong과 같은 판단을 먼저). 규칙·묶음을 바꿀 때만 — 이름만 바꾸는 저장은 막지 않는다
  if ('rules' in msg || 'bundleIds' in msg) {
    const tot = totalHint(room);
    if (tot?.over && tot.total > tot.before) { // 합계를 늘리지 않는 변경은 허용 (서버와 같음)
      $('#room-rules-err').textContent = office
        ? t('room.totalTooLongOffice', { room: roomName(tot.room), count: fmtNum(tot.total), max: fmtNum(tot.max) })
        : t('room.totalTooLongRoom', { count: fmtNum(tot.total), max: fmtNum(tot.max) });
      $('#room-rules').focus();
      return;
    }
  }
  if (office) { sendPending({ type: 'updateOffice', rules: msg.rules }, { kind: 'save', rev: room.rulesRev ?? 0, rulesChanged: true }); return; }
  sendPending({ type: 'updateRoom', roomId: room.id, ...msg }, {
    kind: 'save', rev: room.rulesRev ?? 0, name: msg.name, rulesChanged: 'rules' in msg || 'bundleIds' in msg,
    cwd: msg.defaultCwd, cwdBefore: room.defaultCwd ?? null,
    locks: msg.locks, locksBefore: normalizeLocks(room.locks),
    integ: msg.integration, integBefore: normalizeInteg(room.integration),
  });
}
function openSec(name: string) {
  const d = document.querySelector<HTMLDetailsElement>(`#room-dialog details.room-sec[data-sec="${name}"]`);
  if (d) d.open = true;
}

// rev 없음: 직전 버전(prevRules) · rev: 이력의 그 버전 본문으로 새 버전
function revertRules(rev?: number) {
  const room = currentRoom();
  if (!room || settings.pending) return;
  if (rev == null && room.prevRules == null) return;
  const msg: { type: string; roomId?: string; rev?: number } = isOffice() ? { type: 'revertOffice' } : { type: 'revertRoomRules', roomId: room.id };
  if (rev != null) msg.rev = rev;
  sendPending(msg, { kind: rev != null ? 'revertRev' : 'revert', from: rev, rev: room.rulesRev ?? 0, rulesChanged: true });
}

// [템플릿으로 저장]: 패널 안 이름 칸을 연다 (기본값은 방 이름). 저장된 이름·규칙·기본 폴더를 템플릿으로 (서버가 roomTemplates를 방송한다)
function openTemplateName() {
  const room = currentRoom();
  if (!room || isOffice() || room.id === LOBBY_ID || settings.dirty || settings.tpl) return;
  settings.tplName = room.name ?? '';
  showTemplateRow();
  const input = $('#room-tpl-name');
  input.focus();
  input.select();
}
function closeTemplateName() {
  settings.tplName = null;
  showTemplateRow();
  $('#room-template')?.focus();
}
// 입력란을 다시 만들어도(renderSettings) 열려 있던 이름 칸과 쓰던 이름을 그대로 둔다
function showTemplateRow() {
  const row = $('#room-tpl-row');
  if (!row) return;
  const open = settings.tplName != null;
  row.hidden = !open;
  const input = $('#room-tpl-name');
  if (open && input.value !== settings.tplName) input.value = settings.tplName as string;
}
function saveTemplate() {
  const room = currentRoom();
  if (!room || isOffice() || room.id === LOBBY_ID || settings.dirty || settings.tpl || !ctx.state.connected || settings.tplName == null) return;
  const name = settings.tplName.trim();
  const bad = name && checkName(name); // 템플릿 이름도 방 이름 규칙 (server/rooms.js saveTemplate → validateName)
  if (bad) { $('#room-action-err').textContent = t(bad, { max: NAME_MAX }); $('#room-tpl-name').focus(); return; }
  const requestId = `room-tpl-${Date.now()}-${++reqSeq}`;
  const msg: { type: string; roomId: string; requestId: string; name?: string } = { type: 'saveRoomTemplate', roomId: room.id, requestId };
  if (name) msg.name = name; // 비우면 서버가 방 이름으로
  if (!ctx.send(msg)) return;
  const tpl = { requestId, name: name || room.name };
  settings.tpl = tpl;
  settings.notice = '';
  $('#room-action-err').textContent = '';
  setTimeout(() => { if (settings.tpl === tpl) { settings.tpl = null; refreshRoomUI(); } }, 5000);
  updateSettingsStatus(room);
}
function checkTemplateSaved() {
  const p = settings.tpl;
  if (!p || !hasTemplateNamed(ctx.state.roomTemplates, p.name)) return; // 같은 이름은 서버가 거절하므로, 그 이름이 목록에 생기면 저장된 것
  settings.tpl = null;
  const hadFocus = !!document.activeElement?.closest?.('#room-tpl-row');
  settings.tplName = null;
  showTemplateRow();
  settings.notice = t('room.templateSaved', { name: p.name });
  if (hadFocus) { updateSettingsStatus(currentRoom()!); $('#room-template')?.focus(); } // 숨긴 칸에 있던 키보드 포커스를 버튼으로 (대기 중 잠금을 먼저 푼다)
}

// 서버는 성공 결과를 따로 보내지 않는다 → 다음 rooms(사무소면 office) 방송에서 rev·이름·폴더가 바뀐 것을 보고 안내한다.
// 실패하면 서버가 같은 requestId로 {type:'error'}를 돌려준다 → onRoomError가 바로 대기를 풀고 패널에 이유를 보여 준다.
// 응답이 아예 없으면(연결 끊김 등) 5초 뒤 대기를 푼다
let reqSeq = 0;
function sendPending(msg: object, p: Pending) {
  p.requestId = `room-${Date.now()}-${++reqSeq}`;
  if (!ctx.send({ ...msg, requestId: p.requestId })) return;
  clearTimeout(settings.timer);
  settings.pending = p;
  settings.notice = t('room.saving');
  settings.timer = setTimeout(() => { if (settings.pending === p) { settings.pending = null; settings.notice = ''; refreshRoomUI(); } }, 5000);
  updateSettingsStatus(currentRoom()!);
}
// app.js의 error 처리에서 부른다. 이 패널이 보낸 요청의 오류면 대기를 풀고 알맞은 칸 아래에 이유를 적는다. 처리했으면 true
export function onRoomError(m: { requestId?: string; message?: any } | null | undefined) {
  if (!m?.requestId) return false;
  const msg = tx(m.message);
  if (onBundleError(m)) return true; // 묶음 관리 창이 보낸 요청
  const wait = settings.importAttach.find((w) => w.requestId === m.requestId);
  if (wait) { // 불러오기로 묶음을 만들다 실패 (이름이 겹치거나 30개가 찼거나)
    settings.importAttach = settings.importAttach.filter((w) => w !== wait);
    if ($('#room-bundles-err')) { $('#room-bundles-err').textContent = msg; openSec('bundles'); }
    return true;
  }
  if (settings.tpl && m.requestId === settings.tpl.requestId) {
    settings.tpl = null;
    if ($('#room-action-err')) $('#room-action-err').textContent = msg;
    updateSettingsStatus(currentRoom()!);
    return true;
  }
  const p = settings.pending;
  if (!p || m.requestId !== p.requestId) return false;
  clearTimeout(settings.timer);
  settings.pending = null;
  settings.notice = '';
  const k = String(m.message?.k || '');
  if (k.startsWith('room.err.lock')) openSec('locks');
  if (k.startsWith('room.err.bundle') || k === 'room.err.effectiveTooLong') openSec('bundles');
  if (k.startsWith('room.err.integ')) openSec('integ');
  const box = (k.startsWith('room.err.name') && $('#room-name-err')) || (k.startsWith('room.err.cwd') && $('#room-cwd-err'))
    || (k.startsWith('room.err.integ') && $('#room-integ-err'))
    || (k.startsWith('room.err.lock') && $('#room-locks-err'))
    || ((k.startsWith('room.err.bundle') || k === 'room.err.effectiveTooLong') && $('#room-bundles-err'))
    || $('#room-rules-err') || $('#room-name-err') || $('#room-action-err');
  if (box) box.textContent = msg;
  updateSettingsStatus(currentRoom()!);
  return true;
}
function checkPendingSave() {
  const p = settings.pending, room = currentRoom();
  if (!p || !room) return;
  const revDone = (room.rulesRev ?? 0) !== p.rev;
  const nameDone = p.name === undefined || (room.name ?? null) === p.name;
  // 서버가 경로를 정리해서 저장할 수 있으므로 "바뀌었으면" 끝난 것으로 본다
  const cwdNow = room.defaultCwd ?? null;
  const cwdDone = p.cwd === undefined || cwdNow === p.cwd || cwdNow !== p.cwdBefore;
  // 잠금: 서버가 정리(중복 제거 등)해서 저장할 수 있으므로 바라던 값이거나 저장 전과 달라졌으면 끝
  const locksDone = p.locks === undefined || sameLocks(room.locks, p.locks) || !sameLocks(room.locks, p.locksBefore);
  const integNow = JSON.stringify(normalizeInteg(room.integration));
  const integDone = p.integ === undefined || integNow === JSON.stringify(normalizeInteg(p.integ)) || integNow !== JSON.stringify(p.integBefore);
  if ((p.rulesChanged && !revDone) || !nameDone || !cwdDone || !locksDone || !integDone) return;
  clearTimeout(settings.timer);
  settings.pending = null;
  settings.dirty = false;
  settings.blankAck = null;
  settings.bundleIds = null;
  $('#room-dialog').renderedFor = null; // 저장된 값으로 입력란을 다시 채운다 (되돌리기면 그 본문)
  const agents = [...ctx.state.agents.values()];
  const base = p.rulesChanged
    ? summaryText(p.kind, room.id, agents, room.rulesRev, p.from)
    : (p.locks !== undefined || p.integ !== undefined) && p.name === undefined && p.cwd === undefined ? ''
      : p.name !== undefined && p.cwd === undefined ? t('room.savedName')
        : p.name === undefined ? t('room.savedCwd') : t('room.saved');
  settings.notice = [base, p.locks !== undefined ? locksSummaryText(room.id, agents, LOCK_HOOK_LAYER, lockChangeKind(p.locksBefore, room.locks)) : '',
    p.integ !== undefined ? t(normalizeInteg(room.integration).mode === 'git' ? 'room.integSaved' : 'room.integSavedOff') : ''].filter(Boolean).join(' ');
}

// 잠금 저장 안내: 출근 중인 동료는 다음 출근부터 확실히(hook 겹이 있으면 그 전까지는 앱이 막음), 퇴근한 동료는 다음 출근부터
//  change: lockChangeKind 결과. 'nextShift'면 hook 겹이 막지 못하므로 출근 중인 동료도 "다음 출근부터", 'mixed'면 한 줄 더한다
export function locksSummaryText(roomId: string, agents: Iterable<Agent>, hookLayer = LOCK_HOOK_LAYER, change = 'hook') {
  const s = applySummary(roomId, agents);
  const head = t('room.locksSaved');
  if (!s.total) return `${head} ${t('room.savedNobody')}`;
  const parts: string[] = [];
  const now = hookLayer && change !== 'nextShift';
  if (s.active) parts.push(t(now ? 'room.locksSavedActiveHook' : 'room.locksSavedActive', { count: s.active }));
  if (s.off) parts.push(t('room.locksSavedOff', { count: s.off }));
  if (now && s.active && change === 'mixed') parts.push(t('room.locksSavedSomeNextShift'));
  return `${head} ${parts.join(' ')}`;
}

// ── 받는 지시 보기 ──
export function openPromptView(agentId: string) {
  if (!ctx || !ctx.state.agents.has(agentId)) return;
  view.agentId = agentId;
  renderPromptView();
  const pv = $('#prompt-dialog');
  if (!pv.open) pv.showModal();
}

function renderPromptView() {
  const pv = $('#prompt-dialog');
  const a = ctx.state.agents.get(view.agentId as string);
  if (!a) { pv.close(); return; }
  const vm = promptViewModel(a, ctx.state.rooms, { office: ctx.state.office });
  const room = roomOfAgent(a, ctx.state.rooms);
  const pre = (s: string | null | undefined) => `<pre class="prompt-text">${esc(s || t('prompt.view.empty'))}</pre>`;
  const note = (key: string, cls = '') => `<p class="prompt-note${cls}">${esc(t(key))}</p>`;
  const CHANGE: Record<string, string> = { pending: 'prompt.view.changePending', applied: 'prompt.view.changeApplied', nextShift: 'prompt.view.changeNextShift', revert: 'prompt.view.changeRevert', nextShiftRevert: 'prompt.view.changeNextShiftRevert' };
  const jobNote = (vm.job.state === 'stale' ? note('prompt.view.stale', ' warn') : vm.job.state === 'unknown' ? note('prompt.view.unknown') : '')
    + (vm.job.change ? note(CHANGE[vm.job.change], vm.job.change === 'applied' ? ' ok' : '') : '');
  const sub = (key: string) => `<h5 class="prompt-sub">${esc(t(key))}</h5>`;
  const applied = vm.job.change === 'applied' ? sub('prompt.view.injectedTitle') + pre(vm.job.injectedText) : '';
  const fresh = vm.job.fresh === 'button'
    ? `<div class="prompt-fresh"><button type="button" class="btn small" data-prompt-fresh>${esc(t('prompt.view.fresh'))}</button><span class="hint">${esc(t('prompt.view.freshHint'))}</span></div>`
    : vm.job.fresh === 'online' ? `<div class="prompt-fresh">${note('prompt.view.freshOnline')}</div>` : '';
  const pendingSec = (title: string, hint: string, body = '') => `<section class="prompt-sec pending"><h4>${esc(title)}</h4><p class="hint">${esc(hint)}</p>${body}</section>`;
  let pending = '';
  // 사무소(일반) → 방(구체) 순서 — 동료가 받는 블록 순서와 같다
  const op = vm.office.pending;
  if (op?.kind === 'rules') pending += pendingSec(t('prompt.view.officePending', { rev: op.rev }), t('party.roomChipOfficeTip'), pre(op.rules));
  else if (op?.kind === 'release') pending += pendingSec(t('prompt.view.officePendingReleaseTitle'), t('prompt.view.officePendingRelease'));
  if (vm.pending?.kind === 'rules') pending += pendingSec(t('prompt.view.pending', { name: vm.pending.name, rev: vm.pending.rev }), t('party.roomChipTip'), pre(vm.pending.rules));
  else if (vm.pending?.kind === 'release') pending += pendingSec(t('prompt.view.pendingReleaseTitle'), t('prompt.view.pendingRelease'));
  const officeSec = !vm.office.shown ? '' : `<section class="prompt-sec"><h4>${esc(vm.office.injected ? t('prompt.view.office', { rev: vm.office.injected.rev }) : t('prompt.view.officeTitle'))}</h4>
        ${vm.office.injected ? pre(vm.office.injected.text) : `<p class="hint">${esc(t('prompt.view.officeNone'))}</p>`}</section>`;
  // 3단계 잠금 절: 지금 방 잠금(설정 겹) · 출근 때와 다르면 안내. 잠금도 대기도 없으면 절 없음
  const lockItems = lockLabels(vm.locks.list).map((l) => `<li>${l.preset
    ? `${esc(t(`room.lockPreset.${l.preset}`))} <small>(${esc(LOCK_PRESETS[l.preset].join(' · '))})</small>`
    : `<code>${esc(l.rule)}</code>`}</li>`).join('');
  const locksSec = !vm.locks.list.length && !vm.locks.pending ? '' : `<section class="prompt-sec"><h4>🔒 ${esc(t('prompt.view.locks', { count: vm.locks.count }))}</h4>
        <p class="hint">${esc(t('prompt.view.locksNote'))}</p>
        ${vm.locks.pending ? note(vm.locks.list.length ? CHIP_TIP.locks : CHIP_TIP.locksRelease, ' warn') : ''}
        ${lockItems ? `<ul class="prompt-locks">${lockItems}</ul>` : `<p class="hint">${esc(t('prompt.view.locksNone'))}</p>`}</section>`;
  const html = `<div class="term-head">
      <span class="log-modal-title">${esc(t('prompt.view.title', { name: a.name }))}</span>
      <span class="term-hint">${esc(t('prompt.view.hint', { room: roomName(room) }))}</span>
      <button type="button" class="btn small" data-prompt-close>${esc(t('common.close'))}</button>
    </div>
    <div class="log-modal-body prompt-body">
      <section class="prompt-sec"><h4>${esc(t('prompt.view.job'))}</h4>${jobNote}${applied ? sub('prompt.view.recordedTitle') : ''}${pre(vm.job.text)}${applied}${fresh}</section>
      ${officeSec}
      ${locksSec}
      <section class="prompt-sec"><h4>${esc(vm.room ? t('prompt.view.room', { rev: vm.room.rev }) : t('prompt.view.roomTitle'))}</h4>
        ${vm.room ? pre(vm.room.text) : `<p class="hint">${esc(t('prompt.view.roomNone'))}</p>`}</section>
      ${pending}
    </div>`;
  if (pv.renderedHTML !== html) { pv.innerHTML = html; pv.renderedHTML = html; }
  const btn = pv.querySelector<HTMLButtonElement>('[data-prompt-fresh]');
  if (btn) btn.disabled = !ctx.state.connected; // app.js renderConnection이 먼저 돌므로 여기서 직접 잠근다
}

// [새 대화로 출근] (업무 계획 5.5: WS newConversation {id}. 서버는 퇴근 중이 아니면 agent.err.freshOnline 오류)
function startFresh() {
  const a = ctx.state.agents.get(view.agentId as string);
  if (!a || a.status !== 'offline' || !ctx.state.connected) return;
  if (!confirm(t('prompt.view.freshConfirm', { name: a.name }))) return;
  ctx.send({ type: 'newConversation', id: a.id });
}
