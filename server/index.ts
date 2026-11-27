// 오츠카레 사무소 - Claude Code 에이전트를 PTY로 띄우고 hooks 이벤트로 상태를 받아 게임 화면에 중계하는 로컬 서버.
import http from 'node:http';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFileSync, existsSync, mkdirSync, statSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, extname, resolve, basename, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import pty, { type IPty } from 'node-pty';
import type { WebSocket } from 'ws';
import { describeTool, permissionDetail, short } from './describe.js';
import { hookSettings as buildHookSettings, PASSIVE_HOOKS } from './hook-events.js';
import { resolveActivePack, skinCss } from './packs.js';
import { JOB_PRESETS, normalizeJob, jobLabel, jobMonster, isHeroId, resolveHero, migrateAgent, JOB_NAME_MAX, JOB_PROMPT_MAX } from './jobs.js';
import { pickFolder } from './pick-folder.js';
import { summonArgs, locksPendingOf } from './summon-args.js';
import { launchOf, recordOnLaunch, recordOnSessionStart, promptState, publicRecordedPrompt, normalizeRecord, updateLogKey, arrivalLog, locksArrivalLog, lockCountOf, promptTargetOf } from './recorded-prompt.js';
import { screenText, isTrustPrompt, trustPromptKind, trustCursor, type TrustKind } from './trust.js';
import { createWorktree, detectWorktree, inspectWorktree, mergeWorktree, removeWorktree, defaultTarget, syncWorktree, folderBranch } from './worktree.js';
import { integrationOf, createIntegrator } from './integration.js';
import { loopRecord } from './loop-record.js';
import { createInjector } from './hook-inject.js';
import { createLockGuard } from './lock-guard.js';
import { writeFileAtomic } from './safe-write.js';
import { isSystemPrompt, peerTaskText } from './system-prompt.js';
import { m, t, tx, loc, clip, getLang, setLang, normalizeLang } from '../public/i18n.js';
import { createRoomStore, locksOf, effectiveOf, officeEffectiveOf, roomIdOf, LOBBY_ID, NAME_MAX as ROOM_NAME_MAX, RULES_MAX as ROOM_RULES_MAX, TEMPLATES_MAX as ROOM_TEMPLATES_MAX, OFFICE_POS_ID, EFFECTIVE_TOTAL_MAX, BUNDLES_MAX, ROOM_BUNDLES_MAX, ROOM_AGENTS_MAX, roomFull, LOCK_RULES_MAX, LOCK_RULE_MAX } from './rooms.js';
import { rulesPending, promptPending, officePending } from './inject-state.js';
import { patchPtyKill } from './pty-safe-kill.js';
import { bgJobFrom, stoppedJobId, endedTaskIds, withoutJobs } from './bg-jobs.js';
// 퀘스트·게시판 (기획서 11장). 기능 플래그가 꺼져 있으면 아래 모듈은 만들지 않는다(기존 동작 그대로)
import { createBoards, boardIdOf, roomIdOfBoard } from './boards.js';
import { readBoardSettings, ensureBoardModelKey, featureEnabled, validatePatch, applyPatch, isValidModel } from './board-settings.js';
import { boardSummonArgs, boardAddDirs, sameLocks } from './summon-args.js';
import { issueSecret as issueSecretIn, revokeSecret as revokeSecretIn, mcpConfig, writeMcpConfig } from './board-secret.js';
import { boardPrompt, batchPrompt, BOARD_PROMPT_REV } from './board-prompt.js';
import { createBoardApi, BOARD_API_PATH, BOARD_SECRET_HEADER } from './board-api.js';
import { createQuestStore, QUEST_COMMANDS } from './quests.js';
import { makeStoreHooks, stripPasteWrapper, createObserver, linkFromPrompt, createWatchdog, reconcileOnStart, QUEST_HEADER_RE } from './quest-observe.js';
// 하위 의뢰 글의 머리말 줄(`[퀘스트 q_… · s_… · n_… · '방' 게시판]`)을 뺀 본문 — 과업 이름·로그용(6.4, D-U11). 머리말이 없으면 그대로
const questBody = (text: string): string => (QUEST_HEADER_RE.test(text) ? text.replace(QUEST_HEADER_RE, '').replace(/^\r?\n/, '') : text);
import { summonAllowed, heldPersonal, pickQueueIndex, cancelMatch, onMembershipChange, questOnlyIdleDue, questIdleMs } from './quest-runtime.js';
import { sanitizePaste } from './sanitize-paste.js';
import { createScreenMirror, type ScreenMirror } from './screen-mirror.js';

// Windows node-pty 퇴근 kill이 이미 죽은(재사용됐을 수 있는) PID를 강제 종료하지 않게 한다 (server/pty-safe-kill.js)
// 확인한 node-pty 버전·구조가 아니면 감싸지 않고 경고만 — 의존성 업데이트 때 조용히 깨지지 않게
const ptyKillPatch = patchPtyKill();
if (!ptyKillPatch.applied && ptyKillPatch.reason !== 'platform') console.warn(t('console.ptyKillPatch', { reason: ptyKillPatch.reason, version: ptyKillPatch.version ?? '?' }));

// 빌드 결과(dist/server/index.js)로 실행한다: DIST = dist/, ROOT = 저장소 루트(data/·packs/·node_modules/·public 자산)
const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(DIST, '..');
const PORT = Number(process.env.PORT || 4777);
const HOST = '127.0.0.1';
const CLAUDE_BIN = process.env.CLAUDE_BIN || (process.platform === 'win32' ? 'claude.exe' : 'claude');
const DATA_DIR = join(ROOT, 'data');
const DATA_FILE = join(DATA_DIR, 'agents.json');
const TASK_FILE = join(DATA_DIR, 'tasks.json');
const JOBS_FILE = join(DATA_DIR, 'jobs.json'); // 사용자가 저장한 직업 목록
const SETTINGS_FILE = join(DATA_DIR, 'settings.json');
const ROOMS_FILE = join(DATA_DIR, 'rooms.json'); // 방(워크스페이스)과 방 규칙 (server/rooms.js)
const PACKS_DIR = join(ROOT, 'packs');
const DEFAULT_CWD = join(ROOT, 'workspace');
// hook 요청이 진짜 우리가 띄운 에이전트에서 왔는지 확인하는 토큰 (서버 실행마다 새로 생성)
const HOOK_TOKEN = process.env.JIMUSHO_HOOK_TOKEN || randomBytes(16).toString('hex');

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(DEFAULT_CWD, { recursive: true });

// ───────────────────────── 에셋 팩 ─────────────────────────
// 우선순위: JIMUSHO_PACK 환경 변수 → data/settings.json의 pack → 기본 팩. 깨진 팩은 경고 후 기본 팩으로 돌아간다
function readSettings() {
  try { return JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')) || {}; } catch { return {}; }
}
function wantedPack() {
  return process.env.JIMUSHO_PACK || readSettings().pack || null;
}

// 서버 언어 (에이전트 직업 지시·상태줄·콘솔·팩 검증 문장). 화면으로 가는 문장은 메시지 키로 보내고 화면이 번역한다.
// 우선순위: JIMUSHO_LANG → data/settings.json의 lang(화면에서 언어를 바꾸면 저장) → 시스템 로캘 → 영어
setLang(normalizeLang(process.env.JIMUSHO_LANG) || normalizeLang(readSettings().lang)
  || normalizeLang(Intl.DateTimeFormat().resolvedOptions().locale) || 'en');

const activePack = resolveActivePack(PACKS_DIR, wantedPack());
if (activePack) console.log(t('console.pack', { name: loc(activePack.name), id: activePack.id, version: activePack.version }));
else console.warn(t('console.noPack'));
const activeSkin = skinCss(activePack);

// ───────────────────────── 타입 ─────────────────────────
// 화면 문구: m(키, 값)이 만드는 메시지 객체. 화면이 현재 언어로 번역한다 (public/i18n.js)
export type Msg = ReturnType<typeof m>;
// 화면에 보이는 글: 메시지 객체 또는 이미 만든 문자열(사용자·claude가 쓴 글)
export type Text = string | Msg;
// hook 페이로드·WS 메시지·상태줄 입력: 바깥에서 오는 JSON (Claude Code·브라우저가 보낸다. 모양을 믿지 않고 필드마다 확인한다)
export type External = Record<string, any>;
export type QuestRef = { questId: string; subId: string; nonce?: string };
// fresh: 랄프 모드 하위 의뢰 — 넣기 전에 /clear로 새 대화를 연다(flushQueue). 새 대화에서 넣으면 지운다
export type QueueItem = { id: string; text: string; questRef?: QuestRef; fresh?: boolean };
export type SubTask = { id: string; subject: string; done: boolean };
export type Task = {
  id: string; text: string; startedAt: number; tools: number; files: string[]; summary: string; subtasks: SubTask[];
  held?: boolean; questRef?: QuestRef; failures?: number; failReason?: Text;
};
export type TaskResult = 'review' | 'replaced' | 'interrupted' | 'failed' | 'done';
// 결과 검토·tasks.json에 남는 끝난 과업
export type DoneTask = Omit<Task, 'held'> & { cwd: string; agentId: string; endedAt: number; result: TaskResult; failCode?: string; confirmedAt?: number };
export type Subagent = { id: string; type: string; bg: boolean | null };
export type Action = ReturnType<typeof describeTool> | { kind: string; icon: string; text: Text };
export type Status = 'offline' | 'booting' | 'idle' | 'working' | 'waiting';
export type Worktree = { path: string; repo: string; branch: string; base?: string | null };
// 동료 (agents.json에 저장하는 필드 + 런타임 표시 필드)
export type Agent = {
  id: string; name: string; job: ReturnType<typeof normalizeJob>; hero: string | null; role: string; cwd: string; worktree?: Worktree;
  roomId?: string; sessionId: string; hasHistory: boolean; xp: number; createdAt: number;
  queue: QueueItem[]; queuePaused: { reason: Text; at: number } | null;
  orderReceipts?: { requestId: string; queueId: string }[]; rewardedTasks?: string[];
  recordedPrompt?: ReturnType<typeof normalizeRecord>; dismissedByUser?: boolean; offlineReason?: string;
  injectedRecord?: unknown; promptInjectedRecord?: unknown; officeInjectedRecord?: unknown;
  injected?: unknown; promptInjected?: unknown; officeInjected?: unknown;
  status: Status; action: Action | null; monster: string | null; waitingKind: string | null; waitingMessage: Text | null;
  currentTask: Task | null; subagents: Subagent[]; bgJobs: BgJob[]; context?: { used: number | null; size: number | null };
  compacting?: boolean; currentCwd?: string | null;
  // 예전 버전이 저장했던 내부 필드 (공개하지 않는다)
  offered?: unknown; launchPrompt?: unknown; launchParts?: unknown;
};
// 백그라운드 셸·Monitor (bg-jobs.js bgJobFrom). expiresAt: 제한 시간이 있는 작업(Monitor)
export type BgJob = { id: string; tool?: string; label: string; startedAt?: number; expiresAt?: number };
// 게시판 객체 (boards.js가 가진다)
// + index가 hook 경로(finishTask 등)에서 동료와 같이 다루는 필드
export type Board = NonNullable<ReturnType<ReturnType<typeof createBoards>['get']>> & { currentTask?: Task | null };
// 동료 또는 게시판 — 둘 다 PTY·hook을 가진다 (11.1 #1)
export type Member = Agent | Board;
// 동료 PTY 런타임 (출근 중에만 있다)
export type CancelSub = { subId: string; taskId: string | null; escs: number };
export type AgentRuntime = {
  board?: false; pty: IPty; screen: ScreenMirror; launch: ReturnType<typeof launchOf>; launchLocks: string[]; buffer: string;
  bootTimer: Timer; settleTimer: Timer; startTimer: Timer; summonTimer?: Timer; bgTimer?: Timer;
  progressSeq: number; dialogHookSeen: boolean; dismissed: boolean; fired?: boolean; trustSeen?: boolean;
  afterExit?: () => void; questOnly?: boolean; pendingQuestRef?: QuestRef | null; cancelSub?: CancelSub | null;
  freshClear?: Timer; // 랄프 모드 /clear를 보내고 SessionStart(clear)를 기다리는 중 (시간이 지나면 지금 대화로 넣는다)
  spawnModes?: { toolUseId: string | null; bg: boolean }[]; spawnedBy?: Map<string, string> | null; lastTaskId?: string;
  lastStopAt?: number; // 마지막 Stop 시각 (사람 입력 없이 다시 시작된 턴을 늦게 온 hook과 가르는 기준, resumeSilentTurn)
  inflight?: { count: number }; // 게시판 런타임 쪽 값 (동료에는 없다)
};
// 게시판 PTY 런타임
export type BoardRuntime = {
  board: true; pty: IPty; screen: ScreenMirror; buffer: string; cwd: string; launch: { args: string[] }; launchLocks: string[]; launchDirs: string[];
  launchPrompt: string; trustKind: TrustKind | null; trustFrom: number; byApp: boolean; launchPendingNotified?: boolean;
};
export type Runtime = AgentRuntime | BoardRuntime;
type Timer = ReturnType<typeof setTimeout> | null;
export type LogEntry = { id: string; t: number; agentId: string | null; icon: string; text: Text; level: string; roomId?: string };
export type SavedJob = { id: string; name: string; prompt: string };

// ───────────────────────── 상태 ─────────────────────────
const agents = new Map<string, Agent>();
// 방 규칙 주입(/hook 응답·/hook-ack). effectiveFor는 아래 방 저장소 헬퍼(호출 시점에 평가)
// 방 잠금 hook 겹 (업무 계획 7.1·7.2): PreToolUse를 지금 방 잠금으로 판정 — 이유 문구는 주입 블록처럼 서버 언어
const lockGuard = createLockGuard({ locksFor: (a: Member) => locksOf(a, rooms), roomNameFor: (a: Member) => rooms.get(roomIdOf(a, rooms))?.name ?? '', t, onError: (e: unknown) => console.error(t('console.hookError'), e), isBoard: (a: Member) => isBoard(a) });
// 막은 호출 (동료별, 최근 50개): { id: tool_use_id, rule, room, roomId }
//  - 그 호출의 PostToolUseFailure·PermissionDenied는 실패·거절·❗ 대기 연출을 만들지 않게 onHook에 넘기지 않는다
//  - PostToolUse(성공)가 오면 deny가 늦어 도구가 실제로 실행된 것 → onHook에 넘기고 경고 로그 (PM D4-1)
type BlockedCall = { id: string; rule: string; room: string; roomId: string; ev: External };
const lockBlockedCalls = new Map<string, BlockedCall[]>();
const rememberBlocked = (a: Agent, entry: BlockedCall) => { if (!entry.id) return; const l = lockBlockedCalls.get(a.id) ?? []; l.push(entry); if (l.length > 50) l.shift(); lockBlockedCalls.set(a.id, l); };
const blockedCall = (a: Agent, ev: External | null): BlockedCall | null => (ev?.tool_use_id ? lockBlockedCalls.get(a.id)?.find((e) => e.id === ev.tool_use_id) ?? null : null);
const forgetBlocked = (a: Agent, entry: BlockedCall) => { const l = lockBlockedCalls.get(a.id); if (l) lockBlockedCalls.set(a.id, l.filter((e) => e !== entry)); };
// 게시판용 주입 (11.1 #9): 방 규칙·묶음·사무소 규칙만 동료와 같은 방식(hook 응답 + ack)으로 넣는다.
// 직업 지시는 없고(boardPrompt가 실행 인자로 간다) recordedPrompt 모양이 달라 launch 예상 기록도 쓰지 않는다
const boardInjector = createInjector({ effectiveFor: (b: Board) => effectiveOf({ roomId: b.roomId }, rooms), promptTargetFor: () => null, officeFor: () => officeFor(), launchFor: () => null, lang: getLang, onError: (e: unknown) => console.error(t('console.hookError'), e) });
const injector = createInjector({ effectiveFor: (a: Agent) => effectiveFor(a), promptTargetFor: (a: Agent) => promptTargetOf(a, t), officeFor: () => officeFor(), launchFor: (a: Agent) => runtime.get(a.id)?.launch ?? null, lang: getLang, onError: (e: unknown) => console.error(t('console.hookError'), e) });
const runtime = new Map<string, Runtime>(); // id -> { pty, buffer, bootTimer }
// 동료 런타임만 (게시판 런타임은 board: true)
const agentRt = (id: string | undefined): AgentRuntime | undefined => { const r = id == null ? undefined : runtime.get(id); return r && !r.board ? r : undefined; };
// 게시판 세션 (기획서 11.1, id = 'board:'+roomId). 동료 Map(agents)과 따로 둔다 — 동료 조회(handle 등)는 기본으로 게시판을 찾지 않는다.
// 게시판 목록은 dev5 boards.js가 가진다(boardsMod, 아래 '게시판 연결'에서 만든다). 기능이 꺼져 있으면 null
let boardsMod: ReturnType<typeof createBoards> | null = null;
let questStore: ReturnType<typeof createQuestStore> | null = null;
let boardApi: ReturnType<typeof createBoardApi> | null = null;
let watchdog: ReturnType<typeof createWatchdog> | null = null;
let startupSummons: Effect[] = []; // 11.9 재시작 대조가 돌려준 출근 effects — listen 뒤에 실행한다
const boardById = (id: unknown): Board | undefined => (boardsMod && typeof id === 'string' && id.startsWith('board:') ? boardsMod.get(roomIdOfBoard(id)!) : undefined); // 'board:'로 시작하면 roomId가 있다
const isBoard = (a: Member | null | undefined): a is Board => !!a && boardById(a.id) === a;
// 비동기 콜백(타이머·onExit)이 늦게 와도 해고·삭제된 대상을 건드리지 않게 하는 생존 검사 (11.1 #2)
const alive = (a: Member) => agents.has(a.id) || boardById(a.id) === a;
// hook·hook-ack·status 요청의 대상 (11.1 #1). 동료가 먼저, 없으면 게시판
const hookTarget = (id: unknown): Member | undefined => (typeof id === 'string' ? agents.get(id) : undefined) ?? boardById(id);
// 기능 플래그 (11.17): 개발 중 기본 0(dev5 featureEnabled). 꺼져 있으면 snapshot.features.boards:false → 화면이 퀘스트 기능을 숨긴다
const BOARDS_ENABLED = featureEnabled(process.env);
const logs: LogEntry[] = []; // 최근 로그
const doneTasks: DoneTask[] = []; // 완료된 과업
const savedJobs: SavedJob[] = []; // 사용자가 저장해 두고 고용할 때 다시 고르는 직업 { id, name, prompt }
const MAX_SAVED_JOBS = 30;
const MAX_LOGS = 300;
const MAX_BUFFER = 256 * 1024;
const rooms = createRoomStore(ROOMS_FILE);
// 동료가 지금 따라야 할 방 규칙 (null | { roomId, rulesRev, name, rules }) — 주입 응답 계산과 rulesPending이 같이 쓴다
const effectiveFor = (a: Member) => effectiveOf(a, rooms);
// 사무소 공통 규칙 (null | { rulesRev, rules }) — 로비 포함 모든 동료에게 같다 (업무 계획 6.1)
const officeFor = () => officeEffectiveOf(rooms);

function loadAgents() {
  if (!existsSync(DATA_FILE)) return;
  try {
    for (const a of JSON.parse(readFileSync(DATA_FILE, 'utf8'))) {
      // 예전에 고용한 동료는 worktree 정보가 저장돼 있지 않다 → cwd에서 알아낸다
      if (!a.worktree) a.worktree = detectWorktree(a.cwd) || undefined;
      agents.set(a.id, { ...migrateAgent(a, activePack), recordedPrompt: normalizeRecord(a.recordedPrompt), status: 'offline', action: null, monster: null, waitingKind: null, waitingMessage: null, queue: a.queue || [], queuePaused: a.queuePaused || null, currentTask: null, subagents: [], bgJobs: [], injected: null, promptInjected: null, officeInjected: null });
    }
  } catch (e) {
    console.error(t('console.readFail', { file: 'agents.json' }), (e as Error).message);
  }
  if (existsSync(TASK_FILE)) {
    try { doneTasks.push(...JSON.parse(readFileSync(TASK_FILE, 'utf8')).slice(0, 30)); }
    catch (e) { console.error(t('console.readFail', { file: 'tasks.json' }), (e as Error).message); }
  }
  if (existsSync(JOBS_FILE)) {
    try {
      for (const j of JSON.parse(readFileSync(JOBS_FILE, 'utf8'))) {
        const job = normalizeJob(j);
        if (job && !job.preset && typeof j.id === 'string') savedJobs.push({ id: j.id, ...(job as { name: string; prompt: string }) });
      }
    } catch (e) { console.error(t('console.readFail', { file: 'jobs.json' }), (e as Error).message); }
  }
}

// 저장 실패(폴더 삭제·디스크 오류 등)가 hook 처리를 끊으면 상태가 '작업 중'에 갇히므로, 여기서 예외를 삼킨다
function saveAgents() {
  const keep = [...agents.values()].map(({ id, name, job, hero, role, cwd, worktree, sessionId, hasHistory, xp, createdAt, queue, queuePaused, orderReceipts, rewardedTasks, roomId, injectedRecord, promptInjectedRecord, officeInjectedRecord, recordedPrompt, dismissedByUser }) =>
    ({ id, name, job, hero, role, cwd, worktree, sessionId, hasHistory, xp, createdAt, queue, queuePaused: queue.length ? queuePaused || null : null, orderReceipts, rewardedTasks, roomId, injectedRecord, promptInjectedRecord, officeInjectedRecord, recordedPrompt,
      // 사용자가 퇴근시킨 동료는 퀘스트가 자동으로 출근시키지 않는다 (11.19). 기존 파일과 바이트가 같도록 true일 때만 키를 쓴다
      ...(dismissedByUser ? { dismissedByUser: true } : {}) }));
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileAtomic(DATA_FILE, JSON.stringify(keep, null, 2));
    return true;
  } catch (e) {
    console.error(t('console.saveFail', { file: 'agents.json' }), (e as Error).message);
    return false;
  }
}

// 저장·방송을 종류별로 나눈다 (11.1 #7). 동료는 지금과 같다(agents.json·{type:'agent'}).
// 게시판은 boards.json·{type:'board'} — W0에는 게시판이 없으므로 아무것도 하지 않는다 (dev5 연결 때 채운다)
function persist(a: Member): boolean {
  if (isBoard(a)) return true;
  return saveAgents();
}

