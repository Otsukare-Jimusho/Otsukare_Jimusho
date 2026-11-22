// AC10 · AC10b · AC10c · AC10d 퀘스트 취소 (qa2 통합 수락 테스트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, post, cmd, quest, questAfter, statusIs, plan, assign, ok, queueItem, peer } from './helpers/quest-flow.js';

async function running(h, members = ['Ann']) {
  const r = await room(h, '블로그팀', members);
  const a = await post(h, { roomId: r.roomId, participants: r.ids, planFirst: false });
  await questAfter(h, a.questId, statusIs('planning'));
  await plan(r.board, a.questId, members.map((_, i) => ({ key: `k${i + 1}`, title: `일 ${i + 1}`, text: `일 ${i + 1}`, assignee: r.ids[i], deps: [] })));
  const subs = [];
  for (let i = 0; i < members.length; i++) subs.push(ok(await assign(r.board, a.questId, `k${i + 1}`)));
  return { ...r, questId: a.questId, subs };
}

test('AC10b-01 큐 [하위 의뢰(진행 중), 개인 의뢰]에서 취소 → 개인 의뢰가 일시정지 없이 바로 시작', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await running(h);
    const ann = r.ids[0];
    const p = peer(h, ann);
    await p.prompt(queueItem(h, ann, r.subs[0].subId)?.text ?? h.agent(ann).currentTask?.text ?? '');
    await h.agentAfter(ann, (a) => a.status === 'working');
    h.send({ type: 'order', id: ann, text: '개인 의뢰 P', requestId: 'personal-p' });
    await h.agentAfter(ann, (a) => (a.queue ?? []).some((it) => it.text?.includes('개인 의뢰 P')));
    const from = h.messages.length;
    assert.equal((await cmd(h, 'cancelQuest', { questId: r.questId })).ok, true);
    await questAfter(h, r.questId, statusIs('cancelled'), from);
    await p.raw({ hook_event_name: 'Stop', is_interrupt: true });
    const a = await h.agentAfter(ann, (x) => x.currentTask?.text?.includes('개인 의뢰 P'), from);
    assert.equal(a.queuePaused ?? false, false);
  } finally { await h.close(); }
});

test('AC10-01 미시작 하위 의뢰는 큐에서 사라지고 진행 중인 것만 중단된다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await running(h, ['Ann', 'Bo']);
    const [ann, bo] = r.ids;
    await peer(h, ann).prompt(queueItem(h, ann, r.subs[0].subId)?.text ?? '');
    await h.agentAfter(ann, (a) => a.status === 'working');
    assert.equal((await cmd(h, 'cancelQuest', { questId: r.questId })).ok, true);
    const q = await questAfter(h, r.questId, statusIs('cancelled'));
    await h.agentAfter(bo, (a) => !(a.queue ?? []).some((it) => it.questRef?.questId === r.questId));
    assert.ok(q.subs.every((s) => s.status === 'cancelled' && s.cancelReason === 'quest'));
  } finally { await h.close(); }
});

test('AC10d-01 취소 직후 중단보다 Stop이 먼저 오면 보고·파일은 저장, sub는 cancelled(quest), outbox 0', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await running(h);
    const ann = r.ids[0];
    const p = peer(h, ann);
    await p.prompt(queueItem(h, ann, r.subs[0].subId)?.text ?? '');
    await h.agentAfter(ann, (a) => a.status === 'working');
    await cmd(h, 'cancelQuest', { questId: r.questId });
    await p.raw({ hook_event_name: 'Stop', last_assistant_message: '다 했어요' });
    const q = await questAfter(h, r.questId, (x) => x.subs[0]?.summary);
    assert.equal(q.subs[0].status, 'cancelled');
    assert.equal(q.subs[0].cancelReason, 'quest');
    const qs = await h.readData('quests.json');
    const outbox = JSON.stringify(qs?.outbox ?? qs?.outboxes ?? {});
    assert.ok(!outbox.includes(r.subs[0].subId), 'outbox에 이 sub 이벤트가 없어야 한다');
  } finally { await h.close(); }
});

test.todo('AC10-03·04 done·cancelled는 취소 거부, reviewing·failed·posted·blocked는 취소 (D-Z18)');
test.todo('AC10-05 방 삭제 → cancelled(roomDeleted), 미시작 sub는 cancelled(quest)+dequeue (D-Z14)');
test.todo('AC10b-03 Esc가 늦게 와 currentTask가 이미 개인 의뢰면 그 의뢰를 끊지 않는다');
test.todo('AC10c-01·02 승인 대기 하위 의뢰 취소: Esc(거절) 최대 2회, 다음 개인 의뢰는 일시정지 없이 시작');
