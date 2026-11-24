// dev2 server/quests.js 단위 테스트. 시나리오 id는 workspace/pm-quest/qa2-ac-matrix.md (U2 행)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuestStore, QUEST_COMMANDS, BLOCK_REASONS, SAVE_DEBOUNCE_MS, ARCHIVE_AFTER_MS } from '../server/quests.js';
import type { Quest, Sub, Result, Msg, QuestAgent, QuestStoreDeps, QuestCommandMsg } from '../server/quests.js';
import type { PlanError } from '../server/quest-plan.js';

// ── 하니스 ──
type SetupOpts = {
  rooms?: Record<string, string[]>; dataDir?: string | null; cfg?: unknown;
  derive?: QuestStoreDeps['deriveBlocked'] | null; deriveSub?: QuestStoreDeps['deriveSub'] | null;
};
type Timer = { fn: () => void; at: number };
function setup({ rooms = { R: ['a', 'b', 'c'], E: [], R2: ['x'] }, dataDir = null, derive = null, deriveSub: deriveSubFn = null, cfg }: SetupOpts = {}) {
  let t = 1_000_000;
  const timers: Timer[] = [];
  const agents: Record<string, QuestAgent> = {};
  for (const ids of Object.values(rooms)) for (const id of ids) agents[id] = { id, name: id.toUpperCase(), job: 'dev', status: 'idle', queuePaused: false, dismissedByUser: false };
  const board = { ready: true };
  const world = {
    lobbyId: 'lobby',
    boardReady: () => board.ready,
    roomExists: (id: string) => id in rooms,
    roomName: (id: string) => `room-${id}`,
    roomMembers: (id: string) => rooms[id] || [],
    agent: (id: string) => agents[id] || null,
  };
  const store = createQuestStore({
    dataDir, now: () => t, world,
    setTimeout: (fn: () => void, ms: number) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
    clearTimeout: (h: unknown) => { const i = timers.indexOf(h as Timer); if (i >= 0) timers.splice(i, 1); },
    settings: () => ({ budget: cfg }),
    deriveBlocked: derive ? (q: Quest) => derive(q) : undefined,
    deriveSub: deriveSubFn ? (sub: Sub, q: Quest) => deriveSubFn(sub, q) : undefined,
  });
  const tick = (ms: number) => { t += ms; for (const h of [...timers]) if (h.at <= t) { timers.splice(timers.indexOf(h), 1); h.fn(); } };
  return { store, rooms, agents, world, board, tick, advance: (ms: number) => { t += ms; }, timers };
}
type Env = ReturnType<typeof setup>;
// 오류 키(사람용 m(…))·오류 code(게시판 도구용)
const ek = (r: Result) => (r.error as Msg).k;
const ec = (r: Result) => (r.error as PlanError).code;
let reqN = 0;
function post(env: Env, extra: QuestCommandMsg = {}) {
  const r = env.store.command('postQuest', { roomId: 'R', text: '할 일', participants: ['a', 'b', 'c'], planFirst: true, requestId: 'r' + ++reqN, ...extra });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  return r as Result & { questId: string }; // ok면 questId가 있다
}
const q = (env: Env, id: unknown) => env.store.get(id)!;
const rev = (env: Env, id: unknown) => q(env, id).rev;
const cmd = (env: Env, type: string, questId: unknown, extra: QuestCommandMsg = {}) => env.store.command(type, { questId, rev: rev(env, questId), ...extra });
const ITEMS = [{ key: 'k1', title: '조사', assignee: 'a' }, { key: 'k2', title: '초안', assignee: 'b', deps: ['k1'] }, { key: 'k3', title: '검토', assignee: 'c', deps: ['k2'] }];
function plan(env: Env, id: string | undefined, items: unknown = ITEMS, humanTurn = false) {
  const r = env.store.applyPlan(id!, items, { rev: rev(env, id), humanTurn });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  return r;
}
function approve(env: Env, id: string) { const r = cmd(env, 'approvePlan', id); assert.equal(r.ok, true, JSON.stringify(r.error)); return r; }
function assign(env: Env, id: string, planKey: string, agentId?: string | null) {
  return env.store.createSub(id, { planKey, agentId, text: `${planKey} 해 줘`, rev: rev(env, id) }) as Result & { subId: string }; // 실패면 subId 없음(테스트가 ok를 본다)
}
function running(env: Env, opts: QuestCommandMsg = {}): string { // planning → 계획 → 승인 → in_progress
  const { questId } = post(env, opts);
  plan(env, questId); approve(env, questId);
  return questId;
}
// blockedInfo 모양은 사유마다 다르다(머리 주석). 테스트는 필드를 골라 비교만 한다
const bi = (env: Env, id: unknown) => q(env, id).blockedInfo as Record<string, any>;
const types = (r: Result) => r.events.map((e) => `${e.type}:${e.origin}`);
// 효과 모양은 t마다 다르다. 테스트는 필드를 골라 비교만 한다
const fx = (r: Result, t: string) => r.effects.filter((e) => e.t === t) as Record<string, any>[];

test('계약 모양: 메서드·상수', () => {
  const { store } = setup();
  for (const k of ['load', 'flushNow', 'touch', 'archive', 'close', 'get', 'byRoom', 'activeByRoom', 'findSub', 'outboxOf',
    'publicQuest', 'publicList', 'budgetLeft', 'command', 'applyPlan', 'createSub', 'cancelSub', 'boardUpdate', 'promote',
    'block', 'unblock', 'countTurn', 'markDispatched', 'linkTask', 'subTerminal', 'failCounts', 'onHired', 'dropMember',
    'roomDeleted', 'purgeRoom']) assert.equal(typeof (store as Record<string, unknown>)[k], 'function', k);
  assert.equal(QUEST_COMMANDS.length, 17);
  assert.equal(BLOCK_REASONS.length, 9);
});

