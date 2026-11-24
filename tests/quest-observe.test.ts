import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUEST_HEADER_RE, formatQuestHeader, parseQuestHeader, stripPasteWrapper, matchPending, linkFromPrompt, countFailures, failLimitReached,
  deriveSubStatus, deriveBlocked, syncBlocked, observe, createObserver, makeStoreHooks, NO_ATTEMPT_CODES,
} from '../server/quest-observe.js';
import type { Acc, ObsAgent, ObsQuest, ObsSub, ObsStore, ObserveCtx, Finished } from '../server/quest-observe.js';
import * as F from './quest-dev6-fakes.js';

// dev6 가짜(JS)의 추론 타입은 null·[] 그대로라 좁다. 테스트가 쓰는 모양으로 넓힌다
type TSub = ObsSub & { summary?: string; files?: string[]; nonce?: string | null };
type TQuest = Omit<ObsQuest, 'subs' | 'plan'> & {
  subs: TSub[]; participants: string[]; blockedFrom?: string | null; budgetOut?: boolean; // budgetOut: 가짜 저장소의 예산 소진 표시
  plan: { items: { key: string; deps?: string[]; abandoned?: boolean; depFailed?: boolean }[]; approved?: boolean; rev?: number };
};
type TAgent = ObsAgent & { queue: NonNullable<ObsAgent['queue']> };
type TWorld = { agents: Map<string, TAgent>; scheduled: Set<string>; agent: (id: string) => TAgent | undefined; isScheduled: (id: string) => boolean };
const makeAgent = (id: string, over: Partial<TAgent> = {}) => F.makeAgent(id, over) as TAgent;
const makeSub = (over: Partial<TSub> = {}) => F.makeSub(over) as TSub;
const makeQuest = (over: Partial<TQuest> = {}) => F.makeQuest(over) as TQuest;
const makeWorld = (agents: TAgent[] = [], opts?: { scheduledIds?: string[] }) =>
  (F.makeWorld as (a: TAgent[], o?: { scheduledIds?: string[] }) => unknown)(agents, opts) as TWorld;
// block 등의 info를 가짜의 JS 추론(null)이 아니라 ObsStore 모양으로 본다
const makeStore = (quests: TQuest[] = [], world?: TWorld) => F.makeStore(quests, world) as ReturnType<typeof F.makeStore> & ObsStore;

// 동료 a의 현재 과업이 sub s를 처리 중인 상태
const running = (s: TSub, over: Record<string, unknown> = {}) => ({ id: s.taskId || 't_' + s.id, questRef: { questId: 'q_1', subId: s.id }, ...over });
const evTypes = (r: Acc) => r.events.map((e) => e.type);
const ctxOf = (world: TWorld, over: ObserveCtx = {}): ObserveCtx => ({ agent: world.agent, scheduled: world.isScheduled, ...over });

// ───────── 머리말 (11.6) ─────────
test('머리말: format ↔ parse 왕복, 앞 공백 허용, 형식이 다르면 null', () => {
  const h = formatQuestHeader({ questId: 'q_ab', subId: 's_cd', nonce: 'n_0123abcd', roomName: "개발 '방'" });
  assert.match(h, QUEST_HEADER_RE);
  assert.deepEqual(parseQuestHeader(h + '\n본문'), { questId: 'q_ab', subId: 's_cd', nonce: 'n_0123abcd' });
  assert.deepEqual(parseQuestHeader('\n  ' + h), { questId: 'q_ab', subId: 's_cd', nonce: 'n_0123abcd' });
  assert.equal(parseQuestHeader('본문 ' + h), null, '맨 앞이 아니면 머리말이 아니다');
  assert.equal(parseQuestHeader('[퀘스트 q_ab · s_cd · n_XYZ · \'x\' 게시판]'), null, 'nonce 형식');
  assert.equal(parseQuestHeader(null), null);
  assert.equal(formatQuestHeader({ questId: 'q', subId: 's', nonce: 'n', roomName: 'a\nb' }).includes('\n'), false, '방 이름 줄바꿈은 머리말을 깨지 않는다');
});

test('D-P5 stripPasteWrapper: 감싼 경우 안쪽 글 그대로 / 안 감싼 경우 앞 공백만 / id 불일치·닫는 태그 없음·두 겹', () => {
  const inner = '[퀘스트 q_a · s_b · n_0123abcd · \'방\' 게시판]\n1\n  2\n\n3';
  assert.equal(stripPasteWrapper(`\n\n<pasted_content id="e4f7">\n${inner}\n</pasted_content id="e4f7">\n`), inner, '감싼 경우(실측 모양)');
  assert.equal(stripPasteWrapper(`<pasted_content id="0a1b">\r\n${inner}\r\n</pasted_content id="0a1b">`), inner, 'CRLF·끝 줄바꿈 없음');
  assert.equal(stripPasteWrapper('\n  짧은 의뢰\n두 줄 '), '짧은 의뢰\n두 줄 ', '안 감싼 경우: 앞 공백만 지우고 나머지는 그대로');
  const mismatch = `<pasted_content id="e4f7">\n${inner}\n</pasted_content id="ffff">\n`;
  assert.equal(stripPasteWrapper('\n' + mismatch), mismatch, 'id 불일치: 벗기지 않는다');
  const open = `<pasted_content id="e4f7">\n${inner}`;
  assert.equal(stripPasteWrapper(open), open, '닫는 태그 없음: 벗기지 않는다');
  const two = `<pasted_content id="aaaa">\n<pasted_content id="bbbb">\nx\n</pasted_content id="bbbb">\n</pasted_content id="aaaa">`;
  assert.equal(stripPasteWrapper(two), '<pasted_content id="bbbb">\nx\n</pasted_content id="bbbb">', '한 겹만');
  assert.equal(stripPasteWrapper(`<pasted_content id="XYZ">\nx\n</pasted_content id="XYZ">`), '<pasted_content id="XYZ">\nx\n</pasted_content id="XYZ">', 'id는 hex만');
  assert.equal(stripPasteWrapper(null), '');
});

