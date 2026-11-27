// 퀘스트 보기 화면 (dev7 소유) — 기획서 6.2·6.3·6.5·6.6, S2·S3·S10, decisions.md D-Z8·Z10·Z16·Z18
//
// ── 확정 시그니처 ────────────────────────────────────────────────────────────
//
// mountQuestView(root, deps) → { render(), destroy() }
//   root : 퀘스트 보기 컨테이너(#quest-body). null이면 아무것도 하지 않는다.
//   deps = {
//     send(msg) → boolean       WS 명령(11.13 표). 변경 명령은 rev를 싣는다. 끊겼으면 false.
//     t(key, vars?) → string    public/i18n.js t. 문구 키는 qb.questUi.* (i18n-qb.js dev7 구역)
//     state                     app.js 상태 객체(읽기만): agents(Map), rooms, connected, features, boards, quests, boardSettings
//     ── 선택(없으면 그 버튼을 숨기거나 기본 동작) ──
//     roomId() → string         지금 방 필터 값(room-filter value()). 없으면 'lobby'
//     tx(v) → string            메시지 객체·줄인 글 번역(i18n.js tx). 없으면 String
//     renderMarkdown(src)       public/markdown.js. 없으면 <pre>
//     selectAgent(agentId)      하위 의뢰 줄을 누르면 그 동료를 의뢰 패널에서 연다
//     openHire(roomId, { job, questId })   `고용하기 (직업)` — 방·직업이 미리 채워진 고용 창
//     openBoardTerminal(roomId) ⚙ 터미널 보기(고급)
//     openBoardSettings()       ⚙ 모든 게시판 설정…(dev8 board-settings-ui.js)
//     confirm(text) → boolean   취소 확인 창. 기본 window.confirm
//     storage                   localStorage 대체(테스트). 기본 globalThis.localStorage
//     now() → ms                기본 Date.now
//   }
//   오류: 던지지 않는다. 렌더 중 예외는 잡아서 컨테이너에 한 줄로 보이고 나머지 화면은 그대로 둔다.
//   두 번 부르면 앞의 것을 destroy하고 다시 붙인다.
//
// renderQuests(state?) → void
//   붙여 둔 보기를 다시 그린다. questsEnabled(state)가 false면 컨테이너를 숨기고(hidden) 비운다.
//   (보기는 app.js의 퀘스트 팝업 #quest-dialog 안 — 길드 📜를 누르면 열린다. 의뢰 패널 전환 버튼은 없앴다)
//
// focusQuest(questId) → boolean    그 카드로 스크롤·강조(펼침). 카드가 없으면 false. 방 필터·보기 전환은 부르는 쪽이 먼저.
// openPost(roomId) → boolean       게시 입력칸에 커서. 기능이 꺼져 있거나 그 방 보기가 아니면 false.
// onQuestAck(msg) → void           {type:'questAck', requestId, ok, error?, questId?}를 app.js가 넘긴다.
//                                  게시 성공이면 초안·requestId를 지우고, 실패면 카드/게시 영역에 오류 한 줄.
//
// ── 순수 함수 (node 테스트용, DOM 없음) ──────────────────────────────────────
// questsEnabled(state) → boolean          state.features?.boards === true
// boardRoomId(filter, rooms) → roomId     'all'이면 로비(Q1 포함 가정)
// participantDefaults(members, memory) → { checked: Set, appliedMemory: boolean }   (R1-3-01·A-14)
// postCheck({ title, text, members, checked, quests, connected, board }) → { ok, reason? }
// budgetView(quest) → { assignLeft, turnsLeft, low, tip }                            (5.2 표기·A-15)
// cardActions(quest, ctx) → [{ id, kind:'primary'|'secondary', needsText, disabled, reason? }]   (6.2 표·5.1 사유 표)
// blockedLines(quest, ctx) → { reason: [key, vars], todo: [key, vars] | null }
// planRows(quest, ctx) → [{ key, num, title, assignee, changed, waitDeps, removable, removeBlockedBy, sub }]
// questViewModel(state, roomId, ui?) → ViewModel | null
// questViewHTML(model, t, opts?) → string
// ─────────────────────────────────────────────────────────────────────────────

import { roomOfAgent as roomOfAgentJs } from './room-ui.js';

// ── 서버가 보내는 모양 (contracts 1.3·11.13). 옛 서버·빠진 필드에도 그려야 하므로 id·status 밖은 모두 선택 ──
export type Vars = Record<string, unknown>;
export type Translate = (key: string, vars?: Vars) => string;
export type TxFn = (v: unknown) => string;
export type LineSpec = [key: string, vars: Vars];
export type QAgent = {
  id: string; name?: string; job?: string; roomId?: string | null; status?: string;
  dismissedByUser?: boolean; queuePaused?: unknown; questOnly?: boolean; heldPersonal?: number; queue?: unknown[];
};
export type QRoom = { id: string; name?: string | null; deletedAt?: unknown };
export type PlanItem = { key: string; title?: string; text?: string; deps?: string[]; assignee?: string | null; changed?: boolean; abandoned?: boolean; depFailed?: boolean };
export type QSub = {
  id: string; planKey?: string; round?: number | null; agentId?: string; status?: string; failCode?: string | null; cancelReason?: string | null;
  summary?: string; files?: string[]; cwd?: string; branch?: string;
};
export type OfflineMember = { id: string; why?: string };
export type BlockedInfo = {
  question?: unknown; title?: string; planKey?: string; subId?: string; count?: number; authLost?: boolean; newMember?: boolean;
  paused?: (string | { id: string })[]; offline?: (string | OfflineMember)[]; nonParticipants?: string[];
};
// dev2 TimelineEntry: kind마다 쓰는 필드가 다르다 (remove는 edit에선 boolean, participants에선 id 목록)
export type TimelineEntry = {
  at?: number; kind?: string; by?: string; text?: unknown; msg?: unknown; approved?: boolean; items?: number;
  key?: string; remove?: boolean | string[]; add?: string[]; assignee?: string | null; subId?: string; agentId?: string;
  extensions?: number; turns?: number; title?: string; retry?: string; skip?: string; abandon?: string; cancelSub?: string; status?: string; reason?: string;
};
type Budget3 = { assign?: number; plan?: number; turns?: number };
export type ResultFile = { path: string; subId: string | null };
export type Quest = {
  id: string; status: string; roomId?: string; rev?: number; title?: string; text?: string;
  blockedReason?: string | null; blockedInfo?: BlockedInfo | null; round?: number;
  loop?: { max: number; used: number; boardRound?: boolean; fresh?: boolean } | null;
  participants?: string[]; queuePos?: number | null; holdsSlot?: boolean; createdAt?: number;
  plan?: { items?: PlanItem[]; rev?: number; approved?: boolean } | null;
  subs?: QSub[]; budgetLeft?: Budget3 | null; budget?: { limits?: Budget3; used?: Budget3 } | null;
  suggestJobs?: (string | { job?: string; count?: number })[]; suggestParticipants?: string[];
  warnings?: { kind: string; agentId?: string; name?: string }[];
  timeline?: TimelineEntry[]; result?: { markdown?: string; files?: (string | ResultFile)[] } | null;
};
export type QBoard = {
  roomId: string; status?: string; waitingKind?: string | null; waitingMessage?: unknown; downReason?: string | null; transientUntil?: number | null;
  model?: string | null; modelPending?: boolean; modelSource?: string | null; prevModel?: string | null;
  dirsPending?: boolean; readScopeLimited?: boolean; turnsToday?: number; hp?: number | null;
};
// app.js 상태 중 여기서 읽는 것
export type QuestState = {
  features?: { boards?: unknown } | null; connected?: boolean; rooms?: QRoom[];
  agents?: Map<string, QAgent> | QAgent[]; boards?: QBoard[]; quests?: Quest[];
};
// room-ui.js가 .js인 동안은 추론한 타입이 넓지 않아 여기서 쓰는 모양으로 적는다
const roomOfAgent = roomOfAgentJs as (agent: QAgent, rooms: QRoom[] | undefined) => { id: string };

export const TITLE_MAX = 80;
export const BODY_MAX = 20000;
export const TIMELINE_MAX = 100;
export const SUMMARY_COPY_MAX = 4000;
export const ACTIVE_MAX = 3; // 동시 진행(planning·in_progress·blocked·reviewing, D-Z9)
export const WAIT_MAX = 10;  // 대기(posted) 최대
export const LOBBY = 'lobby';
export const ENDED: string[] = ['done', 'failed', 'cancelled'];
export const MODEL_CHOICES = ['opus', 'sonnet', 'haiku', 'default'];
export const MODEL_RE = /^[A-Za-z0-9._:\-\[\]]{1,100}$/; // 11.15 입력 검사
const STORE = { planFirst: 'jimusho.quest.planFirst', picks: 'jimusho.quest.picks', draft: 'jimusho.quest.draft', pending: 'jimusho.quest.pending' };

// 코드가 `접두사.${값}`으로 이어 붙여 쓰는 키 (tests/i18n.test.js "쓰지 않는 키" 검사가 이 목록의 글자를 본다)
export const DYNAMIC_KEYS = [
  'qb.questUi.board.offline',
  'qb.questUi.board.booting',
  'qb.questUi.board.working',
  'qb.questUi.board.idle',
  'qb.questUi.board.sleeping',
  'qb.questUi.board.rateLimit',
  'qb.questUi.board.waiting',
  'qb.questUi.board.down',
  'qb.questUi.board.dirsPending',
  'qb.questUi.board.readScopeLimited',
  'qb.questUi.down.crash',
  'qb.questUi.down.trust',
  'qb.questUi.down.model',
  'qb.questUi.down.user',
  'qb.questUi.post.no.offline',
  'qb.questUi.post.no.noPick',
  'qb.questUi.post.no.full',
  'qb.questUi.post.no.bodyLong',
  'qb.questUi.post.no.titleLong',
  'qb.questUi.post.no.empty',
  'qb.questUi.pick.dismissed',
  'qb.questUi.pick.paused',
  'qb.questUi.pick.offline',
  'qb.questUi.pick.waiting',
  'qb.questUi.status.posted',
  'qb.questUi.status.planning',
  'qb.questUi.status.in_progress',
  'qb.questUi.status.reviewing',
  'qb.questUi.status.done',
  'qb.questUi.status.failed',
  'qb.questUi.status.cancelled',
  'qb.questUi.reason.planApproval',
  'qb.questUi.reason.question',
  'qb.questUi.reason.noAdventurer',
  'qb.questUi.reason.repeatedFailure',
  'qb.questUi.reason.memberPaused',
  'qb.questUi.reason.memberOffline',
  'qb.questUi.reason.budget',
  'qb.questUi.reason.boardStalled',
  'qb.questUi.reason.boardWaiting',
  'qb.questUi.offlineWhy.dismissed',
  'qb.questUi.offlineWhy.crash',
  'qb.questUi.offlineWhy.idle',
  'qb.questUi.alert.memberWaiting',
  'qb.questUi.alert.memberPaused',
  'qb.questUi.alert.memberOffline',
  'qb.questUi.sub.queued',
  'qb.questUi.sub.working',
  'qb.questUi.sub.waiting',
  'qb.questUi.sub.reported',
  'qb.questUi.sub.failed',
  'qb.questUi.sub.cancelled',
  'qb.questUi.sub.done',
  'qb.questUi.cancel.quest',
  'qb.questUi.cancel.moved',
  'qb.questUi.cancel.removed',
  'qb.questUi.cancel.depFailed',
  'qb.questUi.note.placeholder',
  'qb.questUi.note.answerPlaceholder',
  'qb.questUi.note.send',
  'qb.questUi.note.answer',
  'qb.questUi.act.approve',
  'qb.questUi.act.replan',
  'qb.questUi.act.answer',
  'qb.questUi.act.confirm',
  'qb.questUi.act.reopen',
  'qb.questUi.act.retryQuest',
  'qb.questUi.act.cancel',
  'qb.questUi.act.edit',
  'qb.questUi.act.retrySub',
  'qb.questUi.act.skipSub',
  'qb.questUi.act.continueBudget',
  'qb.questUi.act.nudge',
  'qb.questUi.act.boardRestart',
  'qb.questUi.act.resumeAll',
  'qb.questUi.act.summonAll',
  'qb.questUi.act.dropOffline',
  'qb.questUi.fail.rate_limit', 'qb.questUi.fail.overloaded', 'qb.questUi.fail.server_error', 'qb.questUi.fail.interrupted',
  'qb.questUi.fail.notStarted', 'qb.questUi.fail.lost', 'qb.questUi.fail.shutdown',
];
const K = (k: string) => `qb.questUi.${k}`;
// 하위 의뢰 실패 사유: 서버가 정한 코드(quest-observe의 NO_ATTEMPT_CODES)는 번역하고, 그 밖의 값(오류 원문)은 줄여서 그대로 보인다
const FAIL_CODES = new Set(['rate_limit', 'overloaded', 'server_error', 'interrupted', 'notStarted', 'lost', 'shutdown']);
function failText(code: string, T: (k: string) => string): string {
  if (FAIL_CODES.has(code)) return T(K(`fail.${code}`));
  return esc(code.length > 40 ? `${code.slice(0, 39)}…` : code);
}
const NUMS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
export const numOf = (i: number) => NUMS[i] || `(${i + 1})`;

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!);
const agentsOf = (state: QuestState | null | undefined): QAgent[] => (state?.agents instanceof Map ? [...state.agents.values()] : Array.isArray(state?.agents) ? state.agents : []);
// 동료의 실제 방: 없거나·없는 방·삭제된 방이면 로비 (room-ui.js roomOfAgent = server/rooms.js roomIdOf와 같은 규칙)
const roomOf = (a: QAgent, rooms: QRoom[] | undefined) => roomOfAgent(a, rooms).id;
const nameOf = (agents: QAgent[], id: string | null | undefined) => agents.find((a) => a.id === id)?.name || id || '';