// ── AC3 게시 ──
test('AC3-01 게시 → planning, quest.posted(system), log·broadcast, ack', () => {
  const env = setup();
  const r = post(env);
  assert.ok(r.questId); assert.equal(r.rev, q(env, r.questId).rev);
  assert.equal(q(env, r.questId).status, 'planning');
  assert.deepEqual(types(r), ['quest.posted:system']);
  assert.equal(r.events[0].roomId, 'R');
  assert.equal(fx(r, 'log').length, 1);
  assert.deepEqual(fx(r, 'broadcastQuest').map((e) => e.questId), [r.questId]);
});
test('AC3-02·03 requestId 멱등 / 다른 requestId는 새 건', () => {
  const env = setup();
  const r1 = post(env, { requestId: 'same' });
  const r2 = env.store.command('postQuest', { roomId: 'R', text: '할 일', participants: ['a'], requestId: 'same' });
  assert.equal(r2.ok, true); assert.equal(r2.questId, r1.questId); assert.equal(r2.duplicate, true);
  assert.deepEqual(r2.events, []); assert.deepEqual(r2.effects, []);
  assert.equal(env.store.byRoom('R').length, 1);
  post(env, { requestId: 'other' });
  assert.equal(env.store.byRoom('R').length, 2);
});
test('AC3-04·05·04b 방당 진행 3 + 대기 10, 14번째 거부, 다른 방은 따로', () => {
  const env = setup();
  const ids = [];
  for (let i = 0; i < 3; i++) { const id = post(env).questId; ids.push(id); plan(env, id); } // 3건 blocked(planApproval)
  const waiting = [];
  for (let i = 0; i < 10; i++) { const r = post(env); waiting.push(r.questId); assert.deepEqual(types(r), ['quest.posted:system']); }
  waiting.forEach((id, i) => { assert.equal(q(env, id).status, 'posted'); assert.equal(env.store.publicQuest(q(env, id)).queuePos, i + 1); });
  const r = env.store.command('postQuest', { roomId: 'R', text: 'x', participants: ['a'], requestId: 'over' });
  assert.equal(r.ok, false); assert.equal(ek(r), 'qb.quests.err.full');
  assert.equal(env.store.byRoom('R').length, 13); assert.deepEqual(r.events, []);
  const rb = env.store.command('postQuest', { roomId: 'R2', text: 'x', participants: ['x'], requestId: 'b' });
  assert.equal(rb.ok, true);
});
test('AC3-06 진행 1건이 끝나면 대기 1번이 planning, queuePos 당겨짐(quest.promoted)', () => {
  const env = setup();
  const ids = [0, 1, 2].map(() => { const id = post(env).questId; plan(env, id); return id; });
  const w1 = post(env).questId; const w2 = post(env).questId;
  const r = cmd(env, 'cancelQuest', ids[0]);
  assert.equal(q(env, w1).status, 'planning');
  assert.ok(types(r).includes('quest.promoted:system'));
  assert.equal(env.store.publicQuest(q(env, w2)).queuePos, 1);
});
test('AC3-07·AC8-01 동료 0명 방: planning → 계획(담당 null) 저장 → blocked(noAdventurer), blockedFrom 비-blocked', () => {
  const env = setup();
  const r = env.store.command('postQuest', { roomId: 'E', text: '할 일', participants: [], planFirst: true, requestId: 'e1' });
  assert.equal(r.ok, true);
  assert.equal(q(env, r.questId).status, 'planning');
  plan(env, r.questId, [{ key: 'k1', title: 't', assignee: null }]);
  const x = q(env, r.questId);
  assert.equal(x.status, 'blocked'); assert.equal(x.blockedReason, 'noAdventurer'); assert.equal(x.blockedFrom, 'planning');
});
test('AC3-08·11·12 입력 검증', () => {
  const env = setup();
  const p = (o: QuestCommandMsg) => env.store.command('postQuest', { roomId: 'R', text: '할 일', participants: ['a'], requestId: 'v' + ++reqN, ...o });
  assert.equal(ek(p({ participants: [] })), 'qb.quests.err.participantsEmpty');
  assert.equal(ek(p({ participants: ['x'] })), 'qb.quests.err.participantsForeign');
  assert.equal(ek(p({ participants: ['nobody'] })), 'qb.quests.err.participantsForeign');
  const d = p({ participants: ['a', 'a', 'b'] }); assert.equal(d.ok, true); assert.deepEqual(q(env, d.questId).participants, ['a', 'b']);
  assert.equal(ek(p({ text: '   ' })), 'qb.quests.err.textRequired');
  assert.equal(ek(p({ text: 'x'.repeat(20001) })), 'qb.quests.err.textTooLong');
  assert.equal(ek(p({ title: 'x'.repeat(81) })), 'qb.quests.err.titleTooLong');
  assert.equal(ek(p({ roomId: 'gone' })), 'qb.quests.err.roomGone');
});
test('AC3-14·15·AC19-06 dismissedByUser: 넣어 게시하면 clearDismissed, 빼면 유지', () => {
  const env = setup();
  env.agents.c.dismissedByUser = true;
  const r1 = post(env, { participants: ['a', 'b'] });
  assert.equal(fx(r1, 'clearDismissed').length, 0);
  const r2 = post(env, { participants: ['a', 'c'] });
  assert.deepEqual(fx(r2, 'clearDismissed'), [{ t: 'clearDismissed', agentId: 'c' }]);
});
test('AC3-10·16·17 계획 자리 1건 · 진행 슬롯(blocked도 셈, planApproval은 계획 자리를 쥐지 않음)', () => {
  const env = setup();
  const a = post(env).questId;
  const b = post(env).questId;
  assert.equal(q(env, b).status, 'posted'); // a가 planning
  plan(env, a); // a → blocked(planApproval)
  assert.equal(q(env, b).status, 'planning');
  plan(env, b);
  const c = post(env).questId; assert.equal(q(env, c).status, 'planning');
  plan(env, c);
  const d = post(env).questId; assert.equal(q(env, d).status, 'posted'); // 슬롯 3 다 참
});
test('AC3-18·19 D-Z10 reopen/replan/retry 때 다른 planning이 있으면 posted 맨 앞 + 슬롯 유지', () => {
  const env = setup();
  const B = running(env);
  env.store.boardUpdate(B, { status: 'reviewing', result: { markdown: 'ok', files: [] } }, { rev: rev(env, B) });
  const A = post(env).questId; assert.equal(q(env, A).status, 'planning');
  const W = post(env).questId; // 대기
  const r = cmd(env, 'reopenQuest', B, { text: '보완' });
  assert.equal(r.ok, true);
  assert.deepEqual(types(r), ['quest.reopened:human']);
  assert.equal(q(env, B).status, 'posted'); assert.equal(q(env, B).slotHeld, true);
  assert.equal(env.store.publicQuest(q(env, B)).queuePos, 1);
  assert.equal(env.store.publicQuest(q(env, B)).holdsSlot, true); // D-U4
  assert.equal(env.store.publicQuest(q(env, W)).holdsSlot, false);
  plan(env, A); // A가 planning을 벗어남
  assert.equal(q(env, B).status, 'planning');
  assert.equal(q(env, W).status, 'posted');
});

// ── AC6·AC7 ──
test('AC6-01 reviewing: result.files는 하위 보고 파일만', () => {
  const env = setup();
  const id = running(env);
  const s1 = assign(env, id, 'k1').subId;
  env.store.subTerminal(s1, { status: 'reported', summary: '끝', files: ['a.md'], taskRev: 1, taskId: 't1' });
  const r = env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: '# 결과', files: [{ subId: s1, path: 'a.md' }, { subId: s1, path: '/etc/passwd' }] } }, { rev: rev(env, id) });
  assert.equal(r.ok, true);
  const p = env.store.publicQuest(q(env, id));
  assert.equal(p.status, 'reviewing'); assert.equal(p.alert, 'reviewing');
  assert.deepEqual(p.result!.files, [{ subId: s1, path: 'a.md' }]);
  assert.equal(fx(r, 'log').length, 1);
});
test('AC7-01·03 confirmQuest: reported만 done + grantXp, 다른 상태는 거부', () => {
  const env = setup();
  const id = running(env, { participants: ['a', 'b', 'c'] });
  const s1 = assign(env, id, 'k1').subId;
  env.store.subTerminal(s1, { status: 'reported', taskId: 't1', taskRev: 1 });
  assert.equal(cmd(env, 'confirmQuest', id).ok, false); // in_progress
  const s2 = assign(env, id, 'k2').subId;
  env.store.subTerminal(s2, { status: 'reported', taskId: 't2', taskRev: 1 });
  const s3 = assign(env, id, 'k3').subId;
  env.store.markDispatched(s3);
  env.store.subTerminal(s3, { status: 'failed', failCode: 'x', taskId: 't3' });
  env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: 'm', files: [] } }, { rev: rev(env, id) });
  const r = cmd(env, 'confirmQuest', id);
  assert.equal(r.ok, true);
  assert.equal(q(env, id).status, 'done');
  assert.deepEqual(fx(r, 'grantXp').map((e) => e.taskId).sort(), ['t1', 't2']);
  assert.deepEqual(q(env, id).subs.map((s) => s.status), ['done', 'done', 'failed']);
});

