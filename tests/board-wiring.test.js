// index.js 게시판 연결 (기획서 11.1, 11.17) — dev4 소유
// W0: 기능 플래그와 snapshot.features, 모르는 id의 hook은 무시
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';

test('JIMUSHO_BOARDS가 없거나 0이면 snapshot.features.boards는 false', { timeout: 30000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_BOARDS: '0' } });
  try {
    const snap = await h.snapshot();
    assert.deepEqual(snap.features, { boards: false });
  } finally { await h.close(); }
});

test('JIMUSHO_BOARDS=1이면 snapshot.features.boards는 true', { timeout: 30000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_BOARDS: '1' } });
  try {
    const snap = await h.snapshot();
    assert.deepEqual(snap.features, { boards: true });
  } finally { await h.close(); }
});

test('동료도 게시판도 아닌 id의 hook은 204로 무시된다 (board: 접두사 포함)', { timeout: 30000 }, async () => {
  const h = await startServer({});
  try {
    for (const id of ['nobody', 'board:lobby']) {
      const r = await h.postHook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'x' });
      assert.equal(r.status, 204);
    }
    assert.equal(h.messages.filter((x) => x.type === 'agent' || x.type === 'board').length, 0);
  } finally { await h.close(); }
});

// 11.1 #14: dismiss는 dismissedByUser를 기록하고, 사용자 출근·의뢰·재개가 푼다. agents.json에는 true일 때만 키가 있다
test('dismissedByUser: 퇴근으로 기록, 출근·의뢰로 해제, 공개 필드 questOnly·dismissedByUser', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id } = await h.hire({ name: '퇴근테스트' });
    let a = h.agent(id);
    assert.equal(a.dismissedByUser, false);
    assert.equal(a.questOnly, false);
    assert.equal('dismissedByUser' in (await h.readData('agents.json')).find((x) => x.id === id), false, '기본은 키 없음(바이트 동일)');

    a = await h.dismiss(id);
    a = await h.agentAfter(id, (x) => x.status === 'offline' && x.dismissedByUser === true);
    assert.equal((await h.readData('agents.json')).find((x) => x.id === id).dismissedByUser, true);

    await h.summon(id);
    await h.agentAfter(id, (x) => x.dismissedByUser === false);
    assert.equal('dismissedByUser' in (await h.readData('agents.json')).find((x) => x.id === id), false, '출근으로 해제 → 키 제거');

    // 의뢰도 푼다
    await h.dismiss(id);
    await h.agentAfter(id, (x) => x.status === 'offline' && x.dismissedByUser === true);
    const from = h.send({ type: 'order', id, text: '일해 줘', requestId: 'r1' });
    await h.wait((x) => x.type === 'orderAccepted' && x.requestId === 'r1', from);
    await h.agentAfter(id, (x) => x.dismissedByUser === false, from);
    assert.equal('dismissedByUser' in (await h.readData('agents.json')).find((x) => x.id === id), false);
  } finally { await h.close(); }
});

test('고용 직후 퇴근 → dismissedByUser, 새 대화 출근으로 해제', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const a = await h.hire({ name: '오프라인', offline: true });
    assert.equal(a.dismissedByUser, true);
    const from = h.send({ type: 'newConversation', id: a.id });
    await h.agentAfter(a.id, (x) => x.dismissedByUser === false, from);
  } finally { await h.close(); }
});
