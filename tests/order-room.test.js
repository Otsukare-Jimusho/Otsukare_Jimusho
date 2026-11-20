// 방 단위 의뢰 orderRoom (업무 계획 6.1·6.2, 수용 시나리오 Q3)
//  - 받는 사람마다 requestId+':'+id로 멱등 → 같은 requestId 재전송은 큐를 늘리지 않는다
//  - 기본은 소속 전원(퇴근한 동료는 출근), onlineOnly면 출근 중인 동료만
//  - 로그는 방 한 줄(entry.roomId), roomOrderAccepted는 보낸 창에만
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';

async function makeRoom(h, name) {
  const from = h.send({ type: 'createRoom', name });
  return (await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.name === name && !r.deletedAt), from)).rooms.find((r) => r.name === name).id;
}
const accepted = (h, requestId, from) => h.wait((m) => m.type === 'roomOrderAccepted' && m.requestId === requestId, from);
const roomLogs = (h) => h.messages.filter((m) => m.type === 'log' && m.entry.text?.k === 'log.roomOrder');

test('방 의뢰: 소속 전원(퇴근한 동료 포함) 큐에 1개씩, 같은 requestId는 중복 없음, onlineOnly는 출근한 동료만', { timeout: 90000 }, async () => {
  const h = await startServer({});
  try {
    const roomId = await makeRoom(h, '블로그팀');
    const a1 = await h.hire({ name: '작가1', roomId });
    const a2 = await h.hire({ name: '작가2', roomId });
    const a3 = await h.hire({ name: '작가3', roomId, offline: true });
    const lobby = await h.hire({ name: '로비동료' });
    const members = [a1.id, a2.id, a3.id].sort();

    let from = h.send({ type: 'orderRoom', roomId, text: '이번 주 글감을 정리해 줘', requestId: 'room-r1' });
    let res = await accepted(h, 'room-r1', from);
    assert.equal(res.roomId, roomId);
    assert.deepEqual([...res.ids].sort(), members);
    // 퇴근했던 동료도 출근한다
    await h.agentAfter(a3.id, (a) => a.status !== 'offline', from, 10000);
    for (const id of members) assert.equal(h.agent(id).queue.length + (h.agent(id).currentTask ? 1 : 0), 1, `${id} 큐에 정확히 1개`);
    assert.equal(h.agent(lobby.id).queue.length, 0, '다른 방 동료는 받지 않는다');
    assert.equal(roomLogs(h).length, 1, '로그는 방 한 줄');
    const entry = roomLogs(h)[0].entry;
    assert.equal(entry.text.p.room, '블로그팀');
    assert.equal(entry.text.p.count, 3);
    assert.equal(entry.roomId, roomId, 'entry.roomId (log extra)');
    // 저장도 됐다
    const saved = await h.readData('agents.json');
    for (const id of members) assert.equal(saved.find((a) => a.id === id).queue.length, 1);

    // 같은 requestId 재전송: 같은 ids로 응답하지만 큐·로그는 그대로
    from = h.send({ type: 'orderRoom', roomId, text: '이번 주 글감을 정리해 줘', requestId: 'room-r1' });
    res = await accepted(h, 'room-r1', from);
    assert.deepEqual([...res.ids].sort(), members);
    for (const id of members) assert.equal((await h.readData('agents.json')).find((a) => a.id === id).queue.length, 1, `${id} 중복 없음`);
    assert.equal(roomLogs(h).length, 1);

    // onlineOnly: 퇴근한 동료는 빠지고 출근시키지 않는다
    await h.dismiss(a3.id);
    from = h.send({ type: 'orderRoom', roomId, text: '교정해 줘', requestId: 'room-r2', onlineOnly: true });
    res = await accepted(h, 'room-r2', from);
    assert.deepEqual([...res.ids].sort(), [a1.id, a2.id].sort());
    assert.equal(h.agent(a3.id).status, 'offline');
    const after = await h.readData('agents.json');
    assert.equal(after.find((a) => a.id === a1.id).queue.length, 2);
    assert.equal(after.find((a) => a.id === a3.id).queue.length, 1);
    assert.equal(roomLogs(h).at(-1).entry.text.p.count, 2);

    // 각 동료의 개별 receipt는 requestId+':'+id
    assert.ok(after.find((a) => a.id === a1.id).orderReceipts.some((r) => r.requestId === `room-r2:${a1.id}`));
  } finally {
    await h.close();
  }
});

test('방 의뢰: 없는 방·지운 방·빈 본문은 error, 빈 방은 ids []', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const err = async (msg) => {
      const from = h.send(msg);
      return h.wait((m) => m.type === 'error' && m.requestId === msg.requestId, from);
    };
    assert.equal((await err({ type: 'orderRoom', roomId: 'nope', text: 'x', requestId: 'e1' })).message.k, 'room.err.notFound');
    const roomId = await makeRoom(h, '빈방');
    assert.equal((await err({ type: 'orderRoom', roomId, text: '   ', requestId: 'e2' })).message.k, 'err.orderInvalid');
    let from = h.send({ type: 'orderRoom', roomId, text: '아무도 없나요', requestId: 'e3' });
    assert.deepEqual((await accepted(h, 'e3', from)).ids, []);
    assert.equal(roomLogs(h).length, 0, '받은 사람이 없으면 로그 없음');
    from = h.send({ type: 'deleteRoom', roomId });
    await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.id === roomId && r.deletedAt), from);
    assert.equal((await err({ type: 'orderRoom', roomId, text: 'x', requestId: 'e4' })).message.k, 'room.err.notFound');
  } finally {
    await h.close();
  }
});
