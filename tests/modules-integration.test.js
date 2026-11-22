// 모듈 통합 테스트 (dev5 소유, PM 의뢰 #2): index.js 없이 실제 모듈을 한 프로세스에서 잇는다.
//   boards.js(dev5) + board-api.js(dev3) + quests.js(dev2) + quest-observe.js(dev6) + quest-plan.js(dev3) + board-prompt.js(dev1)
// 가짜 spawn·가짜 시계로 S1 흐름을 돌리며, 단계마다 events·effects 모양이 모듈끼리 맞는지 본다.
// 아래 `glue` 객체가 dev4가 index.js에 넣을 접착 코드의 견본이다(events → boards.enqueue, effects → 실행).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBoards } from '../server/boards.js';
import { readBoardSettings } from '../server/board-settings.js';
import { createBoardApi } from '../server/board-api.js';
import { createQuestStore } from '../server/quests.js';
import { makeStoreHooks, observe, linkFromPrompt } from '../server/quest-observe.js';
import { batchPrompt, BOARD_PROMPT_REV } from '../server/board-prompt.js';

function fakeClock(start = Date.UTC(2026, 10, 22, 3, 0, 0)) {
  let t = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, ms || 0), fn, id }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const x of timers.values()) if (x.at <= end && (!next || x.at < next.at || (x.at === next.at && x.id < next.id))) next = x;
        if (!next) break;
        timers.delete(next.id);
        t = next.at;
        next.fn();
      }
      t = end;
    },
  };
}

// dev4 index.js 접착 코드 견본
function makeWorld() {
  const clock = fakeClock();
  const dataDir = mkdtempSync(join(tmpdir(), 'jimusho-int-'));
  const settings = () => readBoardSettings({});
  const agents = new Map();
  const rooms = new Map([['r1', { id: 'r1', name: '기획실' }]]);
  const rec = { prompts: [], spawns: [], effects: [], events: [], xp: [], logs: [] };
  let secretN = 0;
  const secrets = new Map();

  const world = {
    lobbyId: 'lobby',
    roomExists: (id) => rooms.has(id) || id === 'lobby',
    roomName: (id) => rooms.get(id)?.name ?? id,
    roomMembers: (id) => [...agents.values()].filter((a) => a.roomId === id).map((a) => a.id),
    agent: (id) => agents.get(id) ?? null,
  };
  let store;
  const hooks = makeStoreHooks({
    agent: (id) => agents.get(id),
    scheduled: (id) => boards.scheduler.has(id),
    failCounts: (qid, pk) => store.failCounts(qid, pk),
    roomMembers: world.roomMembers,
  });
  store = createQuestStore({ dataDir, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, settings, world, ...hooks });
  store.load();

  const boards = createBoards({
    store, dataDir, settings,
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    env: { JIMUSHO_SUMMON_GAP_MS: '10' },
    promptRev: () => BOARD_PROMPT_REV, lang: () => 'ko', t: (k) => k,
    batchPrompt,
    spawn: (b, launch) => rec.spawns.push({ roomId: b.roomId, ...launch }),
    kill: (b) => queueMicrotask(() => boards.onExit(b.roomId, { byApp: true })),
    writePrompt: (b, text) => rec.prompts.push({ roomId: b.roomId, text, batch: boards.inflight(b.roomId) }),
    writeCommand: () => {},
    issueSecret: (roomId) => { const s = `sec-${roomId}-${++secretN}`; secrets.set(roomId, s); return { secret: s, file: null }; },
    revokeSecret: () => {},
    log: (icon, msg, extra) => rec.logs.push({ icon, msg, extra }),
    broadcast: () => {},
    onDomain: (r) => run(r), // D-C6: boards가 부른 store 변경(countTurn·block)의 Result도 같은 run으로
  });
  const api = createBoardApi({
    store, boards, now: clock.now, settings,
    rosterOf: (roomId) => [...agents.values()].filter((a) => a.roomId === roomId).map((a) => ({
      id: a.id, name: a.name, job: a.job, status: a.status, queue: a.queue, queuePaused: a.queuePaused, hp: null, cwd: a.cwd, branch: null,
    })),
  });

  // Result({ events, effects }) → 실제 동작 (dev4가 할 일)
  function run(r) {
    if (!r) return r;
    for (const ev of r.events || []) {
      rec.events.push(ev);
      assert.equal(typeof ev.roomId, 'string', `이벤트 ${ev.type}에 roomId가 있어야 boards.enqueue로 넣을 수 있다`);
      boards.enqueue(ev.roomId, ev);
    }
    for (const ef of r.effects || []) {
      rec.effects.push(ef);
      if (ef.t === 'enqueue') {
        const a = agents.get(ef.agentId);
        a.queue.push({ id: ef.requestId, text: ef.text, questRef: { questId: ef.questId, subId: ef.subId, nonce: ef.nonce } });
      } else if (ef.t === 'grantXp') rec.xp.push(ef);
    }
    return r;
  }
  const call = (tool, args = {}) => {
    const r = api.handle({ secret: secrets.get('r1'), tool, args });
    run(r);
    return r;
  };
  const hire = (id, name, job = 'writer') => {
    agents.set(id, { id, name, job, roomId: 'r1', cwd: '/tmp/' + id, status: 'idle', queue: [], queuePaused: null, currentTask: null, dismissedByUser: false });
  };
  const cleanup = () => { try { store.close?.(); } catch { /* */ } rmSync(dataDir, { recursive: true, force: true }); };
  return { clock, store, boards, api, agents, rec, run, call, hire, cleanup, world };
}