// ── AC8 noAdventurer ──
const deriveNoAdv = (x: Quest) => (!x.participants.length && x.planSaved ? { reason: 'noAdventurer', info: {} } : null);
test('AC8-02·03·AC19-14 고용 → 자동 참여 → blockedFrom(planning)으로, roster.changed(human)', () => {
  const env = setup({ derive: deriveNoAdv });
  const id = env.store.command('postQuest', { roomId: 'E', text: 't', participants: [], requestId: 'h1' }).questId;
  plan(env, id, [{ key: 'k1', title: 't', assignee: null }]);
  env.rooms.E.push('n'); env.agents.n = { id: 'n', name: 'N' };
  const r = env.store.onHired('n', 'E');
  assert.deepEqual(q(env, id).participants, ['n']);
  assert.equal(q(env, id).status, 'planning');
  assert.ok(types(r).includes('roster.changed:human'));
  // AC8-03: 카드의 고용하기(hire.questId)
  const id2 = post(env).questId; plan(env, id2);
  env.rooms.R.push('m'); env.agents.m = { id: 'm' };
  env.store.onHired('m', 'R', id2);
  assert.ok(q(env, id2).participants.includes('m'));
});
test('AC8-05 진행 중 전원 빼기(진행 중 sub 없음) → noAdventurer / AC8-07 add로 해제', () => {
  const env = setup({ derive: deriveNoAdv });
  const id = running(env);
  const r = cmd(env, 'setQuestParticipants', id, { remove: ['a', 'b', 'c'] });
  assert.equal(r.ok, true); assert.ok(types(r).includes('roster.changed:human'));
  assert.equal(q(env, id).blockedReason, 'noAdventurer'); assert.equal(q(env, id).blockedFrom, 'in_progress');
  cmd(env, 'setQuestParticipants', id, { add: ['a'] });
  assert.equal(q(env, id).status, 'in_progress');
});
test('AC8-08 동료 0명 계획에 담당이 채워짐(planFirst) → planApproval 다시', () => {
  const env = setup({ derive: deriveNoAdv });
  const id = env.store.command('postQuest', { roomId: 'E', text: 't', participants: [], planFirst: true, requestId: 'h8' }).questId;
  plan(env, id, [{ key: 'k1', title: 't', assignee: null }]);
  env.rooms.E.push('n'); env.agents.n = { id: 'n' };
  env.store.onHired('n', 'E');
  plan(env, id, [{ key: 'k1', title: 't', assignee: 'n' }]);
  assert.equal(q(env, id).blockedReason, 'planApproval');
});
test('AC8-10·11·12 게시판이 건 noAdventurer(byBoard): 자동 해제 X, remove로도 X, add로만 해제', () => {
  const env = setup({ derive: deriveNoAdv });
  const id = post(env, { participants: ['a', 'b'] }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'a' }]); approve(env, id);
  env.store.boardUpdate(id, { status: 'blocked', reason: 'noAdventurer', suggestJobs: ['개발자'], info: { byBoard: true } }, { rev: rev(env, id) });
  assert.equal(bi(env, id).byBoard, true);
  assert.deepEqual(q(env, id).suggestJobs, ['개발자']);
  cmd(env, 'setQuestParticipants', id, { remove: ['b'] });
  assert.equal(q(env, id).blockedReason, 'noAdventurer');
  cmd(env, 'setQuestParticipants', id, { add: ['c'] });
  assert.equal(q(env, id).status, 'in_progress');
});

// ── AC9 실패 횟수 · retry/skip ──
test('AC9-05 차수가 바뀌면 실패 횟수를 다시 센다 (D-Z2)', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  env.store.subTerminal(s, { status: 'failed', failCode: 'boom' });
  assert.deepEqual(env.store.failCounts(id, 'k1'), { attempts: 1, total: 1 });
  const s2 = assign(env, id, 'k1').subId; env.store.markDispatched(s2);
  env.store.subTerminal(s2, { status: 'failed', failCode: 'rate_limit' });
  assert.deepEqual(env.store.failCounts(id, 'k1'), { attempts: 1, total: 2 });
  env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: 'm' } }, { rev: rev(env, id) });
  cmd(env, 'reopenQuest', id, { text: '다시' });
  assert.equal(q(env, id).round, 2);
  assert.deepEqual(env.store.failCounts(id, 'k1'), { attempts: 0, total: 0 });
});
test('AC9-06 retrySub: 횟수 0, blockedFrom 복귀, sub.retry(human)', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  env.store.subTerminal(s, { status: 'failed', failCode: 'x' });
  env.store.block(id, 'repeatedFailure', { subId: s, planKey: 'k1', count: 2 });
  const r = cmd(env, 'retrySub', id, { subId: s });
  assert.equal(r.ok, true);
  assert.deepEqual(env.store.failCounts(id, 'k1'), { attempts: 0, total: 0 });
  assert.equal(q(env, id).status, 'in_progress');
  assert.deepEqual(types(r), ['sub.retry:human']);
});
test('AC9-07·AC18-22 skipSub: cancelled(removed)+skipped, 뒤 항목 의존 충족, sub.skipped(human)', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  env.store.subTerminal(s, { status: 'failed', failCode: 'x' });
  env.store.block(id, 'repeatedFailure', { subId: s, planKey: 'k1', count: 2 });
  const r = cmd(env, 'skipSub', id, { subId: s });
  assert.equal(r.ok, true); assert.deepEqual(types(r), ['sub.skipped:human']);
  const sub = q(env, id).subs.find((x) => x.id === s)!;
  assert.equal(sub.status, 'cancelled'); assert.equal(sub.cancelReason, 'removed'); assert.equal(sub.skipped, true);
  assert.equal(q(env, id).status, 'in_progress');
  assert.equal(assign(env, id, 'k2').ok, true); // k1에 의존하는 k2 배정 가능
});

// ── AC9a 재판정 (D-Z7·D-Z20) ──
test('AC9a-08 memberPaused 중 턴 예산 도달 → 사유 유지', () => {
  const env = setup();
  const id = running(env);
  env.store.block(id, 'memberPaused', { paused: ['a'], offline: [] });
  for (let i = 0; i < 40; i++) env.store.countTurn('R', { [id]: 'system' });
  assert.equal(q(env, id).blockedReason, 'memberPaused'); assert.equal(q(env, id).blockedFrom, 'in_progress');
});
test('AC9a-09 budget에서 계속 → 남은 sub 전부 paused면 바로 memberPaused', () => {
  let paused = false;
  const env = setup({ derive: () => (paused ? { reason: 'memberPaused', info: { paused: ['a'], offline: [] } } : null) });
  const id = running(env);
  for (let i = 0; i < 40; i++) env.store.countTurn('R', { [id]: 'system' });
  assert.equal(q(env, id).blockedReason, 'budget');
  paused = true;
  cmd(env, 'continueBudget', id);
  assert.equal(q(env, id).blockedReason, 'memberPaused'); assert.equal(q(env, id).blockedFrom, 'in_progress');
});
test('AC9a-10 question에 답했는데 참여 0명 → 바로 noAdventurer', () => {
  const env = setup({ derive: deriveNoAdv });
  const id = running(env);
  env.store.boardUpdate(id, { status: 'blocked', reason: 'question', question: '어느 쪽?' }, { rev: rev(env, id) });
  q(env, id).participants = []; // 진행 중 sub 때문에 아직 noAdventurer가 아니었던 상황
  const r = cmd(env, 'answerQuest', id, { text: 'A' });
  assert.deepEqual(types(r), ['quest.answer:human']);
  assert.equal(q(env, id).blockedReason, 'noAdventurer');
});
test('AC9a-11 memberPaused 중 턴 예산 도달 → 해제 때 바로 budget (배정은 D-Z25로 넘는 시도에서만)', () => {
  const env = setup();
  const id = running(env);
  env.store.block(id, 'memberPaused', {});
  q(env, id).budget.assign.used = 20; // 배정 상한에 닿기만 한 것은 막지 않는다
  env.store.unblock(id, 'memberPaused');
  assert.equal(q(env, id).status, 'in_progress');
  env.store.block(id, 'memberPaused', {});
  for (let i = 0; i < 40; i++) env.store.countTurn('R', { [id]: 'system' });
  env.store.unblock(id, 'memberPaused');
  assert.equal(q(env, id).blockedReason, 'budget'); assert.equal(q(env, id).blockedFrom, 'in_progress');
});
test('AC9a-12 memberPaused 해제 때 파생 repeatedFailure가 남으면 그 사유로', () => {
  const env = setup({ derive: () => ({ reason: 'repeatedFailure', info: { planKey: 'k1', count: 2 } }) });
  const id = running(env);
  env.store.block(id, 'memberPaused', {});
  env.store.unblock(id, 'memberPaused');
  assert.equal(q(env, id).blockedReason, 'repeatedFailure');
});

