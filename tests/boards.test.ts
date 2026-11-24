// dev5 boards.js · board-settings.js 단위 테스트 (가짜 spawn·가짜 시계)
// AC17 전부, AC11(a)(a2), AC16 중 게시판 상태 예외(watchable), 11.20·11.15 설정
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBoards, createScheduler, boardIdOf, roomIdOfBoard, normalizeBoardEntry } from '../server/boards.js';
import type { Board, BoardEvent, BoardQuest, Boards, BoardsDeps, Inflight, Launch, Msg, PublicBoard } from '../server/boards.js';
import type { BoardSettings, PatchResult } from '../server/board-settings.js';
import {
  readBoardSettings, featureEnabled, BOARD_DEFAULTS, validatePatch, applyPatch, ensureBoardModelKey,
  resolveModel, isValidModel,
} from '../server/board-settings.js';

// ── 가짜 시계
function fakeClock(start = Date.UTC(2026, 10, 22, 3, 0, 0)) {
  let t = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void; id: number }>();
  return {
    now: () => t,
    setTimeout: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, ms || 0), fn, id }); return id; },
    clearTimeout: (id: unknown) => { timers.delete(id as number); },
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        let next: { at: number; fn: () => void; id: number } | null = null;
        for (const x of timers.values()) if (x.at <= end && (!next || x.at < next.at || (x.at === next.at && x.id < next.id))) next = x;
        if (!next) break;
        timers.delete(next.id);
        t = next.at;
        next.fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}

function fakeStore() {
  const boxes = new Map<string, BoardEvent[]>();
  const quests = new Map<string, TQuest>();
  return {
    boxes, quests, touches: 0, turns: [] as { roomId: string; m: Record<string, string> }[], blocks: [] as { questId: string; reason: string; info: unknown }[],
    outboxOf(roomId: string) { if (!boxes.has(roomId)) boxes.set(roomId, []); return boxes.get(roomId)!; },
    touch() { this.touches++; },
    countTurn(roomId: string, m: Record<string, string>) { this.turns.push({ roomId, m }); return { ok: true, events: [], effects: [{ t: 'broadcastQuest', questId: Object.keys(m)[0] }] }; },
    block(questId: string, reason: string, info: unknown) { this.blocks.push({ questId, reason, info }); return { ok: true, events: [], effects: [{ t: 'broadcastQuest', questId }] }; },
    get(id: string) { return quests.get(id); },
    activeByRoom(roomId: string) { return [...quests.values()].filter((q) => q.roomId === roomId && !['done', 'cancelled', 'failed'].includes(q.status)); }, // dev2 계약
    byRoom(roomId: string) { return [...quests.values()].filter((q) => q.roomId === roomId); },
  };
}

type TQuest = BoardQuest & { roomId?: string; [k: string]: unknown };
type SetupOpts = {
  clock?: ReturnType<typeof fakeClock>; dataDir?: string; store?: ReturnType<typeof fakeStore>; settings?: Partial<BoardSettings>;
  promptRev?: number | string; lang?: string; env?: Record<string, string>; spawnThrows?: boolean; autoExit?: boolean;
};
type Ctx = ReturnType<typeof setup>;
type TestBoards = Omit<Boards, 'ensure' | 'get' | 'publicBoard' | 'inflight'> & {
  ensure(roomId: string, room?: Board['room']): Board; get(roomId: string): Board; publicBoard(roomId: string): PublicBoard; inflight(roomId: string): Inflight;
};
function setup(opts: SetupOpts = {}) {
  const clock = opts.clock || fakeClock();
  const dataDir = opts.dataDir || mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
  const store = opts.store || fakeStore();
  const calls = {
    spawn: [] as ({ roomId: string } & Launch)[], kill: [] as string[], prompts: [] as { roomId: string; text: string }[],
    commands: [] as { roomId: string; cmd: string }[], logs: [] as { icon: string; k: string; p: Record<string, unknown>; extra: unknown }[],
    pushes: [] as PublicBoard[], revoked: [] as string[],
  };
  let cfg = { ...BOARD_DEFAULTS, budget: { ...BOARD_DEFAULTS.budget }, ...(opts.settings || {}) };
  let rev = opts.promptRev ?? 1;
  let lng = opts.lang ?? 'ko';
  let secretN = 0;
  const env = { JIMUSHO_SUMMON_GAP_MS: '10', JIMUSHO_BOARD_BACKOFF_MS: '5000,30000,120000', ...(opts.env || {}) };
  const deps: BoardsDeps = {
    store, dataDir, env,
    settings: () => cfg,
    promptRev: () => rev,
    lang: () => lng,
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    spawn: (b, launch) => { if (opts.spawnThrows) throw new Error('nope'); calls.spawn.push({ roomId: b.roomId, ...launch }); },
    kill: (b) => { calls.kill.push(b.roomId); if (opts.autoExit !== false) queueMicrotask(() => boards.onExit(b.roomId, { code: 0, byApp: true })); },
    writePrompt: (b, text) => calls.prompts.push({ roomId: b.roomId, text }),
    writeCommand: (b, cmd) => calls.commands.push({ roomId: b.roomId, cmd }),
    issueSecret: (roomId) => ({ secret: `s${++secretN}-${roomId}`, file: null }),
    revokeSecret: (roomId) => calls.revoked.push(roomId),
    batchPrompt: (header, events) => `[batch ${header.batchId}]\n` + events.map((e) => `${e.type}:${e.id}`).join('\n'),
    log: (icon: string, msg: Msg, extra: unknown) => calls.logs.push({ icon, k: msg.k, p: msg.p!, extra }),
    broadcast: (pb) => calls.pushes.push(pb),
  };
  // 테스트는 있는 게시판만 읽는다(없을 때 null인지는 assert가 따로 본다) → 조회 결과를 null 아님으로 본다
  const boards = createBoards(deps) as TestBoards;
  return {
    boards, clock, store, calls, dataDir, deps,
    setCfg: (patch: Partial<BoardSettings>) => { const prev = cfg; cfg = { ...cfg, ...patch }; return prev; },
    setRev: (v: number | string) => { rev = v; },
    setLang: (v: string) => { lng = v; },
    cleanup: () => rmSync(dataDir, { recursive: true, force: true }),
  };
}

const patchError = (r: PatchResult) => (r.ok ? undefined : r.error);
const tick = () => new Promise((r) => setImmediate(r));

// 게시판을 띄우고 SessionStart까지
async function boot(ctx: Ctx, roomId = 'r1'): Promise<Board> {
  ctx.boards.ensure(roomId, { id: roomId, name: '방 ' + roomId });
  ctx.boards.startAll();
  ctx.clock.advance(50);
  ctx.boards.onHook(roomId, { hook_event_name: 'SessionStart', source: 'startup' });
  return ctx.boards.get(roomId)!;
}
// 이벤트를 넣고 디바운스를 지나 묶음이 나가게
function send(ctx: Ctx, roomId: string, events: Partial<BoardEvent>[]) {
  for (const e of events) ctx.boards.enqueue(roomId, e);
  ctx.clock.advance(400);
  return ctx.boards.inflight(roomId);
}
const stopOk = (ctx: Ctx, roomId: string) => {
  ctx.boards.onHook(roomId, { hook_event_name: 'UserPromptSubmit' });
  ctx.boards.noteCall(roomId);
  ctx.boards.onHook(roomId, { hook_event_name: 'Stop' });
};

// ───────────────────────── 기본 모양

test('boards: id 변환과 공개 모양(11.13 board 객체)', async () => {
  const ctx = setup();
  try {
    assert.equal(boardIdOf('r1'), 'board:r1');
    assert.equal(roomIdOfBoard('board:lobby'), 'lobby');
    assert.equal(roomIdOfBoard('a1'), null);
    ctx.boards.ensure('r1', { name: 'A' });
    const pb = ctx.boards.publicBoard('r1');
    for (const k of ['roomId', 'status', 'waitingKind', 'waitingMessage', 'downReason', 'transientUntil', 'model',
      'modelPending', 'dirsPending', 'readScopeLimited', 'turnsToday', 'hp']) assert.ok(k in pb, k);
    assert.equal(pb.status, 'offline');
    assert.equal(pb.model, 'opus');
    assert.equal(ctx.boards.publicBoard('nope'), null);
    assert.equal(ctx.boards.control('nope', 'stop').ok, false);
  } finally { ctx.cleanup(); }
});

