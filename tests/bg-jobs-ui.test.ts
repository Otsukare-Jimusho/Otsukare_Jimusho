// 백그라운드 작업 화면 표시: 이름표 옆 칩 · 의뢰 패널 목록 (public/bg-jobs-ui.js)
// 서버 → 화면 흐름은 실제 서버에 hook을 보내고 방송된 agent를 그대로 화면 함수에 넣어 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bgJobsOf, bgChipOf, bgJobsSectionHTML } from '../public/bg-jobs-ui.js';
import { setLang } from '../public/i18n.js';
import { startServer } from './helpers/server-harness.js';
// 실제로 띄운 실행 인자의 세션 id(출근 메시지가 늦게 와도 옛 sessionId를 쓰지 않게 — 고용 직후 경합)
const sidOf = (run: { argv?: string[] } | null | undefined) => { const a = run?.argv ?? []; const i = a.indexOf('--session-id'); return i >= 0 ? a[i + 1] : a[a.indexOf('--resume') + 1]; };

setLang('ko');
const job = (id: string, label: string, extra: Record<string, unknown> = {}) => ({ id, tool: 'Bash', label, startedAt: 1000, ...extra });
const idle = (bgJobs: unknown, extra: Record<string, unknown> = {}) => ({ status: 'idle', currentTask: null, bgJobs, ...extra });

test('칩: 작업 수·툴팁 목록을 보여 주고, 없거나 퇴근 중이면 숨긴다', () => {
  const c = bgChipOf(idle([job('b1', '개발 서버'), job('m1', '로그 감시', { tool: 'Monitor' })]));
  assert.equal(c.count, 2);
  assert.equal(c.text, '⚙️ 2');
  assert.equal(c.summary, '백그라운드 작업 2개 실행 중');
  assert.equal(c.title, '백그라운드 작업 2개 실행 중\n· 개발 서버\n· 로그 감시');

  for (const a of [idle([]), idle(undefined), { status: 'offline', bgJobs: [job('b1', 'x')] }, null]) {
    assert.deepEqual(bgChipOf(a), { count: 0, text: '', title: '' });
    assert.deepEqual(bgJobsOf(a), []);
  }
  // 작업 중이어도 칩은 보인다 (과업이 끝난 뒤에도 돌 수 있다)
  assert.equal(bgChipOf({ status: 'working', currentTask: { id: 't' }, bgJobs: [job('b1', 'x')] }).count, 1);

  setLang('en');
  try { assert.equal(bgChipOf(idle([job('b1', 'x')])).summary, '1 background job running'); } finally { setLang('ko'); }
});

test('의뢰 패널: 도구·설명·경과 시간 자리와 상태별 안내, 설명은 이스케이프한다', () => {
  assert.equal(bgJobsSectionHTML(idle([])), '');
  assert.equal(bgJobsSectionHTML({ status: 'offline', bgJobs: [job('b1', 'x')] }), '');

  const html = bgJobsSectionHTML(idle([job('b1', '<img src=x onerror=alert(1)> "q"')]));
  assert.match(html, /⚙️ 백그라운드 작업 1개/);
  assert.match(html, /<span class="bg-job-tool">Bash<\/span>/);
  assert.match(html, /data-since="1000"/);
  assert.ok(!html.includes('<img'), '명령 설명이 HTML로 해석되지 않는다');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; &quot;q&quot;'));
  assert.match(html, /새 의뢰를 맡겨도 되지만/, '쉬는 중 안내');

  const working = bgJobsSectionHTML({ status: 'working', currentTask: { id: 't' }, bgJobs: [job('b1', 'x')] });
  assert.match(working, /이 과업이 끝난 뒤에도 돌 수 있어요/, '작업 중 안내');
});