test('D-P5b stripPasteWrapper 한계: 원문 끝 \\n 하나는 되살릴 수 없다("a"와 "a\\n"이 같은 모양) — trimEnd 비교는 늘 같다', () => {
  // claude 2.1.330 실측 모양(dev1): 원문 끝이 \n이 아니면 \n을 붙인 뒤 닫는 태그
  const wrap = (o: string) => `\n\n<pasted_content id="e4f7">\n${o}${o.endsWith('\n') ? '' : '\n'}</pasted_content id="e4f7">\n`;
  assert.equal(wrap('a'), wrap('a\n'), '감싼 모양이 같다');
  assert.equal(stripPasteWrapper(wrap('a\n')), 'a', '끝 \\n 하나가 빠진다');
  assert.equal(stripPasteWrapper(wrap('a\n\n')), 'a\n');
  for (const o of ['a', 'a\n', 'a\n\n', '\n\n  a  ', '  a\nb\nc\nd  ', '한글 😀\n\t탭\n\n']) {
    assert.equal(stripPasteWrapper(wrap(o)).trimEnd(), o.trimEnd(), 'trimEnd 비교 ' + JSON.stringify(o));
  }
  assert.equal(stripPasteWrapper(wrap('\n\n  a  ')), '\n\n  a  ', '안쪽 앞 줄바꿈·앞뒤 공백은 그대로');
});

test('D-P5 parseQuestHeader는 stripPasteWrapper를 거친다: 감싼 머리말도 읽고, id 불일치면 null', () => {
  const h = formatQuestHeader({ questId: 'q_ab', subId: 's_cd', nonce: 'n_0123abcd', roomName: '방' });
  const want = { questId: 'q_ab', subId: 's_cd', nonce: 'n_0123abcd' };
  assert.deepEqual(parseQuestHeader(`\n\n<pasted_content id="e4f7">\n${h}\n1\n2\n3\n</pasted_content id="e4f7">\n`), want);
  assert.deepEqual(parseQuestHeader(h + '\n1\n2'), want, '짧은 글(태그 없음)');
  assert.equal(parseQuestHeader(`<pasted_content id="e4f7">\n${h}\n</pasted_content id="ffff">`), null, 'id 불일치');
  assert.equal(parseQuestHeader(`<pasted_content id="e4f7">\n앞말\n${h}\n</pasted_content id="e4f7">`), null, '안쪽에서도 머리말은 첫 줄');
});

test('AC4-07 머리말 nonce가 pending과 다르면 연결하지 않는다(sub 변화 없음)', () => {
  const s = makeSub({ id: 's_1', nonce: 'n_0123abcd', dispatchedAt: 5 });
  const store = makeStore([makeQuest({ subs: [s] })]);
  const pending = { questId: 'q_1', subId: 's_1', nonce: 'n_0123abcd' };
  const bad = formatQuestHeader({ questId: 'q_1', subId: 's_1', nonce: 'n_ffffffff', roomName: 'r' });
  assert.equal(matchPending(parseQuestHeader(bad), pending), false);
  assert.equal(linkFromPrompt(bad, pending, store, { taskId: 't1' }), null);
  assert.equal(linkFromPrompt(formatQuestHeader({ questId: 'q_1', subId: 's_2', nonce: 'n_0123abcd', roomName: 'r' }), pending, store, { taskId: 't1' }), null, 'subId 다름');
  assert.equal(linkFromPrompt('그냥 의뢰', pending, store, { taskId: 't1' }), null);
  assert.equal(linkFromPrompt(formatQuestHeader({ ...pending, roomName: 'r' }), null, store, { taskId: 't1' }), null, 'pending 없음');
  assert.equal(store.calls.length, 0);
  assert.equal(s.taskId, null);
  const ok = linkFromPrompt(formatQuestHeader({ ...pending, roomName: 'r' }) + '\n본문', pending, store, { taskId: 't1', cwd: '/w', branch: 'b' });
  assert.equal((ok as { ok?: boolean } | null)!.ok, true);
  assert.deepEqual(store.calls, [['linkTask', 's_1', { taskId: 't1', cwd: '/w', branch: 'b' }]]);
});

