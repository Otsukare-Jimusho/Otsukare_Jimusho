// dev7 화면 ↔ dev2 저장소 계약 테스트: 실제 store.publicQuest 모양으로 그리고, 화면이 만드는 WS 메시지를 실제 store.command에 넣어 본다
import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuestStore } from '../server/quests.js';
import { questViewModel, questViewHTML, cardActions, actionMessages, renameMessage, timelineLine, planRows, planGroups } from '../public/quest-ui.js';
import type { PlanGroup, QAgent, Quest, WsMsg } from '../public/quest-ui.js';
import { t as i18nT } from '../public/i18n.js';
import type { Vars } from '../public/quest-ui.js';

const tKo = (k: string, p?: Vars) => i18nT(k, p, 'ko'), tEn = (k: string, p?: Vars) => i18nT(k, p, 'en');

function setup(rooms: Record<string, string[]> = { R: ['ann', 'bo', 'cy'] }) {
  let now = 2_000_000;
  const agents: Record<string, QAgent> = {};
  for (const ids of Object.values(rooms)) for (const id of ids) agents[id] = { id, name: id[0]!.toUpperCase() + id.slice(1), job: 'dev', status: 'idle', queuePaused: false, dismissedByUser: false, roomId: 'R', queue: [] };
  const store = createQuestStore({
    dataDir: null, now: () => now, setTimeout: () => ({}), clearTimeout: () => {}, settings: () => ({}),
    world: { lobbyId: 'lobby', roomExists: (id: string) => id in rooms, roomName: (id: string) => id, roomMembers: (id: string) => rooms[id] || [], agent: (id: string) => agents[id] || null },
  });
  const state = () => ({ features: { boards: true }, connected: true, rooms: [{ id: 'R', name: '블로그팀' }], agents: new Map(Object.entries(agents)),
    boards: [{ roomId: 'R', status: 'idle', model: 'opus', turnsToday: 3, hp: 90 }], quests: store.publicList() as Quest[] });
  return { store, agents, state, tick: (ms = 1000) => { now += ms; } };
}

type Env = ReturnType<typeof setup>;
// 화면이 만든 메시지를 서버에 그대로 넣는다 (type은 command 첫 인자로)
function run(env: Env, msgs: WsMsg[]) {
  assert.ok(msgs.length, '보낼 메시지가 없다');
  return msgs.map(({ type, ...msg }) => { const r = env.store.command(type, msg); assert.equal(r.ok, true, `${type}: ${JSON.stringify(r.error)}`); return r as typeof r & { questId: string }; }); // ok면 command가 questId를 싣는다
}
const pub = (env: Env, id: string): Quest => env.store.publicQuest(env.store.get(id)) as Quest; // publicList()와 같은 캐스트
const act = (q: Quest, id: string, ctx = {}) => { const a = cardActions(q, { hasText: true, members: [], ...ctx }).find((x) => x.id === id); assert.ok(a, `버튼 ${id} 없음 (${q.status}/${q.blockedReason})`); return a; };

// 모든 상태에서: 그려지고, 번역 안 된 키가 없고, 타임라인이 kind 이름 그대로(raw) 나오지 않는다
function checkRender(env: Env, label: string) {
  const st = env.state();
  for (const t of [tKo, tEn]) {
    const ids = st.quests.map((q) => q.id);
    const html = questViewHTML(questViewModel(st, 'R', { ended: true, expanded: new Map(ids.map((id) => [id, true])), timeline: new Set(ids) }), t);
    assert.ok(!html.includes('qb.'), `${label}: 번역 안 된 키 ${html.match(/qb\.[\w.]+/)?.[0]}`);
    assert.ok(!/undefined|NaN|\[object Object\]/.test(html), `${label}: 값이 비었다 ${html.match(/.{40}(undefined|NaN|\[object Object\]).{20}/)?.[0]}`);
  }
  for (const q of st.quests) for (const e of q.timeline || []) assert.notEqual(timelineLine(e, { q, agents: [...st.agents.values()] })[0], 'qb.questUi.tl.raw', `${label}: 모르는 타임라인 ${JSON.stringify(e)}`);
}

const ITEMS = [
  { key: 'k1', title: '자기소개', text: '3줄', assignee: 'ann' },
  { key: 'k2', title: '자기소개', text: '3줄', assignee: 'bo' },
  { key: 'k3', title: '모아서 정리', text: '', assignee: 'cy', deps: ['k1', 'k2'] },
];

