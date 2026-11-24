// recordedPrompt · promptState (기획서 v4 4.1·4.3·4.6, 0단계 실측 ① — 부록 A)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  partsOf, launchOf, makeRecord, recordOnLaunch, recordOnSessionStart, sameParts, promptState,
  publicRecordedPrompt, normalizeRecord, updateLogKey, arrivalLog, promptTargetOf,
} from '../server/recorded-prompt.js';
import { systemPromptOf, promptTextOf } from '../server/summon-args.js';
import { t } from '../public/i18n.js';
import { startServer, sleep } from './helpers/server-harness.js';
import type { Launch } from '../server/recorded-prompt.js';

type Msg = any; // WS로 오가는 메시지 (서버가 보낸 JSON)

const dev = { preset: 'developer' };
const agentOf = (o = {}) => ({ id: 'a1', name: 'dev1', job: dev, role: '', sessionId: 's1', hasHistory: false, ...o });

test('launchOf: parts는 원본 job/role, text는 summonArgs에 넘기는 값과 같다', () => {
  const a = agentOf({ role: '존댓말로' });
  const l = launchOf(a, t);
  assert.deepEqual(l.parts, { job: dev, role: '존댓말로' });
  assert.equal(l.text, systemPromptOf(a, t, { labeled: true }), '새 대화는 이름표 형식');
  assert.equal(l.labeled, true);
  const resumed = launchOf(agentOf({ role: '존댓말로', hasHistory: true }), t);
  assert.equal(resumed.text, systemPromptOf(a, t), 'unknown 대화의 resume은 예전 형식');
  assert.equal(resumed.labeled, false);
  const rl = launchOf(agentOf({ hasHistory: true, recordedPrompt: { sessionId: 's1', parts: partsOf(a), text: 'x', labeled: true } }), t);
  assert.equal(rl.labeled, true, '이름표로 기록된 대화는 resume해도 이름표');
  assert.deepEqual(partsOf({ job: dev }), { job: dev, role: '' }, 'role이 없으면 빈 문자열');
});

test('recordOnLaunch: 기록 없이 출근하면 이 실행 인자로 기록, 기록이 있으면(resume) 유지', () => {
  const a = agentOf();
  const r = recordOnLaunch(a, launchOf(a, t), 100);
  assert.deepEqual(r, { sessionId: 's1', parts: { job: dev, role: '' }, text: systemPromptOf(a, t, { labeled: true }), labeled: true, at: 100 });

  const old = makeRecord('s1', { parts: { job: dev, role: '옛 지시' }, text: 'old' }, 1);
  const resumed = agentOf({ hasHistory: true, role: '새 지시', recordedPrompt: old });
  assert.equal(recordOnLaunch(resumed, launchOf(resumed, t), 200), old, 'resume은 넘긴 인자가 무시되고 기록이 그대로 쓰인다(①-2)');
  assert.equal(recordOnLaunch(agentOf({ hasHistory: true }), launchOf(agentOf(), t)), null, '이 기능 이전의 대화는 채우지 않는다');
});

test('recordOnSessionStart: compact·clear는 그 PTY의 실행 인자로 다시 기록, startup·resume은 유지', () => {
  const old = makeRecord('s1', { parts: { job: dev, role: 'A' }, text: 'A' }, 1);
  const launch = { parts: { job: dev, role: 'B' }, text: 'B' };
  assert.deepEqual(recordOnSessionStart(old, { source: 'compact', sessionId: 's1', launch, now: 5 }), { sessionId: 's1', parts: launch.parts, text: 'B', labeled: false, at: 5 });
  assert.deepEqual(recordOnSessionStart(old, { source: 'clear', sessionId: 's2', launch, now: 6 }), { sessionId: 's2', parts: launch.parts, text: 'B', labeled: false, at: 6 }, '/clear는 새 session_id');
  // 다시 기록할 때 형식도 그 PTY의 실행 인자를 이어받는다 (resume 형식이 대화 안에서 바뀌지 않게)
  assert.equal(recordOnSessionStart(old, { source: 'compact', sessionId: 's1', launch: { ...launch, labeled: true } })!.labeled, true);
  assert.equal(recordOnSessionStart(makeRecord('s1', { ...launch, labeled: true }), { source: 'compact', sessionId: 's1', launch })!.labeled, false, '옛 형식 PTY에서 압축하면 옛 형식으로 기록');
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
  assert.equal(relaunched!.text, '🍋', '알려진 한계: 실제 기록(🍉)이 아니라 압축 때 인자가 남는다');
  assert.equal(promptState({ ...a, recordedPrompt: relaunched }), 'stale', '실제로는 current지만 stale로 보인다 (안전한 쪽: 아직 반영 안 됐다고 안내)');
});

