// 실행이 끝난 과업과 현재 진행 중인 과업을 구분한다.
export type AgentLike = { id: string; status?: string; currentTask?: { id: string } | null; action?: unknown; monster?: unknown };
export type FinishedTask = { id: string; agentId: string; result?: string };

export function normalizeAgent<A extends AgentLike>(agent: A, finishedTasks: FinishedTask[] = []): A {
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