test('dev1 재현: 서버 시작 뒤 만든 방의 게시판은 바로 출근하고, 쉬는 중 모델 변경은 새 대화로 다시 출근(AC13d)', async () => {
  const ctx = setup();
  try {
    ctx.boards.ensure('lobby', {});
    ctx.boards.startAll();
    ctx.clock.advance(50);
    ctx.boards.onHook('lobby', { hook_event_name: 'SessionStart', source: 'startup' });
    ctx.boards.ensure('r9', { name: '새 방' }); // createRoom → syncBoards
    ctx.clock.advance(50);
    assert.deepEqual(ctx.calls.spawn.map((x) => x.roomId), ['lobby', 'r9'], '새 방 게시판 출근');
    ctx.boards.onHook('r9', { hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(ctx.boards.publicBoard('r9').status, 'idle');
    ctx.boards.setModel('r9', 'haiku');
    await tick();
    ctx.clock.advance(50);
    const last = ctx.calls.spawn.at(-1)!;
    assert.deepEqual([ctx.calls.spawn.length, last.roomId, last.model, last.resume], [3, 'r9', 'haiku', false]);
    assert.equal(ctx.boards.get('r9').recordedPrompt!.model, 'haiku');
  } finally { ctx.cleanup(); }
});

test('출근 중(booting, SessionStart 전)에 모델을 바꾸면 바로 새 대화로 다시 출근', async () => {
  const ctx = setup();
  try {
    ctx.boards.ensure('r1', {});
    ctx.boards.startAll();
    ctx.clock.advance(50);
    assert.equal(ctx.boards.get('r1').status, 'booting');
    ctx.boards.setModel('r1', 'haiku');
    await tick();
    ctx.clock.advance(50);
    assert.deepEqual(ctx.calls.spawn.map((x) => x.model), ['opus', 'haiku']);
    assert.equal(ctx.calls.spawn[1].resume, false);
  } finally { ctx.cleanup(); }
});

test('startAll 전에 ensure한 게시판은 출근하지 않는다(서버 시작 중, listen 전)', async () => {
  const ctx = setup();
  try {
    ctx.boards.ensure('r1', {});
    ctx.boards.setModel('r1', 'sonnet');
    ctx.clock.advance(1000);
    assert.equal(ctx.calls.spawn.length, 0);
    ctx.boards.startAll();
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn[0].model, 'sonnet');
  } finally { ctx.cleanup(); }
});

test('떠 있지 않은(출근 예정 없음) 게시판의 모델을 바꾸면 출근시킨다', async () => {
  const ctx = setup({ spawnThrows: false });
  try {
    await boot(ctx);
    ctx.boards.control('r1', 'stop');
    await tick();
    ctx.boards.control('r1', 'start');
    ctx.boards.scheduler.remove('board:r1'); // 출근 예정이 사라진 상태를 흉내
    ctx.boards.get('r1').status = 'offline';
    const n = ctx.calls.spawn.length;
    ctx.boards.setModel('r1', 'haiku');
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, n + 1);
    assert.equal(ctx.calls.spawn.at(-1)!.model, 'haiku');
  } finally { ctx.cleanup(); }
});

test('AC1: startAll은 차례로 출근시키고(간격) SessionStart 뒤 idle', async () => {
  const ctx = setup({ env: { JIMUSHO_SUMMON_GAP_MS: '700' } });
  try {
    for (const r of ['r1', 'r2', 'lobby']) ctx.boards.ensure(r, { name: r });
    ctx.boards.startAll();
    ctx.clock.advance(1);
    assert.equal(ctx.calls.spawn.length, 1);
    ctx.clock.advance(700);
    assert.equal(ctx.calls.spawn.length, 2);
    ctx.clock.advance(700);
    assert.equal(ctx.calls.spawn.length, 3);
    assert.equal(ctx.boards.get('r1').status, 'booting');
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(ctx.boards.get('r1').status, 'idle');
    assert.equal(ctx.calls.spawn[0].resume, false);
  } finally { ctx.cleanup(); }
});

// ───────────────────────── outbox · settleBoardTurn (11.4)

test('outbox: 300ms 디바운스로 묶어 한 프롬프트, Stop+인증 호출이면 확정하고 사람 턴을 퀘스트별로 센다', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.boards.enqueue('r1', { type: 'quest.note', origin: 'human', questId: 'qA' });
    ctx.clock.advance(100);
    ctx.boards.enqueue('r1', { type: 'sub.completed', origin: 'system', questId: 'qB' });
    ctx.boards.enqueue('r1', { type: 'quest.answer', origin: 'human', questId: 'qB' });
    ctx.boards.enqueue('r1', { type: 'roster.changed', origin: 'system' });
    assert.equal(ctx.calls.prompts.length, 0);
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 1);
    const ev = ctx.store.outboxOf('r1')[0];
    assert.match(ev.id, /^e_[0-9a-f]{8}$/);
    assert.equal(ev.tries, 0);
    const inf = ctx.boards.inflight('r1');
    assert.equal(inf.eventIds.length, 4);
    assert.equal(inf.count, 4);
    assert.match(inf.batchId, /^b_[0-9a-f]{8}$/);
    assert.equal(ctx.boards.humanOnly('r1', 'qA'), true);
    assert.equal(ctx.boards.humanOnly('r1', 'qB'), false);
    assert.equal(ctx.boards.get('r1').status, 'working');
    stopOk(ctx, 'r1');
    assert.equal(ctx.store.outboxOf('r1').length, 0);
    assert.deepEqual(ctx.store.turns, [{ roomId: 'r1', m: { qA: 'human', qB: 'system' } }]);
    assert.equal(ctx.boards.inflight('r1'), null);
    assert.equal(ctx.boards.publicBoard('r1').turnsToday, 1);
  } finally { ctx.cleanup(); }
});

test('D-B3: settleBoardTurn마다 board.lastTurn {reason, calls, at, zeroCallStop}과 turnEnd 로그', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    assert.equal(ctx.boards.publicBoard('r1').lastTurn, null);
    const turnLogs = () => ctx.calls.logs.filter((l) => l.k === 'qb.boards.turnEnd').map((l) => [l.p.reason, l.p.calls, l.p.events]);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }, { type: 'nudge', questId: 'q1' }]);
    stopOk(ctx, 'r1');
    let lt = ctx.boards.publicBoard('r1').lastTurn!;
    assert.deepEqual([lt.reason, lt.calls, lt.zeroCallStop, lt.at], ['stop', 1, false, ctx.clock.now()]);
    send(ctx, 'r1', [{ type: 'quest.note', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    ctx.boards.onHook('r1', { hook_event_name: 'Stop' }); // 인증 0건
    lt = ctx.boards.publicBoard('r1').lastTurn!;
    assert.deepEqual([lt.reason, lt.calls, lt.zeroCallStop], ['failure', 0, true]);
    ctx.clock.advance(10_000);
    ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'rate_limit' });
    assert.equal(ctx.boards.publicBoard('r1').lastTurn!.reason, 'transient');
    ctx.clock.advance(31_000);
    ctx.boards.onHook('r1', { hook_event_name: 'PostToolUseFailure', is_interrupt: true });
    assert.equal(ctx.boards.publicBoard('r1').lastTurn!.reason, 'aborted');
    // D-B3b: 턴마다 화면 로그 한 줄 — stop(dev4 turnLog)·인증 0건(noCalls)·transient(자기 로그)에는 turnEnd를 남기지 않는다
    assert.deepEqual(turnLogs(), [['aborted', 0, 1]]);
    assert.equal(ctx.calls.logs.filter((l) => l.k === 'qb.boards.noCalls').length, 1);
    assert.equal(ctx.calls.logs.filter((l) => l.k === 'qb.boards.transient').length, 1);
    // 진짜 StopFailure(그 밖의 failure)는 turnEnd 한 줄
    ctx.clock.advance(1000);
    ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'billing_error' });
    assert.deepEqual(turnLogs().at(-1), ['failure', 0, 1]);
    assert.equal(ctx.boards.publicBoard('r1').lastTurn!.zeroCallStop, false);
  } finally { ctx.cleanup(); }
});

test('AC17: 인증 호출 0건 Stop = failure(tries+1), 3번이면 이벤트를 버리고 boardStalled', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', origin: 'system', questId: 'q1' }]);
    for (let i = 1; i <= 3; i++) {
      assert.ok(ctx.boards.inflight('r1'), `try ${i} 전달됨`);
      ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
      ctx.boards.onHook('r1', { hook_event_name: 'Stop' }); // noteCall 없음
      if (i < 3) {
        assert.equal(ctx.store.outboxOf('r1')[0].tries, i);
        ctx.clock.advance(200_000); // 재전송 백오프
      }
    }
    assert.equal(ctx.store.outboxOf('r1').length, 0);
    assert.deepEqual(ctx.store.blocks.map((b) => [b.questId, b.reason]), [['q1', 'boardStalled']]);
    assert.deepEqual(ctx.store.blocks[0].info, { events: ['quest.posted'] }, 'byBoard는 noAdventurer 전용(D-Z3)');
    assert.equal(ctx.store.turns.length, 0);
  } finally { ctx.cleanup(); }
});

test('D-C6: store 변경 Result(countTurn·block boardStalled)를 onDomain으로 넘긴다', async () => {
  const ctx = setup();
  try {
    const got: { effects: unknown[] }[] = [];
    ctx.deps.onDomain = (r) => got.push(r as { effects: unknown[] });
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    stopOk(ctx, 'r1');
    assert.deepEqual(got.map((r) => r.effects[0]), [{ t: 'broadcastQuest', questId: 'q1' }], 'countTurn');
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q2' }]);
    for (let i = 0; i < 3; i++) {
      ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
      ctx.boards.onHook('r1', { hook_event_name: 'Stop' });
      ctx.clock.advance(200_000);
    }
    assert.deepEqual(got.at(-1)!.effects, [{ t: 'broadcastQuest', questId: 'q2' }], 'block(boardStalled)');
    // onDomain이 던져도 boards는 계속 간다
    ctx.deps.onDomain = () => { throw new Error('x'); };
    send(ctx, 'r1', [{ type: 'nudge', questId: 'q3' }]);
    stopOk(ctx, 'r1');
    assert.equal(ctx.store.outboxOf('r1').length, 0);
    assert.ok(ctx.calls.logs.some((l) => l.k === 'qb.boards.domainFail'));
  } finally { ctx.cleanup(); }
});