export function questsEnabled(state: QuestState | null | undefined): boolean {
  return state?.features?.boards === true;
}

export function boardRoomId(filter: string | null | undefined, _rooms?: unknown): string {
  return !filter || filter === 'all' ? LOBBY : filter;
}

// ── 참여 동료 기본값 (6.3, S10, R1-3-01, A-14) ──
// memory = { selected: [id], known: [id] } | undefined (방별 지난 선택)
// 규칙: 직접 퇴근(dismissedByUser) → 늘 미선택. 지난 선택에서 알던 동료 → 지난 선택대로. 새로 온 동료 → 선택.
export type PickMemory = { selected?: string[]; known?: string[] };
export function participantDefaults(members: QAgent[], memory: PickMemory | null | undefined): { checked: Set<string>; appliedMemory: boolean } {
  const checked = new Set<string>();
  const known = new Set(memory?.known || []);
  const sel = new Set(memory?.selected || []);
  let appliedMemory = false;
  for (const a of members) {
    if (a.dismissedByUser) continue;
    if (known.has(a.id) && !sel.has(a.id)) { appliedMemory = true; continue; }
    checked.add(a.id);
  }
  return { checked, appliedMemory };
}

export type MemberTag = [kind: 'dismissed' | 'paused' | 'offline' | 'waiting' | 'online', icon: string];
export function memberTag(a: QAgent): MemberTag {
  if (a.dismissedByUser) return ['dismissed', '🌙'];
  if (a.queuePaused) return ['paused', '⏸'];
  if (!a.status || a.status === 'offline') return ['offline', '🌙'];
  if (a.status === 'waiting') return ['waiting', '❗'];
  return ['online', '🟢'];
}

export function waitingCount(quests: Quest[], roomId: string | undefined) {
  return quests.filter((q) => q.roomId === roomId && q.status === 'posted' && !q.holdsSlot).length; // D-U4
}

export type PostInput = { title?: string; text?: string; members?: QAgent[]; checked?: Set<string>; quests?: Quest[]; roomId?: string; connected?: boolean };
export type PostCheck = { ok: boolean; reason?: 'offline' | 'empty' | 'bodyLong' | 'titleLong' | 'noPick' | 'full' };
export function postCheck({ title = '', text = '', members = [], checked = new Set(), quests = [], roomId, connected = true }: PostInput): PostCheck {
  if (!connected) return { ok: false, reason: 'offline' };
  if (!String(text).trim()) return { ok: false, reason: 'empty' };
  if ([...String(text)].length > BODY_MAX) return { ok: false, reason: 'bodyLong' };
  if ([...String(title)].length > TITLE_MAX) return { ok: false, reason: 'titleLong' };
  if (members.length && !members.some((a) => checked.has(a.id))) return { ok: false, reason: 'noPick' };
  if (waitingCount(quests, roomId) >= WAIT_MAX) return { ok: false, reason: 'full' };
  return { ok: true };
}

export const postSig = ({ roomId, title, text, planFirst, participants, loop = 0, fresh = false }: { roomId: string; title?: string; text?: string; planFirst?: boolean; participants: Iterable<string>; loop?: number; fresh?: boolean }) => JSON.stringify([roomId, String(title || '').trim(), String(text || '').trim(), !!planFirst, [...participants].sort(), ...(loop ? [loop] : []), ...(loop && fresh ? ['fresh'] : [])]);
// 자동 반복 최대 차수 (서버 quests.js LOOP_MAX·LOOP_DEFAULT와 같은 값)
export const LOOP_MAX = 20;
export const LOOP_DEFAULT = 5;
export const clampLoop = (v: unknown): number => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(n, LOOP_MAX) : LOOP_DEFAULT; };

// ── 예산 (5.2 표기 규칙 R1-3-03, A-15) ──
export type BudgetView = { assignLeft: number | null; turnsLeft: number | null; low: boolean; tip: { assignUsed: number; assignMax: number; turnsUsed: number; turnsMax: number; planUsed: number; planMax: number } };
export function budgetView(q: Partial<Quest> | null | undefined): BudgetView {
  const left: Budget3 = q?.budgetLeft || {};
  const b = q?.budget || {};
  const lim: Budget3 = b.limits || {};
  const used: Budget3 = b.used || {};
  const ratio = (l: number | undefined, max: number | undefined) => (Number.isFinite(l) && Number.isFinite(max) && max! > 0 ? l! / max! : 1);
  const low = q?.blockedReason === 'budget' || ratio(left.assign, lim.assign) <= 0.3 || ratio(left.turns, lim.turns) <= 0.3;
  return {
    assignLeft: Number.isFinite(left.assign) ? left.assign! : null,
    turnsLeft: Number.isFinite(left.turns) ? left.turns! : null,
    low: !!(q?.budgetLeft && low),
    tip: { assignUsed: used.assign ?? 0, assignMax: lim.assign ?? 0, turnsUsed: used.turns ?? 0, turnsMax: lim.turns ?? 0, planUsed: used.plan ?? 0, planMax: lim.plan ?? 0 },
  };
}

// 직업 id → 보일 이름: 기본 직업은 class.<id> 번역, 직접 만든 직업 이름은 그대로
export function jobLabel(job: unknown, t?: Translate | null): string {
  const k = `class.${job}`;
  const v = t ? t(k) : k;
  return v && v !== k ? v : String(job ?? '');
}

// ── 결정 필요 사유 줄 (5.1, D-Z8) ──
// ctx = { agents, members(roomId 동료), roomId }
export type LineCtx = { agents?: QAgent[]; members?: QAgent[]; roomId?: string; t?: Translate; tx?: TxFn };
export type BlockedLines = { reason: LineSpec; todo: LineSpec | null; also?: LineSpec | null };
export function blockedLines(q: Quest, ctx: LineCtx = {}): BlockedLines {
  const info: BlockedInfo = q.blockedInfo || {};
  const agents = ctx.agents || [];
  const names = (ids: (string | { id: string })[]) => (ids || []).map((x) => nameOf(agents, typeof x === 'string' ? x : x.id)).join(', ');
  switch (q.blockedReason) {
    case 'planApproval': {
      const ready = (q.plan?.items || []).filter((it) => !(it.deps || []).length).length;
      return { reason: ['qb.questUi.why.planApproval', {}], todo: ['qb.questUi.todo.planApproval', { count: ready }] };
    }
    case 'question': return { reason: ['qb.questUi.why.question', { question: ctx.tx ? ctx.tx(info.question) : String(info.question ?? '') }], todo: ['qb.questUi.todo.question', {}] };
    case 'noAdventurer': {
      const others = nonParticipants(q, ctx.members || []);
      if (others.length) return { reason: ['qb.questUi.why.noParticipant', {}], todo: ['qb.questUi.todo.noParticipant', {}] };
      const jobIds = (q.suggestJobs || []).map((j) => String((j as { job?: string }).job ?? j)).filter(Boolean);
      return { reason: ['qb.questUi.why.noAdventurer', {}], todo: jobIds.length ? ['qb.questUi.todo.noAdventurer', { jobs: jobIds.join(' / '), jobIds }] : null }; // 그릴 때 jobLabel로 번역
    }
    case 'repeatedFailure': return { reason: ['qb.questUi.why.repeatedFailure', { title: info.title ?? planTitle(q, info.planKey), count: info.count ?? 2 }], todo: null };
    case 'memberPaused':
    case 'memberOffline': {
      const { paused, offline } = stuckGroups(q);
      const parts: LineSpec[] = [];
      if (paused.length) parts.push(['qb.questUi.why.memberPaused', { names: names(paused) }]);
      if (offline.length) parts.push([paused.length ? 'qb.questUi.why.memberOfflineAlso' : 'qb.questUi.why.memberOffline', { names: offline.map((o) => nameOf(agents, o.id) + (o.why ? ` — ${ctx.t ? ctx.t(K(`offlineWhy.${o.why}`)) : o.why}` : '')).join(', ') }]);
      return { reason: parts[0] || [K(`why.${q.blockedReason}`), { names: '' }], also: parts[1] || null, todo: null };
    }
    case 'budget': {
      const v = budgetView(q).tip;
      return { reason: ['qb.questUi.why.budget', { au: v.assignUsed, am: v.assignMax, tu: v.turnsUsed, tm: v.turnsMax }], todo: ['qb.questUi.todo.budget', { turns: v.turnsUsed }] };
    }
    case 'boardStalled': return { reason: [info.authLost ? 'qb.questUi.why.boardAuthLost' : 'qb.questUi.why.boardStalled', {}], todo: null };
    case 'boardWaiting': return { reason: ['qb.questUi.why.boardWaiting', {}], todo: ['qb.questUi.todo.boardWaiting', {}] };
    default: return { reason: ['qb.questUi.why.unknown', { reason: String(q.blockedReason ?? '') }], todo: null };
  }
}

const planTitle = (q: Quest, key: string | undefined) => (q.plan?.items || []).find((it) => it.key === key)?.title || key || '';

// blockedInfo 모양(dev6 출발점): { paused: [agentId], offline: [{ id, why: 'dismissed'|'crash'|… }] }
export function stuckGroups(q: Quest): { paused: string[]; offline: OfflineMember[] } {
  const info: BlockedInfo = q.blockedInfo || {};
  const paused = (info.paused || []).map((x) => (typeof x === 'string' ? x : x.id));
  const offline = (info.offline || []).map((x): OfflineMember => (typeof x === 'string' ? { id: x } : x));
  return { paused, offline };
}

export function nonParticipants(q: Quest, members: QAgent[]): QAgent[] {
  const p = new Set(q.participants || []);
  const fromServer = q.blockedInfo?.nonParticipants;
  if (Array.isArray(fromServer)) return members.filter((a) => fromServer.includes(a.id) && !p.has(a.id));
  return members.filter((a) => !p.has(a.id));
}