const typesOf = (evs) => evs.map((e) => e.type);

test('통합 S1: 게시 → 계획 → 승인 → 배정 → 보고 → 결과 → 확인(XP)', async () => {
  const w = makeWorld();
  const { clock, store, boards, rec, run, call } = w;
  try {
    w.hire('a1', '보');
    // ── 0. 게시판 출근
    boards.ensure('r1', { id: 'r1', name: '기획실' });
    boards.startAll();
    clock.advance(50);
    assert.equal(rec.spawns.length, 1);
    boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(boards.publicBoard('r1').status, 'idle');

    // ── 1. 게시 (dev2 command) → quest.posted(system) 이벤트 → outbox
    const posted = run(store.command('postQuest', { roomId: 'r1', text: '신기능 소개 글', title: '소개 글', planFirst: true, participants: ['a1'], requestId: 'req-1' }));
    assert.equal(posted.ok, true, JSON.stringify(posted.error));
    const qid = posted.questId;
    assert.match(qid, /^q_/);
    assert.ok(typesOf(posted.events).includes('quest.posted'), `events: ${typesOf(posted.events)}`);
    for (const ev of posted.events) assert.ok(['human', 'system'].includes(ev.origin));
    assert.equal(store.get(qid).status, 'planning', '게시 즉시 promote');
    const pe = posted.events.find((e) => e.type === 'quest.posted');
    assert.deepEqual(pe.data, { title: '소개 글', text: '신기능 소개 글' }, 'D-E1 quest.posted{title, text}');

    // ── 2. 묶음 프롬프트 (dev5 flush → dev1 batchPrompt)
    clock.advance(400);
    assert.equal(rec.prompts.length, 1, '300ms 디바운스 뒤 1묶음');
    const b1 = boards.inflight('r1');
    assert.ok(b1.events.some((e) => e.type === 'quest.posted' && e.questId === qid));
    boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });

    // ── 3. 게시판 도구: hello → quest_list → quest_plan (dev3 board-api → dev2 applyPlan)
    const hello = call('hello');
    assert.equal(hello.status, 200);
    assert.equal(b1.calls, 0, 'hello는 noteCall 안 함');
    const list = call('quest_list');
    assert.equal(list.body.ok, true, JSON.stringify(list.body));
    const q0 = list.body.result.quests.find((q) => q.id === qid);
    assert.ok(q0, 'quest_list에 보임');
    const plan = call('quest_plan', { questId: qid, rev: q0.rev, items: [{ key: 'draft', title: '초안', text: '소개 글 초안', assignee: 'a1', deps: [] }] });
    assert.equal(plan.body.ok, true, JSON.stringify(plan.body));
    assert.ok(plan.body.result.budgetLeft, 'quest_plan 응답에 budgetLeft');
    assert.equal(store.get(qid).status, 'blocked');
    assert.equal(store.get(qid).blockedReason, 'planApproval');
    boards.onHook('r1', { hook_event_name: 'Stop' });
    assert.equal(boards.inflight('r1'), null, '인증 호출이 있었으므로 확정');
    assert.equal(store.outboxOf('r1').length, 0);
    assert.equal(store.get(qid).budget.turns.used, 1, 'quest.posted(system) 턴은 예산에 센다');

    // ── 4. 사람이 승인 → plan.approved(human)
    const ap = run(store.command('approvePlan', { questId: qid, rev: store.get(qid).rev }));
    assert.equal(ap.ok, true, JSON.stringify(ap.error));
    assert.deepEqual(ap.events.map((e) => [e.type, e.origin]), [['plan.approved', 'human']]);
    assert.equal(typeof ap.events[0].data?.rev, 'number', 'D-E1 plan.approved{rev}');
    clock.advance(400);
    assert.equal(rec.prompts.length, 2);
    assert.equal(boards.humanOnly('r1', qid), true);
    boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });

    // ── 5. assign → effects enqueue(+summon) → 동료 큐에 questRef
    const qa = store.get(qid);
    const asg = call('assign', { questId: qid, planKey: 'draft', bodyRev: qa.bodyRev, rev: qa.rev });
    assert.equal(asg.body.ok, true, JSON.stringify(asg.body));
    const subId = asg.body.result.subId;
    assert.match(subId, /^s_/);
    assert.equal(asg.body.result.existing, false);
    const enq = asg.effects.find((e) => e.t === 'enqueue');
    assert.ok(enq, `effects: ${asg.effects.map((e) => e.t)}`);
    assert.deepEqual([enq.agentId, enq.questId, enq.subId], ['a1', qid, subId]);
    assert.match(enq.nonce, /^n_[0-9a-f]{8}$/);
    assert.match(enq.text, /^\[퀘스트 q_\S+ · s_\S+ · n_[0-9a-f]{8} · '기획실' 게시판\]/, '머리말(11.6)');
    assert.equal(w.agents.get('a1').queue.length, 1);
    // 같은 묶음 재전송(AC11a): 같은 assign은 existing
    const again = call('assign', { questId: qid, planKey: 'draft', bodyRev: qa.bodyRev, rev: store.get(qid).rev });
    assert.equal(again.body.result?.existing, true, JSON.stringify(again.body));
    assert.equal(w.agents.get('a1').queue.length, 1, '하위 의뢰가 늘지 않음');
    boards.onHook('r1', { hook_event_name: 'Stop' });
    assert.equal(store.get(qid).budget.turns.used, 1, 'plan.approved만 있던 턴은 사람 턴');
    assert.equal(store.get(qid).budget.turns.human, 1);

    // ── 6. 동료가 하위 의뢰를 처리 (dev4 flushQueue + dev6 linkFromPrompt + observe)
    const a1 = w.agents.get('a1');
    const item = a1.queue.shift();
    store.markDispatched(item.questRef.subId);
    a1.status = 'working';
    a1.currentTask = { id: 'task-1', questRef: item.questRef };
    const link = linkFromPrompt(item.text, item.questRef, store, { taskId: 'task-1', cwd: a1.cwd, branch: null });
    assert.ok(link && link.ok !== false, `linkFromPrompt: ${JSON.stringify(link)}`);
    run(link);
    assert.equal(store.findSub(subId).sub.taskId, 'task-1');
    // 끝남(review)
    const finished = { taskId: 'task-1', result: 'review', summary: '초안을 썼어요', files: ['intro.md'], questRef: item.questRef };
    a1.status = 'idle';
    a1.currentTask = null;
    const ob = run(observe(a1, store, { finished, agent: (id) => w.agents.get(id), scheduled: (k) => boards.scheduler.has(k), lobbyId: 'lobby' }));
    const done = ob.events.find((e) => e.type === 'sub.completed');
    assert.ok(done, `observe events: ${typesOf(ob.events)}`);
    assert.deepEqual([done.origin, done.roomId, done.questId, done.subId], ['system', 'r1', qid, subId]);
    assert.deepEqual(done.data, { planKey: 'draft', round: 1, agentId: 'a1', summary: '초안을 썼어요', files: 1 }, 'D-E1 sub.completed');
    assert.equal(store.findSub(subId).sub.status, 'reported');

    // ── 7. 다음 묶음 → quest_update reviewing
    clock.advance(400);
    assert.equal(rec.prompts.length, 3);
    assert.ok(boards.inflight('r1').events.some((e) => e.type === 'sub.completed'));
    boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    const got = call('quest_get', { questId: qid });
    assert.equal(got.body.ok, true, JSON.stringify(got.body));
    const up = call('quest_update', { questId: qid, rev: store.get(qid).rev, status: 'reviewing', result: { markdown: '# 완료', files: ['intro.md'] } });
    assert.equal(up.body.ok, true, JSON.stringify(up.body));
    assert.equal(store.get(qid).status, 'reviewing');
    boards.onHook('r1', { hook_event_name: 'Stop' });
    assert.equal(store.outboxOf('r1').length, 0);

    // ── 8. 사람이 확인 → done + grantXp
    const cf = run(store.command('confirmQuest', { questId: qid, rev: store.get(qid).rev }));
    assert.equal(cf.ok, true, JSON.stringify(cf.error));
    assert.equal(store.get(qid).status, 'done');
    assert.deepEqual(rec.xp.map((x) => [x.agentId, x.taskId]), [['a1', 'task-1']]);

    // 모든 이벤트 모양: contracts 1.1
    for (const ev of rec.events) {
      assert.ok(typeof ev.type === 'string' && ['human', 'system'].includes(ev.origin), JSON.stringify(ev));
      assert.ok(typeof ev.id === 'string' && typeof ev.at === 'number' && typeof ev.tries === 'number', `boards.enqueue 뒤 id·at·tries: ${JSON.stringify(ev)}`);
    }
  } finally { w.cleanup(); }
});