// ── AC9b 계획 확인·편집 ──
test('AC9b-01·06 planFirst: 저장 → planApproval, 승인 → in_progress + plan.approved(human)', () => {
  const env = setup();
  const id = post(env).questId;
  plan(env, id);
  assert.equal(q(env, id).blockedReason, 'planApproval');
  assert.equal(assign(env, id, 'k1').ok, false); // AC9b 승인 전 assign 거부
  const r = approve(env, id);
  assert.deepEqual(types(r), ['plan.approved:human']);
  assert.equal(q(env, id).status, 'in_progress');
  assert.equal(assign(env, id, 'k1').ok, true);
});
test('AC9b-03·04·05·AC18-06 editPlanItem: 담당 바꾸기·빼기, history, planItemsMax 불변, 비참여 거부', () => {
  const env = setup();
  const id = post(env, { participants: ['a', 'b'] }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'a' }, { key: 'k2', title: '2', assignee: 'a' }]);
  const r = cmd(env, 'editPlanItem', id, { key: 'k2', assignee: 'b' });
  assert.equal(r.ok, true); assert.deepEqual(types(r), ['plan.edited:human']);
  assert.equal(q(env, id).plan.items[1].assignee, 'b'); assert.equal(q(env, id).blockedReason, 'planApproval');
  assert.equal(q(env, id).history.length, 1);
  assert.deepEqual(env.store.publicQuest(q(env, id)).plan.items.map((x) => x.changed), [false, true]);
  assert.equal(ek(cmd(env, 'editPlanItem', id, { key: 'k1', assignee: 'c' })), 'qb.quests.err.notParticipant');
  cmd(env, 'editPlanItem', id, { key: 'k2', remove: true });
  assert.equal(q(env, id).plan.items.length, 1); assert.equal(q(env, id).budget.planItemsMax, 2);
});
test('AC9b-11 빼기가 다른 항목 deps를 깨면 거부, 계획·history 그대로', () => {
  const env = setup();
  const id = post(env).questId; plan(env, id);
  const before = structuredClone(q(env, id).plan);
  const r = cmd(env, 'editPlanItem', id, { key: 'k1', remove: true });
  assert.equal(r.ok, false); assert.equal(ek(r), 'qb.quests.err.planInvalid'); assert.deepEqual(r.events, []);
  assert.deepEqual(q(env, id).plan, before); assert.equal(q(env, id).history.length, 0);
});
test('AC9b-07·08·AC20-04 requestReplan: 글 필수, planning, plan.replan(human)', () => {
  const env = setup();
  const id = post(env).questId; plan(env, id);
  assert.equal(ek(cmd(env, 'requestReplan', id, { text: '  ' })), 'qb.quests.err.textRequired');
  const r = cmd(env, 'requestReplan', id, { text: '나눠서' });
  assert.deepEqual(types(r), ['plan.replan:human']); assert.equal(q(env, id).status, 'planning');
  assert.equal(cmd(env, 'reopenQuest', id, { text: '' }).ok, false);
});
test('AC9b-10 planFirst=false: 저장 즉시 in_progress, assign 가능', () => {
  const env = setup();
  const id = post(env, { planFirst: false }).questId; plan(env, id);
  assert.equal(q(env, id).status, 'in_progress'); assert.equal(assign(env, id, 'k1').ok, true);
});

// ── assign (dev3 board-api 경로) ──
test('AC4-01·03·04 createSub: enqueue+summon, 머리말, 같은 차수 멱등, failed 뒤 새 sub', () => {
  const env = setup();
  const id = running(env);
  const r = assign(env, id, 'k1');
  assert.equal(r.ok, true); assert.equal(r.existing, false); assert.ok(r.budgetLeft);
  const [e] = fx(r, 'enqueue');
  const sub = q(env, id).subs[0];
  assert.deepEqual(e, { t: 'enqueue', agentId: 'a', questId: id, subId: sub.id, nonce: sub.nonce, text: e.text, requestId: 'quest:' + sub.id });
  assert.match(e.text, new RegExp(`^\\[퀘스트 ${id} · ${sub.id} · n_[0-9a-f]{8} · 'room-R' 게시판\\]\\nk1 해 줘$`));
  assert.deepEqual(fx(r, 'summon'), [{ t: 'summon', agentId: 'a', questId: id, questOnly: true }]);
  assert.equal(q(env, id).budget.assign.used, 1);
  const again = assign(env, id, 'k1');
  assert.equal(again.existing, true); assert.equal(again.subId, sub.id); assert.equal(q(env, id).budget.assign.used, 1);
  env.store.markDispatched(sub.id); env.store.subTerminal(sub.id, { status: 'failed', failCode: 'x' });
  const third = assign(env, id, 'k1');
  assert.equal(third.existing, false); assert.notEqual(third.subId, sub.id);
});
test('AC11(a) 다음 차수에서 같은 key로 assign → 새 sub, 지난 차수 미시작 sub는 cancelled(removed)', () => {
  const env = setup();
  const id = running(env);
  const s1 = assign(env, id, 'k1').subId;
  env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: 'm' } }, { rev: rev(env, id) });
  const r = cmd(env, 'reopenQuest', id, { text: '보완' });
  assert.deepEqual(fx(r, 'dequeue').map((e) => e.subId), [s1]);
  assert.equal(q(env, id).subs[0].cancelReason, 'removed');
  plan(env, id); approve(env, id);
  const s2 = assign(env, id, 'k1');
  assert.equal(s2.existing, false); assert.notEqual(s2.subId, s1);
});

// ── AC10 취소 ──
test('AC10-01·02 취소: 미시작 dequeue, 진행 중 cancelRunning, 전부 cancelled(quest), outbox 이벤트 없음', () => {
  const env = setup();
  const id = post(env, { planFirst: false }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'a' }, { key: 'k2', title: '2', assignee: 'b' }, { key: 'k3', title: '3', assignee: 'c' }, { key: 'k4', title: '4', assignee: 'a', deps: ['k3'] }]);
  const a = assign(env, id, 'k1').subId; const b = assign(env, id, 'k2').subId; const c = assign(env, id, 'k3').subId;
  env.store.markDispatched(c); env.store.linkTask(c, { taskId: 'tc' });
  const r = cmd(env, 'cancelQuest', id);
  assert.equal(q(env, id).status, 'cancelled'); assert.equal(q(env, id).cancelReason, 'user');
  assert.deepEqual(fx(r, 'dequeue').map((e) => e.subId).sort(), [a, b].sort());
  assert.deepEqual(fx(r, 'cancelRunning'), [{ t: 'cancelRunning', agentId: 'c', questId: id, subId: c, taskId: 'tc' }]);
  assert.deepEqual(r.events, []);
  assert.ok(q(env, id).subs.every((s) => s.cancelReason === 'quest'));
  assert.equal(q(env, id).subs.length, 3); // k4는 sub 없음
});
test('AC10-03·04 취소 가능 상태 (failed 포함 D-Z18), done·cancelled 거부', () => {
  const env = setup();
  const ok = (id: string) => assert.equal(cmd(env, 'cancelQuest', id).ok, true);
  const f = running(env); env.store.boardUpdate(f, { status: 'failed' }, { rev: rev(env, f) }); assert.equal(q(env, f).status, 'failed'); ok(f);
  const rv = running(env); env.store.boardUpdate(rv, { status: 'reviewing', result: { markdown: 'm' } }, { rev: rev(env, rv) }); ok(rv);
  const p = post(env).questId;
  ok(p);
  assert.equal(ek(cmd(env, 'cancelQuest', p)), 'qb.quests.err.badState');
});
test('AC10d 취소된 퀘스트에 늦은 보고: 보고·파일만 저장, 이벤트 없음', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  cmd(env, 'cancelQuest', id);
  const r = env.store.subTerminal(s, { status: 'reported', summary: '늦음', files: ['f.md'], taskRev: 1 });
  assert.deepEqual(r.events, []);
  const sub = q(env, id).subs[0];
  assert.equal(sub.status, 'cancelled'); assert.equal(sub.summary, '늦음'); assert.deepEqual(sub.files, ['f.md']);
});
test('AC10-05 방 삭제: cancelled(roomDeleted), 미시작 sub cancelled(quest)+dequeue, 진행 중은 그대로', () => {
  const env = setup();
  const id = running(env);
  const a = assign(env, id, 'k1').subId;
  const id2 = post(env, { planFirst: false }).questId; plan(env, id2, [{ key: 'z', title: 'z', assignee: 'b' }]);
  const b = assign(env, id2, 'z').subId; env.store.markDispatched(b);
  const r = env.store.roomDeleted('R');
  assert.equal(q(env, id).status, 'cancelled'); assert.equal(q(env, id).cancelReason, 'roomDeleted');
  assert.deepEqual(fx(r, 'dequeue').map((e) => e.subId), [a]);
  assert.equal(q(env, id).subs[0].cancelReason, 'quest');
  assert.equal(q(env, id2).subs[0].status, 'queued'); // 진행 중
});