test('AC11(a): rate_limit StopFailure 5번 연속에도 이벤트는 남고 tries 그대로, 대기 표시는 30s→2m→… 상한 30분', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', origin: 'system', questId: 'q1' }]);
    const waits = [];
    for (let i = 0; i < 6; i++) {
      assert.ok(ctx.boards.inflight('r1'));
      ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'rate_limit' });
      const pb = ctx.boards.publicBoard('r1');
      waits.push(pb.transientUntil! - ctx.clock.now());
      assert.equal(ctx.boards.watchable('r1'), false, 'transient 중 정체 감시 안 함(AC16)');
      ctx.clock.advance(waits[i] + 1); // 대기가 끝나면 바로 다시 보낸다
    }
    assert.deepEqual(waits, [30_000, 120_000, 300_000, 600_000, 1_800_000, 1_800_000]);
    assert.equal(ctx.store.outboxOf('r1').length, 1);
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
    stopOk(ctx, 'r1');
    assert.equal(ctx.store.outboxOf('r1').length, 0);
    // 확정되면 단계 초기화
    send(ctx, 'r1', [{ type: 'nudge', origin: 'human', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'overloaded' });
    assert.equal(ctx.boards.publicBoard('r1').transientUntil! - ctx.clock.now(), 30_000);
  } finally { ctx.cleanup(); }
});

test('AC11(a): 턴 도중 크래시 → 다시 출근한 뒤 같은 이벤트가 다시 전달된다(tries+1)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    const inf = send(ctx, 'r1', [{ type: 'quest.posted', origin: 'system', questId: 'q1' }]);
    const id = inf.eventIds[0];
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    ctx.boards.onExit('r1', { code: 1 });
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 1);
    assert.ok(ctx.boards.scheduler.has('board:r1'), '백오프 대기 중에도 scheduler.has (D-Z17)');
    ctx.clock.advance(5_000 + 50);
    assert.equal(ctx.calls.spawn.length, 2);
    assert.equal(ctx.calls.spawn[1].resume, true, '크래시 재출근은 같은 대화');
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'resume' });
    ctx.clock.advance(10_000);
    assert.equal(ctx.boards.inflight('r1')?.eventIds[0], id);
  } finally { ctx.cleanup(); }
});

test('AC11(a2): aborted(Esc·idle_prompt·SessionEnd·앱 퇴근)는 tries 변화 없이 다시 전달', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', origin: 'system', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'PostToolUseFailure', is_interrupt: true });
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
    ctx.clock.advance(400);
    assert.ok(ctx.boards.inflight('r1'), 'Esc 뒤 재전달');
    ctx.boards.onHook('r1', { hook_event_name: 'Notification', notification_type: 'idle_prompt' });
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
    ctx.clock.advance(400);
    assert.ok(ctx.boards.inflight('r1'), 'idle_prompt 정리 뒤 재전달');
    ctx.boards.onHook('r1', { hook_event_name: 'SessionEnd', reason: 'other' });
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
    ctx.boards.control('r1', 'restart');
    await tick();
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 2, 'restart = 퇴근 뒤 다시 출근');
  } finally { ctx.cleanup(); }
});

test('AC11(a2): inflight가 30분을 넘으면 되돌리고, 그 턴이 끝날 때까지 변경 호출을 받는다(A-16)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    const inf = send(ctx, 'r1', [{ type: 'quest.posted', origin: 'system', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    ctx.clock.advance(30 * 60_000 + 1);
    const late = ctx.boards.inflight('r1');
    assert.equal(late.expired, true);
    assert.equal(late.batchId, inf.batchId);
    assert.equal(ctx.store.outboxOf('r1').length, 1);
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
    ctx.boards.noteCall('r1');
    ctx.boards.onHook('r1', { hook_event_name: 'Stop' });
    ctx.clock.advance(400);
    const again = ctx.boards.inflight('r1');
    assert.ok(again && !again.expired, '재전송');
    assert.notEqual(again.batchId, inf.batchId);
    // 되돌린 턴이 사용 한도로 끝나도 대기를 건다
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    ctx.clock.advance(30 * 60_000 + 1);
    ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'rate_limit' });
    assert.ok(ctx.boards.publicBoard('r1').transientUntil! > ctx.clock.now());
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
  } finally { ctx.cleanup(); }
});

test('D-Z4: blocked(budget) 퀘스트의 system 이벤트는 보류, human은 전달', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.store.quests.set('q1', { id: 'q1', roomId: 'r1', status: 'blocked', blockedReason: 'budget' });
    const inf = send(ctx, 'r1', [
      { type: 'sub.completed', origin: 'system', questId: 'q1' },
      { type: 'quest.note', origin: 'human', questId: 'q1' },
    ]);
    assert.equal(inf.events.length, 1);
    assert.equal(inf.events[0].type, 'quest.note');
    stopOk(ctx, 'r1');
    assert.equal(ctx.store.outboxOf('r1').length, 1, 'system 이벤트는 남는다');
    ctx.store.quests.get('q1')!.status = 'in_progress';
    ctx.boards.flush('r1');
    assert.equal(ctx.boards.inflight('r1').events[0].type, 'sub.completed');
  } finally { ctx.cleanup(); }
});

test('batchPrompt가 빈 글을 돌려주면 기본 형식으로 보낸다', async () => {
  const ctx = setup();
  try {
    ctx.deps.batchPrompt = () => '';
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    assert.match(ctx.calls.prompts[0].text, /^\[batch b_[0-9a-f]{8}\]\nquest\.posted q1$/);
  } finally { ctx.cleanup(); }
});

test('batchPrompt가 던져도 기본 형식으로 보내고 로그를 남긴다(이벤트가 멈추지 않음)', async () => {
  const ctx = setup();
  try {
    ctx.deps.batchPrompt = () => { throw new Error('boom'); };
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    assert.equal(ctx.calls.prompts.length, 1);
    assert.match(ctx.calls.prompts[0].text, /^\[batch b_[0-9a-f]{8}\]\nquest\.posted q1$/);
    assert.ok(ctx.boards.inflight('r1'), '묶음 턴으로 잡힌다');
    assert.ok(ctx.calls.logs.some((l) => l.k === 'qb.boards.promptFail' && l.p.error === 'boom'));
  } finally { ctx.cleanup(); }
});

test('외부 입력 턴: 묶음 없이 온 UserPromptSubmit은 inflight 없음(변경 도구 거부의 근거)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
    assert.equal(ctx.boards.inflight('r1'), null);
    assert.equal(ctx.boards.get('r1').status, 'working');
    ctx.boards.enqueue('r1', { type: 'quest.posted', questId: 'q1' });
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 0, '일하는 중에는 보내지 않는다');
    ctx.boards.onHook('r1', { hook_event_name: 'Stop' });
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 1);
    assert.equal(ctx.store.outboxOf('r1')[0].origin, 'system', 'origin 기본값');
  } finally { ctx.cleanup(); }
});

test('압축 중에는 보내지 않고, compact 뒤 다음 묶음 맨 앞에 digest(AC11 d)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.store.quests.set('q1', { id: 'q1', roomId: 'r1', status: 'in_progress', title: '소개 글', round: 1, subs: [{ status: 'working', round: 1 }] });
    ctx.boards.onHook('r1', { hook_event_name: 'PreCompact', trigger: 'auto' });
    send(ctx, 'r1', [{ type: 'sub.completed', questId: 'q1' }]);
    assert.equal(ctx.calls.prompts.length, 0);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'compact' });
    ctx.boards.onHook('r1', { hook_event_name: 'PostCompact' });
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 1);
    assert.match(ctx.calls.prompts[0].text, /^\[오츠카레 사무소 · 게시판 상태 요약 · 활성 퀘스트 1건\]\n- q1 · in_progress · 소개 글 · working 1/);
    assert.match(ctx.calls.prompts[0].text, /\[batch b_/);
    stopOk(ctx, 'r1');
    send(ctx, 'r1', [{ type: 'nudge', origin: 'human', questId: 'q1' }]);
    assert.doesNotMatch(ctx.calls.prompts[1].text, /상태 요약/, 'digest는 한 번만');
  } finally { ctx.cleanup(); }
});

// ───────────────────────── 수명주기 (11.8, AC17)

test('AC17: 크래시 백오프 5s→30s, 10분 안에 3번이면 down(crash)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.boards.onExit('r1', { code: 0 }); // 앱이 끄지 않은 코드 0도 크래시(E7)
    assert.equal(ctx.boards.get('r1').status, 'offline');
    ctx.clock.advance(4_999);
    assert.equal(ctx.calls.spawn.length, 1);
    ctx.clock.advance(100);
    assert.equal(ctx.calls.spawn.length, 2);
    ctx.boards.onExit('r1', { code: 1 });
    ctx.clock.advance(29_000);
    assert.equal(ctx.calls.spawn.length, 2);
    ctx.clock.advance(1_100);
    assert.equal(ctx.calls.spawn.length, 3);
    ctx.boards.onExit('r1', { code: 1 });
    const pb = ctx.boards.publicBoard('r1');
    assert.equal(pb.status, 'down');
    assert.equal(pb.downReason, 'crash');
    assert.equal(ctx.boards.scheduler.has('board:r1'), false);
    assert.equal(ctx.boards.watchable('r1'), false, 'down 중 정체 감시 안 함(AC16)');
    ctx.clock.advance(10 * 60_000);
    assert.equal(ctx.calls.spawn.length, 3, '다시 출근하지 않는다');
    // 다시 출근 버튼
    ctx.boards.control('r1', 'start');
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 4);
  } finally { ctx.cleanup(); }
});

test('크래시 백오프: 정상 턴(Stop) 뒤 연속 카운터가 풀리고, 10분이 지난 크래시는 세지 않는다', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.boards.onExit('r1', { code: 1 });
    ctx.clock.advance(5_100);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'resume' });
    ctx.boards.onHook('r1', { hook_event_name: 'Stop' });
    ctx.clock.advance(11 * 60_000);
    ctx.boards.onExit('r1', { code: 1 });
    ctx.clock.advance(5_100);
    assert.equal(ctx.calls.spawn.length, 3, '다시 5초 뒤 출근');
    ctx.boards.onExit('r1', { code: 1 });
    assert.notEqual(ctx.boards.get('r1').status, 'down');
  } finally { ctx.cleanup(); }
});