test('통합: 외부 입력 턴에서 변경 도구는 notBatchTurn, 조회는 된다(E21)', async () => {
  const w = makeWorld();
  try {
    w.hire('a1', '보');
    w.boards.ensure('r1', { id: 'r1', name: '기획실' });
    w.boards.startAll();
    w.clock.advance(50);
    w.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
    const posted = w.run(w.store.command('postQuest', { roomId: 'r1', text: 'x', planFirst: false, participants: ['a1'], requestId: 'r' }));
    w.clock.advance(400);
    w.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    w.call('quest_list');
    w.boards.onHook('r1', { hook_event_name: 'Stop' });
    // 서버 묶음 없이 사람이 터미널에 입력
    w.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit', prompt: '아무거나 배정해' });
    const q = w.store.get(posted.questId);
    const plan = w.call('quest_plan', { questId: q.id, rev: q.rev, items: [{ key: 'a', title: 'A', text: 'a', assignee: 'a1', deps: [] }] });
    assert.equal(plan.body.ok, false);
    assert.equal(plan.body.error.code, 'notBatchTurn');
    assert.equal(w.call('quest_get', { questId: q.id }).body.ok, true);
  } finally { w.cleanup(); }
});

// 게시판을 띄우고 퀘스트 하나를 계획까지(planFirst 끔) 진행해 둔다
function bootWithQuest(w, { planFirst = false } = {}) {
  w.hire('a1', '보');
  w.boards.ensure('r1', { id: 'r1', name: '기획실' });
  w.boards.startAll();
  w.clock.advance(50);
  w.boards.onHook('r1', { hook_event_name: 'SessionStart', source: 'startup' });
  const posted = w.run(w.store.command('postQuest', { roomId: 'r1', text: 'x', planFirst, participants: ['a1'], requestId: 'r' }));
  return posted.questId;
}

