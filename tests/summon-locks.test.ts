// 3단계 dev1: 방 잠금을 실행 인자(--settings permissions.deny)에 싣기 — 실제 서버(harness)로 확인 (계약 7.1·7.2)
//  - 잠금 방 동료: --settings에 locksOf 결과 그대로 deny, 출근 로그 🔒, publicAgent.locks
//  - 출근 중 잠금 변경·방 옮김 → locksPending, 퇴근·출근(resume) 후 새 deny로 뜨고 대기 해제
//  - 로비 동료: --settings 바이트가 잠금 기능 전과 같다 (permissions 키 없음, qa S1(d)와 같은 기준)
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, sleep } from './helpers/server-harness.js';
import type { Agent } from "../server/index.js";
// 하네스(JS)가 돌려주는 서버·기록 모양
type Harness = Awaited<ReturnType<typeof startServer>>;
type Run = { argv: string[] };
type Msg = { type: string; [k: string]: any };
// 하네스 hire는 나머지 필드(roomId 등)를 그대로 hire 명령에 싣는다(...rest). JS 추론 타입에는 없어 이 모양으로 넘긴다
const hireOpts = (o: { name: string; roomId: string }) => o as Parameters<Harness['hire']>[0];

const room = (id: string, name: string, extra = {}) => ({ id, name, rules: '', rulesRev: 0, prevRules: null, order: 1, createdAt: 1, deletedAt: null, ...extra });
const ROOMS = {
  officeRules: null, mapLayout: 'grid', bundles: [], templates: [],
  rooms: [
    { id: 'lobby', name: null, order: 0 },
    room('r_locked', '잠긴 방', { locks: { presets: ['noEdit', 'noShell'], rules: ['Bash(git push *)'] } }),
    room('r_web', '웹 금지 방', { order: 2, locks: { presets: ['noWeb'], rules: [] } }),
  ],
};
const LOCKED = ['Bash', 'Bash(git push *)', 'Edit', 'Monitor', 'NotebookEdit', 'PowerShell', 'Write']; // noShell = Bash·PowerShell·Monitor (PM 계약 변경)
const settingsOf = (run: Run) => { assert.equal(run.argv[0], '--settings'); return JSON.parse(run.argv[1]); };

test('잠금 방 출근 → --settings permissions.deny · 🔒 출근 로그 · locks / 로비는 바이트 동일', { timeout: 120000 }, async () => {
  const h = await startServer({ lang: 'ko', data: { 'rooms.json': ROOMS } });
  try {
    const lobby = await h.hire({ name: '로비동료' });
    const from = h.messages.length;
    const a = await h.hire(hireOpts({ name: '잠긴동료', roomId: 'r_locked' }));

    // 로비 동료: permissions 없음. 잠긴 동료의 설정에서 permissions만 빼면 로비 동료와 바이트까지 같다
    const base = lobby.run.argv[1];
    assert.ok(!('permissions' in JSON.parse(base)));
    const s = settingsOf(a.run);
    assert.deepEqual(s.permissions, { deny: LOCKED });
    const { permissions, ...rest } = s;
    assert.equal(JSON.stringify(rest), base, 'hooks·statusLine 등 나머지는 그대로');
    assert.deepEqual(a.run.argv.slice(2).filter((x: string) => x.startsWith('--')), lobby.run.argv.slice(2).filter((x: string) => x.startsWith('--')), '다른 플래그는 같다');

    // 출근 로그: 기존 출근 줄 다음에 🔒 한 줄 (로비 동료에게는 없음)
    await h.wait((m: Msg) => m.type === 'log' && m.entry.icon === '🔒' && m.entry.agentId === a.id, from);
    const lockLogs = h.messages.filter((m: Msg) => m.type === 'log' && m.entry.icon === '🔒');
    assert.equal(lockLogs.length, 1);
    assert.deepEqual(lockLogs[0].entry.text, { k: 'log.arrivedWithLocks', p: { name: '잠긴동료', count: 3 } }); // 화면 기준: 프리셋 2 + 직접 쓴 규칙 1 (deny 7개가 아님)

    assert.deepEqual(h.agent(a.id).locks, LOCKED);
    assert.equal(h.agent(a.id).locksPending, false);
    assert.deepEqual(h.agent(lobby.id).locks, []);
    assert.equal(h.agent(lobby.id).locksPending, false);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('출근 중 잠금 변경·방 옮김 → locksPending, 퇴근·재출근(resume)하면 새 deny로 뜨고 대기 해제', { timeout: 120000 }, async () => {
  const h = await startServer({ lang: 'ko', data: { 'rooms.json': ROOMS } });
  try {
    const a = await h.hire(hireOpts({ name: '옮길동료', roomId: 'r_locked' }));
    // 의뢰 하나를 받아 대화 기록이 생기게 한다 → 다음 출근은 resume
    const sid = a.run.argv[a.run.argv.indexOf('--session-id') + 1];
    const from0 = h.messages.length;
    await h.postHook(a.id, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    await h.postHook(a.id, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '안녕' });
    await h.agentAfter(a.id, (x: Agent & { locksPending?: boolean }) => x.hasHistory === true, from0);
    await h.postHook(a.id, { hook_event_name: 'Stop', session_id: sid });
    const pending = (want: boolean, from: number) => h.agentAfter(a.id, (x: Agent & { locksPending?: boolean }) => x.locksPending === want, from, 5000); // from: 보낸 뒤의 방송만

    // ① 출근 중 방 잠금 변경 → 대기
    let pub = await pending(true, h.send({ type: 'updateRoom', roomId: 'r_locked', locks: { presets: ['noEdit'], rules: [] } }));
    assert.deepEqual(pub.locks, ['Edit', 'NotebookEdit', 'Write']);
    // 퇴근 → 대기 아님(다음 출근에 반영) → 재출근: resume + 새 deny
    await h.dismiss(a.id);
    assert.equal(h.agent(a.id).locksPending, false);
    let run = await h.summon(a.id);
    assert.ok(run.argv.includes('--resume'), '같은 대화를 이어 간다');
    assert.deepEqual(settingsOf(run).permissions, { deny: ['Edit', 'NotebookEdit', 'Write'] });
    await sleep(200);
    assert.equal(h.agent(a.id).locksPending, false);

    // ② 출근 중 다른 잠금 방으로 옮김 → 대기, 재출근하면 그 방 deny
    pub = await pending(true, h.send({ type: 'moveAgent', id: a.id, roomId: 'r_web' }));
    assert.deepEqual(pub.locks, ['WebFetch', 'WebSearch']);
    await h.dismiss(a.id);
    run = await h.summon(a.id);
    assert.deepEqual(settingsOf(run).permissions, { deny: ['WebFetch', 'WebSearch'] });

    // ③ 로비로 옮김(잠금 해제) → 대기, 재출근하면 permissions 키 자체가 없다
    pub = await pending(true, h.send({ type: 'moveAgent', id: a.id, roomId: 'lobby' }));
    assert.deepEqual(pub.locks, []);
    await h.dismiss(a.id);
    run = await h.summon(a.id);
    assert.ok(!('permissions' in settingsOf(run)));
    await sleep(200);
    assert.equal(h.agent(a.id).locksPending, false);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