// ── 카드 버튼 (6.2 상태별 버튼 표 + 5.1 사유별 주 버튼) ──
// ctx = { members, hasText, board }
export type CardAction = {
  id: string; kind: 'primary' | 'secondary'; needsText: boolean; disabled: boolean;
  agentId?: string; agentIds?: string[]; job?: string | null; planKey?: string; subId?: string; requestId?: string;
};
export function cardActions(q: Quest, ctx: { members?: QAgent[]; hasText?: boolean; board?: unknown } = {}): CardAction[] {
  const out: CardAction[] = [];
  const add = (id: string, kind: CardAction['kind'], extra: Partial<CardAction> = {}) => out.push({ id, kind, needsText: false, disabled: false, ...extra });
  const cancel = () => add('cancel', 'secondary');
  const textGate = (extra: Partial<CardAction> = {}) => ({ needsText: true, disabled: !ctx.hasText, ...extra });
  switch (q.status) {
    case 'posted':
    case 'planning':
      if (!(q.subs || []).length) add('edit', 'secondary');
      cancel(); break;
    case 'in_progress': cancel(); break;
    case 'reviewing':
      add('confirm', 'primary');
      add('reopen', 'secondary', textGate());
      cancel(); break;
    case 'failed':
      add('retryQuest', 'primary');
      cancel(); break; // D-Z18
    case 'blocked': {
      switch (q.blockedReason) {
        case 'planApproval':
          add('approve', 'primary');
          add('replan', 'secondary', textGate());
          break;
        case 'question':
          add('answer', 'primary', textGate());
          break;
        case 'noAdventurer': {
          const others = nonParticipants(q, ctx.members || []);
          const jobs = (q.suggestJobs || []).map((j) => (typeof j === 'string' ? j : j.job)).filter((j): j is string => !!j);
          if (others.length) {
            const suggested = (q.suggestParticipants || []).filter((id) => others.some((a) => a.id === id));
            for (const id of (suggested.length ? suggested : others.map((a) => a.id))) add('join', out.some((b) => b.kind === 'primary') ? 'secondary' : 'primary', { agentId: id });
            for (const job of jobs.length ? jobs : [null]) add('hire', 'secondary', { job });
          } else {
            for (const job of jobs.length ? jobs : [null]) add('hire', out.length ? 'secondary' : 'primary', { job });
          }
          break;
        }
        case 'repeatedFailure':
          add('retrySub', 'primary', { planKey: q.blockedInfo?.planKey, subId: q.blockedInfo?.subId });
          add('skipSub', 'secondary', { planKey: q.blockedInfo?.planKey, subId: q.blockedInfo?.subId });
          break;
        case 'memberPaused':
        case 'memberOffline': { // D-Z8: 두 그룹이 섞이면 둘 다
          const { paused, offline } = stuckGroups(q);
          if (paused.length) add('resumeAll', 'primary', { agentIds: paused });
          if (offline.length) {
            add('summonAll', paused.length ? 'secondary' : 'primary', { agentIds: offline.map((o) => o.id) });
            add('dropOffline', 'secondary', { agentIds: offline.map((o) => o.id) });
          }
          break;
        }
        case 'budget': add('continueBudget', 'primary'); break;
        case 'boardStalled':
          add('nudge', 'primary');
          add('boardRestart', 'secondary');
          break;
        default: break; // boardWaiting: 게시판 줄의 승인/거절로 푼다
      }
      cancel(); break;
    }
    default: break; // done·cancelled
  }
  return out;
}

// 명령 만들기 (11.13 표). 화면 행동 → WS 메시지 목록
export type WsMsg = { type: string; [k: string]: unknown };
export function actionMessages(q: Quest, act: Pick<CardAction, 'id'> & Partial<CardAction>, { text = '' }: { text?: string; roomId?: string } = {}): WsMsg[] {
  const base = { questId: q.id, rev: q.rev };
  const body = String(text).trim();
  switch (act.id) {
    case 'approve': return [{ type: 'approvePlan', ...base }];
    case 'replan': return body ? [{ type: 'requestReplan', ...base, text: body }] : [];
    case 'answer': return body ? [{ type: 'answerQuest', ...base, text: body }] : [];
    case 'reopen': return body ? [{ type: 'reopenQuest', ...base, text: body }] : [];
    case 'confirm': return [{ type: 'confirmQuest', ...base }];
    case 'retryQuest': return [body ? { type: 'retryQuest', ...base, text: body } : { type: 'retryQuest', ...base }];
    case 'cancel': return [{ type: 'cancelQuest', ...base }];
    case 'retrySub': return [{ type: 'retrySub', ...base, subId: act.subId }];
    case 'skipSub': return [{ type: 'skipSub', ...base, subId: act.subId }];
    case 'continueBudget': return [{ type: 'continueBudget', ...base }];
    case 'nudge': return [{ type: 'nudgeBoard', ...base }];
    case 'boardRestart': return [{ type: 'boardControl', roomId: q.roomId, action: 'restart' }];
    case 'join': return [{ type: 'setQuestParticipants', ...base, add: [act.agentId], remove: [] }];
    case 'dropOffline': return [{ type: 'setQuestParticipants', ...base, add: [], remove: act.agentIds }];
    case 'resumeAll': return act.agentIds!.map((id) => ({ type: 'resumeQueue', id }));
    case 'summonAll': return act.agentIds!.map((id) => ({ type: 'summon', id }));
    case 'note': return body ? [q.status === 'blocked' && q.blockedReason === 'question' ? { type: 'answerQuest', ...base, text: body } : { type: 'addQuestNote', questId: q.id, text: body, ...(act.requestId ? { requestId: act.requestId } : {}) }] : [];
    default: return [];
  }
}

export const trustMessage = (roomId: string, accept: unknown) => ({ type: 'boardTrust', roomId, accept: !!accept });

// 제목 바꾸기 (renameQuest, 모든 상태 D-U5). 빈 제목이면 게시판 담당의 제안에 맡긴다
export const renameMessage = (q: Quest, title: unknown) => ({ type: 'renameQuest', questId: q.id, rev: q.rev, title: String(title ?? '').trim() });

// 말하기 입력이 가능한가 (D-Z11: done·cancelled 거부, failed 받음)
export const noteAllowed = (q: Quest) => q.status !== 'done' && q.status !== 'cancelled';

// ── 계획 줄 (S2, D-Z16) ──
export type PlanRow = {
  key: string; num: string; title: string; text: string; assignee: string | null; assigneeName: string;
  changed: boolean; waitDeps: string[]; editable: boolean; deps: string[]; abandoned: boolean; depFailed: boolean;
  removable: boolean; removeBlockedBy: string[];
  sub: { id: string; status?: string; failCode: string | null; cancelReason: string | null } | null;
};
export function planRows(q: Quest, { agents = [] }: { agents?: QAgent[] } = {}): PlanRow[] {
  const items = q.plan?.items || [];
  const idx = new Map(items.map((it, i) => [it.key, i]));
  const subs = (q.subs || []).filter((s) => s.round == null || s.round === q.round);
  const subOf = (key: string) => subs.filter((s) => s.planKey === key).at(-1) || null;
  const doneKey = (key: string) => { const s = subOf(key); return s && (s.status === 'reported' || s.status === 'done' || (s.status === 'cancelled' && s.cancelReason === 'removed')); };
  const editable = q.status === 'blocked' && q.blockedReason === 'planApproval';
  return items.map((it, i) => {
    const dependents = items.filter((o) => o.key !== it.key && (o.deps || []).includes(it.key)).map((o) => numOf(idx.get(o.key)!));
    const wait = (it.deps || []).filter((d) => !doneKey(d)).map((d) => numOf(idx.get(d) ?? 99));
    const sub = subOf(it.key);
    return {
      key: it.key, num: numOf(i), title: it.title || '', text: it.text || '',
      assignee: sub?.agentId || it.assignee || null, assigneeName: nameOf(agents, sub?.agentId || it.assignee),
      // D-U11: ✎는 계획 확인 중에만(서버 plan.changed는 누적된다)
      changed: editable && !!it.changed, waitDeps: wait, editable, deps: it.deps || [], abandoned: !!it.abandoned, depFailed: !!it.depFailed,
      removable: editable && !dependents.length, removeBlockedBy: dependents,
      sub: sub ? { id: sub.id, status: sub.status, failCode: sub.failCode || null, cancelReason: sub.cancelReason || null } : null,
    };
  });
}

// ── 같은 항목 접기 (A-2, `전원 동일 ×n`) ──
// 제목·내용·의존이 같은 항목이 2개 이상이면 첫 항목 자리에 한 묶음으로 보인다. 펼치면 줄마다 담당 바꾸기·빼기
export type PlanGroup =
  | { kind: 'row'; row: PlanRow }
  | {
    kind: 'group'; id: string; title: string; text: string; rows: PlanRow[]; count: number; nums: string; names: string[];
    reported: number; failed: number; waiting: number; abandoned: number; depFailed: number; changed: boolean; waitDeps: string[];
  };
export function planGroups(rows: PlanRow[]): PlanGroup[] {
  const sig = (r: PlanRow) => JSON.stringify([r.title, r.text, [...(r.deps || [])].sort()]);
  const by = new Map<string, PlanRow[]>();
  for (const r of rows) { const k = sig(r); if (!by.has(k)) by.set(k, []); by.get(k)!.push(r); }
  const out: PlanGroup[] = [], seen = new Set<string>();
  for (const r of rows) {
    const k = sig(r);
    if (seen.has(k)) continue;
    seen.add(k);
    const list = by.get(k)!;
    if (list.length < 2) { out.push({ kind: 'row', row: r }); continue; }
    out.push({
      kind: 'group', id: list[0].key, title: r.title, text: r.text, rows: list, count: list.length,
      nums: list.map((x) => x.num).join(''), names: list.map((x) => x.assigneeName).filter(Boolean),
      reported: list.filter((x) => ['reported', 'done'].includes(x.sub?.status ?? '')).length,
      failed: list.filter((x) => x.sub?.status === 'failed').length,
      waiting: list.filter((x) => x.sub?.status === 'waiting').length,
      abandoned: list.filter((x) => x.abandoned).length,
      depFailed: list.filter((x) => x.depFailed && !x.abandoned && !x.sub).length,
      changed: list.some((x) => x.changed), waitDeps: list[0].waitDeps,
    });
  }
  return out;
}

// ── 타임라인 한 줄 (dev2 TimelineEntry = { at, kind, by, …필드 }) → [키, 값] ──
// ctx = { q, agents, statusLabel(status) → string, reasonLabel(reason) → string }
export type TimelineCtx = { q?: Quest; agents?: QAgent[]; tx?: TxFn; statusLabel?: (status: unknown) => string; reasonLabel?: (reason: unknown) => string };
export function timelineLine(e: TimelineEntry, ctx: TimelineCtx = {}): LineSpec {
  const q: Partial<Quest> = ctx.q || {};
  const items = q.plan?.items || [];
  const item = (key: string | undefined) => { const i = items.findIndex((x) => x.key === key); return i < 0 ? String(key ?? '') : `${numOf(i)} ${items[i]!.title || ''}`.trim(); };
  const who = (id: string | null | undefined) => nameOf(ctx.agents || [], id);
  const subAgent = (subId: string | undefined) => (q.subs || []).find((x) => x.id === subId);
  const txt = (v: unknown) => (ctx.tx ? ctx.tx(v) : String(v ?? ''));
  switch (e.kind) {
    case 'posted': return ['qb.questUi.tl.posted', {}];
    case 'note': return ['qb.questUi.tl.note', { text: txt(e.text) }];
    case 'answer': return ['qb.questUi.tl.answer', { text: txt(e.text) }];
    case 'question': return ['qb.questUi.tl.question', { text: txt(e.text) }];
    case 'boardNote': return ['qb.questUi.tl.boardNote', { text: txt(e.text) }];
    case 'plan': return e.approved ? ['qb.questUi.tl.planApproved', {}] : ['qb.questUi.tl.plan', { count: e.items ?? items.length }];
    case 'edit':
      if (!e.key) return ['qb.questUi.tl.editBody', {}];
      if (e.remove) return ['qb.questUi.tl.editRemove', { item: item(e.key) }];
      return ['qb.questUi.tl.editAssign', { item: item(e.key), name: e.assignee ? who(e.assignee) : '–' }];
    case 'assign': return ['qb.questUi.tl.assign', { item: item(e.key ?? subAgent(e.subId)?.planKey), name: who(e.agentId) }];
    case 'report': { const s = subAgent(e.subId); return ['qb.questUi.tl.report', { name: who(e.agentId ?? s?.agentId), item: item(s?.planKey) }]; }
    case 'participants':
      return e.add?.length ? ['qb.questUi.tl.joined', { names: e.add.map(who).join(', ') }] : ['qb.questUi.tl.left', { names: ((e.remove as string[] | undefined) || []).map(who).join(', ') }];
    case 'budget': return ['qb.questUi.tl.budget', { count: e.extensions ?? 1, turns: e.turns ?? 0 }];
    case 'title': return e.title ? ['qb.questUi.tl.title', { title: e.title }] : ['qb.questUi.tl.titleCleared', {}];
    case 'status':
      if (e.retry) return ['qb.questUi.tl.retry', { item: item(e.retry) }];
      if (e.skip) return ['qb.questUi.tl.skip', { item: item(e.skip) }];
      if (e.abandon) return ['qb.questUi.tl.abandon', { item: item(e.abandon) }];
      if (e.cancelSub) { const s = subAgent(e.cancelSub); return ['qb.questUi.tl.cancelSub', { item: item(s?.planKey), name: who(s?.agentId) }]; }
      if (e.status === 'blocked') return ['qb.questUi.tl.blocked', { reason: ctx.reasonLabel ? ctx.reasonLabel(e.reason) : String(e.reason ?? '') }];
      return ['qb.questUi.tl.status', { status: ctx.statusLabel ? ctx.statusLabel(e.status) : String(e.status ?? '') }];
    default:
      if (e.msg) return ['qb.questUi.tl.raw', { text: txt(e.msg) }];
      return ['qb.questUi.tl.raw', { text: txt(e.text ?? e.kind ?? '') }];
  }
}