function saveTasks() {
  try {
    writeFileAtomic(TASK_FILE, JSON.stringify(doneTasks, null, 2));
    return true;
  } catch (e) { console.error(t('console.saveFail', { file: 'tasks.json' }), (e as Error).message); return false; }
}

function saveJobs() {
  try {
    writeFileAtomic(JOBS_FILE, JSON.stringify(savedJobs, null, 2));
    return true;
  } catch (e) { console.error(t('console.saveFail', { file: 'jobs.json' }), (e as Error).message); return false; }
}

// 같은 이름의 직업은 하나만 둔다 (다시 저장하면 지시를 새로 적은 것으로 바꾼다)
function storeJob(job: { name: string; prompt: string }): boolean {
  const same = savedJobs.find((j) => j.name === job.name);
  const before = same?.prompt;
  if (same) same.prompt = job.prompt;
  else if (savedJobs.length >= MAX_SAVED_JOBS) return false;
  else savedJobs.push({ id: randomUUID(), name: job.name, prompt: job.prompt });
  if (!saveJobs()) {
    if (same) same.prompt = before as string; else savedJobs.pop();
    return false;
  }
  broadcast({ type: 'jobs', jobs: savedJobs });
  return true;
}

// 화면이 보낸 고용·수정 값 → { name, job, hero, role } 또는 { error }
// 예전 형식(cls 하나)은 그 기본 직업 + 팩에서 그 직업 id를 별칭으로 가진 캐릭터로 받는다
function readProfile(msg: External): { error: Msg } | { error?: undefined; name: string; job: NonNullable<ReturnType<typeof normalizeJob>>; hero: string | null; role: string } {
  const name = String(msg.name || '').trim().slice(0, 20);
  if (!name) return { error: m('err.nameRequired') };
  const job = normalizeJob(msg.job ?? (msg.cls ? { preset: msg.cls } : null));
  if (!job) return { error: m(msg.job?.preset || msg.cls ? 'err.unknownClass' : 'err.jobNameRequired') };
  const wanted = msg.hero ?? msg.cls ?? null;
  let hero;
  if (activePack) {
    hero = resolveHero(activePack, wanted) || (msg.hero == null ? Object.keys(activePack.heroes)[0] : null);
    if (!hero) return { error: m('err.unknownHero') };
  } else hero = isHeroId(wanted) ? wanted : null;
  return { name, job, hero, role: String(msg.role || '').slice(0, 2000) };
}

function publicAgent(a: Agent) {
  // offered·launchPrompt·launchParts·injectedRecord·promptInjectedRecord·officeInjectedRecord는 서버 내부 값이라 내보내지 않는다 (업무 계약 3.5·5장)
  const { queue, orderReceipts, rewardedTasks, offered, launchPrompt, launchParts, injectedRecord, promptInjectedRecord, officeInjectedRecord, recordedPrompt, ...rest } = a;
  // 하위 의뢰 항목은 어느 퀘스트·sub인지 보인다(화면 보류 표시·qa). 머리말 nonce는 위조 방지용이라 내보내지 않는다
  return { ...rest, queue: queue.map((q) => ({ id: q.id, text: q.questRef ? questBody(q.text) : q.text, ...(q.questRef && { questRef: { questId: q.questRef.questId, subId: q.questRef.subId } }) })), roomId: a.roomId ?? LOBBY_ID, rulesPending: rulesPending(a, effectiveFor(a)),
    recordedPrompt: publicRecordedPrompt(recordedPrompt), promptState: promptState(a),
    promptPending: promptPending(a, promptTargetOf(a, t)), promptInjected: a.promptInjected ?? null,
    officePending: officePending(a, officeFor()), officeInjected: a.officeInjected ?? null,
    ...lockFields(a), ...questFields(a), gitBranch: gitBranchOf(a) };
}
// 작업 브랜치 표시 (하단 파티 카드·의뢰 패널): { branch, detached, target }
//  branch = 동료가 일하는 폴더에 지금 체크아웃된 브랜치, target = 끝나고 합칠 브랜치
//  (worktree 동료: git 통합 방이면 통합 브랜치, 아니면 갈라져 나온 브랜치 / 일반 폴더: git 통합 방의 통합 브랜치가 다를 때만)
//  git 폴더가 아니면 null. publicAgent는 자주 불리므로 git 결과를 잠깐 기억해 둔다
type GitBranch = { branch: string | null; detached: string | null; target: string | null };
const GIT_BRANCH_TTL_MS = 10_000;
const gitBranchCache = new Map<string, { key: string; at: number; value: GitBranch | null }>();
function gitBranchOf(a: Agent): GitBranch | null {
  try {
    const integ = integrationOf(rooms.get(roomIdOf(a, rooms)));
    const integBranch = integ.mode === 'git' ? integ.branch || null : null;
    const wt = a.worktree;
    const dir = wt?.path || a.currentCwd || a.cwd;
    const key = JSON.stringify([dir, wt?.branch, wt?.base, integBranch]);
    const hit = gitBranchCache.get(a.id);
    if (hit && hit.key === key && Date.now() - hit.at < GIT_BRANCH_TTL_MS) return hit.value;
    let value: GitBranch | null = null;
    const cur = folderBranch(dir);
    if (wt) {
      const branch = cur?.branch ?? (cur?.detached ? null : wt.branch);
      const target = integBranch || defaultTarget(wt);
      value = { branch, detached: cur?.detached ?? null, target: target && target !== branch ? target : null };
    } else if (cur) {
      value = { ...cur, target: integBranch && integBranch !== cur.branch ? integBranch : null };
    }
    gitBranchCache.set(a.id, { key, at: Date.now(), value });
    return value;
  } catch (e) {
    console.error('[gitBranch]', (e as Error)?.message || e);
    return null;
  }
}
// 퀘스트 공개 필드 (11.13): questOnly = 이번 출근은 퀘스트 하위 의뢰만 꺼낸다(런타임), dismissedByUser = 사용자가 퇴근시킴(저장)
// heldPersonal(보류 개인 의뢰 수)은 dev6 heldPersonal 연결 때 넣는다
function questFields(a: Agent) {
  const rt = agentRt(a.id);
  return { questOnly: !!rt?.questOnly, dismissedByUser: !!a.dismissedByUser, heldPersonal: heldPersonal(a, rt) };
}
// 사용자가 직접 출근·의뢰·재개를 시켰다 → questOnly와 dismissedByUser를 푼다 (11.1 #14). handle의 case 안에서 부른다
// (summon()은 PTY가 있으면 바로 리턴하므로 그 안에 두지 않는다). 돌려주는 값: dismissedByUser가 바뀌었으면 true → 부르는 쪽이 저장
function clearUserHold(a: Agent): boolean {
  const rt = agentRt(a.id);
  if (rt) rt.questOnly = false;
  if (!a.dismissedByUser) return false;
  delete a.dismissedByUser;
  return true;
}
// 방 잠금(3단계): locks = 지금 방의 deny 규칙, locksPending = 출근 중인데 이번 출근 실행 인자(rt.launchLocks)의 잠금과 다름 → 다음 출근부터 확실히 걸림
function lockFields(a: Agent) {
  const locks = locksOf(a, rooms);
  return { locks, locksPending: locksPendingOf({ online: !!a.status && a.status !== 'offline', launchLocks: runtime.get(a.id)?.launchLocks, locks }) };
}

// ───────────────────────── 브로드캐스트 ─────────────────────────
let wss: WebSocketServer;
function broadcast(msg: object) {
  const s = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(s);
}
const pushAgent = (a: Agent) => broadcast({ type: 'agent', agent: publicAgent(a) });
function push(a: Member) {
  if (isBoard(a)) return pushBoard(a.roomId);
  pushAgent(a);
}
const pushBoard = (roomId: string) => { const board = boardsMod?.publicBoard(roomId); if (board) broadcast({ type: 'board', board }); };
// 게시판 턴의 과업 로그 대체 (11.1 #5): 과업 받음·완료 줄 대신 "📜 '<방>' 게시판: 이벤트 n건 처리" 한 줄. count는 dev5 outbox(rt.inflight) 연결 때 넘긴다
// 문구 키 qb.board.turnLog는 public/i18n-qb.js dev4 구역. 로비 방은 이름이 없으므로(null) 'room.lobby'로 (방 의뢰 로그와 같다, qa1)
function logBoardTurn(b: Board, count: number) {
  const roomId = b.roomId ?? null;
  log(null, '📜', m('qb.board.turnLog', { room: rooms.get(roomId)?.name ?? m('room.lobby'), count }), 'info', roomId ? { roomId } : {});
}
// 화면 연출 신호. event는 hook 이름(또는 app.*), variant로 같은 이벤트 안의 연출을 나눈다 (packs/README.md)
// 게시판은 연출 신호를 내지 않고 게시판 상태를 방송한다 (11.1 #6, push(a)의 게시판 분기)
const cue = (a: Member, event: string, variant: string | null = null, ctx: object = {}) => (isBoard(a) ? push(a) : broadcast({ type: 'cue', id: a.id, event, variant, ctx }));

// text: 메시지 객체 m(키, 값) — 화면이 현재 언어로 번역한다 (public/i18n.js)
// extra.roomId: 방에 대한 로그(방 규칙·방 의뢰)면 그 방 id — 화면의 방 필터가 쓴다
function log(agentId: string | null, icon: string, text: Text, level = 'info', extra: { roomId?: unknown } | null = {}) {
  const entry: LogEntry = { id: randomUUID(), t: Date.now(), agentId, icon, text, level };
  if (typeof extra?.roomId === 'string' && extra.roomId) entry.roomId = extra.roomId;
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.shift();
  broadcast({ type: 'log', entry });
}

function snapshot() {
  return {
    type: 'snapshot',
    jobPresets: Object.keys(JOB_PRESETS),
    jobs: savedJobs,
    limits: { jobName: JOB_NAME_MAX, jobPrompt: JOB_PROMPT_MAX, roomName: ROOM_NAME_MAX, roomRules: ROOM_RULES_MAX, roomTemplates: ROOM_TEMPLATES_MAX, effectiveTotal: EFFECTIVE_TOTAL_MAX, bundles: BUNDLES_MAX, roomBundles: ROOM_BUNDLES_MAX, roomAgents: ROOM_AGENTS_MAX, lockRules: LOCK_RULES_MAX, lockRule: LOCK_RULE_MAX },
    agents: [...agents.values()].map(publicAgent),
    rooms: rooms.list(),
    office: rooms.office(),
    roomTemplates: rooms.templates(),
    bundles: rooms.bundles(),
    mapLayout: rooms.layout(),
    officePos: rooms.officePos(),
    logs,
    doneTasks,
    defaultCwd: DEFAULT_CWD,
    pack: activePack ? { id: activePack.id, version: activePack.version } : null,
    features: { boards: BOARDS_ENABLED },
    ...(boardsMod && { boards: boardsMod.publicList(), quests: questStore!.publicList(), boardSettings: boardSettingsNow() }),
  };
}

// ───────────────────────── PTY 관리 ─────────────────────────
function hookSettings() {
  const node = (file: string) => `"${process.execPath}" "${join(DIST, 'hooks', file)}"`;
  // 상태줄 입력의 컨텍스트 사용률을 받아 영웅 HP 바로 보여 준다 (hooks/statusline.js → POST /status)
  return { ...buildHookSettings(node('emit.js')), statusLine: { type: 'command', command: node('statusline.js'), padding: 0 } };
}

// 컨텍스트 사용률(%) → HP. 값이 그대로면 다시 보내지 않는다 (상태줄은 자주 갱신된다)
function onStatus(a: Agent, st: External) {
  if (st.session_id && a.sessionId && st.session_id !== a.sessionId) return; // 다른 세션의 늦은 보고
  const used = typeof st.used_percentage === 'number' && Number.isFinite(st.used_percentage) ? Math.min(100, Math.max(0, Math.round(st.used_percentage))) : null;
  if (used == null) return; // 첫 응답 전·정리 직후에는 값이 없다 → 마지막 값 유지 (정리·초기화 hook이 따로 맞춘다)
  const size = Number.isFinite(st.context_window_size) ? st.context_window_size : a.context?.size ?? null;
  if (a.context?.used === used && a.context?.size === size) return;
  a.context = { used, size };
  push(a);
}

// fresh: 기록이 있어도 이어 가지 않고 새 대화(새 세션 ID)로 출근한다 (1.5 "새 대화로 출근", 퇴근 중일 때만 — 확인은 부르는 쪽)
function summon(a: Agent, { fresh = false } = {}) {
  if (runtime.get(a.id)?.pty) return;
  delete a.offlineReason; // 퇴근 원인(crash·idle, dev6 memberOffline 문구)은 다시 출근하면 지운다
  if (!existsSync(a.cwd)) {
    log(a.id, '⚠️', m('log.noCwd', { name: a.name, cwd: a.cwd }), 'error');
    return;
  }
  const prev = { hasHistory: a.hasHistory, sessionId: a.sessionId, recordedPrompt: a.recordedPrompt, injected: a.injected, promptInjected: a.promptInjected, officeInjected: a.officeInjected };
  if (fresh) a.hasHistory = false;
  // 대화 기록이 아직 없으면 새 세션 ID로 시작 (빈 세션은 resume할 수 없음)
  if (!a.hasHistory) a.sessionId = randomUUID();
  injector.restore(a); // 같은 대화면 확인된 방 규칙·지시 변경·사무소 규칙 주입을 되살린다(새 대화면 null)

  // 직업 지시는 지금 서버 언어로 넣는다 (에이전트가 답하는 언어도 대체로 이를 따른다)
  // 방 잠금은 --settings permissions.deny로 → Claude Code가 직접 막는다(설정 겹). 잠금이 없으면 인자 바이트 동일(S1)
  const locks = locksOf(a, rooms);
  const args = summonArgs(a, { settings: hookSettings(), t, locks });
  // 이 PTY의 실행 인자. 기록 없이 출근하면 이 값이 새 대화에 기록된다(resume이면 기록값 유지, compact·clear 때 다시 씀)
  const launch = launchOf(a, t);
  a.recordedPrompt = recordOnLaunch(a, launch);

  const env: NodeJS.ProcessEnv = { ...process.env, JIMUSHO_AGENT_ID: a.id, JIMUSHO_PORT: String(PORT), JIMUSHO_TOKEN: HOOK_TOKEN, JIMUSHO_LANG: getLang(), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  // 이 서버를 Claude Code 안에서 띄운 경우, 부모 세션 정보(CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_CHILD_SESSION 등)가
  // 상속되면 에이전트가 '자식 세션'으로 취급되어 대화 기록이 저장되지 않는다 → 독립 세션이 되도록 모두 제거
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT' || k.startsWith('CLAUDE_CODE_')) delete env[k];
  }

  let p: IPty;
  try {
    p = pty.spawn(CLAUDE_BIN, args, { name: 'xterm-256color', cols: 120, rows: 34, cwd: a.cwd, env });
  } catch (e) {
    log(a.id, '💥', m('log.summonFail', { name: a.name, error: (e as Error).message }), 'error');
    if (fresh) Object.assign(a, prev); // 새 대화를 띄우지 못했으면 예전 대화를 잃지 않게 되돌린다
    return;
  }

  const rt: AgentRuntime = { pty: p, screen: createScreenMirror(120, 34), launch, launchLocks: locks, buffer: '', bootTimer: null, settleTimer: null, startTimer: null, progressSeq: 0, dialogHookSeen: false, dismissed: false };
  runtime.set(a.id, rt);
  a.status = 'booting';
  a.action = null;
  a.waitingMessage = null;
  persist(a);
  push(a);
  // 따를 방 규칙이 있으면 "📏 '블로그팀' 규칙(v2)과 함께 출근" (실제 주입은 SessionStart가 한다)
  const arrival = arrivalLog(a, effectiveFor(a), { fresh });
  log(a.id, arrival.icon, m(arrival.key, arrival.params));
  // "🔒 잠금 N개와 함께 출근" — N은 화면 기준(프리셋 수 + 직접 쓴 규칙 수). 잠금 없으면 줄 없음
  const lockLog = locks.length ? locksArrivalLog(a, rooms.get(roomIdOf(a, rooms))?.locks) : null;
  if (lockLog) log(a.id, lockLog.icon, m(lockLog.key, lockLog.params));
  cue(a, 'app.summon');

  p.onData((d: string) => {
    rt.buffer += d;
    if (rt.buffer.length > MAX_BUFFER) rt.buffer = rt.buffer.slice(-MAX_BUFFER);
    // 방송은 화면 사본에 반영된 뒤에: attach의 snapshot보다 먼저 보낸 출력은 사본에 들어 있고, 뒤 출력은 사본 뒤에 간다
    rt.screen.write(d, () => broadcast({ type: 'pty', id: a.id, data: d }));
    // 처음 쓰는 폴더의 "폴더 신뢰" 확인: 10초를 기다리지 않고 바로 '신뢰 확인'으로 알린다 (승인 버튼이 신뢰를 고르도록)
    if (a.status === 'booting' && !rt.trustSeen && isTrustPrompt(screenText(rt.buffer))) {
      rt.trustSeen = true;
      clearTimeout(rt.bootTimer ?? undefined);
      setWaiting(a, 'trust', m('wait.trustFolder', { cwd: a.cwd }));
      push(a);
      log(a.id, '🔐', m('log.says', { name: a.name, text: a.waitingMessage }), 'warn');
    }
  });

  p.onExit(({ exitCode }) => {
    clearTimeout(rt.bootTimer ?? undefined);
    clearTimeout(rt.settleTimer ?? undefined);
    clearTimeout(rt.startTimer ?? undefined);
    runtime.delete(a.id);
    try { rt.afterExit?.(); } catch (e) { console.error(e); }
    const hadQuestTask = !!a.currentTask?.questRef;
    if (a.currentTask) finishTask(a, 'interrupted');
    a.subagents = []; a.compacting = false; a.currentCwd = null; a.waitingKind = null;
    a.bgJobs = []; clearTimeout(rt.bgTimer ?? undefined); // 프로세스가 끝나면 백그라운드 작업도 함께 끝난다
    // 해고된 동료: 이미 목록에서 제거됐으므로 다시 broadcast하지 않는다
    if (rt.fired || !alive(a)) return;
    a.status = 'offline';
    a.action = null;
    a.waitingMessage = null;
    push(a);
    cue(a, 'app.offline', rt.dismissed || exitCode === 0 ? 'dismissed' : 'crashed');
    if (rt.dismissed || exitCode === 0) log(a.id, '🌙', m('log.left', { name: a.name }));
    else log(a.id, '💥', m('log.crashed', { name: a.name, code: exitCode }), 'error');
    if (questStore && !rt.dismissed) questExit(a, exitCode, hadQuestTask);
    observeLater(a);
  });

  armBootTimer(a, rt);
}

// SessionStart hook이 오지 않으면 (알아보지 못한 시작 화면 등) 사람 확인이 필요한 상태로 표시
function armBootTimer(a: Agent, rt: AgentRuntime) {
  clearTimeout(rt.bootTimer ?? undefined);
  rt.bootTimer = setTimeout(() => {
    if (a.status === 'booting') {
      setWaiting(a, 'permission', m('wait.bootCheck'));
      push(a);
      log(a.id, '❗', m('log.says', { name: a.name, text: a.waitingMessage }), 'warn');
    }
  }, 10000);
}

// 폴더 신뢰 승인: 기본 선택이 "No, exit"이고 목록이 순환하므로, 화면의 커서가 "Yes"에 올 때까지 한 칸씩 내린 뒤 Enter.
// 커서를 읽지 못하면 엉뚱한 선택지를 고르지 않도록 멈추고 터미널에서 직접 고르게 한다
function acceptTrust(a: Agent, rt: AgentRuntime) {
  const step = (tries: number, waits = 0) => {
    if (runtime.get(a.id) !== rt || a.waitingKind !== 'trust') return;
    const cursor = trustCursor(screenText(rt.buffer));
    if (cursor === 'yes') {
      rt.pty.write('\r');
      trustAnswered(a, rt, true);
      return;
    }
    // 화면이 아직 다 그려지지 않았을 수 있다 → 300ms 간격으로 5번까지 다시 읽는다(dev1)
    if (cursor == null && waits < 5) { setTimeout(() => step(tries, waits + 1), 300); return; }
    if (tries >= 3 || cursor == null) {
      log(a.id, '⚠️', m('log.trustManual', { name: a.name }), 'warn');
      return;
    }
    rt.pty.write('\x1b[B');
    setTimeout(() => step(tries + 1), 300);
  };
  step(0);
}

// 신뢰 화면에 답한 뒤: 신뢰했으면 다시 시작 중으로 돌려 SessionStart를 기다리고, 아니면 Claude Code가 스스로 종료한다(onExit가 퇴근 처리)
function trustAnswered(a: Agent, rt: AgentRuntime, trusted: boolean) {
  a.waitingKind = null; a.waitingMessage = null;
  if (trusted) { a.status = 'booting'; armBootTimer(a, rt); }
  log(a.id, trusted ? '🔓' : '🚪', m(trusted ? 'log.trusted' : 'log.notTrusted', { name: a.name }), trusted ? 'info' : 'warn');
  push(a);
}

// 붙여 넣기 정리 (11.5, AC13c): PTY에 넣는 모든 글이 dev1 sanitizePaste를 거친다(ESC·제어 문자 제거, \r → \n).
// quest: 퀘스트 경로(게시판 묶음·questRef 하위 의뢰)면 줄 머리 /·!도 무력화한다. 개인 의뢰는 기본(슬래시 명령이 그대로 간다)
function writePrompt(a: Member, text: string, { quest = false } = {}): boolean {
  const rt = runtime.get(a.id);
  if (!rt) return false;
  text = sanitizePaste(text, { quest });
  // bracketed paste로 넣어야 여러 줄 지시가 중간에 제출되지 않는다
  rt.pty.write(`\x1b[200~${text}\x1b[201~`);
  setTimeout(() => rt.pty.write('\r'), 150);
  return true;
}

// 의뢰를 넣은 뒤 이 시간 안에 시작 신호(START_HOOKS)가 없으면 턴이 시작되지 않은 것으로 본다
// (/compact·/cost 같은 내장 명령은 모델 턴이 아니어서 UserPromptSubmit·Stop이 오지 않고, "Not enough messages"처럼 곧바로 끝나기도 한다)
const START_TIMEOUT_MS = Number(process.env.JIMUSHO_START_TIMEOUT_MS) || 10000;
const START_HOOKS = new Set(['UserPromptSubmit', 'PreCompact', 'SessionEnd', 'SessionStart', 'PermissionRequest', 'Elicitation']);