test('계약: 게시 → 계획 확인 → 승인 → 배정·보고 → 검토 → 완료, 화면 메시지를 저장소가 그대로 받는다', () => {
  const env = setup();
  // 게시: 화면이 보내는 postQuest 모양 그대로
  const [posted] = run(env, [{ type: 'postQuest', roomId: 'R', text: '팀 소개 글', title: '', planFirst: true, participants: ['ann', 'bo', 'cy'], requestId: 'qp_1' }]);
  const id = posted.questId;
  let q = pub(env, id);
  assert.equal(q.status, 'planning');
  assert.deepEqual(cardActions(q).map((a) => a.id), ['edit', 'cancel']);
  checkRender(env, 'planning');

  // 계획 저장 → blocked(planApproval)
  assert.equal(env.store.applyPlan(id, ITEMS, { rev: q.rev, humanTurn: false }).ok, true);
  q = pub(env, id);
  assert.equal(q.blockedReason, 'planApproval');
  const rows = planRows(q, { agents: Object.values(env.agents) });
  assert.deepEqual(rows.map((r) => [r.num, r.removable]), [['①', false], ['②', false], ['③', true]]); // D-Z16: 화면도 막는다
  assert.equal((planGroups(rows)[0] as Extract<PlanGroup, { kind: 'group' }>).count, 2); // A-2
  checkRender(env, 'planApproval');
  // 빼기를 막은 항목은 저장소도 거부한다 (화면과 같은 판단)
  assert.equal(env.store.command('editPlanItem', { questId: id, rev: q.rev, key: 'k1', remove: true }).ok, false);
  // 담당 바꾸기: 화면의 editPlanItem 모양
  run(env, [{ type: 'editPlanItem', questId: id, rev: pub(env, id).rev, key: 'k2', assignee: 'cy' }]);
  // 글 없는 다시 계획은 화면이 보내지 않는다(AC20)
  assert.deepEqual(actionMessages(pub(env, id), act(pub(env, id), 'replan'), { text: '' }), []);
  // 승인
  run(env, actionMessages(pub(env, id), act(pub(env, id), 'approve')));
  q = pub(env, id);
  assert.equal(q.status, 'in_progress');

  // 말하기: 상태·차수·예산 불변 (AC20)
  const before = { status: q.status, round: q.round, budget: JSON.stringify(q.budget) };
  run(env, actionMessages(q, { id: 'note', requestId: 'qn_1' }, { text: '다크 모드로' }));
  q = pub(env, id);
  assert.deepEqual({ status: q.status, round: q.round, budget: JSON.stringify(q.budget) }, before);

  // 배정·보고
  for (const [key, who] of [['k1', 'ann'], ['k2', 'cy']]) {
    const r = env.store.createSub(id, { planKey: key, agentId: who, text: `${key}`, rev: pub(env, id).rev }) as { ok: boolean; subId: string; error?: unknown };
    assert.equal(r.ok, true, JSON.stringify(r.error));
    env.store.markDispatched(r.subId);
    assert.equal(env.store.subTerminal(r.subId, { status: 'reported', summary: `${who} 완료`, files: [`${key}.md`] }).ok, true);
  }
  q = pub(env, id);
  assert.deepEqual(planRows(q).map((r) => r.waitDeps.join('')), ['', '', '']); // ①② 보고 → ③ 대기 풀림
  checkRender(env, 'in_progress');

  // 검토 대기 (게시판 quest_update)
  assert.equal(env.store.boardUpdate(id, { status: 'reviewing', result: { markdown: '## 결과', files: [{ subId: q.subs![0]!.id, path: 'k1.md' }] } }, { rev: q.rev }).ok, true);
  q = pub(env, id);
  assert.equal(q.status, 'reviewing');
  assert.deepEqual(cardActions(q, { hasText: true }).map((a) => a.id), ['confirm', 'reopen', 'cancel']);
  const html = questViewHTML(questViewModel(env.state(), 'R'), tKo);
  assert.match(html, /📄 최종 산출물/);
  assert.match(html, /quest-artifacts\/[^"]+sub=[^"]+path=k1\.md/);
  checkRender(env, 'reviewing');

  // 완료 → 제목 바꾸기(D-U5)
  run(env, actionMessages(q, act(q, 'confirm')));
  q = pub(env, id);
  assert.equal(q.status, 'done');
  assert.deepEqual(cardActions(q), []);
  run(env, [renameMessage(q, '팀 소개 완성본')]);
  assert.equal(pub(env, id).title, '팀 소개 완성본');
  checkRender(env, 'done');
});

