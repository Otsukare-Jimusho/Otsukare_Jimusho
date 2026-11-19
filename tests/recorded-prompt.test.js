// recordedPrompt · promptState (기획서 v4 4.1·4.3·4.6, 0단계 실측 ① — 부록 A)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  partsOf, launchOf, makeRecord, recordOnLaunch, recordOnSessionStart, sameParts, promptState,
  publicRecordedPrompt, normalizeRecord, updateLogKey, arrivalLog,
} from '../server/recorded-prompt.js';
import { systemPromptOf } from '../server/summon-args.js';
import { t } from '../public/i18n.js';
import { startServer, sleep } from './helpers/server-harness.js';

const dev = { preset: 'developer' };
const agentOf = (o = {}) => ({ id: 'a1', name: 'dev1', job: dev, role: '', sessionId: 's1', hasHistory: false, ...o });

test('launchOf: parts는 원본 job/role, text는 summonArgs에 넘기는 값과 같다', () => {
  const a = agentOf({ role: '존댓말로' });
  const l = launchOf(a, t);
  assert.deepEqual(l.parts, { job: dev, role: '존댓말로' });
  assert.equal(l.text, systemPromptOf(a, t));
  assert.deepEqual(partsOf({ job: dev }), { job: dev, role: '' }, 'role이 없으면 빈 문자열');
});

test('recordOnLaunch: 기록 없이 출근하면 이 실행 인자로 기록, 기록이 있으면(resume) 유지', () => {
  const a = agentOf();
  const r = recordOnLaunch(a, launchOf(a, t), 100);
  assert.deepEqual(r, { sessionId: 's1', parts: { job: dev, role: '' }, text: systemPromptOf(a, t), at: 100 });

  const old = makeRecord('s1', { parts: { job: dev, role: '옛 지시' }, text: 'old' }, 1);
  const resumed = agentOf({ hasHistory: true, role: '새 지시', recordedPrompt: old });
  assert.equal(recordOnLaunch(resumed, launchOf(resumed, t), 200), old, 'resume은 넘긴 인자가 무시되고 기록이 그대로 쓰인다(①-2)');
  assert.equal(recordOnLaunch(agentOf({ hasHistory: true }), launchOf(agentOf(), t)), null, '이 기능 이전의 대화는 채우지 않는다');
});

test('recordOnSessionStart: compact·clear는 그 PTY의 실행 인자로 다시 기록, startup·resume은 유지', () => {
  const old = makeRecord('s1', { parts: { job: dev, role: 'A' }, text: 'A' }, 1);
  const launch = { parts: { job: dev, role: 'B' }, text: 'B' };
  assert.deepEqual(recordOnSessionStart(old, { source: 'compact', sessionId: 's1', launch, now: 5 }), { sessionId: 's1', parts: launch.parts, text: 'B', at: 5 });
  assert.deepEqual(recordOnSessionStart(old, { source: 'clear', sessionId: 's2', launch, now: 6 }), { sessionId: 's2', parts: launch.parts, text: 'B', at: 6 }, '/clear는 새 session_id');
  for (const source of ['startup', 'resume', 'fork', undefined]) assert.equal(recordOnSessionStart(old, { source, sessionId: 's1', launch }), old, String(source));
  assert.equal(recordOnSessionStart(null, { source: 'resume', sessionId: 's1', launch }), null);
  assert.equal(recordOnSessionStart(old, { source: 'compact', sessionId: 's1', launch: undefined }), old, '실행 인자를 모르면(PTY 없음) 바꾸지 않는다');
});