// ── 게시판 담당 줄 (6.2, AC15) ──
// 폴더 신뢰 승인·거절을 보낼 수 있는 때: 지금 그 게시판이 trust 확인을 기다리는 동안뿐.
// 서버의 거부는 언제든 down(trust)+종료라, 낡은 버튼(조합 중 미룬 그리기·늦은 클릭)이 일하는 게시판을 세우지 않게 누를 때 다시 본다(qa1)
export const trustActionable = (board: QBoard | null | undefined) => board?.status === 'waiting' && board?.waitingKind === 'trust';

export type BoardLine = { key: string; icon: string; until?: number; kind?: string | null; reason?: string };
export function boardLine(board: QBoard | null | undefined, { now = Date.now() }: { now?: number } = {}): BoardLine {
  if (!board) return { key: 'offline', icon: '⚪' };
  if (board.transientUntil && board.transientUntil > now) return { key: 'rateLimit', icon: '⏳', until: board.transientUntil };
  switch (board.status) {
    case 'booting': return { key: 'booting', icon: '🟡' };
    case 'working': return { key: 'working', icon: '💭' };
    case 'idle': return { key: 'idle', icon: '🟢' };
    case 'sleeping': return { key: 'sleeping', icon: '💤' };
    case 'waiting': return { key: 'waiting', icon: '❗', kind: board.waitingKind || null };
    case 'down': return { key: 'down', icon: '🔴', reason: board.downReason || 'crash' };
    default: return { key: 'offline', icon: '⚪' };
  }
}

const GROUP_OF: Record<string, string> = { blocked: 'needs', planning: 'active', in_progress: 'active', reviewing: 'review', posted: 'waiting', done: 'ended', failed: 'ended', cancelled: 'ended' };
export const GROUPS = ['needs', 'active', 'review', 'waiting', 'ended'];

// ── 화면 값 (순수) ──
// ui = { roomId?, expanded:Map(id→bool, 없으면 끝난 것만 접힘), timeline:Set, ended:boolean, notes:{[questId]:text}, post:{title,text,planFirst,checked:Set|null,touched:Set},
//        memory:{selected,known}|undefined, editing:{[questId]:text}, errors:{[questId|'post']:string}, menu:string|null, now }
export type ViewUI = {
  t?: Translate; tx?: TxFn; now?: number; roomId?: string;
  expanded?: Map<string, boolean>; timeline?: Set<string>; planOpen?: Set<string>; ended?: boolean; postOpen?: boolean;
  notes?: Record<string, string>; editing?: Record<string, string>; renaming?: Record<string, string>; errors?: Record<string, string | null>;
  post?: { title?: string; text?: string; planFirst?: boolean; loop?: boolean; loopMax?: number; loopFresh?: boolean; checked?: Set<string> | null; touched?: Set<string> };
  memory?: PickMemory; menu?: string | null;
};
export type QuestViewModel = NonNullable<ReturnType<typeof questViewModel>>;
export type QuestCard = QuestViewModel['cards'][number];
export function questViewModel(state: QuestState | null | undefined, roomId: string | null | undefined, ui: ViewUI = {}) {
  if (!questsEnabled(state) || !state) return null;
  const agents = agentsOf(state);
  const rid = roomId || LOBBY;
  const rooms = Array.isArray(state.rooms) ? state.rooms : [];
  const room: QRoom | null = rooms.find((r) => r.id === rid) || (rid === LOBBY ? { id: LOBBY, name: null } : null);
  const members = agents.filter((a) => roomOf(a, rooms) === rid);
  const board = (state.boards || []).find((b) => b.roomId === rid) || null;
  const quests = (state.quests || []).filter((q) => q.roomId === rid).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const defaults = participantDefaults(members, ui.memory);
  const checked = ui.post?.checked instanceof Set ? new Set([...ui.post.checked!].filter((id) => members.some((a) => a.id === id))) : defaults.checked;
  const post = {
    title: ui.post?.title ?? '', text: ui.post?.text ?? '', planFirst: ui.post?.planFirst ?? true,
    loop: !!ui.post?.loop, loopMax: clampLoop(ui.post?.loopMax), loopFresh: !!ui.post?.loopFresh,
    members: members.map((a) => ({ id: a.id, name: a.name, job: a.job, checked: checked.has(a.id), tag: memberTag(a), otherQuestItems: otherQuestItems(state.quests || [], a.id) })),
    count: members.filter((a) => checked.has(a.id)).length, total: members.length,
    appliedMemory: !(ui.post?.checked instanceof Set) && defaults.appliedMemory,
    error: ui.errors?.post || null,
    check: undefined as unknown as PostCheck, // 바로 아래에서 채운다 (post.title·text를 쓰므로)
  };
  post.check = postCheck({ title: post.title, text: post.text, members, checked, quests: state.quests || [], roomId: rid, connected: state.connected !== false });
  const counts: Record<string, number> = Object.fromEntries(GROUPS.map((g) => [g, 0]));
  for (const q of quests) counts[GROUP_OF[q.status] || 'ended']!++;
  const ctxBase: LineCtx = { agents, members, t: ui.t, tx: ui.tx };
  const cards = quests.map((q) => {
    const hasText = !!String(ui.notes?.[q.id] || '').trim();
    return {
      id: q.id, q, group: GROUP_OF[q.status] || 'ended',
      title: q.title || firstLine(q.text), untitled: !q.title,
      status: q.status, blockedReason: q.blockedReason || null, round: q.round ?? 1, loop: q.loop ?? null,
      subCount: (q.subs || []).filter((s) => s.round == null || s.round === q.round).length,
      queuePos: q.status === 'posted' ? q.queuePos ?? null : null,
      budget: budgetView(q),
      blocked: q.status === 'blocked' ? blockedLines(q, ctxBase) : null,
      actions: cardActions(q, { ...ctxBase, hasText }),
      noteAllowed: noteAllowed(q), note: ui.notes?.[q.id] || '',
      noteIsAnswer: q.status === 'blocked' && q.blockedReason === 'question',
      plan: planRows(q, { agents }),
      planOpen: ui.planOpen || null,
      planRev: q.plan?.rev ?? null, newMember: !!q.blockedInfo?.newMember,
      participants: (q.participants || []).map((id) => ({ id, name: nameOf(agents, id) })),
      subs: (q.subs || []).map((s) => subView(s, agents)),
      alerts: (q.warnings || []).map((x) => ({ kind: x.kind, agentId: x.agentId, name: x.name || nameOf(agents, x.agentId) })),
      boardDown: q.status === 'posted' && board?.status === 'down',
      result: q.status === 'reviewing' || q.status === 'done' ? resultView(q, agents) : null,
      timeline: (q.timeline || []).slice(-TIMELINE_MAX),
      expanded: ui.expanded?.get?.(q.id) ?? (GROUP_OF[q.status] !== 'ended' || q.status === 'failed'), // failed는 다시 시도·취소가 있어 펼친다
      timelineOpen: !!ui.timeline?.has(q.id),
      editing: ui.editing?.[q.id] ?? null,
      renaming: ui.renaming?.[q.id] ?? null,
      renamable: true, // D-U5: 모든 상태에서 제목을 바꿀 수 있다
      error: ui.errors?.[q.id] || null,
      ended: ENDED.includes(q.status),
    };
  });
  return {
    roomId: rid, roomName: room?.name ?? null, isLobby: rid === LOBBY,
    board, boardLine: boardLine(board, { now: ui.now ?? Date.now() }),
    boardModelSource: board?.modelSource || null,
    post, counts, cards,
    showEnded: !!ui.ended,
    // D-U9: 보이는 카드가 하나라도 있으면 게시 영역을 `＋ 새 퀘스트` 한 줄로 접는다. 펼친 적 있거나 초안이 남아 있으면 펼친 채
    postCollapsed: cards.some((c) => !c.ended || c.status === 'failed' || ui.ended) && !ui.postOpen && !String(post.text).trim() && !String(post.title).trim(),
    menu: ui.menu || null,
    roomMembers: members.map((a) => ({ id: a.id, name: a.name, job: a.job })),
    agents,
  };
}

const firstLine = (s: unknown) => { const l = String(s || '').split('\n').find((x) => x.trim()) || ''; return [...l].length > 60 ? [...l].slice(0, 60).join('') + '…' : l; };
function otherQuestItems(quests: Quest[], agentId: string) {
  let n = 0;
  for (const q of quests) if (!ENDED.includes(q.status)) for (const s of q.subs || []) if (s.agentId === agentId && ['queued', 'working', 'waiting'].includes(s.status ?? '')) n++;
  return n;
}
function subView(s: QSub, agents: QAgent[]) {
  const a = agents.find((x) => x.id === s.agentId);
  return {
    id: s.id, planKey: s.planKey, round: s.round, agentId: s.agentId, name: a?.name || s.agentId || '', status: s.status,
    failCode: s.failCode || null, cancelReason: s.cancelReason || null,
    summary: s.summary || '', files: s.files || [], cwd: s.cwd || '', branch: s.branch || '',
    held: a?.questOnly && a?.heldPersonal ? a.heldPersonal : 0,
  };
}
function resultView(q: Quest, agents: QAgent[]) {
  const r: NonNullable<Quest['result']> = q.result || {};
  return {
    markdown: r.markdown || '',
    files: (r.files || []).map((f): ResultFile => (typeof f === 'string' ? { path: f, subId: null } : f)),
    subs: (q.subs || []).filter((s) => ['reported', 'done', 'failed', 'cancelled'].includes(s.status ?? '') || s.summary).filter((s) => s.round == null || s.round === q.round || s.summary).map((s) => subView(s, agents)),
  };
}

export const artifactHref = (questId: string, subId: string | null | undefined, path: string) => `/quest-artifacts/${encodeURIComponent(questId)}?${new URLSearchParams({ ...(subId ? { sub: subId } : {}), path })}`;