// 작업 전 동기화: worktree 동료가 다음 의뢰를 받기 직전에 서버가 통합(git 방) 또는 기준 브랜치의 새 커밋을 그 브랜치에 받아 둔다.
//  에이전트가 직접 git merge하느라 턴을 쓰지 않게 소스에서 처리한다 (worktree.js syncWorktree: 깨끗하고 충돌이 없을 때만 합친다).
//  받았거나 못 받았을 때만 의뢰 끝에 한 줄 알림을 붙인다(파일이 바뀌었으니 다시 읽게 / 못 받은 이유). 슬래시 명령은 건드리지 않는다.
//  충돌이 예상되면 코드는 합치지 않고, 의뢰 전에 에이전트가 직접 merge·충돌 해결·커밋하도록 지시를 붙인다(sync.note.conflict).
//  JIMUSHO_AUTO_SYNC=0이면 끈다
const AUTO_SYNC = process.env.JIMUSHO_AUTO_SYNC !== '0';
function syncBeforeOrder(a: Agent, text: string): string {
  const wt = a.worktree;
  if (!AUTO_SYNC || !wt || text.startsWith('/')) return text;
  if (a.subagents?.length || a.bgJobs?.length) return text; // 백그라운드 작업이 아직 파일을 고치고 있을 수 있다
  try {
    const integ = integrationOf(rooms.get(roomIdOf(a, rooms)));
    const target = (integ.mode === 'git' && integ.branch) || defaultTarget(wt);
    if (!target) return text;
    const res = syncWorktree(wt, target, { message: t('merge.syncMsg', { target, branch: wt.branch, name: a.name }) });
    if (res.ok) {
      if (res.mode === 'upToDate') return text;
      log(a.id, '🔄', m('log.syncMerged', { name: a.name, branch: wt.branch, target, count: res.count, commit: res.commit }), 'info');
      return `${text}\n\n${t('sync.note.merged', { target, branch: wt.branch, count: res.count, commit: res.commit })}`;
    }
    if (res.reason === 'missing' || res.reason === 'sameBranch') return text;
    const detail = res.reason === 'conflict' ? (res.files || []).slice(0, 10).join(', ') : res.reason === 'git' ? String(res.error || '').slice(0, 300) : '';
    log(a.id, '⚠️', m('log.syncSkipped', { name: a.name, branch: wt.branch, target, count: res.count, reason: res.reason }), 'warn');
    const key = res.reason === 'dirty' ? 'sync.note.dirty' : res.reason === 'conflict' ? 'sync.note.conflict' : 'sync.note.git';
    return `${text}\n\n${t(key, { target, branch: wt.branch, count: res.count, detail })}`;
  } catch (e) {
    console.error('[sync]', (e as Error)?.message || e); // 동기화 실패가 의뢰 전달을 막지 않게
    return text;
  }
}

// 랄프 모드(자동 반복 퀘스트 loop.fresh): 차수마다 동료의 첫 하위 의뢰는 새 대화에서 시작한다.
//  쉬는 중에 /clear를 보내고 SessionStart(source clear)가 오면(hasHistory=false) flushQueue가 이어서 넣는다.
//  FRESH_CLEAR_MS 안에 오지 않으면 표시를 지우고 지금 대화로 넣는다(대기열이 멈추지 않게)
const FRESH_CLEAR_MS = Number(process.env.JIMUSHO_FRESH_CLEAR_MS) || 15000;
function startFreshClear(a: Agent, rt: AgentRuntime, item: QueueItem) {
  rt.freshClear = setTimeout(() => {
    rt.freshClear = null;
    if (runtime.get(a.id) !== rt) return;
    const it = a.queue.find((x) => x.id === item.id);
    if (it?.fresh) { delete it.fresh; persist(a); log(a.id, '⚠️', m('log.questFreshTimeout', { name: a.name }), 'warn'); }
    flushQueue(a);
  }, FRESH_CLEAR_MS);
  log(a.id, '🧹', m('log.questFresh', { name: a.name }));
  writePrompt(a, '/clear');
}
// SessionStart(clear): 기다리던 /clear가 끝났다 → 표시를 지워 다음 flushQueue가 바로 넣게 한다(hasHistory에 기대지 않는다)
function freshCleared(a: Agent, rt: AgentRuntime | null | undefined) {
  if (!rt?.freshClear) return;
  clearTimeout(rt.freshClear); rt.freshClear = null;
  const it = a.queue.find((x) => x.fresh);
  if (it) { delete it.fresh; persist(a); }
}

function flushQueue(a: Agent) {
  const rt = agentRt(a.id);
  if (a.status !== 'idle' || !a.queue.length || a.queuePaused || a.compacting || !rt) return;
  // 11.1 #12: 취소 중단 대기(rt.cancelSub)면 보류, questOnly 세션은 첫 퀘스트 항목만 (큐 순서는 그대로, dev6 pickQueueIndex)
  const i = pickQueueIndex(a, rt);
  if (i < 0) return;
  const head = a.queue[i]!;
  if (head.fresh) {
    if (rt.freshClear) return; // /clear 결과를 기다린다
    if (a.hasHistory) { startFreshClear(a, rt, head); return; }
    delete head.fresh; // 이미 빈 대화(새로 출근했거나 /clear가 끝났다)
  }
  const [next] = a.queue.splice(i, 1);
  a.status = 'working';
  a.action = { kind: 'think', icon: '💭', text: m('action.readingOrder') };
  persist(a);
  // 하위 의뢰: 넣기 전에 dispatchedAt을 즉시 저장(11.9). UserPromptSubmit 머리말 연결용으로 기억해 둔다(P3 linkFromPrompt)
  rt.pendingQuestRef = next.questRef ?? null;
  if (next.questRef) questStore?.markDispatched(next.questRef.subId);
  writePrompt(a, syncBeforeOrder(a, next.text), { quest: !!next.questRef });
  push(a);
  clearTimeout(rt.startTimer ?? undefined);
  rt.startTimer = setTimeout(() => {
    rt.startTimer = null;
    if (runtime.get(a.id) !== rt || !alive(a)) return;
    if (a.status !== 'working' || a.currentTask || a.compacting) return;
    // 시작되지 않은 의뢰가 '작업 중'으로 남아 대기열을 막지 않게 대기로 돌린다
    a.status = 'idle'; a.action = null; a.monster = null;
    const slash = next.text.startsWith('/');
    log(a.id, '⚠️', m(slash ? 'log.commandNoTurn' : 'log.notStarted', { name: a.name, text: clip(questBody(next.text), 40) }), 'warn');
    // 슬래시 명령은 터미널에서 처리가 끝난 것이므로 다음 의뢰로 넘어간다. 일반 의뢰는 무슨 일인지 사람이 확인한 뒤 재개한다
    // 하위 의뢰는 failed(notStarted)로 게시판에 돌려보내고(E4, AC5-11) 대기열은 멈추지 않는다
    if (next.questRef) { rt.pendingQuestRef = null; if (rt.cancelSub && !rt.cancelSub.taskId) rt.cancelSub = null; observeLater(a, { notStarted: { subId: next.questRef.subId } }); }
    else if (!slash) pauseQueue(a, m('pause.notStarted'));
    push(a);
    flushQueue(a);
  }, START_TIMEOUT_MS);
}

function finishTask(a: Member, result: TaskResult, { error = null }: { error?: string | null } = {}) {
  const t = a.currentTask;
  if (!t) return;
  // 하위 의뢰 종결 투영(11.6): 이 hook 처리가 다 끝난 뒤(microtask) dev6 observe에 넘긴다.
  // endInterrupted의 취소 일치처럼 같은 처리 안에서 먼저 subTerminal(cancelled)을 하면 observe는 그 sub를 건드리지 않는다(dev6 지적 1)
  if (!isBoard(a) && (t.questRef || agentRt(a.id)?.pendingQuestRef)) {
    observeLater(a, { finished: { taskId: t.id, result, error, summary: t.summary, files: t.files, held: !!t.held, questRef: t.questRef ?? null } });
  }
  const rt0 = agentRt(a.id);
  if (rt0) { clearTimeout(rt0.summonTimer ?? undefined); rt0.summonTimer = null; }
  // 게시판 턴은 과업이 아니다: 결과 검토·tasks.json·doneTasks 방송에 넣지 않는다 (11.1 #4)
  if (isBoard(a)) { a.currentTask = null; return; }
  const { held, ...rest } = t;
  const done: DoneTask = { ...rest, cwd: a.cwd, agentId: a.id, endedAt: Date.now(), result };
  // 실패 코드(StopFailure ev.error 원문)를 남긴다 — 재시작 대조(11.9)가 rate_limit 등 attempt 제외 코드를 알아보게(dev6)
  if (result === 'failed' && error) done.failCode = error;
  // 다시 연 과업(reopenLastTask)이면 같은 id 항목을 최신 결과로 바꾼다 → 결과 검토에는 한 건만
  const prev = doneTasks.findIndex((x) => x.id === done.id);
  if (prev >= 0) doneTasks.splice(prev, 1);
  doneTasks.unshift(done);
  if (doneTasks.length > 30) doneTasks.pop();
  a.currentTask = null;
  const rt = agentRt(a.id);
  if (rt) rt.lastTaskId = done.id; // 같은 출근 동안 백그라운드 완료 알림이 오면 이 과업을 다시 연다
  saveTasks();
  broadcast({ type: 'doneTasks', doneTasks });
}

// ───── 소환수(백그라운드 서브에이전트)가 남은 채 메인 턴이 끝났을 때: 과업을 닫지 않고 붙잡아 둔다 ─────
// 실제 hook 순서(claude 2.1.329): PreToolUse Agent(run_in_background) → SubagentStart → Stop(메인 턴 끝, 서브는 계속)
//   → 서브의 PreToolUse/PostToolUse(agent_id 있음) → SubagentStop → UserPromptSubmit <task-notification>(task-id = agent_id) → Stop
// 붙잡힌 과업(currentTask.held)은 작업 중으로 보이고, 서브의 도구 사용이 그대로 전투로 반영된다.
// 완료 알림 턴의 Stop에서 남은 소환수가 없으면 그때 최종 결과로 끝난다.
// 안전장치: 마지막 소환수가 끝났는데 SUMMON_GRACE_MS 안에 완료 알림 턴이 시작되지 않으면 지금까지의 결과로 끝낸다.
const SUMMON_GRACE_MS = Number(process.env.JIMUSHO_SUMMON_GRACE_MS) || 30000;

// 붙잡는 대상은 run_in_background로 띄운 소환수만이다 (qa F-1). 포그라운드 소환수는 메인 턴 안에서 끝나므로
// Stop 때 남아 있으면 SubagentStop을 놓친 것 → 정리한다. 어떻게 띄웠는지 모르는 소환수(재개·팀원·내부 에이전트, bg=null)는
// 그대로 두되 과업을 붙잡지 않는다.
const bgSummons = (a: Agent) => (a.subagents || []).filter((s) => s.bg === true).length;
// 소환 대기 기록 rt.spawnModes: [{ toolUseId, bg }]. 메인 에이전트의 Agent/Task 호출마다 하나, 이어지는 새 SubagentStart가 앞에서부터 가져간다.
// 소환되지 않은 호출(거절·실패·중단)의 값이 다음 소환에 붙지 않도록 실패하면 그 호출을 빼고, 턴 경계에서는 비운다 (qa F-2)
const isSpawnTool = (ev: External) => !ev.agent_id && (ev.tool_name === 'Agent' || ev.tool_name === 'Task');
function dropSpawn(rt: AgentRuntime | undefined, toolUseId: string | null | undefined) {
  if (!rt?.spawnModes?.length) return;
  // tool_use_id가 있으면 그 호출만 뺀다(이미 빠졌으면 아무것도 안 함: 거절 hook이 둘 와도 한 번만). 없으면 마지막 호출을 뺀다
  const i = toolUseId ? rt.spawnModes.findIndex((x) => x.toolUseId === toolUseId) : rt.spawnModes.length - 1;
  if (i >= 0) rt.spawnModes.splice(i, 1);
}
const clearSpawns = (rt: AgentRuntime | undefined) => { if (rt) { rt.spawnModes = []; rt.spawnedBy = null; } };
// 소환 호출의 결과가 비동기 실행(isAsync·async_launched)이면 백그라운드 소환수다. claude 2.1.329부터 Agent는 run_in_background 없이도
// 기본값으로 백그라운드에서 돌 수 있어 입력만으로는 알 수 없다 → 결과로 바로잡는다 (Stop 때 포그라운드로 보고 지우지 않게)
// 포그라운드 소환수의 PostToolUse는 서브가 끝난 뒤 오고 결과도 비동기가 아니므로 영향이 없다
const isAsyncSpawn = (res: unknown): res is External => !!res && typeof res === 'object' && ((res as External).isAsync === true || (res as External).status === 'async_launched');
function markAsyncSpawn(a: Agent, rt: AgentRuntime | undefined, ev: External) {
  const res = ev.tool_response;
  if (!isAsyncSpawn(res)) return;
  const toolUseId = ev.tool_use_id || null;
  const subId = (typeof res.agentId === 'string' && res.agentId) || (toolUseId && rt?.spawnedBy?.get(toolUseId)) || null;
  const sub = subId ? (a.subagents || []).find((s) => s.id === subId) : null;
  if (sub) { sub.bg = true; return; }
  // SubagentStart가 아직 오지 않았으면 대기 기록 쪽을 고쳐 둔다
  const wait = toolUseId ? rt?.spawnModes?.find((x) => x.toolUseId === toolUseId) : null;
  if (wait) wait.bg = true;
}

function holdForSummons(a: Agent, ev: External) {
  const t = a.currentTask!; // 부르는 쪽(Stop)이 과업이 있을 때만 부른다
  t.summary = typeof ev.last_assistant_message === 'string' ? ev.last_assistant_message.slice(0, 12000) : t.summary;
  t.held = true;
  a.status = 'working';
  a.waitingKind = null; a.waitingMessage = null; a.compacting = false;
  a.action = { kind: 'think', icon: '🧚', text: m('action.waitingSummons', { count: bgSummons(a) }) };
  log(a.id, '🧚', m('log.waitingSummons', { name: a.name, count: bgSummons(a) }));
}

function armSummonGrace(a: Agent) {
  const rt = agentRt(a.id);
  if (!rt || !a.currentTask?.held || bgSummons(a)) return;
  clearTimeout(rt.summonTimer ?? undefined);
  const id = a.currentTask.id;
  rt.summonTimer = setTimeout(() => {
    rt.summonTimer = null;
    if (runtime.get(a.id) !== rt || !alive(a)) return;
    if (a.currentTask?.id !== id || !a.currentTask.held || bgSummons(a)) return;
    a.status = 'idle'; a.action = null; a.monster = null;
    log(a.id, '🧚', m('log.summonsLost', { name: a.name }), 'warn');
    finishTask(a, 'review');
    persist(a);
    push(a);
    cue(a, 'Stop', 'review', {});
    flushQueue(a);
  }, SUMMON_GRACE_MS);
}

// <task-notification>의 task-id (백그라운드 서브에이전트면 agent_id와 같다)
const notifiedTaskId = (prompt: unknown): string | null => (typeof prompt === 'string' ? prompt.match(/^\s*<task-notification>[\s\S]*?<task-id>([^<]+)<\/task-id>/)?.[1]?.trim() : null) || null;

// 사람 입력 없이 다시 시작된 턴: 백그라운드 셸·Monitor가 끝나면 claude가 스스로 턴을 다시 여는데, 이때 UserPromptSubmit이
//  오지 않을 수 있다(알림이 사용자 입력이 아니라서). 그러면 도구 hook만 오고 과업이 없어 대기 상태·몬스터 없음으로 보인다.
//  Stop 뒤 SILENT_RESUME_MS가 지나 도구 hook이 오면 새 턴으로 보고 마지막 과업을 다시 연다(UserPromptSubmit 알림 경로와 같은 처리).
//  그보다 빨리 온 것은 끝난 턴의 늦은 hook으로 보고 지금처럼 무시한다
const SILENT_RESUME_MS = Number(process.env.JIMUSHO_SILENT_RESUME_MS) || 1500;
function resumeSilentTurn(a: Agent, rt: AgentRuntime | undefined): boolean {
  if (a.currentTask || !rt || isBoard(a) || a.status !== 'idle') return false;
  if (rt.lastStopAt == null || Date.now() - rt.lastStopAt < SILENT_RESUME_MS) return false;
  if (!reopenLastTask(a, rt)) return false;
  rt.lastStopAt = undefined; // 이번 턴의 Stop까지 다시 열지 않는다
  a.monster = jobMonster(a.job, activePack);
  a.status = 'working';
  a.waitingKind = null; a.waitingMessage = null;
  log(a.id, '⚙️', m('log.silentResume', { name: a.name }));
  return true;
}

// 백그라운드 서브에이전트 완료 알림처럼 사람 의뢰가 아닌 메시지로 턴이 다시 시작될 때:
// 이번 출근에 이 동료가 마지막으로 끝낸 과업을 같은 id로 다시 연다(새 과업·로그·XP 없음).
// 요약은 다음 Stop의 최신 결과로 바뀌고, 도구 수·파일은 이어서 쌓인다. 결과 검토 항목은 끝날 때까지 그대로 둔다

function reopenLastTask(a: Agent, rt: AgentRuntime | undefined): boolean {
  const id = rt?.lastTaskId;
  const prev = id ? doneTasks.find((x) => x.id === id && x.agentId === a.id) : null;
  if (!prev) return false;
  const { cwd, agentId, endedAt, result, confirmedAt, failReason, ...task } = prev;
  a.currentTask = { ...task, files: [...(task.files || [])], subtasks: [...(task.subtasks || [])], tools: task.tools || 0 };
  return true;
}

// ───── 백그라운드 작업(셸·Monitor): 과업은 붙잡지 않고 "백그라운드 N개" 표시만 한다 (server/bg-jobs.js) ─────
// 목록을 바꾸고, 제한 시간이 있는 작업(Monitor)은 가장 이른 만료 때 다시 정리해 화면에 알린다
function setBgJobs(a: Agent, rt: AgentRuntime | undefined, jobs: BgJob[]) {
  a.bgJobs = jobs;
  if (!rt) return;
  clearTimeout(rt.bgTimer ?? undefined); rt.bgTimer = null;
  const next = Math.min(...jobs.map((j) => j.expiresAt || Infinity));
  if (next === Infinity) return;
  rt.bgTimer = setTimeout(() => {
    rt.bgTimer = null;
    if (runtime.get(a.id) !== rt || !alive(a)) return;
    const before = a.bgJobs;
    setBgJobs(a, rt, withoutJobs(before, []));
    if (a.bgJobs !== before) push(a);
  }, Math.max(0, next - Date.now()) + 50);
}
// 끝난 작업을 목록에서 빼고 로그를 남긴다
function endBgJobs(a: Agent, rt: AgentRuntime | undefined, ids: string[]) {
  const before = a.bgJobs || [];
  const left = withoutJobs(before, ids);
  if (left === before) return;
  for (const j of before) if (ids.includes(j.id)) log(a.id, '⚙️', m('log.bgDone', { name: a.name, label: j.label }));
  setBgJobs(a, rt, left);
}

// ───────────────────────── hook 처리 ─────────────────────────
// 실패 이유 (i18n 키 stopFail.<error>). 모르는 오류 코드는 그대로 보여 준다
const STOP_FAILURES = ['rate_limit', 'overloaded', 'authentication_failed', 'oauth_org_not_allowed', 'billing_error',
  'invalid_request', 'model_not_found', 'server_error', 'max_output_tokens', 'unknown'];

// 사람 확인 대기 상태로 바꾸거나 푼다. 풀 때는 과업이 있으면 작업 중, 없으면 대기로 돌아간다
function setWaiting(a: Agent, kind: string, message: Text) {
  a.status = 'waiting';
  a.waitingKind = kind;
  a.waitingMessage = message;
}
function clearWaiting(a: Agent) {
  if (a.status === 'waiting') a.status = a.currentTask ? 'working' : 'idle';
  a.waitingKind = null;
  a.waitingMessage = null;
}

// 대기열에 남은 과업이 있을 때만 일시정지한다 (빈 대기열에 걸린 정지 표시가 다음 의뢰를 막지 않게)
// reason: 메시지 객체 (저장되므로 화면이 그때그때 번역한다)
function pauseQueue(a: Member, reason: Text) {
  if (isBoard(a) || !a.queue.length) return; // 게시판은 큐가 없다 — outbox가 재시도한다 (11.1 #8, 11.4)
  a.queuePaused = { reason, at: Date.now() };
  persist(a);
  log(a.id, '⏸️', m('log.queuePaused', { name: a.name, count: a.queue.length, reason }), 'warn');
}

// 사람이 멈췄거나(Esc·중단 버튼·거절) 턴이 hook 없이 끝났을 때 과업을 중단으로 정리한다
function endInterrupted(a: Agent, icon: string, text: Text) {
  const rt = agentRt(a.id);
  // 11.7: 퀘스트 취소로 보낸 Esc인가 — 지금 과업이 취소 대상일 때만(currentTask.id === taskId). finishTask 전에 본다
  const c = cancelMatch(a, rt);
  if (rt) rt.cancelSub = null;
  finishTask(a, 'interrupted');
  clearSpawns(rt);
  a.status = 'idle'; a.action = null; a.monster = null;
  a.waitingKind = null; a.waitingMessage = null;
  a.subagents = []; a.compacting = false;
  log(a.id, icon, text, 'warn');
  if (c?.match) {
    // 일치: 대기열을 멈추지 않고 그 하위 의뢰를 cancelled(quest)로 → 다음 의뢰로 (hook 처리를 마친 뒤)
    runQuest(questStore?.subTerminal(c.subId, { status: 'cancelled', cancelReason: 'quest' }));
    setImmediate(() => { if (alive(a)) flushQueue(a); });
    return;
  }
  pauseQueue(a, m('pause.interrupted'));
}

// 실행이 계속되고 있다는 증거가 되는 hook (도구 결과 hook은 Esc 직후 늦게 올 수 있어 제외)
const PROGRESS_HOOKS = new Set(['UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Elicitation', 'SubagentStart', 'PreCompact']);