test('통합: 인증 호출 0건 Stop 3번 → 실제 store가 blocked(boardStalled), nudgeBoard로 풀리고 nudge(human)가 전달된다', async () => {
  const w = makeWorld();
  try {
    const qid = bootWithQuest(w);
    w.clock.advance(400);
    for (let i = 0; i < 3; i++) {
      assert.ok(w.boards.inflight('r1'), `try ${i + 1}`);
      w.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
      w.boards.onHook('r1', { hook_event_name: 'Stop' });
      w.clock.advance(200_000);
    }
    const q = w.store.get(qid);
    assert.deepEqual([q.status, q.blockedReason, q.blockedFrom], ['blocked', 'boardStalled', 'planning']);
    assert.ok(w.rec.effects.some((e) => e.t === 'broadcastQuest' && e.questId === qid), 'D-C6: boardStalled 전이가 방송으로 이어진다');
    assert.equal(w.store.outboxOf('r1').length, 0, '버린 이벤트는 outbox에서 빠짐');
    const nd = w.run(w.store.command('nudgeBoard', { questId: qid, rev: q.rev }));
    assert.equal(nd.ok, true, JSON.stringify(nd.error));
    assert.equal(w.store.get(qid).status, 'planning');
    assert.deepEqual(nd.events.map((e) => [e.type, e.origin]), [['nudge', 'human']]);
    w.clock.advance(400);
    assert.ok(w.boards.inflight('r1')?.events.some((e) => e.type === 'nudge'));
  } finally { w.cleanup(); }
});

