import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  mountQuestView, renderQuests, focusQuest, openPost, onQuestAck, questsEnabled, questViewModel, questViewHTML,
  participantDefaults, postCheck, renameMessage, MODEL_RE, planGroups, timelineLine, trustActionable, trustMessage, jobLabel, postSig, budgetView, cardActions, actionMessages, noteAllowed, planRows, blockedLines, boardLine, boardRoomId, artifactHref,
} from '../public/quest-ui.js';
import { DYNAMIC_KEYS } from '../public/quest-ui.js';
import type { CardAction, PlanGroup, QAgent, QBoard, Quest, QuestState, TimelineEntry, Vars } from '../public/quest-ui.js';
import { t as i18nT } from '../public/i18n.js';
import { QB } from '../public/i18n-qb.js';

// 소스 글을 읽는다: dist/tests에서 두 단계 위 = 저장소 루트 (dist는 tsc가 다시 쓴 코드라 모양이 다르다)
const root = resolve(import.meta.dirname, '..', '..');

const makeT = (lang: string) => (key: string, p: Vars = {}) => i18nT(key, p, lang);
const tKo = makeT('ko'), tEn = makeT('en');

const agent = (id: string, extra: Partial<QAgent> = {}): QAgent => ({ id, name: id.toUpperCase(), job: 'dev', roomId: 'r1', status: 'idle', queue: [], ...extra });
const quest = (extra: Partial<Quest> = {}) => ({
  id: 'q1', roomId: 'r1', title: '신기능 소개 글', text: '다음 주 신기능 소개 글', status: 'in_progress', blockedReason: null, blockedInfo: null,
  round: 1, planFirst: true, participants: ['ann', 'bo', 'cy'], queuePos: null,
  plan: { items: [], approved: true, rev: 1 }, subs: [], budgetLeft: { assign: 23, plan: 3, turns: 38 },
  budget: { used: { assign: 7, plan: 0, turns: 2 }, limits: { assign: 30, plan: 3, turns: 40 } },
  alert: null, timeline: [], result: null, suggestJobs: [], suggestParticipants: [], rev: 5, bodyRev: 1, createdAt: 1, updatedAt: 1, ...extra,
});
// 접은 묶음 줄만 꺼낸다 (줄 하나면 실패)
const group = (g: PlanGroup | undefined) => { assert.equal(g?.kind, 'group'); return g as Extract<PlanGroup, { kind: 'group' }>; };
const ids = (acts: CardAction[]) => acts.map((a) => `${a.kind[0]}:${a.id}`);
const board = (extra: Partial<QBoard> = {}): QBoard => ({ roomId: 'r1', status: 'idle', waitingKind: null, waitingMessage: null, downReason: null, transientUntil: null, model: 'opus', modelPending: false, dirsPending: false, readScopeLimited: false, turnsToday: 12, hp: 78, ...extra });
const stateOf = (quests: Quest[], extra: Partial<QuestState> = {}): QuestState => ({
  features: { boards: true }, connected: true, rooms: [{ id: 'r1', name: '블로그팀' }],
  agents: new Map(['ann', 'bo', 'cy'].map((id) => [id, agent(id)])), boards: [board()], quests, ...extra,
});

test('옛 서버(features 없음)·꺼짐에서는 퀘스트 기능이 꺼진 것으로 본다', () => {
  for (const s of [undefined, {}, { features: {} }, { features: { boards: false } }]) {
    assert.equal(questsEnabled(s), false);
    assert.equal(questViewModel(s, 'r1'), null);
  }
  assert.equal(questsEnabled({ features: { boards: true } }), true);
  assert.equal(questViewHTML(null, tKo), '');
});

test('DOM 없이도 공개 함수는 던지지 않는다 (mount 전·null root·가짜 root)', () => {
  assert.doesNotThrow(() => { renderQuests({}); onQuestAck({ requestId: 'x', ok: true }); });
  assert.equal(focusQuest('q1'), false);
  assert.equal(openPost('r1'), false);
  const v = mountQuestView(null, {});
  assert.doesNotThrow(() => v.render());
  const fakeRoot = { hidden: true, innerHTML: '', addEventListener() {}, removeEventListener() {}, querySelector: () => null };
  const v2 = mountQuestView(fakeRoot as unknown as HTMLElement, { send() {}, t: tKo, state: {}, storage: null, roomId: () => 'r1' });
  renderQuests({}); // 옛 서버: 숨김 그대로
  assert.equal(fakeRoot.hidden, true);
  assert.equal(fakeRoot.innerHTML, '');
  renderQuests(stateOf([quest()])); // 켜짐: 그린다
  assert.equal(fakeRoot.hidden, false);
  assert.match(fakeRoot.innerHTML, /신기능 소개 글/);
  v2.destroy();
});

test('방 필터 ALL은 로비 게시판을 본다 (Q1 포함 가정)', () => {
  assert.equal(boardRoomId('all'), 'lobby');
  assert.equal(boardRoomId(undefined), 'lobby');
  assert.equal(boardRoomId('r1'), 'r1');
});

test('참여 동료 기본값: 전원 선택, 지난 선택 기억, 새 동료는 선택, 직접 퇴근은 늘 미선택 (R1-3-01, A-14)', () => {
  const ms = [agent('ann'), agent('bo'), agent('cy', { dismissedByUser: true, status: 'offline' }), agent('dan')];
  let d = participantDefaults(ms, undefined);
  assert.deepEqual([...d.checked].sort(), ['ann', 'bo', 'dan']);
  assert.equal(d.appliedMemory, false);
  // 지난번엔 ann·bo·cy를 알았고 ann만 골랐다. dan은 새로 왔다. cy는 지난번에 골랐어도 직접 퇴근이면 미선택
  d = participantDefaults(ms, { selected: ['ann', 'cy'], known: ['ann', 'bo', 'cy'] });
  assert.deepEqual([...d.checked].sort(), ['ann', 'dan']);
  assert.equal(d.appliedMemory, true);
});