test('계약: 결정 필요 사유별 주 버튼 메시지를 저장소가 받는다 (question·budget·repeatedFailure·boardStalled)', () => {
  const env = setup();
  const start = () => {
    const [r] = run(env, [{ type: 'postQuest', roomId: 'R', text: '일', planFirst: false, participants: ['ann', 'bo', 'cy'], requestId: `qp_${Math.random()}` }]);
    env.store.applyPlan(r.questId, [{ key: 'a', title: '할 일', assignee: 'ann' }], { rev: pub(env, r.questId).rev, humanTurn: false });
    return r.questId;
  };
  // question → 입력칸 = 답
  let id = start();
  env.store.block(id, 'question', { question: '몇 장?' });
  let q = pub(env, id);
  assert.equal(actionMessages(q, { id: 'note' }, { text: '4장' })[0].type, 'answerQuest');
  run(env, actionMessages(q, { id: 'note' }, { text: '4장' }));
  assert.notEqual(pub(env, id).status, 'blocked');
  // budget → 계속
  env.store.block(id, 'budget', {});
  q = pub(env, id);
  checkRender(env, 'budget');
  run(env, actionMessages(q, act(q, 'continueBudget')));
  assert.notEqual(pub(env, id).status, 'blocked');
  // repeatedFailure → 다시 맡기기 / 빼고 진행 (D-U3 subId)
  const r1 = env.store.createSub(id, { planKey: 'a', agentId: 'ann', text: 'a', rev: pub(env, id).rev }) as { ok: boolean; subId: string };
  env.store.markDispatched(r1.subId);
  env.store.subTerminal(r1.subId, { status: 'failed', failCode: 'error' });
  env.store.block(id, 'repeatedFailure', { planKey: 'a' });
  q = pub(env, id);
  assert.ok(q.blockedInfo?.subId, 'D-U3: 저장소가 subId를 채운다');
  checkRender(env, 'repeatedFailure');
  run(env, actionMessages(q, act(q, 'retrySub')));
  assert.notEqual(pub(env, id).status, 'blocked');
  env.store.block(id, 'repeatedFailure', { planKey: 'a' });
  q = pub(env, id);
  run(env, actionMessages(q, act(q, 'skipSub')));
  // boardStalled → 다시 알리기
  env.store.block(id, 'boardStalled', {});
  q = pub(env, id);
  run(env, actionMessages(q, act(q, 'nudge')));
  assert.notEqual(pub(env, id).status, 'blocked');
  checkRender(env, 'after-reasons');

  // failed → 다시 시도 / 취소 (D-Z18)
  id = start();
  assert.equal(env.store.boardUpdate(id, { status: 'failed', note: '포기' }, { rev: pub(env, id).rev }).ok, true);
  q = pub(env, id);
  assert.deepEqual(cardActions(q).map((a) => a.id), ['retryQuest', 'cancel']);
  checkRender(env, 'failed');
  run(env, actionMessages(q, act(q, 'retryQuest'), { text: '다시 해 줘' }));
  assert.equal(pub(env, id).round, 2);
  q = pub(env, id);
  run(env, actionMessages(q, act(q, 'cancel')));
  assert.equal(pub(env, id).status, 'cancelled');
  checkRender(env, 'cancelled');
});

test('계약: 참여자 메뉴·참여시키기·참여에서 빼기 메시지(setQuestParticipants)', () => {
  const env = setup({ R: ['ann', 'bo', 'cy', 'dan'] });
  const [r] = run(env, [{ type: 'postQuest', roomId: 'R', text: '일', planFirst: true, participants: ['ann', 'bo'], requestId: 'qp_p' }]);
  let q = pub(env, r.questId);
  run(env, [{ type: 'setQuestParticipants', questId: q.id, rev: q.rev, add: ['cy'], remove: ['bo'] }]);
  q = pub(env, r.questId);
  assert.deepEqual([...q.participants!].sort(), ['ann', 'cy']);
  run(env, actionMessages(q, { id: 'dropOffline', agentIds: ['cy'] }));
  run(env, actionMessages(pub(env, r.questId), { id: 'join', agentId: 'dan' }));
  assert.deepEqual([...pub(env, r.questId).participants!].sort(), ['ann', 'dan']);
  checkRender(env, 'participants');
});