test('backoff/scheduler는 동료 키에도 쓸 수 있다(D-Z17)', async () => {
  const ctx = setup();
  try {
    let ran = 0;
    let gaveUp = 0;
    const r1 = ctx.boards.backoff('agent-7', { run: () => ran++, onGiveUp: () => gaveUp++ });
    assert.deepEqual([r1.scheduled, r1.delayMs], [true, 5000]);
    assert.ok(ctx.boards.scheduler.has('agent-7'));
    ctx.clock.advance(5_100);
    assert.equal(ran, 1);
    assert.equal(ctx.boards.scheduler.has('agent-7'), false);
    assert.equal(ctx.boards.backoff('agent-7', { run: () => ran++ }).delayMs, 30000);
    assert.equal(ctx.boards.backoff('agent-7', { run: () => ran++, onGiveUp: () => gaveUp++ }).scheduled, false);
    assert.equal(gaveUp, 1);
    assert.equal(ctx.boards.scheduler.has('agent-7'), false);
  } finally { ctx.cleanup(); }
});

test('scheduler: 간격·중복 없음·remove·던져도 멈추지 않음', () => {
  const clock = fakeClock();
  const logs: string[] = [];
  const s = createScheduler({ ...clock, env: { JIMUSHO_SUMMON_GAP_MS: '500' }, log: (i, msg) => logs.push(msg.k) });
  const ran: string[] = [];
  assert.equal(s.add('a', () => { ran.push('a'); throw new Error('x'); }), true);
  assert.equal(s.add('a', () => ran.push('a2')), false);
  s.add('b', () => ran.push('b'));
  s.add('c', () => ran.push('c'));
  s.remove('c');
  assert.equal(s.size(), 2);
  clock.advance(1);
  assert.deepEqual(ran, ['a']);
  clock.advance(499);
  assert.deepEqual(ran, ['a', 'b']);
  assert.deepEqual(logs, ['qb.boards.schedulerError']);
  assert.equal(s.size(), 0);
});

test('AC17: 폴더 신뢰 거부 → 바로 down(trust), 다시 출근으로 다시 묻는다', async () => {
  const ctx = setup();
  try {
    ctx.boards.ensure('r1', { name: 'A' });
    ctx.boards.startAll();
    ctx.clock.advance(50);
    ctx.boards.onWaiting('r1', 'trust', '폴더를 신뢰할까요?');
    assert.equal(ctx.boards.publicBoard('r1').status, 'waiting');
    assert.equal(ctx.boards.publicBoard('r1').waitingKind, 'trust');
    ctx.boards.onTrust('r1', false);
    await tick();
    const pb = ctx.boards.publicBoard('r1');
    assert.equal(pb.status, 'down');
    assert.equal(pb.downReason, 'trust');
    assert.deepEqual(ctx.calls.kill, ['r1']);
    ctx.clock.advance(10 * 60_000);
    assert.equal(ctx.calls.spawn.length, 1, '백오프로 다시 띄우지 않는다');
    ctx.boards.control('r1', 'start');
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 2);
  } finally { ctx.cleanup(); }
});

test('AC17: StopFailure model_not_found → down(model), outbox 유지. 이전 모델로 → 새 대화로 출근', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.boards.setModel('r1', 'claude-bogus-9');
    // 쉬는 중이고 outbox 빔 → 즉시 새 대화
    await tick();
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 2);
    assert.equal(ctx.calls.spawn[1].model, 'claude-bogus-9');
    assert.equal(ctx.calls.spawn[1].resume, false);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'model_not_found' });
    await tick();
    const pb = ctx.boards.publicBoard('r1');
    assert.deepEqual([pb.status, pb.downReason], ['down', 'model']);
    assert.equal(ctx.store.outboxOf('r1').length, 1);
    assert.equal(ctx.store.outboxOf('r1')[0].tries, 0);
    ctx.clock.advance(10 * 60_000);
    assert.equal(ctx.calls.spawn.length, 2, '백오프 없음');
    ctx.boards.setModel('r1', null); // 전역 따름(opus)
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 3);
    assert.equal(ctx.calls.spawn[2].model, 'opus');
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    ctx.clock.advance(400);
    assert.match(ctx.calls.prompts.at(-1)!.text, /상태 요약/, '새 대화 + digest');
  } finally { ctx.cleanup(); }
});

test('qa1 경합: down(model) 뒤 퇴근이 끝나기 전에 모델을 바꿔도, 퇴근이 끝나면 새 대화로 다시 출근', async () => {
  const ctx = setup({ autoExit: false });
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'model_not_found' });
    assert.deepEqual(ctx.calls.kill, ['r1'], 'down(model)이 퇴근시킴(아직 onExit 전)');
    ctx.boards.setModel('r1', 'default');
    ctx.boards.onExit('r1', { byApp: true });
    ctx.clock.advance(60_000);
    const pb = ctx.boards.publicBoard('r1');
    assert.equal(ctx.calls.spawn.length, 2, '다시 출근');
    assert.deepEqual([ctx.calls.spawn[1].model, ctx.calls.spawn[1].resume], ['default', false]);
    assert.deepEqual([pb.status, pb.modelPending], ['booting', false]);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    ctx.clock.advance(400);
    assert.ok(ctx.boards.inflight('r1')?.events.some((e) => e.type === 'quest.posted'), '같은 이벤트를 받는다');
  } finally { ctx.cleanup(); }
});

test('D-B5: 쉬는 중 실행 인자 변경(onLaunchChanged)은 곧바로 같은 대화(--resume)로 다시 출근, digest 없음', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    stopOk(ctx, 'r1'); // 대화 기록이 생김
    const sid = ctx.calls.spawn[0].sessionId;
    assert.deepEqual(ctx.boards.onLaunchChanged('r1'), { ok: true, relaunch: 'now' });
    await tick();
    ctx.clock.advance(50);
    assert.equal(ctx.calls.kill.length, 1);
    assert.deepEqual([ctx.calls.spawn.length, ctx.calls.spawn[1].sessionId, ctx.calls.spawn[1].resume], [2, sid, true]);
    assert.ok(ctx.calls.logs.some((l) => l.k === 'qb.boards.relaunch'));
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'resume' });
    send(ctx, 'r1', [{ type: 'nudge', questId: 'q1' }]);
    assert.doesNotMatch(ctx.calls.prompts.at(-1)!.text, /상태 요약/, '같은 대화라 digest 없음');
  } finally { ctx.cleanup(); }
});

test('D-B5: 일하는 중이면 그 턴이 끝난 뒤 다시 출근, 남은 이벤트는 다시 출근한 뒤 전달', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    assert.deepEqual(ctx.boards.onLaunchChanged('r1'), { ok: true, relaunch: 'afterTurn' });
    assert.equal(ctx.calls.kill.length, 0, '턴 도중에는 끄지 않음');
    ctx.boards.enqueue('r1', { type: 'sub.completed', questId: 'q1' }); // 턴 도중 새 이벤트
    ctx.boards.noteCall('r1');
    ctx.boards.onHook('r1', { hook_event_name: 'Stop' });
    await tick();
    ctx.clock.advance(400);
    assert.equal(ctx.calls.kill.length, 1);
    assert.equal(ctx.calls.prompts.length, 1, '남은 이벤트를 옛 인자로 보내지 않음');
    assert.equal(ctx.calls.spawn.length, 2);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'resume' });
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 2);
    assert.ok(ctx.boards.inflight('r1').events.some((e) => e.type === 'sub.completed'));
  } finally { ctx.cleanup(); }
});

test('D-B5: 떠 있지 않으면 다음 출근에 저절로, 모델 변경 대기가 있으면 새 대화 쪽이 이김, 모르는 방은 오류', async () => {
  const ctx = setup();
  try {
    ctx.boards.ensure('r1', {});
    assert.deepEqual(ctx.boards.onLaunchChanged('r1'), { ok: true, relaunch: 'nextStart' });
    assert.equal(ctx.boards.onLaunchChanged('zz').ok, false);
    ctx.boards.startAll();
    ctx.clock.advance(50);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    ctx.boards.setModel('r1', 'haiku');
    ctx.boards.onLaunchChanged('r1');
    ctx.boards.noteCall('r1');
    ctx.boards.onHook('r1', { hook_event_name: 'Stop' });
    await tick();
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 2, '한 번만 다시 출근');
    assert.deepEqual([ctx.calls.spawn[1].model, ctx.calls.spawn[1].resume], ['haiku', false]);
    assert.ok(!ctx.calls.logs.some((l) => l.k === 'qb.boards.relaunch'));
  } finally { ctx.cleanup(); }
});

test('AC13d·AC17: 일하는 중 모델 변경은 modelPending → 턴이 끝난 뒤 새 대화 + digest', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    ctx.boards.setModel('r1', 'sonnet');
    assert.equal(ctx.boards.publicBoard('r1').modelPending, true);
    assert.equal(ctx.boards.publicBoard('r1').model, 'sonnet');
    assert.equal(ctx.calls.kill.length, 0);
    stopOk(ctx, 'r1');
    await tick();
    ctx.clock.advance(50);
    assert.equal(ctx.calls.kill.length, 1);
    assert.equal(ctx.calls.spawn.length, 2);
    assert.deepEqual([ctx.calls.spawn[1].model, ctx.calls.spawn[1].resume], ['sonnet', false]);
    assert.notEqual(ctx.calls.spawn[1].sessionId, ctx.calls.spawn[0].sessionId);
    assert.equal(ctx.boards.publicBoard('r1').modelPending, false);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    send(ctx, 'r1', [{ type: 'nudge', questId: 'q1' }]);
    assert.match(ctx.calls.prompts.at(-1)!.text, /^\[오츠카레 사무소 · 게시판 상태 요약/);
  } finally { ctx.cleanup(); }
});