// ───────── 파생 상태 (5.3, AC5) ─────────
test('AC5-01·03·04·05 파생: 큐 queued, 실행 중 working, 승인 대기 waiting, held working', () => {
  const s = makeSub({ id: 's_1' });
  const a = makeAgent('a', { queue: [{ id: 'i', questRef: { questId: 'q_1', subId: 's_1' } }] });
  assert.equal(deriveSubStatus(s, a), 'queued', 'AC5-01');
  s.dispatchedAt = 10;
  a.queue = []; a.status = 'working';
  assert.equal(deriveSubStatus(s, a), 'working', '보낸 순간부터 working(연결 전)');
  s.taskId = 't1'; a.currentTask = running(s);
  assert.equal(deriveSubStatus(s, a), 'working', 'AC5-03');
  a.status = 'waiting'; a.waitingKind = 'permission';
  assert.equal(deriveSubStatus(s, a), 'waiting', 'AC5-04');
  a.status = 'working'; a.waitingKind = null; a.currentTask.held = true;
  assert.equal(deriveSubStatus(s, a), 'working', 'AC5-05 held');
  for (const st of ['reported', 'failed', 'cancelled', 'done']) assert.equal(deriveSubStatus({ ...s, status: st }, makeAgent('a')), null, st);
  // dev2 publicQuest 전제: failed·cancelled·done은 그 과업이 아직 돌고 있어도 늘 null(저장값을 쓴다). reported만 다시 열리면 파생한다
  const busy = makeAgent('a', { status: 'waiting' });
  busy.currentTask = running(s);
  for (const st of ['failed', 'cancelled', 'done']) assert.equal(deriveSubStatus({ ...s, status: st }, busy), null, st + ' (과업 실행 중)');
  assert.equal(deriveSubStatus({ ...s, status: 'reported' }, busy), 'waiting', 'reported만 다시 열리면 파생');
  assert.equal(deriveSubStatus({ ...s, taskId: null, currentTask: null } as ObsSub, makeAgent('a', { status: 'offline' })), 'queued', '보냈지만 퇴근 → queued(대조 전)');
});

test('AC5-05 held 과업이 review로 끝나도(held 표시) sub는 working 유지, 이벤트 없음', () => {
  const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1 });
  const a = makeAgent('a', { status: 'working' });
  a.currentTask = running(s, { held: true });
  const store = makeStore([makeQuest({ subs: [s] })], makeWorld([a]));
  const r = observe(a, store, { finished: { taskId: 't1', result: 'review', held: true, questRef: { questId: 'q_1', subId: 's_1' } }, agent: () => a });
  assert.equal(s.status, 'queued');
  assert.deepEqual(r.events, []);
});

test('AC5-06 Stop → review: reported, summary·files 복사, sub.completed(system) 1건', () => {
  const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1 });
  const a = makeAgent('a');
  const world = makeWorld([a]);
  const store = makeStore([makeQuest({ subs: [s] })], world);
  const r = observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'review', summary: '요약', files: ['a.md'], questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.equal(s.status, 'reported');
  assert.equal(s.summary, '요약');
  assert.deepEqual(s.files, ['a.md']);
  assert.deepEqual(evTypes(r), ['sub.completed']);
  assert.equal(r.events[0].origin, 'system');
  assert.equal(r.events[0].roomId, 'r1');
  assert.equal(r.events[0].taskRev, 1);
  assert.ok(r.effects.some((f) => f.t === 'broadcastQuest' && f.questId === 'q_1'));
});

test('AC5-07 다시 열렸다 다시 review: 파생 working → reported 유지, taskRev+1, sub.updated 정확히 1건', () => {
  const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1, status: 'reported', taskRev: 1 });
  const a = makeAgent('a', { status: 'working' });
  a.currentTask = running(s);
  const world = makeWorld([a]);
  const store = makeStore([makeQuest({ subs: [s] })], world);
  assert.equal(deriveSubStatus(s, a), 'working', '다시 열리면 working');
  const mid = observe(a, store, ctxOf(world));
  assert.deepEqual(mid.events, [], '다시 열림 자체는 이벤트가 아니다');
  a.currentTask = null; a.status = 'idle';
  const r = observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'review', summary: '새 요약', questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.deepEqual(evTypes(r), ['sub.updated']);
  assert.equal(r.events[0].taskRev, 2);
  assert.equal(s.status, 'reported');
  assert.equal(s.taskRev, 2);
  assert.equal(s.summary, '새 요약');
});

test('AC5-08·09·10·11 실패: failCode = ev.error 원문 / interrupted·replaced → interrupted / notStarted, 모두 sub.failed', () => {
  const cases: [Finished, string, boolean][] = [
    [{ result: 'failed', error: 'x' }, 'x', true],
    [{ result: 'failed', error: 'rate_limit' }, 'rate_limit', false],
    [{ result: 'interrupted' }, 'interrupted', false],
    [{ result: 'replaced' }, 'interrupted', false],
  ];
  for (const [f, code, attempt] of cases) {
    const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1 });
    const a = makeAgent('a');
    const world = makeWorld([a]);
    const store = makeStore([makeQuest({ subs: [s] })], world);
    const r = observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', questRef: { questId: 'q_1', subId: 's_1' }, ...f } });
    assert.equal(s.status, 'failed', code);
    assert.equal(s.failCode, code);
    assert.deepEqual(evTypes(r), ['sub.failed']);
    assert.equal((r.events[0].data as { failCode?: string }).failCode, code);
    assert.equal(store.calls.find((c) => c[0] === 'subTerminal')[2].attempt, attempt, 'attempt ' + code);
  }
  // AC5-11 시작 안 됨
  const s = makeSub({ id: 's_9', dispatchedAt: 1 });
  const a = makeAgent('a');
  const world = makeWorld([a]);
  const store = makeStore([makeQuest({ subs: [s] })], world);
  const r = observe(a, store, { ...ctxOf(world), notStarted: { subId: 's_9' } });
  assert.equal(s.failCode, 'notStarted');
  assert.deepEqual(evTypes(r), ['sub.failed']);
  assert.ok(NO_ATTEMPT_CODES.has('notStarted') && NO_ATTEMPT_CODES.has('shutdown'));
});

