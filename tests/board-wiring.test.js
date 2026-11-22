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

// 11.5 / AC13c: 개인 의뢰도 PTY에 들어가기 전에 ESC·제어 문자가 지워진다. 개인 의뢰는 슬래시 명령이 그대로 간다(quest 아님)
test('writePrompt: 개인 의뢰의 ESC·C0·C1·DEL은 지우고 \\r은 \\n으로, 줄 머리 /는 그대로 (AC13c)', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id, run } = await h.hire({ name: '붙여넣기' });
    await h.postHook(id, { hook_event_name: 'SessionStart', source: 'startup', session_id: h.agent(id).sessionId });
    const before = (await h.fakeInput(run)).length;
    const text = 'A\x1b[31mB\x07C\x7fD\x9bE\r\nF\rG\n/help';
    const from = h.send({ type: 'order', id, text, requestId: 'sp1' });
    await h.wait((x) => x.type === 'orderAccepted' && x.requestId === 'sp1', from);
    const buf = await h.waitInput(run, (b, s) => s.includes('\x1b[201~'), { from: before });
    const s = buf.toString('utf8');
    const pasted = s.slice(s.indexOf('\x1b[200~') + 6, s.indexOf('\x1b[201~'));
    assert.equal(pasted, 'A[31mBCDE\nF\nG\n/help');
  } finally { await h.close(); }
});
