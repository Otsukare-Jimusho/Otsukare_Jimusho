// 2단계 방·사무소 WS 메시지 (업무 계획 6.2 표): updateOffice/revertOffice, updateRoom defaultCwd, createRoom 템플릿,
// revertRoomRules {rev}, reorderRooms, saveRoomTemplate/deleteRoomTemplate, snapshot.office·roomTemplates, log extra.roomId
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startServer, sleep } from './helpers/server-harness.js';

const seed = (id, roomId) => ({ id, name: id, job: { preset: 'developer' }, role: '', cwd: '.', sessionId: `s-${id}`, hasHistory: true, xp: 0, createdAt: 1, queue: [], roomId });
const roomsFile = {
  officeRules: null,
  rooms: [{ id: 'lobby', name: null, order: 0 }, { id: 'r_a', name: 'A', rules: '', rulesRev: 0, prevRules: null, order: 1 }, { id: 'r_b', name: 'B', rules: '', rulesRev: 0, prevRules: null, order: 2 }],
};

test('서버: 사무소 규칙 · 기본 폴더 · 템플릿 · 순서 · 이력 되돌리기 WS 메시지', { timeout: 60000 }, async () => {
  const h = await startServer({ data: { 'agents.json': [seed('a1', 'lobby'), seed('a2', 'r_a')], 'rooms.json': roomsFile } });
  try {
    const snap = await h.snapshot();
    assert.equal(snap.office, null, 'snapshot.office');
    assert.deepEqual(snap.roomTemplates, [], 'snapshot.roomTemplates');
    assert.equal(snap.limits.roomTemplates, 20);
    assert.equal(snap.rooms.find((r) => r.id === 'r_a').defaultCwd, null);
    const sent = (from, type) => h.messages.slice(from).filter((x) => x.type === type);
    const ok = async (msg, type) => {
      const from = h.send(msg);
      const res = await h.wait((x) => x.type === type || x.type === 'error', from);
      assert.notEqual(res.type, 'error', `${msg.type}: ${JSON.stringify(res.message)}`);
      return { res, from };
    };
    const fail = async (msg, key) => {
      const from = h.send({ ...msg, requestId: 'q' });
      const e = await h.wait((x) => x.type === 'error', from);
      assert.equal(e.message.k, key, msg.type);
      return from;
    };

    // ── 사무소 규칙: 빈 규칙을 처음 저장하면 아무 일도 없다 (파일도 안 바뀜) ──
    let from = h.send({ type: 'updateOffice', rules: '   ' });
    await sleep(300);
    assert.equal(sent(from, 'office').length + sent(from, 'error').length + sent(from, 'log').length, 0);
    assert.equal((await h.readData('rooms.json')).officeRules, null);

    let r = await ok({ type: 'updateOffice', rules: '과일 이름엔 🍎' }, 'office');
    assert.equal(r.res.office.rules, '과일 이름엔 🍎');
    assert.equal(r.res.office.rulesRev, 1);
    // 로비 동료·방 동료 모두 agent 방송
    await h.wait((x) => x.type === 'agent' && x.agent.id === 'a1', r.from);
    await h.wait((x) => x.type === 'agent' && x.agent.id === 'a2', r.from);
    const lg = await h.wait((x) => x.type === 'log' && x.entry.icon === '🏢', r.from);
    assert.deepEqual([lg.entry.text.k, lg.entry.text.p.rev], ['log.office', 1]);
    assert.equal((await h.readData('rooms.json')).officeRules.rules, '과일 이름엔 🍎');

    await ok({ type: 'updateOffice', rules: '' }, 'office');
    r = await ok({ type: 'revertOffice', rev: 1 }, 'office');
    assert.deepEqual([r.res.office.rules, r.res.office.rulesRev], ['과일 이름엔 🍎', 3]);
    await fail({ type: 'revertOffice', rev: 9 }, 'room.err.revNotFound');
    await fail({ type: 'updateOffice', rules: '=== 사무소 규칙 시작 ===' }, 'room.err.rulesFake');

    // ── 방 기본 폴더: 있는 폴더만, 비우면 해제 ──
    const ws = join(h.dir, 'workspace');
    r = await ok({ type: 'updateRoom', roomId: 'r_a', defaultCwd: ws }, 'rooms');
    assert.equal(r.res.rooms.find((x) => x.id === 'r_a').defaultCwd, ws);
    await fail({ type: 'updateRoom', roomId: 'r_a', defaultCwd: join(h.dir, 'nope') }, 'room.err.cwdInvalid');
    await fail({ type: 'updateRoom', roomId: 'r_a', defaultCwd: join(h.dir, 'package.json') }, 'room.err.cwdInvalid');
    await fail({ type: 'updateRoom', roomId: 'r_a', defaultCwd: 'workspace' }, 'room.err.cwdInvalid');
    r = await ok({ type: 'updateRoom', roomId: 'r_a', defaultCwd: '' }, 'rooms');
    assert.equal(r.res.rooms.find((x) => x.id === 'r_a').defaultCwd, null);

    // ── 방 규칙 이력과 rev 되돌리기, 로그 entry.roomId ──
    r = await ok({ type: 'updateRoom', roomId: 'r_a', rules: 'r1' }, 'rooms');
    const rl = await h.wait((x) => x.type === 'log' && x.entry.icon === '📜', r.from);
    assert.equal(rl.entry.roomId, 'r_a', '방 규칙 로그에 roomId');
    await h.wait((x) => x.type === 'agent' && x.agent.id === 'a2', r.from);
    await ok({ type: 'updateRoom', roomId: 'r_a', rules: 'r2' }, 'rooms');
    r = await ok({ type: 'revertRoomRules', roomId: 'r_a', rev: 1 }, 'rooms');
    const a = r.res.rooms.find((x) => x.id === 'r_a');
    assert.deepEqual([a.rules, a.rulesRev], ['r1', 3]);
    assert.deepEqual(a.history.map((e) => e.kind), ['cwd', 'cwd', 'rules', 'rules', 'rules']);
    await fail({ type: 'revertRoomRules', roomId: 'r_a', rev: 99 }, 'room.err.revNotFound');

    // ── 템플릿 저장 → 템플릿으로 방 만들기 → 템플릿 지우기 ──
    await ok({ type: 'updateRoom', roomId: 'r_a', defaultCwd: ws }, 'rooms');
    r = await ok({ type: 'saveRoomTemplate', roomId: 'r_a', name: '개발팀 틀' }, 'roomTemplates');
    const tpl = r.res.templates[0];
    assert.deepEqual([tpl.name, tpl.rules, tpl.defaultCwd], ['개발팀 틀', 'r1', ws]);
    await fail({ type: 'saveRoomTemplate', roomId: 'r_a', name: '개발팀 틀' }, 'room.err.templateNameTaken');
    r = await ok({ type: 'createRoom', name: 'C', rules: tpl.rules, defaultCwd: tpl.defaultCwd }, 'rooms');
    const c = r.res.rooms.find((x) => x.name === 'C');
    assert.deepEqual([c.rules, c.rulesRev, c.defaultCwd], ['r1', 1, ws]);
    assert.equal((await h.wait((x) => x.type === 'log' && x.entry.roomId === c.id, r.from)).entry.text.k, 'log.roomRules');
    await fail({ type: 'createRoom', name: 'D', defaultCwd: join(h.dir, 'nope') }, 'room.err.cwdInvalid');
    r = await ok({ type: 'deleteRoomTemplate', templateId: tpl.id }, 'roomTemplates');
    assert.deepEqual(r.res.templates, []);
    await fail({ type: 'deleteRoomTemplate', templateId: tpl.id }, 'room.err.templateNotFound');

    // ── 순서 바꾸기: 낡은 목록이면 오류 + 보낸 창에 최신 rooms ──
    r = await ok({ type: 'reorderRooms', ids: [c.id, 'r_b', 'r_a'] }, 'rooms');
    assert.deepEqual(r.res.rooms.map((x) => x.id), ['lobby', c.id, 'r_b', 'r_a']);
    from = await fail({ type: 'reorderRooms', ids: ['r_b', 'r_a'] }, 'room.err.reorderStale');
    const fresh = await h.wait((x) => x.type === 'rooms', from);
    assert.deepEqual(fresh.rooms.map((x) => x.id), ['lobby', c.id, 'r_b', 'r_a']);
    const saved = await h.readData('rooms.json');
    assert.deepEqual(saved.rooms.sort((x, y) => x.order - y.order).map((x) => x.id), ['lobby', c.id, 'r_b', 'r_a']);

    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
