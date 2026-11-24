#!/usr/bin/env node
// Claude Code statusLine 진입점. stdin으로 받은 세션 정보에서 컨텍스트 사용률만 대시보드 서버로 보내고,
// 터미널 상태줄에는 짧은 요약을 출력한다. 대시보드가 꺼져 있어도 빠르게 끝낸다.
const agentId = process.env.JIMUSHO_AGENT_ID;
const port = process.env.JIMUSHO_PORT;
// 상태줄 문장은 서버가 넘겨 준 언어(JIMUSHO_LANG)를 따른다. 자주 실행되므로 사전 모듈 대신 두 문장만 둔다
const en = process.env.JIMUSHO_LANG !== 'ko';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c: string) => (raw += c));
process.stdin.on('end', async () => {
  type StatusInput = { context_window?: { used_percentage?: unknown; context_window_size?: unknown }; model?: { display_name?: string }; session_id?: unknown };
  let data: StatusInput = {};
  try { data = JSON.parse(raw || '{}'); } catch { /* 무시 */ }
  const cw = data.context_window || {};
  const used = typeof cw.used_percentage === 'number' ? cw.used_percentage : null;
  const model = data.model?.display_name;
  process.stdout.write([model && `[${model}]`, used != null ? (en ? `Context ${Math.round(used)}% used` : `컨텍스트 ${Math.round(used)}% 사용`) : (en ? 'Context not measured yet' : '컨텍스트 측정 전')].filter(Boolean).join(' ') + '\n');
  if (agentId && port) {
    try {
      await fetch(`http://127.0.0.1:${port}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-agent-id': agentId, 'x-jimusho-token': process.env.JIMUSHO_TOKEN || '' },
        body: JSON.stringify({ session_id: data.session_id, used_percentage: used, context_window_size: cw.context_window_size ?? null }),
        signal: AbortSignal.timeout(1000),
      });
    } catch { /* 무시: 대시보드 미실행 등 */ }
  }
  process.exit(0);
});
