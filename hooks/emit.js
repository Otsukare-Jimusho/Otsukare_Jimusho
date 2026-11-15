#!/usr/bin/env node
// Claude Code hook 진입점. stdin으로 받은 hook JSON을 대시보드 서버로 전달한다.
// 대시보드가 꺼져 있어도 에이전트 작업을 막으면 안 되므로, 어떤 경우에도 빠르게 exit 0 한다.
const agentId = process.env.JIMUSHO_AGENT_ID;
const port = process.env.JIMUSHO_PORT;

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', async () => {
  if (!agentId || !port) process.exit(0);
  try {
    await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-agent-id': agentId,
        'x-jimusho-token': process.env.JIMUSHO_TOKEN || '',
      },
      body: raw || '{}',
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // 무시: 대시보드 미실행 등
  }
  process.exit(0);
});
