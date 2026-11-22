// scripts/quest-demo.js 순수 함수 단위 테스트 (실제 claude·서버는 띄우지 않는다) — 소유: dev1
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDemoArgs, demoEnv, checkDependencyOrder, checkSameItemEach, checkOnlyParticipants, SCENARIOS } from '../scripts/quest-demo.js';

test('인자: 기본값, 시나리오 고르기, 포트 4777 거부', () => {
  const d = parseDemoArgs([]);
  assert.deepEqual(d.scenarios, [1, 2, 3, 4, 5, 6]);
  assert.equal(d.port, 4810);
  assert.equal(d.model, 'sonnet');
  assert.equal(d.autoApprove, true);
  const o = parseDemoArgs(['--scenario', '2,5,9', '--model', 'opus', '--lang', 'en', '--keep', '--no-auto-approve', '--port', '4811']);
  assert.deepEqual(o.scenarios, [2, 5]);
  assert.equal(o.model, 'opus'); assert.equal(o.lang, 'en'); assert.equal(o.keep, true); assert.equal(o.autoApprove, false); assert.equal(o.port, 4811);
  assert.throws(() => parseDemoArgs(['--port', '4777']), /4777/);
  assert.throws(() => parseDemoArgs(['--bogus']), /모르는 인자/);
  assert.throws(() => parseDemoArgs(['--scenario', '9']), /scenario/);
  assert.equal(Object.keys(SCENARIOS).length, 6);
});

test('env: 셸의 JIMUSHO_*·CLAUDE_CODE_*·CLAUDECODE를 지우고 넘긴 값만 넣는다', () => {
  const env = demoEnv({ PATH: '/bin', JIMUSHO_PORT: '4777', JIMUSHO_TOKEN: 't', CLAUDE_CODE_SESSION_ID: 'x', CLAUDECODE: '1', CLAUDE_PID: '1', CLAUDE_EFFORT: 'h', HOME: '/h' }, { PORT: '4810', JIMUSHO_BOARDS: '1' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', PORT: '4810', JIMUSHO_BOARDS: '1' });
});

test('자동 확인: 의존 순서·같은 항목·참여 동료만', () => {
  const plan = { items: [{ key: 'a', deps: [] }, { key: 'b', deps: ['a'] }, { key: 'c', deps: ['a', 'b'] }] };
  assert.deepEqual(checkDependencyOrder(plan, { a: 1, b: 2, c: 3 }), { ok: true, bad: [] });
  assert.deepEqual(checkDependencyOrder(plan, { a: 5, b: 2, c: 6 }), { ok: false, bad: ['a → b'] });
  assert.equal(checkDependencyOrder(plan, { a: 1 }).ok, false, '보고되지 않은 항목은 실패');
  assert.equal(checkDependencyOrder({ items: [] }, {}).ok, true);

  const P = ['x', 'y', 'z'];
  const same = { items: P.map((p, i) => ({ key: `k${i}`, assignee: p, title: 'git pull', text: 'git pull 해 주세요' })) };
  assert.equal(checkSameItemEach(same, P).ok, true);
  assert.equal(checkSameItemEach({ items: same.items.slice(0, 2) }, P).ok, false);
  assert.equal(checkSameItemEach({ items: [{ assignee: 'x', title: 'git pull 전원', text: 'x,y,z 모두' }] }, P).ok, false, '하나로 묶으면 실패');
  assert.equal(checkSameItemEach({ items: [...same.items.slice(0, 2), { key: 'k2', assignee: 'z', title: '다른 일', text: '다른 일' }] }, P).ok, false);

  assert.deepEqual(checkOnlyParticipants([{ agentId: 'x' }, { agentId: 'y' }], ['x', 'y']), { ok: true, extra: [] });
  assert.deepEqual(checkOnlyParticipants([{ agentId: 'x' }, { agentId: 'z' }, { agentId: 'z' }], ['x', 'y']), { ok: false, extra: ['z'] });
});