// Esc를 보낸 뒤 Stop hook이 오지 않을 수 있어 잠시 뒤 직접 정리한다 (그 사이 Stop 등이 오면 상태가 이미 바뀌어 건너뜀)
// cancelOnProgress: 거절·건너뛰기는 턴이 이어질 수도 있으므로, 그 사이 진행 hook이 오면 정리하지 않는다
function settleAfterEsc(a: Agent, icon: string, text: Text, cancelOnProgress = false) {
  const rt = agentRt(a.id);
  if (!rt) return;
  clearTimeout(rt.settleTimer ?? undefined);
  const seq = rt.progressSeq;
  rt.settleTimer = setTimeout(() => {
    if (runtime.get(a.id) !== rt || !alive(a)) return;
    if (cancelOnProgress && rt.progressSeq !== seq) return;
    if (a.status === 'working' || a.status === 'waiting') {
      endInterrupted(a, icon, text);
      push(a);
      cue(a, 'app.interrupt'); // hook 없이 멈춘 경우에도 중단 연출을 재생한다 (hook으로 오면 PostToolUseFailure interrupt)
    }
  }, 1200);
}

const SESSION_END_REASONS = ['clear', 'resume', 'logout', 'prompt_input_exit', 'other'];

function onHook(a: Agent, ev: External) {
  const name: string = ev.hook_event_name;
  const rt = agentRt(a.id);
  if (rt && PROGRESS_HOOKS.has(name)) {
    rt.progressSeq++;
    // 11.7: 취소 Esc 뒤에도 진행 hook이 오면(승인 대기 거절 뒤 계속 등) 한 번 더 보낸다. 최대 2회
    if (rt.cancelSub && rt.cancelSub.escs < 2 && a.currentTask?.id === rt.cancelSub.taskId) { rt.cancelSub.escs++; rt.pty.write('\x1b'); }
  }
  if (rt && START_HOOKS.has(name)) { clearTimeout(rt.startTimer ?? undefined); rt.startTimer = null; }
  if (PASSIVE_HOOKS.includes(name)) {
    // 받기만 하는 이벤트: 상태·로그는 그대로 두고 연출 신호만 보낸다
    cue(a, name, ev.trigger || ev.source || null, ev.tool_name ? { tool: ev.tool_name } : {});
    return;
  }
  const prevMonster = a.monster;
  let variant: string | null = null;
  switch (name) {
    case 'SessionStart': {
      variant = ev.source || null;
      if (rt) clearTimeout(rt.bootTimer ?? undefined);
      if (ev.source === 'clear' && !isBoard(a)) freshCleared(a as Agent, agentRt(a.id)); // 랄프 모드 /clear 완료 → 아래 flushQueue가 의뢰를 넣는다
      // /clear·/resume·fork는 새 session_id로 이어진다 → 다음 출근 때 옛 대화를 resume하지 않도록 따라간다
      if (typeof ev.session_id === 'string' && ev.session_id && ev.session_id !== a.sessionId) {
        a.sessionId = ev.session_id;
        if (ev.source === 'clear') a.hasHistory = false; // 빈 세션은 resume할 수 없으므로 첫 과업 전까지 기록 없음으로 둔다
        persist(a);
      }
      // compact·clear 뒤에는 시스템 프롬프트가 이 PTY의 실행 인자로 다시 기록된다 (recorded-prompt.js의 알려진 한계 참고)
      if (ev.source === 'compact' || ev.source === 'clear') {
        a.recordedPrompt = recordOnSessionStart(a.recordedPrompt, { source: ev.source, sessionId: a.sessionId, launch: rt?.launch });
        persist(a);
      }
      // 압축이 끝나 새 세션으로 이어졌다 → PostCompact를 놓쳤어도 '정리 중'에 갇히지 않게 여기서도 푼다
      //  (갇히면 시전 포즈가 남고 flushQueue가 막힌다). 과업 없이 넣은 /compact였으면 PostCompact처럼 대기로 돌린다
      if (ev.source === 'compact' && a.compacting) {
        a.compacting = false;
        a.action = a.currentTask ? { kind: 'think', icon: '💭', text: m('action.afterCompact') } : null;
        if (!a.currentTask && a.status === 'working') { a.status = 'idle'; a.monster = null; }
      }
      if (a.status === 'booting' || (a.status === 'waiting' && !a.currentTask)) a.status = 'idle';
      if (!a.currentTask) { a.waitingKind = null; a.waitingMessage = null; }
      // 새 대화는 컨텍스트가 비어 있다 (이어서 하는 대화는 상태줄이 첫 응답 뒤 알려 준다)
      if (ev.source === 'clear' || (ev.source === 'startup' && !a.hasHistory)) a.context = { used: 0, size: a.context?.size ?? null };
      if (ev.source !== 'compact') {
        log(a.id, '☀️', m(({ resume: 'log.readyResume', clear: 'log.readyClear', fork: 'log.readyFork' } as Record<string, string>)[ev.source] || 'log.ready', { name: a.name }));
      }
      break;
    }
    case 'UserPromptSubmit': {
      // 시스템 메시지(서브에이전트 완료 알림 등)는 과업으로 세지 않는다: 지금 과업을 유지하고 새 과업·로그를 만들지 않는다
      // 다른 세션(PM 등)이 보낸 메시지는 새로 맡긴 일이므로 사람 의뢰와 같이 새 과업이 된다 (과업 이름은 태그를 벗긴 본문)
      // D-P5·D-P5b: 긴 붙여 넣기(줄바꿈 3개 이상 또는 801자 이상)는 claude가 <pasted_content …>로 감싸 보낸다 → 한 겹 벗긴 본문으로 판단한다
      const prompt = stripPasteWrapper(ev.prompt);
      const human = !isSystemPrompt(prompt);
      clearSpawns(rt); // 새 턴: 앞 턴에서 소환되지 않은 호출 기록은 버린다 (Stop 없이 끝난 턴 대비)
      const text = questBody(peerTaskText(prompt) ?? prompt);
      if (human) {
        // 소환수를 기다리며 붙잡아 둔 과업은 메인 턴이 이미 끝났으므로 지금까지의 결과로 검토에 올린다(교체가 아님)
        if (a.currentTask) finishTask(a, a.currentTask.held ? 'review' : 'replaced');
        a.currentTask = { id: randomUUID(), text, startedAt: Date.now(), tools: 0, files: [], summary: '', subtasks: [] };
        linkQuestTask(a, rt, ev.prompt);
        a.monster = jobMonster(a.job, activePack); // 새 과업: 첫 도구 사용 전까지는 직업 기본 몬스터
      } else {
        // 완료 알림이 왔다 = 그 서브에이전트는 끝났다 (SubagentStop을 놓쳤어도 소환수 목록에서 뺀다)
        const doneId = notifiedTaskId(prompt);
        if (doneId && a.subagents?.some((s) => s.id === doneId)) a.subagents = a.subagents.filter((s) => s.id !== doneId);
        endBgJobs(a, rt, endedTaskIds(prompt)); // 끝난 백그라운드 셸·Monitor (Monitor의 중간 이벤트 알림은 <status>가 없어 그대로 둔다)
        if (a.currentTask) delete a.currentTask.held; // 턴이 다시 시작됐다. 이번 Stop에서 남은 소환수가 없으면 끝난다
        if (rt) { clearTimeout(rt.summonTimer ?? undefined); rt.summonTimer = null; }
        // 과업 도중이면 그대로 잇고, 쉬는 중이면 이번 출근의 마지막 과업을 다시 연다(없으면 과업 없이 처리)
        if (!a.currentTask) reopenLastTask(a, rt);
        if (!a.monster) a.monster = jobMonster(a.job, activePack);
      }
      a.status = 'working';
      a.waitingKind = null;
      a.waitingMessage = null;
      a.action = { kind: 'think', icon: '💭', text: m('action.planning') };
      if (rt) rt.dialogHookSeen = false;
      if (!a.hasHistory) { a.hasHistory = true; persist(a); }
      if (human && !isBoard(a)) {
        // 하위 의뢰면 머리말(nonce 포함)을 보이지 않고 퀘스트 이름으로 (D-U11)
        const hdr = QUEST_HEADER_RE.exec(prompt);
        const quest = (hdr ? questStore?.get(hdr[1]) : null) as External | null | undefined;
        if (hdr) log(a.id, '📜', m('qb.board.subReceived', { name: a.name, quest: quest?.title || clip(questBody(quest?.text ?? ''), 30), prompt: clip(text.split('\n')[0], 50) }), 'info', quest ? { roomId: quest.roomId } : {});
        else log(a.id, '📮', m('log.taskReceived', { name: a.name, prompt: clip(text, 50) }));
      }
      break;
    }
    case 'PreToolUse': {
      // 메인 에이전트가 소환수를 띄울 때 백그라운드인지 기억해 두었다가 이어지는 SubagentStart에 붙인다 (qa F-1)
      if (rt && isSpawnTool(ev)) (rt.spawnModes ||= []).push({ toolUseId: ev.tool_use_id || null, bg: ev.tool_input?.run_in_background === true });
      // 종료 뒤 늦게 도착한 이벤트로 완료된 과업을 다시 시작하지 않는다. 단, Stop 뒤 시간이 지나 온 것은 사람 입력 없이 다시 시작된 턴이다
      if (!a.currentTask) resumeSilentTurn(a, rt);
      if (!a.currentTask) return;
      const d = describeTool(ev.tool_name, ev.tool_input);
      variant = d.kind;
      if (d.monster) a.monster = d.monster; // 생각·위임처럼 몬스터가 없는 행동은 직전 몬스터 유지
      a.action = d;
      if (rt) rt.dialogHookSeen = false;
      if (d.kind === 'ask') {
        // 질문·계획 승인 도구는 실행 중이 아니라 사람의 답을 기다리는 중 → 공격 대신 확인 대기로 표시
        setWaiting(a, d.waitingKind as string, d.waitingMessage as string);
      } else {
        a.status = 'working';
        a.waitingKind = null;
        a.waitingMessage = null;
      }
      a.currentTask.tools++;
      const input = ev.tool_input || {};
      const file = input.file_path || input.notebook_path;
      if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(ev.tool_name) && typeof file === 'string') {
        // 상대 경로는 에이전트의 현재 위치(cd 이후일 수 있음) 기준. 다운로드는 작업 폴더 안의 파일만 허용한다
        const absolute = resolve(typeof ev.cwd === 'string' ? ev.cwd : a.cwd, file);
        const relative = absolute.startsWith(a.cwd + sep) ? absolute.slice(a.cwd.length + 1).split(sep).join('/') : null;
        if (relative && !a.currentTask.files.includes(relative)) a.currentTask.files.push(relative);
      }
      log(a.id, d.icon, m('log.says', { name: a.name, text: d.text }));
      break;
    }
    case 'PostToolUse': {
      if (isSpawnTool(ev)) markAsyncSpawn(a, rt, ev);
      // 백그라운드로 남은 셸·Monitor를 기억한다 (실행 중 Ctrl+B로 넘긴 셸도 결과에 backgroundTaskId가 온다)
      const job = bgJobFrom(ev);
      if (job && !(a.bgJobs || []).some((j) => j.id === job.id)) {
        setBgJobs(a, rt, [...(a.bgJobs || []), job]);
        log(a.id, '⚙️', m('log.bgStarted', { name: a.name, label: job.label }));
      }
      const stopped = stoppedJobId(ev);
      if (stopped) endBgJobs(a, rt, [stopped]);
      if (!a.currentTask) { if (job || stopped) push(a); return; }
      a.status = 'working';
      a.waitingKind = null;
      a.waitingMessage = null;
      a.action = { kind: 'think', icon: '💭', text: m('action.reviewing') };
      break;
    }
    case 'PostToolUseFailure': {
      if (isSpawnTool(ev)) dropSpawn(rt, ev.tool_use_id); // 거절·실패·중단된 소환 호출은 소환수를 만들지 않는다
      if (!a.currentTask) return;
      variant = ev.is_interrupt ? 'interrupt' : 'fail';
      if (ev.is_interrupt) {
        // 터미널에서 Esc로 중단하면 Stop hook이 오지 않는다 → 여기서 과업을 정리해 '작업 중'에 갇히지 않게 한다
        endInterrupted(a, '✋', m('log.interrupted', { name: a.name }));
        break;
      }
      const d = describeTool(ev.tool_name, ev.tool_input);
      const askKind = d.kind === 'ask' ? d.waitingKind : null;
      a.status = 'working';
      a.waitingKind = null;
      a.waitingMessage = null;
      if (askKind) {
        // 질문 건너뛰기·계획 반려는 도구 실패가 아니라 사람의 선택이다
        variant = 'skip';
        const text = m(askKind === 'plan' ? 'action.planRejected' : 'action.questionSkipped');
        a.action = { kind: 'skip', icon: '⏭️', text };
        log(a.id, '⏭️', m('log.says', { name: a.name, text }));
        break;
      }
      a.currentTask.failures = (a.currentTask.failures || 0) + 1;
      a.action = { kind: 'fail', icon: '💢', text: m('action.failed', { error: ev.error ? short(ev.error, 50) : d.text }) };
      log(a.id, '💢', m('log.toolFailed', { name: a.name, text: d.text, error: clip(ev.error, 60) }), 'warn');
      break;
    }
    case 'PermissionRequest': {
      // 권한 대화상자가 뜬 순간. 질문·계획 대기 중에는 그 내용을 덮어쓰지 않는다
      variant = 'permission';
      if (rt) rt.dialogHookSeen = true;
      if (!a.currentTask) resumeSilentTurn(a, rt); // 사람 입력 없이 다시 시작된 턴에서 바로 권한을 묻는 경우
      if (a.status === 'waiting' && (a.waitingKind === 'question' || a.waitingKind === 'plan')) break;
      const detail = permissionDetail(ev.tool_name, ev.tool_input);
      setWaiting(a, 'permission', m('wait.allowRun', { detail }));
      log(a.id, '❗', m('log.needsApproval', { name: a.name, detail: clip(permissionDetail(ev.tool_name, ev.tool_input, Infinity), 80) }), 'warn');
      break;
    }
    case 'PermissionDenied': {
      if (isSpawnTool(ev)) dropSpawn(rt, ev.tool_use_id); // auto 모드가 거절한 소환 호출
      // auto 모드 분류기가 거절한 경우. 대화상자 없이 거절되고 모델은 다른 방법을 찾으며 계속 진행한다
      variant = 'denied';
      if (a.waitingKind === 'permission') clearWaiting(a);
      const detail = permissionDetail(ev.tool_name, ev.tool_input);
      if (a.currentTask) {
        a.status = 'working';
        a.action = { kind: 'fail', icon: '🚫', text: m('action.autoDenied', { detail: short(detail, 40) }) };
      }
      log(a.id, '🚫', m(ev.reason ? 'log.autoDeniedReason' : 'log.autoDenied', { name: a.name, detail: clip(permissionDetail(ev.tool_name, ev.tool_input, Infinity), 60), reason: clip(ev.reason, 60) }), 'warn');
      break;
    }
    case 'Elicitation': {
      // MCP 서버가 사람에게 입력을 요청 → 터미널에서 답할 때까지 확인 대기
      variant = ev.mode || null;
      if (rt) rt.dialogHookSeen = true;
      const server = ev.mcp_server_name ? `${ev.mcp_server_name}: ` : '';
      setWaiting(a, 'elicitation', ev.message ? `${server}${short(ev.message, 200)}` : ev.mcp_server_name ? m('log.says', { name: ev.mcp_server_name, text: m('wait.inputNeeded') }) : m('wait.inputNeeded'));
      log(a.id, '📝', m('log.elicitation', { name: a.name, detail: clip(server + (ev.message || ''), 60) }), 'warn');
      break;
    }
    case 'ElicitationResult': {
      variant = ev.action || null;
      if (a.waitingKind === 'elicitation') clearWaiting(a);
      log(a.id, '📝', m('log.elicitationResult', { name: a.name, result: m(`elicit.${['accept', 'decline', 'cancel'].includes(ev.action) ? ev.action : 'done'}`) }));
      break;
    }
    case 'Notification': {
      const msg = ev.message || '';
      const type = ev.notification_type;
      variant = 'other';
      const isPermission = type ? type === 'permission_prompt' : /permission|approv|허용|권한/i.test(msg);
      if (a.status === 'waiting' && a.waitingKind === 'question') {
        log(a.id, '❓', m('log.says', { name: a.name, text: clip(msg, 60) })); // 질문 대기 중 알림이 질문 내용을 덮어쓰지 않게 한다
      } else if (isPermission) {
        variant = 'permission';
        // PermissionRequest가 이미 구체적인 내용으로 대기 상태를 만들었으면 알림은 무시한다 (늦은 알림이 승인 뒤 대기를 되살리지 않게)
        if (!rt?.dialogHookSeen) {
          setWaiting(a, 'permission', msg);
          log(a.id, '❗', m('log.needsApproval', { name: a.name, detail: clip(msg, 60) }), 'warn');
        }
      } else if (type === 'elicitation_dialog' || type === 'elicitation_url_dialog') {
        variant = 'elicitation';
        if (!rt?.dialogHookSeen) setWaiting(a, 'elicitation', msg || m('wait.elicitation'));
      } else if (type === 'elicitation_complete' || type === 'elicitation_response') {
        variant = 'elicitation';
        if (a.waitingKind === 'elicitation') clearWaiting(a);
      } else if (type === 'idle_prompt' && a.currentTask?.held) {
        // 소환수를 기다리는 동안에는 입력창이 비어 있는 게 정상이다 → 과업을 정리하지 않는다
        variant = 'idle';
      } else if (type === 'idle_prompt') {
        variant = 'idle';
        // 입력창이 한동안 비어 있다는 알림 = 턴이 끝났다. hook 없이 끝난 턴(터미널에서 거절 등)으로 '작업 중'에 갇혔으면 정리한다
        if (a.status === 'working' && a.currentTask) endInterrupted(a, '💤', m('log.stalled', { name: a.name }));
        else {
          // 시작되지 않은 의뢰(내장 명령 등)로 과업 없이 '작업 중'에 남아 있으면 대기로 돌린다
          if (a.status === 'working' && !a.compacting) { a.status = 'idle'; a.action = null; a.monster = null; }
          log(a.id, '💤', m('log.says', { name: a.name, text: clip(msg, 60) }));
        }
      } else {
        log(a.id, '💤', m('log.says', { name: a.name, text: clip(msg, 60) }));
      }
      break;
    }
    case 'PreCompact': {
      variant = ev.trigger || null;
      a.compacting = true;
      a.action = { kind: 'think', icon: '🗂️', text: m(ev.trigger === 'auto' ? 'action.compactingAuto' : 'action.compacting') };
      log(a.id, '🗂️', m('log.says', { name: a.name, text: a.action.text }));
      break;
    }
    case 'PostCompact': {
      variant = ev.trigger || null;
      a.compacting = false;
      if (a.context) a.context = { used: null, size: a.context.size }; // 정리 직후 사용률은 다음 응답 때 상태줄이 다시 알려 준다
      a.action = a.currentTask ? { kind: 'think', icon: '💭', text: m('action.afterCompact') } : null;
      // 의뢰로 넣은 /compact는 턴이 아니어서 Stop이 오지 않는다 → 과업이 없으면 여기서 대기로 돌린다 (뒤에서 대기열을 이어 간다)
      if (!a.currentTask && a.status === 'working') { a.status = 'idle'; a.monster = null; }
      log(a.id, '🗂️', m('log.compacted', { name: a.name }));
      break;
    }
    case 'SubagentStart': {
      variant = ev.agent_type || null;
      a.subagents ||= [];
      // 재개·팀원 메시지마다 다시 올 수 있어 같은 agent_id는 한 번만 센다
      // 다시 온 시작 이벤트는 등장 연출도 다시 틀지 않는다
      if (!ev.agent_id || a.subagents.some((s) => s.id === ev.agent_id)) return;
      const spawn = rt?.spawnModes?.length ? rt.spawnModes.shift() : null;
      if (spawn?.toolUseId) (rt!.spawnedBy ||= new Map()).set(spawn.toolUseId, ev.agent_id); // 결과(PostToolUse)에 agentId가 없을 때 대비
      a.subagents.push({ id: ev.agent_id, type: ev.agent_type || '', bg: spawn ? spawn.bg : null });
      log(a.id, '🧚', m('log.summoned', { name: a.name, suffix: ev.agent_type ? ` (${ev.agent_type})` : '' }));
      break;
    }
    case 'SubagentStop': {
      variant = ev.agent_type || null;
      // 시작을 보지 못한 서브에이전트(앱이 부른 적 없는 내부 에이전트 등)의 종료는 무시한다: 로그·퇴장 연출 없음
      if (!(a.subagents || []).some((s) => s.id === ev.agent_id)) return;
      a.subagents = a.subagents.filter((s) => s.id !== ev.agent_id);
      log(a.id, '🧚', m('log.summonDone', { name: a.name, suffix: ev.agent_type ? ` (${ev.agent_type})` : '' }));
      if (a.currentTask?.held) {
        if (bgSummons(a)) a.action = { kind: 'think', icon: '🧚', text: m('action.waitingSummons', { count: bgSummons(a) }) };
        else { a.action = { kind: 'think', icon: '💭', text: m('action.reviewing') }; armSummonGrace(a); }
      }
      break;
    }
    case 'TaskCreated':
    case 'TaskCompleted': {
      const t = a.currentTask;
      if (!t || !ev.task_id) break;
      t.subtasks ||= [];
      let sub = t.subtasks.find((s) => s.id === ev.task_id);
      if (!sub) { sub = { id: String(ev.task_id), subject: short(ev.task_subject || '', 80), done: false }; t.subtasks.push(sub); }
      if (ev.task_subject) sub.subject = short(ev.task_subject, 80);
      if (name === 'TaskCompleted') {
        sub.done = true;
        log(a.id, '✅', m('log.todoDone', { name: a.name, subject: ev.task_subject ? clip(ev.task_subject, 80) : sub.subject, done: t.subtasks.filter((s) => s.done).length, total: t.subtasks.length }));
      }
      break;
    }
    case 'CwdChanged': {
      a.currentCwd = ev.new_cwd || ev.cwd || null;
      if (a.currentCwd) log(a.id, '📂', m('log.cwdChanged', { name: a.name, cwd: a.currentCwd }));
      break;
    }
    case 'Stop': {
      clearSpawns(rt);
      // 11.7: Esc가 늦어 정상 Stop으로 끝났다 → 취소 플래그만 지운다(그 sub는 11.6 '취소된 퀘스트' 규칙, P3 observe)
      if (rt) rt.cancelSub = null;
      // 턴이 끝났다 → Esc 뒤 정리 타이머는 필요 없다. 남겨 두면 이어서 시작한 다음 의뢰를 1.2초 뒤 '중단'으로 잘못 정리한다
      if (rt) { clearTimeout(rt.settleTimer ?? undefined); rt.settleTimer = null; }
      boardsMod?.resetBackoff(a.id); // 정상 턴 → 동료 크래시 백오프 연속 카운터 초기화(D-Z17)
      // 포그라운드로 띄운 소환수가 아직 남아 있으면 SubagentStop을 놓친 것이다 → 정리 (남겨 두면 다음 과업들이 붙잡힌다)
      if (a.subagents?.some((s) => s.bg === false)) a.subagents = a.subagents.filter((s) => s.bg !== false);
      // 메인 턴은 끝났지만 백그라운드 소환수가 아직 일하는 중 → 과업을 닫지 않고 작업 중으로 둔다
      if (a.currentTask && bgSummons(a)) {
        // 연출 cue는 보내지 않는다: Stop.default가 있는 팩이면 완료 연출이 재생되므로 (qa N-2)
        holdForSummons(a, ev);
        push(a);
        return;
      }
      variant = a.currentTask ? 'review' : 'noTask';
      if (rt && !isBoard(a)) rt.lastStopAt = Date.now();
      // 상태 전환을 먼저 해 둔다 (뒤의 기록·저장이 실패해도 캐릭터가 공격 모션에 갇히지 않게)
      a.status = 'idle';
      a.action = null;
      a.monster = null;
      a.waitingKind = null;
      a.waitingMessage = null;
      a.compacting = false;
      if (a.currentTask) {
        a.currentTask.summary = typeof ev.last_assistant_message === 'string' ? ev.last_assistant_message.slice(0, 12000) : '';
        if (isBoard(a)) logBoardTurn(a as Board, rt?.inflight?.count ?? 0);
        else log(a.id, '📦', m('log.runDone', { name: a.name }), 'success');
        finishTask(a, 'review');
        persist(a);
      }
      // 턴은 끝났지만 백그라운드 작업이 남았다 → 그냥 쉬는 것처럼 보이지 않게 알린다 (끝나면 알림 턴이 끼어든다)
      setBgJobs(a, rt, withoutJobs(a.bgJobs, []));
      if (a.bgJobs.length) log(a.id, '⚙️', m('log.bgLeft', { name: a.name, count: a.bgJobs.length }));
      break;
    }
    case 'StopFailure': {
      // API 오류(사용량 한도·인증 등)로 턴이 끝나면 Stop 대신 이 이벤트만 온다 → 실패로 마무리
      a.status = 'idle';
      a.action = null;
      a.monster = null;
      a.waitingKind = null;
      a.waitingMessage = null;
      a.compacting = false;
      const reason = STOP_FAILURES.includes(ev.error) || !ev.error ? m(`stopFail.${ev.error || 'unknown'}`) : String(ev.error);
      if (a.currentTask) {
        // 실패 이유는 따로 두고 화면이 '…때문에 실행이 중단됐어요' 문장으로 번역한다. summary에는 오류 상세와 마지막 응답만 담는다
        a.currentTask.failReason = reason;
        a.currentTask.summary = [ev.error_details && short(ev.error_details, 500), typeof ev.last_assistant_message === 'string' && ev.last_assistant_message.slice(0, 2000)].filter(Boolean).join('\n');
        finishTask(a, 'failed', { error: ev.error ?? null });
      }
      log(a.id, '💥', m('log.runFailed', { name: a.name, reason }), 'error');
      pauseQueue(a, reason); // 같은 오류로 다음 과업까지 실패하지 않도록 사람이 확인한 뒤 재개한다
      break;
    }
    case 'SessionEnd': {
      variant = ev.reason || null;
      // clear·resume은 같은 프로세스에서 새 SessionStart가 이어지고, 나머지는 곧 프로세스가 끝난다 (onExit가 퇴근 처리)
      if (a.currentTask) finishTask(a, 'interrupted');
      a.status = a.status === 'offline' ? 'offline' : 'idle';
      a.action = null; a.monster = null;
      a.waitingKind = null; a.waitingMessage = null;
      a.subagents = []; a.compacting = false; a.currentCwd = null;
      setBgJobs(a, rt, []); // 세션이 바뀌면 옛 백그라운드 작업의 완료 알림은 이 대화로 오지 않는다
      log(a.id, '📕', m('log.says', { name: a.name, text: m(`sessionEnd.${SESSION_END_REASONS.includes(ev.reason) ? ev.reason : 'other'}`) }));
      break;
    }
  }
  push(a);
  cue(a, name, variant, {
    tool: ev.tool_name || null,
    icon: a.action?.icon || null,
    monster: a.monster || null,
    monsterChanged: !!(prevMonster && a.monster && prevMonster !== a.monster),
  });
  if (name === 'Stop' || name === 'SessionStart' || name === 'PostCompact' || (name === 'Notification' && variant === 'idle')) flushQueue(a);
}