test('게시 검사: 본문 필수·20,000자, 제목 80자, 참여 0명 거부(방이 비면 허용), 대기 10건, 연결 끊김', () => {
  const ms = [agent('ann')];
  assert.deepEqual(postCheck({ text: '', members: ms, checked: new Set(['ann']) }), { ok: false, reason: 'empty' });
  assert.equal(postCheck({ text: 'x'.repeat(20001), members: ms, checked: new Set(['ann']) }).reason, 'bodyLong');
  assert.equal(postCheck({ text: 'x'.repeat(20000), members: ms, checked: new Set(['ann']) }).ok, true);
  assert.equal(postCheck({ title: '가'.repeat(81), text: 'x', members: ms, checked: new Set(['ann']) }).reason, 'titleLong');
  assert.equal(postCheck({ text: 'x', members: ms, checked: new Set() }).reason, 'noPick');
  assert.equal(postCheck({ text: 'x', members: [], checked: new Set() }).ok, true); // S3
  const waiting = Array.from({ length: 10 }, (_, i) => quest({ id: `w${i}`, status: 'posted' }));
  assert.equal(postCheck({ text: 'x', members: [], quests: waiting, roomId: 'r1' }).reason, 'full');
  assert.equal(postCheck({ text: 'x', members: [], connected: false }).reason, 'offline');
  // 같은 글 → 같은 서명(requestId 재사용), 참여 순서는 무관
  const a = postSig({ roomId: 'r1', title: ' t ', text: 'x', planFirst: true, participants: ['b', 'a'] });
  assert.equal(a, postSig({ roomId: 'r1', title: 't', text: 'x ', planFirst: true, participants: ['a', 'b'] }));
  assert.notEqual(a, postSig({ roomId: 'r1', title: 't', text: 'x', planFirst: false, participants: ['a', 'b'] }));
});

test('상태별 버튼 표 (6.2) + failed 취소 (D-Z18)', () => {
  assert.deepEqual(ids(cardActions(quest({ status: 'posted' }))), ['s:edit', 's:cancel']);
  assert.deepEqual(ids(cardActions(quest({ status: 'planning', subs: [{ id: 's1', planKey: 'a', status: 'queued' }] }))), ['s:cancel']); // 배정 있으면 본문 수정 없음
  assert.deepEqual(ids(cardActions(quest({ status: 'in_progress' }))), ['s:cancel']);
  assert.deepEqual(ids(cardActions(quest({ status: 'reviewing' }), { hasText: true })), ['p:confirm', 's:reopen', 's:cancel']);
  assert.deepEqual(ids(cardActions(quest({ status: 'failed' }))), ['p:retryQuest', 's:cancel']);
  assert.deepEqual(cardActions(quest({ status: 'done' })), []);
  assert.deepEqual(cardActions(quest({ status: 'cancelled' })), []);
});

test('글이 필요한 버튼은 입력이 비면 비활성, 보내지도 않는다 (AC20)', () => {
  const rv = quest({ status: 'reviewing' });
  assert.equal(cardActions(rv, { hasText: false }).find((a) => a.id === 'reopen')!.disabled, true);
  assert.equal(cardActions(rv, { hasText: true }).find((a) => a.id === 'reopen')!.disabled, false);
  const pa = quest({ status: 'blocked', blockedReason: 'planApproval' });
  assert.equal(cardActions(pa, { hasText: false }).find((a) => a.id === 'replan')!.disabled, true);
  assert.deepEqual(actionMessages(rv, { id: 'reopen' }, { text: '  ' }), []);
  assert.deepEqual(actionMessages(pa, { id: 'replan' }, { text: '' }), []);
  assert.deepEqual(actionMessages(pa, { id: 'replan' }, { text: ' 더 짧게 ' }), [{ type: 'requestReplan', questId: 'q1', rev: 5, text: '더 짧게' }]);
  assert.deepEqual(actionMessages(rv, { id: 'reopen' }, { text: '표 추가' }), [{ type: 'reopenQuest', questId: 'q1', rev: 5, text: '표 추가' }]);
});

test('게시판에 말하기는 어느 상태에서나 addQuestNote (blocked·question만 답), done·cancelled는 막는다 (AC20, D-Z11)', () => {
  for (const status of ['posted', 'planning', 'in_progress', 'reviewing', 'failed']) {
    assert.equal(actionMessages(quest({ status }), { id: 'note' }, { text: '다크 모드로' })[0].type, 'addQuestNote', status);
    assert.equal(noteAllowed(quest({ status })), true);
  }
  for (const r of ['planApproval', 'budget', 'noAdventurer']) assert.equal(actionMessages(quest({ status: 'blocked', blockedReason: r }), { id: 'note' }, { text: 'x' })[0].type, 'addQuestNote');
  assert.equal(actionMessages(quest({ status: 'blocked', blockedReason: 'question' }), { id: 'note' }, { text: 'x' })[0].type, 'answerQuest');
  assert.equal(noteAllowed(quest({ status: 'done' })), false);
  assert.equal(noteAllowed(quest({ status: 'cancelled' })), false);
  assert.deepEqual(actionMessages(quest(), { id: 'note' }, { text: '' }), []);
});

test('결정 필요 사유별 주 버튼 (5.1)', () => {
  const B = (blockedReason: string, extra: Partial<Quest> = {}) => quest({ status: 'blocked', blockedReason, ...extra });
  assert.deepEqual(ids(cardActions(B('planApproval'), { hasText: true })), ['p:approve', 's:replan', 's:cancel']);
  assert.deepEqual(ids(cardActions(B('question'), { hasText: true })), ['p:answer', 's:cancel']);
  assert.deepEqual(ids(cardActions(B('repeatedFailure', { blockedInfo: { planKey: 'b', count: 2 } }))), ['p:retrySub', 's:skipSub', 's:cancel']);
  assert.deepEqual(ids(cardActions(B('budget'))), ['p:continueBudget', 's:cancel']);
  assert.deepEqual(ids(cardActions(B('boardStalled'))), ['p:nudge', 's:boardRestart', 's:cancel']);
  assert.deepEqual(ids(cardActions(B('boardWaiting'))), ['s:cancel']);
  // noAdventurer: 방에 동료가 없으면 `고용하기 (직업)`이 주 버튼
  const na = B('noAdventurer', { participants: [], suggestJobs: [{ job: 'researcher', count: 1 }, 'developer'] });
  const acts = cardActions(na, { members: [] });
  assert.deepEqual(acts.map((a) => [a.kind, a.id, a.job]), [['primary', 'hire', 'researcher'], ['secondary', 'hire', 'developer'], ['secondary', 'cancel', undefined]]);
  // 비참여 동료가 있으면 `참여시키기`가 주, 고용은 보조 (R3-3-05)
  const acts2 = cardActions(na, { members: [agent('dan')] });
  assert.deepEqual(acts2.map((a) => [a.kind, a.id]), [['primary', 'join'], ['secondary', 'hire'], ['secondary', 'hire'], ['secondary', 'cancel']]);
  assert.deepEqual(actionMessages(na, acts2[0]), [{ type: 'setQuestParticipants', questId: 'q1', rev: 5, add: ['dan'], remove: [] }]);
  assert.equal(blockedLines(na, { members: [agent('dan')] }).reason[0], 'qb.questUi.why.noParticipant');
  assert.equal(blockedLines(na, { members: [] }).reason[0], 'qb.questUi.why.noAdventurer');
});