// ── AC18 예산 ──
test('AC18-05·07 planFirst=false 20항목 → 배정 상한 30, budgetLeft', () => {
  const env = setup();
  const id = post(env, { planFirst: false, participants: ['a'] }).questId;
  const items = Array.from({ length: 20 }, (_, i) => ({ key: 'k' + i, title: 't', assignee: 'a' }));
  const r = plan(env, id, items);
  assert.deepEqual(r.budgetLeft, { assign: 30, plan: 2, turns: 60 });
  assert.deepEqual(env.store.publicQuest(q(env, id)).budgetLeft, r.budgetLeft);
  assert.equal(env.store.publicQuest(q(env, id)).budget.limits.assign, 30);
});
test('AC18-08·D-Z25 배정 예산: 상한에 닿아도 그대로, 넘는 시도는 거부 + budgetBlock → blocked(budget)', () => {
  const env = setup();
  const id = post(env, { planFirst: false, participants: ['a'] }).questId;
  plan(env, id, Array.from({ length: 20 }, (_, i) => ({ key: 'k' + i, title: 't', assignee: 'a' })));
  q(env, id).budget.assign.used = 29;
  assert.equal(assign(env, id, 'k0').ok, true);
  assert.equal(q(env, id).status, 'in_progress'); // 30/30 닿기만 함
  const over = assign(env, id, 'k1');
  assert.equal(over.ok, false); assert.equal(ec(over), 'budgetAssign');
  env.store.budgetBlock(id, 'assign'); // dev3 board-api가 거부 때 부른다
  assert.equal(q(env, id).blockedReason, 'budget');
  assert.equal(bi(env, id).kind, 'assign');
  assert.equal(bi(env, id).used.assign, 30); assert.equal(bi(env, id).limits.assign, 30);
  cmd(env, 'continueBudget', id);
  assert.equal(q(env, id).status, 'in_progress'); // 상한 45로 늘어 재판정에 안 걸림
  assert.equal(assign(env, id, 'k1').ok, true);
});
test('AC18-10·11 continueBudget: extensions+1, 선형 +50%, 횟수 제한 없음, budget.continued(human)', () => {
  const env = setup();
  const id = running(env);
  const limits = [];
  for (let n = 0; n < 5; n++) {
    while (q(env, id).status !== 'blocked') env.store.countTurn('R', { [id]: 'system' });
    limits.push(bi(env, id).limits.turns);
    const r = cmd(env, 'continueBudget', id);
    assert.deepEqual(types(r), ['budget.continued:human']);
    assert.equal(q(env, id).status, 'in_progress');
  }
  assert.deepEqual(limits, [40, 60, 80, 100, 120]);
});
test('AC18-12 reopen → 새 budget(round+1, used 0, e 0)', () => {
  const env = setup();
  const id = running(env);
  q(env, id).budget.extensions = 2; q(env, id).budget.assign.used = 5;
  env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: 'm' } }, { rev: rev(env, id) });
  cmd(env, 'reopenQuest', id, { text: 'x' });
  assert.deepEqual(q(env, id).budget, { round: 2, planItemsMax: 0, extensions: 0, assign: { used: 0 }, plan: { used: 0 }, turns: { used: 0, human: 0 } });
});
test('AC18-13·14·15·16·19 countTurn: 퀘스트별 human/system, questId 없는 것은 무시, 상한이면 budget', () => {
  const env = setup();
  const A = running(env); const B = running(env);
  env.store.countTurn('R', { [A]: 'human' });
  assert.deepEqual(q(env, A).budget.turns, { used: 0, human: 1 });
  env.store.countTurn('R', { [A]: 'system', [B]: 'human' });
  assert.deepEqual(q(env, A).budget.turns, { used: 1, human: 1 }); assert.deepEqual(q(env, B).budget.turns, { used: 0, human: 1 });
  env.store.countTurn('R', {});
  assert.deepEqual(q(env, A).budget.turns, { used: 1, human: 1 });
  for (let i = 0; i < 39; i++) env.store.countTurn('R', { [A]: 'system' });
  assert.equal(q(env, A).blockedReason, 'budget');
});
test('AC18-humanTurn quest_plan이 사람 턴이면 plan.used 안 셈', () => {
  const env = setup();
  const id = post(env).questId;
  plan(env, id, ITEMS, true); assert.equal(q(env, id).budget.plan.used, 0);
  cmd(env, 'requestReplan', id, { text: 'x' });
  plan(env, id, ITEMS, false); assert.equal(q(env, id).budget.plan.used, 1);
});
test('AC18-20·21 abandon → 연쇄 depFailed + sub.cancelled(system), retrySub가 풀고 미배정으로', () => {
  const env = setup();
  const id = running(env);
  const r = env.store.cancelSub(id, null, { rev: rev(env, id), abandon: true, planKey: 'k1' });
  assert.equal(r.ok, true); assert.deepEqual(r.depFailed, ['k2', 'k3']);
  assert.deepEqual(r.events.map((e) => [e.type, e.origin, e.data!.reason]), [['sub.cancelled', 'system', 'depFailed'], ['sub.cancelled', 'system', 'depFailed']]);
  const p = env.store.publicQuest(q(env, id));
  assert.deepEqual(p.plan.items.map((x) => [x.abandoned, x.depFailed]), [[true, false], [false, true], [false, true]]);
  assert.equal(assign(env, id, 'k1').ok, false);
  const used = q(env, id).budget.plan.used;
  const rr = cmd(env, 'retrySub', id, { planKey: 'k1' });
  assert.equal(rr.ok, true);
  assert.deepEqual(env.store.publicQuest(q(env, id)).plan.items.map((x) => [x.abandoned, x.depFailed]), [[false, false], [false, false], [false, false]]);
  assert.equal(q(env, id).budget.plan.used, used);
  assert.equal(assign(env, id, 'k1').ok, true);
});
test('AC18-20b 일반 failed·removed는 뒤 항목을 그대로 둔다(depFailed 없음)', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  const r = env.store.subTerminal(s, { status: 'failed', failCode: 'x' });
  assert.deepEqual(types(r), ['sub.failed:system']);
  assert.ok(q(env, id).plan.items.every((x) => !x.depFailed));
  const s2 = assign(env, id, 'k1').subId;
  env.store.cancelSub(id, s2, { rev: rev(env, id) });
  assert.ok(q(env, id).plan.items.every((x) => !x.depFailed));
});
test('AC18-20c 지난 차수 abandon은 다음 차수에 남지 않음', () => {
  const env = setup();
  const id = running(env);
  env.store.cancelSub(id, null, { rev: rev(env, id), abandon: true, planKey: 'k1' });
  env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: 'm' } }, { rev: rev(env, id) });
  cmd(env, 'reopenQuest', id, { text: 'x' });
  assert.ok(q(env, id).plan.items.every((x) => !x.abandoned && !x.depFailed));
});

