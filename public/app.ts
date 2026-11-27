import { normalizeAgent } from './agent-state.js';
import { loadPack, createEngine } from './pack-engine.js';
import { renderMarkdown } from './markdown.js';
import { isWebKitIme, bridgeWebKitHangul } from './webkit-hangul.js';
import { initRoomUI, refreshRoomUI, roomChipHTML, onRoomError, onRoomFolderPicked, roomIsFull, roomAgentsMaxOf, roomName, LOBBY_ID } from './room-ui.js';
import { t, tx, loc, hasKey, getLang, setLang, normalizeLang, LOCALES } from './i18n.js';
import { createMap } from './map.js';
import { initRoomFilter } from './room-filter.js';
import { bgChipOf, bgJobsSectionHTML } from './bg-jobs-ui.js';
// 퀘스트 보기 (dev7). 이름 import 대신 모듈 객체로 받는다: 아직 없는 export(예: onQuestAck)가 있어도 화면 전체가 멈추지 않게
import * as questUi from './quest-ui.js';
import { openBoardSettings, refreshBoardSettings, onBoardSettingsAck } from './board-settings-ui.js';
import { countAlerts as countAlertsJs, cycleTargets, nextTarget, boardCounts, ACTIVE_QUEST } from './alerts.js'; // 6.1 알림 집계 · 확인 필요 순환 (순수 함수)
import type { Engine, EngineLane, Pack } from './pack-engine.js';
import type { Office, Bundle } from './room-ui.js';
import type { PosLike } from './map.js';
import type { Params } from './i18n.js';
import type { QuestState, QuestDeps } from './quest-ui.js';
import type { Send as BoardSend } from './board-settings-ui.js';
// quest-ui의 QAgent.job은 string으로 적혀 있지만 서버의 agent.job은 Job 객체다 — 값은 그대로 넘기고 타입만 맞춘다
const asQuestState = (state: AppState) => state as unknown as QuestState;
const questsEnabled = (state: AppState) => { try { return !!questUi.questsEnabled?.(asQuestState(state)); } catch { return false; } };

// xterm은 /vendor/의 전역 스크립트(index.html)다. 여기서 쓰는 만큼만 적는다
type XTerm = {
  cols: number; rows: number;
  open(el: HTMLElement): void; loadAddon(addon: unknown): void; write(data: string): void; reset(): void; focus(): void; paste(text: string): void; input(data: string): void;
  onData(cb: (d: string) => void): void; onResize(cb: (size: { cols: number; rows: number }) => void): void;
  attachCustomKeyEventHandler(cb: (e: KeyboardEvent) => boolean): void;
  hasSelection(): boolean; getSelection(): string; clearSelection(): void;
};
declare const Terminal: new (options: object) => XTerm;
declare const FitAddon: { FitAddon: new () => { fit(): void } };
const WEBKIT_IME = isWebKitIme(navigator.userAgent);

// $()는 index.html에 있는 요소만 부르고, 원래 JS처럼 null·요소 종류를 다시 확인하지 않는다 → 쓰는 속성을 한 타입에 모은다
//  closest·querySelector가 먼저 와야 그 결과도 El로 읽힌다 (교차 타입의 오버로드는 앞에서부터 고른다)
type El = { closest(s: string): El | null; querySelector(s: string): El | null; dataset: Record<string, string> }
  & HTMLElement & HTMLDialogElement & HTMLInputElement & { renderedHTML?: string; msg?: unknown };
type HireForm = HTMLFormElement & { elements: HTMLFormControlsCollection & { name: HTMLInputElement; role: HTMLInputElement } };

// 서버가 보내는 모양 중 이 화면이 읽는 필드 (나머지는 그대로 다른 모듈에 넘긴다)
export type Job = { preset?: string; name?: string; prompt?: string };
export type Agent = {
  id: string; name: string; status: string; hero: string; role?: string; job?: Job; roomId?: string;
  queue: { id: string; text: string }[]; queuePaused?: { reason: unknown } | null;
  currentTask?: { id: string; text: string; tools: number; startedAt: number; subtasks?: { done?: boolean; subject?: string }[] } | null;
  worktree?: { branch: string; path: string; repo?: string } | null;
  gitBranch?: { branch: string | null; detached: string | null; target: string | null } | null; context?: { used?: number | null } | null;
  action?: { kind?: string; text?: unknown } | null; monster?: string | null; subagents?: { type?: string }[];
  waitingMessage?: unknown; waitingKind?: string; questOnly?: boolean; heldPersonal?: unknown;
  [k: string]: unknown;
};
export type DoneTask = { id: string; agentId: string; result?: string; text: string; summary?: string; failReason?: string; files?: string[]; startedAt: number; endedAt: number; [k: string]: unknown };
export type LogEntry = { t: number; icon?: string; level?: string; text?: unknown; agentId?: string | null; [k: string]: unknown };
export type Room = { id: string; name?: string | null; [k: string]: unknown };
export type Quest = { id: string; roomId: string; status: string; title?: string; text?: string; [k: string]: unknown };
export type Board = { roomId: string; status?: string; [k: string]: unknown };
export type SavedJob = { id: string; name: string; prompt: string };
export type Msg = { type: string; [k: string]: unknown }; // 서버로 보내는 WS 명령
type Pending = { requestId: string; text: string; createdAt?: number };
export type AppState = {
  jobPresets: string[]; jobs: SavedJob[]; agents: Map<string, Agent>; rooms: Room[]; office: Office | null; roomTemplates: { name?: string; [k: string]: unknown }[];
  mapLayout: 'grid' | 'free'; officePos: PosLike | null; logs: LogEntry[]; doneTasks: DoneTask[]; selected: string | null; defaultCwd: string;
  connected: boolean; drafts: Record<string, string>; pending: Record<string, Pending>;
  orderView: string; panel: string; logAgent: boolean; unread: number; conn: { key: string; cls: string };
  quiet: boolean; panelsHidden: boolean; quests: Quest[]; boards: Board[]; features: { boards?: unknown; [k: string]: unknown }; boardSettings: { mode?: string; model?: string; [k: string]: unknown } | null;
  bundles?: Bundle[]; limits?: Record<string, unknown>;
};
type Lane = EngineLane & {
  action: HTMLElement; heroKey: string | null; monKey: string | null | undefined; fighting: boolean; active?: boolean; remove(): void;
  refs: EngineLane['refs'] & { bar: HTMLElement; avatar: HTMLElement; plate: HTMLElement; bgChip: HTMLElement; mBar: HTMLElement; mPlate: HTMLElement };
};
type SceneGeo = { size: number[]; grassTop: number; houseRight: number; questBoard?: { rect: number[]; url: string } };
// alerts.js(아직 JS)가 돌려주는 모양 중 이 화면이 읽는 필드
type RoomAlerts = { questBlocked: number; questReview: number; questWarn: number; boardAlert: boolean; boardStopped: boolean };
type Alerts = { needsYou: number; review: number; byRoom: Record<string, RoomAlerts>; reviewTasks: DoneTask[]; reviewQuests: { quest: Quest; tasks: DoneTask[] }[] };
const countAlerts = countAlertsJs as (input: object) => Alerts;
type WaitTarget = { kind: string; id: string; roomId: string };