test('promptState: current / stale / unknown', () => {
  const rec = (role: string, sessionId = 's1') => makeRecord(sessionId, { parts: { job: dev, role }, text: role }, 1);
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
  assert.deepEqual(normalizeRecord({ sessionId: 's1', parts: { job: dev }, text: '' }), { sessionId: 's1', parts: { job: dev, role: '' }, text: '', labeled: false, at: 0 });
  assert.equal(normalizeRecord({ ...r, labeled: true })!.labeled, true, 'labeled 보존');
  assert.equal(normalizeRecord({ ...r, labeled: 'yes' })!.labeled, false, 'boolean true만 인정');
  assert.equal(makeRecord('s1', { parts: {}, text: '' } as Launch).labeled, false, 'launch에 labeled가 없으면 false');
  for (const bad of [undefined, null, 'x', {}, { sessionId: 's1', text: 'x' }, { sessionId: 1, parts: {}, text: 'x' }]) assert.equal(normalizeRecord(bad), null);
});

test('updateLogKey: 거짓 안내 수정 (기획서 4.6) — unknown 대화', () => {
  assert.equal(updateLogKey(agentOf({ hasHistory: true }), { promptChanged: true, online: true }), 'log.updatedNextConversation');
  assert.equal(updateLogKey(agentOf({ hasHistory: true }), { promptChanged: true, online: false }), 'log.updatedNextConversation', '퇴근 중이어도 재출근으로는 바뀌지 않는다');
  assert.equal(updateLogKey(agentOf({ hasHistory: true, recordedPrompt: makeRecord('other', { parts: { job: dev, role: '' }, text: '' }) }), { promptChanged: true, online: true }), 'log.updatedNextConversation', '다른 대화의 기록도 unknown');
  assert.equal(updateLogKey(agentOf(), { promptChanged: true, online: true }), 'log.updatedNextShift', '기록 없는 동료는 지금 문구 유지');
  assert.equal(updateLogKey(agentOf(), { promptChanged: true, online: false }), 'log.updated');
  assert.equal(updateLogKey(agentOf({ hasHistory: true }), { promptChanged: false, online: true }), 'log.updated');
});

test('updateLogKey: 기록을 아는 대화는 지시 변경 블록이 들어간다 (1.5 계약 5.5)', () => {
  const rec = makeRecord('s1', { parts: { job: dev, role: '🍊' }, text: 'x' }, 1);
  const stale = agentOf({ hasHistory: true, role: '🍋', recordedPrompt: rec });
  assert.equal(updateLogKey(stale, { promptChanged: true, online: true }), 'log.updatedNextPrompt', '출근 중 → 다음 의뢰부터');
  assert.equal(updateLogKey(stale, { promptChanged: true, online: false }), 'log.updatedNextShift', '퇴근 중 → 다음 출근(SessionStart)부터');
  const reverted = agentOf({ hasHistory: true, role: '🍊', recordedPrompt: rec });
  assert.equal(updateLogKey(reverted, { promptChanged: true, online: true }), 'log.updatedNextPrompt', '되돌림도 다음 의뢰에 되돌림 블록');
  // 기록 없이 막 출근한 동료(첫 의뢰 전): 첫 요청 때 옛 실행 인자가 기록되고 UserPromptSubmit이 바로 덧붙인다
  const fresh = agentOf({ role: '🍋', recordedPrompt: rec });
  assert.equal(updateLogKey(fresh, { promptChanged: true, online: true }), 'log.updatedNextPrompt');
  assert.equal(updateLogKey(fresh, { promptChanged: true, online: false }), 'log.updated', '다음 출근이 새 대화');
  assert.equal(updateLogKey(stale, { promptChanged: false, online: true }), 'log.updated');
  assert.equal(t('log.updatedNextPrompt', { name: 'dev1' }, 'ko'), 'dev1의 정보를 바꿨어요 — 바뀐 직업·추가 지시는 다음 의뢰부터 적용돼요');
});

