// 실제 서버: 사무소 공통 규칙 주입 (업무 계획 6.1·6.2)
//  updateOffice → 로비 동료에게도 다음 의뢰에 사무소 블록 → ack → officeInjectedRecord 저장 → 재기동·출근 시 복원 → 204
//  publicAgent: officePending·officeInjected 공개, officeInjectedRecord 비공개
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { startServer, removeDir } from './helpers/server-harness.js';

type H = Awaited<ReturnType<typeof startServer>>;
// agents.json 행·ws 메시지·hook 응답 본문 (서버가 보낸 외부 JSON)
type Row = Record<string, any>;

const CWD = resolve(import.meta.dirname, '..');
const ROOMS = { officeRules: null, rooms: [{ id: 'lobby', name: null, order: 0 }] };
const RULES = '답에 과일 이름이 나오면 끝에 🍎를 붙여 주세요.';
const HEAD = /\[오츠카레 사무소 · 사무소 규칙 · v(\d+)\]/;
const RELEASE = /\[오츠카레 사무소 · 사무소 규칙 해제\]/;
const offline = { id: 'a1', name: '로비동료', job: { preset: 'developer' }, role: '', cwd: CWD, sessionId: 's1', hasHistory: true, xp: 0, createdAt: 1, queue: [] };
const ctxOf = (res: Row) => res.json.hookSpecificOutput.additionalContext;
const rowOf = async (h: H) => (await h.readData('agents.json')).find((a: Row) => a.id === 'a1');
const ups = { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: '사과 얘기 해 줘' };

test('사무소 규칙: 로비 동료에게 주입 → ack 저장(record 비공개) → 재기동 후 같은 대화로 출근하면 복원돼 204 → 지우면 해제 블록', { timeout: 60000 }, async () => {
  let h = await startServer({ data: { 'agents.json': [offline], 'rooms.json': ROOMS } });
  let dir: string | null = null;
  try {
    await h.snapshot();
    // 아무것도 없으면 204 (S1)
    assert.equal((await h.postHook('a1', ups)).status, 204);

    let from = h.send({ type: 'updateOffice', rules: RULES });
    const office = await h.wait((m: Row) => m.type === 'office', from);
    assert.equal(office.office.rulesRev, 1);

    const res = await h.postHook('a1', ups);
    assert.equal(res.status, 200);
    assert.equal(ctxOf(res).match(HEAD)[1], '1');
    assert.ok(ctxOf(res).includes(RULES));
    assert.deepEqual(Object.keys(res.json), ['hookSpecificOutput'], '본문 화이트리스트');
    assert.match(res.nonce as string, /^[0-9a-f]{16,128}$/);

    from = h.messages.length;
    assert.equal((await h.hookAck('a1', res.nonce)).status, 204);
    const pub = await h.agentAfter('a1', (a: Row) => a.officeInjected?.rulesRev === 1, from);
    assert.equal(pub.officePending, false);
    assert.ok(!('officeInjectedRecord' in pub), 'record는 공개하지 않는다');
    const row = await rowOf(h);
    assert.deepEqual({ sessionId: row.officeInjectedRecord.sessionId, rulesRev: row.officeInjectedRecord.rulesRev }, { sessionId: 's1', rulesRev: 1 });
    assert.match(row.officeInjectedRecord.text, HEAD);
    assert.equal((await h.postHook('a1', ups)).status, 204, 'ack 뒤에는 다시 넣지 않는다');

    // 재기동: 메모리 값은 사라지고 record만 남는다 → 같은 대화(resume)로 출근하면 되살아나 204
    await h.close({ keepDir: true });
    dir = h.dir;
    h = await startServer({ reuseDir: dir as never }); // 하네스(JS)는 기본값 null에서 타입이 추론된다
    await h.snapshot();
    assert.equal(h.agent('a1').officeInjected, null, '출근 전에는 메모리 값 없음');
    await h.summon('a1');
    const online = await h.agentAfter('a1', (a: Row) => a.status !== 'offline' && a.officeInjected?.rulesRev === 1);
    assert.equal(online.officePending, false);
    assert.equal((await h.postHook('a1', ups)).status, 204);

    // 규칙을 고치면 출근 중 동료는 ↻(officePending) → 다음 의뢰에 v2
    from = h.send({ type: 'updateOffice', rules: RULES + ' 바나나도요.' });
    await h.agentAfter('a1', (a: Row) => a.officePending === true, from);
    const r2 = await h.postHook('a1', ups);
    assert.equal(ctxOf(r2).match(HEAD)[1], '2');
    from = h.messages.length;
    await h.hookAck('a1', r2.nonce);
    await h.agentAfter('a1', (a: Row) => a.officeInjected?.rulesRev === 2 && !a.officePending, from);

    // 지우면 해제 블록 → ack → officeInjected null, record null → 204
    from = h.send({ type: 'updateOffice', rules: '' });
    await h.wait((m: Row) => m.type === 'office', from);
    const r3 = await h.postHook('a1', ups);
    assert.match(ctxOf(r3), RELEASE);
    from = h.messages.length;
    await h.hookAck('a1', r3.nonce);
    const cleared = await h.agentAfter('a1', (a: Row) => a.officeInjected == null && !a.officePending, from);
    assert.equal(cleared.officeInjected, null);
    assert.equal((await rowOf(h)).officeInjectedRecord ?? null, null);
    assert.equal((await h.postHook('a1', ups)).status, 204);
  } finally {
    await h.close();
    if (dir) await removeDir(dir);
  }
});
