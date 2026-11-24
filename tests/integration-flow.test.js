// 방 작업 방식 — 실제 서버(하니스)로 방 설정 WS 왕복 (게시판 없이 확인할 수 있는 부분)
//  게시판 integrate·배정 게이트·배정 글 덧붙임은 tests/integration.test.js의 createIntegrator(실제 git)가 본다
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';

test('updateRoom integration: 저장·방송·이력·로그, 잘못된 값은 오류, none으로 해제', { timeout: 120000 }, async () => {
  const h = await startServer();
  try {
    let from = h.send({ type: 'createRoom', name: '개발팀' });
    const roomId = (await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.name === '개발팀'), from)).rooms.find((r) => r.name === '개발팀').id;

    from = h.send({ type: 'updateRoom', roomId, integration: { mode: 'git', branch: 'convert_go', verify: 'go test ./...' } });
    const on = (await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.id === roomId && r.integration), from)).rooms.find((r) => r.id === roomId);
    assert.deepEqual(on.integration, { mode: 'git', branch: 'convert_go', verify: 'go test ./...' });
    assert.equal(on.history.at(-1).kind, 'integration');
    const logged = await h.wait((m) => m.type === 'log' && m.entry?.text?.k === 'log.integMode', from);
    assert.deepEqual([logged.entry.roomId, logged.entry.text.p.target], [roomId, 'convert_go']);
    const saved = (await h.readData('rooms.json')).rooms.find((r) => r.id === roomId);
    assert.deepEqual(saved.integration, on.integration, 'rooms.json에 저장');

    from = h.send({ type: 'updateRoom', roomId, integration: { mode: 'git', branch: 'jimusho/dev1-aaaa' }, requestId: 'bad' });
    assert.equal((await h.wait((m) => m.type === 'error', from)).message.k, 'room.err.integPeerBranch');
    from = h.send({ type: 'updateRoom', roomId: 'lobby', integration: { mode: 'git' } });
    assert.equal((await h.wait((m) => m.type === 'error', from)).message.k, 'room.err.integLobby');

    from = h.send({ type: 'updateRoom', roomId, integration: { mode: 'none' } });
    const off = (await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.id === roomId && !r.integration), from)).rooms.find((r) => r.id === roomId);
    assert.equal(off.integration, undefined);
    assert.equal((await h.wait((m) => m.type === 'log' && m.entry?.text?.k === 'log.integModeOff', from)).entry.roomId, roomId);
  } finally { await h.close(); }
});