test('늦게 온 다른 과업의 결과(taskId 다름)는 무시한다', () => {
  const s = makeSub({ id: 's_1', taskId: 't2', dispatchedAt: 1 });
  const a = makeAgent('a');
  const store = makeStore([makeQuest({ subs: [s] })], makeWorld([a]));
  const r = observe(a, store, { finished: { taskId: 't1', result: 'failed', error: 'x', questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.equal(s.status, 'queued');
  assert.deepEqual(r.events, []);
});

// ───────── 실패 횟수 (E17, AC9, D-Z2) ─────────
function failSeq(codes: string[], { keys }: { keys?: string[] } = {}) {
  const a = makeAgent('a');
  const world = makeWorld([a]);
  const q = makeQuest({ plan: { items: (keys || ['k1']).map((key) => ({ key, deps: [] })) } });
  const store = makeStore([q], world);
  const states: (string | null | undefined)[] = [];
  codes.forEach((code, i) => {
    const s = makeSub({ id: 's_' + i, planKey: keys ? keys[i] : 'k1', taskId: 't' + i, dispatchedAt: 1 });
    q.subs.push(s);
    observe(a, store, { ...ctxOf(world), finished: { taskId: 't' + i, result: 'failed', error: code, questRef: { questId: q.id, subId: s.id } } });
    states.push(q.status === 'blocked' ? q.blockedReason : q.status);
  });
  return { q, store, states };
}

test('AC9-01 x, x → 2번째 직후 blocked(repeatedFailure)', () => {
  const { q, states } = failSeq(['x', 'x']);
  assert.deepEqual(states, ['in_progress', 'repeatedFailure']);
  assert.deepEqual(q.blockedInfo, { subId: 's_1', planKey: 'k1', count: 2 });
});
test('AC9-02 x, rate_limit → in_progress 유지', () => {
  assert.deepEqual(failSeq(['x', 'rate_limit']).states, ['in_progress', 'in_progress']);
});
test('AC9-03 rate_limit, interrupted, lost → 3번째 직후 repeatedFailure', () => {
  assert.deepEqual(failSeq(['rate_limit', 'interrupted', 'lost']).states, ['in_progress', 'in_progress', 'repeatedFailure']);
});
test('AC9-04 x, rate_limit, notStarted → 3번째 repeatedFailure', () => {
  assert.deepEqual(failSeq(['x', 'rate_limit', 'notStarted']).states, ['in_progress', 'in_progress', 'repeatedFailure']);
});
test('AC9-05 차수가 바뀌면 다시 센다: 1차 x 1번 → 2차 같은 key x 1번은 blocked 아님', () => {
  const a = makeAgent('a');
  const world = makeWorld([a]);
  const q = makeQuest();
  const store = makeStore([q], world);
  const s1 = makeSub({ id: 's_a', taskId: 't1', dispatchedAt: 1 });
  q.subs.push(s1);
  observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'failed', error: 'x', questRef: { questId: q.id, subId: s1.id } } });
  q.round = 2;
  const s2 = makeSub({ id: 's_b', round: 2, taskId: 't2', dispatchedAt: 1 });
  q.subs.push(s2);
  observe(a, store, { ...ctxOf(world), finished: { taskId: 't2', result: 'failed', error: 'x', questRef: { questId: q.id, subId: s2.id } } });
  assert.equal(q.status, 'in_progress');
  assert.deepEqual(countFailures(q, 'k1'), { attempts: 1, total: 1 }, '대체 계산도 지금 차수만');
});
test('AC9-08 서로 다른 key가 각각 1번씩 실패 → blocked 아님', () => {
  assert.deepEqual(failSeq(['x', 'x'], { keys: ['k1', 'k2'] }).states, ['in_progress', 'in_progress']);
});
test('countFailures 대체 계산: failReset은 빼고, attempts는 제외 목록을 뺀다 / failLimitReached', () => {
  const q = makeQuest({ subs: [
    makeSub({ status: 'failed', failCode: 'x' }), makeSub({ status: 'failed', failCode: 'lost' }),
    makeSub({ status: 'failed', failCode: 'x', failReset: true }), makeSub({ status: 'failed', failCode: 'x', planKey: 'k2' }),
  ] });
  assert.deepEqual(countFailures(q, 'k1'), { attempts: 1, total: 2 });
  assert.equal(failLimitReached({ attempts: 2, total: 2 }), true);
  assert.equal(failLimitReached({ attempts: 1, total: 3 }), true);
  assert.equal(failLimitReached({ attempts: 1, total: 2 }), false);
});

