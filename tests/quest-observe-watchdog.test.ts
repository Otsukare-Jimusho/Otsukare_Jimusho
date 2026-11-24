import test from 'node:test';
import assert from 'node:assert/strict';
import { createWatchdog, reconcileOnStart } from '../server/quest-observe.js';
import type { Acc, ObsAgent, ObsQuest, ObsSub, ObsStore, WatchBoards } from '../server/quest-observe.js';
import * as F from './quest-dev6-fakes.js';

// dev6 가짜(JS)의 추론 타입은 null·[] 그대로라 좁다. 테스트가 쓰는 모양으로 넓힌다
type TSub = ObsSub & { summary?: string; files?: string[] };
type TQuest = Omit<ObsQuest, 'subs'> & { subs: TSub[]; participants: string[] };
type TAgent = ObsAgent & { queue: NonNullable<ObsAgent['queue']> };
type TWorld = { agents: Map<string, TAgent>; scheduled: Set<string>; agent: (id: string) => TAgent | undefined; isScheduled: (id: string) => boolean };
const makeAgent = (id: string, over: Partial<TAgent> = {}) => F.makeAgent(id, over) as TAgent;
const makeSub = (over: Partial<TSub> = {}) => F.makeSub(over) as TSub;
const makeQuest = (over: Partial<TQuest> = {}) => F.makeQuest(over) as TQuest;
const makeWorld = (agents: TAgent[] = []) => F.makeWorld(agents) as TWorld;
// block 등의 info를 가짜의 JS 추론(null)이 아니라 ObsStore 모양으로 본다
const makeStore = (quests: TQuest[] = [], world?: TWorld) => F.makeStore(quests, world) as ReturnType<typeof F.makeStore> & ObsStore;
const { clock } = F;

const ENV = { JIMUSHO_QUEST_PLAN_MS: '1000', JIMUSHO_QUEST_STALL_MS: '500', JIMUSHO_BOARD_WAIT_MS: '800' };

type BoardState = { status: string; transientUntil: number | null; inflight: unknown };
function fakeBoards(over: Partial<BoardState> = {}) {
  const state: BoardState = { status: 'idle', transientUntil: null, inflight: null, ...over };
  const boards: WatchBoards & { state: BoardState } = {
    state,
    list: () => [{ roomId: 'r1' }],
    publicBoard: () => ({ roomId: 'r1', status: state.status, transientUntil: state.transientUntil }),
    inflight: () => state.inflight,
  };
  return boards;
}
function setup({ quest = {}, agents = [], board = {}, withWatchable = false }: { quest?: Partial<TQuest>; agents?: TAgent[]; board?: Partial<BoardState>; withWatchable?: boolean } = {}) {
  const world = makeWorld(agents);
  const q = makeQuest(quest);
  const store = makeStore([q], world);
  const boards = fakeBoards(board);
  if (withWatchable) boards.watchable = () => !(boards.state.status === 'down' || boards.state.status === 'sleeping');
  const now = clock();
  const emitted: Acc[] = [];
  const wd = createWatchdog({ store, boards, agent: world.agent, emit: (x) => emitted.push(x), now, env: ENV });
  return { q, store, boards, now, wd, emitted, world };
}

test('AC16 시간 값은 env로 줄이고 간격은 그 1/4(50ms 이상)', () => {
  const { wd } = setup();
  assert.equal(wd.intervalMs, 125);
  assert.equal(createWatchdog({ store: makeStore(), env: {} }).intervalMs, 5000, '기본값(분 단위)이면 상한 5초');
});

test('AC16 start/stop은 주입한 setInterval/clearInterval을 쓴다', () => {
  const log: unknown[][] = [];
  const wd = createWatchdog({ store: makeStore(), boards: fakeBoards(), env: ENV,
    setInterval: (fn, ms) => { log.push(['set', ms]); return 7; }, clearInterval: (h) => log.push(['clear', h]) });
  wd.start(); wd.start(); wd.stop(); wd.stop();
  assert.deepEqual(log, [['set', 125], ['clear', 7]]);
});

test('AC16 계획 시간 초과 → blocked(question, planTimeout), 한 번만 / 늦게 온 계획은 받아들이고 카드를 닫는다(A-11)', () => {
  const { q, store, now, wd } = setup({ quest: { status: 'planning', planningAt: 1_000_000, subs: [] } });
  now.add(999); wd.tick();
  assert.equal(q.status, 'planning');
  now.add(1); const r = wd.tick();
  assert.equal(q.blockedReason, 'question');
  assert.deepEqual(q.blockedInfo, { question: null, planTimeout: true });
  assert.ok(r.effects.length > 0, 'emit할 것이 있다');
  wd.tick();
  assert.equal(store.calls.filter((c) => c[0] === 'block' && c[2] === 'question').length, 1);
  wd.planArrived(q.id);
  assert.equal(q.status, 'planning', '시간 초과 질문 카드는 닫히고 blockedFrom으로');
});

