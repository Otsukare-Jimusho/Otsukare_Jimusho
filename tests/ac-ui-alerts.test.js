// qa3 AC9c·AC9d — qa3-ui-checklist.md G·H절 (기획서 6.1, D-U1, D-W1)
import test from 'node:test';
import assert from 'node:assert/strict';
import { countAlerts, cycleTargets, nextTarget } from '../public/alerts.js';

const rooms = [{ id: 'lobby', name: null, order: 0 }, { id: 'R1', name: '블로그팀', order: 1 }, { id: 'R2', name: '개발', order: 2 }];
const A = (id, status = 'idle', roomId = 'R1') => ({ id, status, roomId });
const Q = (id, status, extra = {}) => ({ id, roomId: 'R1', status, subs: [], createdAt: 0, ...extra });
const T = (id, agentId = 'a', result = 'review') => ({ id, agentId, result });
const B = (status, extra = {}) => ({ roomId: 'R1', status, ...extra });
const agents = [A('a'), A('b'), A('c')];
const run = (s) => countAlerts({ agents, rooms, ...s });
const f = (r, id = 'R1') => r.byRoom[id] || {};
const pip = (r, id = 'R1') => { const x = f(r, id); return { warn: (x.questBlocked || 0) + (x.questWarn || 0) > 0, red: !!(x.boardAlert || x.boardStopped), review: (x.questReview || 0) > 0 }; };

test('UI-G01 아무것도 없음', () => { const r = run({}); assert.equal(r.needsYou, 0); assert.equal(r.review, 0); assert.deepEqual(r.byRoom, {}); });
test('UI-G02 blocked(planApproval) 1건', () => { const r = run({ quests: [Q('q', 'blocked', { blockedReason: 'planApproval' })] }); assert.equal(r.needsYou, 1); assert.equal(r.review, 0); assert.equal(pip(r).warn, true); });
test('UI-G03 같은 방 blocked 2건 → 2', () => { const r = run({ quests: [Q('q1', 'blocked', { blockedReason: 'question' }), Q('q2', 'blocked', { blockedReason: 'budget' })] }); assert.equal(r.needsYou, 2); });
test('UI-G04 boardWaiting 퀘스트 + 게시판 waiting → 1, 📜🔴', () => { const r = run({ quests: [Q('q', 'blocked', { blockedReason: 'boardWaiting' })], boards: [B('waiting')] }); assert.equal(r.needsYou, 1); assert.equal(pip(r).red, true); });
test('UI-G05 boardWaiting 2건 + 게시판 waiting → 1', () => { const r = run({ quests: [Q('q1', 'blocked', { blockedReason: 'boardWaiting' }), Q('q2', 'blocked', { blockedReason: 'boardWaiting' })], boards: [B('waiting')] }); assert.equal(r.needsYou, 1); });
test('UI-G06 게시판 waiting(신뢰)만 → 1, 📜🔴', () => { const r = run({ boards: [B('waiting', { waitingKind: 'trust' })] }); assert.equal(r.needsYou, 1); assert.equal(pip(r).red, true); assert.equal(pip(r).warn, false); });
for (const why of ['crash', 'trust', 'model']) test(`UI-G07 게시판 down(${why}) → 1`, () => { const r = run({ boards: [B('down', { downReason: why })] }); assert.equal(r.needsYou, 1); assert.equal(pip(r).red, true); });
test('UI-G08 down(user) → 0, 📜🔴', () => { const r = run({ boards: [B('down', { downReason: 'user' })] }); assert.equal(r.needsYou, 0); assert.equal(pip(r).red, true); });
test('UI-G09 reviewing + 하위 review 3 → 결과 검토 1', () => { const r = run({ quests: [Q('q', 'reviewing', { subs: ['s1', 's2', 's3'].map((t) => ({ taskId: t })) })], doneTasks: [T('s1'), T('s2', 'b'), T('s3', 'c')] }); assert.equal(r.review, 1); assert.equal(r.needsYou, 0); assert.equal(pip(r).review, true); });
test('UI-G10 in_progress 하위 review 1 → 0', () => { const r = run({ quests: [Q('q', 'in_progress', { subs: [{ taskId: 's1' }] })], doneTasks: [T('s1')] }); assert.equal(r.review, 0); assert.deepEqual(r.byRoom, {}); });
test('UI-G11 하위 담당 승인 대기 → 동료 1, 📜❗ 안 켬(D-U1 Q4)', () => { const r = countAlerts({ rooms, agents: [A('a', 'waiting'), A('b')], quests: [Q('q', 'in_progress', { warnings: [{ kind: 'memberWaiting', agentId: 'a', name: 'A' }] })] }); assert.equal(r.needsYou, 1); assert.equal(pip(r).warn, false); });
for (const kind of ['memberPaused', 'memberOffline']) test(`UI-G12 카드 ❗(${kind}) → 0, 📜❗`, () => { const r = run({ quests: [Q('q', 'in_progress', { warnings: [{ kind, agentId: 'b', name: 'B' }] })] }); assert.equal(r.needsYou, 0); assert.equal(r.review, 0); assert.equal(pip(r).warn, true); });
test('UI-G13 cancelled 남은 review 2 → 2', () => { const r = run({ quests: [Q('q', 'cancelled', { subs: [{ taskId: 's1' }, { taskId: 's2' }] })], doneTasks: [T('s1'), T('s2', 'b')] }); assert.equal(r.review, 2); assert.equal(r.needsYou, 0); assert.deepEqual(r.byRoom, {}); });
test('UI-G14 failed 남은 review 1 → 결과 1, 확인 0, 방 필터 없음(D-U1 Q5)', () => { const r = run({ quests: [Q('q', 'failed', { subs: [{ taskId: 's1' }], warnings: [{ kind: 'memberOffline', agentId: 'b' }] })], doneTasks: [T('s1')] }); assert.equal(r.review, 1); assert.equal(r.needsYou, 0); assert.deepEqual(r.byRoom, {}); });
test('UI-G15 퀘스트 밖 review 2 → 2', () => { const r = run({ doneTasks: [T('t1'), T('t2', 'b'), T('t3', 'a', 'done')] }); assert.equal(r.review, 2); });
test('UI-G16 동료 waiting(개인) → 1', () => { const r = countAlerts({ rooms, agents: [A('a', 'waiting')] }); assert.equal(r.needsYou, 1); });
test('UI-G17 blocked(memberPaused) → 1, 📜❗', () => { const r = run({ quests: [Q('q', 'blocked', { blockedReason: 'memberPaused', warnings: [{ kind: 'memberPaused', agentId: 'b' }] })] }); assert.equal(r.needsYou, 1); assert.equal(f(r).questBlocked, 1); assert.equal(f(r).questWarn, 0, 'blocked면 카드 ❗로 두 번 세지 않음'); });
test('UI-G18 합산 G02+G06+G09+G15+G16 → 확인 3, 결과 3, 배지 셋 다', () => {
  const r = countAlerts({ rooms, agents: [A('a', 'waiting'), A('b'), A('c')],
    quests: [Q('q1', 'blocked', { blockedReason: 'planApproval' }), Q('q2', 'reviewing', { subs: [{ taskId: 's1' }] })],
    boards: [B('waiting')], doneTasks: [T('s1', 'b'), T('o1', 'b'), T('o2', 'c')] });
  assert.equal(r.needsYou, 3); assert.equal(r.review, 3); assert.deepEqual(pip(r), { warn: true, red: true, review: true });
});
test('UI-G19 두 방 → 2, 방별 1', () => { const r = run({ quests: [Q('q', 'blocked', { blockedReason: 'question' })], boards: [{ roomId: 'R2', status: 'down', downReason: 'crash' }] }); assert.equal(r.needsYou, 2); assert.equal(f(r, 'R1').questBlocked, 1); assert.equal(f(r, 'R2').boardAlert, true); });
test('UI-G20 옛 서버(quests·boards 없음) → 기존 규칙', () => { const r = countAlerts({ agents: [A('a', 'waiting'), A('b')], doneTasks: [T('t1', 'b'), T('t2', 'gone')], rooms }); assert.equal(r.needsYou, 1); assert.equal(r.review, 1); assert.deepEqual(r.byRoom, {}); });
test('UI-G 상태 그대로인 퀘스트(posted·planning·done)는 아무 데도 안 셈', () => { const r = run({ quests: ['posted', 'planning', 'done', 'in_progress'].map((s, i) => Q('q' + i, s)) }); assert.equal(r.needsYou, 0); assert.equal(r.review, 0); assert.deepEqual(r.byRoom, {}); });

