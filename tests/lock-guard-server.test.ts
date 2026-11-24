// 실제 서버: 방 잠금 hook 겹 (업무 계획 7.1·7.2, qa R2)
//  출근 중에 건 잠금은 다음 PreToolUse부터 deny(설정 겹은 다음 출근부터) · 막음 로그(entry.roomId) ·
//  막은 호출은 전투 연출·도구 수에 넣지 않고, 그 호출의 늦은 후속 hook(PostToolUseFailure·PermissionDenied)도 실패·거절·❗ 대기를 만들지 않는다
//  잠금을 풀면 다시 204, 잠금 없는 방·로비는 처음부터 204(S1)
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';

type H = Awaited<ReturnType<typeof startServer>>;
// 서버가 보낸 ws 메시지·동료 모습·실행 기록 (외부 JSON)
type Msg = Record<string, any>;
// 실제로 띄운 실행 인자의 세션 id(출근 메시지가 늦게 와도 옛 sessionId를 쓰지 않게 — 고용 직후 경합)
const sidOf = (run: Msg | null | undefined) => { const a = run?.argv ?? []; const i = a.indexOf('--session-id'); return i >= 0 ? a[i + 1] : a[a.indexOf('--resume') + 1]; };

const ROOMS = {
  officeRules: null,
  rooms: [
    { id: 'lobby', name: null, order: 0 },
    { id: 'r_lock', name: '잠금방', rules: '', rulesRev: 0, prevRules: null, order: 1, createdAt: 1, deletedAt: null },
  ],
};
const DENY_KEYS = ['hookEventName', 'permissionDecision', 'permissionDecisionReason'];

