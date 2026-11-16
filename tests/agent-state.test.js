import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAgent } from '../public/agent-state.js';

// 일회성 연출은 서버 cue로만 재생되므로(새로고침 시 다시 오지 않음) 여기서는 지속 상태 복원만 검증한다.
const working = { id: 'agent', status: 'working', currentTask: { id: 'task', tools: 2 }, action: { kind: 'read', text: 'README 읽기' }, monster: 'investigation' };

test('완료된 과업과 현재 과업이 없는 작업 상태를 대기로 복원한다', () => {
  for (const agent of [working, { ...working, currentTask: null }]) {
    const restored = normalizeAgent(agent, [{ id: 'task', agentId: 'agent', result: 'review' }]);
    assert.equal(restored.status, 'idle');
    assert.equal(restored.currentTask, null);
    assert.equal(restored.action, null);
    assert.equal(restored.monster, null);
  }
});

test('종료 기록이 있어도 실제로 새로 시작한 다른 과업은 유지한다', () => {
  const next = { ...working, currentTask: { id: 'new-task', tools: 1 } };
  const restored = normalizeAgent(next, [{ id: 'task', agentId: 'agent', result: 'done' }]);
  assert.equal(restored.status, 'working');
  assert.equal(restored.currentTask.id, 'new-task');
  const boot = { id: 'booting', status: 'waiting', currentTask: null, waitingMessage: '폴더 신뢰 확인' };
  assert.equal(normalizeAgent(boot).status, 'waiting');
});