// ───────────────────────── 클라이언트 명령 ─────────────────────────
function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9가-힣]+/g, '-').replace(/^-|-$/g, '') || 'agent';
}

// 병합·정리는 동료가 파일을 고치는 동안에는 하지 않는다
const MERGE_BUSY = new Set(['booting', 'working', 'waiting']);

// 해고할 때 worktree 폴더와 브랜치 정리. 병합 안 된 커밋이 있는 브랜치는 남긴다 (git branch -d)
// Windows에서는 막 끝난 claude 프로세스가 폴더를 잠깐 붙잡고 있을 수 있어 한 번 더 시도한다
function cleanupWorktree(name: string, wt: Worktree, retry = true): void {
  const res = removeWorktree(wt);
  if (!res.removed && retry) return void setTimeout(() => cleanupWorktree(name, wt, false), 2000);
  if (res.removed && res.branchDeleted) log(null, '🧹', m('log.wtRemoved', { name, branch: wt.branch }));
  else if (res.removed) log(null, '🧹', m('log.wtBranchKept', { name, branch: wt.branch }), 'warn');
  else log(null, '⚠️', m('log.wtRemoveFail', { name, error: res.error || '' }), 'error');
}

function fireAgent(a: Agent, cleanup: boolean) {
  const rt = agentRt(a.id);
  const beforeRooms = roomsOfAgents([a.id]);
  const wt = cleanup ? a.worktree : null;
  if (rt) {
    rt.dismissed = true; rt.fired = true;
    if (wt) rt.afterExit = () => cleanupWorktree(a.name, wt); // 세션이 폴더를 쓰는 동안에는 지울 수 없다
    rt.pty.kill();
  }
  agents.delete(a.id);
  lockBlockedCalls.delete(a.id);
  injector.forget(a); // 이 동료의 nonce Map 정리 (해고 뒤 늦은 ack는 동료가 없어 무시된다)
  saveAgents();
  broadcast({ type: 'agentRemoved', id: a.id });
  log(null, '👋', m('log.fired', { name: a.name }));
  if (wt && !rt) cleanupWorktree(a.name, wt);
  membershipChanged([a.id], beforeRooms, 'fire');
}

// 병합 결과 이유 코드 → 화면 문장
function mergeFailMsg(res: External, a: Agent, target: string): Msg {
  switch (res.reason) {
    case 'conflict': return m('mergeFail.conflict', { count: res.files.length });
    case 'targetDirty': return m('mergeFail.targetDirty', { target, path: res.targetPath });
    case 'git': return m('mergeFail.git', { error: res.error });
    default: return m(`mergeFail.${res.reason}`, { branch: a.worktree!.branch, target });
  }
}

// Enter가 승인이 아니라 선택지 고르기·입력 제출이 되는 대기 종류
const NO_ENTER_KINDS = new Set(['question', 'elicitation']);

// 승인하면 도구가 끝날 때(PostToolUse)까지 hook이 없다 → 바로 작업 중으로 돌려 '확인 필요'에 머물지 않게 한다
function approved(a: Agent) {
  const kind = a.waitingKind;
  clearWaiting(a);
  const rt = agentRt(a.id);
  if (rt) rt.dialogHookSeen = true; // 늦게 온 권한 알림이 대기 상태를 되살리지 않게
  log(a.id, '✅', m(kind === 'plan' ? 'log.approvedPlan' : 'log.approvedRequest', { name: a.name }));
  push(a);
}

// Esc는 대화상자를 거절하거나 실행을 멈춘다. 어느 쪽이든 Claude Code는 다음 지시를 기다리며 Stop hook을 보내지 않을 수 있다
function escSent(a: Agent, wasWaiting: boolean) {
  if (wasWaiting) {
    const kind = a.waitingKind;
    clearWaiting(a);
    if (a.currentTask) a.action = { kind: 'think', icon: '✋', text: m(kind === 'question' ? 'action.questionSkipped' : 'action.requestDenied') };
    push(a);
    settleAfterEsc(a, '✋', m(kind === 'question' ? 'log.escQuestion' : 'log.escDeny', { name: a.name }), true);
  } else {
    settleAfterEsc(a, '✋', m('log.stopped', { name: a.name }));
  }
}

let folderPicking = false; // 폴더 선택 창이 열려 있는 동안 true

// ───────────────────────── 방 ─────────────────────────
const broadcastRooms = () => broadcast({ type: 'rooms', rooms: rooms.list() });
// 그 방에 실제로 있는 동료 (삭제된 방이면 아직 roomId가 그 방인 동료)
const roomMembers = (roomId: string | undefined) => [...agents.values()].filter((a) => (a.roomId ?? LOBBY_ID) === roomId); // roomId 없음 = 로비(예전 동료)
// 화면이 고른 방 → 실제로 둘 방 id. 없거나 지운 방이면 null
function liveRoomId(roomId: unknown): string | null {
  if (roomId == null || roomId === '' || roomId === LOBBY_ID) return LOBBY_ID;
  const room = rooms.get(String(roomId));
  return room && !room.deletedAt ? room.id : null;
}
// 방 저장소를 바꾸는 작업: 실패하면 오류, 저장에 실패하면 메모리를 되돌린다. 성공하면 rooms + 소속 동료 방송
type ErrFn = (message: Text) => void;
type RoomStore = ReturnType<typeof createRoomStore>;
type Room = NonNullable<ReturnType<RoomStore['get']>>;
// rooms.js 작업 결과 (성공이면 room·바뀐 항목, 실패면 error)
type RoomResult = External & { error?: Text; room?: Room };
function roomChange(err: ErrFn, op: () => RoomResult, roomId?: string): RoomResult | null {
  const undo = rooms.checkpoint();
  const res = op();
  if (res.error) return err(res.error), null;
  if (!rooms.save()) { undo(); return err(m('err.saveFailed')), null; }
  broadcastRooms();
  for (const a of roomMembers(roomId ?? res.room?.id)) push(a);
  syncBoards();
  return res;
}
// 규칙이 실제로 바뀌었으면 로그: 📏 '결제 모듈' 규칙을 고쳤어요(v3): '앞 40자…' (entry.roomId = 그 방)
function logRules(room: Room) {
  const extra = { roomId: room.id };
  if (room.rules) log(null, '📏', m('log.roomRules', { room: room.name, rev: room.rulesRev, rules: clip(room.rules, 40) }), 'info', extra);
  else log(null, '📏', m('log.roomRulesCleared', { room: room.name, rev: room.rulesRev }), 'info', extra);
}
// 붙은 묶음이 바뀌었으면: 🧩 '결제 모듈' 방 묶음을 바꿨어요(v4): 보안 · 테스트
function logBundles(room: Room) {
  const names = (room.bundleIds || []).map((id: string) => rooms.bundles().find((b: { id: string; name: string }) => b.id === id)?.name).filter(Boolean);
  const extra = { roomId: room.id };
  if (names.length) log(null, '🧩', m('log.bundleAttached', { room: room.name, rev: room.rulesRev, bundles: names.join(' · ') }), 'info', extra);
  else log(null, '🧩', m('log.bundleDetachedAll', { room: room.name, rev: room.rulesRev }), 'info', extra);
}
// 잠금이 바뀌었으면: 🔒 '결제 모듈' 방 잠금을 바꿨어요: Bash · Edit … (다음 출근부터 확실히 걸린다)
//  개수·목록은 화면(방 설정)과 같은 기준: 프리셋 수 + 직접 쓴 규칙 수, 프리셋은 이름(room.lockPreset.*), 규칙은 원문
const LOCK_LOG_ITEMS = 6; // 목록에 보이는 항목 수 (넘으면 '…')
function logLocks(room: Room) {
  const locks = room.locks!; // 없으면 count 0 → 아래에서 바로 돌아간다
  const count = lockCountOf(locks);
  const extra = { roomId: room.id };
  if (!count) return log(null, '🔒', m('log.locksCleared', { room: room.name }), 'info', extra);
  const items: (Text | ReturnType<typeof clip>)[] = [...(locks.presets || []).map((p: string) => m(`room.lockPreset.${p}`)), ...(locks.rules || []).map((r: string) => clip(r, 40))];
  const shown = items.length > LOCK_LOG_ITEMS ? [...items.slice(0, LOCK_LOG_ITEMS), '…'] : items;
  log(null, '🔒', m('log.locks', { room: room.name, count, locks: shown }), 'info', extra);
}
// 규칙 묶음 만들기·고치기·지우기: bundles + (쓰는 방 rev가 바뀌었으면) rooms 방송 + 그 방 소속 동료
function bundleChange(err: ErrFn, op: () => RoomResult, logIt: (bundle: { name: string }, roomIds: string[]) => void): RoomResult | null {
  const undo = rooms.checkpoint();
  const res = op();
  if (res.error) return err(res.error), null;
  if (res.changed === false) return res;
  if (!rooms.save()) { undo(); return err(m('err.saveFailed')), null; }
  broadcast({ type: 'bundles', bundles: rooms.bundles() });
  const ids = res.roomIds || [];
  if (ids.length) {
    broadcastRooms();
    for (const id of ids) for (const a of roomMembers(id)) push(a);
  }
  logIt(res.bundle, ids);
  return res;
}
const broadcastLayout = () => broadcast({ type: 'mapLayout', layout: rooms.layout(), officePos: rooms.officePos() });
// 사무소 규칙 (로비 포함 모든 동료): office 방송 + 전원 agent
function officeChange(err: ErrFn, op: () => RoomResult): RoomResult | null {
  const undo = rooms.checkpoint();
  const res = op();
  if (res.error) return err(res.error), null;
  if (!res.rulesChanged) return res; // 바뀐 게 없으면 저장도 방송도 하지 않는다 (빈 규칙을 처음 저장해도 rooms.json이 생기지 않게)
  if (!rooms.save()) { undo(); return err(m('err.saveFailed')), null; }
  broadcast({ type: 'office', office: rooms.office() });
  for (const a of agents.values()) push(a);
  const o = res.office;
  if (o.rules) log(null, '🏢', m('log.office', { rev: o.rulesRev, rules: clip(o.rules, 40) }));
  else log(null, '🏢', m('log.officeCleared', { rev: o.rulesRev }));
  return res;
}
// 방 템플릿 저장·삭제: roomTemplates 방송
function templateChange(err: ErrFn, op: () => RoomResult): RoomResult | null {
  const undo = rooms.checkpoint();
  const res = op();
  if (res.error) return err(res.error), null;
  if (!rooms.save()) { undo(); return err(m('err.saveFailed')), null; }
  broadcast({ type: 'roomTemplates', templates: rooms.templates() });
  return res;
}
// 방 기본 폴더가 이 컴퓨터에 있는 폴더인가 (비우기는 언제나 허용. 형식 검사는 rooms.js validateCwd)
function cwdMissing(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try { return !statSync(value.trim()).isDirectory(); } catch { return true; }
}
// 화면이 보낸 rev: 정수면 그 값, 없으면 undefined(직전 규칙)
const revOf = (v: unknown) => (v == null || v === '' ? undefined : Number(v));

// 의뢰 한 건을 큐에 넣고 저장한다 (개인 의뢰 order·퀘스트 하위 의뢰 enqueue 공통). 같은 requestId면 처음 받은 큐 항목을 돌려준다
//  → { ok, queueId, duplicate? } | { error }  — 로그·출근·flush는 부르는 쪽(startOrder)
function enqueueOrder(a: Agent, text: string, requestId: string, extra: { questRef: QuestRef; fresh?: boolean } | null = null): { ok: true; queueId: string; duplicate?: true; error?: undefined } | { error: Msg; ok?: undefined; duplicate?: undefined } {
  a.orderReceipts ||= [];
  const accepted = a.orderReceipts.find((r) => r.requestId === requestId);
  if (accepted) return { ok: true, queueId: accepted.queueId, duplicate: true };
  const item: QueueItem = { id: randomUUID(), text, ...extra };
  a.queue.push(item);
  a.orderReceipts.push({ requestId, queueId: item.id });
  if (!persist(a)) {
    a.queue.pop(); a.orderReceipts.pop();
    return { error: m('err.saveFailed') };
  }
  return { ok: true, queueId: item.id };
}
// 큐에 넣은 뒤: 퇴근 중이면 출근시키고, 쉬는 중이면 바로 시작한다
function startOrder(a: Agent) {
  if (!runtime.get(a.id)) summon(a);
  push(a);
  flushQueue(a);
}

// ───────────────────────── 게시판 연결 (P1: 기획서 11.1·11.2·11.3·11.8·11.15·11.20) ─────────────────────────
// 게시판 세션 수명·outbox는 dev5 boards.js, 실행 인자·비밀값·프롬프트는 dev1, 도구 API는 dev3, 퀘스트 저장소는 dev2가 맡는다.
// 여기서는 PTY·HTTP·WS·저장 파일을 그 모듈들에 이어 줄 뿐이다. 게시판 PTY도 동료처럼 runtime Map(id = 'board:'+roomId)에 둔다
const BOARDS_DIR = join(DATA_DIR, 'boards');
const boardDir = (roomId: string) => join(BOARDS_DIR, roomId);
const boardSettingsNow = () => readBoardSettings(readSettings());
const boardRoomName = (roomId: string): string => (roomId === LOBBY_ID ? rooms.get(LOBBY_ID)?.name || t('room.lobby') : rooms.get(roomId)?.name || roomId);
// 게시판의 작업 폴더: 로비는 DEFAULT_CWD(11.8), 다른 방은 data/boards/<roomId>(자기 mcp.json·비밀 파일이 있는 곳).
// 동료 폴더는 읽기 전용 --add-dir로 넘긴다(11.2)
const boardCwd = (roomId: string) => (roomId === LOBBY_ID ? DEFAULT_CWD : boardDir(roomId));

function writeSettings(json: unknown): boolean {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileAtomic(SETTINGS_FILE, JSON.stringify(json, null, 2));
    return true;
  } catch (e) { console.error(t('console.saveFail', { file: 'settings.json' }), (e as Error).message); return false; }
}

// 방 목록 → 게시판 목록 (로비 포함, 지운 방은 remove — 복원하면 다시 ensure)
function syncBoards() {
  if (!boardsMod) return;
  const live = new Set([LOBBY_ID]);
  for (const r of rooms.list()) if (r.id !== LOBBY_ID && !r.deletedAt) live.add(r.id);
  // 새로 생긴(만든·복원한) 방의 게시판 출근은 boards.ensure가 한다(dev5, startAll 뒤면 바로·stoppedByUser·onDemand 제외)
  for (const roomId of live) boardsMod.ensure(roomId, { id: roomId, name: boardRoomName(roomId) });
  for (const b of boardsMod.list()) if (!live.has(b.roomId)) boardsMod.remove(b.roomId);
  refreshBoardsPending();
}

// 방 소속 동료 (dev3 roster 도구용, roomIdOf 기준)
function rosterOf(roomId: string) {
  return [...agents.values()].filter((x) => roomIdOf(x, rooms) === roomId).map((x) => ({
    id: x.id, name: x.name, job: tx(jobLabel(x.job)), status: x.status, queue: x.queue, queuePaused: x.queuePaused,
    hp: x.context?.used == null ? null : 100 - x.context.used!, cwd: x.cwd, branch: x.worktree?.branch ?? null,
  }));
}

// dev2 store·dev3 board-api·dev6 판정이 돌려준 Result { events, effects }를 실제로 옮긴다 (contracts 1.1·1.2)
//   events → 그 방 게시판 outbox(boards.enqueue). effects → 배열 순서대로 실행.
//   D-C1: observe/syncBlocked는 effects를 다 실행한 **뒤에** 부른다(summon → scheduler.add가 먼저) — P3에서 여기 끝에 붙인다
// 도메인 결과 (quests.js·board-api.js·quest-observe.js가 돌려준다, contracts 1.1·1.2)
export type Effect = External & { t?: string; agentId?: string };
export type DomainResult = { events?: External[]; effects?: Effect[] } & External;
function runQuest<R extends DomainResult | null | undefined>(r: R): R {
  if (!r) return r;
  for (const ev of r.events || []) {
    if (ev?.roomId && boardsMod) boardsMod.enqueue(ev.roomId, ev);
  }
  for (const fx of r.effects || []) {
    try { runEffect(fx); } catch (e) { console.error(t('console.hookError'), e); }
  }
  // D-C1: 그 사건의 effects(summon → scheduler.add 등)를 다 실행한 **뒤에** 관련 동료를 관찰한다
  for (const fx of r.effects || []) if (fx?.agentId && agents.has(fx.agentId)) observeLater(agents.get(fx.agentId));
  return r;
}

// ── 하위 의뢰 투영 (dev6 createObserver, 11.6·11.19). 같은 틱의 여러 사건은 동료당 한 번으로 모아 microtask에서 부른다
const observer = createObserver();
type ObserveCtx = { finished?: External; notStarted?: { subId: string } };
const observePending = new Map<string, ObserveCtx>(); // agentId → ctx(finished·notStarted)
function observeLater(a: Member | null | undefined, extra: ObserveCtx | null = null) {
  if (!questStore || !a || isBoard(a)) return;
  const had = observePending.has(a.id);
  const ctx = observePending.get(a.id) || {};
  if (extra?.finished) ctx.finished = extra.finished;
  if (extra?.notStarted) ctx.notStarted = extra.notStarted;
  observePending.set(a.id, ctx);
  if (!had) queueMicrotask(() => flushObserve(a.id));
}
function flushObserve(id: string) {
  const ctx = observePending.get(id);
  observePending.delete(id);
  const a = agents.get(id);
  if (!a || !questStore) return;
  // 하나의 관찰에 finished와 notStarted가 같이 오면 따로 넘긴다
  const base = { agent: (x: string) => agents.get(x), scheduled: (x: string) => !!boardsMod?.scheduler.has(x), roomOf: (x: Agent) => roomIdOf(x, rooms), lobbyId: LOBBY_ID };
  if (ctx?.notStarted && ctx?.finished) runObserved(observer.observe(a, questStore, { ...base, notStarted: ctx.notStarted }));
  runObserved(observer.observe(a, questStore, { ...base, ...(ctx?.finished ? { finished: ctx.finished } : ctx?.notStarted ? { notStarted: ctx.notStarted } : {}) }));
}
// 관찰 결과도 같은 실행기로 옮기되, 그 effects로 다시 관찰을 부르지 않는다(되먹임 방지)
function runObserved(r: DomainResult | null | undefined) {
  if (!r) return;
  for (const ev of r.events || []) if (ev?.roomId && boardsMod) boardsMod.enqueue(ev.roomId, ev);
  for (const fx of r.effects || []) { try { runEffect(fx); } catch (e) { console.error(t('console.hookError'), e); } }
}