test('D-C7b 게시판 down·offline 동안은 계획 시간 초과를 세지 않고, 다시 준비되면 그때부터 센다', () => {
  for (const notReady of ['down', 'offline']) {
    const { q, boards, now, wd } = setup({ quest: { status: 'planning', planningAt: 1_000_000, subs: [] }, board: { status: notReady } });
    wd.tick(); now.add(5000); wd.tick();
    assert.equal(q.status, 'planning', notReady + ' 동안은 시간 초과 없음');
    boards.state.status = 'booting'; // 다시 출근(준비됨으로 본다) — 이 시각부터 센다
    wd.tick(); now.add(999); wd.tick();
    assert.equal(q.status, 'planning', '다시 준비된 지 PLAN_MS 전');
    now.add(1); wd.tick();
    assert.equal(q.blockedReason, 'question', notReady);
  }
  // 준비된 동안 일부 센 뒤 down → 다시 준비: 처음부터 다시 센다
  const { q, boards, now, wd } = setup({ quest: { status: 'planning', planningAt: 1_000_000, subs: [] } });
  wd.tick(); now.add(800); wd.tick();
  boards.state.status = 'down'; now.add(100); wd.tick();
  boards.state.status = 'idle'; wd.tick(); now.add(800); wd.tick();
  assert.equal(q.status, 'planning', 'down 전에 센 800ms는 이어 붙이지 않는다');
  now.add(200); wd.tick();
  assert.equal(q.blockedReason, 'question');
  // 게시판이 없는 방(publicBoard 상태 없음)도 세지 않는다
  const none = setup({ quest: { status: 'planning', planningAt: 1_000_000, subs: [] } });
  none.boards.publicBoard = () => null;
  none.wd.tick(); none.now.add(5000); none.wd.tick();
  assert.equal(none.q.status, 'planning');
});

test('planArrived: 게시판이 직접 물은 question(시간 초과 아님)은 건드리지 않는다', () => {
  const { q, store, wd } = setup({ quest: { status: 'planning', subs: [] } });
  store.block(q.id, 'question', { question: '어느 폴더?' });
  assert.deepEqual(wd.planArrived(q.id), { events: [], effects: [] });
  assert.equal(q.blockedReason, 'question');
});

test('AC16 정체: 움직이는 sub 없음 + 게시판 쉼 + outbox 빔 → STALL 뒤 nudge 1회 → STALL 더 → boardStalled', () => {
  const { q, now, wd, emitted } = setup({ quest: { subs: [] } });
  wd.tick(); now.add(499); wd.tick();
  assert.equal(emitted.length, 0);
  now.add(1); wd.tick();
  assert.equal(emitted.length, 1);
  assert.deepEqual(emitted[0].events, [{ type: 'nudge', origin: 'system', roomId: 'r1', data: { questIds: ['q_1'] } }]);
  now.add(300); wd.tick();
  assert.equal(emitted.length, 1, '재촉은 1번');
  now.add(200); wd.tick();
  assert.equal(q.blockedReason, 'boardStalled');
});

test('AC16 정체 감시 예외: 게시판 down·sleeping·transient·working, outbox·inflight 있음 → 재촉 없음', () => {
  for (const board of [{ status: 'down' }, { status: 'sleeping' }, { status: 'idle', transientUntil: 9e15 }, { status: 'working' }, { status: 'idle', inflight: { batchId: 'b' } }]) {
    const { q, now, wd, emitted } = setup({ quest: { subs: [] }, board });
    for (let i = 0; i < 5; i++) { now.add(400); wd.tick(); }
    assert.equal(emitted.length, 0, JSON.stringify(board));
    assert.equal(q.status, 'in_progress');
  }
  const { store, now, wd, emitted } = setup({ quest: { subs: [] } });
  store.outboxOf('r1').push({ id: 'e1' });
  for (let i = 0; i < 5; i++) { now.add(400); wd.tick(); }
  assert.equal(emitted.length, 0, '전달 안 된 이벤트가 있으면 정체가 아니다');
});

test('AC16 boards.watchable(dev5)이 있으면 그것으로 down·sleeping 예외를 본다', () => {
  const { now, wd, emitted, boards } = setup({ quest: { subs: [] }, withWatchable: true });
  boards.state.status = 'sleeping';
  for (let i = 0; i < 4; i++) { now.add(400); wd.tick(); }
  assert.equal(emitted.length, 0);
  boards.state.status = 'idle';
  now.add(1); wd.tick(); now.add(500); wd.tick();
  assert.equal(emitted.length, 1);
});