test('AC18-20b [D-Z19] 일반 failed는 뒤 항목을 depFailed로 만들지 않는다(다른 sub·이벤트 변화 없음)', () => {
  const a = makeAgent('a');
  const world = makeWorld([a]);
  const s1 = makeSub({ id: 's_1', planKey: 'k1', taskId: 't1', dispatchedAt: 1 });
  const q = makeQuest({ plan: { items: [{ key: 'k1', deps: [] }, { key: 'k2', deps: ['k1'] }] }, subs: [s1] });
  const store = makeStore([q], world);
  const r = observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'failed', error: 'x', questRef: { questId: q.id, subId: 's_1' } } });
  assert.deepEqual(evTypes(r), ['sub.failed']);
  assert.equal(q.subs.length, 1);
  assert.equal(store.calls.filter((c) => c[0] === 'subTerminal').length, 1);
  assert.equal(q.status, 'in_progress');
});

// ───────── 취소된 퀘스트 (R2-3-09, AC10d) ─────────
test('AC10d-01 취소한 퀘스트의 sub가 중단보다 먼저 Stop(review): 보고·파일 저장, cancelled(quest) 유지, outbox 이벤트 0', () => {
  const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1, status: 'cancelled', cancelReason: 'quest' });
  const a = makeAgent('a');
  const world = makeWorld([a]);
  const store = makeStore([makeQuest({ status: 'cancelled', subs: [s] })], world);
  const r = observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'review', summary: '끝', files: ['x.txt'], questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.deepEqual(r.events, []);
  assert.equal(s.status, 'cancelled');
  assert.equal(s.cancelReason, 'quest');
  assert.equal(s.summary, '끝');
  assert.deepEqual(s.files, ['x.txt']);
  // 실패로 끝나도 이벤트 없음, 실패 횟수 판정 없음
  const r2 = observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'failed', error: 'x', questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.deepEqual(r2.events, []);
  assert.equal(store.calls.some((c) => c[0] === 'block'), false);
});

// ───────── memberPaused / memberOffline / warnings (AC9a, D-Z8, D-W1) ─────────
function twoSubs({ aOver = {}, bOver = {}, scheduledIds = [], s1 = {}, s2 = {} } = {}) {
  const a = makeAgent('a', { status: 'idle', ...aOver });
  const b = makeAgent('b', { status: 'idle', ...bOver });
  const world = makeWorld([a, b], { scheduledIds });
  const q = makeQuest({ participants: ['a', 'b'], plan: { items: [{ key: 'k1' }, { key: 'k2' }] },
    subs: [makeSub({ id: 's_1', agentId: 'a', planKey: 'k1', ...s1 }), makeSub({ id: 's_2', agentId: 'b', planKey: 'k2', ...s2 })] });
  const store = makeStore([q], world);
  return { a, b, world, q, store };
}
const PAUSED = { queuePaused: { reason: 'x', at: 1 } };
const OFF = { status: 'offline' };

test('AC9a-01 남은 sub 2건 모두 일시정지 큐 → blocked(memberPaused), info에 두 동료', () => {
  const { a, world, q, store } = twoSubs({ aOver: PAUSED, bOver: PAUSED });
  observe(a, store, ctxOf(world));
  assert.equal(q.blockedReason, 'memberPaused');
  assert.deepEqual(q.blockedInfo, { paused: ['a', 'b'], offline: [] });
  assert.equal(q.blockedFrom, 'in_progress');
});

test('AC9a-02 그중 한 동료 resumeQueue → 해제, blockedFrom으로', () => {
  const { a, world, q, store } = twoSubs({ aOver: PAUSED, bOver: PAUSED });
  observe(a, store, ctxOf(world));
  a.queuePaused = null;
  observe(a, store, ctxOf(world));
  assert.equal(q.status, 'in_progress');
  assert.ok(store.calls.some((c) => c[0] === 'unblock' && c[2] === 'memberPaused'));
});

test('AC9a-03 2건 중 1건만 paused → in_progress + warnings [{memberPaused, a}]', () => {
  const { a, world, q, store } = twoSubs({ aOver: PAUSED });
  observe(a, store, ctxOf(world));
  assert.equal(q.status, 'in_progress');
  assert.deepEqual(store.hooks.deriveWarnings(q), [{ kind: 'memberPaused', agentId: 'a', name: 'A' }]);
});

test('AC9a-04 남은 sub 전부 승인 대기 → in_progress 유지 + warnings memberWaiting', () => {
  const { a, b, world, q, store } = twoSubs({ aOver: { status: 'waiting' }, bOver: { status: 'waiting' }, s1: { taskId: 't1', dispatchedAt: 1 }, s2: { taskId: 't2', dispatchedAt: 1 } });
  a.currentTask = running(q.subs[0]); b.currentTask = running(q.subs[1]);
  observe(a, store, ctxOf(world));
  assert.equal(q.status, 'in_progress');
  assert.deepEqual(store.hooks.deriveWarnings(q).map((w) => w.kind), ['memberWaiting', 'memberWaiting']);
});

test('AC9a-05 [D-Z8] paused 1 + offline 1 → memberPaused, blockedInfo에 두 그룹', () => {
  const { a, world, q, store } = twoSubs({ aOver: PAUSED, bOver: { ...OFF, dismissedByUser: true } });
  observe(a, store, ctxOf(world));
  assert.equal(q.blockedReason, 'memberPaused');
  assert.deepEqual(q.blockedInfo, { paused: ['a'], offline: [{ id: 'b', why: 'dismissed' }] });
  assert.deepEqual(store.hooks.deriveWarnings(q), [], 'blockedInfo로 간 동료는 warnings에 두 번 나오지 않는다');
});

