import test from 'node:test';
import assert from 'node:assert/strict';
import { summonArgs, systemPromptOf } from '../server/summon-args.js';
import { jobPrompt } from '../server/jobs.js';
import { t } from '../public/i18n.js';

const settings = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node emit.js' }] }] } };

test('systemPromptOf: 직업 지시와 추가 지시를 줄바꿈으로 잇고, 빈 값은 뺀다', () => {
  const a = { job: { preset: 'writer' }, role: '존댓말로' };
  assert.equal(systemPromptOf(a, t), `${jobPrompt(a.job, t)}\n존댓말로`);
  assert.equal(systemPromptOf({ job: { preset: 'writer' }, role: '' }, t), jobPrompt({ preset: 'writer' }, t));
  assert.equal(systemPromptOf({ job: { name: '번역가', prompt: '' }, role: '' }, t), [jobPrompt({ name: '번역가', prompt: '' }, t)].filter(Boolean).join('\n'));
});

test('summonArgs: 기록이 없으면 --session-id, 있으면 --resume', () => {
  const a = { name: 'dev1', job: { preset: 'writer' }, role: '', sessionId: 'sid-1', hasHistory: false };
  const base = ['--settings', JSON.stringify(settings), '--append-system-prompt', systemPromptOf(a, t), '-n', 'dev1'];
  assert.deepEqual(summonArgs(a, { settings, t }), [...base, '--session-id', 'sid-1']);
  assert.deepEqual(summonArgs({ ...a, hasHistory: true }, { settings, t }), [...base, '--resume', 'sid-1']);
});