test('6.8·6.6: modelSource(room|global), down(model)이면 prevModel = 마지막 정상 모델(재시작 뒤에도)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
  try {
    const a = setup({ dataDir });
    await boot(a);
    assert.deepEqual([a.boards.publicBoard('r1').modelSource, a.boards.publicBoard('r1').prevModel], ['global', null]);
    send(a, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    stopOk(a, 'r1'); // opus로 정상 턴
    a.boards.flushNow();
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'boards.json'), 'utf8')).boards.r1.goodModel, 'opus');

    const b = setup({ dataDir });
    await boot(b);
    b.boards.setModel('r1', 'claude-bogus-9');
    await tick(); b.clock.advance(50);
    b.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(b.boards.publicBoard('r1').modelSource, 'room');
    assert.equal(b.boards.publicBoard('r1').prevModel, null, 'down(model)이 아니면 null');
    send(b, 'r1', [{ type: 'quest.posted', questId: 'q2' }]);
    b.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'model_not_found' });
    await tick();
    const pb = b.boards.publicBoard('r1');
    assert.deepEqual([pb.status, pb.downReason, pb.prevModel], ['down', 'model', 'opus']);
    b.boards.setModel('r1', pb.prevModel); // `이전 모델로`
    b.clock.advance(50);
    assert.equal(b.calls.spawn.at(-1)!.model, 'opus');
    assert.equal(b.boards.publicBoard('r1').prevModel, null);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('전역 모델 변경(setModel(null))은 방별 값이 없는 게시판만 다시 출근, default면 model=default', async () => {
  const ctx = setup();
  try {
    await boot(ctx, 'r1');
    ctx.boards.ensure('r2', { name: 'B' });
    ctx.boards.startAll();
    ctx.clock.advance(50);
    ctx.boards.onHook('r2', { hook_event_name: 'SessionStart', source: 'startup' });
    ctx.boards.setModel('r2', 'haiku');
    await tick(); ctx.clock.advance(50);
    ctx.boards.onHook('r2', { hook_event_name: 'SessionStart', source: 'startup' });
    const before = ctx.calls.spawn.length;
    const prev = ctx.setCfg({ model: 'default' });
    ctx.boards.onSettingsChanged(prev, { ...prev, model: 'default' });
    await tick(); ctx.clock.advance(50);
    const fresh = ctx.calls.spawn.slice(before);
    assert.deepEqual(fresh.map((s) => [s.roomId, s.model]), [['r1', 'default']]);
  } finally { ctx.cleanup(); }
});

test('AC17: 재시작해도 같은 sid로 --resume(모델·rev·언어 그대로), 하나라도 바뀌면 새 대화', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
  try {
    const a = setup({ dataDir });
    await boot(a);
    send(a, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    stopOk(a, 'r1');
    a.boards.flushNow();
    const sid = a.calls.spawn[0].sessionId;
    const json = JSON.parse(readFileSync(join(dataDir, 'boards.json'), 'utf8'));
    assert.equal(json.boards.r1.sessionId, sid);
    assert.equal(json.boards.r1.hasHistory, true);
    assert.deepEqual(Object.keys(json.boards.r1.recordedPrompt).sort(), ['at', 'lang', 'model', 'promptRev', 'sessionId']);

    const b = setup({ dataDir });
    await boot(b);
    assert.deepEqual([b.calls.spawn[0].sessionId, b.calls.spawn[0].resume], [sid, true]);
    b.boards.flushNow();

    const c = setup({ dataDir, promptRev: 2 });
    await boot(c);
    assert.equal(c.calls.spawn[0].resume, false, '프롬프트 rev 변경');
    assert.notEqual(c.calls.spawn[0].sessionId, sid);
    c.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    c.boards.onHook('r1', { hook_event_name: 'Stop' });
    c.boards.flushNow();

    const d = setup({ dataDir, promptRev: 2, lang: 'en' });
    await boot(d);
    assert.equal(d.calls.spawn[0].resume, false, '언어 변경');
    send(d, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    assert.match(d.calls.prompts[0].text, /^\[Otsukare Office · board state digest/);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('11.1 #16: boards.json 전용 정규화 — 동료 모양 recordedPrompt는 버리고 새 대화, 깨진 파일도 견딘다', () => {
  assert.equal(normalizeBoardEntry({ sessionId: 's', hasHistory: true, recordedPrompt: { sessionId: 's', parts: {}, text: 'x' } })!.hasHistory, false);
  const ok = normalizeBoardEntry({ sessionId: 's', hasHistory: true, model: 'sonnet', stoppedByUser: true, recordedPrompt: { sessionId: 's', model: 'sonnet', promptRev: 3, lang: 'ko', at: 1 } });
  assert.deepEqual(ok, { sessionId: 's', hasHistory: true, model: 'sonnet', stoppedByUser: true, recordedPrompt: { sessionId: 's', model: 'sonnet', promptRev: 3, lang: 'ko', at: 1 } });
  assert.equal(normalizeBoardEntry({ sessionId: 's', model: 'bad model!' })!.model, undefined);
  assert.equal(normalizeBoardEntry(null), null);
  const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
  try {
    writeFileSync(join(dataDir, 'boards.json'), '{broken');
    const ctx = setup({ dataDir });
    ctx.boards.ensure('r1', {});
    assert.equal(ctx.boards.get('r1').status, 'offline');
    assert.ok(ctx.calls.logs.some((l) => l.k === 'qb.boards.readFail'));
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('D-S1: boards.json 항목마다 기본값, 읽을 수 없는 항목은 버리고 로그, 나머지는 살린다', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
  try {
    writeFileSync(join(dataDir, 'boards.json'), JSON.stringify({ version: 1, boards: {
      r_ok: { sessionId: 'sid-ok', hasHistory: true, model: 'sonnet', recordedPrompt: { sessionId: 'sid-ok', model: 'sonnet', promptRev: 1, lang: 'ko', at: 1 } },
      r_def: { sessionId: 'sid-def', hasHistory: 'yes', model: 'bad model!', stoppedByUser: 'true', recordedPrompt: 7 },
      r_bad: { hasHistory: true },
      r_null: null,
      '../evil': { sessionId: 'sid-x' },
    } }));
    const ctx = setup({ dataDir });
    const dropped = ctx.calls.logs.filter((l) => l.k === 'qb.boards.entryDropped').map((l) => l.p.roomId).sort();
    assert.deepEqual(dropped, ['../evil', 'r_bad', 'r_null']);
    const ok = ctx.boards.ensure('r_ok', {});
    assert.deepEqual([ok.sessionId, ok.hasHistory, ok.model], ['sid-ok', true, 'sonnet']);
    const def = ctx.boards.ensure('r_def', {});
    assert.deepEqual([def.sessionId, def.hasHistory, def.model, def.stoppedByUser, def.recordedPrompt], ['sid-def', false, undefined, false, null], '틀린 필드는 기본값');
    const fresh = ctx.boards.ensure('r_bad', {});
    assert.notEqual(fresh.sessionId, undefined, '버린 항목은 새 게시판으로');
    assert.equal(existsSync(join(dataDir, 'boards.json.bad')), false, '항목만 틀리면 파일은 그대로 쓴다');
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('D-S1: boards.json이 깨지면(.json 문법·모양) .bad로 옮기고 빈 상태로 시작, 다음 저장이 원본을 덮지 않는다', async () => {
  for (const body of ['{broken', '[1,2]', JSON.stringify({ boards: 'x' })]) {
    const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
    try {
      writeFileSync(join(dataDir, 'boards.json'), body);
      const ctx = setup({ dataDir });
      assert.ok(ctx.calls.logs.some((l) => l.k === 'qb.boards.readFail'), body);
      assert.equal(readFileSync(join(dataDir, 'boards.json.bad'), 'utf8'), body, '원본 보존');
      await boot(ctx);
      assert.equal(ctx.calls.spawn.length, 1, '서버(게시판)는 뜬다');
      ctx.boards.flushNow();
      assert.equal(JSON.parse(readFileSync(join(dataDir, 'boards.json'), 'utf8')).boards.r1.sessionId, ctx.calls.spawn[0].sessionId);
      assert.equal(readFileSync(join(dataDir, 'boards.json.bad'), 'utf8'), body);
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  }
});

test('AC17(R3-3-07): 게시판 정지는 재시작 뒤에도 down(user)로 남고 출근하지 않는다. 다시 출근하면 풀린다', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
  try {
    const a = setup({ dataDir });
    await boot(a);
    a.boards.control('r1', 'stop');
    await tick();
    assert.deepEqual([a.boards.publicBoard('r1').status, a.boards.publicBoard('r1').downReason], ['down', 'user']);
    a.boards.enqueue('r1', { type: 'quest.posted', questId: 'q1' }); // 게시는 받아 둔다
    a.clock.advance(60_000);
    assert.equal(a.calls.spawn.length, 1);
    a.boards.flushNow();
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'boards.json'), 'utf8')).boards.r1.stoppedByUser, true);

    const b = setup({ dataDir, settings: { mode: 'onDemand' } });
    b.boards.ensure('r1', {});
    b.boards.startAll();
    b.boards.enqueue('r1', { type: 'quest.posted', questId: 'q2' });
    b.clock.advance(60_000);
    assert.equal(b.calls.spawn.length, 0, '서버 시작·onDemand 모두 출근하지 않음');
    assert.deepEqual([b.boards.publicBoard('r1').status, b.boards.publicBoard('r1').downReason], ['down', 'user']);
    b.boards.control('r1', 'start');
    b.clock.advance(50);
    assert.equal(b.calls.spawn.length, 1);
    b.boards.flushNow();
    assert.equal('stoppedByUser' in JSON.parse(readFileSync(join(dataDir, 'boards.json'), 'utf8')).boards.r1, false, 'true일 때만 키');
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('control all: 전부 정지·전부 출근', async () => {
  const ctx = setup();
  try {
    await boot(ctx, 'r1');
    ctx.boards.ensure('r2', {});
    assert.equal(ctx.boards.control('all', 'stop').ok, true);
    await tick();
    assert.deepEqual(ctx.boards.publicList().map((p) => p.downReason), ['user', 'user']);
    ctx.boards.control('all', 'start');
    ctx.clock.advance(100);
    assert.equal(ctx.calls.spawn.length, 3);
    assert.equal(ctx.boards.control('r1', 'jump').ok, false);
  } finally { ctx.cleanup(); }
});

test('AC17: onDemand — 처음엔 sleeping, outbox에 이벤트가 생기면 출근해 전달, 쉬면 다시 절전', async () => {
  const ctx = setup({ settings: { mode: 'onDemand' }, env: { JIMUSHO_BOARD_SLEEP_MS: '60000' } });
  try {
    ctx.boards.ensure('r1', {});
    ctx.boards.startAll();
    ctx.clock.advance(1000);
    assert.equal(ctx.boards.publicBoard('r1').status, 'sleeping');
    assert.equal(ctx.boards.watchable('r1'), false, 'sleeping 중 정체 감시 안 함(AC16)');
    assert.equal(ctx.calls.spawn.length, 0);
    ctx.boards.enqueue('r1', { type: 'quest.posted', questId: 'q1' });
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 1);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 1);
    stopOk(ctx, 'r1');
    ctx.clock.advance(60_001);
    await tick();
    assert.equal(ctx.boards.publicBoard('r1').status, 'sleeping');
  } finally { ctx.cleanup(); }
});

test('컨텍스트 정리: 활성 0 + 쉼 + outbox 빔 + 10분 → /clear, HP<30 → /compact (writeCommand, 턴 아님)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    stopOk(ctx, 'r1');
    ctx.clock.advance(10 * 60_000 + 1);
    assert.deepEqual(ctx.calls.commands.map((c) => c.cmd), ['/clear']);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' }); // 명령 자체의 제출은 무시
    assert.equal(ctx.boards.get('r1').status, 'idle');
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'clear', session_id: 'new-sid' });
    assert.equal(ctx.boards.get('r1').sessionId, 'new-sid');
    assert.equal(ctx.boards.get('r1').rt.needsDigest, true);
    ctx.boards.onContext('r1', { hp: 20 });
    assert.deepEqual(ctx.calls.commands.map((c) => c.cmd), ['/clear', '/compact']);
    assert.equal(ctx.store.turns.length, 1);
  } finally { ctx.cleanup(); }
});

test('11.8: 마지막 턴 때 활성 퀘스트가 있었어도, 게시판 턴 없이 끝나면(사람 확인) 10분 뒤 /clear', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    ctx.store.quests.set('q1', { id: 'q1', roomId: 'r1', status: 'reviewing' });
    send(ctx, 'r1', [{ type: 'sub.completed', questId: 'q1' }]);
    stopOk(ctx, 'r1');
    ctx.clock.advance(10 * 60_000 + 1);
    assert.equal(ctx.calls.commands.length, 0, '활성이 있으면 정리하지 않는다');
    ctx.store.quests.get('q1')!.status = 'done'; // 사람이 confirmQuest — 게시판 턴 없음
    ctx.clock.advance(11 * 60_000 + 1); // 활성 확인(1분 간격) 뒤 10분
    assert.deepEqual(ctx.calls.commands.map((c) => c.cmd), ['/clear']);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'clear', session_id: 'sid-2' });
    ctx.clock.advance(60 * 60_000);
    assert.equal(ctx.calls.commands.length, 1, '빈 대화는 다시 정리하지 않는다');
  } finally { ctx.cleanup(); }
});