test('memberPaused·memberOffline이 섞이면 `모두 재개`와 `출근시키기`를 함께 (D-Z8)', () => {
  const q = quest({ status: 'blocked', blockedReason: 'memberPaused', blockedInfo: { paused: ['bo'], offline: [{ id: 'cy', why: 'dismissed' }] } });
  const acts = cardActions(q);
  assert.deepEqual(ids(acts), ['p:resumeAll', 's:summonAll', 's:dropOffline', 's:cancel']);
  assert.deepEqual(actionMessages(q, acts[0]), [{ type: 'resumeQueue', id: 'bo' }]);
  assert.deepEqual(actionMessages(q, acts[1]), [{ type: 'summon', id: 'cy' }]);
  assert.deepEqual(actionMessages(q, acts[2]), [{ type: 'setQuestParticipants', questId: 'q1', rev: 5, add: [], remove: ['cy'] }]);
  const lines = blockedLines(q, { agents: [agent('bo'), agent('cy')], t: tKo });
  assert.equal(tKo(...lines.reason), '동료 대기열이 멈춰 있어요 (BO)');
  assert.equal(tKo(...lines.also!), '출근하지 못한 동료 (CY — 직접 퇴근시킴)'); // D-U1 Q10
  const off = quest({ status: 'blocked', blockedReason: 'memberOffline', blockedInfo: { paused: [], offline: ['cy'] } });
  assert.deepEqual(ids(cardActions(off)), ['p:summonAll', 's:dropOffline', 's:cancel']);
});

test('계획 줄: 의존 대기 ⏳, 달라짐 ✎, 다른 항목이 기대면 빼기 거부와 이유 (S2, D-Z16)', () => {
  const q = quest({
    status: 'blocked', blockedReason: 'planApproval',
    plan: { rev: 2, approved: false, items: [
      { key: 'a', title: '기능 조사', assignee: 'ann', deps: [] },
      { key: 'b', title: '스크린샷 4장', assignee: 'bo', deps: [], changed: true },
      { key: 'c', title: '초안 작성', assignee: 'cy', deps: ['a', 'b'] },
    ] },
  });
  const rows = planRows(q, { agents: [agent('ann'), agent('bo'), agent('cy')] });
  assert.deepEqual(rows.map((r) => [r.num, r.removable, r.removeBlockedBy.join(''), r.changed, r.waitDeps.join('')]), [
    ['①', false, '③', false, ''], ['②', false, '③', true, ''], ['③', true, '', false, '①②'],
  ]);
  assert.equal(blockedLines(q).todo![1].count, 2); // 승인하면 2건이 바로 시작
  // 앞 항목이 보고되면 대기가 풀린다
  const q2 = { ...q, status: 'in_progress', blockedReason: null, subs: [{ id: 's1', planKey: 'a', round: 1, agentId: 'ann', status: 'reported' }] };
  assert.deepEqual(planRows(q2)[2].waitDeps, ['②']);
  assert.equal(planRows(q2)[0].editable, false);
});

test('예산 표기: 남은 양 + 툴팁 쓴/상한, 30% 이하·budget일 때 강조 (5.2, A-15)', () => {
  let v = budgetView(quest());
  assert.deepEqual([v.assignLeft, v.turnsLeft, v.low], [23, 38, false]);
  assert.deepEqual(v.tip, { assignUsed: 7, assignMax: 30, turnsUsed: 2, turnsMax: 40, planUsed: 0, planMax: 3 });
  v = budgetView(quest({ budgetLeft: { assign: 23, plan: 3, turns: 12 } }));
  assert.equal(v.low, true);
  assert.equal(budgetView(quest({ status: 'blocked', blockedReason: 'budget' })).low, true);
  assert.equal(budgetView({}).assignLeft, null); // 예산 필드가 없는 옛 퀘스트
});

test('게시판 담당 줄: 상태·모델·오늘 턴·HP, 사용 한도 대기, 정지 사유 (AC15)', () => {
  const now = new Date(2026, 10, 22, 9, 0).getTime();
  assert.equal(boardLine(board({ status: 'working' }), { now }).key, 'working');
  assert.equal(boardLine(board({ transientUntil: now + 60000 }), { now }).key, 'rateLimit');
  assert.deepEqual(boardLine(board({ status: 'down', downReason: 'user' }), { now }), { key: 'down', icon: '🔴', reason: 'user' });
  assert.equal(boardLine(null).key, 'offline');
  const html = questViewHTML(questViewModel(stateOf([], { boards: [board({ transientUntil: now + 60000 })] }), 'r1', { now }), tKo);
  assert.match(html, /게시판 담당 ⏳ 사용 한도 대기\(다음 09:01\)/);
  assert.match(html, /opus · 오늘 턴 12 · HP 78%/);
  const down = questViewHTML(questViewModel(stateOf([], { boards: [board({ status: 'down', downReason: 'model', prevModel: 'sonnet' })] }), 'r1'), tKo);
  assert.match(down, /🔴 정지 · 모델을 쓸 수 없음/);
  assert.match(down, /data-q-act="boardStart"/);
  assert.match(down, /이전 모델로/);
  assert.match(down, /Claude Code 기본값으로/);
});