test('정체 판정: 출근 중 동료 큐의 queued·working은 움직이는 것, 퇴근 동료의 queued는 아님', () => {
  const on = makeAgent('a', { status: 'idle', queue: [{ id: 'i', questRef: { questId: 'q_1', subId: 's_1' } }] });
  const { now, wd, emitted, world } = setup({ quest: { subs: [makeSub({ id: 's_1' })] }, agents: [on] });
  for (let i = 0; i < 4; i++) { now.add(400); wd.tick(); }
  assert.equal(emitted.length, 0);
  world.agents.get('a')!.status = 'offline';
  world.scheduled.add('a'); // 출근 예정이라 memberOffline은 아니지만 "움직이는" 것도 아니다
  now.add(1); wd.tick(); now.add(500); wd.tick();
  assert.equal(emitted.length, 1);
});

test('AC9a-07 [D-Z8] blocked 퀘스트는 정체 감시에서 세지 않는다(nudge·boardStalled 없음)', () => {
  const { q, store, now, wd, emitted } = setup({ quest: { subs: [] } });
  store.block(q.id, 'memberPaused', { paused: ['a'], offline: [] });
  for (let i = 0; i < 6; i++) { now.add(400); wd.tick(); }
  assert.equal(emitted.length, 0);
  assert.equal(q.blockedReason, 'memberPaused');
});

test('AC16 게시판 확인 대기 WAIT 이어지면 활성 퀘스트 boardWaiting, 풀리면 unblock', () => {
  const { q, boards, now, wd } = setup({ quest: { subs: [] }, board: { status: 'waiting' } });
  wd.tick(); now.add(799); wd.tick();
  assert.equal(q.status, 'in_progress');
  now.add(1); wd.tick();
  assert.equal(q.blockedReason, 'boardWaiting');
  boards.state.status = 'working';
  wd.tick();
  assert.equal(q.status, 'in_progress');
});

// ───────── 재시작 대조 (11.9, AC11) ─────────
function restartWorld() {
  const a = makeAgent('a', { status: 'offline', queue: [{ id: 'i1', text: '…', questRef: { questId: 'q_1', subId: 's_q' } }, { id: 'p', text: '개인' }] });
  const b = makeAgent('b', { status: 'offline' });
  const d = makeAgent('d', { status: 'offline', dismissedByUser: true, queue: [{ id: 'i2', questRef: { questId: 'q_1', subId: 's_d' } }] });
  const p = makeAgent('p', { status: 'offline', queuePaused: { reason: 'x' }, queue: [{ id: 'i3', questRef: { questId: 'q_1', subId: 's_p' } }] });
  const world = makeWorld([a, b, d, p]);
  const q = makeQuest({ participants: ['a', 'b', 'd', 'p'], plan: { items: ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'].map((key) => ({ key })) }, subs: [
    makeSub({ id: 's_q', agentId: 'a', planKey: 'k1' }),
    makeSub({ id: 's_r', agentId: 'b', planKey: 'k2', dispatchedAt: 5, taskId: 't_r' }),
    makeSub({ id: 's_l', agentId: 'b', planKey: 'k3', dispatchedAt: 5 }),
    makeSub({ id: 's_d', agentId: 'd', planKey: 'k4' }),
    makeSub({ id: 's_p', agentId: 'p', planKey: 'k5' }),
    makeSub({ id: 's_f', agentId: 'b', planKey: 'k6', dispatchedAt: 5, taskId: 't_f' }),
  ] });
  const store = makeStore([q], world);
  const doneTasks = [
    { id: 't_r', result: 'review', summary: '보고', files: ['r.md'] },
    { id: 't_f', result: 'failed', failCode: 'overloaded', summary: '' },
  ];
  return { world, q, store, doneTasks };
}

test('AC11(c) 재시작 대조: 큐에 있으면 queued / 결과가 있으면 그 결과 / 보냈는데 흔적 없으면 failed(lost), 실패 횟수 attempts 0', () => {
  const { world, q, store, doneTasks } = restartWorld();
  const r = reconcileOnStart(store, world.agents, doneTasks);
  const st = Object.fromEntries(q.subs.map((s) => [s.id, s.status + (s.failCode ? ':' + s.failCode : '')]));
  assert.deepEqual(st, { s_q: 'queued', s_r: 'reported', s_l: 'failed:lost', s_d: 'queued', s_p: 'queued', s_f: 'failed:overloaded' });
  assert.deepEqual(store.failCounts('q_1', 'k3'), { attempts: 0, total: 1 });
  assert.equal(q.subs.find((s) => s.id === 's_r')!.summary, '보고');
  assert.deepEqual(r.events.map((e) => [e.type, e.subId]).sort(), [['sub.completed', 's_r'], ['sub.failed', 's_f'], ['sub.failed', 's_l']]);
  assert.equal(q.status, 'in_progress', '대조 중에는 memberOffline 판정을 하지 않는다');
});