// ── AC19 참여자 ──
test('AC19-13 참여에서 빼기: 미시작 cancelled(removed)+dequeue, 진행 중은 그대로', () => {
  const env = setup();
  const id = post(env, { planFirst: false }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'b' }, { key: 'k2', title: '2', assignee: 'b' }]);
  const s1 = assign(env, id, 'k1').subId; const s2 = assign(env, id, 'k2').subId;
  env.store.markDispatched(s2);
  const r = cmd(env, 'setQuestParticipants', id, { remove: ['b'] });
  assert.deepEqual(fx(r, 'dequeue').map((e) => e.subId), [s1]);
  assert.deepEqual(q(env, id).subs.map((s) => [s.status, s.cancelReason]), [['cancelled', 'removed'], ['queued', null]]);
  assert.ok(types(r).includes('roster.changed:human'));
});
test('AC19-09·AC13e 이동한 동료: dropMember는 참여에서 빼고 미시작 sub cancelled(moved), 이동해 온 동료는 자동 참여 X', () => {
  const env = setup({ derive: deriveNoAdv });
  const id = post(env, { participants: ['a'] }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'a' }]); approve(env, id);
  assign(env, id, 'k1');
  const r = env.store.dropMember('a', 'R', 'moved');
  assert.deepEqual(q(env, id).participants, []);
  assert.equal(q(env, id).subs[0].cancelReason, 'moved');
  assert.ok(types(r).includes('sub.cancelled:system'));
  assert.equal(q(env, id).blockedReason, 'noAdventurer');
});

// ── AC20 말하기 ──
test('AC20-01·02·05·06·07 addQuestNote: 상태·차수·예산 불변, quest.note(human), done·cancelled 거부, failed·question은 받음', () => {
  const env = setup();
  const snap = (id: string) => { const x = q(env, id); return JSON.stringify([x.status, x.blockedReason, x.round, x.budget]); };
  const ids: Record<string, string> = {};
  ids.in_progress = running(env);
  const qq = running(env); env.store.boardUpdate(qq, { status: 'blocked', reason: 'question', question: '?' }, { rev: rev(env, qq) }); ids.question = qq;
  ids.planning = post(env).questId;
  ids.posted = post(env).questId;

  ids.failed = ids.in_progress; // 마지막에 failed로 바꿔 한 번 더
  for (const [name, id] of [...Object.entries(ids).filter(([k]) => k !== 'failed'), ['failed', ids.failed]]) {
    if (name === 'failed') env.store.boardUpdate(id, { status: 'failed' }, { rev: rev(env, id) });
    const before = snap(id); const tl = q(env, id).timeline.length;
    const r = env.store.command('addQuestNote', { questId: id, text: '참고로', requestId: 'n-' + name });
    assert.equal(r.ok, true, name); assert.deepEqual(types(r), ['quest.note:human'], name);
    assert.equal(snap(id), before, name); assert.equal(q(env, id).timeline.length, tl + 1, name);
  }
  cmd(env, 'cancelQuest', ids.posted);
  assert.equal(ek(env.store.command('addQuestNote', { questId: ids.posted, text: 'x', requestId: 'n-x' })), 'qb.quests.err.badState');
});
test('AC20-03 answerQuest만 question을 푼다', () => {
  const env = setup();
  const id = running(env);
  env.store.boardUpdate(id, { status: 'blocked', reason: 'question', question: '?' }, { rev: rev(env, id) });
  cmd(env, 'answerQuest', id, { text: 'A' });
  assert.equal(q(env, id).status, 'in_progress');
});

// ── REV (E22) ──
test('REV-01·02 옛 rev 거부, 같은 rev 재전송은 한 번만 처리', () => {
  const env = setup();
  const id = post(env).questId; plan(env, id);
  const r0 = rev(env, id);
  const r1 = env.store.command('approvePlan', { questId: id, rev: r0 });
  assert.equal(r1.ok, true);
  const r2 = env.store.command('approvePlan', { questId: id, rev: r0 });
  assert.equal(r2.ok, true); assert.equal(r2.duplicate, true); assert.deepEqual(r2.events, []); assert.deepEqual(r2.effects, []);
  const r3 = env.store.command('renameQuest', { questId: id, rev: r0, title: 'x' });
  assert.equal(r3.ok, false); assert.equal(ek(r3), 'qb.quests.err.staleRev');
  assert.equal(ec(env.store.applyPlan(id, ITEMS, { rev: r0 })), 'staleRev');
});

// ── 저장 (11.11) ──
test('AC5-12 저장: 디바운스 200ms, 종결·dispatched는 즉시, load로 되살림, 7일 지난 종결은 아카이브', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quests-'));
  try {
    const env = setup({ dataDir: dir });
    const file = join(dir, 'quests.json');
    const id = running(env);
    assert.equal(existsSync(file), false);
    env.tick(SAVE_DEBOUNCE_MS);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).quests.length, 1);
    const s = assign(env, id, 'k1').subId;
    env.store.markDispatched(s);
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).quests[0].subs[0].dispatchedAt);
    env.store.publicList(); env.store.publicQuest(q(env, id)); // 파생 조회는 쓰지 않는다
    cmd(env, 'cancelQuest', id);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).quests[0].status, 'cancelled');
    const env2 = setup({ dataDir: dir });
    env2.store.load();
    assert.equal(env2.store.get(id)!.status, 'cancelled');
    env2.advance(ARCHIVE_AFTER_MS + SAVE_DEBOUNCE_MS);
    assert.deepEqual(env2.store.archive(), [id]);
    assert.equal(env2.store.get(id), null);
    assert.equal(JSON.parse(readFileSync(join(dir, 'quests-archive.json'), 'utf8')).quests[0].id, id);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('손상된 quests.json은 .bad로 옮기고 빈 상태로 시작', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quests-'));
  try {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'quests.json'), '{broken');
    const env = setup({ dataDir: dir });
    env.store.load();
    assert.deepEqual(env.store.publicList(), []);
    assert.ok(existsSync(join(dir, 'quests.json.bad')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('subTerminal: 보고 → sub.completed, 다시 보고(taskRev+1) → sub.updated, 요약 4,000자', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  const r1 = env.store.subTerminal(s, { status: 'reported', summary: 'x'.repeat(5000), taskRev: 1 });
  assert.deepEqual(types(r1), ['sub.completed:system']);
  assert.equal(q(env, id).subs[0].summary!.length, 4000);
  const r2 = env.store.subTerminal(s, { status: 'reported', summary: 'y', taskRev: 2 });
  assert.deepEqual(types(r2), ['sub.updated:system']); assert.equal(r2.events[0].taskRev, 2);
  assert.deepEqual(env.store.subTerminal(s, { status: 'reported', taskRev: 2 }).events, []);
});

// ── PM 결정 D-Z22·Z23·Z24 ──
test('D-Z22 assign 담당이 계획과 다르면 계획 담당 갱신 + history, plan.edited 없음', () => {
  const env = setup();
  const id = running(env);
  const h = q(env, id).history.length;
  const r = env.store.createSub(id, { planKey: 'k1', agentId: 'b', text: 'x', rev: rev(env, id) });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(q(env, id).plan.items[0].assignee, 'b');
  assert.equal(q(env, id).subs[0].agentId, 'b');
  assert.equal(q(env, id).history.length, h + 1);
  assert.deepEqual(r.events, []);
  assert.equal(fx(r, 'enqueue')[0].agentId, 'b');
});
test('D-Z22 비참여 동료로는 담당이 바뀌지 않는다', () => {
  const env = setup();
  const id = post(env, { participants: ['a', 'b'] }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'a' }]); approve(env, id);
  const r = env.store.createSub(id, { planKey: 'k1', agentId: 'c', text: 'x', rev: rev(env, id) });
  assert.equal(r.ok, false);
  assert.equal(q(env, id).plan.items[0].assignee, 'a');
});
test('D-Z23 repeatedFailure blockedInfo.planKey (subId만 와도 채운다)', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId;
  env.store.block(id, 'repeatedFailure', { subId: s, count: 2 });
  assert.equal(bi(env, id).planKey, 'k1');
});
test('D-Z24 boardUpdate failed는 planning·in_progress·blocked에서만', () => {
  const env = setup();
  const id = running(env);
  env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: 'm' } }, { rev: rev(env, id) });
  const r = env.store.boardUpdate(id, { status: 'failed' }, { rev: rev(env, id) });
  assert.equal(r.ok, false); assert.equal(q(env, id).status, 'reviewing');
  const p = post(env).questId; // planning
  assert.equal(env.store.boardUpdate(p, { status: 'failed' }, { rev: rev(env, p) }).ok, true);
});
test('D-Z23 repeatedFailure 중 그 항목 assign은 거부(needsDecision), 다른 항목은 blocked라 대기', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  env.store.subTerminal(s, { status: 'failed', failCode: 'x' });
  env.store.block(id, 'repeatedFailure', { subId: s, count: 2 });
  const r = assign(env, id, 'k1');
  assert.equal(r.ok, false); assert.equal(ec(r), 'needsDecision');
  assert.equal(q(env, id).subs.length, 1);
});
test('D-U3 repeatedFailure blockedInfo: planKey만 와도 subId를 채운다', () => {
  const env = setup();
  const id = running(env);
  const s = assign(env, id, 'k1').subId;
  env.store.block(id, 'repeatedFailure', { planKey: 'k1' });
  assert.deepEqual(q(env, id).blockedInfo, { planKey: 'k1', subId: s });
});
test('D-U5 renameQuest는 done·cancelled에서도 된다', () => {
  const env = setup();
  const id = post(env).questId;
  cmd(env, 'cancelQuest', id);
  const r = cmd(env, 'renameQuest', id, { title: '새 이름' });
  assert.equal(r.ok, true); assert.equal(q(env, id).title, '새 이름');
});
test('AC5 다시 열려 도는 reported sub는 deriveSub 값(working)으로 보이고, null이면 저장값', () => {
  let reopened = false;
  const env = setup({ deriveSub: (s) => (s.status === 'reported' && reopened ? 'working' : null) });
  const id = running(env);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  env.store.subTerminal(s, { status: 'reported', taskRev: 1 });
  const st = () => env.store.publicQuest(q(env, id)).subs[0].status;
  assert.equal(st(), 'reported');
  reopened = true; assert.equal(st(), 'working');
  reopened = false; env.store.subTerminal(s, { status: 'failed', failCode: 'x' }); // reported는 failed로 안 바뀜(저장값 유지)
  assert.equal(st(), 'reported');
});