test('알려진 한계: 압축 직후 요청 없이 퇴근하면 실제로는 다음 출근 인자로 기록되지만, 여기서는 압축 때 인자를 기록해 둔다', () => {
  // 0단계 ① 보완(부록 A): 다시 기록되는 시점은 "압축 뒤 첫 API 요청"이고, 그 요청을 보내는 프로세스의 인자를 쓴다.
  // 앱 PTY는 압축과 다음 요청이 같은 프로세스라 맞지만, 아래 순서에서는 실제(🍉)와 여기 기록(🍋)이 어긋난다.
  const lemonLaunch = { parts: { job: dev, role: '🍋' }, text: '🍋' };
  const compacted = recordOnSessionStart(makeRecord('s1', { parts: { job: dev, role: '🍊' }, text: '🍊' }), { source: 'compact', sessionId: 's1', launch: lemonLaunch });
  // 요청 없이 퇴근 → 추가 지시를 🍉로 바꾸고 다시 출근(resume): 실제 스냅샷은 🍉로 기록된다
  const a = agentOf({ hasHistory: true, role: '🍉', recordedPrompt: compacted });
  const relaunched = recordOnLaunch(a, launchOf(a, t));
  assert.equal(relaunched.text, '🍋', '알려진 한계: 실제 기록(🍉)이 아니라 압축 때 인자가 남는다');
  assert.equal(promptState({ ...a, recordedPrompt: relaunched }), 'stale', '실제로는 current지만 stale로 보인다 (안전한 쪽: 아직 반영 안 됐다고 안내)');
});

test('promptState: current / stale / unknown', () => {
  const rec = (role, sessionId = 's1') => makeRecord(sessionId, { parts: { job: dev, role }, text: role }, 1);
  assert.equal(promptState(agentOf({ recordedPrompt: rec('') })), 'current');
  assert.equal(promptState(agentOf({ role: '바꿈', recordedPrompt: rec('') })), 'stale', '추가 지시를 바꾸면 stale');
  assert.equal(promptState(agentOf({ job: { preset: 'writer' }, recordedPrompt: rec('') })), 'stale', '직업을 바꾸면 stale');
  assert.equal(promptState(agentOf()), 'unknown', 'S4: 필드가 없으면 unknown');
  assert.equal(promptState(agentOf({ recordedPrompt: rec('', 'other') })), 'unknown', '다른 대화의 기록이면 unknown');
  // 사용자 직업은 키 순서가 달라도 같은 값이다
  assert.ok(sameParts({ job: { name: '번역가', prompt: 'p' }, role: '' }, { job: { prompt: 'p', name: '번역가' } }));
  assert.ok(!sameParts({ job: { name: '번역가', prompt: 'p' } }, { job: { name: '번역가', prompt: 'q' } }));
});

test('promptState는 text가 아니라 parts로 비교한다 (언어를 바꿔도 stale이 아니다)', () => {
  const a = agentOf();
  const r = makeRecord('s1', { parts: partsOf(a), text: 'English job prompt' }, 1);
  assert.equal(promptState({ ...a, recordedPrompt: r }), 'current');
});

test('공개 값과 저장값 정규화', () => {
  const r = makeRecord('s1', { parts: { job: dev, role: 'x' }, text: 'x' }, 9);
  assert.deepEqual(publicRecordedPrompt(r), { parts: { job: dev, role: 'x' }, text: 'x', at: 9 }, 'sessionId는 내보내지 않는다(계약 3.5)');
  assert.equal(publicRecordedPrompt(null), null);
  assert.deepEqual(normalizeRecord(r), r);
  assert.deepEqual(normalizeRecord({ sessionId: 's1', parts: { job: dev }, text: '' }), { sessionId: 's1', parts: { job: dev, role: '' }, text: '', at: 0 });
  for (const bad of [undefined, null, 'x', {}, { sessionId: 's1', text: 'x' }, { sessionId: 1, parts: {}, text: 'x' }]) assert.equal(normalizeRecord(bad), null);
});

test('updateLogKey: 거짓 안내 수정 (기획서 4.6)', () => {
  assert.equal(updateLogKey(agentOf({ hasHistory: true }), { promptChanged: true, online: true }), 'log.updatedNextConversation');
  assert.equal(updateLogKey(agentOf({ hasHistory: true }), { promptChanged: true, online: false }), 'log.updatedNextConversation', '퇴근 중이어도 재출근으로는 바뀌지 않는다');
  assert.equal(updateLogKey(agentOf(), { promptChanged: true, online: true }), 'log.updatedNextShift', '기록 없는 동료는 지금 문구 유지');
  assert.equal(updateLogKey(agentOf(), { promptChanged: true, online: false }), 'log.updated');
  assert.equal(updateLogKey(agentOf({ hasHistory: true }), { promptChanged: false, online: true }), 'log.updated');
});