test('출근 중 잠금 → 다음 PreToolUse부터 deny·막음 로그, 막은 호출·후속 hook은 과업·대기 상태를 꼬지 않는다 → 풀면 204', { timeout: 60000 }, async () => {
  const h = await startServer({ data: { 'rooms.json': ROOMS } });
  try {
    await h.snapshot();
    const { id, run } = await h.hire({ name: '잠금동료', roomId: 'r_lock' } as Parameters<H['hire']>[0]); // roomId는 ...rest로 넘어간다
    const lobby = await h.hire({ name: '로비동료' });
    const sid = sidOf(run);
    const hook = (ev: Msg, who = id) => h.postHook(who, { session_id: who === id ? sid : sidOf(lobby.run), ...ev });
    const pre = (tool_name: string, tool_input: Msg, tool_use_id: string) => hook({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id });
    // 기다림 막대: Read 하나를 보내고 도구 수가 정확히 n이 된 방송을 기다린다. 서버는 hook을 받은 순서대로 처리·방송하므로
    // 그 방송이 오면 앞 hook들의 방송·로그는 이미 와 있다
    const settled = async (tool_use_id: string, n: number) => {
      await pre('Read', { file_path: 'x.txt' }, tool_use_id);
      return h.agentAfter(id, (a: Msg) => a.currentTask?.tools === n);
    };
    const logs = (k: string) => h.messages.filter((m: Msg) => m.type === 'log' && m.entry.agentId === id && m.entry.text?.k === k);

    await hook({ hook_event_name: 'SessionStart', source: 'startup' });
    let from = h.messages.length;
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '파일 고쳐 줘' });
    await h.agentAfter(id, (a: Msg) => !!a.currentTask, from);

    // 잠금 전: Edit 204, 도구 수 1
    assert.equal((await pre('Edit', { file_path: 'a.txt' }, 'tu_0')).status, 204);
    let a = await settled('tu_r0', 2); // Edit + Read

    // 출근 중에 잠금(noEdit + Bash 패턴) → 다음 호출부터
    from = h.send({ type: 'updateRoom', roomId: 'r_lock', locks: { presets: ['noEdit'], rules: ['Bash(git push *)'] } });
    await h.wait((m: Msg) => m.type === 'rooms' && m.rooms.find((r: Msg) => r.id === 'r_lock')?.locks?.presets?.includes('noEdit'), from);

    const blocked = await pre('Edit', { file_path: 'a.txt', old_string: 'a', new_string: 'b' }, 'tu_1');
    assert.equal(blocked.status, 200);
    assert.equal(blocked.nonce, null, 'nonce·ack 없음');
    assert.deepEqual(Object.keys(blocked.json), ['hookSpecificOutput']);
    assert.deepEqual(Object.keys(blocked.json.hookSpecificOutput), DENY_KEYS);
    assert.equal(blocked.json.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(blocked.json.hookSpecificOutput.permissionDecisionReason, /'잠금방' 방에서는 Edit 도구가 잠겨/);

    // 그 호출의 후속 hook이 와도(실측에선 오지 않았다) 실패·거절·대기로 보이지 않는다
    await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Edit', tool_input: { file_path: 'a.txt' }, tool_use_id: 'tu_1', error: 'PreToolUse:Edit hook error: …' });
    await hook({ hook_event_name: 'PermissionDenied', tool_name: 'Edit', tool_input: { file_path: 'a.txt' }, tool_use_id: 'tu_1', reason: 'hook' });
    a = await settled('tu_r1', 3); // 막은 Edit는 도구 수에 넣지 않는다 — 뒤의 Read 하나만 늘었다
    assert.ok(!a.currentTask.failures, '실패 수 그대로');
    assert.notEqual(a.status, 'waiting', '❗ 대기 아님');
    assert.equal(a.waitingKind, null);
    assert.equal(logs('log.toolFailed').length, 0, '💢 실패 로그 없음');
    assert.equal(logs('log.autoDenied').length + logs('log.autoDeniedReason').length, 0, '🚫 거절 로그 없음');
    const lockLogs = logs('log.lockBlocked');
    assert.equal(lockLogs.length, 1);
    assert.equal(lockLogs[0].entry.icon, '🔒');
    assert.equal(lockLogs[0].entry.roomId, 'r_lock');
    assert.deepEqual(lockLogs[0].entry.text.p, { name: '잠금동료', room: '잠금방', tool: 'Edit' });

    // 같은 id가 아닌 진짜 실패는 그대로 실패로 보인다
    await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'tu_x', error: 'boom' });
    await settled('tu_r2', 4);
    assert.equal(logs('log.toolFailed').length, 1);

    // Bash 패턴: 기본 형태는 막고, 다른 명령은 204
    const push = await pre('Bash', { command: 'git push origin main' }, 'tu_2');
    assert.equal(push.status, 200);
    assert.match(push.json.hookSpecificOutput.permissionDecisionReason, /Bash\(git push \*\)/);
    assert.equal((await pre('Bash', { command: 'git status' }, 'tu_3')).status, 204);

    // 실제 emit.js 경로: Claude Code가 받을 stdout은 deny JSON 한 줄
    const emit = await h.runEmit(run, { hook_event_name: 'PreToolUse', session_id: sid, tool_name: 'Write', tool_input: { file_path: 'b.txt' }, tool_use_id: 'tu_4' });
    assert.equal(emit.code, 0);
    assert.equal(emit.stdout.split('\n').length, 1);
    assert.deepEqual(Object.keys(JSON.parse(emit.stdout).hookSpecificOutput), DENY_KEYS);

    // 막은 호출(Bash push·emit Write)은 도구 수에 안 들어가고, 걸리지 않은 git status만 들어갔다
    await settled('tu_r3', 6);
    assert.equal(logs('log.lockBlocked').length, 3);

    // PM D4-2: 복합 명령의 하위 명령도 막는다, 따옴표 안은 통과
    assert.equal((await pre('Bash', { command: 'cd . && git push' }, 'tu_c1')).status, 200);
    assert.equal((await pre('Bash', { command: "echo 'a && git push'" }, 'tu_c2')).status, 204);

    // PM D4-1: 막았는데 deny가 늦어 실제로 실행됐다(PostToolUse 성공) → onHook에 넘기고 경고 로그
    assert.equal((await pre('Edit', { file_path: 'c.txt' }, 'tu_7')).status, 200);
    from = h.messages.length;
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: 'c.txt' }, tool_use_id: 'tu_7', tool_response: {} });
    a = await h.agentAfter(id, (x: Msg) => x.action?.icon === '💭', from); // onHook PostToolUse: 결과 검토 중
    assert.equal(a.status, 'working');
    const late = logs('log.lockLate');
    assert.equal(late.length, 1);
    assert.equal(late[0].entry.icon, '🔒');
    assert.equal(late[0].entry.level, 'warn');
    assert.equal(late[0].entry.roomId, 'r_lock');
    assert.deepEqual(late[0].entry.text.p, { name: '잠금동료', room: '잠금방', tool: 'Edit' });
    // 늦게 실행된 Edit는 건너뛴 PreToolUse를 재생해 센다(도구 수·파일 목록). 막은 Bash(cd . && git push)는 세지 않는다
    assert.ok(a.currentTask.files.includes('c.txt'), '실제로 실행된 Edit의 파일이 과업 파일 목록에 들어간다');
    a = await settled('tu_r4', 9); // 6 + echo + 늦게 실행된 Edit + Read
    assert.equal(logs('log.lockLate').length, 1, '경고는 한 번');
    // 재생은 한 번뿐: 같은 id의 PostToolUse가 또 와도 도구 수가 늘지 않는다
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: 'c.txt' }, tool_use_id: 'tu_7', tool_response: {} });
    await settled('tu_r5', 10);
    assert.equal(logs('log.lockLate').length, 1);
    // 로비 동료는 잠금과 무관(204)
    assert.equal((await hook({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: {}, tool_use_id: 'tu_l2' }, lobby.id)).status, 204);

    // 잠금 해제 → 다시 204
    from = h.send({ type: 'updateRoom', roomId: 'r_lock', locks: { presets: [], rules: [] } });
    await h.wait((m: Msg) => m.type === 'rooms' && !(m.rooms.find((r: Msg) => r.id === 'r_lock')?.locks?.presets?.length), from);
    assert.equal((await pre('Edit', { file_path: 'a.txt' }, 'tu_5')).status, 204);
    assert.equal((await pre('Bash', { command: 'git push origin main' }, 'tu_6')).status, 204);
    assert.equal(h.stderr.includes('Error') ? h.stderr : '', '');
  } finally {
    await h.close();
  }
});

