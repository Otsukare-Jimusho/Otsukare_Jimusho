// AC10 · AC10b · AC10c · AC10d 퀘스트 취소 (qa2 통합 수락 테스트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, T, questServer, room, post, cmd, quest, questAfter, statusIs, plan, assign, ok, queueItem, peer, subPrompt } from './helpers/quest-flow.js';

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
    await p.prompt(await subPrompt(h, ann, r.subs[0].subId));
    await h.agentAfter(ann, (a) => a.status === 'working');
    h.send({ type: 'order', id: ann, text: '개인 의뢰 P', requestId: 'personal-p' });
    await h.agentAfter(ann, (a) => (a.queue ?? []).some((it) => it.text?.includes('개인 의뢰 P')));
    const from = h.messages.length;
    assert.equal((await cmd(h, 'cancelQuest', { questId: r.questId })).ok, true);
    await questAfter(h, r.questId, statusIs('cancelled'), from);
    await p.raw({ hook_event_name: 'Stop', is_interrupt: true });
    // 서버가 P를 붙여 넣는다(가짜 claude는 스스로 UserPromptSubmit을 보내지 않으므로 stdin으로 본다)
    const seen = (await h.fakeInput(ann)).length;
    await h.waitInput(ann, (_b, text) => text.includes('개인 의뢰 P'), { from: seen > 0 ? 0 : 0 });
    await p.prompt('개인 의뢰 P');
    const a = await h.agentAfter(ann, (x) => x.currentTask?.text?.includes('개인 의뢰 P'), from);
    assert.equal(a.queuePaused ?? false, false);
    // dev4 ①(P3-1에서 고침): 취소 Esc의 정리 타이머가 이어서 시작한 P를 1.2초 뒤 '중단'으로 끊으면 안 된다
    await new Promise((res) => setTimeout(res, 2000));
    assert.ok(h.agent(ann).currentTask?.text?.includes('개인 의뢰 P'), 'P가 정리 타이머에 끊기지 않음');
  } finally { await h.close(); }
});

test('AC10-01 미시작 하위 의뢰는 큐에서 사라지고 진행 중인 것만 중단된다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await running(h, ['Ann', 'Bo']);
    const [ann, bo] = r.ids;
    await peer(h, ann).prompt(await subPrompt(h, ann, r.subs[0].subId));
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
    await p.prompt(await subPrompt(h, ann, r.subs[0].subId));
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


// 지금 붙여 넣기 바이트 수 이후로 들어온 ESC(0x1b) 수. 붙여 넣기 표식(\x1b[200~ / \x1b[201~)의 ESC는 빼고 센다
async function escsSince(h, id, from) {
  const t = (await h.fakeInput(id)).subarray(from).toString('latin1');
  return (t.match(/\x1b/g) || []).length - (t.match(/\x1b\[20[01]~/g) || []).length;
}

test('AC10b-03 Esc가 늦게 와도(취소 Esc 전에 정상 Stop) 다음 개인 의뢰는 취소가 정리된 뒤에야 붙여 넣고, 끊기지 않는다', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await running(h);
    const ann = r.ids[0];
    const p = peer(h, ann);
    await p.prompt(await subPrompt(h, ann, r.subs[0].subId));
    await h.agentAfter(ann, (a) => a.status === 'working' && !!a.currentTask);
    h.send({ type: 'order', id: ann, text: '개인 의뢰 P', requestId: 'p-late' });
    await h.agentAfter(ann, (a) => (a.queue ?? []).some((it) => it.text?.includes('개인 의뢰 P')));
    const seen = (await h.fakeInput(ann)).length;
    assert.equal((await cmd(h, 'cancelQuest', { questId: r.questId })).ok, true);
    await h.waitInput(ann, () => true, { from: seen }); // 취소 Esc가 나갔다
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(!(await h.fakeInput(ann)).subarray(seen).toString('utf8').includes('개인 의뢰 P'), '취소가 정리되기 전에는 P를 붙여 넣지 않는다(Esc가 P에 닿지 않게)');
    await p.raw({ hook_event_name: 'Stop', last_assistant_message: '다 했어요' }); // Esc가 늦어 턴이 정상으로 끝남
    await h.waitInput(ann, (_b, t) => t.includes('개인 의뢰 P'), { from: seen });
    await p.prompt('개인 의뢰 P');
    await h.agentAfter(ann, (a) => a.currentTask?.text?.includes('개인 의뢰 P'));
    await new Promise((res) => setTimeout(res, 2000)); // Esc 정리 타이머(1.2초)가 P를 '중단'으로 끊지 않는다
    const a = h.agent(ann);
    assert.ok(a.currentTask?.text?.includes('개인 의뢰 P'), 'P가 끊기지 않음');
    assert.ok(!a.queuePaused, '대기열이 멈추지 않음');
    const q = quest(h, r.questId);
    assert.equal(q.subs[0].status, 'cancelled');
    assert.equal(q.subs[0].cancelReason, 'quest');
  } finally { await h.close(); }
});

test('AC10c-01·02 승인 대기 하위 의뢰 취소: Esc는 최대 2번, 하위 의뢰는 끝나고 다음 개인 의뢰가 일시정지 없이 시작', { ...T, skip: SKIP }, async () => {
  const h = await questServer();
  try {
    const r = await running(h);
    const ann = r.ids[0];
    const p = peer(h, ann);
    await p.prompt(await subPrompt(h, ann, r.subs[0].subId));
    h.send({ type: 'order', id: ann, text: '개인 의뢰 P', requestId: 'p-wait' });
    await h.agentAfter(ann, (a) => (a.queue ?? []).some((it) => it.text?.includes('개인 의뢰 P')));
    await p.raw({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
    await h.agentAfter(ann, (a) => a.status === 'waiting');
    const seen = (await h.fakeInput(ann)).length;
    assert.equal((await cmd(h, 'cancelQuest', { questId: r.questId })).ok, true);
    await h.waitInput(ann, () => true, { from: seen });
    // 거절 뒤에도 턴이 이어지면(진행 hook) 한 번 더, 그 뒤로는 더 보내지 않는다
    for (let i = 0; i < 3; i++) { await p.tool('Bash', { command: 'ls' }); await new Promise((res) => setTimeout(res, 100)); }
    assert.equal(await escsSince(h, ann, seen), 2, '승인 대기 취소 Esc는 최대 2번');
    await p.raw({ hook_event_name: 'Stop', is_interrupt: true });
    await h.waitInput(ann, (_b, t) => t.includes('개인 의뢰 P'), { from: seen });
    await p.prompt('개인 의뢰 P');
    const a = await h.agentAfter(ann, (x) => x.currentTask?.text?.includes('개인 의뢰 P'));
    assert.ok(!a.queuePaused, '대기열이 멈추지 않음');
    await new Promise((res) => setTimeout(res, 1500));
    assert.ok(h.agent(ann).currentTask?.text?.includes('개인 의뢰 P'), '중단 신호가 P를 끊지 않음');
    assert.equal(quest(h, r.questId).subs[0].cancelReason, 'quest');
  } finally { await h.close(); }
});