// 오츠카레 사무소 프론트엔드: 서버 상태를 받아 게임 화면으로 그린다.
(() => {
  const $ = (s: string) => document.querySelector(s) as El;
  const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
  const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString(LOCALES[getLang() as keyof typeof LOCALES], { hour: '2-digit', minute: '2-digit', hour12: false });
  const fmtDur = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  // 상태 이름은 현재 언어로 읽는다 (label은 getter)
  const STATUS = Object.fromEntries(Object.entries({
    offline: '#6b7280', booting: '#93c5fd', idle: '#34d399', working: '#8ba8a0', waiting: '#fbbf24',
  }).map(([k, color]) => [k, { color, get label(): string { return t(`status.${k}`); } }]));
  // 직업(job)과 캐릭터(hero)는 따로 정한다 (server/jobs.js). 기본 직업은 언어별 이름, 사용자 직업은 적은 이름 그대로
  const jobLabel = (job: Job | undefined) => (job?.preset ? (hasKey(`class.${job.preset}`) ? t(`class.${job.preset}`) : job.preset) : job?.name || '');
  // 그림·연출은 모두 활성 에셋 팩(public/pack-engine.js)이 정한다. 몬스터 = 지금 처리 중인 하위 작업(서버 describe.js의 계약 키)
  let engine: Engine | null = null;
  const portraitImg = (hero: string, alt = '') => engine?.portraitHTML(hero, alt) || '';
  const thumbHTML = (hero: string) => `<span class="thumb">${portraitImg(hero)}</span>`;

  function readLocal<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem(key) as string) ?? fallback; } catch { return fallback; }
  }
  // 언어: 저장한 선택 → 브라우저 언어 → 영어
  setLang(normalizeLang(readLocal('jimusho.lang', null)) || normalizeLang(navigator.language) || 'en');
  const state: AppState = { jobPresets: [], jobs: [], agents: new Map(), rooms: [], office: null, roomTemplates: [], mapLayout: 'grid', officePos: null, logs: [], doneTasks: [], selected: null, defaultCwd: '',
    connected: false, drafts: readLocal('jimusho.drafts', {}), pending: readLocal('jimusho.pending', {}),
    orderView: 'order', panel: 'order', logAgent: false, unread: 0, conn: { key: 'conn.connecting', cls: '' },
    quiet: readLocal('jimusho.quiet', matchMedia('(prefers-reduced-motion: reduce)').matches),
    panelsHidden: readLocal('jimusho.panelsHidden', false),
    // 퀘스트 게시판 (기획서 11.13, contracts 1.3). 옛 서버·JIMUSHO_BOARDS=0이면 빈 값 → 퀘스트 기능을 숨긴다
    //  quests: PublicQuest[] · boards: PublicBoard[] · features: { boards: boolean } · boardSettings: 게시판 설정(없으면 null)
    //  quest-ui.js(dev7)·alerts.js·board-settings-ui.js가 이 객체를 그대로 읽는다
    quests: [], boards: [], features: {}, boardSettings: null };
  function persistDrafts() {
    try {
      localStorage.setItem('jimusho.drafts', JSON.stringify(state.drafts));
      localStorage.setItem('jimusho.pending', JSON.stringify(state.pending));
    } catch { $('#order-feedback').textContent = t('order.draftUnsaved'); }
  }
  const setHTML = (el: HTMLElement & { renderedHTML?: string }, html: string) => { if (el.renderedHTML !== html) { el.innerHTML = html; el.renderedHTML = html; } };
  const lanes = new Map<string, Lane>(); // id -> { hero, monster, action, refs, pos, timers } (pack-engine이 연출에 사용)
  let ws: WebSocket | undefined;

  // ───────── 연결 ─────────
  function connect() {
    ws = new WebSocket(`ws://${location.host}`);
    ws.onopen = () => setConn('conn.syncing', '');
    ws.onclose = () => { setConn('conn.lost', 'bad'); setTimeout(connect, 1500); };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  }
  const send = (msg: Msg) => {
    if (!state.connected || ws?.readyState !== 1) {
      if (!['resize', 'attach', 'ptyInput', 'setLang', 'boardAttach', 'boardPtyInput', 'boardResize'].includes(msg.type)) toast(t('toast.waitConn'));
      return false;
    }
    try { ws!.send(JSON.stringify(msg)); return true; }
    catch { setConn('conn.lost', 'bad'); return false; }
  };
  function setConn(key: string, cls: string) {
    state.connected = cls === 'ok';
    state.conn = { key, cls };
    const el = $('#conn'); el.textContent = t(key); el.className = `conn ${cls}`;
    renderConnection();
    refreshBoardSettings(state); // 열린 게시판 설정 창: 끊기면 읽기 전용, 다시 붙으면 snapshot 값으로
  }
  function renderConnection() {
    document.querySelectorAll<HTMLButtonElement>('[data-online]').forEach((el) => { el.disabled = !state.connected || el.hasAttribute('data-unavailable'); });
    const pending = state.selected ? state.pending[state.selected] : undefined;
    const order = document.querySelector<HTMLButtonElement>('[data-act=order]');
    if (order) { order.disabled = !state.connected || !!pending; order.textContent = t(pending ? 'order.pending' : 'order.submit'); }
    const retry = document.querySelector<HTMLButtonElement>('[data-act=retryOrder]');
    if (retry) { retry.hidden = !pending; retry.disabled = !state.connected; }
  }

  const roomLabel = (id: string) => roomName(state.rooms.find((r) => r.id === id) || { id }) || id; // 방 id → 보일 이름 (모르는 방은 id)
  const BOARD_PREFIX = 'board:'; // 게시판 담당 터미널 id (contracts 4절)
  const boardRoomOf = (id: unknown) => (typeof id === 'string' && id.startsWith(BOARD_PREFIX) ? id.slice(BOARD_PREFIX.length) : null);
  function upsertById<T extends Record<string, unknown>>(list: T[], item: T, key = 'id') {
    const i = list.findIndex((x) => x?.[key] === item[key]);
    if (i < 0) list.push(item); else list[i] = item;
  }

  // 퀘스트·게시판 방송 뒤: 퀘스트 보기를 다시 그린다 (상단 숫자·배지는 다음 커밋에서 alerts.js로)
  function onQuestState() {
    roomFilter.refresh(); renderStats(); renderGuild(); renderQuestBoard(); applyView(); map.render(); // 지도 방 카드 배지·📜 메뉴
    if ($('#reviews-dialog').open) renderReviews();
  }

  function onMessage(m: any) { // 서버 WS 메시지: 모양은 type마다 다르고 서버가 정한다
    switch (m.type) {
      case 'snapshot':
        setConn('conn.ok', 'ok');
        send({ type: 'setLang', lang: getLang() }); // 서버도 이 언어로 에이전트 직업 지시·상태줄을 만든다
        state.jobPresets = m.jobPresets || [];
        state.jobs = m.jobs || [];
        state.defaultCwd = m.defaultCwd;
        state.rooms = m.rooms || []; // 방 목록(삭제된 방 포함). 서버에 방 기능이 없으면 로비만 있다
        state.office = m.office ?? null; state.roomTemplates = m.roomTemplates || []; // 2단계: 사무소 규칙 · 사용자 방 템플릿
        state.mapLayout = m.mapLayout === 'free' ? 'free' : 'grid'; state.officePos = m.officePos ?? null; // 3단계: 지도 자유 배치 (모든 탭 공유)
        state.features = m.features && typeof m.features === 'object' ? m.features : {}; // 퀘스트 게시판 (옛 서버면 빈 값)
        state.quests = Array.isArray(m.quests) ? m.quests : []; state.boards = Array.isArray(m.boards) ? m.boards : []; state.boardSettings = m.boardSettings ?? null;
        state.bundles = m.bundles || []; state.limits = m.limits || {}; // 3단계: 규칙 묶음 · 서버 한도(effectiveTotal 등) — public/room-ui.js·bundle-ui.js
        if (folderPick.reqId) { folderPick.reqId = null; setPicking(false); } // 재연결 전 요청의 응답은 오지 않는다
        state.doneTasks = m.doneTasks;
        state.agents = new Map(m.agents.map((a: Agent) => [a.id, normalizeAgent(a, state.doneTasks)]));
        state.logs = m.logs;
        state.doneTasks = m.doneTasks;
        if (state.selected && !state.agents.has(state.selected)) state.selected = null;
        // 처음 고를 동료는 방 필터(보기)에 보이는 동료부터: 헤더와 화면이 다른 방을 가리키지 않게 (U-16)
        if (!state.selected && m.agents[0]) state.selected = ([...state.agents.values()].find((a) => roomFilter.agentVisible(a)) || m.agents[0]).id;
        for (const l of lanes.values()) l.remove();
        lanes.clear();
        renderAll();
        $('#log').innerHTML = '';
        state.logs = [];
        m.logs.forEach(addLog);
        state.unread = 0; updateLogButton();
        for (const [id, pending] of Object.entries(state.pending)) {
          if (state.agents.has(id)) send({ type: 'order', id, text: pending.text, requestId: pending.requestId });
          else { delete state.pending[id]; persistDrafts(); }
        }
        break;
      case 'agent':
        state.agents.set(m.agent.id, normalizeAgent(m.agent, state.doneTasks));
        if (!state.selected) state.selected = m.agent.id;
        renderAll();
        break;
      case 'hired': // 방금 고용한 에이전트로 포커스를 옮겨, 명령이 다른 에이전트에게 가지 않게 한다
        if (state.agents.has(m.id)) select(m.id);
        break;
      case 'agentRemoved':
        state.agents.delete(m.id);
        lanes.get(m.id)?.remove();
        lanes.delete(m.id);
        if (state.selected === m.id) state.selected = state.agents.keys().next().value ?? null;
        if (merge.id === m.id && $('#merge-dialog').open) $('#merge-dialog').close();
        renderAll();
        break;
      case 'folderPicked': if (!onRoomFolderPicked(m)) onFolderPicked(m); break; // 방 설정의 기본 폴더 고르기 응답은 room-ui.js
      case 'mergeInfo': onMergeInfo(m); break;
      case 'mergeResult': onMergeResult(m); break;
      case 'jobs':
        state.jobs = m.jobs;
        if ($('#hire-dialog').open) renderJobPicker();
        break;
      case 'rooms': // 파티 카드 방 칩·방 설정 저장 안내도 갱신
        state.rooms = m.rooms || []; map.render(); renderParty(); refreshRoomUI();
        roomFilter.refresh(); renderLogNote(); break; // 방 필터 목록·선택 (빈 방이 지워지면 전체로 → 전장·로그는 refresh가 다시 그린다, G2-F1)
      case 'office': state.office = m.office ?? null; map.render(); renderParty(); refreshRoomUI(); break; // 지도 사무소 카드 · 파티 칩 ↻ · 사무소 규칙 패널
      case 'roomTemplates': state.roomTemplates = m.templates || []; map.render(); renderParty(); refreshRoomUI(); break; // 방 만들기 템플릿 목록 · 방 설정 템플릿 저장 안내
      case 'bundles': state.bundles = m.bundles || []; renderParty(); refreshRoomUI(); break; // 방 설정 묶음 목록 · 묶음 관리 창 (public/bundle-ui.js)
      case 'mapLayout': state.mapLayout = m.layout === 'free' ? 'free' : 'grid'; state.officePos = m.officePos ?? null; map.render(); break; // 지도 자유 배치·사무소 카드 자리
      // 퀘스트 게시판 방송 (기획서 11.13). W0: 상태만 갱신 — 화면 연결은 W1(dev7 renderQuests, dev8 알림)
      case 'quest': if (m.quest?.id) { upsertById(state.quests, m.quest); onQuestState(); } break;
      case 'questRemoved': state.quests = state.quests.filter((q) => q.id !== m.id); onQuestState(); break;
      case 'board': if (m.board?.roomId) { upsertById(state.boards, m.board, 'roomId'); onQuestState(); } break;
      case 'boardSettings': state.boardSettings = m.settings ?? null; onQuestState(); refreshBoardSettings(state); break;
      case 'boardSettingsAck': if (!onResidentAck(m)) onBoardSettingsAck(m); break; // 설정 창 저장 결과 (보낸 창에만)
      case 'boardNotice': onBoardNotice(m); break; // 6.7 상주 권장 기준 초과 안내 (D-B2, 서버 프로세스당 1번)
      case 'questAck': try { questUi.onQuestAck?.(m); } catch (e) { console.error('onQuestAck', e); } break;
      case 'log': addLog(m.entry); break;
      case 'logsCleared':
        state.logs = m.agentId ? state.logs.filter((e) => e.agentId !== m.agentId) : [];
        renderLogs();
        break;
      case 'cue': engine?.play(m, lanes.get(m.id), state.agents.get(m.id)); break;
      case 'doneTasks':
        state.doneTasks = m.doneTasks;
        for (const [id, agent] of state.agents) state.agents.set(id, normalizeAgent(agent, state.doneTasks));
        renderAll();
        break;
      case 'pty': if (term.id === m.id) term.xt.write(m.data); break;
      case 'ptyReplay': if (term.id === m.id) { term.xt.reset(); term.xt.write(m.data); } break;
      case 'orderAccepted': {
        const pending = state.pending[m.id];
        if (!pending || pending.requestId !== m.requestId) break;
        if (state.drafts[m.id] === pending.text) {
          state.drafts[m.id] = '';
          if (state.selected === m.id && $('#order-text')) $('#order-text').value = '';
        }
        delete state.pending[m.id];
        persistDrafts();
        $('#order-feedback').textContent = t('order.accepted');
        renderConnection();
        break;
      }
      case 'error':
        if (m.requestId && m.requestId === merge.reqId) { merge.reqId = null; merge.busy = false; setMergeStatus(m.message, 'bad'); renderMerge(); }
        if (m.requestId) for (const [id, pending] of Object.entries(state.pending)) {
          if (pending.requestId === m.requestId) delete state.pending[id];
        }
        onRoomError(m); // 방 설정 패널이 보낸 요청이면 '저장하는 중…'을 바로 풀고 이유를 패널에 적는다
        persistDrafts(); renderConnection(); toast(tx(m.message)); map.showError(tx(m.message), m); break;
    }
  }

  // ───────── 렌더링 ─────────
  function renderAll() {
    roomFilter.refresh(); // 전장·로그 방 필터 (public/room-filter.js) — 방이 사라졌으면 먼저 전체로
    renderLogNote(); // 선택·소속이 바뀌면 '선택한 동료만' 안내도 갱신
    renderStats();
    renderParty();
    renderField();
    renderOrder();
    renderQuestBoard();
    renderGuild();
    renderConnection();
    renderSelection();
    applyView();
    if ($('#merge-dialog').open) renderMerge(); // 동료 상태(작업 중 등)에 따라 병합 버튼을 잠근다
    if ($('#reviews-dialog').open) renderReviews(); // 의뢰 완료를 누르거나 새 결과가 오면 팝업도 바로 갱신
    refreshRoomUI(); // 방 설정·받는 지시 보기·고용 창 방 목록 (public/room-ui.js)
    map.render(); // 지도가 열려 있으면 동료 상태·소속을 바로 반영 (public/map.js)
  }

  // 알림 집계(public/alerts.js). 기능이 꺼지면 퀘스트·게시판은 세지 않는다 → 옛 서버에서는 예전 숫자와 같다
  const alertInput = () => {
    const on = questsEnabled(state);
    return { agents: state.agents, rooms: state.rooms, doneTasks: state.doneTasks, quests: on ? state.quests : [], boards: on ? state.boards : [] };
  };
  function renderStats() {
    const list = [...state.agents.values()]; // 게시판 담당은 동료 목록에 없다 → 작업 중 n/총원에 들지 않는다 (6.1)
    $('#stat-active').textContent = String(list.filter((a) => a.status === 'working').length);
    $('#stat-total').textContent = String(list.length);
    $('#stat-done').textContent = String(state.doneTasks.filter((t) => t.result === 'done').length);
    const { needsYou, review } = countAlerts(alertInput());
    $('#waiting-count').textContent = String(needsYou);
    $('#btn-waiting').disabled = !needsYou;
    $('#btn-waiting').classList.toggle('needs-attention', !!needsYou);
    $('#review-count').textContent = String(review);
    $('#btn-reviews').disabled = !review;
  }

  // ───────── 파티: 카드 ✏️(정보 수정) · 일괄 해고/퇴근 ─────────
  // 일괄 처리 모드: null(평소) | 'fire' | 'dismiss'. 체크한 동료 id는 party.picked
  const party: { mode: string | null; picked: Set<string> } = { mode: null, picked: new Set() };
  // 퇴근은 출근한(오프라인이 아닌) 동료만 대상
  const partyEligible = (a: Agent) => party.mode !== 'dismiss' || a.status !== 'offline';
  function setPartyMode(mode: string | null | undefined) {
    party.mode = mode && party.mode !== mode ? mode : null;
    party.picked.clear();
    renderParty(); renderConnection();
  }
  // 고르기 창을 Esc·취소·배경 클릭 등 어떤 방법으로 닫아도 고르기 모드를 끝낸다
  $('#party-pick').addEventListener('close', () => { if (party.mode) setPartyMode(null); });

  function renderPartyTools() {
    const T = (key: string, params?: Params) => esc(t(key, params));
    // 머리 오른쪽: 모드 버튼 두 개는 항상 같은 자리에 둔다 (누른 모드는 눌린 모양)
    const modeBtn = (mode: string, cls: string, key: string) => `<button class="btn small ${cls}" data-party="mode" data-mode="${mode}" aria-pressed="${party.mode === mode}" data-online>${T(key)}</button>`;
    $('#party-tools').innerHTML = state.agents.size ? modeBtn('dismiss', '', 'party.dismissMode') + modeBtn('fire', 'danger', 'party.fireMode') : '';
    // 고르는 중에는 파티 칸을 건드리지 않고 큰 고르기 창(#party-pick)을 띄운다 (카드가 아래로 밀리지 않게)
    const dlg = $('#party-pick');
    if (!party.mode) { if (dlg.open) dlg.close(); return; }
    const fire = party.mode === 'fire';
    const list = partyList();
    const n = party.picked.size;
    const anyEligible = list.some(partyEligible);
    const kind = fire ? 'danger' : 'warn';
    dlg.classList.toggle('fire', fire);
    $('#party-pick-title').textContent = t(fire ? 'party.fireMode' : 'party.dismissMode');
    $('#party-pick-hint').textContent = t(fire ? 'party.pickFire' : 'party.pickDismiss');
    $('#party-pick-grid').innerHTML = list.map((a) => {
      const st = STATUS[a.status];
      const eligible = partyEligible(a), picked = party.picked.has(a.id);
      const cls = ['pick-card', picked && 'picked', !eligible && 'ineligible', a.status === 'offline' && 'off'].filter(Boolean).join(' ');
      return `<div role="checkbox" tabindex="${eligible ? 0 : -1}" aria-checked="${picked}" aria-disabled="${!eligible}" aria-label="${esc(t('party.pick', { name: a.name }))}" class="${cls}" data-pick-id="${a.id}" style="--st:${st.color}">
        <span class="pick-check" aria-hidden="true">${picked ? '✔' : ''}</span>
        <div class="portrait">${portraitImg(a.hero, engine?.heroName(a.hero) || '')}</div>
        <div class="name">${esc(a.name)}</div>
        <div class="sub">${esc(jobLabel(a.job))}</div>
        <div class="sub status-label"><i class="dot" style="background:${st.color}"></i>${st.label}</div>
      </div>`;
    }).join('');
    $('#party-pick-actions').innerHTML = `<button class="btn ${kind}" data-party="selected" data-online${n ? '' : ' data-unavailable'}>${T(fire ? 'party.fireSelected' : 'party.dismissSelected', { count: n })}</button>`
      + `<button class="btn ${kind}" data-party="all" data-online${anyEligible ? '' : ' data-unavailable'}>${T(fire ? 'party.fireAll' : 'party.dismissAll')}</button>`
      + `<button class="btn" data-party="cancel">${T('party.cancel')}</button>`;
    if (!dlg.open) dlg.showModal();
  }

  // 한 명 해고 (worktree 동료는 폴더와 브랜치도 지울지 묻는다. 병합 안 된 커밋이 있는 브랜치는 서버가 남긴다)
  function fireOne(a: Agent) {
    if (!confirm(t('ctl.fireConfirm', { name: a.name }))) return false;
    const cleanup = !!a.worktree && confirm(t('ctl.fireCleanupConfirm', { branch: a.worktree.branch, path: a.worktree.path }));
    send({ type: 'fire', id: a.id, cleanup });
    return true;
  }

  // 고른 동료들을 한꺼번에 해고하거나 퇴근시킨다
  function runPartyAction(ids: string[]) {
    const list = ids.map((id) => state.agents.get(id)).filter((a): a is Agent => !!a && partyEligible(a));
    if (!list.length) return;
    if (!(party.mode === 'fire' ? fireMany(list) : dismissMany(list))) return;
    party.mode = null; party.picked.clear();
    renderParty(); renderConnection();
  }
  // 여러 명 해고·퇴근·출근 (파티 일괄 처리와 지도 방 ⋯ 메뉴가 같이 쓴다). room: 방 일괄이면 확인 문구에 방 이름. 취소하면 false
  const namesOf = (list: Agent[]) => list.map((a) => a.name).join(', ');
  function fireMany(list: Agent[], room: string | null = null) {
    if (list.length === 1 && !room) return fireOne(list[0]);
    const p = { count: list.length, names: namesOf(list), room };
    if (!confirm(t(room ? 'map.fireRoomConfirm' : 'party.fireManyConfirm', p))) return false;
    const wts = list.filter((a) => a.worktree);
    const cleanup = wts.length > 0 && confirm(t('party.fireManyCleanupConfirm', { count: wts.length, names: wts.map((a) => `${a.name} (${a.worktree!.branch})`).join('\n') }));
    for (const a of list) send({ type: 'fire', id: a.id, cleanup: cleanup && !!a.worktree });
    return true;
  }
  function dismissMany(list: Agent[], room: string | null = null) {
    const p = { count: list.length, names: namesOf(list), room };
    if (!confirm(t(room ? 'map.dismissRoomConfirm' : 'party.dismissManyConfirm', p))) return false;
    for (const a of list) send({ type: 'dismiss', id: a.id });
    return true;
  }
  function summonMany(list: Agent[], room: string) {
    if (!confirm(t('map.summonRoomConfirm', { count: list.length, names: namesOf(list), room }))) return false;
    for (const a of list) send({ type: 'summon', id: a.id });
    return true;
  }
  // 지도 방 ⋯ 메뉴의 일괄 작업 (public/map.js roomBatchTargets가 대상을 고른다)
  function roomBatch(kind: string, list: Agent[], room: string) {
    if (!state.connected) { toast(t('toast.waitConnInput')); return; }
    const run = ({ summon: summonMany, dismiss: dismissMany, fire: fireMany } as Record<string, (list: Agent[], room: string) => boolean>)[kind];
    if (run?.(list, room)) { party.picked.clear(); renderParty(); renderConnection(); }
  }

  // 파티 패널 클릭 처리. 처리했으면 true
  function handlePartyClick(e: Event) {
    const tg = (e.target as El) as El;
    const edit = tg.closest('[data-edit-agent]');
    if (edit) { if (state.agents.has(edit.dataset.editAgent)) openHire(edit.dataset.editAgent); return true; }
    const hold = tg.closest('[data-release-hold]'); // 보류 풀기: 사람이 출근시킨 것으로 → questOnly 해제 (서버 11.1 #14)
    if (hold) { if (state.agents.has(hold.dataset.releaseHold)) send({ type: 'summon', id: hold.dataset.releaseHold }); return true; }
    const tool = tg.closest('[data-party]');
    if (tool) {
      const act = tool.dataset.party;
      if (act === 'mode') setPartyMode(tool.dataset.mode);
      else if (act === 'cancel') setPartyMode(null);
      else if (act === 'selected') runPartyAction([...party.picked]);
      else if (act === 'all') runPartyAction(partyList().map((a) => a.id)); // 지금 파티 칸에 보이는(거르는 방 소속) 동료만
      return true;
    }
    if (!party.mode) return false;
    // 고르기 창의 카드를 누르면 체크를 바꾼다. 창 바깥(배경)을 누르면 닫는다
    const dlg = $('#party-pick');
    if ((tg as unknown) === dlg) { dlg.close(); return true; }
    const card = tg.closest('.pick-card[data-pick-id]');
    if (!card) return false;
    const a = state.agents.get(card.dataset.pickId);
    if (a && partyEligible(a)) {
      if (party.picked.has(a.id)) party.picked.delete(a.id); else party.picked.add(a.id);
      renderParty(); renderConnection();
    }
    return true;
  }

  // 파티 칸에 보일 동료: 퀘스트 바 방 필터로 고른 방에 속한 동료만 (전체면 모두, public/room-filter.js)
  const partyList = () => [...state.agents.values()].filter((a) => roomFilter.agentVisible(a));
  function renderParty() {
    const list = partyList();
    $('#party-count').textContent = `(${list.length})`;
    if (party.mode && !list.length) party.mode = null;
    for (const id of [...party.picked]) {
      const a = state.agents.get(id);
      if (!a || !partyEligible(a) || !roomFilter.agentVisible(a)) party.picked.delete(id); // 다른 방으로 옮겼거나 필터를 바꾸면 체크도 푼다
    }
    renderPartyTools();
    const box = $('#party');
    box.innerHTML = list.map((a) => {
      const st = STATUS[a.status];
      const editLabel = esc(t('party.editX', { name: a.name }));
      // 카드 안에 버튼(✏️ 정보 수정)을 넣으려고 카드는 div[role=button]으로 그린다 (button 안에 button은 둘 수 없다)
      const corner = `<button type="button" class="card-edit" data-edit-agent="${a.id}" data-online title="${editLabel}" aria-label="${editLabel}">✏️</button>`;
      const cls = ['card', a.id === state.selected && 'selected', a.status === 'offline' && 'off'].filter(Boolean).join(' ');
      return `<div role="button" tabindex="0" aria-pressed="${a.id === state.selected}" aria-label="${esc(a.name)} · ${esc(st.label)}" class="${cls}" data-id="${a.id}" style="--st:${st.color}">
        ${corner}
        <i class="dot" style="background:${st.color}" title="${st.label}"></i>
        <div class="portrait">${portraitImg(a.hero, engine?.heroName(a.hero) || '')}</div>
        <div class="name">${esc(a.name)}</div>
        <div class="sub">${esc(jobLabel(a.job))}</div>
        <div class="sub status-label"><span class="nw">${st.label}</span>${a.queue.length ? ` · <span class="nw">${esc(t('party.queued', { count: a.queue.length }))}</span>` : ''}</div>
        ${questOnlyHTML(a)}
        ${roomChipHTML(a)}
      </div>`;
    }).join('') + hireCardHTML();
    updatePartyOverflow();
  }
  // 넓은 화면의 파티 줄은 한 줄 가로 스크롤이다. 스크롤바가 겹쳐 그려지는 환경(macOS·터치 등)에서도 카드가 더 있다는 것을
  // 알 수 있게, 넘친 쪽 끝을 흐리게 하고(.more-left·.more-right) 세로 휠을 가로 스크롤로 바꾼다 (U-11)
  function updatePartyOverflow() {
    const box = $('#party');
    const max = box.scrollWidth - box.clientWidth;
    box.classList.toggle('more-left', max > 1 && box.scrollLeft > 1);
    box.classList.toggle('more-right', max > 1 && box.scrollLeft < max - 1);
  }
  $('#party').addEventListener('scroll', updatePartyOverflow, { passive: true });
  new ResizeObserver(updatePartyOverflow).observe($('#party'));
  $('#party').addEventListener('wheel', (e: WheelEvent) => {
    const box = $('#party');
    if (e.shiftKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || box.scrollWidth <= box.clientWidth || getComputedStyle(box).flexWrap !== 'nowrap') return;
    box.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  // 작업 브랜치 (서버 gitBranch): '⎇ 브랜치 → 병합 대상'. 의뢰 패널 제목에만 붙인다. git 폴더가 아니면 그리지 않는다
  function branchChipHTML(a: Agent) {
    const g = a.gitBranch;
    if (!g) return '';
    const branch = g.branch || t('party.branchDetached', { hash: g.detached || '?' });
    const title = g.target ? t('party.branchTargetTitle', { branch, target: g.target }) : t('party.branchTitle', { branch });
    return `<span class="branch-chip" title="${esc(title)}" aria-label="${esc(title)}"><span class="branch-name">⎇ ${esc(branch)}</span>${g.target ? `<span class="branch-target">→ ${esc(g.target)}</span>` : ''}</span>`;
  }
  // 퀘스트로만 출근한 동료(11.19 questOnly): '📜 퀘스트로 출근 · 개인 의뢰 n건 보류' + [보류 풀기] = 기존 summon (11.13)
  //  heldPersonal이 아직 없는 서버면 건수 없이. 기능이 꺼져 있거나 고르는 중이면 그리지 않는다
  function questOnlyHTML(a: Agent) {
    if (!a.questOnly || !questsEnabled(state)) return '';
    const n = Number(a.heldPersonal) || 0;
    const text = n ? t('qb.shell.questOnlyHeld', { count: n }) : t('qb.shell.questOnly');
    return `<div class="sub quest-only">${esc(text)} <button type="button" class="btn small" data-release-hold="${esc(a.id)}" data-online title="${esc(t('qb.shell.releaseHoldHint'))}">${esc(t('qb.shell.releaseHold'))}</button></div>`;
  }
  // 방 필터가 걸려 있으면 그 방에 고용한다는 것을 카드에 적는다
  function hireCardHTML() {
    const roomId = hireDefaultRoom();
    const label = roomId === LOBBY_ID && roomFilter.value() === 'all' ? t('party.hire') : t('party.hireIn', { room: roomName(state.rooms.find((r) => r.id === roomId)) });
    const full = roomFullText(roomId);
    return `<button type="button" class="card add" id="btn-hire" data-online${full ? ` title="${esc(full)}"` : ''}><span><b>＋</b>${esc(label)}</span></button>`;
  }

  // ───────── 장면 배치 ─────────
  // 배경 이미지를 페이지 뒤 전체에 cover 크기로 깔고(왼쪽·아래 기준 → 길드 건물과 풀밭 유지),
  // 유닛 영역(#field-zone)이 이미지의 어느 % 구간에 보이는지 계산해 그 안의 풀밭에 유닛을 세운다.
  // 배경 이미지 기준 위치(%)는 팩 scene에서 온다: grassTop = 풀밭이 시작되는 높이, houseRight = 길드 건물 오른쪽 끝
  // 언어별 배경(scene.byLang)이 있으면 그 그림의 크기·기준 위치를 쓴다 (그림 자체는 /pack/skin.css가 <html lang>으로 바꾼다)
  const sceneGeo = (): SceneGeo => (engine?.scene?.byLang as Record<string, SceneGeo> | undefined)?.[getLang()] || engine?.scene || { size: [2, 1], grassTop: 40, houseRight: 0 };
  // maxSc 등은 layoutScene이 채운다 (slotsFor는 zone이 생긴 뒤에만 계산한다)
  const geo = { zone: null, unitH: 7, plateH: 2.5 } as { zone: { l: number; r: number; t: number; b: number } | null; unitH: number; plateH: number; maxSc: number; minSc: number; scaleStep: number; w: number; h: number; centerX: number; edge: number };

  const MAX_ZOOM = 1.2; // 넓은 화면에서 아래 레터박스를 줄이려고 허용하는 최대 확대 (1 = 확대 없음)
  function layoutScene() {
    const clip = $('#scene-clip'), scene = $('#scene');
    const docW = document.documentElement.clientWidth;
    const zr = $('#field-zone').getBoundingClientRect();
    const zoneTop = zr.top + scrollY, zoneBottom = zr.bottom + scrollY;
    // 장면(배경 전체)은 원본 비율을 지킨 채 다 보이게 그린다. 늘려 확대하거나 잘라내지 않고, 남는 곳은 검은 레터박스(html 배경).
    //  - 넓은 화면: 페이지 높이(최소 유닛 영역 아래까지) 안에 맞추고 가로 가운데·위쪽 기준. 화면 비율에 따라 양옆 또는 아래가 빈다 (아래는 MAX_ZOOM만큼 줄임)
    //  - 좁은 화면(세로 배치): 유닛 영역이 배경 비율 상자(style.css)라 그 상자에 맞춘다
    const narrow = docW <= 900;
    const coverH = narrow ? zoneBottom + 10 : Math.max(innerHeight, zoneBottom + 10);
    const [imgW, imgH] = sceneGeo().size, ratio = imgW / imgH;
    // 화면이 배경보다 세로로 길면(일반 16:9·16:10 모니터) 아래 레터박스가 커지므로,
    // 화면 폭의 MAX_ZOOM배까지는 키워 아래를 더 덮는다. 넘치는 부분은 전장 오른쪽 끝을 잘라 길드 건물을 남긴다
    const w = narrow ? docW : Math.min(coverH * ratio, docW * MAX_ZOOM), h = w / ratio;
    const left = Math.max(0, (docW - w) / 2), top = narrow ? zoneBottom - h : 0;
    clip.style.width = `${docW}px`;
    clip.style.height = `${coverH}px`;
    scene.style.width = `${w}px`;
    scene.style.left = `${left}px`;
    scene.style.top = `${top}px`;
    document.body.style.setProperty('--house-w', `${left + (sceneGeo().houseRight / 100) * w}px`);

    const toX = (px: number) => ((px - left) / w) * 100, toY = (py: number) => ((py - top) / h) * 100;
    const u = Math.min(w / 100, docW * 0.0075); // CSS의 --u와 동일
    // 화면에 맞는 기본 배율을 정하고, 줄 수에 따른 완만한 축소는 slotsFor에서 적용한다.
    // 실제 배율은 인원수에 맞춰 slotsFor에서 정한다(다 안 들어가면 한 단계씩 줄임)
    const spriteScale = 0.7;
    geo.maxSc = (u < 8.5 ? 1.25 : u < 18 ? 2.25 : 3.25) * spriteScale;
    geo.minSc = geo.maxSc * 0.8;
    geo.scaleStep = geo.maxSc * 0.05;
    geo.w = w;
    geo.centerX = toX(docW / 2);
    geo.h = h;
    geo.plateH = (24 / h) * 100;            // 발 아래 이름표 높이
    geo.edge = ((12 * u + 16) / w) * 100;   // 몬스터 아래 행동 설명(최대 폭 24u)의 절반 — 오른쪽 끝에서 잘리지 않게
    geo.zone = { l: toX(zr.left), r: toX(zr.right), t: toY(zoneTop), b: toY(zoneBottom) };
    renderField();
  }

  // calm = 아무도 싸우지 않음: 몬스터 자리가 비니 동료 무리를 전장 가운데로 옮긴다 (전투가 시작되면 왼쪽으로 걸어간다)
  function slotsFor(n: number, calm = false) {
    const z = geo.zone;
    if (!z || !n) return [];
    const xa = Math.max(z.l, sceneGeo().houseRight) + 3, xr = Math.min(z.r, 100) - Math.max(4, geo.edge || 0);
    const span = Math.max(10, xr - xa);
    const heroL = xa + (calm ? span * 0.3 : 0), heroR = heroL + span * 0.4, monL = xa + span * 0.58, monR = xr;
    // 위에서부터 3·2·3 포메이션. 8명을 넘으면 같은 패턴을 반복한다.
    const formation = [3, 2, 3];
    // 빈 자리도 남겨 두어 1~8명 사이에서는 기존 에이전트의 좌표가 바뀌지 않는다.
    const rowCounts = Array.from({ length: Math.ceil(n / 8) * 3 }, (_, row) => formation[row % 3]);
    const centerX = geo.centerX ?? (z.l + z.r) / 2;
    const middleSlots = [0.25, 0.75].sort((a, b) =>
      Math.abs(heroL + (heroR - heroL) * a - centerX) - Math.abs(heroL + (heroR - heroL) * b - centerX));
    // 공간이 부족하면 기본 크기의 5%씩, 최대 20%까지만 축소한다.
    let sc = geo.maxSc || 1, top = 0, bot = 0, perCol;
    for (;;) {
      geo.unitH = ((70 * sc + 16) / geo.h) * 100; // 발 위로 올라가는 높이: 스프라이트(투명 여백 제외) + 체력바
      top = Math.max(z.t + geo.unitH + 1, sceneGeo().grassTop + 2);
      bot = Math.max(top, Math.min(z.b, 100) - geo.plateH - 1.5); // 유닛 영역이 장면 아래로 넘쳐도 풀밭 안에 세운다
      perCol = Math.max(1, Math.floor((bot - top) / (geo.unitH + geo.plateH + 0.5) + 1e-6) + 1);
      const minSc = geo.minSc || 1;
      if (sc <= minSc || rowCounts.length <= perCol) break;
      sc = Math.max(minSc, sc - geo.scaleStep);
    }
    // 실제로 채워진 줄이 늘어날 때마다 15%씩 추가 축소한다.
    // 빈 자리를 예약한 3줄 자체는 인원 증가로 계산하지 않는다.
    const remainder = (n - 1) % 8 + 1;
    const occupiedRows = Math.floor((n - 1) / 8) * 3 + (remainder <= 3 ? 1 : remainder <= 5 ? 2 : 3);
    const rowScale = Math.max(0.7, 1 - (occupiedRows - 1) * 0.15);
    sc = Math.max(geo.maxSc * 0.7, sc * rowScale);
    // 발 위치는 위에서 계산한 고정 좌표를 유지하고 그림 크기만 줄인다.
    geo.unitH = ((70 * sc + 16) / geo.h) * 100;
    $('#scene').style.setProperty('--s', String(sc));
    const rows = rowCounts.length;
    const rowGap = rows > 1 ? (bot - top) / (rows - 1) : 0;
    return rowCounts.flatMap((count, row) => Array.from({ length: count }, (_, col) => {
      // 둘째 줄은 고정된 두 자리 중 화면 중앙에 가까운 자리를 먼저 채운다.
      const x = count === 3 ? col / 2 : middleSlots[col];
      const hy = rows === 1 ? (top + bot) / 2 : top + rowGap * row;
      return { hx: heroL + (heroR - heroL) * x, hy, mx: monL + (monR - monL) * x, my: hy - 0.5 };
    })).slice(0, n);
  }
  // 머리 줄 높이가 바뀌면 유닛 영역 크기는 그대로여도 위치가 밀리므로 함께 본다
  const sceneObserver = new ResizeObserver(layoutScene);
  sceneObserver.observe($('#field-zone')); sceneObserver.observe($('.stage-head'));
  window.addEventListener('resize', layoutScene);

  function renderField() {
    const scene = $('#scene');
    // 방 필터에 걸린 동료만 전장에 세운다. 빠진 동료의 유닛은 치운다(cue는 유닛이 없으면 재생하지 않는다)
    const shown = [...state.agents.values()].filter((a) => roomFilter.agentVisible(a));
    for (const [id, l] of lanes) if (!shown.some((a) => a.id === id)) { l.remove(); lanes.delete(id); }
    const empty = shown.length === 0;
    const slots = slotsFor(shown.length, !shown.some(isFighting));
    $('#empty-field').textContent = t(state.agents.size ? 'filter.emptyRoom' : 'scene.empty');
    $('#empty-field').classList.toggle('hidden', !empty);
    scene.classList.toggle('no-agents', empty);
    shown.forEach((a, i) => {
      let lane = lanes.get(a.id);
      if (!lane) {
        const hero = document.createElement('div');
        hero.className = 'unit hero';
        hero.dataset.id = a.id;
        hero.tabIndex = 0; hero.setAttribute('role', 'button');
        hero.innerHTML = `<div class="hpbar"><span class="tag">AI</span><span class="bar"><i></i></span></div>
          <div class="summon" aria-hidden="true"><div class="summon-art"></div></div><div class="avatar"></div><div class="name-row"><div class="plate"></div><span class="bg-chip" hidden></span></div><div class="badge"></div>`;
        const monster = document.createElement('div');
        monster.className = 'unit monster gone';
        monster.dataset.id = a.id; // 더블클릭하면 이 몬스터와 싸우는(작업 중인) 동료의 터미널을 연다
        monster.innerHTML = `<div class="hpbar"><span class="bar"><i></i></span></div><div class="mon-art" role="img"></div><div class="plate"></div>`;
        const action = document.createElement('div');
        action.className = 'action-text';
        scene.append(hero, monster, action);
        const q = (el: HTMLElement, s: string) => el.querySelector(s) as HTMLElement;
        lane = {
          hero, monster, action, heroKey: null, monKey: null, fighting: false, timers: new Set(),
          remove() { engine?.cancel(this); hero.remove(); monster.remove(); action.remove(); },
          refs: {
            bar: q(hero, '.bar i'), avatar: q(hero, '.avatar'), summon: q(hero, '.summon'), plate: q(hero, '.plate'), bgChip: q(hero, '.bg-chip'), badge: q(hero, '.badge'),
            mBar: q(monster, '.bar i'), mArt: q(monster, '.mon-art'), mPlate: q(monster, '.plate'),
          },
        };
        lanes.set(a.id, lane);
      }
      if (!slots[i]) return; // 배치 계산 전
      lane.pos = slots[i];
      updateLane(lane, a);
    });
  }

  function isFighting(a: Agent) { return !!a.currentTask && (a.status === 'working' || a.status === 'waiting'); }

  function place(el: HTMLElement, x: number, y: number) {
    el.style.setProperty('--x', String(x));
    el.style.setProperty('--y', String(y));
    el.style.setProperty('--z', String(Math.round(y * 10)));
  }

  function updateLane(lane: Lane, a: Agent) {
    const { refs, hero, monster, action } = lane, pos = lane.pos!;
    const st = STATUS[a.status];
    place(hero, pos.hx, pos.hy);
    place(monster, pos.mx, pos.my);
    monster.classList.toggle('selected', a.id === state.selected);
    action.classList.toggle('selected', a.id === state.selected);
    // 현재 행동 설명은 몬스터 이름표 바로 아래에 붙인다 (다른 유닛과 겹치지 않게)
    action.style.left = `${pos.mx}%`;
    action.style.top = `${pos.my + geo.plateH + 0.6}%`;

    // 작업 중이던 장면이 끝나면 남은 지연 연출(공격 이펙트 등)을 취소한다. 이후 오는 cue(예: Stop)는 그대로 재생된다
    const active = a.status === 'working' && !!a.currentTask;
    if (lane.active && !active) engine?.cancel(lane);
    lane.active = active;
    hero.classList.toggle('selected', a.id === state.selected);
    if (lane.heroKey !== a.hero) {
      refs.avatar.innerHTML = engine?.heroHTML(a.hero) || '';
      lane.heroKey = a.hero;
    }
    engine?.applyState(lane, a);
    refs.plate.textContent = a.name;
    hero.querySelector('.tag')!.textContent = st.label;
    // HP = 남은 컨텍스트 (100 − 사용률). 아직 모르면 가득 찬 채 흐리게
    const used = a.context?.used;
    const hp = used == null ? 100 : 100 - used;
    refs.bar.style.width = `${hp}%`;
    refs.bar.style.background = hp > 50 ? '#4ade80' : hp > 20 ? '#facc15' : '#ef4444';
    refs.bar.parentElement!.classList.toggle('dim', used == null || a.status === 'offline');
    const hpText = used == null ? t('hero.hpUnknown') : t('hero.hp', { hp, used });
    refs.bar.parentElement!.title = hpText;
    // 턴이 끝난 뒤에도 도는 백그라운드 작업: 이름표 옆 칩 (몬스터 자리는 비어 있을 수 있어 캐릭터에 붙인다)
    const chip = bgChipOf(a);
    refs.bgChip.hidden = !chip.count;
    refs.bgChip.textContent = chip.text;
    refs.bgChip.title = chip.title;
    hero.title = t('hero.title', { name: a.name, cls: jobLabel(a.job), status: st.label, hp: hpText }) + (chip.count ? ` · ⚙️ ${chip.summary}` : '');
    hero.setAttribute('aria-label', hero.title);
    hero.setAttribute('aria-pressed', String(a.id === state.selected));
    refs.mBar.parentElement!.hidden = true;

    const fighting = isFighting(a);
    monster.classList.toggle('gone', !fighting);
    if (fighting) {
      const key = a.monster;
      if (lane.monKey !== key || !refs.mArt.firstChild) { // 키가 처음부터 비어 있어도(null === null) 한 번은 그린다
        // 교체 연출은 팩의 PreToolUse 이벤트(monster swap)가 맡는다
        refs.mArt.innerHTML = engine?.monsterHTML(key) || '';
        lane.monKey = key;
      }
      const monName = engine?.monsterName(key) || '';
      refs.mArt.setAttribute('aria-label', monName);
      monster.title = a.currentTask?.text ? t('mon.task', { monster: monName, text: a.currentTask.text }) : monName;
      // 남은 작업량을 알 수 없으므로 가상의 체력/진행률은 표시하지 않는다.
      refs.mPlate.textContent = `${monName ? `${monName} · ` : ''}${t(a.status === 'waiting' ? 'mon.waiting' : 'mon.fighting')}`;
      action.textContent = a.status === 'waiting' ? `${refs.badge.textContent || '❗'} ${tx(a.waitingMessage) || t('mon.needsCheck')}` : tx(a.action?.text);
    } else {
      action.textContent = a.status === 'booting' ? t('lane.booting') : a.status === 'idle' && a.queue.length ? `${a.queuePaused ? '⏸️' : '⏳'} ${t(a.queuePaused ? 'lane.queuePaused' : 'lane.queue', { count: a.queue.length })}` : '';
    }
  }

  function renderGuild() {
    const waiting = [...state.agents.values()].filter((a) => a.status === 'waiting');
    // 길드 ❗: 승인 대기 동료(기존) + 게시판 담당 확인 대기·정지(사용자 정지 제외, 6.1 표)
    const boardAlert = questsEnabled(state) && state.boards.some((b) => boardCounts(b).alert);
    $('#recept-bubble').classList.toggle('hidden', waiting.length === 0 && !boardAlert);
    renderBoardNpc();
    $('#guild-msg').textContent = waiting.length
      ? t('guild.waiting', { names: waiting.map((a) => a.name).join(', '), count: waiting.length })
      : !state.agents.size ? t('guild.welcome')
      : [...state.agents.values()].some((a) => a.status === 'working') ? t('guild.working')
      : [...state.agents.values()].every((a) => a.status === 'offline') ? t('guild.allOff')
      : t('guild.idle');
  }

  // 게시판 오브젝트 (6.1): 길드 쪽(recept-bubble과 같은 층)의 게시판 담당 — 모습은 NPC 접수원, 이름은 '게시판 담당'.
  //  지금 방 필터의 게시판을 보인다(전체 = 로비). 누르면 그 방의 📜 퀘스트 보기로. 기능이 꺼지면 숨긴다
  //  index.html(dev7 소유)에 자리를 두지 않고 여기서 만든다
  const BOARD_NPC_STATE: Record<string, string[]> = { working: ['thinking', 'qb.shell.npcThinking'], booting: ['thinking', 'qb.shell.npcBooting'], sleeping: ['sleep', 'qb.shell.npcSleeping'] };
  function renderBoardNpc() {
    let el = $('#board-npc');
    if (!el) {
      el = document.createElement('button') as unknown as El;
      el.type = 'button'; el.id = 'board-npc'; el.className = 'board-npc hidden';
      $('#recept-bubble').after(el);
      el.addEventListener('click', () => { const r = el.dataset.roomId; if (r) goQuest(r); });
    }
    const f = roomFilter.value();
    const roomId = !f || f === 'all' ? LOBBY_ID : f;
    const b = questsEnabled(state) ? state.boards.find((x) => x.roomId === roomId) : null;
    el.classList.toggle('hidden', !b);
    if (!b) { el.dataset.roomId = ''; return; }
    const c = boardCounts(b);
    const [kind, key] = c.alert ? ['alert', 'qb.shell.npcNeedsYou'] : c.stopped ? ['stopped', 'qb.shell.npcStopped'] : BOARD_NPC_STATE[b.status as string] || ['idle', 'qb.shell.npcIdle'];
    const label = t('qb.shell.npcLabel', { room: roomLabel(roomId), state: t(key) });
    const bubble = kind === 'alert' ? '❗' : kind === 'stopped' ? '🔴' : kind === 'sleep' ? '💤' : kind === 'thinking' ? t(key) : '';
    // 그 방 퀘스트 표시(D-U7): 방이 로비뿐이면 방 필터가 숨겨져 📜❗·📜▤를 볼 곳이 여기뿐이다 (게시판 상태는 말풍선이 보인다)
    const q = countAlerts(alertInput()).byRoom[roomId];
    const need = q ? q.questBlocked + q.questWarn : 0, review = q ? q.questReview : 0;
    const marks = [need && ['blocked', '❗', t('qb.shell.badgeBlocked', { count: need })], review && ['review', '▤', t('qb.shell.badgeReview', { count: review })]].filter(Boolean) as string[][];
    // 팩이 scene.questBoard를 주면 배경 속 게시판 자리에 그 그림을 덮어 그리고 그 자리를 누르게 한다. 없으면 📜 상자
    const art = sceneGeo().questBoard;
    el.classList.toggle('art', !!art);
    if (art) { const [x, y, w, h] = art.rect; el.style.cssText = `left:${x}%;top:${y}%;width:${w}%;height:${h}%`; } else el.style.cssText = '';
    const sign = art ? `<img class="board-npc-art spr" src="${esc(art.url)}" alt="" draggable="false">` : '<span class="board-npc-sign">📜</span>';
    setHTML(el, `<span class="board-npc-face" aria-hidden="true">${sign}</span>${bubble ? `<span class="board-npc-bubble ${kind}" aria-hidden="true">${esc(bubble)}</span>` : ''}`
      + (marks.length ? `<span class="board-npc-marks" aria-hidden="true">${marks.map(([c, m]) => `<i class="${c}">${m}</i>`).join('')}</span>` : ''));
    el.dataset.roomId = roomId; el.dataset.kind = kind;
    const full = [label, ...marks.map((m) => m[2])].join(' · ');
    el.setAttribute('aria-label', full); el.title = full;
  }

  // 선택한 동료 요약(머리 줄): 이름·상태 + 확인 요청 > 진행 중 과업 > 행동·대기 문구 순으로 한 줄
  function renderSelection() {
    const a = state.agents.get(state.selected as string);
    const title = $('#quest-title');
    const task = a?.status !== 'waiting' && a?.currentTask?.text;
    title.title = task || '';
    title.innerHTML = a
      ? `${thumbHTML(a.hero)}<strong>${esc(a.name)}</strong><span class="status-chip ${a.status}">${STATUS[a.status].label}</span><span class="selection-detail${task ? ' has-task' : ''}">${esc(task ? t('quest.current', { text: task }) : tx(a.action?.text) || (a.status === 'idle' && bgChipOf(a).count ? `⚙️ ${bgChipOf(a).summary}` : t(a.status === 'waiting' ? 'sel.waitingDefault' : 'sel.idleDefault')))}</span>`
      : `<strong>${esc(t('sel.first'))}</strong><span class="selection-detail">${esc(t('sel.firstSteps'))}</span>`;
    updateTimers();
  }

  // 퀘스트 보기(public/quest-ui.js, dev7) — 길드 📜를 누르면 여는 팝업(#quest-dialog). 기능이 꺼지면(옛 서버·JIMUSHO_BOARDS=0) 팝업을 닫는다.
  //  quest-ui 쪽 예외가 있어도 나머지 화면은 그대로 그린다
  function renderQuestBoard() {
    if (!questsEnabled(state) && $('#quest-dialog').open) $('#quest-dialog').close();
    try { questUi.renderQuests?.(asQuestState(state)); } catch (e) { console.error('renderQuests', e); }
  }

  // 퀘스트 팝업 제목 (D-U10): "📜 '<방>' 퀘스트" — 지금 방 필터의 게시판 (전체 = 로비)
  function renderQuestTitle() {
    const f = roomFilter.value();
    $('#quest-dialog-title').textContent = t('qb.shell.questPanelTitle', { room: roomLabel(!f || f === 'all' ? LOBBY_ID : f) });
  }

  function applyView() {
    document.body.dataset.panel = state.panel;
    document.body.dataset.orderView = state.orderView;
    renderQuestTitle();
    document.querySelectorAll<HTMLElement>('button[data-panel]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.panel === state.panel && (state.panel !== 'order' || button.dataset.view === state.orderView))));
    document.querySelectorAll<HTMLElement>('button[data-order-view]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.orderView === state.orderView)));
    document.body.classList.toggle('quiet-motion', state.quiet);
    $('#btn-motion').setAttribute('aria-pressed', String(state.quiet));
    $('#btn-motion').textContent = t(state.quiet ? 'top.motionQuiet' : 'top.motionNormal');
    document.body.classList.toggle('panels-hidden', state.panelsHidden);
    $('#btn-panels').setAttribute('aria-expanded', String(!state.panelsHidden));
    $('#btn-panels').textContent = t(state.panelsHidden ? 'top.panelsShow' : 'top.panelsHide');
  }

  function renderOrder() {
    const body = $('#order-body');
    const a = state.agents.get(state.selected as string);
    $('#order-target').innerHTML = a ? `→ ${esc(a.name)} ${branchChipHTML(a)}` : '';
    $('#results-target').textContent = a ? `→ ${a.name}` : '';
    if (!a) {
      body.innerHTML = `<p class="hint">${esc(t('order.firstHint'))}</p><button class="btn primary" id="btn-hire-first" data-online>${esc(t('order.firstHire'))}</button>`;
      body.dataset.for = ''; $('#results-body').innerHTML = `<p class="hint">${esc(t('result.emptyNoAgent'))}</p>`; return;
    }
    if (body.dataset.for !== a.id) {
      body.dataset.for = a.id;
      body.innerHTML = `
        <div data-slot="permission"></div>
        <label class="input-label" for="order-text">${esc(t('order.label', { name: a.name }))}</label>
        <textarea id="order-text" rows="3" maxlength="20000" placeholder="${esc(t('order.placeholder'))}"></textarea>
        <div class="row order-actions">
          <button class="btn primary" data-act="order" data-online>${esc(t('order.submit'))}</button>
          <button class="btn small" data-act="retryOrder" data-online hidden>${esc(t('order.retry'))}</button>
          <button class="btn" data-act="terminal" data-online>${esc(t('order.terminal'))}</button>
          <span class="agent-controls" data-slot="controls"></span>
        </div>
        <p class="hint input-help">${esc(t('order.help'))}</p>
        <div data-slot="detail"></div>`;
      $('#order-text').value = state.drafts[a.id] || '';
    }
    const permission = body.querySelector('[data-slot=permission]')!;
    const T = (key: string, params?: Params) => esc(t(key, params));
    // 버튼을 제목 줄에 둔다: 하단 패널(210px)에서 내용이 길어도 승인·거절이 잘리지 않게 (U-06)
    const request = (aria: string, title: string, message: string, hint: string, buttons: string) => `<section class="task waiting perm-request" aria-label="${T(aria)}"><div class="perm-head"><strong>${T(title)}</strong><div class="row">${buttons}</div></div><p class="request-message">${esc(tx(a.waitingMessage) || t(message))}</p><p class="hint">${T(hint)}</p></section>`;
    setHTML(permission, a.status === 'waiting' && a.waitingKind === 'trust'
      ? request('req.trustAria', 'req.trustTitle', 'req.trustTitle', 'req.trustHint', `<button class="btn primary" data-act="approve" data-online>${T('req.trustYes')}</button><button class="btn small" data-act="deny" data-online>${T('req.trustNo')}</button><button class="btn small" data-act="terminal" data-online>${T('req.permOpen')}</button>`)
      : a.status === 'waiting' && a.waitingKind === 'elicitation'
      ? request('req.elicitAria', 'req.elicitTitle', 'req.checkTerminal', 'req.elicitHint', `<button class="btn primary" data-act="terminal" data-online>${T('req.elicitOpen')}</button><button class="btn small" data-act="deny" data-online>${T('req.cancel')}</button>`)
      : a.status === 'waiting' && a.waitingKind === 'question'
      ? request('req.questionAria', 'req.questionTitle', 'req.questionCheck', 'req.questionHint', `<button class="btn primary" data-act="terminal" data-online>${T('req.questionOpen')}</button><button class="btn small" data-act="deny" data-online>${T('req.skip')}</button>`)
      : a.status === 'waiting' ? request('req.permAria', 'req.permTitle', 'req.checkTerminal', 'req.permHint', `<button class="btn primary" data-act="terminal" data-online>${T('req.permOpen')}</button><button class="btn small" data-act="approve" data-online>${T('req.approve')}</button><button class="btn small" data-act="deny" data-online>${T('req.deny')}</button>`) : '');
    setHTML(body.querySelector('[data-slot=controls]')!, `${a.status === 'working' ? `<button class="btn warn" data-act="interrupt" data-online>${T('ctl.interrupt')}</button>` : ''}<button class="btn" data-act="${a.status === 'offline' ? 'summon' : 'dismiss'}" data-online>${T(a.status === 'offline' ? 'ctl.summon' : 'ctl.dismiss')}</button><button class="btn" data-act="edit" data-online>${T('ctl.edit')}</button>${a.worktree ? `<button class="btn" data-act="merge" data-online title="${esc(a.worktree.branch)}">${T('ctl.merge')}</button>` : ''}<button class="btn danger" data-act="fire" data-online>${T('ctl.fire')}</button>`);
    const subtasks = a.currentTask?.subtasks || [];
    const doneSubtasks = subtasks.filter((s) => s.done).length;
    const taskMeta = a.currentTask ? [t('task.tools', { count: a.currentTask.tools }), subtasks.length && t('task.todos', { done: doneSubtasks, total: subtasks.length }), a.subagents?.length && t('task.summons', { count: a.subagents.length })].filter(Boolean).join(' · ') : '';
    let html = a.currentTask ? `<div class="section-label">${T('task.running', { text: tx(a.action?.text) || t('task.workingDefault') })}</div><div class="task running"><div class="t-head"><span>${esc(taskMeta)}</span><span data-since="${a.currentTask.startedAt}"></span></div><div class="task-text">${esc(a.currentTask.text)}</div>${subtasks.length ? `<ul class="subtask-list">${subtasks.map((s) => `<li class="${s.done ? 'done' : ''}">${s.done ? '✅' : '▫️'} ${esc(s.subject || t('task.todoDefault'))}</li>`).join('')}</ul>` : ''}</div>` : '';
    if (!a.currentTask && a.subagents?.length) html += `<p class="hint">${T('task.summonsLeft', { count: a.subagents.length })}</p>`;
    // 턴이 끝난 뒤에도 도는 백그라운드 셸·Monitor: 쉬는 것처럼만 보이지 않게 목록과 안내를 보여 준다
    html += bgJobsSectionHTML(a);
    if (a.queue.length && a.queuePaused) html += `<div class="task waiting queue-paused"><div class="t-head"><strong>${T('queue.paused')}</strong><button class="btn primary small" data-act="resumeQueue" data-online>${T('queue.resume')}</button></div><p class="hint">${T('queue.pausedHint', { reason: a.queuePaused.reason })}</p></div>`;
    if (a.queue.length) html += `<div class="section-label">${T('queue.title')}</div>` + a.queue.map((q) => `<div class="task"><div class="t-head"><span>${T('queue.item')}</span><button class="btn small" data-act="cancelQueued" data-qid="${q.id}" data-online>${T('queue.cancel')}</button></div><div class="task-text">${esc(q.text)}</div></div>`).join('');
    setHTML(body.querySelector('[data-slot=detail]')!, html);
    const tasks = state.doneTasks.filter((d) => d.agentId === a.id);
    const resultsBig = $('#results-dialog').open; // 크게 보기에서는 요약과 파일을 처음부터 펼쳐 둔다
    const resultHTML = tasks.length ? tasks.map((d) => resultCardHTML(d, { open: resultsBig })).join('') : `<p class="hint">${T('result.empty')}</p>`;
    setHTML($('#results-body'), resultHTML);
    renderConnection(); updateTimers();
  }

  // 의뢰 결과 카드 한 장. 의뢰 패널·결과 크게 보기·결과 검토 팝업이 같이 쓴다.
  // agentId를 주면 버튼이 '선택된 동료'가 아니라 그 동료를 대상으로 동작한다 (여러 동료의 결과를 한 화면에 모을 때)
  const RESULT_KEYS: Record<string, string> = { review: 'result.review', done: 'result.done', interrupted: 'result.interrupted', replaced: 'result.replaced', failed: 'result.failed' };
  // 실패한 과업은 실패 이유를 첫 줄로 보여 준다 (예전 기록은 summary에 이미 문장이 들어 있다)
  const summaryOf = (d: DoneTask) => [d.failReason && t('result.failedBecause', { reason: d.failReason }), d.summary].filter(Boolean).join('\n\n') || t('result.noSummary');
  function resultCardHTML(d: DoneTask, { open = false, agentId = '' } = {}) {
    const T = (key: string, params?: Params) => esc(t(key, params));
    const target = agentId ? ` data-agent-id="${esc(agentId)}"` : '';
    const files = (d.files || []).length
      ? `<p class="hint files-hint">${T('result.filesHint')}</p><ul class="artifact-list">` + d.files!.map((file) => `<li><a href="/artifacts/${encodeURIComponent(d.id)}?path=${encodeURIComponent(file)}" download>${esc(file)}</a></li>`).join('') + '</ul>'
      : `<p class="hint">${T('result.noFiles')}</p>`;
    return `<article class="task result-card ${d.result === 'review' ? 'review' : ''}"><div class="t-head"><strong>${T(RESULT_KEYS[d.result as string] || 'result.ended')}</strong><span>${fmtTime(d.endedAt)} · ${fmtDur(d.endedAt - d.startedAt)}</span></div><p class="task-text">${esc(d.text)}</p><details${open ? ' open' : ''}><summary>${T('result.details')}</summary><div class="result-summary md">${renderMarkdown(summaryOf(d))}</div>${files}</details><div class="row">${d.result === 'review' ? `<button class="btn primary small" data-act="confirmTask" data-task-id="${esc(d.id)}"${target} data-online>${T('result.confirm')}</button>` : ''}<button class="btn small" data-act="terminal"${target} data-online>${T('result.terminal')}</button></div></article>`;
  }

  // 결과 검토 팝업: 확인을 기다리는 결과를 모든 동료에 걸쳐 한 화면에 크게 모아 보여 준다 (동료별로 묶음)
  //  숫자와 같은 기준(alerts.js): 활성 퀘스트의 하위 과업은 퀘스트 한 장(📜 제목 · 하위 n건)으로 접는다 (6.1)
  function renderReviews() {
    const { reviewTasks, reviewQuests } = countAlerts(alertInput());
    const groups = [...state.agents.values()]
      .map((a) => ({ a, tasks: reviewTasks.filter((d) => d.agentId === a.id) }))
      .filter((g) => g.tasks.length);
    const total = groups.reduce((n, g) => n + g.tasks.length, 0) + reviewQuests.length;
    $('#reviews-count').textContent = total ? t('review.count', { count: total, agents: groups.length }) : '';
    const questCards = reviewQuests.map(({ quest, tasks }) => `<article class="task result-card review quest-fold"><div class="t-head"><strong>${esc(t('qb.shell.reviewQuest', { title: quest.title || quest.text || quest.id, count: tasks.length }))}</strong><span>${esc(roomLabel(quest.roomId))}</span></div><p class="hint">${esc(t('qb.shell.reviewQuestHint'))}</p><div class="row"><button class="btn primary small" data-act="openQuest" data-quest-id="${esc(quest.id)}">${esc(t('qb.shell.reviewOpen'))}</button></div></article>`).join('');
    setHTML($('#reviews-body'), total ? questCards + groups.map(({ a, tasks }) => `<section class="review-group"><h3 class="review-agent">${thumbHTML(a.hero)}<span>${esc(a.name)}</span><small>${esc(jobLabel(a.job))} · ${esc(t('review.items', { count: tasks.length }))}</small></h3>${tasks.map((d) => resultCardHTML(d, { open: true, agentId: a.id })).join('')}</section>`).join('') : `<p class="hint">${esc(t('review.empty'))}</p>`);
    renderConnection();
  }

  // 퀘스트·게시판으로 가기: 방 필터를 그 방으로 → 📜 퀘스트 팝업 → 카드 강조 (길드 📜 · 확인 필요 순환 · 결과 검토 `열기` · 지도 📜 게시)
  function goQuest(roomId: string, questId: string | null = null) {
    if (!questsEnabled(state)) return false;
    roomFilter.select(roomId);
    renderQuestBoard(); applyView();
    if (!$('#quest-dialog').open) $('#quest-dialog').showModal();
    if (questId) { try { questUi.focusQuest?.(questId); } catch (e) { console.error('focusQuest', e); } }
    return true;
  }

  function updateTimers() {
    for (const el of document.querySelectorAll<HTMLElement>('[data-since]')) el.textContent = `⏱ ${fmtDur(Date.now() - Number(el.dataset.since))}`;
    const a = state.agents.get(state.selected as string);
    $('#quest-meta').textContent = a?.currentTask ? t('quest.meta', { tools: a.currentTask.tools, time: fmtDur(Date.now() - a.currentTask.startedAt) }) : '';
  }
  setInterval(updateTimers, 1000);

  function updateLogButton() {
    $('#new-logs').hidden = !state.unread;
    $('#new-logs').textContent = t('log.newCount', { count: state.unread });
  }
  function appendLog(e: LogEntry) {
    const li = document.createElement('li');
    li.innerHTML = `<time>[${fmtTime(e.t)}]</time><span>${esc(e.icon)}</span><span class="${esc(e.level)}">${esc(tx(e.text, undefined, $('#log-dialog').open))}</span>`; // 크게 보기 창에서는 줄이지 않은 원문
    $('#log').appendChild(li);
  }
  function renderLogs() {
    $('#log').innerHTML = '';
    state.logs.filter((e) => (!state.logAgent || e.agentId === state.selected) && roomFilter.logVisible(e)).forEach(appendLog);
    state.unread = 0; updateLogButton(); $('#log').scrollTop = $('#log').scrollHeight;
    renderLogNote();
  }
  // 선택한 동료가 방 필터 밖이면 "선택한 동료만" 로그가 비는 까닭을 알린다 (public/room-filter.js)
  function renderLogNote() {
    const note = roomFilter.logOutsideNote(state.logAgent, state.agents.get(state.selected as string));
    $('#log-note').hidden = !note;
    $('#log-note').textContent = note ? t('filter.logOutside', note) : '';
  }
  function addLog(e: LogEntry) {
    const ul = $('#log');
    const following = ul.scrollHeight - ul.scrollTop - ul.clientHeight < 32;
    state.logs.push(e); if (state.logs.length > 300) state.logs.shift();
    if ((!state.logAgent || e.agentId === state.selected) && roomFilter.logVisible(e)) {
      appendLog(e);
      const oldHeight = ul.scrollHeight;
      while (ul.children.length > 300) ul.firstChild!.remove();
      if (following) ul.scrollTop = ul.scrollHeight;
      else { ul.scrollTop -= oldHeight - ul.scrollHeight; state.unread++; updateLogButton(); }
    }
    if (e.level === 'warn' || e.level === 'success') renderGuild();
  }

  let toastTimer: ReturnType<typeof setTimeout> | undefined; // toast·noticeToast가 같이 쓴다
  function toast(msg: string) {
    const t = $('#toast');
    t.textContent = msg; t.classList.remove('notice');
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
  }

  // 안내 토스트 + 버튼 하나 (오류 토스트와 색이 다르다). 버튼을 누르거나 시간이 지나면 닫힌다
  function noticeToast(text: string, label: string | null, onAct: (() => void) | null, ms = 15000) {
    const el = $('#toast');
    el.innerHTML = `<span>${esc(text)}</span>${label ? ` <button type="button" class="btn small primary" data-toast-act>${esc(label)}</button>` : ''}`;
    el.classList.add('notice'); el.classList.remove('hidden');
    el.querySelector('[data-toast-act]')?.addEventListener('click', () => { el.classList.add('hidden'); onAct?.(); }, { once: true });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }
  // 6.7·D-B2: 상주 게시판이 권장 기준(boards.maxResident)을 넘으면 한 번 안내하고 `필요할 때만`(전역 onDemand)을 권한다.
  //  사용자가 고르기 전에는 바꾸지 않는다(Q2). 이미 onDemand거나 기능이 꺼져 있으면 버튼 없이 안내만
  let residentReq: string | null = null;
  function onBoardNotice(m: any) {
    if (m?.kind !== 'residentOver' || !questsEnabled(state)) return;
    const text = t('qb.shell.residentOver', { count: Number(m.count) || 0, max: Number(m.max) || 0 });
    const canSwitch = state.boardSettings?.mode !== 'onDemand';
    noticeToast(text, canSwitch ? t('qb.shell.residentSwitch') : null, () => {
      const requestId = `bs_res_${Date.now().toString(36)}`;
      if (send({ type: 'setBoardSettings', patch: { mode: 'onDemand' }, requestId })) residentReq = requestId;
    });
  }
  function onResidentAck(m: any) {
    if (!residentReq || m.requestId !== residentReq) return false;
    residentReq = null;
    if (m.ok) noticeToast(t('qb.shell.residentSwitched'), null, null, 5000);
    else toast(t('qb.shell.bsFailed'));
    return true;
  }

  // ───────── 상호작용 ─────────
  // 고른 동료가 방 필터(보기)에서 안 보이면 그 방의 첫 동료로 바꾼다 (빈 방이면 그대로). 헤더·의뢰 패널이 다른 방을 가리키지 않게 (U-16)
  function keepSelectionVisible() {
    const cur = state.agents.get(state.selected as string);
    const next = cur && roomFilter.agentVisible(cur) ? null : partyList()[0];
    if (next) { state.selected = next.id; renderOrder(); }
  }
  function select(id: string) {
    state.selected = id;
    renderAll();
    if (state.logAgent) renderLogs();
  }

  let lastUnitClick: { id: string | null; at: number } = { id: null, at: 0 };
  document.addEventListener('click', (e) => {
    const panelButton = (e.target as El).closest('button[data-panel]');
    if (panelButton) { state.panel = panelButton.dataset.panel; if (panelButton.dataset.view) state.orderView = panelButton.dataset.view; applyView(); return; }
    const orderTab = (e.target as El).closest('button[data-order-view]');
    if (orderTab) {
      state.orderView = orderTab.dataset.orderView; applyView(); return;
    }
    // 파티 패널의 ✏️(정보 수정)·일괄 해고/퇴근 도구·체크 고르기가 카드 선택보다 먼저
    if (handlePartyClick(e)) return;
    const card = (e.target as El).closest('.card[data-id], .hero[data-id], .monster[data-id]');
    if (card) {
      // 첫 클릭의 select()가 카드를 다시 그려 노드가 바뀌므로 dblclick 대신 같은 동료를 연달아 눌렀는지로 판정한다
      const id = card.dataset.id, now = Date.now();
      const isDouble = lastUnitClick.id === id && now - lastUnitClick.at < 400;
      lastUnitClick = isDouble ? { id: null, at: 0 } : { id, at: now };
      if (state.selected !== id) select(id);
      if (isDouble) {
        // 퇴근한 동료는 더블클릭으로 출근시킨다 (출근 버튼과 같은 'summon'). 그 밖에는 큰 터미널을 연다
        if (state.agents.get(id)?.status === 'offline') {
          if (state.connected) send({ type: 'summon', id }); else toast(t('toast.summonNeedsConn'));
        } else openTerminal(id, { big: true });
      }
      return;
    }
    // 파티 칸 ＋고용은 방 필터로 고른 방에 고용한다 (전체면 로비)
    if ((e.target as El).closest('#btn-hire')) { const f = roomFilter.value(); return openHire(null, f === 'all' ? {} : { roomId: f }); }
    if ((e.target as El).closest('#btn-hire-first, #guild-spot')) return openHire();

    const btn = (e.target as El).closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'openQuest') { // 결과 검토 모달의 퀘스트 카드 `열기` → 퀘스트 보기에서 그 카드로
      const q = state.quests.find((x) => x.id === btn.dataset.questId);
      if (q && goQuest(q.roomId, q.id)) $('#reviews-dialog').close();
      return;
    }
    const id = btn.dataset.agentId || state.selected as string; // (선택이 없으면 get이 undefined → 아래에서 끝난다) 결과 검토 팝업의 버튼은 카드 주인을 대상으로 한다
    const a = state.agents.get(id);
    if (!a) return;
    switch (btn.dataset.act) {
      case 'order': return submitOrder();
      case 'retryOrder': {
        const pending = state.pending[id];
        if (pending) send({ type: 'order', id, text: pending.text, requestId: pending.requestId });
        return;
      }
      case 'confirmTask': return send({ type: 'confirmTask', id, taskId: btn.dataset.taskId });
      case 'terminal': return openTerminal(id);
      case 'edit': return openHire(id);
      case 'merge': return openMerge(id);
      case 'fire': fireOne(a); return;
      case 'cancelQueued': return send({ type: 'cancelQueued', id, queueId: btn.dataset.qid });
      default: return send({ type: btn.dataset.act, id });
    }
  });

  document.addEventListener('input', (e) => {
    if ((e.target as El).id === 'order-text' && state.selected) {
      state.drafts[state.selected] = (e.target as El).value; persistDrafts();
      $('#order-feedback').textContent = t('order.draftSaved');
    }
  });
  document.addEventListener('keydown', (e) => {
    const hero = (e.target as El).closest('.hero[data-id], .card[data-id], .pick-card[data-pick-id]');
    if (hero && (e.target as El) === hero && ['Enter', ' '].includes(e.key)) { e.preventDefault(); hero.click(); return; }
    if ((e.target as El).id === 'order-text' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitOrder(); }
  });

  function submitOrder() {
    const ta = $('#order-text');
    const text = ta?.value.trim(), id = state.selected;
    if (!text || !id || state.pending[id]) return;
    state.drafts[id] = ta.value;
    if (!state.connected) { persistDrafts(); toast(t('toast.offlineDraft')); return; }
    // 확인 응답 전에는 내용을 지우지 않는다. 재연결 시 동일 ID로 재전송한다.
    const pending = { requestId: crypto.randomUUID(), text, createdAt: Date.now() };
    state.drafts[id] = text;
    state.pending[id] = pending;
    persistDrafts();
    send({ type: 'order', id, ...pending });
    $('#order-feedback').textContent = t('order.waitingAck');
    renderConnection();
  }

  // 누를 때마다 다음 대상(alerts.js cycleTargets: 방 순서 → 동료 → 퀘스트 → 게시판). 마지막에 고른 대상 다음부터
  let lastWaitTarget: WaitTarget | null = null;
  $('#btn-waiting').onclick = () => {
    const targets = cycleTargets(alertInput()) as WaitTarget[];
    if (!targets.length) return;
    const last = lastWaitTarget;
    const cur = last && targets.some((x) => x.kind === last.kind && x.id === last.id) ? last
      : state.agents.get(state.selected as string)?.status === 'waiting' ? { kind: 'agent', id: state.selected as string } : null;
    const target = nextTarget(targets, cur) as WaitTarget;
    lastWaitTarget = target;
    if (target.kind !== 'agent') { goQuest(target.roomId, target.kind === 'quest' ? target.id : null); return; }
    const next = state.agents.get(target.id)!;
    roomFilter.showAgent(next); // 전장·로그를 그 동료가 있는 방으로 (어느 방 동료인지 바로 보이게)
    state.panel = 'order'; state.orderView = 'order'; select(next.id);
    $(`#field-zone [data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#order-body').scrollTop = 0;
    $('#order-body [data-slot=permission] button')?.focus();
  };
  // 결과 검토: 모든 동료의 확인 대기 결과를 팝업 하나에 크게 모아 보여 준다
  $('#btn-reviews').onclick = () => {
    if (!countAlerts(alertInput()).review) return;
    renderReviews();
    $('#reviews-dialog').showModal();
    $('#reviews-body').scrollTop = 0;
  };
  $('#reviews-close').onclick = () => $('#reviews-dialog').close();
  // 지도: 방 카드 격자 (본체는 public/map.js)
  const map = createMap({
    send, getAgents: () => state.agents, getRooms: () => state.rooms, isConnected: () => state.connected,
    portraitImg, heroName: (h) => engine?.heroName(h as string) || '', statusOf: (a) => STATUS[a.status as string] || STATUS.offline,
    openHire: (roomId) => openHire(null, { roomId }),
    roomBatch, // 방 ⋯ 메뉴: 모두 출근·퇴근·해고
    getOffice: () => state.office, getRoomTemplates: () => state.roomTemplates, toast,
    getLayout: () => ({ layout: state.mapLayout, officePos: state.officePos }),
    goRoom: (roomId) => roomFilter.select(roomId), // 방 카드 더블클릭 → 전장·로그를 그 방으로
    // 퀘스트 게시판 (6.1·6.8): 방 메뉴 `📜 퀘스트 게시판에 의뢰`·방 카드 배지·사무소 카드 ⚙ 게시판 설정
    getQuestMap: () => ({
      enabled: questsEnabled(state),
      settings: !!state.features && typeof state.features.boards === 'boolean', // 새 서버면 꺼져 있어도 창(읽기 전용 안내)을 연다
      byRoom: countAlerts(alertInput()).byRoom,
      board: { mode: state.boardSettings?.mode, model: state.boardSettings?.model },
      activeQuests: (roomId) => state.quests.filter((q) => q.roomId === roomId && ACTIVE_QUEST.has(q.status)).length,
      post: (roomId) => {
        if (!state.connected) return { off: true, reasonKey: 'qb.shell.mapPostOffline' };
        const max = questUi.WAIT_MAX ?? 10;
        const waiting = questUi.waitingCount?.(state.quests, roomId) ?? 0;
        return waiting >= max ? { off: true, reasonKey: 'qb.shell.mapPostFull', params: { max } } : { off: false };
      },
    }),
    postQuest: (roomId) => { if (goQuest(roomId)) { try { questUi.openPost?.(roomId); } catch (e) { console.error('openPost', e); } } },
    openBoardSettings: () => openBoardSettings({ send: send as BoardSend, state }),
  });
  $('#btn-map').onclick = () => map.open();
  const roomFilter = initRoomFilter({
    el: $('#room-filter'), getRooms: () => state.rooms, getAgents: () => state.agents,
    onChange: () => { keepSelectionVisible(); renderParty(); renderField(); renderLogs(); renderGuild(); renderQuestBoard(); applyView(); },
    // 방 이름 뒤 퀘스트 표시 (6.1 표 '메인(방 필터)' 열): 📜❗ 결정 필요·카드 ❗ / 📜▤ 검토 대기 / 📜🔴 게시판 확인 대기·정지
    getMarks: () => {
      if (!questsEnabled(state)) return {};
      return Object.fromEntries(Object.entries(countAlerts(alertInput()).byRoom).map(([id, b]) => [id,
        [b.questBlocked + b.questWarn && '📜❗', b.questReview && '📜▤', (b.boardAlert || b.boardStopped) && '📜🔴'].filter(Boolean).join(' ')]));
    }, // 파티 칸도 그 방 동료만 · ＋ 고용 카드에 고용할 방 이름 · 퀘스트 보기도 그 방 게시판으로
  });
  $('#btn-motion').onclick = () => {
    state.quiet = !state.quiet; applyView();
    try { localStorage.setItem('jimusho.quiet', JSON.stringify(state.quiet)); } catch {}
  };
  $('#btn-panels').onclick = () => {
    state.panelsHidden = !state.panelsHidden; applyView();
    try { localStorage.setItem('jimusho.panelsHidden', JSON.stringify(state.panelsHidden)); } catch {}
  };
  // 언어 전환: 고정 문구(data-i18n)를 다시 채우고 화면을 모두 다시 그린다. 서버 메시지는 키로 받아 두었으므로 기존 로그도 바뀐다
  function applyStatic() {
    document.documentElement.lang = getLang();
    document.title = t('app.title');
    for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n!);
    for (const [key, attr] of [['i18nPlaceholder', 'placeholder'], ['i18nAria', 'aria-label'], ['i18nTitle', 'title']]) {
      for (const el of document.querySelectorAll<HTMLElement>(`[data-${key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}]`)) el.setAttribute(attr, t(el.dataset[key]!));
    }
    $('#btn-lang').textContent = getLang() === 'ko' ? 'EN' : '한국어';
    $('#conn').textContent = t(state.conn.key);
    const logo = $('#logo-img');
    logo.alt = loc(engine?.pack.ui?.logo?.alt) || t('app.logoAlt');
    const a = state.agents.get(term.id as string);
    if (a) $('#term-title').innerHTML = `${thumbHTML(a.hero)}${esc(t('term.titleOf', { name: a.name }))}`;
    else if (boardRoomOf(term.id)) $('#term-title').textContent = t('qb.shell.boardTermTitle', { room: roomLabel(boardRoomOf(term.id)!) });
    else $('#term-title').textContent = t('term.title');
  }
  $('#btn-lang').onclick = () => {
    setLang(getLang() === 'ko' ? 'en' : 'ko');
    try { localStorage.setItem('jimusho.lang', JSON.stringify(getLang())); } catch {}
    send({ type: 'setLang', lang: getLang() });
    applyStatic();
    $('#order-body').dataset.for = ''; // 의뢰 입력란도 새 언어로 다시 만든다 (초안은 state.drafts에서 복원)
    layoutScene(); // 언어별 배경은 크기·건물 위치가 달라 배치를 다시 계산한다
    renderAll();
    renderLogs();
    if ($('#hire-dialog').open) renderHire();
    if ($('#merge-dialog').open) { const s = $('#merge-status'); if (s.msg) s.textContent = tx(s.msg); }
  };
  $('#new-logs').onclick = () => { $('#log').scrollTop = $('#log').scrollHeight; state.unread = 0; updateLogButton(); };
  $('#log').addEventListener('scroll', () => { if ($('#log').scrollHeight - $('#log').scrollTop - $('#log').clientHeight < 32) { state.unread = 0; updateLogButton(); } });
  $('#log-filter').onchange = (e) => { state.logAgent = (e.target as El).checked; renderLogs(); };
  // 로그 지우기: '선택한 동료만'이 켜져 있으면 보이는 그 동료의 기록만, 아니면 전부 지운다 (서버 기록도 함께)
  $('#btn-log-clear').onclick = () => {
    const a = state.logAgent ? state.agents.get(state.selected as string) : null;
    if (state.logAgent && !a) return;
    if (!confirm(a ? t('log.clearAgentConfirm', { name: a.name }) : t('log.clearConfirm'))) return;
    send({ type: 'clearLogs', agentId: a ? a.id : null });
  };

  // ───────── 고용·정보 수정 창 ─────────
  // 직업과 캐릭터를 따로 고른다.
  //  - 직업: 기본 직업(preset) · 내가 저장한 직업(saved) · 직접 만들기(custom, 이름과 지시를 자유롭게)
  //  - 캐릭터: 활성 팩의 heroes 아무거나. 직접 고르기 전에는 기본 직업에 어울리는 캐릭터(팩 aliases)를 추천한다
  // roomId: 새로 고용할 동료의 방 기본값 (지도 방 카드의 ＋ 고용 → 그 방, 그 밖 → 로비). 방 드롭다운은 public/room-ui.js
  //  방 필터를 걸어 둔 상태에서 파티·상단 고용 버튼을 누르면 그 방이 기본값이다. 그 방이 가득 찼으면 다른 방으로 몰래 바꾸지 않고 막는다
  const hire: { editId: string | null; job: { kind: string; id?: string | null }; hero: string | null | undefined; heroTouched: boolean; roomId: string; questId: string | null }
    = { editId: null, job: { kind: 'preset', id: null }, hero: null, heroTouched: false, roomId: 'lobby', questId: null };
  const hireDefaultRoom = () => { const f = roomFilter.value(); return f && f !== 'all' ? f : LOBBY_ID; };
  // 그 방에 더 고용할 수 없으면 안내 문구, 아니면 null (서버도 room.err.full로 막는다)
  function roomFullText(roomId: string) {
    const max = roomAgentsMaxOf(state);
    if (!roomIsFull(roomId, state.rooms, state.agents.values(), { max })) return null;
    return t('toast.roomFull', { room: roomName(state.rooms.find((r) => r.id === roomId)), max });
  }
  // job·questId: 퀘스트 카드 `고용하기 (직업)` — 직업을 미리 고르고, hire 명령에 questId를 실어 그 퀘스트 참여자로 넣는다(11.13·11.19)
  function openHire(editId: string | null = null, { roomId = hireDefaultRoom(), job = null, questId = null }: { roomId?: string; job?: string | null; questId?: string | null } = {}) {
    if (!state.connected) { toast(t('toast.hireNeedsConn')); return; }
    const full = !editId && roomFullText(roomId);
    if (full) { toast(full); return; }
    const f = $('#hire-form') as unknown as HireForm;
    if (editId || hire.editId) { f.reset(); hire.job = { kind: 'preset', id: null }; hire.hero = null; hire.heroTouched = false; } // 고용 ↔ 수정을 오가면 입력을 비운다
    hire.editId = editId;
    hire.roomId = roomId;
    hire.questId = editId ? null : questId || null;
    if (!editId && job && state.jobPresets.includes(job)) hire.job = { kind: 'preset', id: job };
    const a = editId && state.agents.get(editId);
    if (a) {
      f.elements.name.value = a.name;
      f.elements.role.value = a.role || '';
      if (a.job?.preset) hire.job = { kind: 'preset', id: a.job.preset };
      else {
        const saved = state.jobs.find((j) => j.name === a.job?.name);
        hire.job = saved ? { kind: 'saved', id: saved.id } : { kind: 'custom' };
        $('#job-name').value = a.job?.name || '';
        $('#job-prompt').value = a.job?.prompt || '';
      }
      hire.hero = engine?.heroKey(a.hero) ?? a.hero;
      hire.heroTouched = true;
    }
    if (!hire.job.id && hire.job.kind === 'preset') hire.job.id = state.jobPresets[0];
    if (!$('#hire-cwd').value) $('#hire-cwd').value = state.defaultCwd;
    renderHire();
    if (!$('#hire-dialog').open) $('#hire-dialog').showModal();
    f.elements.name.focus();
  }
  function renderHire() {
    const editing = !!hire.editId;
    $('#hire-dialog').classList.toggle('editing', editing);
    for (const [sel, key] of [['#hire-heading', editing ? 'hire.editTitle' : 'hire.title'], ['#hire-submit', editing ? 'hire.save' : 'hire.submit']]) {
      $(sel).dataset.i18n = key; $(sel).textContent = t(key);
    }
    renderJobPicker();
    renderCharacterPicker();
  }
  function renderJobPicker() {
    if (hire.job.kind === 'saved' && !state.jobs.some((j) => j.id === hire.job.id)) hire.job = { kind: 'custom' }; // 다른 창에서 지운 직업
    const on = (kind: string, id: string | null) => hire.job.kind === kind && (kind === 'custom' || hire.job.id === id);
    const chip = (kind: string, id: string | null, label: string, extra = '') => `<span class="job-chip ${on(kind, id) ? 'on' : ''}"><button type="button" class="job-opt" aria-pressed="${on(kind, id)}" data-job-kind="${kind}"${id ? ` data-job-id="${esc(id)}"` : ''}>${esc(label)}</button>${extra}</span>`;
    const presets = state.jobPresets.map((k) => chip('preset', k, jobLabel({ preset: k }))).join('');
    const saved = state.jobs.map((j) => chip('saved', j.id, j.name,
      `<button type="button" class="job-del" data-del-job="${esc(j.id)}" aria-label="${esc(t('hire.deleteJob', { name: j.name }))}" title="${esc(t('hire.deleteJob', { name: j.name }))}">×</button>`)).join('');
    $('#job-picker').innerHTML = presets
      + (saved ? `<span class="job-sep">${esc(t('hire.savedJobs'))}</span>${saved}` : '')
      + chip('custom', null, t('hire.customJob'));
    const preset = hire.job.kind === 'preset';
    $('#job-preview').hidden = !preset;
    if (preset) $('#job-preview-text').textContent = t(`prompt.${hire.job.id}`);
    $('#job-custom').hidden = preset;
    $('#job-name').required = !preset;
  }
  function renderCharacterPicker() {
    const keys = engine?.heroKeys() || [];
    if (!hire.heroTouched && hire.job.kind === 'preset') hire.hero = engine?.heroKey(hire.job.id as string); // 기본 직업의 추천 캐릭터
    if (!keys.includes(hire.hero as string)) hire.hero = keys[0] ?? null;
    $('#character-picker').innerHTML = keys.map((k) =>
      `<button type="button" role="radio" aria-checked="${k === hire.hero}" class="char-opt ${k === hire.hero ? 'on' : ''}" data-hero="${esc(k)}"><span class="pick-art">${portraitImg(k)}</span><span class="char-name">${esc(engine!.heroName(k))}</span></button>`).join('');
    $('#character-stage').innerHTML = hire.hero ? `${engine!.heroPoseHTML(hire.hero, 'idle')}<span class="char-name">${esc(engine!.heroName(hire.hero))}</span>` : '';
  }
  $('#job-picker').addEventListener('click', (e) => {
    const del = (e.target as El).closest('[data-del-job]');
    if (del) {
      const j = state.jobs.find((x) => x.id === del.dataset.delJob);
      if (j && confirm(t('hire.deleteJobConfirm', { name: j.name }))) send({ type: 'deleteJob', jobId: j.id });
      return;
    }
    const opt = (e.target as El).closest('.job-opt');
    if (!opt) return;
    hire.job = { kind: opt.dataset.jobKind, id: opt.dataset.jobId };
    const saved = hire.job.kind === 'saved' && state.jobs.find((x) => x.id === hire.job.id);
    if (saved) { $('#job-name').value = saved.name; $('#job-prompt').value = saved.prompt; } // 고른 직업을 바탕으로 고쳐 쓸 수 있다
    renderJobPicker();
    renderCharacterPicker();
    if (hire.job.kind === 'custom') $('#job-name').focus();
  });
  $('#character-picker').addEventListener('click', (e) => {
    const opt = (e.target as El).closest('.char-opt');
    if (!opt) return;
    hire.hero = opt.dataset.hero;
    hire.heroTouched = true;
    renderCharacterPicker();
    $(`#character-picker [data-hero="${CSS.escape(hire.hero)}"]`)?.focus();
  });
  $('#hire-cancel').onclick = () => $('#hire-dialog').close();
  $('#hire-form').addEventListener('submit', (e) => {
    if (!state.connected) { e.preventDefault(); toast(t('toast.waitConnInput')); return; }
    const full = !hire.editId && roomFullText(hire.roomId); // 창을 연 뒤 그 방이 찼으면 창을 닫지 않고 알린다
    if (full) { e.preventDefault(); toast(full); return; }
    const f = new FormData(e.target as HTMLFormElement);
    const custom = hire.job.kind !== 'preset';
    const profile = {
      name: f.get('name'), role: f.get('role'), hero: hire.hero,
      job: custom ? { name: f.get('jobName'), prompt: f.get('jobPrompt') } : { preset: hire.job.id },
      saveJob: custom && f.get('saveJob') === 'on',
    };
    if (hire.editId) send({ type: 'updateAgent', id: hire.editId, ...profile });
    else send({ type: 'hire', ...profile, cwd: f.get('cwd'), worktree: f.get('worktree') === 'on', roomId: hire.roomId, ...(hire.questId ? { questId: hire.questId } : {}) });
    hire.questId = null;
    (e.target as HTMLFormElement).reset();
    hire.heroTouched = false;
  });

  initRoomUI({ state, send: send as (msg: object) => boolean, toast, hire }); // 방 드롭다운을 고용 창에 넣는다

  // 작업 폴더 찾아보기: 서버가 이 컴퓨터의 기본 폴더 선택 창을 띄우고 고른 경로를 돌려준다 (server/pick-folder.js)
  const folderPick: { reqId: string | null } = { reqId: null };
  function setPicking(on: boolean) {
    const btn = $('#dir-pick');
    btn.toggleAttribute('data-unavailable', on); // 연결 상태가 바뀌어도 선택 창이 열린 동안은 계속 잠근다
    btn.disabled = on || !state.connected;
    btn.textContent = t(on ? 'dir.opening' : 'dir.browse');
  }
  $('#dir-pick').onclick = () => {
    if (!state.connected || folderPick.reqId) return;
    folderPick.reqId = `pick-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setPicking(true);
    send({ type: 'pickFolder', path: $('#hire-cwd').value.trim() || state.defaultCwd, requestId: folderPick.reqId });
  };
  function onFolderPicked(msg: any) {
    if (msg.requestId !== folderPick.reqId) return;
    folderPick.reqId = null;
    setPicking(false);
    if (msg.error) return toast(tx(msg.error));
    if (msg.path) $('#hire-cwd').value = msg.path; // 취소하면 입력값을 그대로 둔다
  }

  // ───────── worktree 병합 창 ─────────
  // 동료 브랜치(jimusho/*)를 고른 브랜치에 병합한다. 서버가 커밋·바뀐 파일·커밋 안 된 변경·충돌 예측을 보내 주고(mergeInfo),
  // 충돌이 예상되면 그 동료에게 '대상 브랜치를 합치고 충돌을 해결해 줘' 의뢰를 맡길 수 있다.
  // 서버 mergeInfo의 info (server/worktree.js)
  type MergeInfo = {
    target: string; branch: string; branches: string[]; branchMissing?: boolean; targetMissing?: boolean; targetDirty?: boolean; targetPath?: string;
    ahead: number; behind?: number; fileCount: number; insertions: number; deletions: number; predicted?: boolean;
    dirtyCount: number; dirty: { code: string; path: string }[]; conflicts?: string[];
    commits: { hash: string; subject: string }[]; files: { add: number | null; del: number | null; path: string }[];
  };
  const MERGE_BUSY = ['booting', 'working', 'waiting'];
  const merge: { id: string | null; reqId: string | null; info: MergeInfo | null; busy: boolean; commitDirty: boolean } = { id: null, reqId: null, info: null, busy: false, commitDirty: true };
  const newReq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  // msg: 문자열 또는 메시지 객체 (언어를 바꾸면 다시 번역한다)
  function setMergeStatus(msg: unknown, cls = '') {
    const el = $('#merge-status');
    el.msg = msg; el.textContent = tx(msg); el.className = `merge-status ${cls}`;
  }
  function requestMergeInfo(target: string) {
    merge.reqId = newReq('merge-info');
    merge.busy = true;
    renderMerge();
    if (!send({ type: 'mergePreview', id: merge.id, target, requestId: merge.reqId })) { merge.reqId = null; merge.busy = false; renderMerge(); }
  }
  function openMerge(id: string) {
    if (!state.connected) return toast(t('toast.waitConn'));
    Object.assign(merge, { id, info: null, commitDirty: true });
    $('#merge-fire').checked = false;
    setMergeStatus('');
    $('#merge-dialog').showModal();
    requestMergeInfo('');
  }
  function onMergeInfo(msg: any) {
    if (msg.requestId !== merge.reqId) return;
    merge.reqId = null; merge.busy = false; merge.info = msg.info;
    renderMerge();
  }
  function onMergeResult(msg: any) {
    if (msg.requestId !== merge.reqId) return;
    merge.reqId = null; merge.busy = false;
    const r = msg.result;
    if (!r.ok) {
      setMergeStatus(r.message, 'bad');
      return requestMergeInfo(merge.info?.target || ''); // 충돌 파일·새 상태를 다시 보여 준다
    }
    const done = { k: 'merge.done', p: { target: merge.info?.target || '', commit: r.commit, count: r.ahead } };
    toast(tx(done));
    if ($('#merge-fire').checked) { $('#merge-dialog').close(); return; }
    setMergeStatus(done, 'good');
    requestMergeInfo(merge.info?.target || '');
  }
  function renderMerge() {
    const a = state.agents.get(merge.id as string);
    if (!a) return;
    const T = (key: string, params?: Params) => esc(t(key, params));
    $('#merge-heading').textContent = t('merge.titleOf', { name: a.name });
    $('#merge-branch').textContent = a.worktree?.branch || '';
    const info = merge.info;
    const sel = $('#merge-target');
    const options = info ? [...(info.target && !info.branches.includes(info.target) ? [info.target] : []), ...info.branches] : [];
    setHTML(sel, (info?.target ? '' : `<option value="">${T('merge.pickTarget')}</option>`) + options.map((b) => `<option value="${esc(b)}"${b === info!.target ? ' selected' : ''}>${esc(b)}</option>`).join(''));
    sel.disabled = merge.busy || !info;
    const busyAgent = MERGE_BUSY.includes(a.status);
    const box = (cls: string, html: string) => `<div class="merge-box ${cls}">${html}</div>`;
    const list = (items: string[]) => `<ul class="merge-list">${items.join('')}</ul>`;
    // git status --short 두 글자 코드(M·??·D…)를 사용자 말로 (V-04). 원래 코드는 title로 남긴다
    const dirtyCodeLabel = (code: string) => t(code.includes('?') ? 'merge.code.new' : code.includes('U') ? 'merge.code.conflict' : code.includes('D') ? 'merge.code.deleted' : code.includes('R') ? 'merge.code.renamed' : code.includes('A') ? 'merge.code.added' : 'merge.code.modified');
    let html = '';
    if (!info) html = `<p class="hint">${T('merge.loading')}</p>`;
    else if (info.branchMissing) html = box('bad', `<p>${T('merge.branchMissing', { branch: info.branch })}</p>`);
    else if (!info.target || info.targetMissing) html = box('warn', `<p>${T('merge.pickTarget')}</p>`);
    else {
      html += `<p class="merge-summary"><span>${T('merge.commits', { count: info.ahead })}</span><span>${T('merge.files', { count: info.fileCount })} <span class="add">+${info.insertions}</span> <span class="del">−${info.deletions}</span></span>${info.behind ? `<span class="hint">${T('merge.behind', { count: info.behind, target: info.target })}</span>` : ''}</p>`;
      if (info.dirtyCount) html += box('warn', `<p>${T('merge.dirty', { count: info.dirtyCount })}</p>${list(info.dirty.map((d) => `<li><span title="git ${esc(d.code)}">${esc(dirtyCodeLabel(d.code))}</span><span>${esc(d.path)}</span></li>`))}<label class="check"><input type="checkbox" id="merge-commit-dirty"${merge.commitDirty ? ' checked' : ''}> <span>${T('merge.commitDirty')}</span></label>`);
      if (info.conflicts?.length) html += box('bad', `<p>${T('merge.conflicts', { count: info.conflicts.length, target: info.target })}</p>${list(info.conflicts.map((f) => `<li><span>⚔️</span><span>${esc(f)}</span></li>`))}<p class="hint">${T('merge.conflictHint', { name: a.name })}</p><div class="row"><button type="button" class="btn small primary" data-merge-act="resolve" data-online>${T('merge.resolve', { name: a.name })}</button></div>`);
      else if (info.predicted && info.ahead) html += box('good', `<p>${T(info.dirtyCount ? 'merge.cleanCommitted' : 'merge.clean')}</p>`);
      if (info.targetDirty) html += box('bad', `<p>${T('merge.targetDirty', { target: info.target, path: info.targetPath })}</p>`);
      if (!info.ahead && !info.dirtyCount) html += box('', `<p>${T('merge.nothing', { target: info.target })}</p>`);
      if (info.commits.length) html += `<details><summary>${T('merge.commitList', { count: info.ahead })}</summary>${list(info.commits.map((c) => `<li><span>${esc(c.hash)}</span><span>${esc(c.subject)}</span></li>`))}</details>`;
      if (info.files.length) html += `<details><summary>${T('merge.fileList', { count: info.fileCount })}</summary>${list(info.files.map((f) => `<li><span>${f.add == null ? 'bin' : `+${f.add} −${f.del}`}</span><span>${esc(f.path)}</span></li>`))}</details>`;
      html += `<p class="hint">${info.targetPath ? T('merge.intoCheckout', { path: info.targetPath }) : T('merge.intoRef', { target: info.target })}</p>`;
    }
    if (busyAgent) html += box('warn', `<p>${T('merge.agentBusy', { name: a.name })}</p>`);
    setHTML($('#merge-body'), html);
    const canMerge = !!info && !info.branchMissing && !!info.target && !info.targetMissing && !info.targetDirty && !info.conflicts?.length
      && info.ahead + (merge.commitDirty ? info.dirtyCount : 0) > 0 && !(info.dirtyCount && !merge.commitDirty) && !busyAgent && !merge.busy;
    $('#merge-submit').toggleAttribute('data-unavailable', !canMerge);
    $('#merge-refresh').toggleAttribute('data-unavailable', merge.busy);
    renderConnection();
  }
  $('#merge-body').addEventListener('change', (e) => {
    if ((e.target as El).id === 'merge-commit-dirty') { merge.commitDirty = (e.target as El).checked; renderMerge(); }
  });
  $('#merge-body').addEventListener('click', (e) => {
    if (!(e.target as El).closest('[data-merge-act=resolve]') || !merge.info?.target) return;
    const a = state.agents.get(merge.id as string);
    if (send({ type: 'resolveConflicts', id: merge.id, target: merge.info.target })) {
      toast(t('merge.resolveSent', { name: a?.name || '' }));
      $('#merge-dialog').close();
    }
  });
  $('#merge-target').onchange = (e) => { setMergeStatus(''); requestMergeInfo((e.target as El).value); };
  $('#merge-refresh').onclick = () => requestMergeInfo(merge.info?.target || '');
  $('#merge-close').onclick = () => $('#merge-dialog').close();
  $('#merge-dialog').addEventListener('close', () => { merge.id = null; merge.reqId = null; merge.busy = false; });
  $('#merge-submit').onclick = () => {
    const info = merge.info;
    const a = state.agents.get(merge.id as string);
    if (!info?.target || !a || merge.busy) return;
    const fireAfter = $('#merge-fire').checked;
    if (fireAfter && !confirm(t('merge.fireConfirm', { name: a.name, branch: info.branch }))) return;
    merge.reqId = newReq('merge');
    merge.busy = true;
    setMergeStatus({ k: 'merge.running', p: { target: info.target } });
    renderMerge();
    if (!send({ type: 'mergeWorktree', id: merge.id, target: info.target, commitDirty: merge.commitDirty, fireAfter, requestId: merge.reqId })) { merge.reqId = null; merge.busy = false; renderMerge(); }
  };

  // 실시간 로그 크게 보기: 패널의 로그 영역(#log-wrap)을 모달로 옮겼다가 닫으면 되돌린다 (스크롤·필터·새 로그 상태 유지)
  function moveLog(target: HTMLElement) {
    const ul = $('#log');
    // DOM을 옮기면 스크롤이 처음으로 돌아가므로 '맨 아래에서 떨어진 거리'를 기억해 되살린다
    const fromBottom = ul.scrollHeight - ul.scrollTop - ul.clientHeight;
    target.appendChild($('#log-wrap'));
    // 크게 보기에서는 원문, 패널에서는 줄인 글로 다시 그린다 (스크롤 위치는 아래에서 되살린다)
    ul.innerHTML = '';
    state.logs.filter((e) => !state.logAgent || e.agentId === state.selected).forEach(appendLog);
    ul.scrollTop = fromBottom < 32 ? ul.scrollHeight : ul.scrollHeight - ul.clientHeight - fromBottom;
  }
  // 의뢰 결과 크게 보기: 로그와 같은 방식으로 결과 목록(#results-body)을 모달로 옮겼다가 닫으면 제자리(피드백 줄 위)로 되돌린다
  $('#btn-results-expand').onclick = () => { $('#results-dialog').showModal(); $('#results-modal-body').appendChild($('#results-body')); renderOrder(); };
  $('#results-close').onclick = () => $('#results-dialog').close();
  $('#results-dialog').addEventListener('close', () => { $('.order-panel').insertBefore($('#results-body'), $('#order-feedback')); renderOrder(); });
  $('#btn-log-expand').onclick = () => { $('#log-dialog').showModal(); moveLog($('#log-modal-body')); };
  $('#quest-close').onclick = () => $('#quest-dialog').close();
  $('#log-close').onclick = () => $('#log-dialog').close();
  $('#log-dialog').addEventListener('close', () => moveLog($('.log-panel')));

  // ───────── 터미널 ─────────
  // xt·fit은 ensureXterm이 처음 쓰기 전에 만든다 (pty 메시지는 term.id가 있을 때만 = 만든 뒤)
  const term = { id: null, xt: null, fit: null } as unknown as { id: string | null; xt: XTerm; fit: { fit(): void } };
  function ensureXterm() {
    if (term.xt) return;
    term.xt = new Terminal({ fontSize: 13, cursorBlink: true, theme: { background: '#000000' }, scrollback: 5000 });
    term.fit = new FitAddon.FitAddon();
    term.xt.loadAddon(term.fit);
    term.xt.open($('#term'));
    // 게시판 터미널(id 'board:<roomId>')은 동료 명령 대신 board* 명령으로 보낸다 (contracts 4절, 기획서 11.1 #3)
    term.xt.onData((d) => term.id && send(boardRoomOf(term.id) ? { type: 'boardPtyInput', roomId: boardRoomOf(term.id), data: d } : { type: 'ptyInput', id: term.id, data: d }));
    term.xt.onResize(({ cols, rows }) => term.id && send(boardRoomOf(term.id) ? { type: 'boardResize', roomId: boardRoomOf(term.id), cols, rows } : { type: 'resize', id: term.id, cols, rows }));
    window.addEventListener('resize', () => $('#term-dialog').open && term.fit.fit());
    // 복사·붙여넣기. 한글 입력 중에는 e.key가 'ㅊ'·'ㅍ'이 되므로 물리 키(e.code)로 본다
    //   Ctrl+C: 선택한 글이 있으면 복사, 없으면 지금처럼 중단(^C)   Ctrl+Shift+C: 복사 (Chrome 개발자 도구 단축키를 막는다)
    //   Ctrl+V·Ctrl+Shift+V: false를 돌려주면 xterm이 키를 보내지 않고, 브라우저 붙여넣기 이벤트를 xterm이 bracketed paste로 넣는다
    //   macOS의 Cmd+C·Cmd+V는 xterm 기본 동작으로 이미 된다
    if (WEBKIT_IME) bridgeWebKitHangul($('#term'), (d) => term.xt.input(d));
    term.xt.attachCustomKeyEventHandler((e) => {
      if (WEBKIT_IME && e.keyCode === 229) return false; // 위 bridge가 input 이벤트로 처리한다 (xterm의 textarea 비교가 글자를 또 보내지 않게)
      if (!e.ctrlKey || e.altKey || e.metaKey) return true;
      if (e.code === 'KeyC' && (e.shiftKey || term.xt.hasSelection())) {
        if (e.type === 'keydown') { e.preventDefault(); copyTermSelection(); }
        return false;
      }
      if (e.code === 'KeyV') return false;
      return true;
    });
    // 우클릭: 선택한 글이 있으면 복사, 없으면 붙여넣기 (Windows 터미널과 같은 방식)
    $('#term').addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (term.xt.hasSelection()) return copyTermSelection();
      pasteToTerm();
    });
  }
  // 복사·붙여넣기 결과를 터미널 머리줄에 잠깐 보여 준다 (토스트는 모달 뒤에 가려진다)
  let termFlashTimer: ReturnType<typeof setTimeout> | undefined;
  function termFlash(key: string) {
    const el = $('#term-flash');
    el.textContent = t(key);
    el.hidden = false;
    clearTimeout(termFlashTimer);
    termFlashTimer = setTimeout(() => { el.hidden = true; }, 1500);
  }
  async function copyTermSelection() {
    const text = term.xt.getSelection();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      term.xt.clearSelection();
      termFlash('term.copied');
    } catch { termFlash('term.copyFail'); }
    term.xt.focus();
  }
  async function pasteToTerm() {
    try {
      const text = await navigator.clipboard.readText();
      if (text && term.id) term.xt.paste(text); // paste: 줄바꿈을 정리하고 bracketed paste로 감싸 onData로 보낸다
    } catch { termFlash('term.pasteFail'); } // 클립보드 읽기 권한을 거절한 경우 등 → Ctrl+V는 권한 없이 된다
    term.xt.focus();
  }
  // 게시판 담당 터미널 (퀘스트 보기 ⚙ 터미널 보기 — 고급). 서버→화면 pty·ptyReplay는 id 'board:<roomId>'로 온다.
  //  옛 서버·게시판 없음이면 응답이 없거나 빈 ptyReplay → 안내 한 줄만 남고 창은 그대로 닫을 수 있다
  function openBoardTerminal(roomId: string) {
    if (!questsEnabled(state) || !roomId) return;
    $('#term-dialog').classList.remove('big');
    $('#term-title').textContent = t('qb.shell.boardTermTitle', { room: roomLabel(roomId) });
    $('#term-dialog').showModal();
    ensureXterm();
    term.id = BOARD_PREFIX + roomId;
    term.xt.reset();
    term.xt.write(`\x1b[2m${t('qb.shell.boardTermWaiting')}\x1b[0m\r\n`);
    requestAnimationFrame(() => {
      term.fit.fit();
      send({ type: 'boardResize', roomId, cols: term.xt.cols, rows: term.xt.rows });
      send({ type: 'boardAttach', roomId });
      term.xt.focus();
    });
  }
  function openTerminal(id: string, { big = false } = {}) {
    const a = state.agents.get(id);
    if (!a) return;
    if (a.status === 'offline') return toast(t('term.offline', { name: a.name }));
    $('#term-dialog').classList.toggle('big', big); // 필드에서 더블클릭으로 열면 화면 가득 크게
    $('#term-title').innerHTML = `${thumbHTML(a.hero)}${esc(t('term.titleOf', { name: a.name }))}`;
    $('#term-dialog').showModal();
    ensureXterm();
    term.id = id;
    term.xt.reset();
    requestAnimationFrame(() => {
      term.fit.fit();
      send({ type: 'resize', id, cols: term.xt.cols, rows: term.xt.rows });
      send({ type: 'attach', id });
      term.xt.focus();
    });
  }
  $('#term-close').onclick = () => $('#term-dialog').close();
  $('#term-dialog').addEventListener('close', () => { term.id = null; });
  // Esc는 Claude Code에서 '중단' 키라서, 모달이 닫히지 않고 터미널로 전달되게 한다
  $('#term-dialog').addEventListener('cancel', (e) => e.preventDefault());

  // quest-ui에 넘기는 콜백 — 아래 글자를 테스트가 검사하므로 콜백 인자는 이 타입으로 정하고, 넘길 때 quest-ui의 QuestDeps로 바꾼다
  type AppQuestDeps = { selectAgent: (id: string) => void; openHire: (roomId: string, o?: { job?: string | null; questId?: string | null }) => void; confirm: (text: string) => boolean; [k: string]: unknown };
  applyStatic();
  // 퀘스트 보기를 붙인다(연결 전). quest-ui가 실패해도 나머지 화면은 그대로 (team-plan 4절)
  try {
    questUi.mountQuestView?.($('#quest-body'), {
      send, t, tx, state: asQuestState(state), renderMarkdown, toast,
      roomId: () => roomFilter.value(),
      selectAgent: (id) => { if (!state.agents.has(id)) return; $('#quest-dialog').close(); state.panel = 'order'; state.orderView = 'order'; select(id); }, // 하위 의뢰 줄 → 팝업을 닫고 그 동료의 의뢰 패널
      openHire: (roomId, { job, questId } = {}) => openHire(null, { roomId, job, questId }),
      openBoardSettings: () => openBoardSettings({ send: send as BoardSend, state }),
      openBoardTerminal,
      confirm: (text) => window.confirm(text),
    } satisfies AppQuestDeps as QuestDeps);
  } catch (e) { console.error('mountQuestView', e); }
  applyView();
  renderConnection();
  // 에셋 팩을 먼저 불러온 뒤 연결한다 (그림·연출·장면 비율이 모두 팩에 있음)
  loadPack().catch((e) => {
    toast(e.message);
    // 팩 없음 폴백: 캐릭터 id(none)가 이름으로 보이지 않게 이름을 준다. 몬스터는 이름 없이 상태만 (U-07)
    return { sprites: {}, heroes: { none: { name: { ko: '기본 모습', en: 'Default look' } } }, monsters: { none: { name: '' } }, states: {}, events: {}, ui: {} } as Pack;
  }).then((pack) => {
    engine = createEngine(pack, { scene: $('#scene'), isQuiet: () => state.quiet });
    engine.preload();
    applyStatic(); // 팩이 바꾼 문구(ui.room.names: 지도 제목·버튼·로비 이름)를 고정 문구에 다시 채운다
    map.render();
    const logo = $('#logo-img');
    if (pack.ui?.logo?.url) { logo.src = pack.ui.logo.url; logo.alt = loc(pack.ui.logo.alt) || t('app.logoAlt'); logo.hidden = false; }
    layoutScene();
    connect();
  });
})();