// qa nit: noSpawn 잠금 + 늦게 실행 + 소환이 겹칠 때, 재생한 PreToolUse가 넣은 소환 대기 항목(bg)이 남아
// 다음 소환수가 그 bg를 잘못 물려받지 않는다
test('늦게 실행된 소환 호출의 소환 대기 항목은 PostToolUse 처리 뒤 빠진다 → 다음 포그라운드 소환수가 bg를 물려받지 않음', { timeout: 60000 }, async () => {
  const h = await startServer({ data: { 'rooms.json': ROOMS } });
  try {
    await h.snapshot();
    const { id, run } = await h.hire({ name: '소환동료', roomId: 'r_lock' } as Parameters<H['hire']>[0]);
    const sid = sidOf(run);
    const hook = (ev: Msg) => h.postHook(id, { session_id: sid, ...ev });
    let from = h.messages.length;
    await hook({ hook_event_name: 'SessionStart', source: 'startup' });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '조사해 줘' });
    await h.agentAfter(id, (a: Msg) => !!a.currentTask, from);

    from = h.send({ type: 'updateRoom', roomId: 'r_lock', locks: { presets: ['noSpawn'], rules: [] } });
    await h.wait((m: Msg) => m.type === 'rooms' && m.rooms.find((r: Msg) => r.id === 'r_lock')?.locks?.presets?.includes('noSpawn'), from);
    // 백그라운드 소환을 막았지만 deny가 늦어 실제로 실행됐다: SubagentStart(이 시점엔 대기 항목이 없다) → 늦은 PostToolUse
    const blocked = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '조사', prompt: 'x', run_in_background: true }, tool_use_id: 'tu_bg' });
    assert.equal(blocked.status, 200);
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'sub_bg', agent_type: 'general-purpose' });
    from = h.messages.length;
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: { run_in_background: true }, tool_use_id: 'tu_bg', tool_response: { status: 'completed' } });
    await h.wait((m: Msg) => m.type === 'log' && m.entry.agentId === id && m.entry.text?.k === 'log.lockLate', from);

    // 잠금을 풀고 포그라운드 소환 → 새 소환수는 bg false여야 한다(남은 bg:true 항목을 물려받지 않음)
    from = h.send({ type: 'updateRoom', roomId: 'r_lock', locks: { presets: [], rules: [] } });
    await h.wait((m: Msg) => m.type === 'rooms' && !(m.rooms.find((r: Msg) => r.id === 'r_lock')?.locks?.presets?.length), from);
    assert.equal((await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '짧게', prompt: 'y' }, tool_use_id: 'tu_fg' })).status, 204);
    from = h.messages.length;
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'sub_fg', agent_type: 'general-purpose' });
    const a = await h.agentAfter(id, (x: Msg) => x.subagents?.some((s: Msg) => s.id === 'sub_fg'), from);
    assert.equal(a.subagents.find((s: Msg) => s.id === 'sub_fg').bg, false, '포그라운드 소환수 — 늦은 소환의 bg:true를 물려받지 않는다');
  } finally {
    await h.close();
  }
});