test('arrivalLog: 따를 방 규칙이 있으면 규칙 버전과 함께 출근', () => {
  assert.deepEqual(arrivalLog(agentOf(), null), { icon: '🚪', key: 'log.arrived', params: { name: 'dev1' } });
  assert.deepEqual(arrivalLog(agentOf(), { roomId: 'r1', rulesRev: 2, name: '블로그팀', rules: '…' }),
    { icon: '📜', key: 'log.arrivedWithRules', params: { name: 'dev1', room: '블로그팀', rev: 2 } });
  assert.equal(t('log.arrivedWithRules', { name: 'dev1', room: '블로그팀', rev: 2 }, 'ko'), "dev1이(가) '블로그팀' 규칙(v2)과 함께 출근했어요");
});

test('서버: 출근하면 current, 지시를 바꾸면 stale + 사실대로 안내, compact는 이 PTY의 실행 인자로 다시 기록', { timeout: 60000 }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '기록', role: '처음 지시' });
    await h.summon(id);
    let a = await h.agentAfter(id, (x) => x.promptState === 'current');
    assert.deepEqual(a.recordedPrompt.parts, { job: { preset: 'developer' }, role: '처음 지시' });
    assert.equal(a.recordedPrompt.sessionId, undefined, 'sessionId는 화면에 보내지 않는다');
    const sid = a.sessionId;

    // 첫 과업으로 기록이 생긴 뒤 추가 지시를 바꾼다 → stale, "새 대화 또는 정리될 때" 안내
    await h.postHook(id, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    await h.postHook(id, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '안녕' });
    await h.postHook(id, { hook_event_name: 'Stop', session_id: sid });
    await sleep(100);
    let from = h.send({ type: 'updateAgent', id, name: '기록', job: { preset: 'developer' }, hero: 'mage', role: '바꾼 지시' });
    a = await h.agentAfter(id, (x) => x.role === '바꾼 지시', from);
    assert.equal(a.promptState, 'stale');
    const logMsg = await h.wait((m) => m.type === 'log' && m.entry.agentId === id && m.entry.icon === '✏️', from);
    assert.equal(logMsg.entry.text.k, 'log.updatedNextConversation');

    // 같은 PTY에서 압축 → 그 PTY의 실행 인자(처음 지시)로 다시 기록된다 → 저장값과 여전히 다르다
    from = h.messages.length;
    await h.postHook(id, { hook_event_name: 'SessionStart', session_id: sid, source: 'compact' });
    a = await h.agentAfter(id, () => true, from);
    assert.equal(a.recordedPrompt.parts.role, '처음 지시', 'compact는 바뀐 저장값이 아니라 이 PTY의 실행 인자로 기록');
    assert.equal(a.promptState, 'stale');
  } finally {
    await h.close();
  }
});

test('서버: 규칙 있는 방의 동료는 "규칙(vN)과 함께 출근", 로비 동료는 기존 출근 로그', { timeout: 60000 }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    // 로비(규칙 없음): 기존 로그 그대로
    let from = h.messages.length;
    const lobby = await h.hire({ name: '로비동료' });
    const plain = await h.wait((m) => m.type === 'log' && m.entry.agentId === lobby.id && m.entry.text?.k?.startsWith('log.arrived'), from);
    assert.deepEqual([plain.entry.icon, plain.entry.text.k], ['🚪', 'log.arrived']);

    // 규칙 있는 방: 만들고 → 퇴근한 동료를 옮겨 다시 출근
    from = h.send({ type: 'createRoom', name: '블로그팀' });
    const room = (await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.name === '블로그팀'), from)).rooms.find((r) => r.name === '블로그팀');
    from = h.send({ type: 'updateRoom', roomId: room.id, rules: '결론 먼저' });
    await h.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.id === room.id && r.rulesRev === 1), from);
    await h.dismiss(lobby.id);
    from = h.send({ type: 'moveAgent', id: lobby.id, roomId: room.id });
    await h.agentAfter(lobby.id, (a) => a.roomId === room.id, from);
    from = h.messages.length;
    await h.summon(lobby.id);
    const ruled = await h.wait((m) => m.type === 'log' && m.entry.agentId === lobby.id && m.entry.text?.k?.startsWith('log.arrived'), from);
    assert.equal(ruled.entry.icon, '📜');
    assert.deepEqual(ruled.entry.text, { k: 'log.arrivedWithRules', p: { name: '로비동료', room: '블로그팀', rev: 1 } });
  } finally {
    await h.close();
  }
});