// ── qa2 반려 수정 + D-Z25·Z26·Z27·D-E1 ──
test('반려1 noAdventurer nonParticipants = 방 동료 − 참여자 (remove·dropMember·board)', () => {
  const env = setup({ rooms: { R: ['a', 'b'] } });
  const id = post(env, { participants: ['a'] }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'a' }]); approve(env, id);
  cmd(env, 'setQuestParticipants', id, { remove: ['a'] });
  assert.equal(q(env, id).blockedReason, 'noAdventurer');
  assert.deepEqual(bi(env, id).nonParticipants, ['a', 'b']);
  const id2 = post(env, { participants: ['a'] }).questId;
  plan(env, id2, [{ key: 'k1', title: '1', assignee: 'a' }]); approve(env, id2);
  env.rooms.R.splice(0, 1); // a가 방을 떠남
  env.store.dropMember('a', 'R', 'moved');
  assert.deepEqual(bi(env, id2).nonParticipants, ['b']);
  const id3 = post(env, { participants: ['b'] }).questId;
  plan(env, id3, [{ key: 'k1', title: '1', assignee: 'b' }]); approve(env, id3);
  env.store.boardUpdate(id3, { status: 'blocked', reason: 'noAdventurer', suggestJobs: ['개발자'], suggestParticipants: ['b'], info: { byBoard: true } }, { rev: rev(env, id3) });
  assert.deepEqual(bi(env, id3).nonParticipants, []);
  assert.equal(bi(env, id3).byBoard, true);
});
test('반려2 approvePlan 뒤 재판정: 계획 확인 중 참여자를 모두 빼고 승인 → noAdventurer', () => {
  const env = setup();
  const id = post(env).questId; plan(env, id);
  cmd(env, 'setQuestParticipants', id, { remove: ['a', 'b', 'c'] });
  assert.equal(q(env, id).blockedReason, 'planApproval'); // 이미 blocked라 사유 유지(D-Z7)
  approve(env, id);
  assert.equal(q(env, id).blockedReason, 'noAdventurer'); assert.equal(q(env, id).blockedFrom, 'in_progress');
  assert.deepEqual(bi(env, id).nonParticipants, ['a', 'b', 'c']);
});
test('D-Z20 approvePlan 뒤 턴 예산 소진이면 budget', () => {
  const env = setup();
  const id = post(env).questId; plan(env, id);
  for (let i = 0; i < 40; i++) env.store.countTurn('R', { [id]: 'system' }); // blocked 중이라 사유 유지
  assert.equal(q(env, id).blockedReason, 'planApproval');
  approve(env, id);
  assert.equal(q(env, id).blockedReason, 'budget'); assert.equal(bi(env, id).kind, 'turns');
});
test('D-Z25 계획 예산: budgetBlock(plan) → blocked(budget, kind plan)', () => {
  const env = setup();
  const id = post(env).questId;
  env.store.budgetBlock(id, 'plan');
  assert.equal(q(env, id).blockedReason, 'budget'); assert.equal(bi(env, id).kind, 'plan');
  assert.equal(env.store.budgetBlock(id, 'turns').ok, false);
});
test('D-Z26 retryQuest: 계획 자리가 없으면 일반 대기(holdsSlot 없음), 진행 슬롯이 꽉 차도 대기', () => {
  const env = setup();
  const F = running(env); env.store.boardUpdate(F, { status: 'failed' }, { rev: rev(env, F) });
  const P = post(env).questId; assert.equal(q(env, P).status, 'planning');
  cmd(env, 'retryQuest', F);
  assert.equal(q(env, F).status, 'posted'); assert.equal(env.store.publicQuest(q(env, F)).holdsSlot, false);
  plan(env, P);
  assert.equal(q(env, F).status, 'planning');
  // 진행 슬롯 3 꽉 참
  const env2 = setup();
  const G = running(env2); env2.store.boardUpdate(G, { status: 'failed' }, { rev: env2.store.get(G)!.rev });
  for (let i = 0; i < 3; i++) { const id = post(env2).questId; plan(env2, id); }
  cmd(env2, 'retryQuest', G);
  assert.equal(env2.store.get(G)!.status, 'posted'); assert.equal(env2.store.get(G)!.slotHeld, false);
});
test('D-Z27 plan.changed는 다음 quest_plan까지 누적, reported 항목 skipSub 거부', () => {
  const env = setup();
  const id = post(env, { participants: ['a', 'b'] }).questId;
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'a' }, { key: 'k2', title: '2', assignee: 'a' }]);
  cmd(env, 'editPlanItem', id, { key: 'k1', assignee: 'b' });
  cmd(env, 'editPlanItem', id, { key: 'k2', assignee: 'b' });
  assert.deepEqual([...q(env, id).plan.changed].sort(), ['k1', 'k2']);
  plan(env, id, [{ key: 'k1', title: '1', assignee: 'b' }, { key: 'k2', title: '2', assignee: 'b' }]);
  assert.deepEqual(q(env, id).plan.changed, []);
  approve(env, id);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  env.store.subTerminal(s, { status: 'reported', taskRev: 1 });
  assert.equal(ek(cmd(env, 'skipSub', id, { planKey: 'k1' })), 'qb.quests.err.badState');
});
test('D-E1 이벤트 data 필드', () => {
  const env = setup();
  const p = post(env, { title: '제목', text: '가'.repeat(400) });
  assert.deepEqual(p.events[0].data, { title: '제목', text: '가'.repeat(300) });
  const id = p.questId; plan(env, id);
  const ed = cmd(env, 'editPlanItem', id, { key: 'k3', assignee: 'a' });
  assert.deepEqual(ed.events[0].data, { key: 'k3', change: 'assignee', assignee: 'a' });
  approve(env, id);
  const s = assign(env, id, 'k1').subId; env.store.markDispatched(s);
  const c = env.store.subTerminal(s, { status: 'reported', summary: 'x'.repeat(500), files: ['a', 'b'], taskRev: 1 });
  assert.deepEqual(c.events[0].data, { planKey: 'k1', round: 1, agentId: 'a', summary: 'x'.repeat(300), files: 2 });
  const s2 = assign(env, id, 'k2').subId; env.store.markDispatched(s2);
  const f = env.store.subTerminal(s2, { status: 'failed', failCode: 'boom' });
  assert.deepEqual(f.events[0].data, { planKey: 'k2', round: 1, agentId: 'b', failCode: 'boom' });
  const r = cmd(env, 'setQuestParticipants', id, { add: [], remove: ['c'] });
  assert.deepEqual(r.events[0].data, { add: [], remove: ['c'] });
  const n = env.store.command('addQuestNote', { questId: id, text: '메모', requestId: 'de1' });
  assert.deepEqual(n.events[0].data, { text: '메모' });
});