test('promptTargetOf: stale일 때만 지금 값의 이름표 본문 (계약 5.1)', () => {
  const rec = makeRecord('s1', { parts: { job: dev, role: '🍊' }, text: 'x' }, 1);
  const stale = agentOf({ hasHistory: true, role: '🍋', recordedPrompt: rec });
  assert.deepEqual(promptTargetOf(stale, t), { parts: { job: dev, role: '🍋' }, text: promptTextOf(stale, t) });
  const ko = (k: string, p?: Record<string, unknown>) => t(k, p, 'ko');
  assert.match(promptTargetOf(stale, ko)!.text, /^## 직업\n[\s\S]+\n\n## 추가 지시\n🍋$/);
  assert.equal(promptTargetOf(agentOf({ hasHistory: true, role: '🍊', recordedPrompt: rec }), t), null, 'current');
  assert.equal(promptTargetOf(agentOf({ hasHistory: true, role: '🍋' }), t), null, 'unknown은 추측해서 넣지 않는다');
});

test('arrivalLog: 따를 방 규칙이 있으면 규칙 버전과 함께 출근', () => {
  assert.deepEqual(arrivalLog(agentOf(), { roomId: 'r1', rulesRev: 2, name: '블로그팀', rules: '…' }, { fresh: true }), { icon: '🌱', key: 'log.arrivedFresh', params: { name: 'dev1' } });
  assert.equal(t('log.arrivedFresh', { name: 'dev1' }, 'ko'), 'dev1이(가) 새 대화로 출근했어요');
  assert.deepEqual(arrivalLog(agentOf(), null), { icon: '🚪', key: 'log.arrived', params: { name: 'dev1' } });
  assert.deepEqual(arrivalLog(agentOf(), { roomId: 'r1', rulesRev: 2, name: '블로그팀', rules: '…' }),
    { icon: '📏', key: 'log.arrivedWithRules', params: { name: 'dev1', room: '블로그팀', rev: 2 } });
  assert.equal(t('log.arrivedWithRules', { name: 'dev1', room: '블로그팀', rev: 2 }, 'ko'), "dev1이(가) '블로그팀' 규칙(v2)과 함께 출근했어요");
});

test('서버: 출근하면 current, 지시를 바꾸면 stale + 사실대로 안내, compact는 이 PTY의 실행 인자로 다시 기록', { timeout: 60000 }, async () => {
  const h = await startServer({ lang: 'ko' });
  try {
    const { id } = await h.hire({ name: '기록', role: '처음 지시' } as Msg);
    await h.summon(id);
    let a = await h.agentAfter(id, (x: Msg) => x.promptState === 'current');
    assert.deepEqual(a.recordedPrompt.parts, { job: { preset: 'developer' }, role: '처음 지시' });
    assert.equal(a.recordedPrompt.sessionId, undefined, 'sessionId는 화면에 보내지 않는다');
    const sid = a.sessionId;

    // 첫 과업으로 기록이 생긴 뒤 추가 지시를 바꾼다 → stale, 출근 중이라 "다음 의뢰부터"(지시 변경 블록, 1.5)
    await h.postHook(id, { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' });
    await h.postHook(id, { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '안녕' });
    await h.postHook(id, { hook_event_name: 'Stop', session_id: sid });
    await sleep(100);
    let from = h.send({ type: 'updateAgent', id, name: '기록', job: { preset: 'developer' }, hero: 'mage', role: '바꾼 지시' });
    a = await h.agentAfter(id, (x: Msg) => x.role === '바꾼 지시', from);
    assert.equal(a.promptState, 'stale');
    const logMsg = await h.wait((m: Msg) => m.type === 'log' && m.entry.agentId === id && m.entry.icon === '✏️', from);
    assert.equal(logMsg.entry.text.k, 'log.updatedNextPrompt');
    assert.equal(a.recordedPrompt.labeled, undefined, 'publicRecordedPrompt 모양은 그대로');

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
    const plain = await h.wait((m: Msg) => m.type === 'log' && m.entry.agentId === lobby.id && m.entry.text?.k?.startsWith('log.arrived'), from);
    assert.deepEqual([plain.entry.icon, plain.entry.text.k], ['🚪', 'log.arrived']);

    // 규칙 있는 방: 만들고 → 퇴근한 동료를 옮겨 다시 출근
    from = h.send({ type: 'createRoom', name: '블로그팀' });
    const room = (await h.wait((m: Msg) => m.type === 'rooms' && m.rooms.some((r: Msg) => r.name === '블로그팀'), from)).rooms.find((r: Msg) => r.name === '블로그팀');
    from = h.send({ type: 'updateRoom', roomId: room.id, rules: '결론 먼저' });
    await h.wait((m: Msg) => m.type === 'rooms' && m.rooms.some((r: Msg) => r.id === room.id && r.rulesRev === 1), from);
    await h.dismiss(lobby.id);
    from = h.send({ type: 'moveAgent', id: lobby.id, roomId: room.id });
    await h.agentAfter(lobby.id, (a: Msg) => a.roomId === room.id, from);
    from = h.messages.length;
    await h.summon(lobby.id);
    const ruled = await h.wait((m: Msg) => m.type === 'log' && m.entry.agentId === lobby.id && m.entry.text?.k?.startsWith('log.arrived'), from);
    assert.equal(ruled.entry.icon, '📏');
    assert.deepEqual(ruled.entry.text, { k: 'log.arrivedWithRules', p: { name: '로비동료', room: '블로그팀', rev: 1 } });
  } finally {
    await h.close();
  }
});

test('locksArrivalLog: 잠금과 함께 출근하면 🔒 줄, 없으면 null (3단계)', async () => {
  const { locksArrivalLog } = await import('../server/recorded-prompt.js');
  // 개수는 화면 기준: 프리셋 수 + 직접 쓴 규칙 수 (noEdit 하나 → 1개, 펼친 Edit·Write·NotebookEdit 3개가 아님)
  assert.equal(locksArrivalLog({ name: 'dev1' }, { presets: [], rules: [] }), null);
  assert.equal(locksArrivalLog({ name: 'dev1' }, undefined), null);
  assert.equal(locksArrivalLog({ name: 'dev1' }, null), null);
  assert.deepEqual(locksArrivalLog({ name: 'dev1' }, { presets: ['noEdit'], rules: [] }), { icon: '🔒', key: 'log.arrivedWithLocks', params: { name: 'dev1', count: 1 } });
  assert.deepEqual(locksArrivalLog({ name: 'dev1' }, { presets: ['noEdit', 'noShell'], rules: ['Bash(git push *)'] })!.params.count, 3);
  assert.deepEqual(locksArrivalLog({ name: 'dev1' }, { rules: ['mcp__x__y'] })!.params.count, 1);
  assert.equal(t('log.arrivedWithLocks', { name: 'dev1', count: 2 }, 'ko'), 'dev1이(가) 잠금 2개와 함께 출근했어요');
  assert.equal(t('log.arrivedWithLocks', { name: 'dev1', count: 1 }, 'en'), 'dev1 clocked in with 1 lock');
  assert.equal(t('log.arrivedWithLocks', { name: 'dev1', count: 3 }, 'en'), 'dev1 clocked in with 3 locks');
});
