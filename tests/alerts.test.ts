// public/alerts.js — 알림 집계표(기획서 6.1)와 `확인 필요` 순환 순서 (AC9c)
import test from 'node:test';
import assert from 'node:assert/strict';
import { countAlerts, cycleTargets, nextTarget, boardCounts } from '../public/alerts.js';

const rooms = [
  { id: 'lobby', name: null, order: 0 },
  { id: 'r2', name: '콘텐츠', order: 2 },
  { id: 'r1', name: '개발', order: 1 },
  { id: 'gone', name: '지운 방', order: 3, deletedAt: 1 },
];
const agent = (id: string, status: string, roomId?: string) => ({ id, status, roomId });
const quest = (id: string, roomId: string, status: string, extra: Record<string, unknown> = {}) => ({ id, roomId, status, subs: [], createdAt: 0, ...extra });
const task = (id: string, agentId: string, result = 'review') => ({ id, agentId, result });

test('옛 서버: boards·quests가 없으면 기존 집계와 같다', () => {
  const agents = new Map([['a', agent('a', 'waiting')], ['b', agent('b', 'idle')]]);
  const r = countAlerts({ agents, doneTasks: [task('t1', 'a'), task('t2', 'b', 'done'), task('t3', 'fired')], rooms: [] });
  assert.equal(r.needsYou, 1);
  assert.equal(r.review, 1, '해고된 동료의 과업은 세지 않는다(기존 그대로)');
  assert.deepEqual(r.byRoom, {});
  assert.deepEqual(countAlerts(), { needsYou: 0, review: 0, byRoom: {}, reviewTasks: [], reviewQuests: [] });
  assert.deepEqual(countAlerts({ agents: null, boards: 'x', quests: [null, 3], doneTasks: {} }).needsYou, 0, '이상한 모양에도 던지지 않는다');
  assert.deepEqual(cycleTargets({}), []);
});

test('blocked 퀘스트는 퀘스트당 1, boardWaiting은 숫자에 넣지 않지만 방 필터 ❗에는 든다', () => {
  const quests = [
    quest('q1', 'r1', 'blocked', { blockedReason: 'planApproval' }),
    quest('q2', 'r1', 'blocked', { blockedReason: 'budget' }),
    quest('q3', 'r2', 'blocked', { blockedReason: 'boardWaiting' }),
  ];
  const r = countAlerts({ quests, rooms });
  assert.equal(r.needsYou, 2);
  assert.equal(r.byRoom.r1.questBlocked, 2);
  assert.equal(r.byRoom.r2.questBlocked, 1);
});

test('게시판: 확인 대기·정지는 게시판당 1, 사용자 정지는 세지 않고 🔴만', () => {
  const boards = [
    { roomId: 'lobby', status: 'waiting', waitingKind: 'trust' },
    { roomId: 'r1', status: 'down', downReason: 'crash' },
    { roomId: 'r2', status: 'down', downReason: 'user' },
    { roomId: 'gone', status: 'idle' },
  ];
  const r = countAlerts({ boards, rooms });
  assert.equal(r.needsYou, 2);
  assert.deepEqual([r.byRoom.lobby.boardAlert, r.byRoom.r1.boardAlert, r.byRoom.r2.boardAlert], [true, true, false]);
  assert.equal(r.byRoom.r2.boardStopped, true);
  assert.equal(r.byRoom.gone, undefined, '알림 없는 방은 키가 없다');
  for (const reason of ['crash', 'trust', 'model']) assert.deepEqual(boardCounts({ status: 'down', downReason: reason }), { alert: true, stopped: false });
  assert.deepEqual(boardCounts({ status: 'sleeping' }), { alert: false, stopped: false });
});