test('11.8 onDemand: 활성이 남아 있던 게시판도 퀘스트가 끝나면 절전', async () => {
  const ctx = setup({ settings: { mode: 'onDemand' }, env: { JIMUSHO_BOARD_SLEEP_MS: '60000' } });
  try {
    ctx.boards.ensure('r1', {});
    ctx.boards.startAll();
    ctx.store.quests.set('q1', { id: 'q1', roomId: 'r1', status: 'reviewing' });
    ctx.boards.enqueue('r1', { type: 'sub.completed', questId: 'q1' });
    ctx.clock.advance(50);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    ctx.clock.advance(400);
    stopOk(ctx, 'r1');
    ctx.clock.advance(60_001);
    assert.equal(ctx.boards.publicBoard('r1').status, 'idle');
    ctx.store.quests.get('q1')!.status = 'done';
    ctx.clock.advance(120_001); // 활성 확인(1분) 뒤 절전 대기(1분)
    await tick();
    assert.equal(ctx.boards.publicBoard('r1').status, 'sleeping');
  } finally { ctx.cleanup(); }
});

// D-B4: 퀘스트 하나를 묶음 턴 n번으로 처리하고 끝낸다(사람 confirm, 게시판 턴 없음)
function runQuest(ctx: Ctx, qid: string, turns = 1, status = 'done') {
  ctx.store.quests.set(qid, { id: qid, roomId: 'r1', status: 'in_progress' });
  for (let i = 0; i < turns; i++) { send(ctx, 'r1', [{ type: i ? 'sub.completed' : 'quest.posted', questId: qid }]); stopOk(ctx, 'r1'); }
  ctx.store.quests.get(qid)!.status = status;
}
const clears = (ctx: Ctx) => ctx.calls.commands.filter((c) => c.cmd === '/clear').length;

test('D-B4 A: 퀘스트가 연달아 와도(10분 쉼 없음) 끝난 퀘스트 3건 + 활성 0이면 1분 뒤 /clear + digest', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    runQuest(ctx, 'q1'); ctx.clock.advance(30_000);
    runQuest(ctx, 'q2', 1, 'cancelled'); ctx.clock.advance(30_000);
    assert.equal(clears(ctx), 0, '2건까지는 10분 규칙만');
    runQuest(ctx, 'q3', 1, 'failed');
    ctx.store.quests.set('q4', { id: 'q4', roomId: 'r1', status: 'in_progress' }); // 활성이 있으면 A는 아님
    ctx.boards.onHook('r1', { hook_event_name: 'Stop' });
    ctx.clock.advance(61_000);
    assert.equal(clears(ctx), 0);
    ctx.store.quests.get('q4')!.status = 'done';
    ctx.clock.advance(61_000);
    assert.equal(clears(ctx), 1, '활성 0이 되면 1분 뒤');
    assert.deepEqual(ctx.calls.logs.filter((l) => l.k === 'qb.boards.tidyClear').map((l) => l.p), [{ why: 'quests', count: 3 }], 'q4는 묶음에 나온 적이 없어 세지 않음');
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'clear', session_id: 'sid-2' });
    runQuest(ctx, 'q5');
    assert.match(ctx.calls.prompts.at(-1)!.text, /게시판 상태 요약/, 'clear 뒤 digest');
    ctx.clock.advance(61_000);
    assert.equal(clears(ctx), 1, '정리 뒤 다시 센다(1건뿐)');
  } finally { ctx.cleanup(); }
});

test('D-B4 B: 정리 뒤 묶음 턴 ≥ clearAfterTurns면 활성이 있어도 쉬는 시점 1분 뒤 /clear, planning이 있으면 미룸', async () => {
  const ctx = setup({ settings: { clearAfterTurns: 5 } });
  try {
    await boot(ctx);
    ctx.store.quests.set('qa', { id: 'qa', roomId: 'r1', status: 'planning' });
    for (let i = 0; i < 5; i++) { send(ctx, 'r1', [{ type: 'sub.completed', questId: 'qa' }]); stopOk(ctx, 'r1'); }
    ctx.clock.advance(61_000);
    assert.equal(clears(ctx), 0, 'planning 중에는 미룸');
    ctx.store.quests.get('qa')!.status = 'in_progress';
    ctx.boards.onHook('r1', { hook_event_name: 'Notification', notification_type: 'idle_prompt' });
    ctx.clock.advance(10 * 60_000);
    assert.equal(clears(ctx), 1, '활성 in_progress여도 정리');
    assert.deepEqual(ctx.calls.logs.filter((l) => l.k === 'qb.boards.tidyClear').map((l) => l.p), [{ why: 'turns', count: 5 }]);
    ctx.clock.advance(60 * 60_000);
    assert.equal(clears(ctx), 1, '끝 신호가 안 와도 /clear를 되풀이하지 않음');
  } finally { ctx.cleanup(); }
});

test('qa1 반려: /clear를 보낸 뒤 SessionStart(clear) 전에 온 이벤트는 기다렸다가 digest와 함께 보낸다', async () => {
  const ctx = setup({ settings: { clearAfterTurns: 1 } });
  try {
    await boot(ctx);
    ctx.store.quests.set('q1', { id: 'q1', roomId: 'r1', status: 'in_progress', title: '진행 중' });
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    stopOk(ctx, 'r1');
    ctx.clock.advance(61_000);
    assert.equal(clears(ctx), 1, 'B: 활성 중 /clear');
    ctx.boards.enqueue('r1', { type: 'sub.completed', questId: 'q1' });
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 1, '/clear가 끝나기 전에는 보내지 않음');
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'clear', session_id: 'sid-2' });
    ctx.clock.advance(400);
    assert.equal(ctx.calls.prompts.length, 2);
    assert.match(ctx.calls.prompts[1].text, /^\[오츠카레 사무소 · 게시판 상태 요약 · 활성 퀘스트 1건\]\n- q1 · in_progress · 진행 중/);
    assert.match(ctx.calls.prompts[1].text, /sub\.completed q1|\[batch b_/);
  } finally { ctx.cleanup(); }
});

