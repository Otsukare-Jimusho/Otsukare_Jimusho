import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAgent, actionKey, shouldAnimateAction } from '../public/agent-state.js';

const working = { id: 'agent', status: 'working', currentTask: { id: 'task', tools: 2 }, action: { kind: 'read', text: 'README 읽기' }, monster: 'investigation_slime' };

test('완료된 과업과 현재 과업이 없는 작업 상태를 대기로 복원한다', () => {
  for (const agent of [working, { ...working, currentTask: null }]) {
    const restored = normalizeAgent(agent, [{ id: 'task', agentId: 'agent', result: 'review' }]);
    assert.equal(restored.status, 'idle');
    assert.equal(restored.currentTask, null);
    assert.equal(restored.action, null);
    assert.equal(restored.monster, null);
    assert.equal(shouldAnimateAction(restored, null, false), false);
  }
});

test('새로고침으로 복원한 마지막 공격을 재생하지 않고 이후 새 도구 이벤트는 재생한다', () => {
  const initial = normalizeAgent(working, []);
  const baseline = actionKey(initial);
  assert.equal(shouldAnimateAction(initial, baseline, false), false);
  const next = { ...initial, currentTask: { ...initial.currentTask, tools: 3 } };
  assert.equal(shouldAnimateAction(next, baseline, false), true);
  assert.equal(shouldAnimateAction(next, baseline, true), false);
  assert.equal(shouldAnimateAction({ ...next, status: 'waiting' }, baseline, false), false);
});

test('종료 기록이 있어도 실제로 새로 시작한 다른 과업의 공격은 유지한다', () => {
  const next = { ...working, currentTask: { id: 'new-task', tools: 1 } };
  const restored = normalizeAgent(next, [{ id: 'task', agentId: 'agent', result: 'done' }]);
  assert.equal(restored.status, 'working');
  assert.equal(restored.currentTask.id, 'new-task');
  assert.equal(shouldAnimateAction(restored, actionKey(working), false), true);
  const boot = { id: 'booting', status: 'waiting', currentTask: null, waitingMessage: '폴더 신뢰 확인' };
  assert.equal(normalizeAgent(boot).status, 'waiting');
});
