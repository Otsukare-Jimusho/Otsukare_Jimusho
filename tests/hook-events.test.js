import test from 'node:test';
import assert from 'node:assert/strict';
import { hookSettings, ACTIVE_HOOKS, PASSIVE_HOOKS, EXCLUDED_HOOKS } from '../server/hook-events.js';

test('모든 수신 hook을 등록하고, 동작을 바꾸는 hook은 등록하지 않는다', () => {
  const { hooks } = hookSettings('node emit.js');
  assert.equal(PASSIVE_HOOKS.length, 18);
  for (const name of [...ACTIVE_HOOKS, ...PASSIVE_HOOKS]) {
    assert.ok(hooks[name], `${name} 등록 누락`);
    assert.equal(hooks[name][0].hooks[0].command, 'node emit.js');
  }
  for (const name of EXCLUDED_HOOKS) assert.equal(hooks[name], undefined, `${name}은(는) 등록하면 안 돼요`);
  assert.equal(hooks.PreToolUse[0].matcher, '*');
  assert.equal(hooks.PreCompact[0].matcher, undefined);
});