// UserPromptSubmit에서 하위 의뢰 머리말 연결(11.6). flushQueue가 꺼낸 questRef와 머리말(subId·nonce)이 맞을 때만.
// 맞지 않는데 하위 의뢰를 보낸 직후였다면 = 사람이 터미널에 직접 입력해 가로챘다(E16) → 그 sub는 failed(interrupted)
function linkQuestTask(a: Agent, rt: AgentRuntime | undefined, rawPrompt: unknown) {
  const pending = rt?.pendingQuestRef ?? null;
  if (rt) rt.pendingQuestRef = null;
  if (!pending || !questStore) return;
  const task = a.currentTask!; // UserPromptSubmit가 새 과업을 만든 직후에 부른다
  const r = linkFromPrompt(rawPrompt, pending, questStore, { taskId: task.id, cwd: a.currentCwd ?? a.cwd, branch: a.worktree?.branch ?? null });
  if (r) {
    task.questRef = { questId: pending.questId, subId: pending.subId };
    runQuest(r);
    // 연결 전에 취소됐다(cancelRunning) → 이제 과업이 생겼으니 Esc (11.7)
    if (rt?.cancelSub?.subId === pending.subId && !rt.cancelSub.taskId) {
      rt.cancelSub.taskId = task.id; rt.cancelSub.escs = 1;
      rt.pty.write('\x1b');
      escSent(a, false);
    }
    return;
  }
  if (rt?.cancelSub && !rt.cancelSub.taskId) rt.cancelSub = null; // 연결 실패 → 기다릴 과업이 없다
  observeLater(a, { finished: { taskId: null, result: 'interrupted', error: null, summary: '', files: [], held: false, questRef: { questId: pending.questId, subId: pending.subId } } });
}
// 방 작업 방식(결과 합치기): 배정 글 인계·작업 규칙, 게시판 integrate 도구, git 방의 '합친 뒤 배정' 게이트 (server/integration.js)
const integrator = createIntegrator({
  roomOf: (roomId) => rooms.get(roomId as string), agentOf: (id) => agents.get(id as string), // 예전처럼 없는 id도 그대로 넘긴다(없으면 null·undefined)
  log: (agentId, icon, msg, level, extra) => log(agentId, icon, msg as Text, level, extra),
  enqueue: (roomId: string, ev: External) => boardsMod?.enqueue(roomId, ev),
  t, file: join(DATA_DIR, 'integrations.json'),
  onSaveError: (e) => console.error(t('console.saveFail', { file: 'integrations.json' }), (e as Error).message),
});
const dispatchExtra = (a: Agent, fx: Effect) => integrator.dispatchExtra(a, questStore?.get(fx.questId), fx.subId);

function runEffect(fx: Effect) {
  const a = fx?.agentId ? agents.get(fx.agentId) : null;
  switch (fx?.t) {
    case 'enqueue': {
      // 하위 의뢰 = 개인 의뢰와 같은 큐(enqueueOrder) + questRef. requestId('quest:'+subId) 멱등
      if (!a) return;
      // 랄프 모드(fx.fresh): 새 대화로 시작하므로 지난 차수 작업 기록을 붙이고, 넣기 전에 /clear한다(flushQueue)
      const record = fx.fresh ? loopRecord(questStore?.get(fx.questId), { t, nameOf: (id) => agents.get(id)?.name ?? id }) : "";
      const r = enqueueOrder(a, fx.text + dispatchExtra(a, fx) + record, fx.requestId, { questRef: { questId: fx.questId, subId: fx.subId, nonce: fx.nonce }, ...(fx.fresh && { fresh: true }) });
      if (r.error || r.duplicate) return;
      push(a);
      flushQueue(a);
      return;
    }
    case 'dequeue': {
      if (!a) return;
      const before = a.queue.length;
      a.queue = a.queue.filter((q) => q.questRef?.subId !== fx.subId);
      if (a.queue.length === before) return;
      if (!a.queue.length) a.queuePaused = null;
      persist(a); push(a);
      return;
    }
    case 'summon': {
      // 11.19: 퇴근 중이고 출근 조건(참여·직접 퇴근 아님·일시정지 아님)을 만족할 때만, 게시판과 같은 차례 출근 큐로
      if (!a || runtime.get(a.id) || !boardsMod) return;
      if (!summonAllowed(a, questStore!.get(fx.questId))) return;
      boardsMod.scheduler.add(a.id, () => summonForQuest(a));
      return;
    }
    case 'clearDismissed':
      if (a?.dismissedByUser) { delete a.dismissedByUser; persist(a); push(a); }
      return;
    case 'grantXp': {
      // 퀘스트 완료 = 그 하위 과업 확인. confirmTask와 같은 규칙(6.5·AC7):
      //  XP는 과업당 1번(rewardedTasks — 결과 탭에서 이미 확인한 과업(E12)은 또 주지 않는다),
      //  결과 검토의 그 과업은 done + confirmedAt으로 닫는다(안 닫으면 상단 '결과 검토'에 낱장으로 다시 쌓인다)
      //  맡은 동료가 해고돼 없어도 사람이 확인한 것이므로 과업은 닫고 XP만 건너뛴다(PM)
      if (!fx.taskId) return;
      if (a) {
        a.rewardedTasks ||= [];
        if (!a.rewardedTasks.includes(fx.taskId)) {
          a.xp += 5; a.rewardedTasks.push(fx.taskId);
          if (!persist(a)) { a.xp -= 5; a.rewardedTasks.pop(); return; }
          push(a);
        }
      }
      const task = doneTasks.find((x) => x.id === fx.taskId && x.agentId === fx.agentId);
      if (task && task.result === 'review') {
        task.result = 'done';
        task.confirmedAt = Date.now();
        if (!saveTasks()) { task.result = 'review'; delete task.confirmedAt; return; }
        broadcast({ type: 'doneTasks', doneTasks });
      }
      return;
    }
    case 'log':
      log(null, fx.icon || '📜', fx.msg, 'info', fx.extra || {});
      return;
    case 'broadcastQuest': {
      const q = questStore?.get(fx.questId);
      if (q) broadcast({ type: 'quest', quest: questStore!.publicQuest(q) });
      return;
    }
    case 'broadcastQuestRemoved':
      broadcast({ type: 'questRemoved', id: fx.questId });
      return;
    case 'cancelRunning': {
      // 11.7: 진행 중 하위 의뢰를 멈춘다. 플래그를 세우고 Esc — 판정은 endInterrupted(cancelMatch)가 한다
      const rt = a ? agentRt(a.id) : null;
      if (!a || !rt) return; // 퇴근 중 — observe가 처리한다
      // 과업 id로 맞춘다. 저장소에 taskId가 아직 없으면(붙여 넣은 직후·연결 전) 지금 과업의 questRef로 맞춘다(qa2 ①)
      const taskId = fx.taskId ?? (a.currentTask?.questRef?.subId === fx.subId ? a.currentTask!.id : null);
      if (taskId && a.currentTask?.id === taskId) {
        rt.cancelSub = { subId: fx.subId, taskId, escs: 1 };
        rt.pty.write('\x1b');
        escSent(a, a.status === 'waiting');
        return;
      }
      // 보냈지만 아직 UserPromptSubmit 전: 연결되는 순간 Esc를 보낸다(linkQuestTask). 그동안 다음 의뢰는 보류(pickQueueIndex)
      if (rt.pendingQuestRef?.subId === fx.subId) rt.cancelSub = { subId: fx.subId, taskId: null, escs: 0 };
      return;
    }
  }
}
// 방 소속 동료 id (roomIdOf 기준, 게시판 제외)
function roomMembersOf(roomId: string): string[] { return [...agents.values()].filter((x) => roomIdOf(x, rooms) === roomId).map((x) => x.id); }
// 소속 변경 (11.1 #11): 사건 전후의 roomIdOf를 dev6 onMembershipChange에 넘긴다. 해고된 동료의 after는 null
const roomsOfAgents = (ids: string[]) => new Map(ids.map((id) => [id, agents.has(id) ? roomIdOf(agents.get(id), rooms) : null]));
function membershipChanged(ids: string[], before: ReturnType<typeof roomsOfAgents>, cause: string, roomId?: string) {
  if (!questStore) return;
  refreshBoardsPending();
  runQuest(onMembershipChange(ids, before, roomsOfAgents(ids), questStore, {
    agent: (id: string) => agents.get(id) ?? null, scheduled: (id: string) => !!boardsMod?.scheduler.has(id), roomMembers: roomMembersOf, cause, roomId,
  }));
}
// 동료 PTY 종료 뒤 퀘스트 규칙 (11.1 #15, E25): 앱이 시키지 않은 종료만 온다(rt.dismissed 아님)
//  - 코드 0(터미널 /exit 등) → 직접 퇴근(dismissedByUser)으로 기록 → 퀘스트가 다시 깨우지 않는다(memberOffline)
//  - 크래시 + 하위 의뢰가 남음 → 게시판과 같은 백오프로 다시 출근(questOnly). 차례 출근 큐를 거치므로 대기 중에도 scheduled(D-Z17).
//    재시도가 다 끝나면 offlineReason 'crash'
function questExit(a: Agent, exitCode: number, hadQuestTask: boolean) {
  if (exitCode === 0) {
    if (!a.dismissedByUser) { a.dismissedByUser = true; persist(a); push(a); }
    return;
  }
  const questWork = hadQuestTask || (a.queue || []).some((it) => !!it.questRef);
  if (!questWork || !boardsMod) return;
  boardsMod.backoff(a.id, {
    run: () => summonForQuest(a),
    onGiveUp: () => { if (!agents.has(a.id)) return; a.offlineReason = 'crash'; push(a); observeLater(a); },
  });
}
// A-12: questOnly 세션이 퀘스트 항목 없이 쉬면 앱이 퇴근시킨다(직접 퇴근으로 기록하지 않는다, offlineReason 'idle')
let questIdleTimer: ReturnType<typeof setInterval> | null = null;
function startQuestIdleTimer() {
  const idleMs = questIdleMs(process.env);
  questIdleTimer = setInterval(() => {
    const now = Date.now();
    for (const a of agents.values()) {
      const rt = agentRt(a.id);
      if (!rt || !questOnlyIdleDue(a, rt, now, idleMs)) continue;
      a.offlineReason = 'idle';
      rt.dismissed = true;
      rt.pty.kill();
    }
  }, Math.max(50, Math.min(5000, Math.floor(idleMs / 4))));
  questIdleTimer.unref?.();
}

// 퀘스트가 시킨 출근 (11.19): 그 세션은 퀘스트 항목만 꺼낸다(questOnly). 차례가 왔을 때 다시 확인한다
function summonForQuest(a: Agent) {
  if (!agents.has(a.id) || runtime.get(a.id)) return;
  summon(a);
  const rt = agentRt(a.id);
  if (!rt) return; // 폴더 없음 등 — summon이 로그를 남겼다
  rt.questOnly = true;
  push(a);
}

// 퀘스트 WS 명령 (11.13 표, 도메인 처리 = dev2). 보낸 창에만 questAck, 방송은 effects의 broadcastQuest
function handleQuestCommand(ws: WebSocket, msg: External) {
  // 기능이 꺼진 서버: 보낸 창이 기다리지 않게 거부로 답한다(AC3-13)
  if (!questStore) return ws.send(JSON.stringify({ type: 'questAck', requestId: msg.requestId ?? null, ok: false, error: m('qb.board.featureOff') }));
  const r = questStore.command(msg.type, msg);
  ws.send(JSON.stringify({ type: 'questAck', requestId: msg.requestId ?? null, ok: !!r?.ok,
    ...(r?.error && { error: r.error }), ...(r?.questId && { questId: r.questId }), ...((r?.rev ?? r?.quest?.rev) != null && { rev: r.rev ?? r.quest?.rev }), ...(r?.duplicate && { duplicate: true }) }));
  runQuest(r);
}

function spawnBoard(b: Board, launch: External) {
  const roomId = b.roomId;
  const dir = boardDir(roomId);
  mkdirSync(dir, { recursive: true });
  const cwd = boardCwd(roomId);
  const locks = locksOf({ roomId }, rooms);
  const mcpConfigPath = writeMcpConfig(dir, mcpConfig({ secretFile: launch.secretFile, port: PORT }));
  const { dirs, limited } = boardDirsOf(roomId, locks);
  const prompt = boardPromptOf(roomId);
  const args = boardSummonArgs({ sessionId: launch.sessionId, hasHistory: !!launch.resume }, {
    settings: hookSettings(), locks, mcpConfigPath, addDirs: dirs, model: launch.model,
    prompt, name: t('qb.board.ptyName', { room: boardRoomName(roomId) }),
  });
  const env = { ...process.env, JIMUSHO_AGENT_ID: b.id, JIMUSHO_PORT: String(PORT), JIMUSHO_TOKEN: HOOK_TOKEN, JIMUSHO_LANG: getLang(), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  const p = pty.spawn(CLAUDE_BIN, args, { name: 'xterm-256color', cols: 120, rows: 32, cwd, env });
  // trustFrom: 이미 답한 신뢰 화면 뒤부터만 본다(시작 폴더 → --add-dir 화면이 연달아 뜰 수 있다, dev1 D-P3·P4)
  const rt: BoardRuntime = { pty: p, screen: createScreenMirror(120, 32), buffer: '', cwd, launch: { args }, launchLocks: locks, launchDirs: dirs, launchPrompt: prompt, trustKind: null, trustFrom: 0, byApp: false, board: true };
  runtime.set(b.id, rt);
  boardsMod!.onRoomChanged(roomId, { readScopeLimited: limited, dirsPending: false, locksPending: false });
  p.onData((d: string) => {
    rt.buffer += d;
    if (rt.buffer.length > MAX_BUFFER) {
      const cut = rt.buffer.length - MAX_BUFFER;
      rt.buffer = rt.buffer.slice(cut);
      rt.trustFrom = Math.max(0, rt.trustFrom - cut);
    }
    rt.screen.write(d, () => broadcast({ type: 'pty', id: b.id, data: d })); // 순서: 위 동료 PTY와 같은 이유
    // 폴더 신뢰 창 (A-13): 동료와 같은 감지. 답은 boardTrust(승인)·boards.onTrust
    if (!rt.trustKind) {
      const kind = trustPromptKind(screenText(rt.buffer.slice(rt.trustFrom)));
      if (kind) {
        rt.trustKind = kind;
        boardsMod?.onWaiting(roomId, 'trust', boardTrustMsg(kind, cwd));
      }
    }
  });
  p.onExit(({ exitCode }) => {
    if (runtime.get(b.id) === rt) runtime.delete(b.id);
    boardsMod?.onExit(roomId, { code: exitCode, byApp: rt.byApp });
  });
}

// 게시판 시스템 프롬프트: 방 작업 방식(integration)이 git이면 통합 절이 붙는다 (server/board-prompt.js)
function boardPromptOf(roomId: string): string {
  return boardPrompt({ id: roomId, name: boardRoomName(roomId), integration: rooms.get(roomId)?.integration }, t);
}

// 게시판 --add-dir 후보: 소속 동료의 폴더·워크트리 (참여자 변경으로는 바뀌지 않는다, 11.2). 경로 잠금이 있으면 dirs=[]·limited
function boardDirsOf(roomId: string, locks: string[]) {
  const candidates = [...agents.values()].filter((x) => roomIdOf(x, rooms) === roomId).flatMap((x) => [x.cwd, x.worktree?.path]).filter(Boolean);
  return boardAddDirs(candidates, { locks, home: homedir() });
}
// 출근 중인 게시판의 실행 인자와 지금 방 잠금·소속 폴더가 다르면 '다음 출근부터' 표시 (11.2 locksPending·dirsPending, D-C5 F3)
function refreshBoardsPending() {
  if (!boardsMod) return;
  for (const b of boardsMod.list()) {
    const rt = runtime.get(b.id);
    if (!rt?.board) { boardsMod.onRoomChanged(b.roomId, { locksPending: false, dirsPending: false }); continue; }
    const locks = locksOf({ roomId: b.roomId }, rooms);
    const { dirs } = boardDirsOf(b.roomId, locks);
    const same = (x: string[], y: string[]) => JSON.stringify([...x].sort()) === JSON.stringify([...y].sort());
    const locksPending = !sameLocks(rt.launchLocks, locks), dirsPending = !same(rt.launchDirs || [], dirs);
    boardsMod.onRoomChanged(b.roomId, { locksPending, dirsPending });
    // D-B5: 실행 인자가 새로 달라졌으면 boards에 알린다 → 쉬는 중이면 같은 대화로 다시 출근(dev5 onLaunchChanged)
    //  방 작업 방식(integration)이 바뀌어 게시판 프롬프트가 달라진 것도 같은 규칙으로 다시 출근시킨다
    const promptPending = rt.launchPrompt != null && rt.launchPrompt !== boardPromptOf(b.roomId);
    const pending = locksPending || dirsPending || promptPending;
    if (pending && !rt.launchPendingNotified) boardsMod.onLaunchChanged?.(b.roomId);
    rt.launchPendingNotified = pending;
  }
}

// boards.onExit(roomId, { code, byApp }) — code는 boards.js 계약(74행)에 있지만 JS 기본값 추론에는 없다
function killBoard(b: Board) {
  const r0 = runtime.get(b.id);
  const rt = r0?.board ? r0 : undefined;
  // boards는 kill 뒤 onExit(roomId, { byApp:true })가 돌아오기를 기다린다. PTY가 없으면 바로 돌려준다
  if (!rt) { setImmediate(() => boardsMod?.onExit(b.roomId, { code: null, byApp: true })); return; }
  rt.byApp = true;
  rt.pty.kill();
}

// 신뢰 화면 하나에 답했다 → 지금까지의 출력은 다시 보지 않는다(다음 화면이 뜨면 새로 감지)
function trustAnsweredBoard(rt: BoardRuntime) { rt.trustKind = null; rt.trustFrom = rt.buffer.length; }
// 폴더 신뢰 승인: 동료 acceptTrust와 같은 방식으로 커서를 'Yes'에 맞춘 뒤 Enter. 못 읽으면 터미널에서 직접 고르게 둔다
// 커서는 **지금 신뢰 화면이 시작된 뒤**의 출력에서만 읽는다(앞 화면의 "❯ Yes"를 보고 일찍 Enter를 보내지 않게, dev1 시연 결함).
// 화면이 아직 다 그려지지 않아 커서가 없으면 300ms 간격으로 5번까지 다시 읽는다
function acceptBoardTrust(b: Board, rt: BoardRuntime, done: (yes: boolean) => void) {
  const screenFrom = rt.trustFrom;
  const kind = rt.trustKind;
  const screen = () => screenText(rt.buffer.slice(screenFrom));
  const step = (tries: number, waits: number) => {
    if (runtime.get(b.id) !== rt) return;
    const cursor = trustCursor(screen());
    if (cursor === 'yes') {
      rt.pty.write('\r');
      trustAnsweredBoard(rt);
      done(true);
      verifyBoardTrust(b, rt, kind, screenFrom);
      return;
    }
    if (cursor == null && waits < 5) { setTimeout(() => step(tries, waits + 1), 300); return; }
    if (tries >= 3 || cursor == null) { log(null, '⚠️', m('qb.board.trustManual', { room: boardRoomName(b.roomId) }), 'warn', { roomId: b.roomId }); return; }
    rt.pty.write('\x1b[B');
    setTimeout(() => step(tries + 1, waits), 300);
  };
  step(0, 0);
}
// 승인 뒤 확인: 다음 화면이 뜨지 않았는데 같은 신뢰 화면이 커서 'No'로 남아 있으면(Enter가 먹지 않음) 확인 대기를 다시 올린다
// — 사람에게 ❗ 없이 멈추지 않게
function verifyBoardTrust(b: Board, rt: BoardRuntime, kind: TrustKind | null, screenFrom: number) {
  setTimeout(() => {
    if (runtime.get(b.id) !== rt || rt.trustKind) return; // 끝났거나 다음 화면을 이미 잡았다
    const s = screenText(rt.buffer.slice(screenFrom));
    if (trustPromptKind(s) !== kind || trustCursor(s) !== 'no') return;
    rt.trustKind = kind;
    rt.trustFrom = screenFrom;
    boardsMod?.onWaiting(b.roomId, 'trust', boardTrustMsg(kind as TrustKind, rt.cwd));
  }, 1500);
}
const boardTrustMsg = (kind: TrustKind, cwd: string) => (kind === 'addDir' ? m('qb.board.trustAddDir') : m('qb.board.trustFolder', { cwd }));

// 게시판 hook: 잠금 보조 가드(PreToolUse)만 응답하고, 나머지는 boards.onHook에 그대로 넘긴다.
// 동료 onHook(과업·대기열·연출)은 거치지 않는다 → doneTasks·결과 검토·cue가 생기지 않는다(11.1 #4·#6)
type HookReply = { status: number; body?: string; nonce?: string | null; warnLength?: number; blocked?: { rule: string; room: string } };
function boardHookRequest(b: Board, ev: External | null, res: http.ServerResponse) {
  let reply: HookReply = { status: 204 };
  try {
    if (ev?.hook_event_name === 'PreToolUse') reply = lockGuard.reply(b, ev);
    else if (ev) reply = boardInjector.reply(b, ev);
  } catch (e) { console.error(t('console.hookError'), e); }
  if (reply.status === 200) res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...(reply.nonce ? { 'x-jimusho-nonce': reply.nonce } : {}) }).end(reply.body);
  else res.writeHead(204).end();
  if (!ev?.hook_event_name) return;
  try {
    // 턴 로그(11.1 #5): settle 뒤에는 inflight가 비므로 넘기기 전에 이벤트 수를 읽는다(dev5)
    const count = ev.hook_event_name === 'Stop' ? b.rt?.inflight?.count ?? 0 : 0;
    boardsMod!.onHook(b.roomId, ev);
    // D-B3: 인증 호출 0건 Stop은 boards가 failure로 되돌린다 → 정상 확정(stop)된 턴만 "이벤트 n건 처리" (lastTurn은 dev5 a55c752. 없으면 예전처럼)
    const last = boardsMod!.get(b.roomId)?.lastTurn;
    if (count && (!last || last.reason === 'stop')) logBoardTurn(b, count);
  } catch (e) { console.error(t('console.hookError'), e); }
}