test('AC9a-05b offline 2 (paused 0) → memberOffline, why 구분(dismissed·crash·idle·null)', () => {
  const { a, world, q, store } = twoSubs({ aOver: { ...OFF, offlineReason: 'crash' }, bOver: { ...OFF, offlineReason: 'idle' } });
  observe(a, store, ctxOf(world));
  assert.equal(q.blockedReason, 'memberOffline');
  assert.deepEqual(q.blockedInfo!.offline, [{ id: 'a', why: 'crash' }, { id: 'b', why: 'idle' }]);
  const d = deriveBlocked({ ...q, status: 'in_progress' }, { agent: (id) => makeAgent(id, OFF) });
  assert.deepEqual((d.info!.offline as { why: string | null }[]).map((o) => o.why), [null, null]);
});

test('AC9a-05c paused 1 + offline 1 + working 1 → in_progress + warnings 2개', () => {
  const { a, b, world, q, store } = twoSubs({ aOver: PAUSED, bOver: OFF });
  const c = makeAgent('c', { status: 'working' });
  world.agents.set('c', c);
  const s3 = makeSub({ id: 's_3', agentId: 'c', planKey: 'k3', taskId: 't3', dispatchedAt: 1 });
  q.subs.push(s3); q.participants.push('c'); q.plan.items.push({ key: 'k3' });
  c.currentTask = running(s3);
  observe(a, store, ctxOf(world));
  assert.equal(q.status, 'in_progress');
  assert.deepEqual(store.hooks.deriveWarnings(q).map((w) => [w.kind, w.agentId]), [['memberPaused', 'a'], ['memberOffline', 'b']]);
  void b;
});

test('AC9a-06 StopFailure로 대기열이 멈춘 동료의 sub가 유일한 남은 sub → memberPaused', () => {
  const a = makeAgent('a', { status: 'working' });
  const world = makeWorld([a]);
  const s1 = makeSub({ id: 's_1', planKey: 'k1', taskId: 't1', dispatchedAt: 1 });
  const s2 = makeSub({ id: 's_2', planKey: 'k2' });
  const q = makeQuest({ plan: { items: [{ key: 'k1' }, { key: 'k2' }] }, subs: [s1, s2] });
  const store = makeStore([q], world);
  a.currentTask = running(s1);
  // StopFailure: 과업 failed + pauseQueue (index.js 순서: finishTask → pauseQueue → observe)
  a.currentTask = null; a.status = 'idle'; a.queuePaused = { reason: 'api', at: 1 };
  a.queue = [{ id: 'i2', questRef: { questId: 'q_1', subId: 's_2' } }];
  observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'failed', error: 'x', questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.equal(s1.status, 'failed');
  assert.equal(q.blockedReason, 'memberPaused');
});

test('AC9a-08 [D-Z7] memberPaused 중 다른 사유가 와도 사유 하나 유지, blockedFrom 그대로', () => {
  const { a, world, q, store } = twoSubs({ aOver: PAUSED, bOver: PAUSED });
  observe(a, store, ctxOf(world));
  store.block(q.id, 'budget', { used: 1 });
  assert.equal(q.blockedReason, 'memberPaused');
  assert.equal(q.blockedFrom, 'in_progress');
});

test('AC9a-09 [D-Z7] blocked(budget)에서 계속 → 해제 재판정으로 바로 memberPaused, blockedFrom 원래 상태', () => {
  const { a, world, q, store } = twoSubs({ aOver: PAUSED, bOver: PAUSED });
  store.block(q.id, 'budget', {});
  observe(a, store, ctxOf(world));
  assert.equal(q.blockedReason, 'budget', '다른 사유로 blocked 중이면 syncBlocked는 건드리지 않는다');
  store.unblock(q.id, 'budget'); // continueBudget
  assert.equal(q.blockedReason, 'memberPaused');
  assert.equal(q.blockedFrom, 'in_progress');
});

test('AC9a-10 [D-Z7] blocked(question)에 답했는데 참여 동료 0명 → 바로 noAdventurer', () => {
  const q = makeQuest({ participants: [], subs: [] });
  const store = makeStore([q], makeWorld([]));
  store.block(q.id, 'question', { question: '?' });
  store.unblock(q.id, 'question');
  assert.equal(q.blockedReason, 'noAdventurer');
});

test('AC9a-11 [D-Z20] memberPaused 중 예산 소진(사유 유지) → resumeQueue로 해제 시 바로 budget', () => {
  const { a, world, q, store } = twoSubs({ aOver: PAUSED, bOver: PAUSED });
  observe(a, store, ctxOf(world));
  q.budgetOut = true; // 가짜 저장소: budgetExhausted
  a.queuePaused = null;
  observe(a, store, ctxOf(world));
  assert.equal(q.blockedReason, 'budget');
  assert.equal(q.blockedFrom, 'in_progress');
});