const ids = (s) => cycleTargets({ rooms, ...s }).map((x) => `${x.kind}:${x.id}`);
test('UI-H01 같은 방 동료 → 퀘스트 → 게시판, 끝나면 처음', () => {
  const s = { agents: [A('a', 'waiting')], quests: [Q('q1', 'blocked', { blockedReason: 'question' })], boards: [B('down', { downReason: 'crash' })] };
  assert.deepEqual(ids(s), ['agent:a', 'quest:q1', 'board:R1']);
  const t = cycleTargets({ rooms, ...s }); assert.equal(nextTarget(t, { kind: 'board', id: 'R1' }).id, 'a');
});
test('UI-H02 방 순서 우선', () => { assert.deepEqual(ids({ agents: [A('b', 'waiting', 'R2')], quests: [Q('q1', 'blocked', { blockedReason: 'budget' })] }), ['quest:q1', 'agent:b']); });
test('UI-H03 down(user)만 → 대상 없음', () => { assert.deepEqual(ids({ boards: [B('down', { downReason: 'user' })] }), []); assert.equal(nextTarget([], null), null); });
test('UI-H04 boardWaiting 퀘스트는 대상 아님, 게시판만', () => { assert.deepEqual(ids({ quests: [Q('q', 'blocked', { blockedReason: 'boardWaiting' })], boards: [B('waiting')] }), ['board:R1']); });
test('UI-H09 로비 맨 앞', () => { assert.deepEqual(ids({ agents: [A('x', 'waiting', 'R1'), A('l', 'waiting', 'lobby')] }), ['agent:l', 'agent:x']); });
test('AC9c 순환 대상 수 = 확인 필요 숫자', () => {
  const s = { rooms, agents: [A('a', 'waiting'), A('b', 'waiting', 'R2')], quests: [Q('q1', 'blocked', { blockedReason: 'question' }), Q('q2', 'blocked', { blockedReason: 'boardWaiting' }), Q('q3', 'in_progress', { warnings: [{ kind: 'memberPaused', agentId: 'c' }] })], boards: [B('waiting'), { roomId: 'R2', status: 'down', downReason: 'user' }, { roomId: 'lobby', status: 'down', downReason: 'model' }] };
  assert.equal(cycleTargets(s).length, countAlerts(s).needsYou);
});