// ── HTML (순수) ──
// opts = { tx, renderMarkdown, has:{hire,terminal,settings} }
export type HtmlHas = { hire?: boolean; terminal?: boolean; settings?: boolean };
export type HtmlOpts = { tx?: TxFn; renderMarkdown?: (src: string) => string; has?: HtmlHas };
type EscT = (k: string, p?: Vars) => string;
type CardTools = { T: EscT; L: (line: LineSpec) => string; t: Translate; tx: TxFn; md: (src: string) => string; has: HtmlHas };
export function questViewHTML(model: QuestViewModel | null | undefined, t: Translate, opts: HtmlOpts = {}): string {
  if (!model) return '';
  const T: EscT = (k, p) => esc(t(k, p));
  const tx: TxFn = opts.tx || ((v) => (v && typeof v === 'object' && 'k' in v ? t(String((v as { k: unknown }).k), (v as { p?: Vars }).p) : String(v ?? '')));
  const L = ([k, p]: LineSpec) => esc(t(k, p?.jobIds ? { ...p, jobs: (p.jobIds as unknown[]).map((j) => jobLabel(j, t)).join(' / ') } : p));
  const has = opts.has || {};
  const md = opts.renderMarkdown || ((s: string) => `<pre>${esc(s)}</pre>`);
  const h: string[] = [];

  // 상단 담당 줄
  const bl = model.boardLine, b = model.board;
  let status = `${bl.icon} ${T(K(`board.${bl.key}`), bl.until ? { time: hhmm(bl.until) } : {})}`;
  if (bl.key === 'down') status += ` · ${T(K(`down.${bl.reason}`))}`;
  if (bl.key === 'waiting' && b?.waitingMessage) status += ` · ${esc(tx(b.waitingMessage))}`;
  const facts: string[] = [];
  if (b?.model) facts.push(esc(b.model === 'default' ? t('qb.questUi.model.default') : b.model) + (b.modelPending ? ` (${T('qb.questUi.model.pending')})` : ''));
  if (b) facts.push(T('qb.questUi.board.turns', { count: b.turnsToday ?? 0 }));
  if (b && b.hp != null) facts.push(`HP ${esc(Math.round(b.hp))}%`);
  // D-U12: 방 제목은 패널 제목(dev8)이 보인다 → 여기서는 게시판 담당 줄만
  h.push(`<header class="qv-head"><div class="qv-board" data-board-status="${esc(bl.key)}"><span>${T('qb.questUi.board.label')} ${status}</span>${facts.length ? ` · <span class="qv-facts">${facts.join(' · ')}</span>` : ''}`);
  if (bl.key === 'down') {
    h.push(` <button class="btn small primary" data-q-act="boardStart">${T('qb.questUi.board.start')}</button>`);
    if (bl.reason === 'model') {
      if (b?.prevModel) h.push(` <button class="btn small" data-q-act="modelPrev">${T('qb.questUi.model.prev')}</button>`);
      h.push(` <button class="btn small" data-q-act="modelDefault">${T('qb.questUi.model.toDefault')}</button>`);
    }
  }
  if (bl.key === 'waiting' && bl.kind !== 'trust' && has.terminal) h.push(` <button class="btn small primary" data-q-act="boardTerminal">${T('qb.questUi.menu.terminal')}</button>`); // D-U2
  if (bl.key === 'waiting' && trustActionable(b)) h.push(` <button class="btn small primary" data-q-act="trustYes" data-room="${esc(model.roomId)}">${T('qb.questUi.board.trustYes')}</button> <button class="btn small" data-q-act="trustNo" data-room="${esc(model.roomId)}">${T('qb.questUi.board.trustNo')}</button>`);
  if (b?.dirsPending || b?.readScopeLimited) h.push(` <span class="qv-note">${T(b.dirsPending ? 'qb.questUi.board.dirsPending' : 'qb.questUi.board.readScopeLimited')}</span>`);
  h.push(` <button class="btn small qv-gear" data-q-act="menuBoard" aria-haspopup="true" aria-expanded="${model.menu === 'board'}">⚙</button></div>`);
  if (model.menu === 'board') h.push(boardMenuHTML(model, T, has));
  h.push('</header>');

  // 게시 영역 (D-U9: 카드가 있으면 접힘)
  const p = model.post;
  if (model.postCollapsed) h.push(`<section class="qv-post collapsed"><button class="btn small primary" data-q-act="postOpen">${T('qb.questUi.post.new')}</button></section>`);
  else {
  h.push(`<section class="qv-post"><div class="qv-row"><label class="qv-title">${T('qb.questUi.post.title')} <input data-q-field="title" maxlength="${TITLE_MAX}" value="${esc(p.title)}" placeholder="${T('qb.questUi.post.titlePlaceholder')}"></label>`
    + `<label class="qv-planfirst"><input type="checkbox" data-q-field="planFirst"${p.planFirst ? ' checked' : ''}> ${T('qb.questUi.post.planFirst')}</label>`
    + `<label class="qv-loop" title="${T('qb.questUi.post.loopTip')}"><input type="checkbox" data-q-field="loop"${p.loop ? ' checked' : ''}> ${T('qb.questUi.post.loop')}</label>`
    + (p.loop ? `<label class="qv-loop-max">${T('qb.questUi.post.loopMax')} <input type="number" data-q-field="loopMax" min="1" max="${LOOP_MAX}" step="1" value="${p.loopMax}" style="width:4em"></label>`
      + `<label class="qv-loop-fresh" title="${T('qb.questUi.post.loopFreshTip')}"><input type="checkbox" data-q-field="loopFresh"${p.loopFresh ? ' checked' : ''}> ${T('qb.questUi.post.loopFresh')}</label>` : '')
    + `</div>`
    + `<textarea data-q-field="text" maxlength="${BODY_MAX}" rows="3" placeholder="${T('qb.questUi.post.textPlaceholder')}" aria-label="${T('qb.questUi.post.textLabel')}">${esc(p.text)}</textarea>`);
  if (p.total) {
    h.push(`<div class="qv-picks"><span class="qv-picks-label">${T('qb.questUi.post.members')}</span>`);
    for (const m of p.members) {
      const [kind, icon] = m.tag;
      h.push(`<label class="qv-pick ${kind}"><input type="checkbox" data-q-pick="${esc(m.id)}"${m.checked ? ' checked' : ''}> ${esc(m.name)} ${icon}${kind !== 'online' ? ` <small>${T(K(`pick.${kind}`))}</small>` : ''}${m.otherQuestItems ? ` <small class="qv-other">${T('qb.questUi.pick.otherItems', { count: m.otherQuestItems })}</small>` : ''}</label>`);
    }
    h.push(`<span class="qv-count">(${p.count}/${p.total})</span>`);
    if (p.appliedMemory) h.push(` <small>${T('qb.questUi.post.lastPick')}</small> <button class="btn small" data-q-act="pickAll">${T('qb.questUi.post.pickAll')}</button>`);
    h.push('</div>');
  } else h.push(`<p class="hint">${T('qb.questUi.post.noMembers')}</p>`);
  h.push(`<div class="qv-row qv-post-actions"><button class="btn primary" data-q-act="post"${p.check.ok ? '' : ' disabled'}>${T('qb.questUi.post.submit')}</button>`
    + `${!p.check.ok && p.check.reason !== 'empty' ? ` <span class="qv-why">${T(K(`post.no.${p.check.reason}`), { max: WAIT_MAX })}</span>` : ''}${p.error ? ` <span class="qv-err" role="alert">${esc(p.error)}</span>` : ''}${model.cards.length ? ` <button class="btn small" data-q-act="postClose">${T('qb.questUi.post.fold')}</button>` : ''}</div></section>`);
  }

  // 상태 묶음 줄
  const c = model.counts;
  h.push(`<nav class="qv-groups">${T('qb.questUi.group.needs', { count: c.needs })} · ${T('qb.questUi.group.active', { count: c.active })} · ${T('qb.questUi.group.review', { count: c.review })} · ${T('qb.questUi.group.waiting', { count: c.waiting })} · <button class="btn small linklike" data-q-act="toggleEnded" aria-expanded="${model.showEnded}">${T('qb.questUi.group.ended', { count: c.ended })} ${model.showEnded ? '▾' : '▸'}</button></nav>`);

  // 카드: 결정 필요 → 진행 중 → 검토 대기 → 대기 → 끝난 것
  const order = (x: QuestCard) => GROUPS.indexOf(x.group);
  const cards = [...model.cards].sort((a, b2) => order(a) - order(b2));
  if (!cards.length) h.push(`<p class="hint qv-empty">${T('qb.questUi.empty')}</p>`);
  for (const card of cards) {
    if (card.group === 'ended' && card.status !== 'failed' && !model.showEnded) continue;
    h.push(cardHTML(card, model, { T, L, t, tx, md, has }));
  }
  return h.join('');
}

function boardMenuHTML(model: QuestViewModel, T: EscT, has: HtmlHas) {
  const b = model.board;
  const cur = b?.modelSource === 'room' ? b.model : '';
  const src = b?.modelSource === 'room' ? T('qb.questUi.model.roomOnly', { model: b.model }) : b?.modelSource === 'global' ? T('qb.questUi.model.followGlobal') : '';
  const opts = [`<option value=""${cur === '' ? ' selected' : ''}>${T('qb.questUi.model.global')}</option>`]
    .concat(MODEL_CHOICES.map((m) => `<option value="${m}"${cur === m ? ' selected' : ''}>${m === 'default' ? T('qb.questUi.model.default') : m}</option>`));
  const custom = cur && !MODEL_CHOICES.includes(cur) ? cur : '';
  return `<div class="qv-menu" role="menu"><label>${T('qb.questUi.model.label')} <select data-q-field="model">${opts.join('')}${custom ? `<option value="${esc(custom)}" selected>${esc(custom)}</option>` : ''}</select></label>`
    + ` <input data-q-field="modelCustom" placeholder="${T('qb.questUi.model.customPlaceholder')}" size="18"> <button class="btn small" data-q-act="modelApply">${T('qb.questUi.model.apply')}</button>`
    + (src ? `<p class="hint">${src}</p>` : '') + `<p class="hint qv-cost">${T('qb.questUi.model.cost')}</p>`
    + `<div class="qv-row">${has.terminal ? `<button class="btn small" data-q-act="boardTerminal">${T('qb.questUi.menu.terminal')}</button>` : ''}`
    + `<button class="btn small" data-q-act="boardRestartTop">${T('qb.questUi.menu.restart')}</button>`
    + `<button class="btn small warn" data-q-act="boardStop">${T('qb.questUi.menu.stop')}</button>`
    + `${has.settings ? `<button class="btn small" data-q-act="boardSettings">${T('qb.questUi.menu.allSettings')}</button>` : ''}</div></div>`;
}