test('AC9a-12 [D-Z20] memberPaused 중 어떤 planKey가 실패 한도 도달 → 해제 시 바로 repeatedFailure', () => {
  const { a, b, world, q, store } = twoSubs({ aOver: PAUSED, bOver: PAUSED });
  observe(a, store, ctxOf(world));
  // k3가 두 번 실패(퀘스트는 memberPaused 유지)
  const c = makeAgent('c'); world.agents.set('c', c); q.participants.push('c'); q.plan.items.push({ key: 'k3' });
  for (const i of [1, 2]) {
    const s = makeSub({ id: 's_f' + i, agentId: 'c', planKey: 'k3', taskId: 'tf' + i, dispatchedAt: 1 });
    q.subs.push(s);
    observe(c, store, { ...ctxOf(world), finished: { taskId: 'tf' + i, result: 'failed', error: 'x', questRef: { questId: q.id, subId: s.id } } });
  }
  assert.equal(q.blockedReason, 'memberPaused');
  b.queuePaused = null;
  observe(b, store, ctxOf(world));
  assert.equal(q.blockedReason, 'repeatedFailure');
  assert.equal(q.blockedInfo!.planKey, 'k3');
});

test('AC9a-13 [D-W1] warnings 모양 {kind, agentId, name}, 같은 동료·같은 종류는 한 번', () => {
  const a = makeAgent('a', PAUSED);
  const world = makeWorld([a, makeAgent('b', { status: 'working' })]);
  const q = makeQuest({ participants: ['a', 'b'], subs: [makeSub({ agentId: 'a', planKey: 'k1' }), makeSub({ agentId: 'a', planKey: 'k2' }), makeSub({ agentId: 'b', planKey: 'k3', taskId: 'tb', dispatchedAt: 1 })] });
  world.agent('b')!.currentTask = { id: 'tb', questRef: { questId: 'q_1', subId: q.subs[2].id } };
  const w = makeStoreHooks({ agent: world.agent, scheduled: world.isScheduled }).deriveWarnings(q);
  assert.deepEqual(w, [{ kind: 'memberPaused', agentId: 'a', name: 'A' }]);
});

// ───────── noAdventurer (E1, D-Z1, D-Z3) ─────────
test('AC8-06 참여 0명인데 진행 중 sub 1건 → 끝날 때까지 기존 상태, 끝난 뒤 noAdventurer', () => {
  const a = makeAgent('a', { status: 'working' });
  const world = makeWorld([a]);
  const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1 });
  const q = makeQuest({ participants: [], subs: [s] });
  const store = makeStore([q], world);
  a.currentTask = running(s);
  observe(a, store, ctxOf(world));
  assert.equal(q.status, 'in_progress');
  a.currentTask = null; a.status = 'idle';
  observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'review', questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.equal(q.blockedReason, 'noAdventurer');
});

test('AC8-09 마지막 참여 동료가 이동(sub 진행 중) → 진행 중엔 그대로, 끝난 뒤 noAdventurer (다른 방으로 간 동료도 questRef로 찾는다)', () => {
  const a = makeAgent('a', { status: 'working', roomId: 'r2' });
  const world = makeWorld([a]);
  const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1 });
  const q = makeQuest({ participants: [], subs: [s] });
  const store = makeStore([q], world);
  a.currentTask = running(s);
  observe(a, store, ctxOf(world));
  assert.equal(q.status, 'in_progress');
  a.currentTask = null; a.status = 'idle';
  observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'review', questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.equal(q.blockedReason, 'noAdventurer');
});

test('D-Z1 참여 0명이어도 계획 저장 전(plan 비어 있음)에는 noAdventurer가 아니다 / 해제는 참여 ≥1', () => {
  const q = makeQuest({ participants: [], plan: { items: [] }, subs: [] });
  assert.equal(deriveBlocked(q, {}).want, null);
  q.plan.items.push({ key: 'k1' });
  assert.equal(deriveBlocked(q, {}).want, 'noAdventurer');
  const store = makeStore([q], makeWorld([makeAgent('a')]));
  syncBlocked(q, store, {});
  assert.equal(q.blockedReason, 'noAdventurer');
  q.participants = ['a']; // setQuestParticipants add 뒤 저장소가 부르는 재판정과 같은 결과
  syncBlocked(q, store, { agent: (id) => makeAgent(id) });
  assert.equal(q.status, 'in_progress');
});

test('AC8-10·AC8-12 [D-Z3] 게시판이 건 noAdventurer(byBoard)는 observe·syncBlocked를 여러 번 돌려도 자동 해제되지 않는다', () => {
  const a = makeAgent('a');
  const world = makeWorld([a, makeAgent('b')]);
  const q = makeQuest({ participants: ['a', 'b'], subs: [] });
  const store = makeStore([q], world);
  store.block(q.id, 'noAdventurer', { suggestJobs: ['개발자'], byBoard: true });
  for (let i = 0; i < 3; i++) observe(a, store, ctxOf(world));
  q.participants = ['a']; // remove
  observe(a, store, ctxOf(world));
  assert.equal(q.blockedReason, 'noAdventurer');
  assert.equal(store.calls.some((c) => c[0] === 'unblock'), false);
});

// ───────── 참여 동료 출근 판정 (AC19, D-Z17) ─────────
test('AC19-04 dismissedByUser 참여 동료의 sub만 남음 → memberOffline(why dismissed)', () => {
  const d = makeAgent('d', { ...OFF, dismissedByUser: true });
  const world = makeWorld([d]);
  const q = makeQuest({ participants: ['d'], subs: [makeSub({ agentId: 'd' })] });
  const store = makeStore([q], world);
  observe(d, store, ctxOf(world));
  assert.equal(q.blockedReason, 'memberOffline');
  assert.deepEqual(q.blockedInfo!.offline, [{ id: 'd', why: 'dismissed' }]);
});