// ── D-C7 · AC12-7 ──
test('AC3-09·D-C7 게시판이 down이면 posted로 대기, 다시 출근해 promote하면 planning', () => {
  const env = setup();
  env.board.ready = false;
  const r = post(env);
  assert.equal(q(env, r.questId).status, 'posted');
  assert.deepEqual(types(r), ['quest.posted:system']); // 이벤트는 outbox에 남는다
  assert.equal(env.store.publicQuest(q(env, r.questId)).queuePos, 1);
  env.store.promote('R'); // 아직 down
  assert.equal(q(env, r.questId).status, 'posted');
  env.board.ready = true;
  const p = env.store.promote('R');
  assert.equal(q(env, r.questId).status, 'planning');
  assert.deepEqual(types(p), ['quest.promoted:system']);
});
test('AC12-7 suggestParticipants: 같은 방 비참여 동료는 남고, 참여자·다른 방·없는 id는 빠진다', () => {
  const env = setup();
  const id = post(env, { participants: ['a'] }).questId;
  env.store.boardUpdate(id, { suggestParticipants: ['b', 'c', 'a', 'x', 'nobody', 'b'] }, { rev: rev(env, id) });
  assert.deepEqual(q(env, id).suggestParticipants, ['b', 'c']);
  assert.deepEqual(env.store.publicQuest(q(env, id)).suggestParticipants, ['b', 'c']);
});
test('world가 없으면 경고 로그를 한 번 남긴다', () => {
  const logs: string[] = [];
  createQuestStore({ log: (s) => logs.push(s) });
  assert.equal(logs.length, 1); assert.match(logs[0], /roomMembers/);
});

// ── D-S1 저장 파일 정규화 ──
test('D-S1 필드가 빠진 quests.json도 시작이 죽지 않고 기본값으로 채운다, 읽을 수 없는 항목은 버리고 로그', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'quests-'));
  try {
    writeFileSync(join(dir, 'quests.json'), JSON.stringify({
      quests: [
        { id: 'q_min', roomId: 'R', status: 'in_progress' }, // budget·plan·subs·timeline 전부 없음
        { id: 'q_part', roomId: 'R', status: 'blocked', budget: { assign: {} }, plan: { items: [{ key: 'k1', title: 't' }, { title: '키 없음' }, null] },
          subs: [{ id: 's1', planKey: 'k1', status: 'weird' }, { planKey: '아이디 없음' }, 7], timeline: 'x', participants: ['a', 3] },
        null, 42, 'str', { roomId: 'R', status: 'posted' }, { id: 'q_bad', roomId: 'R', status: 'nope' }, { id: 'q_noroom', status: 'posted' },
      ],
      outbox: { R: [{ type: 'quest.note', id: 'e1' }, null, 'x'], R2: 'not-array' },
      receipts: [{ key: 'k', ack: { ok: true } }, null, { key: 1 }],
    }));
    writeFileSync(join(dir, 'quests-archive.json'), JSON.stringify({ quests: [null, 5, { id: 'old', roomId: 'R' }] }));
    const logs: string[] = [];
    const store = createQuestStore({ dataDir: dir, now: () => 1, log: (m) => logs.push(m),
      world: { roomExists: () => true, roomMembers: () => ['a'], agent: () => null } });
    store.load();
    assert.deepEqual(store.publicList().map((x) => x!.id).sort(), ['q_min', 'q_part']);
    assert.equal(logs.filter((m) => m.includes('버렸습니다')).length, 6);
    const min = store.get('q_min')!;
    assert.deepEqual(min.budget, { round: 1, planItemsMax: 0, extensions: 0, assign: { used: 0 }, plan: { used: 0 }, turns: { used: 0, human: 0 } });
    assert.deepEqual(min.plan, { items: [], approved: false, rev: 0, changed: [] });
    assert.deepEqual([min.subs, min.timeline, min.participants], [[], [], []]);
    const part = store.get('q_part')!;
    assert.deepEqual(part.plan.items.map((x) => x.key), ['k1']);
    assert.deepEqual(part.subs.map((x) => [x.id, x.status, x.failCode]), [['s1', 'failed', 'lost']]);
    assert.deepEqual(part.participants, ['a']);
    assert.equal(part.blockedReason, 'question'); // 사유 없는 blocked → 사람이 보게
    assert.deepEqual(store.outboxOf('R').map((e) => e.id), ['e1']);
    assert.deepEqual(store.outboxOf('R2'), []);
    // 정규화 뒤 명령·전이·영구 삭제(손상 아카이브 포함)가 동작한다
    assert.equal(store.command('addQuestNote', { questId: 'q_min', text: '메모', requestId: 'm' }).ok, true);
    assert.equal(store.countTurn('R', { q_min: 'system' }).ok, true);
    assert.equal(store.get('q_min')!.budget.turns.used, 1);
    assert.deepEqual(store.purgeRoom('R').sort(), ['q_min', 'q_part']);
    // D-S2: 버린 원본 6개가 quests.dropped.json에 보존되고, 다시 load하면 덧붙는다
    const dropped = JSON.parse(readFileSync(join(dir, 'quests.dropped.json'), 'utf8')).dropped;
    assert.equal(dropped.length, 6);
    assert.deepEqual(dropped.map((x: { raw: unknown }) => x.raw).slice(0, 4), [null, 42, 'str', { roomId: 'R', status: 'posted' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('D-S1 quests.json이 JSON이지만 모양이 다르면(배열·quests 없음) 빈 상태', async () => {
  const { writeFileSync } = await import('node:fs');
  for (const body of ['[]', '{}', '{"quests":"x"}', 'null']) {
    const dir = mkdtempSync(join(tmpdir(), 'quests-'));
    try {
      writeFileSync(join(dir, 'quests.json'), body);
      const store = createQuestStore({ dataDir: dir, log: () => {}, world: { roomMembers: () => [] } });
      store.load();
      assert.deepEqual(store.publicList(), [], body);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
test('D-S2 quests.dropped.json은 덧붙이고, 깨져 있으면 새로 시작한다', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'quests-'));
  try {
    const run = () => {
      writeFileSync(join(dir, 'quests.json'), JSON.stringify({ quests: [{ id: 'bad' }] }));
      createQuestStore({ dataDir: dir, log: () => {}, world: { roomMembers: () => [] } }).load();
      return JSON.parse(readFileSync(join(dir, 'quests.dropped.json'), 'utf8')).dropped.length;
    };
    assert.equal(run(), 1);
    assert.equal(run(), 2);
    writeFileSync(join(dir, 'quests.dropped.json'), '{broken');
    assert.equal(run(), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
