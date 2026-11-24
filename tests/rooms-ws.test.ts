// 2단계 방·사무소 WS 메시지 (업무 계획 6.2 표): updateOffice/revertOffice, updateRoom defaultCwd, createRoom 템플릿,
// revertRoomRules {rev}, reorderRooms, saveRoomTemplate/deleteRoomTemplate, snapshot.office·roomTemplates, log extra.roomId
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startServer, sleep } from './helpers/server-harness.js';
import { tx } from '../public/i18n.js';

type Msg = any; // WS로 오가는 메시지 (서버가 보낸 JSON)

const seed = (id: string, roomId: string) => ({ id, name: id, job: { preset: 'developer' }, role: '', cwd: '.', sessionId: `s-${id}`, hasHistory: true, xp: 0, createdAt: 1, queue: [], roomId });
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
    assert.equal(snap.rooms.find((r: Msg) => r.id === 'r_a').defaultCwd, null);
    const sent = (from: number, type: string) => h.messages.slice(from).filter((x) => x.type === type);
    const ok = async (msg: Msg, type: string) => {
      const from = h.send(msg);
      const res = await h.wait((x: Msg) => x.type === type || x.type === 'error', from);
      assert.notEqual(res.type, 'error', `${msg.type}: ${JSON.stringify(res.message)}`);
      return { res, from };
    };
    const fail = async (msg: Msg, key: string) => {
      const from = h.send({ ...msg, requestId: 'q' });
      const e = await h.wait((x: Msg) => x.type === 'error', from);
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
    await h.wait((x: Msg) => x.type === 'agent' && x.agent.id === 'a1', r.from);
    await h.wait((x: Msg) => x.type === 'agent' && x.agent.id === 'a2', r.from);
    const lg = await h.wait((x: Msg) => x.type === 'log' && x.entry.icon === '🏢', r.from);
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
    assert.equal(r.res.rooms.find((x: Msg) => x.id === 'r_a').defaultCwd, ws);
    await fail({ type: 'updateRoom', roomId: 'r_a', defaultCwd: join(h.dir, 'nope') }, 'room.err.cwdInvalid');
    await fail({ type: 'updateRoom', roomId: 'r_a', defaultCwd: join(h.dir, 'package.json') }, 'room.err.cwdInvalid');
    await fail({ type: 'updateRoom', roomId: 'r_a', defaultCwd: 'workspace' }, 'room.err.cwdInvalid');
    r = await ok({ type: 'updateRoom', roomId: 'r_a', defaultCwd: '' }, 'rooms');
    assert.equal(r.res.rooms.find((x: Msg) => x.id === 'r_a').defaultCwd, null);

    // ── 방 규칙 이력과 rev 되돌리기, 로그 entry.roomId ──
    r = await ok({ type: 'updateRoom', roomId: 'r_a', rules: 'r1' }, 'rooms');
    const rl = await h.wait((x: Msg) => x.type === 'log' && x.entry.icon === '📏', r.from);
    assert.equal(rl.entry.roomId, 'r_a', '방 규칙 로그에 roomId');
    await h.wait((x: Msg) => x.type === 'agent' && x.agent.id === 'a2', r.from);
    await ok({ type: 'updateRoom', roomId: 'r_a', rules: 'r2' }, 'rooms');
    r = await ok({ type: 'revertRoomRules', roomId: 'r_a', rev: 1 }, 'rooms');
    const a = r.res.rooms.find((x: Msg) => x.id === 'r_a');
    assert.deepEqual([a.rules, a.rulesRev], ['r1', 3]);
    assert.deepEqual(a.history.map((e: Msg) => e.kind), ['cwd', 'cwd', 'rules', 'rules', 'rules']);
    await fail({ type: 'revertRoomRules', roomId: 'r_a', rev: 99 }, 'room.err.revNotFound');

    // ── 템플릿 저장 → 템플릿으로 방 만들기 → 템플릿 지우기 ──
    await ok({ type: 'updateRoom', roomId: 'r_a', defaultCwd: ws }, 'rooms');
    r = await ok({ type: 'saveRoomTemplate', roomId: 'r_a', name: '개발팀 틀' }, 'roomTemplates');
    const tpl = r.res.templates[0];
    assert.deepEqual([tpl.name, tpl.rules, tpl.defaultCwd], ['개발팀 틀', 'r1', ws]);
    await fail({ type: 'saveRoomTemplate', roomId: 'r_a', name: '개발팀 틀' }, 'room.err.templateNameTaken');
    r = await ok({ type: 'createRoom', name: 'C', rules: tpl.rules, defaultCwd: tpl.defaultCwd }, 'rooms');
    const c = r.res.rooms.find((x: Msg) => x.name === 'C');
    assert.deepEqual([c.rules, c.rulesRev, c.defaultCwd], ['r1', 1, ws]);
    assert.equal((await h.wait((x: Msg) => x.type === 'log' && x.entry.roomId === c.id, r.from)).entry.text.k, 'log.roomRules');
    await fail({ type: 'createRoom', name: 'D', defaultCwd: join(h.dir, 'nope') }, 'room.err.cwdInvalid');
    r = await ok({ type: 'deleteRoomTemplate', templateId: tpl.id }, 'roomTemplates');
    assert.deepEqual(r.res.templates, []);
    await fail({ type: 'deleteRoomTemplate', templateId: tpl.id }, 'room.err.templateNotFound');

    // ── 순서 바꾸기: 낡은 목록이면 오류 + 보낸 창에 최신 rooms ──
    r = await ok({ type: 'reorderRooms', ids: [c.id, 'r_b', 'r_a'] }, 'rooms');
    assert.deepEqual(r.res.rooms.map((x: Msg) => x.id), ['lobby', c.id, 'r_b', 'r_a']);
    from = await fail({ type: 'reorderRooms', ids: ['r_b', 'r_a'] }, 'room.err.reorderStale');
    const fresh = await h.wait((x: Msg) => x.type === 'rooms', from);
    assert.deepEqual(fresh.rooms.map((x: Msg) => x.id), ['lobby', c.id, 'r_b', 'r_a']);
    const saved = await h.readData('rooms.json');
    assert.deepEqual(saved.rooms.sort((x: Msg, y: Msg) => x.order - y.order).map((x: Msg) => x.id), ['lobby', c.id, 'r_b', 'r_a']);

    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

// 3단계 (업무 계획 7.2): updateRoom {locks, bundleIds} · createBundle · updateBundle · deleteBundle · setMapLayout · moveRoomPos
test('서버: 잠금 · 규칙 묶음 · 지도 배치 WS 메시지', { timeout: 60000 }, async () => {
  const h = await startServer({ data: { 'agents.json': [seed('a1', 'lobby'), seed('a2', 'r_a'), seed('a3', 'r_b')], 'rooms.json': roomsFile } });
  try {
    const snap = await h.snapshot();
    assert.deepEqual([snap.bundles, snap.mapLayout, snap.officePos], [[], 'grid', null]);
    assert.equal(snap.limits.effectiveTotal, 5000);
    assert.equal(snap.limits.roomBundles, 5);
    const ok = async (msg: Msg, type: string) => {
      const from = h.send(msg);
      const res = await h.wait((x: Msg) => x.type === type || x.type === 'error', from);
      assert.notEqual(res.type, 'error', `${msg.type}: ${JSON.stringify(res.message)}`);
      return { res, from };
    };
    const fail = async (msg: Msg, key: string) => {
      const from = h.send({ ...msg, requestId: 'q' });
      const e = await h.wait((x: Msg) => x.type === 'error', from);
      assert.equal(e.message.k, key, msg.type);
      return from;
    };
    const quiet = async (msg: Msg) => {
      const from = h.send(msg);
      await sleep(300);
      assert.deepEqual(h.messages.slice(from).map((x) => x.type), [], `${msg.type}: 바뀐 게 없으면 방송 없음`);
    };

    // ── 잠금: rev 그대로, 🔒 로그(entry.roomId) ──
    let r = await ok({ type: 'updateRoom', roomId: 'r_a', locks: { presets: ['noEdit'], rules: ['Bash(git push *)'] } }, 'rooms');
    const ra = r.res.rooms.find((x: Msg) => x.id === 'r_a');
    assert.deepEqual([ra.locks, ra.rulesRev], [{ presets: ['noEdit'], rules: ['Bash(git push *)'] }, 0]);
    await h.wait((x: Msg) => x.type === 'agent' && x.agent.id === 'a2', r.from);
    const ll = await h.wait((x: Msg) => x.type === 'log' && x.entry.icon === '🔒', r.from);
    // 개수·목록은 화면 기준: 프리셋 1 + 직접 쓴 규칙 1, 프리셋은 이름으로
    assert.deepEqual([ll.entry.text.k, ll.entry.roomId, ll.entry.text.p.count], ['log.locks', 'r_a', 2]);
    assert.equal(tx(ll.entry.text, 'ko'), "'A' 방 잠금을 바꿨어요(2개): 파일 수정 금지 · Bash(git push *)");
    assert.equal(tx(ll.entry.text, 'en'), "Changed the locks for 'A' (2): No file edits · Bash(git push *)");
    // 항목이 많으면 앞 6개 + '…' (개수는 전부)
    r = await ok({ type: 'updateRoom', roomId: 'r_b', locks: { presets: ['noEdit', 'noShell', 'noWeb', 'noSpawn'], rules: ['Read(./.env)', 'Glob', 'Grep'] } }, 'rooms');
    const many = await h.wait((x: Msg) => x.type === 'log' && x.entry.icon === '🔒' && x.entry.roomId === 'r_b', r.from);
    assert.equal(many.entry.text.p.count, 7);
    assert.equal(tx(many.entry.text, 'ko'), "'B' 방 잠금을 바꿨어요(7개): 파일 수정 금지 · 명령 실행 금지 · 인터넷 금지 · 도우미 부르기 금지 · Read(./.env) · Glob · …");
    r = await ok({ type: 'updateRoom', roomId: 'r_b', locks: null }, 'rooms');
    assert.equal((await h.wait((x: Msg) => x.type === 'log' && x.entry.icon === '🔒' && x.entry.roomId === 'r_b', r.from)).entry.text.k, 'log.locksCleared');
    await fail({ type: 'updateRoom', roomId: 'lobby', locks: { presets: ['noEdit'] } }, 'room.err.lockLobby');
    await fail({ type: 'updateRoom', roomId: 'r_a', locks: { rules: ['not a rule'] } }, 'room.err.lockRule');

    // ── 묶음 만들기 → 두 방에 붙이기 → 고치기(두 방 rev +1, 소속 동료 방송) → 지우기 ──
    r = await ok({ type: 'createBundle', name: '보안', rules: '비밀번호 출력 금지' }, 'bundles');
    const b = r.res.bundles[0];
    assert.equal((await h.wait((x: Msg) => x.type === 'log' && x.entry.icon === '🧩', r.from)).entry.text.k, 'log.bundleCreated');
    await fail({ type: 'createBundle', name: '보안', rules: 'x' }, 'room.err.bundleNameTaken');
    for (const id of ['r_a', 'r_b']) {
      r = await ok({ type: 'updateRoom', roomId: id, bundleIds: [b.id] }, 'rooms');
      const lg = await h.wait((x: Msg) => x.type === 'log' && x.entry.icon === '🧩', r.from);
      assert.deepEqual([lg.entry.text.k, lg.entry.roomId, lg.entry.text.p.bundles], ['log.bundleAttached', id, '보안']);
    }
    const revs = (rooms: Msg[]) => ['r_a', 'r_b'].map((id) => rooms.find((x: Msg) => x.id === id).rulesRev);
    r = await ok({ type: 'updateBundle', bundleId: b.id, rules: '비밀번호·토큰 출력 금지' }, 'bundles');
    const rooms = await h.wait((x: Msg) => x.type === 'rooms', r.from);
    assert.deepEqual(revs(rooms.rooms), [2, 2]);
    await h.wait((x: Msg) => x.type === 'agent' && x.agent.id === 'a2', r.from);
    await h.wait((x: Msg) => x.type === 'agent' && x.agent.id === 'a3', r.from);
    assert.equal((await h.wait((x: Msg) => x.type === 'log' && x.entry.text.k === 'log.bundleUpdated', r.from)).entry.text.p.count, 2);
    await quiet({ type: 'updateBundle', bundleId: b.id, rules: '비밀번호·토큰 출력 금지' });
    await fail({ type: 'updateBundle', bundleId: 'b_nope', rules: 'x' }, 'room.err.bundleNotFound');
    await fail({ type: 'updateRoom', roomId: 'r_a', bundleIds: ['b_nope'] }, 'room.err.bundleNotFound');

    // 길이 한도: 사무소 규칙과 합쳐 5000자 초과 → totalTooLong {room}
    await ok({ type: 'updateRoom', roomId: 'r_a', rules: 'a'.repeat(3000) }, 'rooms');
    const e = await h.wait((x: Msg) => x.type === 'error', h.send({ type: 'updateOffice', rules: 'o'.repeat(2500) }));
    assert.deepEqual([e.message.k, e.message.p.room], ['room.err.totalTooLong', 'A']);

    r = await ok({ type: 'deleteBundle', bundleId: b.id }, 'bundles');
    assert.deepEqual(r.res.bundles, []);
    const after = await h.wait((x: Msg) => x.type === 'rooms', r.from);
    assert.deepEqual(revs(after.rooms), [4, 3]);
    assert.ok(after.rooms.every((x: Msg) => !('bundleIds' in x)));
    assert.equal((await h.wait((x: Msg) => x.type === 'log' && x.entry.text.k === 'log.bundleDeleted', r.from)).entry.text.p.count, 2);

    // 템플릿 잠금으로 방 만들기 (PM 결정) · 로비에 빈 잠금은 무시
    r = await ok({ type: 'createRoom', name: 'L', locks: { presets: ['noWeb'] } }, 'rooms');
    assert.deepEqual(r.res.rooms.find((x: Msg) => x.name === 'L').locks, { presets: ['noWeb'], rules: [] });
    await ok({ type: 'updateRoom', roomId: 'lobby', name: '홀', locks: null }, 'rooms');

    // ── 지도 배치 ──
    r = await ok({ type: 'setMapLayout', layout: 'free' }, 'mapLayout');
    assert.deepEqual([r.res.layout, r.res.officePos], ['free', null]);
    await quiet({ type: 'setMapLayout', layout: 'free' });
    await fail({ type: 'setMapLayout', layout: 'spiral' }, 'room.err.layoutInvalid');
    r = await ok({ type: 'moveRoomPos', roomId: 'office', pos: { x: 0.33333, y: 2 } }, 'mapLayout');
    assert.deepEqual(r.res.officePos, { x: 0.333, y: 1 });
    r = await ok({ type: 'moveRoomPos', roomId: 'lobby', pos: { x: 0.1, y: 0.2 } }, 'rooms');
    assert.deepEqual(r.res.rooms.find((x: Msg) => x.id === 'lobby').pos, { x: 0.1, y: 0.2 });
    await quiet({ type: 'moveRoomPos', roomId: 'lobby', pos: { x: 0.1, y: 0.2 } });
    await fail({ type: 'moveRoomPos', roomId: 'r_a', pos: { x: 'a', y: 0 } }, 'room.err.posInvalid');
    await fail({ type: 'moveRoomPos', roomId: 'nope', pos: { x: 0, y: 0 } }, 'room.err.notFound');
    const saved = await h.readData('rooms.json');
    assert.deepEqual([saved.mapLayout, saved.officePos], ['free', { x: 0.333, y: 1 }]);
    assert.deepEqual(saved.rooms.find((x: Msg) => x.id === 'r_a').locks, { presets: ['noEdit'], rules: ['Bash(git push *)'] });

    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