test('AC19-12·AC19-17 일시정지 참여 동료(퇴근 상태여도) → memberPaused만, memberOffline 아님', () => {
  const p = makeAgent('p', { ...OFF, ...PAUSED });
  const world = makeWorld([p]);
  const q = makeQuest({ participants: ['p'], subs: [makeSub({ agentId: 'p' })] });
  const store = makeStore([q], world);
  observe(p, store, ctxOf(world));
  assert.equal(q.blockedReason, 'memberPaused');
  assert.deepEqual(q.blockedInfo, { paused: ['p'], offline: [] });
});

test('AC19-15·AC19-20·AC19-21 [D-Z17] 퇴근 + scheduler에 있음(백오프 대기) → offline 아님, 소진 뒤에만 memberOffline', () => {
  const c = makeAgent('c', OFF);
  const world = makeWorld([c], { scheduledIds: ['c'] });
  const q = makeQuest({ participants: ['c'], subs: [makeSub({ agentId: 'c', dispatchedAt: null })] });
  const store = makeStore([q], world);
  for (let i = 0; i < 3; i++) observe(c, store, ctxOf(world));
  assert.equal(q.status, 'in_progress', '백오프 동안 blocked가 깜빡이지 않는다');
  assert.equal(store.calls.some((x) => x[0] === 'block'), false);
  world.scheduled.delete('c'); c.offlineReason = 'crash'; // onGiveUp
  observe(c, store, ctxOf(world));
  assert.equal(q.blockedReason, 'memberOffline');
  assert.deepEqual(q.blockedInfo!.offline, [{ id: 'c', why: 'crash' }]);
  // 다시 출근(사용자 출근시키기) → 해제
  c.status = 'booting'; c.offlineReason = undefined;
  observe(c, store, ctxOf(world));
  assert.equal(q.status, 'in_progress');
});

test('AC19-16 터미널 /exit → dismissedByUser 상태의 판정: memberOffline (in_progress로 멈춰 있지 않음)', () => {
  const c = makeAgent('c', { status: 'working' });
  const world = makeWorld([c]);
  const s = makeSub({ agentId: 'c', id: 's_1', taskId: 't1', dispatchedAt: 1 });
  const s2 = makeSub({ agentId: 'c', id: 's_2', planKey: 'k2' });
  const q = makeQuest({ participants: ['c'], plan: { items: [{ key: 'k1' }, { key: 'k2' }] }, subs: [s, s2] });
  const store = makeStore([q], world);
  c.currentTask = running(s);
  // onExit(코드 0, 앱이 안 시킴): finishTask(interrupted) → dismissedByUser 기록 → offline → observe
  c.currentTask = null; c.status = 'offline'; c.dismissedByUser = true;
  observe(c, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'interrupted', questRef: { questId: 'q_1', subId: 's_1' } } });
  assert.equal(s.failCode, 'interrupted');
  assert.equal(q.blockedReason, 'memberOffline');
});

test('makeStoreHooks: deriveSub는 동료를 찾아 파생, deriveBlocked는 사유가 없으면 null', () => {
  const a = makeAgent('a', { status: 'working' });
  const s = makeSub({ id: 's_1', taskId: 't1', dispatchedAt: 1 });
  a.currentTask = running(s);
  const h = makeStoreHooks({ agent: (id) => (id === 'a' ? a : undefined), scheduled: () => false });
  assert.equal(h.deriveSub(s), 'working');
  assert.equal(h.deriveBlocked(makeQuest({ subs: [s] })), null);
  assert.deepEqual(h.deriveBlocked(makeQuest({ participants: [], subs: [] })), { reason: 'noAdventurer', info: { suggestJobs: [], nonParticipants: [] } });
});

test('createObserver: 파생 상태가 바뀔 때만 broadcastQuest (같은 상태로 hook이 여러 번 와도 한 번), 인스턴스마다 따로', () => {
  const obs = createObserver();
  const a = makeAgent('a', { queue: [] });
  const world = makeWorld([a]);
  const s = makeSub({ id: 's_bc', dispatchedAt: 1, taskId: 't1' });
  const store = makeStore([makeQuest({ subs: [s] })], world);
  a.status = 'working'; a.currentTask = running(s);
  const n = (r: Acc) => r.effects.filter((f) => f.t === 'broadcastQuest').length;
  const b1 = n(obs.observe(a, store, ctxOf(world)));
  const b2 = n(obs.observe(a, store, ctxOf(world)));
  a.status = 'waiting';
  const b3 = n(obs.observe(a, store, ctxOf(world)));
  assert.deepEqual([b1, b2, b3], [1, 0, 1]);
  assert.equal(obs.size(), 1);
  assert.equal(n(createObserver().observe(a, store, ctxOf(world))), 1, '다른 인스턴스는 기록을 나누지 않는다');
  assert.equal(n(observe(a, store, ctxOf(world))), 1, '기록 없는 observe는 매번 낸다');
  a.status = 'idle'; a.currentTask = null;
  obs.observe(a, store, { ...ctxOf(world), finished: { taskId: 't1', result: 'review', questRef: { questId: 'q_1', subId: 's_bc' } } });
  assert.equal(obs.size(), 0, '종결되면 기록을 지운다');
});