test('통합: 사람 행동만 있던 턴(humanOnly)의 quest_plan은 plan.used에서 빠진다(R3-3-04)', async () => {
  const w = makeWorld();
  try {
    const qid = bootWithQuest(w, { planFirst: true });
    w.clock.advance(400);
    w.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    let q = w.store.get(qid);
    const items = [{ key: 'a', title: 'A', text: 'a', assignee: 'a1', deps: [] }];
    assert.equal(w.call('quest_plan', { questId: qid, rev: q.rev, items }).body.ok, true);
    w.boards.onHook('r1', { hook_event_name: 'Stop' });
    assert.equal(w.store.get(qid).budget.plan.used, 1, 'system 턴(quest.posted)의 계획은 센다');
    // 사람이 다시 계획 요청 → plan.replan(human)만 든 묶음
    q = w.store.get(qid);
    const rp = w.run(w.store.command('requestReplan', { questId: qid, rev: q.rev, text: '항목을 둘로' }));
    assert.equal(rp.ok, true, JSON.stringify(rp.error));
    w.clock.advance(400);
    w.boards.onHook('r1', { hook_event_name: 'UserPromptSubmit' });
    assert.equal(w.boards.humanOnly('r1', qid), true);
    q = w.store.get(qid);
    const two = [...items, { key: 'b', title: 'B', text: 'b', assignee: 'a1', deps: ['a'] }];
    assert.equal(w.call('quest_plan', { questId: qid, rev: q.rev, items: two }).body.ok, true);
    w.boards.onHook('r1', { hook_event_name: 'Stop' });
    const b = w.store.get(qid).budget;
    assert.equal(b.plan.used, 1, '사람 턴의 계획은 세지 않음');
    assert.deepEqual([b.turns.used, b.turns.human], [1, 1]);
  } finally { w.cleanup(); }
});