// 상태줄 → 게시판 HP(남은 컨텍스트 %)
function boardStatus(b: Board, st: External) {
  const used = typeof st?.used_percentage === 'number' && Number.isFinite(st.used_percentage) ? Math.min(100, Math.max(0, Math.round(st.used_percentage))) : null;
  if (used == null) return;
  boardsMod!.onContext(b.roomId, { hp: 100 - used });
}

// POST /board/api (dev3 board-api, dev1 board-mcp가 부른다). 인증은 비밀값 헤더 하나뿐(11.3)
function boardApiRequest(req: http.IncomingMessage, res: http.ServerResponse, body: string) {
  let msg: External | null;
  try { msg = JSON.parse(body); } catch { msg = null; }
  if (!msg || typeof msg.tool !== 'string' || !msg.tool) return res.writeHead(400, { 'content-type': 'application/json' }).end('{"ok":false,"error":{"code":"badArgs"}}');
  let out: DomainResult & { status?: number; body?: External };
  try { out = boardApi!.handle({ secret: String(req.headers[BOARD_SECRET_HEADER] || ''), tool: msg.tool, args: msg.args ?? {} }); }
  catch (e) { console.error(e); return res.writeHead(500).end(); }
  res.writeHead(out.status || 200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(out.body ?? {}));
  try { runQuest(out); } catch (e) { console.error(e); }
  // D-C2: 시간 초과 뒤 늦게 온 계획 — 저장에 성공했으면 watchdog이 planTimeout 막힘을 푼다(이미 풀렸으면 아무것도 안 함)
  if (msg.tool === 'quest_plan' && out.body?.ok && watchdog) { try { runQuest(watchdog.planArrived(msg.args?.questId)); } catch (e) { console.error(e); } }
}

// 게시판 WS 명령 (11.13, contracts 4절 터미널 경로). 기능이 꺼져 있으면 boardAttach만 빈 화면으로 답하고 나머지는 무시
function handleBoard(ws: WebSocket, msg: External, err: ErrFn) {
  const roomId: string | null = typeof msg.roomId === 'string' ? msg.roomId : null;
  const id = roomId ? boardIdOf(roomId) : null;
  const r0 = id ? runtime.get(id) : undefined;
  const rt = r0?.board ? r0 : undefined;
  const fail = (e: Text) => err(typeof e === 'string' ? m(e) : e);
  if (msg.type === 'boardAttach') {
    if (!id) return;
    if (boardsMod && rt) rt.screen.snapshot((data) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'ptyReplay', id, data })));
    else ws.send(JSON.stringify({ type: 'ptyReplay', id, data: '' }));
    return;
  }
  if (!boardsMod) return;
  switch (msg.type) {
    case 'boardPtyInput': {
      if (!rt) return;
      const data = String(msg.data ?? '');
      rt.pty.write(data);
      // 신뢰 창은 터미널에서 직접 고를 수도 있다 (Enter 직전의 커서로 판단)
      if (boardsMod.publicBoard(roomId!)?.waitingKind === 'trust') { // rt가 있으면 roomId가 있다
        if (data === '\r') { const yes = trustCursor(screenText(rt.buffer)) === 'yes'; trustAnsweredBoard(rt); boardsMod.onTrust(roomId!, yes); }
        else if (data === '\x1b') { trustAnsweredBoard(rt); boardsMod.onTrust(roomId!, false); }
        return;
      }
      boardsMod.onInput(roomId!); // 사람이 직접 친 것 → 다음 턴은 외부 입력(E21)
      return;
    }
    case 'boardResize': {
      const cols = Math.max(20, Math.min(400, msg.cols | 0));
      const rows = Math.max(5, Math.min(200, msg.rows | 0));
      rt?.pty.resize(cols, rows);
      rt?.screen.resize(cols, rows);
      return;
    }
    case 'boardTrust': {
      // D-U8: 지금 신뢰 확인을 기다릴 때만(waiting·trust). 늦게 도착한 거절 클릭이 일하는 게시판을 세우지 않게 나머지는 무시
      const pb = roomId ? boardsMod.publicBoard(roomId) : null;
      if (!pb || pb.status !== 'waiting' || pb.waitingKind !== 'trust') return;
      if (msg.accept) {
        if (rt) acceptBoardTrust(boardsMod.get(roomId!)!, rt, () => boardsMod!.onTrust(roomId!, true)); // pb가 있으면 roomId가 있다
        return;
      }
      if (rt) trustAnsweredBoard(rt);
      boardsMod.onTrust(roomId!, false); // 거부: boards가 down(trust) + kill
      return;
    }
    case 'boardControl': {
      const target = msg.roomId === 'all' ? 'all' : roomId;
      if (!target || !['start', 'stop', 'restart'].includes(msg.action)) return;
      const r = boardsMod.control(target, msg.action);
      if (r && !r.ok) fail(r.error as Text);
      return;
    }
    case 'boardSetModel': {
      const model = msg.model == null ? null : String(msg.model);
      if (model != null && !isValidModel(model)) return fail('qb.boardSettings.badModel');
      if (roomId) {
        const r = boardsMod.setModel(roomId, model);
        if (r && !r.ok) fail(r.error as Text);
        return;
      }
      // 전역 값: settings.json boards.model을 고친 뒤 영향 받는 게시판을 다시 출근시킨다(6.6)
      if (model == null) return;
      return saveBoardSettings(ws, { model }, msg.requestId);
    }
    case 'getBoardSettings':
      ws.send(JSON.stringify({ type: 'boardSettings', settings: boardSettingsNow(), requestId: msg.requestId }));
      return;
    case 'setBoardSettings':
      return saveBoardSettings(ws, msg.patch, msg.requestId);
  }
}

// 게시판 설정 저장 (6.8·11.20, dev8과 맞춘 응답 모양): 보낸 창에 boardSettingsAck{requestId, ok, error?, field?}
//   error는 dev5 validatePatch의 'qb.boardSettings.<code>' 키 문자열 그대로. 성공이면 전원에게 {type:'boardSettings', settings} 방송
function saveBoardSettings(ws: WebSocket, patch: unknown, requestId: unknown) {
  const ack = (ok: boolean, error?: string, field?: string) => ws.send(JSON.stringify({ type: 'boardSettingsAck', requestId: requestId ?? null, ok, ...(error && { error }), ...(field && { field }) }));
  const v = validatePatch(patch);
  if (!v.ok) { const bad = v as { error?: string; field?: string }; return ack(false, bad.error, bad.field); }
  const prev = boardSettingsNow();
  if (!writeSettings(applyPatch(readSettings(), (v as { patch: Parameters<typeof applyPatch>[1] }).patch))) return ack(false, 'err.saveFailed');
  const next = boardSettingsNow();
  boardsMod!.onSettingsChanged(prev, next);
  ack(true);
  broadcast({ type: 'boardSettings', settings: next });
}

// D-C7: 게시판이 down·offline에서 벗어나면(출근 시작) 그 방에서 기다리던 퀘스트를 올린다(store.promote)
const boardWasReady = new Map<string, boolean>(); // roomId → boolean
function boardReadyChanged(pb: External) {
  const ready = pb.status !== 'down' && pb.status !== 'offline';
  const was = boardWasReady.get(pb.roomId) ?? false;
  boardWasReady.set(pb.roomId, ready);
  const store = questStore;
  if (ready && !was && store) setImmediate(() => runQuest(store.promote(pb.roomId)));
}

// 서버 시작 때 한 번 (11.8 ①의 정리 결과를 받는다)
function setupBoards(purgedRoomIds: string[]) {
  if (!BOARDS_ENABLED) return;
  // 11.15: settings.json에 boards.model 키가 없으면 opus를 기록한다(1회)
  const ensured = ensureBoardModelKey(readSettings());
  if (ensured.changed) writeSettings(ensured.settings);
  // 퀘스트 저장소 (dev2). 바깥 세상은 world로, 파생 상태·막힘 재판정·❗는 dev6 makeStoreHooks로 준다
  const world = {
    lobbyId: LOBBY_ID,
    roomExists: (roomId: string) => roomId === LOBBY_ID || (!!rooms.get(roomId) && !rooms.get(roomId)!.deletedAt),
    roomName: boardRoomName,
    roomMembers: roomMembersOf,
    // D-C7: 게시판이 일을 받을 수 있는가(down·offline이 아니다). dev2 promote가 본다 — 게시판이 서 있으면 게시는 posted로 기다린다(AC3-09)
    boardReady: (roomId: string) => { const pb = boardsMod?.publicBoard(roomId); return !!pb && pb.status !== 'down' && pb.status !== 'offline'; },
    agent: (id: string) => { const x = agents.get(id); return x ? { id: x.id, name: x.name, job: tx(jobLabel(x.job)), status: x.status, queuePaused: x.queuePaused, dismissedByUser: !!x.dismissedByUser } : null; },
  };
  const hooks = makeStoreHooks({
    agent: (id: string) => agents.get(id) ?? null,
    scheduled: (id: string) => !!boardsMod?.scheduler.has(id),
    failCounts: (questId: string, planKey: string) => questStore!.failCounts(questId, planKey),
    roomMembers: roomMembersOf,
  });
  questStore = createQuestStore({ dataDir: DATA_DIR, now: Date.now, setTimeout, clearTimeout, settings: boardSettingsNow, world, ...hooks });
  questStore.load();
  boardsMod = createBoards({
    store: questStore, dataDir: DATA_DIR, settings: boardSettingsNow,
    spawn: spawnBoard, kill: killBoard,
    writePrompt: (b: Board, text: string) => writePrompt(b, text, { quest: true }),
    writeCommand: (b: Board, cmd: string) => writePrompt(b, cmd), // 정비 명령('/clear'·'/compact')은 명령으로 들어가야 한다
    issueSecret: (roomId: string) => issueSecretIn(boardDir(roomId)), revokeSecret: (roomId: string) => revokeSecretIn(boardDir(roomId)),
    batchPrompt, t, promptRev: () => BOARD_PROMPT_REV, lang: getLang,
    log: (icon: string, msg: Text, extra?: { roomId?: unknown }) => log(null, icon, msg, 'info', extra || {}),
    broadcast: (board: External) => { broadcast({ type: 'board', board }); boardReadyChanged(board); },
    // D-C6: boards가 부른 store.countTurn·block(boardStalled 등)의 Result — 다른 도메인 결과와 같은 실행기로
    onDomain: (r: DomainResult) => runQuest(r),
    // 안내(상주 수 초과 등) → 화면 dev8 onBoardNotice
    notice: (n: object) => broadcast({ type: 'boardNotice', ...n }),
    env: process.env,
  });
  boardApi = createBoardApi({ store: questStore, boards: boardsMod, rosterOf, now: Date.now, settings: boardSettingsNow, integrate: integrator.integrate, assignGate: integrator.assignGate });
  for (const roomId of purgedRoomIds || []) { boardsMod.purge(roomId); questStore.purgeRoom(roomId); }
  // 11.8 ② 재시작 대조(11.9): 남은 하위 의뢰를 큐·doneTasks와 맞춘다. 출근 effects는 listen 뒤에 실행한다
  const rec: DomainResult | null | undefined = reconcileOnStart(questStore, agents, doneTasks, {}); // agents Map 그대로(dev6은 id로 찾는다)
  for (const ev of rec?.events || []) if (ev?.roomId) boardsMod.enqueue(ev.roomId, ev);
  for (const fx of rec?.effects || []) { if (fx?.t === 'summon') startupSummons.push(fx); else { try { runEffect(fx); } catch (e) { console.error(e); } } }
  watchdog = createWatchdog({ store: questStore, boards: boardsMod, agent: (id: string) => agents.get(id), emit: (r: DomainResult) => runQuest(r), env: process.env });
  // 7일 지난 종결 퀘스트는 아카이브로 (1시간마다, load 때 1번은 저장소가 한다) → 화면에서 뺀다
  setInterval(() => { for (const id of questStore!.archive()) broadcast({ type: 'questRemoved', id }); }, 60 * 60 * 1000).unref();
  syncBoards();
}

// 고용 직후 퀘스트 참여자 자동 추가 (11.19, 카드의 '고용하기' = hire{questId}) — dev2 store.onHired
function onHired(agent: Agent, roomId: string, questId: string | null) {
  if (!questStore) return;
  refreshBoardsPending();
  runQuest(questStore.onHired(agent.id, roomId, questId));
}