test('결과 검토: reviewing 퀘스트 1장 + 퀘스트 밖 과업, 활성 퀘스트 하위 review는 빼고 종료 뒤 다시 센다', () => {
  const agents = [agent('a', 'idle'), agent('b', 'idle')];
  const doneTasks = [task('own', 'a'), task('s1', 'a'), task('s2', 'b'), task('s3', 'b'), task('c1', 'a'), task('f1', 'b'), task('p1', 'a')];
  const quests = [
    quest('qr', 'r1', 'reviewing', { subs: [{ id: 'x1', taskId: 's1' }, { id: 'x2', taskId: 's2' }, { id: 'x3', taskId: 's3' }] }),
    quest('qc', 'r1', 'cancelled', { subs: [{ id: 'y1', taskId: 'c1' }] }),
    quest('qf', 'r2', 'failed', { subs: [{ id: 'z1', taskId: 'f1' }] }),
    quest('qp', 'r2', 'in_progress', { subs: [{ id: 'w1', taskId: 'p1' }] }),
  ];
  const r = countAlerts({ agents, quests, doneTasks, rooms });
  assert.equal(r.review, 1 + 3, 'reviewing 퀘스트 1 + own·c1·f1');
  assert.deepEqual(r.reviewTasks.map((d) => d.id).sort(), ['c1', 'f1', 'own']);
  assert.equal(r.reviewQuests.length, 1);
  assert.deepEqual(r.reviewQuests[0].tasks.map((d) => d.id), ['s1', 's2', 's3'], '모달에서 "하위 3건"으로 접는다');
  assert.equal(r.byRoom.r1.questReview, 1);
  assert.equal(r.needsYou, 0);
});

test('같은 사람 행동은 한 번만: 하위 의뢰 승인 대기 동료는 동료로만 센다, 카드 ❗는 숫자에 넣지 않는다', () => {
  const agents = [agent('a', 'waiting', 'r1')];
  const quests = [quest('q', 'r1', 'in_progress', { subs: [{ id: 's', agentId: 'a', status: 'waiting' }], warnings: [{ kind: 'memberWaiting', agentId: 'a', name: 'A' }, { kind: 'memberOffline', agentId: 'b', name: 'B' }] })];
  const r = countAlerts({ agents, quests, rooms });
  assert.equal(r.needsYou, 1);
  assert.equal(r.byRoom.r1.questWarn, 1);
  assert.equal(r.byRoom.r1.questBlocked, 0);
  // memberWaiting(승인 대기 ❗)은 동료로 이미 셌으므로 📜❗에도 넣지 않는다 (PM 결정)
  const w = countAlerts({ agents, rooms, quests: [quest('q', 'r1', 'in_progress', { warnings: [{ kind: 'memberWaiting', agentId: 'a', name: 'A' }] })] });
  assert.equal(w.needsYou, 1);
  assert.equal(w.byRoom.r1, undefined);
});

test('확인 필요 순환: 방 순서 → 같은 방 안에서 동료 → 퀘스트 → 게시판, 제외 규칙은 숫자와 같다', () => {
  const state = {
    rooms,
    agents: new Map([
      ['a2', agent('a2', 'waiting', 'r2')],
      ['a1', agent('a1', 'waiting', 'r1')],
      ['a0', agent('a0', 'waiting')],
      ['ag', agent('ag', 'waiting', 'gone')], // 지운 방 → 로비
      ['ai', agent('ai', 'idle', 'r1')],
    ]),
    quests: [
      quest('q1b', 'r1', 'blocked', { blockedReason: 'question', createdAt: 5 }),
      quest('q1a', 'r1', 'blocked', { blockedReason: 'noAdventurer', createdAt: 1 }),
      quest('qw', 'r1', 'blocked', { blockedReason: 'boardWaiting' }),
      quest('qr', 'r2', 'reviewing'),
      quest('qx', 'unknown', 'blocked', { blockedReason: 'budget' }),
    ],
    boards: [
      { roomId: 'r1', status: 'waiting' },
      { roomId: 'r2', status: 'down', downReason: 'user' },
      { roomId: 'lobby', status: 'down', downReason: 'model' },
    ],
  };
  const seq = cycleTargets(state).map((x) => `${x.kind}:${x.id}`);
  assert.deepEqual(seq, ['agent:a0', 'agent:ag', 'board:lobby', 'agent:a1', 'quest:q1a', 'quest:q1b', 'board:r1', 'agent:a2', 'quest:qx']);
  assert.equal(seq.length, countAlerts(state).needsYou, '순환 대상 수 = 확인 필요 숫자');
  const targets = cycleTargets(state);
  assert.equal(nextTarget(targets, null)?.id, 'a0');
  assert.equal(nextTarget(targets, { kind: 'agent', id: 'a1' })?.id, 'q1a');
  assert.equal(nextTarget(targets, { kind: 'quest', id: 'qx' })?.id, 'a0', '끝이면 처음으로');
  assert.equal(nextTarget(targets, { kind: 'board', id: 'r2' })?.id, 'a0', '목록에 없으면 처음');
  assert.equal(nextTarget([], null), null);
});
