// 실행이 끝난 과업과 현재 진행 중인 과업을 구분한다.
export function normalizeAgent(agent, finishedTasks = []) {
  const task = agent.currentTask;
  const finished = task && finishedTasks.some((t) => t.id === task.id && t.agentId === agent.id);
  if (!finished && (task || agent.status !== 'working')) return agent;
  return {
    ...agent,
    currentTask: null,
    status: agent.status === 'working' ? 'idle' : agent.status,
    action: null,
    monster: null,
  };
}

export function actionKey(agent) {
  return agent.action ? `${agent.currentTask?.id || ''}|${agent.action.kind}|${agent.action.text}|${agent.currentTask?.tools || 0}` : null;
}

export function shouldAnimateAction(agent, previousKey, quiet) {
  return !!(agent.currentTask && agent.status === 'working' && !quiet && agent.action && agent.action.kind !== 'think' && actionKey(agent) !== previousKey);
}
