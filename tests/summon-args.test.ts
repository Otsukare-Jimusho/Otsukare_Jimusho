import test from 'node:test';
import assert from 'node:assert/strict';
import { summonArgs, systemPromptOf, promptTextOf, labeledFor } from '../server/summon-args.js';
import { jobPrompt } from '../server/jobs.js';
import { t } from '../public/i18n.js';

const settings = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node emit.js' }] }] } };

test('systemPromptOf: 직업 지시와 추가 지시를 줄바꿈으로 잇고, 빈 값은 뺀다', () => {
  const a = { job: { preset: 'writer' }, role: '존댓말로' };
  assert.equal(systemPromptOf(a, t), `${jobPrompt(a.job, t)}\n존댓말로`);
  assert.equal(systemPromptOf({ job: { preset: 'writer' }, role: '' }, t), jobPrompt({ preset: 'writer' }, t));
  assert.equal(systemPromptOf({ job: { name: '번역가', prompt: '' }, role: '' }, t), [jobPrompt({ name: '번역가', prompt: '' }, t)].filter(Boolean).join('\n'));
});

test('summonArgs: 기록이 없으면 --session-id(이름표 형식), 있으면 --resume(예전 형식)', () => {
  const a = { name: 'dev1', job: { preset: 'writer' }, role: '', sessionId: 'sid-1', hasHistory: false };
  const base = (text: string) => ['--settings', JSON.stringify(settings), '--append-system-prompt', text, '-n', 'dev1'];
  assert.deepEqual(summonArgs(a, { settings, t }), [...base(systemPromptOf(a, t, { labeled: true })), '--session-id', 'sid-1']);
  assert.deepEqual(summonArgs({ ...a, hasHistory: true }, { settings, t }), [...base(systemPromptOf(a, t)), '--resume', 'sid-1']);
});

const ko = (k: string, p?: Record<string, unknown>) => t(k, p, 'ko');
const en = (k: string, p?: Record<string, unknown>) => t(k, p, 'en');

test('systemPromptOf labeled: ## 직업 / ## 추가 지시 이름표, 추가 지시가 없으면 그 절은 뺀다 (계약 5.4)', () => {
  const job = { preset: 'developer' };
  assert.equal(systemPromptOf({ job, role: '🍊를 붙여 주세요' }, ko, { labeled: true }),
    '## 직업\n' + jobPrompt(job, ko) + '\n\n## 추가 지시\n🍊를 붙여 주세요');
  assert.equal(systemPromptOf({ job, role: '' }, ko, { labeled: true }), '## 직업\n' + jobPrompt(job, ko));
  assert.equal(systemPromptOf({ job, role: 'x' }, en, { labeled: true }), '## Job\n' + jobPrompt(job, en) + '\n\n## Extra instructions\nx');
  // labeled를 주지 않으면 예전 형식 그대로(바이트 동일)
  assert.equal(systemPromptOf({ job, role: 'x' }, ko), jobPrompt(job, ko) + '\nx');
  assert.equal(systemPromptOf({ job, role: 'x' }, ko, {}), systemPromptOf({ job, role: 'x' }, ko));
});

test('promptTextOf: 항상 이름표 형식 (지시 변경 블록 본문)', () => {
  const a = { job: { name: '번역가', prompt: '번역만 하세요' }, role: '존댓말', hasHistory: true };
  assert.equal(promptTextOf(a, ko), systemPromptOf(a, ko, { labeled: true }));
  assert.equal(promptTextOf(a, ko), '## 직업\n번역만 하세요\n\n## 추가 지시\n존댓말');
});

test('labeledFor: 새 대화는 이름표, resume은 그 대화가 이름표로 기록됐을 때만', () => {
  const base = { name: 'dev1', job: { preset: 'writer' }, role: 'r', sessionId: 's1' };
  assert.equal(labeledFor({ ...base, hasHistory: false }), true);
  assert.equal(labeledFor({ ...base, hasHistory: false, recordedPrompt: { sessionId: 's0', labeled: false } }), true, '새 대화면 옛 기록과 무관');
  assert.equal(labeledFor({ ...base, hasHistory: true }), false, 'unknown(기록 없음)은 예전 형식');
  assert.equal(labeledFor({ ...base, hasHistory: true, recordedPrompt: { sessionId: 's1', labeled: false } }), false);
  assert.equal(labeledFor({ ...base, hasHistory: true, recordedPrompt: { sessionId: 's1' } }), false, 'labeled 필드가 없는 예전 기록');
  assert.equal(labeledFor({ ...base, hasHistory: true, recordedPrompt: { sessionId: 's1', labeled: true } }), true);
  assert.equal(labeledFor({ ...base, hasHistory: true, recordedPrompt: { sessionId: 'other', labeled: true } }), false, '다른 대화의 기록(unknown)');
  const a = { ...base, hasHistory: true, recordedPrompt: { sessionId: 's1', labeled: true } };
  assert.equal(summonArgs(a, { settings, t })[3], systemPromptOf(a, t, { labeled: true }), '이름표 대화를 resume하면 이름표 형식 유지');
});