function cardHTML(card: QuestCard, model: QuestViewModel, { T, L, t, tx, md, has }: CardTools) {
  const h: string[] = [];
  const q = card.q;
  const statusText = card.status === 'blocked' ? `${T('qb.questUi.status.blocked')} · ${T(K(`reason.${card.blockedReason}`))}`
    : card.status === 'posted' && card.queuePos ? T('qb.questUi.status.postedPos', { pos: card.queuePos }) : T(K(`status.${card.status}`));
  const bud = card.budget;
  const budTxt = bud.assignLeft != null || bud.turnsLeft != null ? T('qb.questUi.budget.left', { assign: bud.assignLeft ?? '–', turns: bud.turnsLeft ?? '–' }) : '';
  const budTip = T('qb.questUi.budget.tip', { au: bud.tip.assignUsed, am: bud.tip.assignMax, tu: bud.tip.turnsUsed, tm: bud.tip.turnsMax });
  h.push(`<article class="qv-card st-${esc(card.status)}${card.ended ? ' ended' : ''}" data-quest="${esc(card.id)}">`);
  h.push(`<div class="qv-card-head"><button class="qv-fold linklike" data-q-act="fold" aria-expanded="${card.expanded}">${card.status === 'blocked' ? '❗' : card.expanded ? '▾' : '▸'}</button>`
    + (card.renaming != null
      ? `<span class="qv-rename"><input data-q-rename maxlength="${TITLE_MAX}" value="${esc(card.renaming)}" placeholder="${T('qb.questUi.post.titlePlaceholder')}" aria-label="${T('qb.questUi.rename')}"> <button class="btn small primary" data-q-act="renameSave">${T('qb.questUi.save')}</button> <button class="btn small" data-q-act="renameCancel">${T('qb.questUi.close')}</button></span>`
      : `<strong class="qv-card-title${card.untitled ? ' untitled' : ''}">${esc(card.title) || T('qb.questUi.untitled')}</strong>${card.renamable ? ` <button class="linklike qv-rename-btn" data-q-act="renameStart" title="${T('qb.questUi.rename')}" aria-label="${T('qb.questUi.rename')}">✎</button>` : ''}`)
    + `<span class="qv-meta">${statusText} · ${T('qb.questUi.round', { n: card.round })}${card.loop ? ` · <span class="qv-loop-badge" title="${T('qb.questUi.loop.tip')}">${T('qb.questUi.loop.badge', { used: card.loop.used, max: card.loop.max })}${card.loop.fresh ? ' 🧹' : ''}</span>` : ''} · ${T('qb.questUi.subs', { count: card.subCount })}${budTxt ? ` · <span class="qv-budget${bud.low ? ' low' : ''}" title="${budTip}&#10;${T('qb.questUi.budget.tipNote')}">${budTxt}</span>` : ''}</span>`
    + `${card.ended ? '' : ` <button class="btn small" data-q-act="menuParticipants" aria-haspopup="true" aria-expanded="${model.menu === `p:${card.id}`}">${T('qb.questUi.participants', { count: card.participants.length })}</button>`}</div>`);
  if (model.menu === `p:${card.id}`) {
    const inQ = new Set(card.participants.map((x) => x.id));
    h.push(`<div class="qv-menu" role="menu">${model.roomMembers.map((m) => `<label><input type="checkbox" data-q-member="${esc(m.id)}"${inQ.has(m.id) ? ' checked' : ''}> ${esc(m.name)}</label>`).join(' ')}`
      + ` <button class="btn small primary" data-q-act="participantsApply">${T('qb.questUi.apply')}</button></div>`);
  }
  if (!card.expanded) { h.push('</article>'); return h.join(''); }
  if (card.boardDown) h.push(`<p class="qv-line warn">${T('qb.questUi.boardDownWait')}</p>`);
  if (card.blocked) {
    h.push(`<p class="qv-line why">${L(card.blocked.reason)}${card.blocked.also ? ` · ${L(card.blocked.also)}` : ''}</p>`);
    if (card.blocked.todo) h.push(`<p class="qv-line todo">${L(card.blocked.todo)}</p>`);
  }
  if (card.newMember) h.push(`<p class="qv-badge">${T('qb.questUi.newMember')}</p>`);
  for (const a of card.alerts) h.push(`<p class="qv-line alert">❗ ${T(K(`alert.${a.kind}`), { name: a.name })}</p>`);

  // 계획 (항목) — 같은 항목은 `전원 동일 ×n`으로 접는다(A-2)
  if (card.plan.length) {
    const rowHTML = (r: PlanRow, inGroup = false) => {
      h.push(`<li data-plan-key="${esc(r.key)}"${inGroup ? ' class="qv-grouped"' : ''}><span class="qv-num">${r.num}</span> ${inGroup ? '' : `<span class="qv-item-title" title="${esc(r.text)}">${esc(r.title)}</span> `}`);
      if (r.editable) {
        h.push(`<select data-q-assign="${esc(r.key)}" aria-label="${T('qb.questUi.plan.assign')}"><option value=""${r.assignee ? '' : ' selected'}>${T('qb.questUi.plan.unassigned')}</option>${card.participants.map((m) => `<option value="${esc(m.id)}"${m.id === r.assignee ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select>`
          + ` <button class="btn small" data-q-act="removeItem" data-key="${esc(r.key)}"${r.removable ? '' : ` disabled title="${T('qb.questUi.plan.cantRemove', { items: r.removeBlockedBy.join('') })}"`}>${T('qb.questUi.plan.remove')}</button>`
          + (r.removable ? '' : ` <small class="qv-why">${T('qb.questUi.plan.cantRemove', { items: r.removeBlockedBy.join('') })}</small>`));
      } else if (r.assignee) {
        h.push(`<button class="linklike qv-agent" data-q-act="selectAgent" data-agent="${esc(r.assignee)}">${esc(r.assigneeName)}</button>`);
      }
      if (r.sub) h.push(` <span class="qv-sub st-${esc(r.sub.status)}">${T(K(`sub.${r.sub.status}`))}${r.sub.failCode ? ` (${failText(r.sub.failCode, T)})` : ''}${r.sub.cancelReason ? ` (${T(K(`cancel.${r.sub.cancelReason}`))})` : ''}</span>`);
      if (r.abandoned) h.push(` <span class="qv-sub st-cancelled">${T('qb.questUi.plan.abandoned')}</span>`);
      else if (r.depFailed && !r.sub) h.push(` <span class="qv-sub st-failed">${T('qb.questUi.plan.depFailed')}</span>`);
      if (r.changed) h.push(` <span class="qv-changed">✎ ${T('qb.questUi.plan.changed')}</span>`);
      if (r.waitDeps.length && !r.sub && !r.abandoned && !r.depFailed) h.push(` <span class="qv-deps">⏳ ${T('qb.questUi.plan.after', { items: r.waitDeps.join('') })}</span>`);
      h.push('</li>');
    };
    h.push('<ol class="qv-plan">');
    for (const g of planGroups(card.plan)) {
      if (g.kind === 'row') { rowHTML(g.row); continue; }
      const open = !!card.planOpen?.has(`${card.id}:${g.id}`);
      h.push(`<li class="qv-group" data-plan-group="${esc(g.id)}"><button class="linklike" data-q-act="planGroup" data-group="${esc(g.id)}" aria-expanded="${open}">${open ? '▾' : '▸'}</button> <span class="qv-num">${g.nums}</span> <span class="qv-item-title" title="${esc(g.text)}">${esc(g.title)}</span>`
        + ` <span class="qv-same">${T('qb.questUi.plan.same', { count: g.count })}</span>`
        + (g.names.length ? ` <small>${esc(g.names.join(', '))}</small>` : '')
        + (g.reported ? ` <span class="qv-sub st-reported">${T('qb.questUi.plan.sameReported', { done: g.reported, count: g.count })}</span>` : '')
        + (g.failed ? ` <span class="qv-sub st-failed">${T('qb.questUi.plan.sameFailed', { count: g.failed })}</span>` : '')
        + (g.waiting ? ` <span class="qv-sub st-waiting">${T('qb.questUi.plan.sameWaiting', { count: g.waiting })}</span>` : '')
        + (g.abandoned ? ` <span class="qv-sub st-cancelled">${T('qb.questUi.plan.sameAbandoned', { count: g.abandoned })}</span>` : '')
        + (g.depFailed ? ` <span class="qv-sub st-failed">${T('qb.questUi.plan.sameDepFailed', { count: g.depFailed })}</span>` : '')
        + (g.changed ? ` <span class="qv-changed">✎ ${T('qb.questUi.plan.changed')}</span>` : '')
        + (g.waitDeps.length && !g.reported && !g.abandoned && !g.depFailed ? ` <span class="qv-deps">⏳ ${T('qb.questUi.plan.after', { items: g.waitDeps.join('') })}</span>` : '')
        + '</li>');
      if (open) for (const r of g.rows) rowHTML(r, true);
    }
    h.push('</ol>');
  }
  // 퀘스트로 출근한 동료의 보류 개인 의뢰 (AC15)
  const held = new Map<string | undefined, ReturnType<typeof subView>>();
  for (const s of card.subs) if (s.held) held.set(s.agentId, s);
  for (const s of held.values()) h.push(`<p class="qv-line held">📜 ${T('qb.questUi.held', { name: s.name, count: s.held })} <button class="btn small" data-q-act="releaseHeld" data-agent="${esc(s.agentId)}">${T('qb.questUi.heldRelease')}</button></p>`);

  // 결과 (6.5)
  if (card.result) h.push(resultHTML(card, T, md));

  // 본문 수정
  if (card.editing != null) {
    h.push(`<div class="qv-edit"><textarea data-q-edit rows="3" maxlength="${BODY_MAX}">${esc(card.editing)}</textarea> <button class="btn small primary" data-q-act="editSave">${T('qb.questUi.save')}</button> <button class="btn small" data-q-act="editCancel">${T('qb.questUi.close')}</button></div>`);
  }
  // 말하기
  if (card.noteAllowed) {
    h.push(`<div class="qv-row qv-note-row"><input data-q-note placeholder="${T(card.noteIsAnswer ? 'qb.questUi.note.answerPlaceholder' : 'qb.questUi.note.placeholder')}" value="${esc(card.note)}" maxlength="${BODY_MAX}" aria-label="${T('qb.questUi.note.label')}">`
      + (card.noteIsAnswer ? '' : ` <button class="btn small" data-q-act="note"${card.note.trim() ? '' : ' disabled'}>${T('qb.questUi.note.send')}</button>`) + '</div>'); // 질문이면 카드의 `답하기`만
  }
  // 버튼
  if (card.actions.length) {
    h.push('<div class="qv-row qv-actions">');
    for (const a of card.actions) {
      const label = a.id === 'hire' ? (a.job ? T('qb.questUi.act.hireJob', { job: jobLabel(a.job, t) }) : T('qb.questUi.act.hire'))
        : a.id === 'join' ? T('qb.questUi.act.join', { name: model.roomMembers.find((m) => m.id === a.agentId)?.name || a.agentId }) : T(K(`act.${a.id}`));
      const hidden = a.id === 'hire' && !has.hire;
      if (hidden) continue;
      h.push(`<button class="btn small${a.kind === 'primary' ? ' primary' : ''}${a.id === 'cancel' ? ' danger' : ''}" data-q-act="card" data-act-id="${esc(a.id)}"${a.agentId ? ` data-agent="${esc(a.agentId)}"` : ''}${a.job ? ` data-job="${esc(a.job)}"` : ''}${a.disabled ? ` disabled title="${T('qb.questUi.needText')}"` : ''}>${label}</button>`);
    }
    h.push('</div>');
  }
  if (card.error) h.push(`<p class="qv-err" role="alert">${esc(card.error)}</p>`);
  // 타임라인 (최근 100)
  if (card.timeline.length) {
    h.push(`<button class="linklike qv-tl-toggle" data-q-act="timeline" aria-expanded="${card.timelineOpen}">${card.timelineOpen ? '▾' : '▸'} ${T('qb.questUi.timeline', { count: card.timeline.length })}</button>`);
    if (card.timelineOpen) {
      const ctx: TimelineCtx = { q, agents: model.agents, tx, statusLabel: (st) => t(K(`status.${st}`)), reasonLabel: (r) => t(K(`reason.${r}`)) };
      h.push(`<ul class="qv-timeline">${card.timeline.map((e) => `<li class="by-${esc(e.by || 'system')}"><time>${esc(hhmm(e.at))}</time> ${TL_ICON[e.kind ?? ''] || '·'} ${L(timelineLine(e, ctx))}</li>`).join('')}</ul>`);
    }
  }
  h.push('</article>');
  return h.join('');
}

function resultHTML(card: QuestCard, T: EscT, md: (src: string) => string) {
  const r = card.result!;
  const h = ['<div class="qv-result">'];
  if (r.files.length) {
    h.push(`<div class="qv-final"><strong>📄 ${T('qb.questUi.result.final')}</strong><ul>${r.files.map((f) => `<li><a href="${esc(artifactHref(card.id, f.subId, f.path))}" download>${esc(f.path)}</a></li>`).join('')}</ul></div>`);
  }
  if (r.markdown) h.push(`<div class="qv-md"><strong>${T('qb.questUi.result.summary')}</strong><div class="md">${md(r.markdown)}</div></div>`);
  if (r.subs.length) {
    h.push(`<details class="qv-reports"><summary>${T('qb.questUi.result.reports', { count: r.subs.length })}</summary>`);
    for (const s of r.subs) {
      h.push(`<div class="qv-report" data-sub="${esc(s.id)}"><strong>${esc(s.name)}</strong> <span class="qv-sub st-${esc(s.status)}">${T(K(`sub.${s.status}`))}</span>${s.status === 'failed' || s.status === 'cancelled' ? ` <small class="qv-closed">${T('qb.questUi.result.closed')}</small>` : ''}`
        + `${s.summary ? ` <button class="btn small" data-q-act="copySummary" data-sub="${esc(s.id)}">${T('qb.questUi.result.copy')}</button><p class="qv-summary">${esc(s.summary)}</p>` : ''}`
        + `${s.files.length ? `<ul>${s.files.map((f) => `<li><a href="${esc(artifactHref(card.id, s.id, f))}" download>${esc(f)}</a></li>`).join('')}</ul>` : ''}`
        + `${s.cwd || s.branch ? `<small>${esc(s.cwd)}${s.branch ? ` · ${esc(s.branch)}` : ''}</small>` : ''}</div>`);
    }
    h.push('</details>');
  }
  h.push('</div>');
  return h.join('');
}

const TL_ICON: Record<string, string> = { posted: '📜', note: '💬', answer: '💬', boardNote: '📝', question: '❓', plan: '🗺', assign: '➡', report: '📨', participants: '👥', status: '🔁', budget: '💰', title: '🏷', edit: '✎' };
const hhmm = (ms: number | null | undefined) => { if (!ms) return ''; const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// ───────────────────────── DOM (브라우저) ─────────────────────────

export type QuestStorage = Pick<Storage, 'getItem' | 'setItem'>;
export type QuestDeps = {
  send?: (msg: WsMsg) => boolean | void; t?: Translate; tx?: TxFn; state?: QuestState;
  roomId?: () => string; renderMarkdown?: (src: string) => string; selectAgent?: (agentId: string | undefined) => void;
  openHire?: (roomId: string | undefined, o: { job: string | null; questId: string }) => void;
  openBoardTerminal?: (roomId: string) => void; openBoardSettings?: () => void;
  confirm?: (text: string) => boolean; storage?: QuestStorage | null; now?: () => number; toast?: (text: string) => void;
};
type QuestRoot = HTMLElement & { renderedHTML?: string | null };
type PostUI = { title: string; text: string; planFirst: boolean; loop: boolean; loopMax: number; loopFresh: boolean; checked: Set<string> | null; touched: Set<string> };
type View = {
  root: QuestRoot; deps: QuestDeps; state: QuestState | undefined; storage: QuestStorage | null; lastRoom: string | null;
  ui: {
    expanded: Map<string, boolean>; timeline: Set<string>; planOpen: Set<string>; postOpen: Set<string>; ended: boolean; menu: string | null;
    notes: Record<string, string>; editing: Record<string, string>; renaming: Record<string, string>; errors: Record<string, string | null>; posts: Record<string, PostUI>;
  };
  render(): void; destroy(): void; composing: boolean; pendingRender: boolean;
};
// localStorage에 저장하는 모양 (STORE 키별)
type Draft = { title?: string; text?: string };
type Pending = { sig: string; requestId: string };

let mounted: View | null = null;

// 저장된 값은 깨졌을 수 있어 fallback으로 받고, 모양은 부르는 쪽 T로 본다
function readJSON<T>(storage: QuestStorage | null, key: string, fallback: T): T { try { return JSON.parse(storage?.getItem(key) as string) ?? fallback; } catch { return fallback; } }
function writeJSON(storage: QuestStorage | null, key: string, v: unknown) { try { storage?.setItem(key, JSON.stringify(v)); } catch { /* 저장 못 해도 화면은 그대로 */ } }
const rid8 = () => Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);

export function mountQuestView(root: QuestRoot | null | undefined, deps: QuestDeps = {}): { render(): void; destroy(): void } {
  if (mounted) mounted.destroy();
  if (!root) return { render() {}, destroy() {} };
  const storage = deps.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  const view: View = {
    root, deps, state: deps.state,
    ui: { expanded: new Map(), timeline: new Set(), planOpen: new Set(), postOpen: new Set(), ended: false, notes: {}, editing: {}, renaming: {}, errors: {}, menu: null, posts: {} },
    storage, lastRoom: null,
    render() { renderQuests(view.state); },
    composing: false, pendingRender: false,
    destroy() {
      for (const [ev, fn] of listeners) root.removeEventListener?.(ev, fn);
      if (mounted === view) mounted = null;
    },
  };
  const onClick = (e: Event) => { try { handleClick(view, e); } catch (err) { showError(view, err); } };
  const onInput = (e: Event) => { try { handleInput(view, e); } catch (err) { showError(view, err); } };
  // 한글 입력(IME) 조합 중에는 다시 그리지 않는다 — 조합이 끝나면 미룬 그리기를 한다
  // 제목 칸에서 Enter = 저장, Esc = 닫기 (IME 조합 중 Enter는 무시)
  const onKey = (ev: Event) => {
    const e = ev as KeyboardEvent;
    const el = e.target as HTMLElement;
    if (!('qRename' in (el.dataset || {})) || e.isComposing) return;
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); el.closest('[data-quest]')?.querySelector<HTMLElement>(`[data-q-act="${e.key === 'Enter' ? 'renameSave' : 'renameCancel'}"]`)?.click(); }
  };
  const onCompStart = () => { view.composing = true; };
  const onCompEnd = () => { view.composing = false; if (view.pendingRender) { view.pendingRender = false; renderQuests(); } };
  const listeners: [string, (e: Event) => void][] = [['click', onClick], ['input', onInput], ['change', onInput], ['keydown', onKey], ['compositionstart', onCompStart], ['compositionend', onCompEnd]];
  for (const [ev, fn] of listeners) root.addEventListener?.(ev, fn);
  mounted = view;
  return view;
}

const curRoom = (view: View) => boardRoomId(view.deps.roomId?.() ?? LOBBY, view.state?.rooms);
const T = (view: View, k: string, p?: Vars) => (view.deps.t ? view.deps.t(k, p) : k);

function postUI(view: View, roomId: string): PostUI {
  let p = view.ui.posts[roomId];
  if (!p) {
    const draft = readJSON<Record<string, Draft>>(view.storage, STORE.draft, {})[roomId] || {};
    const pf = readJSON<Record<string, boolean>>(view.storage, STORE.planFirst, {});
    p = view.ui.posts[roomId] = { title: draft.title || '', text: draft.text || '', planFirst: pf[roomId] ?? true, loop: false, loopMax: LOOP_DEFAULT, loopFresh: false, checked: null, touched: new Set() };
  }
  return p;
}

function uiFor(view: View, roomId: string): ViewUI {
  const p = postUI(view, roomId);
  return {
    t: view.deps.t, tx: view.deps.tx, now: (view.deps.now || Date.now)(),
    expanded: view.ui.expanded,
    timeline: view.ui.timeline, planOpen: view.ui.planOpen, ended: view.ui.ended, notes: view.ui.notes, editing: view.ui.editing, renaming: view.ui.renaming, errors: view.ui.errors, menu: view.ui.menu,
    post: p, memory: readJSON<Record<string, PickMemory>>(view.storage, STORE.picks, {})[roomId], postOpen: view.ui.postOpen.has(roomId),
  };
}

export function renderQuests(state?: QuestState): void {
  const view = mounted;
  if (!view) return;
  if (state) view.state = state;
  if (view.composing) { view.pendingRender = true; return; }
  const on = questsEnabled(view.state);
  try {
    if (!on) { view.root.hidden = true; if (view.root.innerHTML) view.root.innerHTML = ''; return; }
    view.root.hidden = false;
    const roomId = curRoom(view);
    if (view.lastRoom !== roomId) { view.ui.menu = null; view.lastRoom = roomId; }
    const model = questViewModel(view.state, roomId, uiFor(view, roomId));
    const html = questViewHTML(model, view.deps.t || ((k: string) => k), {
      tx: view.deps.tx, renderMarkdown: view.deps.renderMarkdown,
      has: { hire: !!view.deps.openHire, terminal: !!view.deps.openBoardTerminal, settings: !!view.deps.openBoardSettings },
    });
    if (view.root.renderedHTML === html) return;
    const focus = saveFocus(view.root);
    view.root.innerHTML = html;
    view.root.renderedHTML = html;
    restoreFocus(view.root, focus);
  } catch (err) { showError(view, err); }
}

function showError(view: View, err: unknown) {
  try { view.root.innerHTML = `<p class="qv-err" role="alert">${esc(T(view, 'qb.questUi.renderError'))} ${esc((err as Error | null)?.message || err)}</p>`; view.root.renderedHTML = null; } catch { /* 무시 */ }
  globalThis.console?.error?.(err);
}

// 다시 그려도 입력 중인 칸의 커서를 지킨다
type FocusKey = { card: string; a: string; v: string | undefined };
function focusKey(el: HTMLElement | null): FocusKey | null {
  if (!el?.dataset) return null;
  const card = el.closest?.<HTMLElement>('[data-quest]')?.dataset.quest || '';
  for (const a of ['qField', 'qNote', 'qEdit', 'qRename', 'qPick', 'qAssign', 'qMember']) if (a in el.dataset) return { card, a, v: el.dataset[a] };
  return null;
}
function saveFocus(root: QuestRoot) {
  const el = (root.ownerDocument || globalThis.document)?.activeElement as HTMLInputElement | null;
  if (!el || !root.contains?.(el)) return null;
  const key = focusKey(el);
  return key && { ...key, s: el.selectionStart, e: el.selectionEnd };
}
function restoreFocus(root: QuestRoot, f: ReturnType<typeof saveFocus>) {
  if (!f) return;
  const attr = f.a.replace(/[A-Z]/g, (c: string) => `-${c.toLowerCase()}`);
  const scope = f.card ? root.querySelector(`[data-quest="${CSS.escape(f.card)}"]`) : root;
  const el = scope?.querySelector<HTMLInputElement>(f.v ? `[data-${attr}="${CSS.escape(f.v)}"]` : `[data-${attr}]`);
  if (!el) return;
  el.focus();
  try { if (f.s != null) el.setSelectionRange(f.s, f.e); } catch { /* 체크박스 등 */ }
}

function membersIn(view: View, roomId: string | undefined) { return agentsOf(view.state).filter((a) => roomOf(a, view.state?.rooms) === roomId); }
function questById(view: View, id: string | undefined) { return (view.state?.quests || []).find((q) => q.id === id); }
const send = (view: View, msgs: WsMsg[]) => { let ok = true; for (const m of msgs) ok = view.deps.send?.(m) !== false && ok; return ok; };

// 글자를 칠 때마다 HTML을 갈지 않는다(커서·IME 보호). 글에 따라 켜지고 꺼지는 버튼만 맞춘다
function syncButtons(view: View, roomId: string, questId: string | null | undefined) {
  const root = view.root;
  if (!questId) {
    const p = postUI(view, roomId);
    const members = membersIn(view, roomId);
    const checked = p.checked instanceof Set ? p.checked : participantDefaults(members, readJSON<Record<string, PickMemory>>(view.storage, STORE.picks, {})[roomId]).checked;
    const chk = postCheck({ title: p.title, text: p.text, members, checked, quests: view.state?.quests || [], roomId, connected: view.state?.connected !== false });
    const btn = root.querySelector?.<HTMLButtonElement>('[data-q-act="post"]');
    if (btn) btn.disabled = !chk.ok;
    return;
  }
  const card = root.querySelector?.(`[data-quest="${CSS.escape(questId)}"]`);
  if (!card) return;
  const has = !!String(view.ui.notes[questId] || '').trim();
  const note = card.querySelector<HTMLButtonElement>('[data-q-act="note"]');
  if (note) note.disabled = !has;
  for (const b of card.querySelectorAll<HTMLButtonElement>('[data-q-act="card"]')) {
    if (['replan', 'reopen', 'answer'].includes(b.dataset.actId ?? '')) { b.disabled = !has; if (has) b.removeAttribute('title'); else b.title = T(view, 'qb.questUi.needText'); }
  }
}

function handleInput(view: View, e: Event) {
  const el = e.target as HTMLInputElement; // input·textarea·select (value·checked·dataset만 읽는다)
  const roomId = curRoom(view);
  const p = postUI(view, roomId);
  const ds: DOMStringMap = el.dataset || {};
  if (ds.qField === 'title' || ds.qField === 'text') {
    p[ds.qField] = el.value;
    const all = readJSON<Record<string, Draft>>(view.storage, STORE.draft, {});
    all[roomId] = { title: p.title, text: p.text };
    writeJSON(view.storage, STORE.draft, all); // 초안 자동 저장 (6.3)
    view.ui.errors.post = null;
    return syncButtons(view, roomId, null);
  } else if (ds.qField === 'planFirst') {
    p.planFirst = el.checked;
    const all = readJSON<Record<string, boolean>>(view.storage, STORE.planFirst, {}); all[roomId] = el.checked; writeJSON(view.storage, STORE.planFirst, all); // 방별 기억
  } else if (ds.qField === 'loop') {
    p.loop = el.checked;
  } else if (ds.qField === 'loopFresh') {
    p.loopFresh = el.checked;
  } else if (ds.qField === 'loopMax') {
    p.loopMax = clampLoop(el.value); // 입력 중에는 다시 그리지 않는다(포커스 유지)
    if (e.type === 'change' && String(p.loopMax) !== el.value) el.value = String(p.loopMax);
    return;
  } else if ('qPick' in ds) {
    if (!(p.checked instanceof Set)) p.checked = participantDefaults(membersIn(view, roomId), readJSON<Record<string, PickMemory>>(view.storage, STORE.picks, {})[roomId]).checked;
    if (el.checked) p.checked.add(ds.qPick!); else p.checked.delete(ds.qPick!);
    p.touched.add(ds.qPick!);
  } else if ('qNote' in ds) {
    const id = el.closest<HTMLElement>('[data-quest]')?.dataset.quest;
    view.ui.notes[id!] = el.value;
    return syncButtons(view, roomId, id);
  } else if ('qRename' in ds) {
    view.ui.renaming[el.closest<HTMLElement>('[data-quest]')?.dataset.quest!] = el.value;
    return;
  } else if ('qEdit' in ds) {
    const id = el.closest<HTMLElement>('[data-quest]')?.dataset.quest;
    view.ui.editing[id!] = el.value;
    return;
  } else if ('qAssign' in ds && e.type === 'change') {
    const q = questById(view, el.closest<HTMLElement>('[data-quest]')?.dataset.quest);
    if (q) send(view, [{ type: 'editPlanItem', questId: q.id, rev: q.rev, key: ds.qAssign, assignee: el.value || null }]);
    return;
  } else if (ds.qField === 'model' || ds.qField === 'modelCustom' || 'qMember' in ds) {
    return; // 적용 버튼에서 읽는다
  } else return;
  renderQuests();
}

function handleClick(view: View, e: Event) {
  const btn = (e.target as Element).closest?.<HTMLButtonElement>('[data-q-act]');
  if (!btn || btn.disabled) return;
  const act = btn.dataset.qAct;
  const roomId = curRoom(view);
  const cardEl = btn.closest<HTMLElement>('[data-quest]');
  const q = cardEl ? questById(view, cardEl.dataset.quest) : null;
  const root = view.root;
  switch (act) {
    case 'post': return doPost(view, roomId);
    case 'postOpen': view.ui.postOpen.add(roomId); renderQuests(); view.root.querySelector?.<HTMLElement>('[data-q-field="text"]')?.focus(); return;
    case 'postClose': view.ui.postOpen.delete(roomId); break;
    case 'pickAll': { const p = postUI(view, roomId); p.checked = new Set(membersIn(view, roomId).filter((a) => !a.dismissedByUser).map((a) => a.id)); break; }
    case 'toggleEnded': view.ui.ended = !view.ui.ended; break;
    case 'fold': if (q) view.ui.expanded.set(q.id, btn.getAttribute('aria-expanded') !== 'true'); break;
    case 'planGroup': if (q) { const k = `${q.id}:${btn.dataset.group}`; if (view.ui.planOpen.has(k)) view.ui.planOpen.delete(k); else view.ui.planOpen.add(k); } break;
    case 'timeline': if (q) { if (view.ui.timeline.has(q.id)) view.ui.timeline.delete(q.id); else view.ui.timeline.add(q.id); } break;
    case 'menuBoard': view.ui.menu = view.ui.menu === 'board' ? null : 'board'; break;
    case 'menuParticipants': view.ui.menu = view.ui.menu === `p:${q?.id}` ? null : `p:${q?.id}`; break;
    case 'participantsApply': {
      if (!q) break;
      const want = new Set([...cardEl!.querySelectorAll<HTMLInputElement>('[data-q-member]')].filter((x) => x.checked).map((x) => x.dataset.qMember!));
      const had = new Set(q.participants || []);
      const add = [...want].filter((id) => !had.has(id)), remove = [...had].filter((id) => !want.has(id));
      if (add.length || remove.length) send(view, [{ type: 'setQuestParticipants', questId: q.id, rev: q.rev, add, remove }]);
      view.ui.menu = null; break;
    }
    case 'boardStart': send(view, [{ type: 'boardControl', roomId, action: 'start' }]); break;
    case 'boardRestartTop': send(view, [{ type: 'boardControl', roomId, action: 'restart' }]); view.ui.menu = null; break;
    case 'boardStop': send(view, [{ type: 'boardControl', roomId, action: 'stop' }]); view.ui.menu = null; break;
    case 'boardTerminal': view.deps.openBoardTerminal?.(roomId); view.ui.menu = null; break;
    case 'boardSettings': view.deps.openBoardSettings?.(); view.ui.menu = null; break;
    case 'trustYes': case 'trustNo': {
      // 누른 순간의 상태로 다시 확인한다: 다른 방 버튼이거나 이미 trust 대기가 아니면 보내지 않고 다시 그린다
      const board = (view.state?.boards || []).find((x) => x.roomId === roomId);
      if (btn.dataset.room === roomId && trustActionable(board)) send(view, [trustMessage(roomId, act === 'trustYes')]);
      break;
    }
    case 'modelPrev': { const b = (view.state!.boards || []).find((x) => x.roomId === roomId); if (b?.prevModel) send(view, [{ type: 'boardSetModel', roomId, model: b.prevModel }]); break; }
    case 'modelDefault': send(view, [{ type: 'boardSetModel', roomId, model: 'default' }]); break;
    case 'modelApply': {
      const custom = root.querySelector<HTMLInputElement>('[data-q-field="modelCustom"]')?.value.trim();
      const sel = root.querySelector<HTMLSelectElement>('[data-q-field="model"]')?.value ?? '';
      const model = custom || sel || null;
      if (custom && !MODEL_RE.test(custom)) { view.deps.toast?.(T(view, 'qb.questUi.model.badFormat')); break; }
      send(view, [{ type: 'boardSetModel', roomId, model }]);
      view.ui.menu = null; break;
    }
    case 'selectAgent': view.deps.selectAgent?.(btn.dataset.agent); return;
    case 'releaseHeld': send(view, [{ type: 'summon', id: btn.dataset.agent }]); return; // A-12: 기존 summon
    case 'copySummary': {
      const s = (q?.subs || []).find((x) => x.id === btn.dataset.sub);
      if (s?.summary) globalThis.navigator?.clipboard?.writeText([...s.summary].slice(0, SUMMARY_COPY_MAX).join('')).catch(() => {});
      return;
    }
    case 'removeItem': if (q) send(view, [{ type: 'editPlanItem', questId: q.id, rev: q.rev, key: btn.dataset.key, remove: true }]); return;
    case 'editSave': {
      const text = String(view.ui.editing[q?.id!] ?? '').trim();
      if (q && text) { send(view, [{ type: 'editQuest', questId: q.id, rev: q.rev, text }]); delete view.ui.editing[q.id]; }
      break;
    }
    case 'editCancel': if (q) delete view.ui.editing[q.id]; break;
    case 'renameStart': if (q) view.ui.renaming[q.id] = q.title || ''; break;
    case 'renameCancel': if (q) delete view.ui.renaming[q.id]; break;
    case 'renameSave': {
      if (!q) break;
      const title = String(view.ui.renaming[q.id] ?? '').trim();
      if ([...title].length > TITLE_MAX) break;
      if (title !== (q.title || '')) send(view, [renameMessage(q, title)]);
      delete view.ui.renaming[q.id];
      break;
    }
    case 'note': {
      if (!q) return;
      const msgs = actionMessages(q, { id: 'note', requestId: `qn_${rid8()}` }, { text: view.ui.notes[q.id] });
      if (msgs.length && send(view, msgs)) view.ui.notes[q.id] = '';
      break;
    }
    case 'card': {
      if (!q) return;
      const id = btn.dataset.actId;
      if (id === 'edit') { view.ui.editing[q.id] = q.text || ''; break; }
      if (id === 'hire') { view.deps.openHire?.(q.roomId, { job: btn.dataset.job || null, questId: q.id }); return; }
      if (id === 'resumeAll') {
        const n = personalQueued(view, q, btn);
        if (n && !(view.deps.confirm || globalThis.confirm)?.(T(view, 'qb.questUi.resumeConfirm', { count: n }))) return;
      }
      if (id === 'cancel') { const ok = (view.deps.confirm || globalThis.confirm)?.(T(view, 'qb.questUi.cancelConfirm')); if (!ok) return; }
      const a = cardActions(q, { members: membersIn(view, q.roomId), hasText: true }).find((x) => x.id === id && (!btn.dataset.agent || x.agentId === btn.dataset.agent));
      if (!a) return;
      const msgs = actionMessages(q, a, { text: view.ui.notes[q.id] });
      if (msgs.length && send(view, msgs) && a.needsText) view.ui.notes[q.id] = '';
      break;
    }
    default: return;
  }
  renderQuests();
}

// `모두 재개` 대상 동료 큐에 남은 개인 의뢰 수(퀘스트 하위 의뢰를 뺀 것, A-18)
function personalQueued(view: View, q: Quest, _btn: unknown) {
  const act = cardActions(q, { members: membersIn(view, q.roomId), hasText: true }).find((x) => x.id === 'resumeAll');
  let n = 0;
  for (const id of act?.agentIds || []) {
    const agents = view.state?.agents;
    const a = (agents instanceof Map ? agents.get(id) : undefined) ?? agentsOf(view.state).find((x) => x.id === id);
    const questItems = (view.state?.quests || []).reduce((c, qq) => c + (qq.subs || []).filter((s) => s.agentId === id && s.status === 'queued').length, 0);
    n += Math.max(0, (a?.queue?.length || 0) - questItems);
  }
  return n;
}

function doPost(view: View, roomId: string) {
  const p = postUI(view, roomId);
  const members = membersIn(view, roomId);
  const checked = p.checked instanceof Set ? p.checked : participantDefaults(members, readJSON<Record<string, PickMemory>>(view.storage, STORE.picks, {})[roomId]).checked;
  const participants = members.filter((a) => checked.has(a.id)).map((a) => a.id);
  const chk = postCheck({ title: p.title, text: p.text, members, checked, quests: view.state?.quests || [], roomId, connected: view.state?.connected !== false });
  if (!chk.ok) return renderQuests();
  // 같은 글을 다시 보내면 같은 requestId (6.3)
  const loop = p.loop ? clampLoop(p.loopMax) : 0;
  const fresh = !!loop && p.loopFresh;
  const sig = postSig({ roomId, title: p.title, text: p.text, planFirst: p.planFirst, participants, loop, fresh });
  const pending = readJSON<Record<string, Pending>>(view.storage, STORE.pending, {});
  const requestId = pending[roomId]?.sig === sig ? pending[roomId]!.requestId : `qp_${rid8()}`;
  pending[roomId] = { sig, requestId };
  writeJSON(view.storage, STORE.pending, pending);
  const msg: WsMsg = { type: 'postQuest', roomId, text: p.text.trim(), planFirst: !!p.planFirst, participants, requestId };
  if (p.title.trim()) msg.title = p.title.trim();
  if (loop) msg.loop = fresh ? { max: loop, fresh: true } : loop;
  if (!send(view, [msg])) return renderQuests();
  // 방별 지난 선택 기억 (직접 퇴근 동료는 기억에 상관없이 다음에도 미선택으로 나온다)
  const picks = readJSON<Record<string, PickMemory>>(view.storage, STORE.picks, {});
  picks[roomId] = { selected: participants, known: members.map((a) => a.id) };
  writeJSON(view.storage, STORE.picks, picks);
  renderQuests();
}

export function onQuestAck(msg: { requestId?: string; ok?: boolean; error?: unknown; questId?: string } | null | undefined): void {
  const view = mounted;
  if (!view || !msg) return;
  const pending = readJSON<Record<string, Pending>>(view.storage, STORE.pending, {});
  const roomId = Object.keys(pending).find((r) => pending[r]?.requestId === msg.requestId);
  const errText = (e: unknown) => (view.deps.tx ? view.deps.tx(e) : typeof e === 'string' ? e : String((e as { k?: unknown } | null)?.k || ''));
  if (roomId) {
    if (msg.ok) {
      delete pending[roomId]; writeJSON(view.storage, STORE.pending, pending);
      const drafts = readJSON<Record<string, Draft>>(view.storage, STORE.draft, {}); delete drafts[roomId]; writeJSON(view.storage, STORE.draft, drafts);
      const p = postUI(view, roomId); p.title = ''; p.text = ''; p.checked = null; p.touched = new Set();
      view.ui.postOpen.delete(roomId); // 게시했으면 다시 접는다(D-U9)
      view.ui.errors.post = null;
    } else view.ui.errors.post = errText(msg.error);
  } else if (msg.questId && !msg.ok) view.ui.errors[msg.questId] = errText(msg.error); // D-Z16: 빼기 거부 등 이유 표시
  else if (msg.questId && msg.ok) view.ui.errors[msg.questId] = null;
  renderQuests();
}

export function focusQuest(questId: string): boolean {
  const view = mounted;
  if (!view || !questsEnabled(view.state)) return false;
  view.ui.expanded.set(questId, true);
  const q = questById(view, questId);
  if (q && ENDED.includes(q.status)) view.ui.ended = true;
  renderQuests();
  const el = view.root.querySelector?.<HTMLElement>(`[data-quest="${CSS.escape(questId)}"]`);
  if (!el) return false;
  el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  el.classList.add('qv-flash');
  setTimeout(() => el.classList.remove('qv-flash'), 1600);
  return true;
}

export function openPost(roomId?: string): boolean {
  const view = mounted;
  if (!view || !questsEnabled(view.state)) return false;
  if (roomId && curRoom(view) !== boardRoomId(roomId)) return false;
  view.ui.postOpen.add(curRoom(view));
  renderQuests();
  const el = view.root.querySelector?.<HTMLElement>('[data-q-field="text"]');
  if (!el) return false;
  el.focus();
  return true;
}