test('카드 머리줄: 차수·하위 수·남은 예산·참여자, 보류 개인 의뢰 표시 (AC15)', () => {
  const agents = new Map([['ann', agent('ann', { questOnly: true, heldPersonal: 2, status: 'working' })], ['bo', agent('bo')], ['cy', agent('cy')]]);
  const q = quest({ round: 2, subs: [{ id: 's1', planKey: 'a', round: 2, agentId: 'ann', status: 'working' }, { id: 's0', planKey: 'a', round: 1, agentId: 'ann', status: 'reported' }] });
  const html = questViewHTML(questViewModel(stateOf([q], { agents }), 'r1'), tKo);
  assert.match(html, /진행 중 · 2차 · 하위 1 · <span class="qv-budget" title="배정 쓴 7 \/ 상한 30 · 턴 쓴 2 \/ 상한 40/);
  assert.match(html, /남은 배정 23 · 남은 턴 38/);
  assert.match(html, /참여자 3/);
  assert.match(html, /ANN: 퀘스트로 출근 · 개인 의뢰 2건 보류/);
  assert.match(html, /data-q-act="releaseHeld" data-agent="ann"/);
});

test('게시 영역: 동료 상태 표시, 직접 퇴근 미선택, n/N, 지난 선택 안내 (6.3, A-14)', () => {
  const agents = new Map([
    ['ann', agent('ann')], ['bo', agent('bo', { queuePaused: { reason: 'x' } })],
    ['cy', agent('cy', { status: 'offline' })], ['dan', agent('dan', { status: 'offline', dismissedByUser: true })],
  ]);
  const m = questViewModel(stateOf([], { agents }), 'r1', { memory: { selected: ['ann', 'bo'], known: ['ann', 'bo', 'cy'] } })!;
  assert.deepEqual(m.post.members.map((x) => [x.id, x.checked, x.tag[0]]), [['ann', true, 'online'], ['bo', true, 'paused'], ['cy', false, 'offline'], ['dan', false, 'dismissed']]);
  const html = questViewHTML(m, tKo);
  assert.match(html, /DAN 🌙 <small>직접 퇴근 — 체크하면 맡길 때 출근<\/small>/);
  assert.match(html, /BO ⏸ <small>일시정지 — 재개 전까지 출근 안 함<\/small>/);
  assert.match(html, /CY 🌙 <small>퇴근 → 맡기면 출근<\/small>/);
  assert.match(html, /\(2\/4\)/);
  assert.match(html, /지난 선택<\/small> <button class="btn small" data-q-act="pickAll">전원 선택/);
  // 빈 방: 안내, 게시 가능(본문만 있으면)
  const empty = questViewModel(stateOf([], { agents: new Map() }), 'r1', { post: { text: '조사' } })!;
  assert.equal(empty.post.check.ok, true);
  assert.match(questViewHTML(empty, tKo), /이 방에 동료가 없어요/);
});

test('결과 확인: 최종 산출물·마크다운·하위 보고·다운로드 링크 (6.5)', () => {
  const q = quest({ status: 'reviewing', result: { markdown: '## 했던 것', files: [{ subId: 's3', path: 'draft.md' }] },
    subs: [{ id: 's3', planKey: 'c', round: 1, agentId: 'cy', status: 'reported', summary: '초안 완료', files: ['draft.md'], cwd: '/w', branch: 'b1' }] });
  const html = questViewHTML(questViewModel(stateOf([q]), 'r1'), tKo, { renderMarkdown: (s) => `<div class="md">${s}</div>` });
  assert.match(html, /📄 최종 산출물/);
  assert.match(html, /href="\/quest-artifacts\/q1\?sub=s3&amp;path=draft.md" download>draft.md/);
  assert.match(html, /<div class="md">## 했던 것<\/div>/);
  assert.match(html, /하위 보고 \(1\)/);
  assert.match(html, /\/w · b1/);
  assert.match(html, />퀘스트 완료</);
  assert.equal(artifactHref('q 1', null, 'a/b.md'), '/quest-artifacts/q%201?path=a%2Fb.md');
});

test('묶음 줄·카드 순서·끝난 것 접기, 실패 카드는 보인다', () => {
  const qs = [quest({ id: 'a', status: 'done', createdAt: 1 }), quest({ id: 'b', status: 'blocked', blockedReason: 'budget', createdAt: 2 }),
    quest({ id: 'c', status: 'posted', queuePos: 1, createdAt: 3 }), quest({ id: 'd', status: 'failed', createdAt: 4 }), quest({ id: 'e', status: 'reviewing', createdAt: 5 })];
  const m = questViewModel(stateOf(qs), 'r1')!;
  assert.deepEqual(m.counts, { needs: 1, active: 0, review: 1, waiting: 1, ended: 2 });
  const html = questViewHTML(m, tKo);
  const order = [...html.matchAll(/data-quest="(\w)"/g)].map((x) => x[1]);
  assert.deepEqual(order, ['b', 'e', 'c', 'd']); // done은 접힘, failed는 보인다
  assert.match(html, /게시됨 \(대기 1번째\)/);
  assert.match(html, /결정 필요 \(1\) · 진행 중 \(0\) · 검토 대기 \(1\) · 대기 \(1\)/);
  const opened = questViewHTML(questViewModel(stateOf(qs), 'r1', { ended: true }), tKo);
  assert.match(opened, /data-quest="a"/);
});

test('게시판 정지 중 게시된 카드에는 안내 줄 (6.1 표)', () => {
  const html = questViewHTML(questViewModel(stateOf([quest({ status: 'posted' })], { boards: [board({ status: 'down', downReason: 'user' })] }), 'r1'), tKo);
  assert.match(html, /게시판 담당 정지 중 — 다시 출근하면 시작/);
});

test('HTML은 이스케이프하고, 타임라인은 최근 100개만', () => {
  const tl = Array.from({ length: 130 }, (_, i) => ({ at: 1, text: `e${i}` }));
  const q = quest({ title: '<img src=x onerror=1>', timeline: tl });
  const html = questViewHTML(questViewModel(stateOf([q]), 'r1', { timeline: new Set(['q1']) }), tKo);
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /타임라인 \(100\)/);
  assert.ok(!html.includes('>e29<') && !/ e29</.test(html));
  assert.match(html, / e30</);
});

test('문구: 쓰는 키가 ko·en 사전에 모두 있고 두 언어 키·치환자가 같다', async () => {
  const mine = (lang: 'ko' | 'en') => Object.keys(QB[lang]).filter((k) => k.startsWith('qb.questUi.')).sort();
  assert.deepEqual(mine('en'), mine('ko'));
  assert.ok(mine('ko').length > 100);
  for (const k of DYNAMIC_KEYS) assert.ok(k in QB.ko, `동적 키 목록에 사전에 없는 키: ${k}`);
  const shortKeys = Object.keys(QB.ko).filter((k) => k.startsWith('qb.questUi.')).map((k) => k.slice('qb.questUi.'.length)).filter((k) => k.includes('.'));
  // 여러 상태를 그려 보고 번역 안 된 키가 남지 않는지
  const all: Quest[] = [];
  const reasons = ['planApproval', 'question', 'noAdventurer', 'repeatedFailure', 'memberPaused', 'memberOffline', 'budget', 'boardStalled', 'boardWaiting'];
  reasons.forEach((r, i) => all.push(quest({ id: `b${i}`, status: 'blocked', blockedReason: r, blockedInfo: { paused: ['bo'], offline: [{ id: 'cy', why: 'crash' }], question: '왜?', planKey: 'a' }, suggestJobs: ['dev'] })));
  ['posted', 'planning', 'in_progress', 'reviewing', 'done', 'failed', 'cancelled'].forEach((s, i) => all.push(quest({ id: `s${i}`, status: s, queuePos: 2, warnings: [{ agentId: 'bo', kind: 'memberPaused', name: 'Bo' }, { agentId: 'cy', kind: 'memberOffline' }, { agentId: 'ann', kind: 'memberWaiting' }],
    subs: ['queued', 'working', 'waiting', 'reported', 'failed', 'cancelled', 'done'].map((st, j) => ({ id: `x${j}`, planKey: 'k', status: st, cancelReason: st === 'cancelled' ? 'depFailed' : null, summary: 's', files: [] })) })));
  for (const status of ['offline', 'booting', 'idle', 'working', 'waiting', 'sleeping']) {
    for (const t of [tKo, tEn]) {
      const st = stateOf(all, { boards: [board({ status, waitingKind: 'trust', modelSource: 'room' })] });
      const html = questViewHTML(questViewModel(st, 'r1', { ended: true, menu: 'board', expanded: new Map(all.map((q) => [q.id, true])), timeline: new Set() }), t, { has: { hire: true, terminal: true, settings: true } });
      assert.ok(!html.includes('qb.questUi.'), html.match(/qb\.questUi\.[\w.]+/)?.[0] ?? '');
      // 접두사가 빠진 키(예: 'note.send')가 그대로 보이면 안 된다
      for (const k of shortKeys) assert.ok(!html.includes(`>${k}<`) && !html.includes(`"${k}"`), `번역 안 된 키: ${k}`);
    }
  }
  for (const r of ['crash', 'trust', 'model', 'user']) {
    const html = questViewHTML(questViewModel(stateOf([], { boards: [board({ status: 'down', downReason: r })] }), 'r1'), tEn);
    assert.ok(!html.includes('qb.questUi.'), r);
  }
  // 게시 불가 사유
  for (const reason of ['offline', 'noPick', 'full', 'bodyLong', 'titleLong']) assert.notEqual(tKo(`qb.questUi.post.no.${reason}`, { max: 10 }), `qb.questUi.post.no.${reason}`);
  // 코드의 고정 키
  const code = await readFile(resolve(root, 'public/quest-ui.ts'), 'utf8');
  for (const [, k] of code.matchAll(/'(qb\.questUi\.[\w.]+)'/g)) assert.ok(k in QB.ko, `사전에 없는 키: ${k}`);
});

test('QA 반려 수정: 제목 바꾸기(renameQuest, 종결 제외), 모델 id 검사 11.15, failed 기본 펼침', () => {
  assert.deepEqual(renameMessage(quest(), '  새 제목 '), { type: 'renameQuest', questId: 'q1', rev: 5, title: '새 제목' });
  // D-U5: 모든 상태(done·cancelled 포함)에서 제목을 바꿀 수 있다
  for (const status of ['posted', 'planning', 'in_progress', 'blocked', 'reviewing', 'failed', 'done', 'cancelled']) {
    const html = questViewHTML(questViewModel(stateOf([quest({ status, blockedReason: status === 'blocked' ? 'budget' : null })]), 'r1', { ended: true, expanded: new Map([['q1', true]]) }), tKo);
    assert.match(html, /data-q-act="renameStart"/, status);
  }
  const editing = questViewHTML(questViewModel(stateOf([quest()]), 'r1', { renaming: { q1: '<b>' } }), tKo);
  assert.match(editing, /<input data-q-rename maxlength="80" value="&lt;b&gt;"/);
  assert.match(editing, /data-q-act="renameSave"/);
  for (const ok of ['opus', 'claude-opus-4-1', 'us.anthropic.claude:1', 'm[1m]', 'a'.repeat(100)]) assert.ok(MODEL_RE.test(ok), ok);
  for (const bad of ['', 'a'.repeat(101), 'a b', 'a/b', 'a;b']) assert.ok(!MODEL_RE.test(bad), bad);
  const m = questViewModel(stateOf([quest({ status: 'failed' })]), 'r1')!;
  assert.equal(m.cards[0].expanded, true);
  assert.match(questViewHTML(m, tKo), />다시 시도</);
});

test('PM 결정: D-U2 게시판 확인 대기(trust 밖)는 `터미널 보기`, D-U4 슬롯 쥔 posted는 대기에 안 셈, 결과의 종결 표시', () => {
  const st = (kind: string) => stateOf([], { boards: [board({ status: 'waiting', waitingKind: kind })] });
  const perm = questViewHTML(questViewModel(st('permission'), 'r1'), tKo, { has: { terminal: true } });
  assert.match(perm, /class="btn small primary" data-q-act="boardTerminal">터미널 보기/);
  assert.ok(!perm.includes('trustYes'));
  const trust = questViewHTML(questViewModel(st('trust'), 'r1'), tKo, { has: { terminal: true } });
  assert.match(trust, /trustYes/);
  assert.ok(!/primary" data-q-act="boardTerminal"/.test(trust));
  const waiting = [...Array.from({ length: 9 }, (_, i) => quest({ id: `w${i}`, status: 'posted' })), quest({ id: 'h', status: 'posted', holdsSlot: true })];
  assert.equal(postCheck({ text: 'x', members: [], quests: waiting, roomId: 'r1' }).ok, true);
  const q = quest({ status: 'reviewing', result: { markdown: 'm', files: [] }, subs: [
    { id: 'a', planKey: 'a', round: 1, agentId: 'ann', status: 'reported', summary: 'ok', files: [] },
    { id: 'b', planKey: 'b', round: 1, agentId: 'bo', status: 'failed', files: [] },
    { id: 'c', planKey: 'c', round: 1, agentId: 'cy', status: 'cancelled', cancelReason: 'removed', files: [] }] });
  const html = questViewHTML(questViewModel(stateOf([q]), 'r1'), tKo);
  assert.match(html, /하위 보고 \(3\)/);
  assert.equal((html.match(/qv-closed">종결</g) || []).length, 2);
});

test('같은 항목 접기: 제목·내용·의존이 같은 항목 2개 이상은 `전원 동일 ×n` 한 줄, 펼치면 줄마다 (A-2)', () => {
  const items = [
    { key: 'a', title: '자기소개 써 오기', text: '3줄', assignee: 'ann', deps: [] },
    { key: 'b', title: '자기소개 써 오기', text: '3줄', assignee: 'bo', deps: [] },
    { key: 'c', title: '모아서 정리', text: '', assignee: 'cy', deps: ['a', 'b', 'd'] },
    { key: 'd', title: '자기소개 써 오기', text: '3줄', assignee: 'cy', deps: [] },
    { key: 'e', title: '자기소개 써 오기', text: '다른 내용', assignee: 'cy', deps: [] },
  ];
  const q = quest({ status: 'blocked', blockedReason: 'planApproval', plan: { rev: 1, approved: false, items },
    subs: [{ id: 's1', planKey: 'a', round: 1, agentId: 'ann', status: 'reported' }] });
  const groups = planGroups(planRows(q, { agents: [agent('ann'), agent('bo'), agent('cy')] }));
  const g1 = group(groups[0]);
  assert.deepEqual(groups.map((g) => (g.kind === 'row' ? g.row.key : `${g.id}×${g.count}`)), ['a×3', 'c', 'e']);
  assert.equal(g1.nums, '①②④');
  assert.deepEqual(g1.names, ['ANN', 'BO', 'CY']);
  assert.equal(g1.reported, 1);
  const folded = questViewHTML(questViewModel(stateOf([q]), 'r1'), tKo);
  assert.match(folded, /①②④<\/span> <span class="qv-item-title" title="3줄">자기소개 써 오기<\/span> <span class="qv-same">전원 동일 ×3<\/span> <small>ANN, BO, CY<\/small> <span class="qv-sub st-reported">보고 1\/3/);
  assert.ok(!folded.includes('data-plan-key="a"'));
  const open = questViewHTML(questViewModel(stateOf([q]), 'r1', { planOpen: new Set(['q1:a']) }), tKo);
  for (const k of ['a', 'b', 'd']) assert.match(open, new RegExp(`data-plan-key="${k}" class="qv-grouped"`));
  assert.match(open, /data-q-assign="b"/); // 펼치면 담당 바꾸기·빼기
  assert.match(questViewHTML(questViewModel(stateOf([q]), 'r1'), tEn), /same for all ×3/);
  // qa3 제안: 접힌 줄에 실패·승인 대기 수
  const q2 = { ...q, subs: [{ id: 's1', planKey: 'a', round: 1, agentId: 'ann', status: 'failed' }, { id: 's2', planKey: 'b', round: 1, agentId: 'bo', status: 'waiting' }, { id: 's3', planKey: 'd', round: 1, agentId: 'cy', status: 'failed' }] };
  const g2 = group(planGroups(planRows(q2, { agents: [agent('ann'), agent('bo'), agent('cy')] }))[0]);
  assert.deepEqual([g2.reported, g2.failed, g2.waiting], [0, 2, 1]);
  const h2 = questViewHTML(questViewModel(stateOf([q2]), 'r1'), tKo);
  assert.match(h2, /<span class="qv-sub st-failed">실패 2<\/span> <span class="qv-sub st-waiting">승인 대기 1<\/span>/);
  // PM·qa3: 접음·앞 항목 중단 수
  const q3 = { ...q, subs: [], plan: { ...q.plan, items: items.map((it) => (it.key === 'a' ? { ...it, abandoned: true } : it.key === 'b' || it.key === 'd' ? { ...it, depFailed: true } : it)) } };
  const g3 = group(planGroups(planRows(q3))[0]);
  assert.deepEqual([g3.abandoned, g3.depFailed], [1, 2]);
  const h3 = questViewHTML(questViewModel(stateOf([q3]), 'r1'), tKo);
  assert.match(h3, /<span class="qv-sub st-cancelled">접음 1<\/span> <span class="qv-sub st-failed">앞 항목 중단 2<\/span>/);
});

test('타임라인: dev2 TimelineEntry 모양을 사람이 읽는 한 줄로 (kind별 필드)', () => {
  const q = quest({ plan: { rev: 1, items: [{ key: 'a', title: '기능 조사', deps: [] }, { key: 'b', title: '스크린샷', deps: [] }] },
    subs: [{ id: 's1', planKey: 'a', round: 1, agentId: 'ann', status: 'reported' }, { id: 's2', planKey: 'b', round: 1, agentId: 'bo', status: 'cancelled' }] });
  const agents = [agent('ann'), agent('bo'), agent('cy')];
  const ctx = { q, agents, statusLabel: (st: unknown) => tKo(`qb.questUi.status.${st}`), reasonLabel: (r: unknown) => tKo(`qb.questUi.reason.${r}`) };
  const L = (e: TimelineEntry) => tKo(...timelineLine(e, ctx));
  // from·depFailed처럼 화면이 읽지 않는 필드도 그대로 온다
  const cases: [TimelineEntry & Vars, string][] = [
    [{ kind: 'posted', by: 'human' }, '게시'],
    [{ kind: 'note', by: 'human', text: '다크 모드로' }, '말하기: 다크 모드로'],
    [{ kind: 'answer', by: 'human', text: '네' }, '답: 네'],
    [{ kind: 'question', by: 'board', text: '몇 장?' }, '게시판 담당의 질문: 몇 장?'],
    [{ kind: 'boardNote', by: 'board', text: '메모' }, '게시판 메모: 메모'],
    [{ kind: 'plan', by: 'board', items: 2 }, '계획 도착 (2개 항목)'],
    [{ kind: 'plan', by: 'human', approved: true }, '계획 승인'],
    [{ kind: 'edit', by: 'human' }, '본문 수정'],
    [{ kind: 'edit', by: 'human', key: 'b', remove: true }, '② 스크린샷 빼기'],
    [{ kind: 'edit', by: 'human', key: 'a', assignee: 'cy' }, '① 기능 조사 담당 → CY'],
    [{ kind: 'edit', by: 'board', key: 'a', assignee: 'bo', from: 'ann' }, '① 기능 조사 담당 → BO'],
    [{ kind: 'assign', by: 'board', subId: 's1', agentId: 'ann', key: 'a' }, '① 기능 조사 → ANN에게 배정'],
    [{ kind: 'report', by: 'system', subId: 's1', agentId: 'ann' }, 'ANN 보고 도착 (① 기능 조사)'],
    [{ kind: 'participants', by: 'human', add: ['cy'] }, '참여: CY'],
    [{ kind: 'participants', by: 'human', remove: ['bo', 'cy'] }, '참여에서 빠짐: BO, CY'],
    [{ kind: 'budget', by: 'human', extensions: 2, turns: 61 }, '예산 계속 (2번째 · 지금까지 턴 61)'],
    [{ kind: 'title', by: 'human', title: '새 제목' }, '제목: 새 제목'],
    [{ kind: 'title', by: 'human', title: '' }, '제목 지움'],
    [{ kind: 'status', by: 'human', retry: 'a' }, '① 기능 조사 다시 맡기기'],
    [{ kind: 'status', by: 'human', skip: 'b' }, '② 스크린샷 빼고 진행'],
    [{ kind: 'status', by: 'board', abandon: 'b', depFailed: [] }, '② 스크린샷 더 진행하지 않음'],
    [{ kind: 'status', by: 'board', cancelSub: 's2' }, '② 스크린샷 하위 의뢰 취소 (BO)'],
    [{ kind: 'status', by: 'system', status: 'blocked', reason: 'budget' }, '결정 필요 · 예산'],
    [{ kind: 'status', by: 'system', status: 'reviewing' }, '→ 검토 대기'],
    [{ kind: 'mystery', text: '알 수 없음' }, '알 수 없음'],
  ];
  for (const [e, want] of cases) assert.equal(L(e), want, e.kind ?? '');
  // 카드 안에서도 그대로 보이고 번역 안 된 키가 없다 (ko·en)
  const qq = { ...q, timeline: cases.map(([e]) => ({ at: 1, ...e })) };
  for (const t of [tKo, tEn]) {
    const html = questViewHTML(questViewModel(stateOf([qq]), 'r1', { timeline: new Set(['q1']) }), t);
    assert.ok(!html.includes('qb.questUi.'), html.match(/qb\.questUi\.[\w.]+/)?.[0] ?? '');
  }
  assert.match(questViewHTML(questViewModel(stateOf([qq]), 'r1', { timeline: new Set(['q1']) }), tKo), /<li class="by-board"><time>[\d:]+<\/time> ➡ ① 기능 조사 → ANN에게 배정<\/li>/);
});

test('계획 줄: 접은 항목(abandoned)·앞 항목 중단(depFailed) 표시, ⏳ 대신 (D-Z19)', () => {
  const q = quest({ plan: { rev: 1, items: [{ key: 'a', title: 'A', deps: [], abandoned: true }, { key: 'b', title: 'B', deps: ['a'], depFailed: true }] } });
  const html = questViewHTML(questViewModel(stateOf([q]), 'r1'), tKo);
  assert.match(html, /A<\/span>\s+<span class="qv-sub st-cancelled">접음<\/span>/);
  assert.match(html, /B<\/span>\s+<span class="qv-sub st-failed">앞 항목 중단<\/span>/);
  assert.ok(!html.includes('⏳'));
});

test('방 소속: 없는 방·삭제된 방에 남은 동료는 로비 동료로 본다 (roomOfAgent = 서버 roomIdOf, qa3)', () => {
  const agents = new Map([['ann', agent('ann')], ['gone', agent('gone', { roomId: 'r9' })], ['old', agent('old', { roomId: 'rx' })], ['lob', agent('lob', { roomId: undefined })]]);
  const rooms = [{ id: 'r1', name: '블로그팀' }, { id: 'rx', name: '옛 방', deletedAt: 1 }];
  const st = stateOf([], { agents, rooms });
  assert.deepEqual(questViewModel(st, 'lobby')!.post.members.map((m) => m.id), ['gone', 'old', 'lob']);
  assert.deepEqual(questViewModel(st, 'r1')!.post.members.map((m) => m.id), ['ann']);
  assert.deepEqual(questViewModel(st, 'rx')!.post.members, []);
});

test('폴더 신뢰 승인·거절: waiting·trust일 때만 그리고 보낼 수 있다 (qa1, D-U2)', () => {
  assert.equal(trustActionable(board({ status: 'waiting', waitingKind: 'trust' })), true);
  for (const b of [board({ status: 'waiting', waitingKind: 'permission' }), board({ status: 'working', waitingKind: 'trust' }), board({ status: 'down', downReason: 'trust' }), board({ status: 'idle' }), null, undefined]) {
    assert.equal(trustActionable(b), false, JSON.stringify(b));
    const html = questViewHTML(questViewModel(stateOf([], { boards: b ? [b] : [] }), 'r1'), tKo, { has: { terminal: true } });
    assert.ok(!html.includes('trustYes') && !html.includes('trustNo'), JSON.stringify(b));
  }
  const html = questViewHTML(questViewModel(stateOf([], { boards: [board({ status: 'waiting', waitingKind: 'trust' })] }), 'r1'), tKo);
  assert.match(html, /data-q-act="trustNo" data-room="r1"/);
  assert.deepEqual(trustMessage('r1', false), { type: 'boardTrust', roomId: 'r1', accept: false });
});

test('걸어 보기 수정: 질문 카드 답하기 1개, 직업 이름 번역, 펼친 묶음 줄은 제목 없이, 게시 영역 접기 (B2·B3·B5·D-U9)', () => {
  // B2
  const qq = quest({ status: 'blocked', blockedReason: 'question', blockedInfo: { question: '몇 장?' } });
  const hq = questViewHTML(questViewModel(stateOf([qq]), 'r1', { notes: { q1: '4장' } }), tKo);
  assert.equal((hq.match(/>답하기</g) || []).length, 1);
  assert.ok(!hq.includes('data-q-act="note"'));
  assert.match(hq, /data-act-id="answer"/);
  // B3: 기본 직업은 번역, 직접 만든 직업 이름은 그대로
  assert.equal(jobLabel('researcher', tKo), tKo('class.researcher'));
  assert.notEqual(jobLabel('researcher', tKo), 'researcher');
  assert.equal(jobLabel('바리스타', tKo), '바리스타');
  const na = quest({ status: 'blocked', blockedReason: 'noAdventurer', participants: [], suggestJobs: ['researcher', '바리스타'] });
  const hn = questViewHTML(questViewModel(stateOf([na], { agents: new Map() }), 'r1'), tKo, { has: { hire: true } });
  assert.ok(!/필요: researcher|고용하기 \(researcher\)/.test(hn), hn.match(/필요:[^<]*/)?.[0] ?? '');
  assert.ok(hn.includes(`필요: ${tKo('class.researcher')} / 바리스타`));
  assert.ok(hn.includes(`고용하기 (${tKo('class.researcher')})`));
  assert.match(questViewHTML(questViewModel(stateOf([na], { agents: new Map() }), 'r1'), tEn), new RegExp(`Needed: ${tEn('class.researcher')}`));
  // B5
  const items = ['a', 'b'].map((key) => ({ key, title: '같은 일', text: 't', assignee: null, deps: [] }));
  const hg = questViewHTML(questViewModel(stateOf([quest({ plan: { rev: 1, items } })]), 'r1', { planOpen: new Set(['q1:a']) }), tKo);
  assert.equal((hg.match(/같은 일/g) || []).length, 1);
  assert.match(hg, /data-plan-key="a" class="qv-grouped"><span class="qv-num">①<\/span> /);
  // D-U9: 카드가 있으면 접힘, 펼치면(postOpen) 열림, 초안이 있으면 열림, 카드가 없으면 열림
  const withCard = (ui = {}) => questViewHTML(questViewModel(stateOf([quest()]), 'r1', ui), tKo);
  assert.match(withCard(), /class="qv-post collapsed"><button class="btn small primary" data-q-act="postOpen">＋ 새 퀘스트/);
  assert.ok(!withCard().includes('data-q-field="text"'));
  assert.match(withCard({ postOpen: true }), /data-q-field="text"/);
  assert.match(withCard({ postOpen: true }), /data-q-act="postClose">접기/);
  assert.match(withCard({ post: { text: '쓰던 글' } }), /data-q-field="text"/);
  assert.match(questViewHTML(questViewModel(stateOf([]), 'r1'), tKo), /data-q-field="text"/);
  // 끝난 카드만 있고 접혀 있으면 펼친 채
  assert.match(questViewHTML(questViewModel(stateOf([quest({ status: 'done' })]), 'r1'), tKo), /data-q-field="text"/);
});

test('✎ 지난 계획과 달라짐은 계획 확인(blocked planApproval) 중에만 (D-U11)', () => {
  const items = [{ key: 'a', title: 'A', deps: [], changed: true }, { key: 'b', title: 'B', deps: [] }];
  const at = (extra: Partial<Quest>) => questViewHTML(questViewModel(stateOf([quest({ plan: { rev: 2, items }, ...extra })]), 'r1', { ended: true, expanded: new Map([['q1', true]]) }), tKo);
  assert.match(at({ status: 'blocked', blockedReason: 'planApproval' }), /✎ 지난 계획과 달라짐/);
  for (const extra of [{ status: 'in_progress' }, { status: 'reviewing' }, { status: 'done' }, { status: 'blocked', blockedReason: 'budget' }]) {
    assert.ok(!at(extra).includes('지난 계획과 달라짐'), JSON.stringify(extra));
  }
});

test('머리에는 방 제목 없이 게시판 담당 줄만 (D-U12, 패널 제목과 겹치지 않게)', () => {
  const html = questViewHTML(questViewModel(stateOf([]), 'r1'), tKo);
  assert.match(html, /^<header class="qv-head"><div class="qv-board"/);
  assert.ok(!html.includes('<h3>') && !html.includes("'블로그팀' 퀘스트"));
  assert.match(html, /게시판 담당 🟢 대기/);
});

test('index.html: 퀘스트 보기는 팝업(#quest-dialog) 안 · 컨테이너는 기본으로 숨김 · 의뢰 패널에 📜 탭 없음', async () => {
  const html = await readFile(resolve(root, 'public/index.html'), 'utf8');
  assert.ok(!html.includes('id="order-view-quest"'), '의뢰 패널의 퀘스트 보기 전환 버튼은 없다 (길드 📜를 누른다)');
  assert.match(html, /<dialog id="quest-dialog" class="modal term-modal quest-modal">[\s\S]*?<div class="quest-body" id="quest-body" hidden><\/div>\s*<\/dialog>/);
  assert.match(html, /href="\/quest\.css"/);
  assert.match(html, /<dialog id="board-settings-dialog"/);
});