// ───────── 3단계: 방 잠금을 --settings permissions.deny로 (계약 7.2, S1) ─────────
test('잠금 없음: --settings JSON이 지금과 바이트 동일 (permissions 키 없음, S1)', async () => {
  const { settingsWithLocks } = await import('../server/summon-args.js');
  const a = { job: { preset: 'developer' }, role: '', name: 'dev1', hasHistory: true, sessionId: 'sid-1' };
  const before = JSON.stringify(settings);
  for (const locks of [undefined, [], null, ['', '  ']]) {
    const args = summonArgs(a, { settings, t, ...(locks === undefined ? {} : { locks }) });
    assert.equal(args[1], before, `locks=${JSON.stringify(locks)}`);
    assert.doesNotMatch(args[1], /permissions/);
  }
  assert.equal(settingsWithLocks(settings, []), settings); // 같은 객체 그대로
  assert.deepEqual(summonArgs(a, { settings, t, locks: [] }), summonArgs(a, { settings, t }));
});

test('잠금 있음: { ...settings, permissions: { deny: locks } } — 새 대화·resume 모두, 다른 인자는 그대로', async () => {
  const a = { job: { preset: 'developer' }, role: '', name: 'dev1', hasHistory: false, sessionId: 'sid-1' };
  const locks = ['Edit', 'NotebookEdit', 'Write'];
  for (const hasHistory of [false, true]) {
    const b = { ...a, hasHistory };
    const plain = summonArgs(b, { settings, t }), locked = summonArgs(b, { settings, t, locks });
    assert.deepEqual(JSON.parse(locked[1]), { ...settings, permissions: { deny: locks } });
    assert.equal(locked[1], JSON.stringify({ ...settings, permissions: { deny: locks } }));
    assert.deepEqual(locked.slice(2), plain.slice(2)); // 시스템 프롬프트·이름·세션 인자는 잠금과 무관
  }
  assert.deepEqual(settings, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node emit.js' }] }] } }); // 원본을 바꾸지 않는다
});

test('settingsWithLocks: 정리(공백·중복·정렬), 기존 deny는 지우지 않고 합친다', async () => {
  const { settingsWithLocks, normalizeLocks } = await import('../server/summon-args.js');
  assert.deepEqual(normalizeLocks([' Write', 'Edit', 'Write', 3, null, 'Bash(git push *)']), ['Bash(git push *)', 'Edit', 'Write']);
  assert.deepEqual(normalizeLocks('Edit'), []);
  const s = { hooks: {}, permissions: { deny: ['WebFetch'], allow: ['Read'] } };
  assert.deepEqual(settingsWithLocks(s, ['Edit', 'WebFetch']), { hooks: {}, permissions: { deny: ['WebFetch', 'Edit'], allow: ['Read'] } });
});

test('locksPendingOf: 출근 중이고 실행 인자의 잠금이 지금 잠금과 다를 때만', async () => {
  const { locksPendingOf, sameLocks } = await import('../server/summon-args.js');
  assert.equal(sameLocks(['Write', 'Edit'], ['Edit', 'Write', 'Edit']), true);
  assert.equal(sameLocks(undefined, []), true);
  assert.equal(sameLocks(['Edit'], []), false);
  assert.equal(locksPendingOf({ online: true, launchLocks: ['Edit'], locks: ['Edit'] }), false);
  assert.equal(locksPendingOf({ online: true, launchLocks: [], locks: ['Bash'] }), true); // 출근 중 잠금 추가
  assert.equal(locksPendingOf({ online: true, launchLocks: ['Bash'], locks: [] }), true); // 출근 중 잠금 해제
  assert.equal(locksPendingOf({ online: true, launchLocks: undefined, locks: [] }), false); // 잠금 없이 출근, 지금도 없음
  assert.equal(locksPendingOf({ online: false, launchLocks: [], locks: ['Bash'] }), false); // 퇴근 중 → 다음 출근에 반영
});
