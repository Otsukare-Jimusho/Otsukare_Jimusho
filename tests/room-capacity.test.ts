// 방 하나에 동료는 최대 8명 (ROOM_AGENTS_MAX). 로비는 한도 없음. 고용·방 옮기기 모두 서버가 room.err.full로 막는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, sleep } from './helpers/server-harness.js';
import { roomFull, ROOM_AGENTS_MAX } from '../server/rooms.js';
import { roomIsFull, roomAgentsMaxOf, ROOM_AGENTS_MAX as UI_MAX } from '../public/room-ui.js';

type Msg = any; // WS로 오가는 메시지 (서버가 보낸 JSON)

type Agent = ReturnType<typeof seed>;
const seed = (id: string, roomId: string) => ({ id, name: id, job: { preset: 'developer' }, role: '', cwd: '.', sessionId: `s-${id}`, hasHistory: true, xp: 0, createdAt: 1, queue: [], roomId });
const roomList = [{ id: 'lobby', name: null, order: 0 }, { id: 'r_a', name: 'A', rules: '', rulesRev: 0, prevRules: null, order: 1 },
  { id: 'r_b', name: 'B', rules: '', rulesRev: 0, prevRules: null, order: 2 }, { id: 'r_gone', name: 'G', rules: '', rulesRev: 0, prevRules: null, order: 3, deletedAt: 1 }];

test('한도 값: 서버와 화면이 같은 8명', () => {
  assert.equal(ROOM_AGENTS_MAX, 8);
  assert.equal(UI_MAX, ROOM_AGENTS_MAX);
  assert.equal(roomAgentsMaxOf({ limits: { roomAgents: 5 } }), 5);
  assert.equal(roomAgentsMaxOf({}), 8);
});

test('roomFull / roomIsFull: 8명이면 가득, 로비는 한도 없음, 옮기는 본인은 안 센다, 지운 방 소속은 로비로 센다', () => {
  const store = { get: (id: string) => roomList.find((r) => r.id === id) };
  const eight = Array.from({ length: 8 }, (_, i) => seed(`a${i}`, 'r_a'));
  const lobby = Array.from({ length: 20 }, (_, i) => seed(`l${i}`, 'lobby'));
  const gone = Array.from({ length: 9 }, (_, i) => seed(`g${i}`, 'r_gone'));
  for (const [full, args] of [[roomFull, (id: string, list: Agent[], ex?: Agent) => [id, list, store, ex]], [roomIsFull, (id: string, list: Agent[], ex?: Agent) => [id, roomList, list, { except: ex }]]] as [(...a: any[]) => boolean, (id: string, list: Agent[], ex?: Agent) => unknown[]][]) { // 서버·화면 두 함수를 같은 표로
    assert.equal(full(...args('r_a', eight.slice(0, 7))), false, '7명');
    assert.equal(full(...args('r_a', eight)), true, '8명');
    assert.equal(full(...args('r_a', eight, eight[0])), false, '본인 제외');
    assert.equal(full(...args('lobby', lobby)), false, '로비');
    assert.equal(full(...args('r_b', [...eight, ...gone])), false, '지운 방 소속은 B가 아니다');
  }
});

test('서버: 가득 찬 방에 고용·이동하면 room.err.full, 로비·빈자리는 된다', { timeout: 60000 }, async () => {
  const agents = [...Array.from({ length: 8 }, (_, i) => seed(`a${i}`, 'r_a')), seed('x', 'lobby'), ...Array.from({ length: 9 }, (_, i) => seed(`l${i}`, 'lobby'))];
  const h = await startServer({ data: { 'agents.json': agents, 'rooms.json': { officeRules: null, rooms: roomList } } });
  try {
    const snap = await h.snapshot();
    assert.equal(snap.limits.roomAgents, 8, 'limits.roomAgents');
    const fail = async (msg: Msg) => {
      const from = h.send(msg);
      const e = await h.wait((m: Msg) => m.type === 'error', from);
      assert.equal(e.message.k, 'room.err.full', msg.type);
      assert.equal(e.message.p.max, 8);
    };
    // 이동: A(8명)로는 안 된다
    await fail({ type: 'moveAgent', id: 'x', roomId: 'r_a' });
    assert.equal((await h.agent('x')).roomId, 'lobby');
    // 고용: A로는 안 된다 (agent 메시지도 안 온다)
    let from = h.send({ type: 'hire', name: 'newbie', job: { preset: 'developer' }, hero: 'mage', roomId: 'r_a' });
    const e = await h.wait((m: Msg) => m.type === 'error' || (m.type === 'agent' && m.agent.name === 'newbie'), from);
    assert.equal(e.type, 'error');
    assert.equal(e.message.k, 'room.err.full');
    // A의 한 명을 B로 옮기면 자리가 난다 → x가 A로 들어간다
    from = h.send({ type: 'moveAgent', id: 'a0', roomId: 'r_b' });
    await h.agentAfter('a0', (a: Msg) => a.roomId === 'r_b', from);
    from = h.send({ type: 'moveAgent', id: 'x', roomId: 'r_a' });
    await h.agentAfter('x', (a: Msg) => a.roomId === 'r_a', from);
    await fail({ type: 'moveAgent', id: 'a0', roomId: 'r_a' });
    // 이미 그 방에 있는 동료를 같은 방으로 보내는 건 조용히 무시 (오류 없음)
    from = h.send({ type: 'moveAgent', id: 'a1', roomId: 'r_a' });
    await sleep(300);
    assert.equal(h.messages.slice(from).filter((m) => m.type === 'error').length, 0);
    // 로비는 10명이 넘어도 된다
    from = h.send({ type: 'moveAgent', id: 'a1', roomId: 'lobby' });
    await h.agentAfter('a1', (a: Msg) => a.roomId === 'lobby', from);
  } finally {
    await h.close();
  }
});
