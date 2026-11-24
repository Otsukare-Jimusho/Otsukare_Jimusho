// 실제 서버: 주입이 너무 길어 지시 부분이 다음 의뢰로 밀릴 때 (PM 11-20, qa D3-1)
//  최악 SessionStart(지시 꽉 참 + 사무소 + 방) → 지시만 빠지고(offer.deferred ['prompt']) ack 때 promptInjected·record를 비운다
//  → 화면에 ↻(promptPending) → 다음 UserPromptSubmit이 지시 블록을 보내고 ack 뒤 pending 해소
//  비우지 않으면: 이 대화가 이미 같은 지시를 받았다는 기록이 남아 samePrompt가 같다고 보고 다시 보내지 않는다(qa 지적)
//  하네스 메모: Windows fake-claude.cmd는 cmd.exe 명령줄 8,191자 제한이 있어, 긴 지시로 바로 출근시키지 않고
//  짧은 지시로 출근한 뒤 지시를 길게 고친다(= 실행 인자는 옛 지시 → stale). 실제 앱(claude.exe)은 이 제한이 없다
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server-harness.js';

type H = Awaited<ReturnType<typeof startServer>>;
// agents.json 행·ws 메시지·hook 응답 본문 (서버가 보낸 외부 JSON)
type Row = Record<string, any>;
// 실제로 띄운 실행 인자의 세션 id(출근 메시지가 늦게 와도 옛 sessionId를 쓰지 않게 — 고용 직후 경합)
const sidOf = (run: Row) => { const a = run?.argv ?? []; const i = a.indexOf('--session-id'); return i >= 0 ? a[i + 1] : a[a.indexOf('--resume') + 1]; };

const JOB = { name: '긴직업', prompt: 'j'.repeat(2000) };
const ROLE = 'r'.repeat(2000);
const ROOMS = {
  officeRules: { rules: 'O'.repeat(2000), rulesRev: 1, prevRules: null, history: [] },
  rooms: [
    { id: 'lobby', name: null, order: 0 },
    { id: 'r_big', name: '큰방', rules: 'R'.repeat(2900), rulesRev: 1, prevRules: '', order: 1, createdAt: 1, deletedAt: null },
  ],
};
const CHANGE = '직업·추가 지시 변경]';
const ctxOf = (res: Row) => res.json.hookSpecificOutput.additionalContext;

test('최악 SessionStart: 지시가 빠지면 ack 때 promptInjected·record를 비워 ↻ → 다음 UserPromptSubmit에서 지시 전달·ack 후 해소', { timeout: 60000 }, async () => {
  const h = await startServer({ data: { 'rooms.json': ROOMS } });
  try {
    await h.snapshot();
    const { id, run } = await h.hire({ name: '긴지시', roomId: 'r_big', role: '짧은 지시' } as Parameters<H['hire']>[0]); // 나머지 필드는 ...rest로 넘어간다
    const sid = sidOf(run);
    const rowOf = async () => (await h.readData('agents.json')).find((a: Row) => a.id === id);
    const hook = (ev: Row) => h.postHook(id, { session_id: sid, ...ev });
    const ackAfter = async (res: Row, pred: (a: Row) => boolean) => { const from = h.messages.length; assert.equal((await h.hookAck(id, res.nonce)).status, 204); return h.agentAfter(id, pred, from); };

    // 1) 첫 시작: 사무소·방만(지시는 실행 인자 그대로라 current)
    const start = await hook({ hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(start.status, 200);
    assert.ok(!ctxOf(start).includes(CHANGE));
    await ackAfter(start, (a: Row) => a.officeInjected?.rulesRev === 1 && !a.rulesPending);

    // 2) 출근 중 지시를 꽉 채워 고친다 → stale → 다음 의뢰에 지시 블록(단독이면 한도 안) → ack: 이 대화가 지금 지시를 받았다
    let from = h.send({ type: 'updateAgent', id, name: '긴지시', job: JOB, hero: 'mage', role: ROLE });
    await h.agentAfter(id, (a: Row) => a.role === ROLE && a.promptPending === true, from);
    const first = await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일 1' });
    assert.ok(ctxOf(first).includes(CHANGE));
    const got = await ackAfter(first, (a: Row) => a.promptInjected != null);
    assert.equal(got.promptPending, false);
    assert.equal((await rowOf()).promptInjectedRecord.sessionId, sid);

    // 3) 최악 SessionStart(resume, 같은 대화): 세 부분을 다 다시 넣어야 하는데 합치면 9,800자를 넘는다 → 지시가 빠진다
    const ss = await hook({ hook_event_name: 'SessionStart', source: 'resume' });
    assert.equal(ss.status, 200);
    const text = ctxOf(ss);
    assert.ok(text.length <= 9800, `길이 ${text.length}`);
    assert.ok(!text.includes(CHANGE), '지시 블록은 이번에 빠졌다');
    assert.ok(text.includes('R'.repeat(50)) && text.includes('O'.repeat(50)), '방·사무소는 들어갔다');
    const after = await ackAfter(ss, (a: Row) => a.promptInjected == null);
    assert.equal(after.promptPending, true, '↻ 지시 대기로 보인다');
    assert.equal(after.rulesPending, false);
    assert.equal(after.officePending, false);
    assert.equal((await rowOf()).promptInjectedRecord ?? null, null, 'record도 비웠다(재기동해도 "받음"으로 되살아나지 않는다)');

    // 4) 다음 의뢰: 남은 지시 블록이 간다 → ack 뒤 해소
    const ups = await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일 2' });
    assert.equal(ups.status, 200);
    assert.ok(ctxOf(ups).includes(CHANGE), '지시 블록 전달');
    assert.ok(ctxOf(ups).includes(ROLE.slice(0, 100)));
    const done = await ackAfter(ups, (a: Row) => a.promptInjected != null);
    assert.equal(done.promptPending, false, 'ack 뒤 해소');
    assert.equal(done.promptInjected.parts.role, ROLE);
    assert.equal((await rowOf()).promptInjectedRecord.sessionId, sid);
    assert.equal((await hook({ hook_event_name: 'UserPromptSubmit', prompt: '일 3' })).status, 204, '그다음은 무출력');
  } finally {
    await h.close();
  }
});