test('app.js·style.css: 칩은 이름표 옆에 있고, 몬스터 자리(행동 설명)에는 백그라운드 문구를 쓰지 않는다', async () => {
  const app = await readFile(new URL('../../public/app.ts', import.meta.url), 'utf8');
  const css = await readFile(new URL('../../public/style.css', import.meta.url), 'utf8');
  assert.match(app, /<div class="name-row"><div class="plate"><\/div><span class="bg-chip" hidden><\/span><\/div>/);
  assert.match(app, /refs\.bgChip\.hidden = !chip\.count/);
  // 쉬는 중 행동 설명(몬스터 자리)은 부팅·대기열만 다룬다
  const idleLine = app.split('\n').find((l) => l.includes("action.textContent = a.status === 'booting'"));
  assert.ok(idleLine && !/bg|lane\.bg/.test(idleLine), idleLine ?? '행동 설명 줄 없음');
  assert.match(css, /\.hero \.name-row \{[^}]*position: absolute;[^}]*top: 100%/);
  assert.match(css, /\.hero \.bg-chip \{[^}]*left: 100%/, '이름표 오른쪽 바깥에 붙인다 (이름표는 가운데 그대로)');
  assert.match(css, /\.hero \.bg-chip\[hidden\] \{ display: none; \}/);
});

test('서버 → 화면: hook에 따라 칩이 나타나고 사라진다', { timeout: 60000 }, async () => {
  const h = await startServer({});
  try {
    const { id, run } = await h.hire({ name: '칩' });
    const sid = sidOf(run);
    const hook = async (ev: Record<string, unknown>) => {
      const from = h.messages.length;
      await h.postHook(id, { session_id: sid, ...ev });
      return h.agentAfter(id, () => true, from);
    };
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '서버 띄워 줘' });
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm run dev', description: '개발 서버', run_in_background: true }, tool_response: { stdout: '', stderr: '', backgroundTaskId: 'b1' } });
    let a = await hook({ hook_event_name: 'Stop', last_assistant_message: '띄웠어요' });
    assert.equal(a.status, 'idle');
    assert.equal(a.monster, null, '몬스터 자리는 비어 있다');
    assert.equal(bgChipOf(a).text, '⚙️ 1');
    assert.match(bgJobsSectionHTML(a), /개발 서버/);

    a = await hook({ hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>' });
    assert.equal(bgChipOf(a).count, 0);
    assert.equal(bgJobsSectionHTML(a), '');
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});

test('사람 입력 없이 다시 시작된 턴: Stop 뒤 시간이 지나 온 도구 hook이면 마지막 과업을 다시 열고 작업 중으로', { timeout: 60000 }, async () => {
  const h = await startServer({ env: { JIMUSHO_SILENT_RESUME_MS: '400' } });
  try {
    const { id, run } = await h.hire({ name: '셸' });
    const sid = sidOf(run);
    const hook = async (ev: Record<string, unknown>) => {
      const from = h.messages.length;
      await h.postHook(id, { session_id: sid, ...ev });
      return h.agentAfter(id, () => true, from);
    };
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: '빌드 돌려 줘' });
    const taskId = h.agent(id).currentTask.id;
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm run build', description: '빌드', run_in_background: true }, tool_response: { stdout: '', stderr: '', backgroundTaskId: 'b1' } });
    let a = await hook({ hook_event_name: 'Stop', last_assistant_message: '빌드를 띄웠어요' });
    assert.equal(a.status, 'idle');

    // Stop 직후에 온 것은 끝난 턴의 늦은 hook → 무시
    await h.postHook(id, { session_id: sid, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'late.md' } });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(h.agent(id).status, 'idle');
    assert.equal(h.agent(id).currentTask, null);

    // 빌드가 끝나 claude가 UserPromptSubmit 없이 턴을 다시 열었다
    await new Promise((r) => setTimeout(r, 500));
    a = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat build.log', description: '빌드 로그 확인' } });
    assert.equal(a.status, 'working');
    assert.ok(a.monster, '몬스터가 나온다');
    assert.equal(a.currentTask?.id, taskId, '같은 과업을 다시 연다');
    assert.equal(a.currentTask?.tools, 1);
    a = await hook({ hook_event_name: 'Stop', last_assistant_message: '빌드 성공' });
    assert.equal(a.status, 'idle');
    assert.equal(a.monster, null);
    assert.equal(h.errors, '');
  } finally {
    await h.close();
  }
});