test('정비 명령 뒤 끝 신호가 안 오면 MAINT_MAX 뒤 스스로 풀고 digest와 함께 보낸다(묶음이 영영 막히지 않음)', async () => {
  const ctx = setup({ env: { JIMUSHO_BOARD_MAINT_MS: '120000' } });
  try {
    await boot(ctx);
    ctx.boards.onContext('r1', { hp: 10 });
    assert.deepEqual(ctx.calls.commands.map((c) => c.cmd), ['/compact']);
    ctx.boards.enqueue('r1', { type: 'quest.posted', questId: 'q1' });
    ctx.clock.advance(60_000);
    assert.equal(ctx.calls.prompts.length, 0, '/compact 중에는 기다림');
    ctx.clock.advance(60_500);
    assert.equal(ctx.calls.prompts.length, 1, '상한이 지나면 보냄');
    assert.match(ctx.calls.prompts[0].text, /게시판 상태 요약/);
    assert.ok(ctx.calls.logs.some((l) => l.k === 'qb.boards.maintTimeout' && l.p.cmd === '/compact'));
  } finally { ctx.cleanup(); }
});

test('D-B4: onDemand여도 A가 맞으면 절전 전에 /clear(절전은 같은 대화를 이어 띄운다)', async () => {
  const ctx = setup({ settings: { mode: 'onDemand', clearAfterQuests: 1 }, env: { JIMUSHO_BOARD_SLEEP_MS: '600000' } });
  try {
    ctx.boards.ensure('r1', {});
    ctx.boards.startAll();
    ctx.store.quests.set('q1', { id: 'q1', roomId: 'r1', status: 'in_progress' });
    ctx.boards.enqueue('r1', { type: 'quest.posted', questId: 'q1' });
    ctx.clock.advance(50);
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    ctx.clock.advance(400);
    stopOk(ctx, 'r1');
    ctx.store.quests.get('q1')!.status = 'done';
    ctx.boards.onHook('r1', { hook_event_name: 'Notification', notification_type: 'idle_prompt' });
    ctx.clock.advance(61_000);
    assert.equal(clears(ctx), 1);
    assert.equal(ctx.boards.publicBoard('r1').status, 'idle', '아직 절전 전');
  } finally { ctx.cleanup(); }
});

test('qa1 R1: /compact는 끝날 때까지 한 번만, 끝나면 hp를 비워 옛 값으로 다시 보내지 않는다', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    const compacts = () => ctx.calls.commands.filter((c) => c.cmd === '/compact').length;
    ctx.boards.onContext('r1', { hp: 20 });
    ctx.boards.onContext('r1', { hp: 18 });
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' }); // 명령 자체의 제출
    ctx.boards.onContext('r1', { hp: 15 });
    assert.equal(compacts(), 1, 'PreCompact 전 중복 없음');
    ctx.boards.onHook('r1', { hook_event_name: 'PreCompact', trigger: 'manual' });
    ctx.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'compact' });
    ctx.boards.onHook('r1', { hook_event_name: 'PostCompact', trigger: 'manual' });
    assert.equal(ctx.boards.publicBoard('r1').hp, null);
    ctx.clock.advance(1000);
    assert.equal(compacts(), 1, 'PostCompact 뒤 다시 보내지 않음');
    ctx.boards.onContext('r1', { hp: 90 });
    assert.equal(compacts(), 1);
    ctx.boards.onContext('r1', { hp: 10 }); // 다시 낮아지면 다시 한 번
    assert.equal(compacts(), 2);
  } finally { ctx.cleanup(); }
});

test('onContext: hp가 바뀌면 board 방송(같은 값이면 방송 안 함)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    const n = ctx.calls.pushes.length;
    ctx.boards.onContext('r1', { hp: 60 });
    ctx.boards.onContext('r1', { hp: 60 });
    assert.deepEqual(ctx.calls.pushes.slice(n).map((p) => p.hp), [60]);
  } finally { ctx.cleanup(); }
});

test('qa1 R2: 서버 시작 직후 첫 출근에도 issueSecret 전에 revokeSecret(이전 실행의 secret-* 정리, 11.3 ⑤)', async () => {
  const ctx = setup();
  try {
    const order: string[] = [];
    const issue = ctx.deps.issueSecret!;
    ctx.deps.issueSecret = (roomId) => { order.push('issue'); return issue(roomId); };
    ctx.deps.revokeSecret = (roomId) => { order.push('revoke:' + roomId); };
    await boot(ctx);
    assert.deepEqual(order, ['revoke:r1', 'issue']);
  } finally { ctx.cleanup(); }
});

test('D-C5: issueSecret이 실패하면 비밀값 없이 띄우지 않고 크래시 백오프(세션 기록은 그대로)', async () => {
  const ctx = setup();
  try {
    let fail = true;
    const issue = ctx.deps.issueSecret!;
    ctx.deps.issueSecret = (roomId) => { if (fail) throw new Error('disk full'); return issue(roomId); };
    const b = ctx.boards.ensure('r1', {});
    const sid = b.sessionId;
    ctx.boards.startAll();
    ctx.clock.advance(50);
    assert.equal(ctx.calls.spawn.length, 0, '비밀값 없이 spawn 안 함');
    assert.equal(b.sessionId, sid, '세션 기록을 건드리지 않음');
    assert.equal(ctx.boards.get('r1').status, 'offline');
    assert.ok(ctx.boards.scheduler.has('board:r1'), '백오프 대기');
    assert.ok(ctx.calls.logs.some((l) => l.k === 'qb.boards.secretFail'));
    fail = false;
    ctx.clock.advance(5_100);
    assert.equal(ctx.calls.spawn.length, 1);
    assert.equal(ctx.boards.authenticate(ctx.calls.spawn.length && 's1-r1'), 'r1');
    // 빈 비밀값도 실패로 본다
    ctx.deps.issueSecret = () => ({ secret: '', file: null });
    ctx.boards.onExit('r1', { code: 1 });
    ctx.clock.advance(30_100);
    assert.equal(ctx.calls.spawn.length, 1);
  } finally { ctx.cleanup(); }
});

test('qa1 N1: turnsToday는 끝난 묶음 턴만 한 번씩 센다(만료 뒤 StopFailure·aborted 제외)', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    send(ctx, 'r1', [{ type: 'quest.posted', questId: 'q1' }]);
    ctx.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    ctx.clock.advance(30 * 60_000 + 1); // 만료(되돌림)
    ctx.boards.onHook('r1', { hook_event_name: 'StopFailure', error: 'server_error' });
    assert.equal(ctx.boards.publicBoard('r1').turnsToday, 1);
    ctx.clock.advance(31 * 60_000);
    assert.ok(ctx.boards.inflight('r1'));
    ctx.boards.onHook('r1', { hook_event_name: 'PostToolUseFailure', is_interrupt: true }); // aborted
    assert.equal(ctx.boards.publicBoard('r1').turnsToday, 1);
  } finally { ctx.cleanup(); }
});

test('qa1 N3: onDemand에서 예산 보류(D-Z4)될 이벤트만 들어오면 깨우지 않는다', async () => {
  const ctx = setup({ settings: { mode: 'onDemand' } });
  try {
    ctx.boards.ensure('r1', {});
    ctx.boards.startAll();
    ctx.store.quests.set('q1', { id: 'q1', roomId: 'r1', status: 'blocked', blockedReason: 'budget' });
    ctx.boards.enqueue('r1', { type: 'sub.completed', origin: 'system', questId: 'q1' });
    ctx.clock.advance(1000);
    assert.equal(ctx.calls.spawn.length, 0);
    ctx.boards.enqueue('r1', { type: 'quest.note', origin: 'human', questId: 'q1' });
    ctx.clock.advance(1000);
    assert.equal(ctx.calls.spawn.length, 1);
  } finally { ctx.cleanup(); }
});

test('qa1 N4: purge는 방 id 형식이 아니면 아무것도 지우지 않는다', async () => {
  const ctx = setup();
  try {
    const victim = join(ctx.dataDir, 'keep');
    mkdirSync(victim, { recursive: true });
    ctx.boards.purge('../keep');
    ctx.boards.purge('');
    ctx.boards.purge('..');
    assert.equal(existsSync(victim), true);
  } finally { ctx.cleanup(); }
});