function handle(ws: WebSocket, msg: External) {
  const a = msg.id ? agents.get(msg.id) : undefined;
  // message: 메시지 객체 (화면이 번역한다)
  const err = (message: Text) => ws.send(JSON.stringify({ type: 'error', message, requestId: msg.requestId }));

  switch (msg.type) {
    case 'pickFolder': {
      // 고용 화면의 찾아보기: 이 컴퓨터의 기본 폴더 선택 창을 띄운다 (한 번에 하나만)
      const reply = (data: object) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'folderPicked', requestId: msg.requestId, ...data }));
      if (folderPicking) return reply({ error: m('err.pickBusy') });
      folderPicking = true;
      // 입력한 경로가 없으면 존재하는 가장 가까운 상위 폴더에서 시작한다
      let start = resolve(String(msg.path || '').trim() || DEFAULT_CWD);
      while (!existsSync(start) && dirname(start) !== start) start = dirname(start);
      pickFolder({ start, title: t('dir.title') })
        .then((path) => reply({ path }))
        .catch((e: Error) => reply({ error: m('err.pickFailed', { error: e.message }) }))
        .finally(() => { folderPicking = false; });
      return;
    }
    case 'hire': {
      const profile = readProfile(msg);
      if (profile.error) return err(profile.error);
      const { name } = profile;
      const roomId = liveRoomId(msg.roomId);
      if (!roomId) return err(m('room.err.notFound'));
      // 퀘스트 카드의 '고용하기'(11.13): 고용한 동료를 그 퀘스트 참여자로 자동 추가한다 — dev2 onHired 연결 때 쓴다
      const questId = typeof msg.questId === 'string' && msg.questId ? msg.questId.slice(0, 100) : null;
      if (roomFull(roomId, agents.values(), rooms)) return err(m('room.err.full', { max: ROOM_AGENTS_MAX }));
      const cwd = resolve(String(msg.cwd || '').trim() || DEFAULT_CWD);
      let worktree: Worktree | undefined; // { path, repo, branch, base } — 나중에 병합·정리할 때 쓴다
      try {
        if (!statSync(cwd).isDirectory()) return err(m('err.notDirectory'));
        if (msg.worktree) worktree = createWorktree(cwd, `${slugify(name)}-${randomBytes(2).toString('hex')}`);
      } catch (e) {
        return err(m('err.cwdPrepare', { error: (e as { stderr?: Buffer }).stderr?.toString() || (e as Error).message }));
      }
      const agent: Agent = {
        id: randomUUID(), ...profile, roomId, cwd: worktree?.path || cwd, ...(worktree && { worktree }),
        sessionId: randomUUID(), hasHistory: false, xp: 0, createdAt: Date.now(),
        status: 'offline', action: null, monster: null, waitingKind: null, waitingMessage: null, queue: [], queuePaused: null, currentTask: null, subagents: [], bgJobs: [],
      };
      agents.set(agent.id, agent);
      saveAgents();
      push(agent);
      ws.send(JSON.stringify({ type: 'hired', id: agent.id })); // 고용한 창에서만 새 에이전트를 바로 선택한다
      log(agent.id, '🎉', m('log.hired', { name, cls: jobLabel(profile.job) }), 'success');
      onHired(agent, roomId, questId);
      if (msg.saveJob && !profile.job.preset && !storeJob(profile.job as SavedJob)) err(m('err.jobSave'));
      summon(agent);
      break;
    }
    case 'updateAgent': {
      // 이름·직업·캐릭터·추가 지시 바꾸기. 모습은 바로 바뀌고, 지시는 다음 출근부터 적용된다 (시스템 프롬프트는 시작할 때 넣음)
      if (!a) return err(m('err.agentNotFoundDraft'));
      const profile = readProfile(msg);
      if (profile.error) return err(profile.error);
      const before = { name: a.name, job: a.job, hero: a.hero, role: a.role };
      Object.assign(a, profile);
      if (!persist(a)) { Object.assign(a, before); return err(m('err.saveFailed')); }
      if (msg.saveJob && !profile.job.preset && !storeJob(profile.job as SavedJob)) err(m('err.jobSave'));
      push(a);
      const promptChanged = JSON.stringify([before.job, before.role]) !== JSON.stringify([a.job, a.role]);
      // 기록이 있는 대화는 재출근해도 지시가 바뀌지 않는다(시스템 프롬프트 스냅샷) → 사실대로 안내한다
      log(a.id, '✏️', m(updateLogKey(a, { promptChanged, online: !!runtime.get(a.id) }), { name: a.name }));
      break;
    }
    case 'createRoom': {
      // 템플릿에서 만들면 rules·defaultCwd도 온다
      if (cwdMissing(msg.defaultCwd)) return err(m('room.err.cwdInvalid'));
      const res = roomChange(err, () => rooms.create(msg.name, { rules: msg.rules, defaultCwd: msg.defaultCwd, locks: msg.locks }));
      if (res?.room!.rules) logRules(res.room!); // 성공하면 room이 있다
      break;
    }
    case 'updateRoom': {
      const patch: Record<string, unknown> = {};
      if ('name' in msg) patch.name = msg.name;
      if ('rules' in msg) patch.rules = msg.rules;
      if ('defaultCwd' in msg) {
        if (cwdMissing(msg.defaultCwd)) return err(m('room.err.cwdInvalid'));
        patch.defaultCwd = msg.defaultCwd;
      }
      if ('locks' in msg) patch.locks = msg.locks;
      if ('bundleIds' in msg) patch.bundleIds = msg.bundleIds;
      if ('integration' in msg) patch.integration = msg.integration;
      const res = roomChange(err, () => rooms.update(String(msg.roomId), patch), String(msg.roomId));
      if (res?.ownRulesChanged) logRules(res.room!); // 성공하면 room이 있다
      if (res?.bundlesChanged) logBundles(res.room!);
      if (res?.locksChanged) logLocks(res.room!);
      if (res?.integrationChanged) {
        const integ = integrationOf(res.room!);
        log(null, '🔀', integ.mode === 'git'
          ? m('log.integMode', { room: res.room!.name, target: integ.branch || m('room.integBranchAuto'), verify: integ.verify || '-' })
          : m('log.integModeOff', { room: res.room!.name }), 'info', { roomId: res.room!.id });
      }
      break;
    }
    case 'createBundle':
      bundleChange(err, () => rooms.createBundle(msg.name, msg.rules), (b: { name: string }) => log(null, '🧩', m('log.bundleCreated', { bundle: b.name })));
      break;
    case 'updateBundle':
      bundleChange(err, () => rooms.updateBundle(String(msg.bundleId), { name: msg.name, rules: msg.rules }),
        (b: { name: string }, ids: string[]) => log(null, '🧩', m('log.bundleUpdated', { bundle: b.name, count: ids.length })));
      break;
    case 'deleteBundle':
      bundleChange(err, () => rooms.removeBundle(String(msg.bundleId)), (b: { name: string }, ids: string[]) => log(null, '🧩', m('log.bundleDeleted', { bundle: b.name, count: ids.length })));
      break;
    case 'setMapLayout': {
      const undo = rooms.checkpoint();
      const res: RoomResult = rooms.setLayout(msg.layout);
      if (res.error) return err(res.error);
      if (!res.changed) return;
      if (!rooms.save()) { undo(); return err(m('err.saveFailed')); }
      broadcastLayout();
      break;
    }
    case 'moveRoomPos': {
      // 지도 자유 배치: 방(로비 포함) 또는 사무소 카드('office')의 위치. 이력·로그 없음
      const id = String(msg.roomId);
      const undo = rooms.checkpoint();
      const res: RoomResult = rooms.setPos(id, msg.pos);
      if (res.error) return err(res.error);
      if (!res.changed) return;
      if (!rooms.save()) { undo(); return err(m('err.saveFailed')); }
      if (id === OFFICE_POS_ID) broadcastLayout(); else broadcastRooms();
      break;
    }
    case 'revertRoomRules': {
      const res = roomChange(err, () => rooms.revertRules(String(msg.roomId), { rev: revOf(msg.rev) }), String(msg.roomId));
      if (res?.rulesChanged) logRules(res.room!);
      break;
    }
    case 'updateOffice':
      officeChange(err, () => rooms.updateOffice({ rules: msg.rules }));
      break;
    case 'revertOffice':
      officeChange(err, () => rooms.revertOffice({ rev: revOf(msg.rev) }));
      break;
    case 'reorderRooms': {
      const undo = rooms.checkpoint();
      const res: RoomResult = rooms.reorder(Array.isArray(msg.ids) ? msg.ids.map(String) : null);
      if (res.error) {
        // 낡은 목록: 보낸 창에 최신 목록을 다시 보내 고쳐 그리게 한다
        err(res.error);
        return ws.send(JSON.stringify({ type: 'rooms', rooms: rooms.list() }));
      }
      if (!res.changed) return;
      if (!rooms.save()) { undo(); return err(m('err.saveFailed')); }
      broadcastRooms();
      break;
    }
    case 'saveRoomTemplate':
      templateChange(err, () => rooms.saveTemplate(String(msg.roomId), msg.name));
      break;
    case 'deleteRoomTemplate':
      templateChange(err, () => rooms.removeTemplate(String(msg.templateId)));
      break;
    case 'deleteRoom':
    case 'restoreRoom': {
      // 소속 동료가 로비로(삭제)·다시 그 방으로(복원) 바뀐다 → 퀘스트 정리 (11.1 #11, E13·D-Z14)
      const roomId = String(msg.roomId);
      const ids = [...agents.keys()];
      const beforeRooms = roomsOfAgents(ids);
      const res = roomChange(err, () => (msg.type === 'deleteRoom' ? rooms.remove(roomId) : rooms.restore(roomId)), roomId);
      if (res) membershipChanged(ids, beforeRooms, msg.type === 'deleteRoom' ? 'deleteRoom' : 'restore', roomId);
      break;
    }
    case 'moveAgent': {
      if (!a) return err(m('err.agentNotFoundDraft'));
      const roomId = liveRoomId(msg.roomId);
      if (!roomId) return err(m('room.err.notFound'));
      if ((a.roomId ?? LOBBY_ID) === roomId) return;
      if (roomFull(roomId, agents.values(), rooms, a)) return err(m('room.err.full', { max: ROOM_AGENTS_MAX }));
      const before = a.roomId;
      const beforeRooms = roomsOfAgents([a.id]);
      a.roomId = roomId;
      if (!persist(a)) { a.roomId = before; return err(m('err.saveFailed')); }
      push(a);
      membershipChanged([a.id], beforeRooms, 'move');
      break;
    }
    case 'deleteJob': {
      const i = savedJobs.findIndex((j) => j.id === msg.jobId);
      if (i < 0) return;
      const [gone] = savedJobs.splice(i, 1);
      if (!saveJobs()) { savedJobs.splice(i, 0, gone); return err(m('err.jobSave')); }
      broadcast({ type: 'jobs', jobs: savedJobs });
      break;
    }
    case 'summon': {
      if (!a) break;
      // 출근 중 questOnly 세션의 [보류 풀기](A-12)도 이 명령이다 — summon()은 PTY가 있으면 바로 돌아가므로 여기서 알리고 다음 의뢰를 꺼낸다(qa2)
      const wasQuestOnly = !!agentRt(a.id)?.questOnly;
      if (clearUserHold(a)) persist(a);
      if (wasQuestOnly || !runtime.get(a.id)) push(a);
      summon(a);
      if (wasQuestOnly) flushQueue(a);
      break;
    }
    case 'newConversation':
      // 지금까지의 대화를 잇지 않고 새 대화로 출근한다 (지시를 처음부터 새로 받는다). 출근 중이면 퇴근부터
      if (!a) return;
      if (runtime.get(a.id)) return err(m('agent.err.freshOnline', { name: a.name }));
      if (clearUserHold(a)) { persist(a); push(a); }
      summon(a, { fresh: true });
      break;
    case 'dismiss': {
      if (!a) break;
      // 사용자가 퇴근시킨 동료는 퀘스트가 다시 출근시키지 않는다 (11.19). 사용자가 출근·의뢰·재개하면 풀린다
      if (!a.dismissedByUser) { a.dismissedByUser = true; persist(a); }
      const rt = agentRt(a.id);
      if (rt) { rt.dismissed = true; rt.pty.kill(); }
      else push(a);
      break;
    }
    case 'fire':
      if (a) fireAgent(a, !!msg.cleanup);
      break;
    case 'mergePreview': {
      // 병합 창: 커밋·바뀐 파일·커밋 안 된 변경·충돌 예측
      if (!a?.worktree) return err(m('err.noWorktree'));
      try {
        const target = String(msg.target || '').trim() || defaultTarget(a.worktree);
        ws.send(JSON.stringify({ type: 'mergeInfo', id: a.id, requestId: msg.requestId, info: inspectWorktree(a.worktree, target) }));
      } catch (e) { return err(m('mergeFail.git', { error: (e as { stderr?: Buffer }).stderr?.toString() || (e as Error).message })); }
      break;
    }
    case 'mergeWorktree': {
      if (!a?.worktree) return err(m('err.noWorktree'));
      if (MERGE_BUSY.has(a.status)) return err(m('err.mergeBusy', { name: a.name }));
      const target = String(msg.target || '').trim();
      const { branch } = a.worktree;
      const res = mergeWorktree(a.worktree, target, {
        commitDirty: !!msg.commitDirty,
        commitMessage: t('merge.commitMsg', { name: a.name }),
        message: t('merge.mergeMsg', { branch, target, name: a.name }),
      });
      const reason = res.ok ? null : mergeFailMsg(res, a, target);
      ws.send(JSON.stringify({ type: 'mergeResult', id: a.id, requestId: msg.requestId, result: { ...res, message: reason } }));
      if (res.committed) log(a.id, '💾', m('log.wtCommitted', { name: a.name, commit: res.committed }));
      if (!res.ok) { log(a.id, '⚠️', m('log.mergeFailed', { name: a.name, target, reason }), 'warn'); break; }
      log(a.id, '🔀', m('log.merged', { name: a.name, branch, target, count: res.ahead, commit: res.commit }), 'success');
      cue(a, 'app.confirm');
      if (msg.fireAfter) fireAgent(a, true);
      break;
    }
    case 'resolveConflicts': {
      // 충돌 해결은 그 동료에게 의뢰로 맡긴다: 자기 브랜치에 대상 브랜치를 합치고 충돌을 풀어 커밋 → 다시 병합하면 깨끗하다
      if (!a?.worktree) return err(m('err.noWorktree'));
      const target = String(msg.target || '').trim();
      if (!target) return err(m('mergeFail.targetMissing', { branch: a.worktree.branch, target }));
      const wasDismissed = clearUserHold(a);
      a.queue.push({ id: randomUUID(), text: t('merge.resolvePrompt', { target, branch: a.worktree.branch }) });
      if (!persist(a)) { a.queue.pop(); if (wasDismissed) a.dismissedByUser = true; return err(m('err.saveFailed')); }
      log(a.id, '📮', m('log.resolveOrdered', { name: a.name, target }));
      if (!runtime.get(a.id)) summon(a);
      push(a);
      flushQueue(a);
      break;
    }
    case 'order': {
      if (!a) return err(m('err.agentNotFoundDraft'));
      const text = String(msg.text || '').trim();
      const requestId = String(msg.requestId || '').slice(0, 100);
      if (!text || text.length > 20000 || !requestId) return err(m('err.orderInvalid'));
      const r = enqueueOrder(a, text, requestId);
      if (r.error) return err(r.error);
      if (clearUserHold(a)) { persist(a); push(a); }
      ws.send(JSON.stringify({ type: 'orderAccepted', id: a.id, requestId, queueId: r.queueId }));
      if (r.duplicate) return;
      log(a.id, '📮', m(a.status === 'idle' ? 'log.ordered' : 'log.orderedQueued', { name: a.name, text: clip(text, 40) }));
      startOrder(a);
      break;
    }
    case 'confirmTask': {
      const task = doneTasks.find((t) => t.id === msg.taskId && t.agentId === a?.id);
      if (!a || !task || task.result !== 'review') return;
      a.rewardedTasks ||= [];
      const alreadyRewarded = a.rewardedTasks.includes(task.id);
      if (!alreadyRewarded) {
        a.xp += 5; a.rewardedTasks.push(task.id);
        if (!persist(a)) {
          a.xp -= 5; a.rewardedTasks.pop();
          return err(m('err.rewardSave'));
        }
      }
      task.result = 'done';
      task.confirmedAt = Date.now();
      if (!saveTasks()) {
        task.result = 'review'; delete task.confirmedAt;
        push(a);
        return err(m('err.doneSave'));
      }
      log(a.id, '🏆', m('log.confirmed', { name: a.name }), 'success');
      push(a);
      cue(a, 'app.confirm');
      broadcast({ type: 'doneTasks', doneTasks });
      break;
    }
    case 'cancelQueued':
      if (a) {
        a.queue = a.queue.filter((q) => q.id !== msg.queueId);
        if (!a.queue.length) a.queuePaused = null;
        persist(a); push(a);
      }
      break;
    case 'resumeQueue':
      if (!a?.queuePaused) return;
      a.queuePaused = null;
      clearUserHold(a);
      persist(a);
      log(a.id, '▶️', m('log.queueResumed', { name: a.name }));
      if (!runtime.get(a.id)) summon(a);
      push(a);
      flushQueue(a);
      break;
    case 'approve': {
      // 질문(AskUserQuestion)·외부 도구 입력에 Enter를 보내면 첫 선택지가 골라지므로 승인 버튼으로 답하지 않는다
      const rt = agentRt(a?.id);
      if (!a || !rt || a.status !== 'waiting' || NO_ENTER_KINDS.has(a.waitingKind ?? '')) return;
      if (a.waitingKind === 'trust') return acceptTrust(a, rt);
      rt.pty.write('\r');
      approved(a);
      break;
    }
    case 'deny':
    case 'interrupt': {
      const rt = agentRt(a?.id);
      if (!a || !rt || (msg.type === 'deny' && a.status !== 'waiting')) return;
      // 신뢰 거절: Esc(취소)로 Claude Code가 "신뢰하지 않음"으로 종료한다. 실행을 멈춘 것이 아니므로 Esc 정리 절차는 건너뛴다
      if (a.waitingKind === 'trust') { rt.pty.write('\x1b'); trustAnswered(a, rt, false); return; }
      rt.pty.write('\x1b');
      escSent(a, msg.type === 'deny');
      break;
    }
    case 'attach': {
      const rt = agentRt(a?.id);
      if (rt) rt.screen.snapshot((data) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'ptyReplay', id: msg.id, data })));
      else ws.send(JSON.stringify({ type: 'ptyReplay', id: msg.id, data: '' }));
      break;
    }
    case 'ptyInput': {
      const rt = agentRt(a?.id);
      if (!a || !rt) return;
      const data = String(msg.data);
      rt.pty.write(data);
      // 신뢰 화면은 터미널에서 화살표로 고를 수 있으므로 Enter 직전의 커서로 무엇을 골랐는지 판단한다
      if (a.waitingKind === 'trust') {
        if (data === '\r') trustAnswered(a, rt, trustCursor(screenText(rt.buffer)) === 'yes');
        else if (data === '\x1b') trustAnswered(a, rt, false);
        break;
      }
      // 터미널에서 직접 답한 경우도 hook이 없으니 키 입력으로 추정한다 (Esc 단독 = 거절·중단, Enter = 권한·계획 승인)
      if (data === '\x1b' && (a.status === 'working' || a.status === 'waiting')) escSent(a, a.status === 'waiting');
      else if (data === '\r' && a.status === 'waiting' && !NO_ENTER_KINDS.has(a.waitingKind ?? '')) { approved(a); }
      break;
    }
    case 'clearLogs': {
      // 실시간 로그 지우기: agentId가 있으면 그 동료의 기록만, 없으면 전부 지운다
      const agentId = typeof msg.agentId === 'string' ? msg.agentId : null;
      const kept = agentId ? logs.filter((e) => e.agentId !== agentId) : [];
      logs.splice(0, logs.length, ...kept);
      broadcast({ type: 'logsCleared', agentId });
      break;
    }
    case 'setLang': {
      // 화면에서 언어를 바꾸면 서버 언어도 따라 바꾸고 저장한다 (다음 출근부터 직업 지시·상태줄에 적용)
      const lang = normalizeLang(msg.lang);
      if (!lang || lang === getLang()) return;
      setLang(lang);
      try {
        mkdirSync(DATA_DIR, { recursive: true });
        writeFileAtomic(SETTINGS_FILE, JSON.stringify({ ...readSettings(), lang }, null, 2));
      } catch (e) { console.error(t('console.saveFail', { file: 'settings.json' }), (e as Error).message); }
      break;
    }
    case 'resize': {
      const cols = Math.max(20, Math.min(400, msg.cols | 0));
      const rows = Math.max(5, Math.min(200, msg.rows | 0));
      agentRt(a?.id)?.pty.resize(cols, rows);
      agentRt(a?.id)?.screen.resize(cols, rows);
      break;
    }
    // ── 게시판 (11.13). 동료 공용 조회(a)는 쓰지 않는다(11.1 #3) — roomId로 boards에서 찾는다
    case 'boardControl': case 'boardSetModel': case 'getBoardSettings': case 'setBoardSettings':
    case 'boardTrust': case 'boardAttach': case 'boardPtyInput': case 'boardResize':
      return handleBoard(ws, msg, err);
    default:
      if (QUEST_COMMANDS.includes(msg.type)) return handleQuestCommand(ws, msg);

  }
}

// ───────────────────────── HTTP ─────────────────────────
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.md': 'text/markdown; charset=utf-8',
};
const STATIC: Record<string, string> = {
  '/vendor/xterm.js': join(ROOT, 'node_modules/@xterm/xterm/lib/xterm.js'),
  '/vendor/xterm.css': join(ROOT, 'node_modules/@xterm/xterm/css/xterm.css'),
  '/vendor/addon-fit.js': join(ROOT, 'node_modules/@xterm/addon-fit/lib/addon-fit.js'),
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOST}`);

  if (req.method === 'POST' && url.pathname === '/hook') {
    if (req.headers['x-jimusho-token'] !== HOOK_TOKEN) {
      res.writeHead(403).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8'); // 조각 경계에서 UTF-8 멀티바이트 글자가 깨지지 않게 (StringDecoder)
    req.on('data', (c) => { body += c; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      const target = hookTarget(req.headers['x-agent-id']);
      let ev: External | null = null;
      try { ev = JSON.parse(body); } catch {}
      if (isBoard(target)) return boardHookRequest(target as Board, ev, res);
      const a = target as Agent | undefined;
      // 주입 3종은 메모리 값만으로 응답을 먼저 계산해 보낸다(그다음 onHook). 나머지는 지금처럼 204 먼저
      let reply: HookReply = { status: 204 };
      try {
        if (a && ev?.hook_event_name === 'PreToolUse') reply = lockGuard.reply(a, ev); // 잠금 없는 동료는 204 그대로 (S1)
        else if (a && ev) reply = injector.reply(a, ev);
      } catch (e) { console.error(t('console.hookError'), e); }
      if (reply.status === 200) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...(reply.nonce ? { 'x-jimusho-nonce': reply.nonce } : {}) }).end(reply.body);
      } else res.writeHead(204).end();
      if (!a) return;
      // 주입 블록이 너무 길면(모델에 일부만 갈 수 있다) 출근·대화당 한 번 경고. 출력은 자르지 않는다 (업무 계획 7, dev3 overLimit)
      if (reply.warnLength) log(a.id, '⚠️', m('log.injectTooLong', { name: a.name, length: reply.warnLength }), 'warn');
      // 잠금으로 막은 호출은 실행되지 않으므로 전투 연출·도구 수·소환 추적(onHook PreToolUse)에 넘기지 않고 로그만 남긴다
      if (reply.blocked) {
        const roomId = roomIdOf(a, rooms);
        // 원래 PreToolUse(ev)도 보관한다 — deny가 늦어 실제로 실행되면 그때 재생한다
        rememberBlocked(a, { id: ev!.tool_use_id, rule: reply.blocked.rule, room: reply.blocked.room, roomId, ev: ev! });
        log(a.id, '🔒', m('log.lockBlocked', { name: a.name, room: reply.blocked.room, tool: reply.blocked.rule }), 'warn', { roomId });
        return;
      }
      const late = blockedCall(a, ev);
      let lateSpawnId = null;
      if (late) {
        if (ev!.hook_event_name === 'PostToolUseFailure' || ev!.hook_event_name === 'PermissionDenied') return;
        if (ev!.hook_event_name === 'PostToolUse') {
          // deny가 늦어(emit 예산·서버 지연) 도구가 실제로 실행됐다 — 있는 그대로 반영하고 알린다
          // 건너뛴 PreToolUse를 먼저 재생해 도구 수·파일 목록·소환 추적(spawnModes)에 넣고, 아래에서 이 PostToolUse를 처리한다
          forgetBlocked(a, late);
          log(a.id, '🔒', m('log.lockLate', { name: a.name, room: late.room, tool: late.rule }), 'warn', { roomId: late.roomId });
          try { onHook(a, late.ev); } catch (e) { console.error(t('console.hookError'), e); }
          // 늦게 실행된 소환 호출: 재생한 PreToolUse가 넣은 소환 대기 항목은, 실제 SubagentStart가 이미 지나가 아무도 가져가지 않는다
          // → 아래 PostToolUse 처리(markAsyncSpawn이 그 항목을 읽는다) 뒤에 뺀다. 남겨 두면 다음 소환수가 bg를 잘못 물려받는다 (qa nit)
          if (isSpawnTool(late.ev)) lateSpawnId = ev!.tool_use_id;
        }
      }
      try { onHook(a, ev ?? JSON.parse(body)); } catch (e) { console.error(t('console.hookError'), e); push(a); }
      observeLater(a);
      if (lateSpawnId) dropSpawn(agentRt(a.id), lateSpawnId);
    });
    return;
  }

  // emit.js가 주입 블록을 stdout에 쓴 뒤 보내는 확인. 모르는 nonce도 204(멱등)
  if (req.method === 'POST' && url.pathname === '/hook-ack') {
    if (req.headers['x-jimusho-token'] !== HOOK_TOKEN) {
      res.writeHead(403).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8'); // 조각 경계에서 UTF-8 멀티바이트 글자가 깨지지 않게 (StringDecoder)
    req.on('data', (c) => { body += c; if (body.length > 1e4) req.destroy(); });
    // 갱신·저장·push를 끝낸 뒤 204 (emit.js가 0.5초에서 끊거나 응답 쓰기가 실패해도 반영은 이미 끝나 있다)
    req.on('end', () => {
      const a = hookTarget(req.headers['x-agent-id']);
      try {
        if (a && isBoard(a)) boardInjector.ack(a, JSON.parse(body)?.nonce);
        else if (a && injector.ack(a, JSON.parse(body)?.nonce)) { persist(a); push(a); }
      } catch {}
      try { res.writeHead(204).end(); } catch {}
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/status') {
    if (req.headers['x-jimusho-token'] !== HOOK_TOKEN) {
      res.writeHead(403).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8'); // 조각 경계에서 UTF-8 멀티바이트 글자가 깨지지 않게 (StringDecoder)
    req.on('data', (c) => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      res.writeHead(204).end();
      const a = hookTarget(req.headers['x-agent-id']);
      if (!a) return;
      if (isBoard(a)) { try { boardStatus(a, JSON.parse(body)); } catch (e) { console.error(t('console.statusError'), e); } return; }
      try { onStatus(a, JSON.parse(body)); } catch (e) { console.error(t('console.statusError'), e); }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === BOARD_API_PATH) {
    if (!boardApi) return res.writeHead(404).end();
    let body = '';
    req.setEncoding('utf8'); // 조각 경계에서 UTF-8 멀티바이트 글자가 깨지지 않게 (StringDecoder)
    req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => boardApiRequest(req, res, body));
    return;
  }

  // 퀘스트 결과·하위 보고 파일 받기 (11.13): sub.files에 있는 경로만, sub.cwd 기준 realpath 검사 (/artifacts와 같은 규칙)
  if (req.method === 'GET' && url.pathname.startsWith('/quest-artifacts/')) {
    const q = questStore?.get(decodeURIComponent(url.pathname.slice('/quest-artifacts/'.length))) as External | null | undefined;
    const sub = q?.subs?.find((x: External) => x.id === url.searchParams.get('sub'));
    const file = url.searchParams.get('path');
    if (!sub || !file || !sub.cwd || !sub.files?.includes(file)) return res.writeHead(404).end();
    try {
      const root = realpathSync(sub.cwd);
      const target = realpathSync(resolve(root, file));
      if (!target.startsWith(root + sep) || !statSync(target).isFile()) return res.writeHead(403).end();
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`, 'cache-control': 'no-store' });
      return res.end(readFileSync(target));
    } catch { return res.writeHead(404).end(); }
  }

  if (req.method === 'GET' && url.pathname.startsWith('/artifacts/')) {
    const task = doneTasks.find((t) => t.id === url.pathname.slice('/artifacts/'.length));
    const file = url.searchParams.get('path');
    if (!task || !file || !task.files?.includes(file)) return res.writeHead(404).end();
    try {
      const root = realpathSync(task.cwd);
      const target = realpathSync(resolve(root, file));
      if (!target.startsWith(root + sep) || !statSync(target).isFile()) return res.writeHead(403).end();
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`, 'cache-control': 'no-store' });
      return res.end(readFileSync(target));
    } catch { return res.writeHead(404).end(); }
  }

  if (req.method !== 'GET') return res.writeHead(405).end();

  // 활성 에셋 팩 (정규화된 manifest와 UI 스킨 CSS 변수)
  if (url.pathname === '/pack/manifest.json') {
    if (!activePack) return res.writeHead(503).end();
    res.writeHead(200, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
    return res.end(JSON.stringify(activePack));
  }
  if (url.pathname === '/pack/skin.css') {
    res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(activeSkin);
  }

  let file = STATIC[url.pathname];
  if (!file && url.pathname.startsWith('/packs/')) {
    // 팩 파일: packs/ 폴더 밖으로 나가는 경로는 막는다
    let rel: string;
    try { rel = decodeURIComponent(url.pathname.slice('/packs/'.length)); } catch { return res.writeHead(400).end(); }
    file = resolve(PACKS_DIR, rel);
    if (!file.startsWith(PACKS_DIR + sep) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end('not found');
  }
  if (!file) {
    const p = url.pathname === '/' ? '/index.html' : url.pathname;
    // .js는 빌드 결과(dist/public/), 나머지(html·css·이미지)는 원본 public/에서 찾는다
    const base = join(p.endsWith('.js') ? DIST : ROOT, 'public');
    file = resolve(join(base, p));
    if (!file.startsWith(base)) return res.writeHead(403).end();
  }
  if (!existsSync(file)) return res.writeHead(404).end('not found');
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
});

// 다른 웹사이트가 ws://127.0.0.1 로 붙어 PTY에 키 입력을 보내지 못하도록 Origin을 검사한다
wss = new WebSocketServer({
  server,
  verifyClient: ({ origin }: { origin?: string }) => !origin || origin === `http://${HOST}:${PORT}` || origin === `http://localhost:${PORT}`,
});

wss.on('connection', (ws) => {
  ws.send(JSON.stringify(snapshot()));
  ws.on('message', (raw) => {
    try { handle(ws, JSON.parse(String(raw))); } catch (e) { console.error(t('console.messageError'), e); if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: m('err.request') })); }
  });
});

loadAgents();
// 11.8 ① 30일 지난 방을 지우고 그 방 게시판 기록도 지운다
const purgedRooms = rooms.purge();
if (purgedRooms.length) rooms.save();
setupBoards(purgedRooms);
// ② 재시작 대조(11.9)는 P3에서 dev6 reconcileOnStart로 넣는다
server.listen(PORT, HOST, () => {
  console.log(t('console.listening', { url: `http://localhost:${PORT}` }));
  // ③ 게시판 첫 hook과 MCP hello가 서버에 닿아야 하므로 listen 뒤에 차례 출근
  try { boardsMod?.startAll(); } catch (e) { console.error(e); }
  if (questStore) {
    // 11.9: 대조가 고른 출근(참여 동료, questOnly)을 차례 출근 큐로 → 그다음 모든 동료 관찰(blocked 판정은 출근 예약 뒤)
    runQuest({ events: [], effects: startupSummons });
    startupSummons = [];
    for (const a of agents.values()) observeLater(a);
    watchdog?.start();
    startQuestIdleTimer();
  }
});

function shutdown() {
  try { boardsMod?.flushNow(); } catch {}
  try { watchdog?.stop(); } catch {}
  try { questStore?.close(); } catch {}
  for (const rt of runtime.values()) rt.pty.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