test('AC11(b)·AC19-05 재시작 출근 대상: queued sub가 있고 출근 조건을 만족하는 참여 동료만, 동료당 1번(dismissedByUser·일시정지 제외)', () => {
  const { world, store, doneTasks } = restartWorld();
  const r = reconcileOnStart(store, world.agents, doneTasks);
  assert.deepEqual(r.effects.filter((f) => f.t === 'summon'), [{ t: 'summon', agentId: 'a', questId: 'q_1', questOnly: true }]);
});

test('reconcileOnStart: agents를 배열([...agents.values()])·객체로 넘겨도 Map과 같은 결과', () => {
  const results: string[][] = [];
  for (const shape of ['map', 'array', 'object']) {
    const { world, q, store, doneTasks } = restartWorld();
    const agents = shape === 'map' ? world.agents : shape === 'array' ? [...world.agents.values()] : Object.fromEntries(world.agents);
    const r = reconcileOnStart(store, agents, doneTasks);
    results.push([q.subs.map((s) => s.status + (s.failCode ? ':' + s.failCode : '')).join(','), r.effects.filter((f) => f.t === 'summon').map((f) => f.agentId).join(',')]);
  }
  assert.deepEqual(results[1], results[0], 'array');
  assert.deepEqual(results[2], results[0], 'object');
  assert.equal(results[0][1], 'a', '큐에 있는 a를 출근시킨다(배열이어도 queued로 본다)');
});

test('D-S2 reconcileOnStart: 저장소에 없는 sub를 가리키는 고아 questRef 큐 항목 → dequeue + 동료마다 로그 1줄, 출근 대상 아님', () => {
  const a = makeAgent('a', { status: 'offline', queue: [
    { id: 'o1', questRef: { questId: 'q_gone', subId: 's_gone1' } }, { id: 'p', text: '개인' },
    { id: 'o2', questRef: { questId: 'q_gone', subId: 's_gone2' } }, { id: 'o3', questRef: { questId: 'q_gone', subId: 's_gone2' } },
  ] });
  const b = makeAgent('b', { status: 'offline', queue: [{ id: 'ok', questRef: { questId: 'q_1', subId: 's_live' } }] });
  const world = makeWorld([a, b]);
  const q = makeQuest({ participants: ['a', 'b'], subs: [makeSub({ id: 's_live', agentId: 'b' })] });
  const store = makeStore([q], world);
  const r = reconcileOnStart(store, world.agents, []);
  assert.deepEqual(r.effects.filter((f) => f.t === 'dequeue'), [
    { t: 'dequeue', agentId: 'a', questId: 'q_gone', subId: 's_gone1' },
    { t: 'dequeue', agentId: 'a', questId: 'q_gone', subId: 's_gone2' },
  ], '같은 subId는 한 번');
  const logs = r.effects.filter((f) => f.t === 'log');
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0].msg, { k: 'qb.observe.orphanDropped', p: { name: 'A', n: 2 } });
  assert.deepEqual(logs[0].extra, { agentId: 'a' });
  assert.deepEqual(r.effects.filter((f) => f.t === 'summon').map((f) => f.agentId), ['b'], '살아 있는 sub의 동료만 출근');
  assert.equal(q.subs[0].status, 'queued');
});

test('reconcileOnStart: ctx.roomIds로 퀘스트를 찾을 수 있고, 종결 퀘스트는 건너뛴다 / doneTasks의 questRef로도 찾는다', () => {
  const a = makeAgent('a', { status: 'offline' });
  const world = makeWorld([a]);
  const q1 = makeQuest({ id: 'q_1', subs: [makeSub({ id: 's_x', dispatchedAt: 1 })] });
  const q2 = makeQuest({ id: 'q_2', status: 'cancelled', subs: [makeSub({ id: 's_y', dispatchedAt: 1 })] });
  const store = makeStore([q1, q2], world);
  reconcileOnStart(store, world.agents, [{ id: 'tx', result: 'review', questRef: { questId: 'q_1', subId: 's_x' } }], { roomIds: ['r1'] });
  assert.equal(q1.subs[0].status, 'reported');
  assert.equal(q2.subs[0].status, 'queued', '취소된 퀘스트는 대조하지 않는다');
});