test('인증: 출근마다 새 비밀값, 퇴근하면 무효. hello 뒤 비밀 파일 삭제', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-boards-'));
  try {
    const ctx = setup({ dataDir });
    const f = join(dataDir, 'boards', 'r1', 'secret-x');
    mkdirSync(join(dataDir, 'boards', 'r1'), { recursive: true });
    writeFileSync(f, 'x');
    ctx.deps.issueSecret = () => ({ secret: 'aaaa', file: f });
    await boot(ctx);
    assert.equal(ctx.boards.authenticate('aaaa'), 'r1');
    assert.equal(ctx.boards.authenticate('aaab'), null);
    assert.equal(ctx.boards.authenticate(''), null);
    ctx.boards.onHello('r1');
    assert.equal(existsSync(f), false);
    ctx.deps.issueSecret = () => ({ secret: 'bbbb', file: null });
    ctx.boards.control('r1', 'restart');
    await tick();
    ctx.clock.advance(50);
    assert.equal(ctx.boards.authenticate('aaaa'), null, '옛 비밀값 무효');
    assert.equal(ctx.boards.authenticate('bbbb'), 'r1');
    assert.ok(ctx.calls.revoked.includes('r1'));
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('방 삭제·영구 삭제: remove는 기록을 남기고, purge는 기록과 폴더를 지운다', async () => {
  const ctx = setup();
  try {
    await boot(ctx);
    const sid = ctx.boards.get('r1').sessionId;
    ctx.boards.remove('r1');
    assert.equal(ctx.boards.get('r1'), undefined);
    assert.deepEqual(ctx.calls.kill, ['r1']);
    const back = ctx.boards.ensure('r1', {});
    assert.equal(back.sessionId, sid, '복원하면 기록을 이어 쓴다');
    mkdirSync(join(ctx.dataDir, 'boards', 'r1'), { recursive: true });
    ctx.calls.revoked.length = 0;
    ctx.boards.purge('r1');
    assert.deepEqual(ctx.calls.revoked, ['r1'], 'purge도 비밀값 정리');
    assert.equal(existsSync(join(ctx.dataDir, 'boards', 'r1')), false);
    assert.equal(JSON.parse(readFileSync(join(ctx.dataDir, 'boards.json'), 'utf8')).boards.r1, undefined);
  } finally { ctx.cleanup(); }
});

test('D-B2 R-1·R-2: 상주 권장 기준을 넘으면 boardNotice 1번(+로그), 나중에 방이 늘어도 다시 안 함', async () => {
  const ctx = setup({ settings: { maxResident: 2 } });
  try {
    const notices: unknown[] = [];
    ctx.deps.notice = (n) => notices.push(n);
    for (const r of ['r1', 'r2', 'r3']) ctx.boards.ensure(r, {});
    ctx.boards.startAll();
    ctx.boards.startAll();
    ctx.clock.advance(100);
    assert.equal(ctx.calls.spawn.length, 3, '자동으로 줄이지 않는다');
    assert.deepEqual(notices, [{ kind: 'residentOver', count: 3, max: 2 }]);
    assert.equal(ctx.calls.logs.filter((l) => l.k === 'qb.boards.residentOver').length, 1);
    ctx.boards.ensure('r4', {});
    ctx.boards.startAll();
    ctx.clock.advance(100);
    assert.equal(notices.length, 1);
  } finally { ctx.cleanup(); }
});

test('D-B2: 시작 뒤 방이 늘어 기준을 넘으면 그 출근 때 1번 안내', async () => {
  const ctx = setup({ settings: { maxResident: 2 } });
  try {
    const notices: unknown[] = [];
    ctx.deps.notice = (n) => notices.push(n);
    ctx.boards.ensure('r1', {}); ctx.boards.ensure('r2', {});
    ctx.boards.startAll();
    ctx.clock.advance(100);
    assert.equal(notices.length, 0);
    ctx.boards.ensure('r3', {});
    ctx.boards.control('r3', 'start');
    ctx.clock.advance(100);
    assert.deepEqual(notices, [{ kind: 'residentOver', count: 3, max: 2 }]);
  } finally { ctx.cleanup(); }
});

test('D-B2 R-3·R-4·R-5: 기준 없음·정지한 게시판 제외·onDemand면 안내 없음', async () => {
  for (const [opts, stopOne] of [[{}, false], [{ maxResident: 2 }, true], [{ maxResident: 1, mode: 'onDemand' }, false]] as [Partial<BoardSettings>, boolean][]) {
    const ctx = setup({ settings: opts });
    try {
      const notices: unknown[] = [];
      ctx.deps.notice = (n) => notices.push(n);
      for (const r of ['r1', 'r2', 'r3']) ctx.boards.ensure(r, {});
      if (stopOne) ctx.boards.control('r3', 'stop');
      ctx.boards.startAll();
      ctx.clock.advance(100);
      assert.equal(notices.length, 0, JSON.stringify(opts));
    } finally { ctx.cleanup(); }
  }
});

test('시작 안 됨(spawn이 던짐) → 크래시 백오프', async () => {
  const ctx = setup({ spawnThrows: true });
  try {
    ctx.boards.ensure('r1', {});
    ctx.boards.startAll();
    ctx.clock.advance(50);
    assert.equal(ctx.boards.get('r1').status, 'offline');
    assert.ok(ctx.boards.scheduler.has('board:r1'));
    ctx.clock.advance(5_100 + 30_100);
    assert.deepEqual([ctx.boards.publicBoard('r1').status, ctx.boards.publicBoard('r1').downReason], ['down', 'crash']);
  } finally { ctx.cleanup(); }
});

// ───────────────────────── board-settings (11.20 · 11.15)

test('board-settings: 기본값 채우기·잘못된 값 무시', () => {
  assert.deepEqual(readBoardSettings({}), { ...BOARD_DEFAULTS, clearAfterQuests: 3, clearAfterTurns: 40, budget: { ...BOARD_DEFAULTS.budget } });
  assert.deepEqual(readBoardSettings(null).budget, { ...BOARD_DEFAULTS.budget });
  const s = readBoardSettings({ boards: { model: 'default', mode: 'onDemand', maxResident: 4, budget: { assignMin: 30, ratio: 'x', step: 0.25 } } });
  assert.deepEqual(s, { model: 'default', mode: 'onDemand', maxResident: 4, clearAfterQuests: 3, clearAfterTurns: 40, budget: { assignMin: 30, planMax: 3, turnMin: 40, ratio: 1.5, step: 0.25 } });
  const c = readBoardSettings({ boards: { clearAfterQuests: 5, clearAfterTurns: 2 } });
  assert.deepEqual([c.clearAfterQuests, c.clearAfterTurns], [5, 40], 'D-B4 범위 밖은 기본값');
  assert.equal(readBoardSettings({ boards: { model: 'has space', mode: 'x', maxResident: 0 } }).model, 'opus');
});

test('board-settings 11.15: boards.model 키가 없으면 opus 기록, default·다른 값은 덮어쓰지 않음', () => {
  const r1 = ensureBoardModelKey({ lang: 'ko' });
  assert.deepEqual(r1, { changed: true, settings: { lang: 'ko', boards: { model: 'opus' } } });
  const input = { boards: { model: 'default' } };
  assert.equal(ensureBoardModelKey(input).changed, false);
  assert.equal((ensureBoardModelKey({ boards: { mode: 'always' } }).settings.boards as { mode: string }).mode, 'always');
  assert.equal(ensureBoardModelKey(undefined).changed, true);
});

test('board-settings: resolveModel 순서 방별 → 전역 → default', () => {
  assert.equal(resolveModel('r1', { boards: { r1: { model: 'haiku' } } }, { model: 'opus' }), 'haiku');
  assert.equal(resolveModel('r1', { boards: {} }, { model: 'sonnet' }), 'sonnet');
  assert.equal(resolveModel('r1', null, { model: 'default' }), 'default');
  assert.equal(resolveModel('r1', null, {}), 'default');
});

test('board-settings: validatePatch·applyPatch·isValidModel', () => {
  for (const v of ['opus', 'sonnet', 'haiku', 'default', 'claude-opus-4-1[1m]', 'us.anthropic.x:1']) assert.equal(isValidModel(v), true, v);
  for (const v of ['', 'a b', 'x'.repeat(101), null, 3, '$(rm)']) assert.equal(isValidModel(v), false, String(v));
  assert.deepEqual(validatePatch({ model: 'sonnet', budget: { turnMin: 60 } }), { ok: true, patch: { model: 'sonnet', budget: { turnMin: 60 } } });
  assert.equal(patchError(validatePatch({ model: 'a b' })), 'qb.boardSettings.badModel');
  assert.equal(patchError(validatePatch({ mode: 'sometimes' })), 'qb.boardSettings.badMode');
  assert.equal(patchError(validatePatch({ maxResident: 0 })), 'qb.boardSettings.badNumber');
  assert.equal(validatePatch({ maxResident: null }).ok, true);
  assert.equal(patchError(validatePatch({ budget: { planMax: 2.5 } })), 'qb.boardSettings.badNumber');
  assert.deepEqual(validatePatch({ budget: { foo: 1 } }), { ok: false, error: 'qb.boardSettings.unknownKey', field: 'budget.foo' });
  assert.equal(patchError(validatePatch({ enabled: false })), 'qb.boardSettings.unknownKey');
  assert.equal(patchError(validatePatch('x')), 'qb.boardSettings.badPatch');
  assert.deepEqual(validatePatch({ clearAfterQuests: 2, clearAfterTurns: 60 }), { ok: true, patch: { clearAfterQuests: 2, clearAfterTurns: 60 } });
  assert.deepEqual(validatePatch({ clearAfterQuests: 0 }), { ok: false, error: 'qb.boardSettings.badNumber', field: 'clearAfterQuests' });
  assert.equal(patchError(validatePatch({ clearAfterTurns: 4.5 })), 'qb.boardSettings.badNumber');
  const next = applyPatch({ lang: 'ko', boards: { model: 'opus', budget: { assignMin: 25 } } }, { mode: 'onDemand', budget: { step: 1 } });
  assert.deepEqual(next, { lang: 'ko', boards: { model: 'opus', mode: 'onDemand', budget: { assignMin: 25, step: 1 } } });
});

test('board-settings: 기능 플래그(출시 기본 켬, JIMUSHO_BOARDS=0만 끔)', () => {
  assert.equal(featureEnabled({}), true);
  assert.equal(featureEnabled({ JIMUSHO_BOARDS: '1' }), true);
  assert.equal(featureEnabled({ JIMUSHO_BOARDS: '' }), true);
  assert.equal(featureEnabled({ JIMUSHO_BOARDS: '0' }), false);
});
