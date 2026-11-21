// 턴이 끝난 뒤에도 살아 있는 백그라운드 작업(셸·Monitor) 추적.
// 소환수와 달리 과업을 붙잡지 않는다: dev 서버·watch처럼 끝나지 않는 셸이 흔하고,
// Claude Code에서도 백그라운드 작업이 도는 동안 새 지시를 주는 게 정상이기 때문이다.
// 상태는 '대기'로 두고 "백그라운드 N개" 표시만 붙여, 끝나면 알림 턴이 끼어들 수 있다는 걸 알린다.
//
// 실제 claude에서 확인한 모양 (2026-11):
//   Bash(run_in_background, 또는 실행 중 Ctrl+B) PostToolUse tool_response = { stdout, stderr, …, backgroundTaskId: 'b55yswcv0' }
//   Monitor PostToolUse tool_response = { taskId: 'b51ubtuti', timeoutMs: 10000, persistent: false }
//   끝나면 UserPromptSubmit <task-notification><task-id>그 id</task-id>…<status>completed</status>…
//   Monitor의 중간 이벤트도 같은 task-id로 <task-notification>이 오지만 <status>가 없다 → 끝난 것으로 보지 않는다
//   TaskStop { task_id } (예전 이름 KillShell·shell_id)으로 멈추면 알림 없이 끝날 수 있다

// 알림이 끝내 오지 않은 Monitor는 제한 시간이 지나면 끝난 것으로 본다 (그 뒤 여유)
export const MONITOR_GRACE_MS = Number(process.env.JIMUSHO_BG_GRACE_MS) || 60000;
const LABEL_MAX = 80;

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const clipLabel = (s) => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);

// 메인 에이전트의 PostToolUse에서 백그라운드로 남은 작업을 꺼낸다. 아니면 null
export function bgJobFrom(ev, now = Date.now()) {
  if (!ev || ev.agent_id) return null; // 소환수가 띄운 작업은 소환수가 알림을 받는다
  const res = ev.tool_response;
  if (!res || typeof res !== 'object') return null;
  const input = ev.tool_input || {};
  if (ev.tool_name === 'Bash') {
    const id = str(res.backgroundTaskId);
    if (!id) return null;
    const label = str(input.description) || str(input.command) || 'Bash';
    return { id, tool: 'Bash', label: clipLabel(label.split('\n')[0]), startedAt: now };
  }
  if (ev.tool_name === 'Monitor') {
    const id = str(res.taskId);
    if (!id) return null;
    const label = str(input.description) || str(input.command) || 'Monitor';
    const timeout = Number(res.timeoutMs ?? input.timeout_ms);
    const job = { id, tool: 'Monitor', label: clipLabel(label.split('\n')[0]), startedAt: now };
    if (res.persistent !== true && Number.isFinite(timeout) && timeout > 0) job.expiresAt = now + timeout + MONITOR_GRACE_MS;
    return job;
  }
  return null;
}

// 백그라운드 작업을 멈추는 도구 호출이면 그 id
export function stoppedJobId(ev) {
  if (!ev || (ev.tool_name !== 'TaskStop' && ev.tool_name !== 'KillShell')) return null;
  return str(ev.tool_input?.task_id) || str(ev.tool_input?.shell_id);
}

// prompt 안의 <task-notification> 가운데 끝났다고 알리는 것(<status> 있음)의 task-id 목록
const BLOCK_RE = /<task-notification>([\s\S]*?)<\/task-notification>/g;
export function endedTaskIds(prompt) {
  if (typeof prompt !== 'string') return [];
  const ids = [];
  for (const [, body] of prompt.matchAll(BLOCK_RE)) {
    const id = body.match(/<task-id>([^<]+)<\/task-id>/)?.[1]?.trim();
    if (id && /<status>[^<]*<\/status>/.test(body)) ids.push(id);
  }
  return ids;
}

// 목록에서 끝난 작업을 뺀다. 바뀌었으면 새 배열, 아니면 같은 배열
export function withoutJobs(jobs, ids, now = Date.now()) {
  const list = jobs || [];
  const drop = new Set(ids);
  const next = list.filter((j) => !drop.has(j.id) && !(j.expiresAt && j.expiresAt <= now));
  return next.length === list.length ? list : next;
}
