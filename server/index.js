// 오츠카레 사무소 - Claude Code 에이전트를 PTY로 띄우고 hooks 이벤트로 상태를 받아 게임 화면에 중계하는 로컬 서버.
import http from 'node:http';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, realpathSync, renameSync } from 'node:fs';
import { join, dirname, extname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { WebSocketServer } from 'ws';
import pty from 'node-pty';
import { describeTool, short } from './describe.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4777);
const HOST = '127.0.0.1';
const CLAUDE_BIN = process.env.CLAUDE_BIN || (process.platform === 'win32' ? 'claude.exe' : 'claude');
const DATA_DIR = join(ROOT, 'data');
const DATA_FILE = join(DATA_DIR, 'agents.json');
const TASK_FILE = join(DATA_DIR, 'tasks.json');
const DEFAULT_CWD = join(ROOT, 'workspace');
// hook 요청이 진짜 우리가 띄운 에이전트에서 왔는지 확인하는 토큰 (서버 실행마다 새로 생성)
const HOOK_TOKEN = process.env.JIMUSHO_HOOK_TOKEN || randomBytes(16).toString('hex');

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(DEFAULT_CWD, { recursive: true });

// ───────────────────────── 직업(클래스) ─────────────────────────
// art: public/quest-guild-assets/sprites/adventurers/{art}_{idle|attack}.png
const CLASSES = {
  researcher: {
    label: '리서처', art: 'scout', color: '#14b8a6',
    prompt: '당신은 이 파티의 리서처입니다. 자료를 조사하고, 출처를 밝혀 핵심을 요약하는 데 집중하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
  },
  analyst: {
    label: '애널리스트', art: 'mage', color: '#8b5cf6',
    prompt: '당신은 이 파티의 애널리스트입니다. 주어진 자료와 데이터를 분석해 인사이트와 근거를 정리하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
  },
  developer: {
    label: '개발자', art: 'tinkerer', color: '#f59e0b',
    prompt: '당신은 이 파티의 개발자입니다. 요청된 기능을 구현하고, 가능하면 직접 실행·테스트해서 확인하세요.',
  },
  writer: {
    label: '라이터', art: 'guardian', color: '#34d399',
    prompt: '당신은 이 파티의 라이터입니다. 읽기 쉬운 문서와 보고서를 작성하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
  },
};

// ───────────────────────── 상태 ─────────────────────────
/** @type {Map<string, any>} */
const agents = new Map();
const runtime = new Map(); // id -> { pty, buffer, bootTimer }
const logs = []; // 최근 로그
const doneTasks = []; // 완료된 과업
const MAX_LOGS = 300;
const MAX_BUFFER = 256 * 1024;

function loadAgents() {
  if (!existsSync(DATA_FILE)) return;
  try {
    for (const a of JSON.parse(readFileSync(DATA_FILE, 'utf8'))) {
      agents.set(a.id, { ...a, status: 'offline', action: null, monster: null, waitingMessage: null, queue: a.queue || [], currentTask: null });
    }
  } catch (e) {
    console.error('agents.json 읽기 실패:', e.message);
  }
  if (existsSync(TASK_FILE)) {
    try { doneTasks.push(...JSON.parse(readFileSync(TASK_FILE, 'utf8')).slice(0, 30)); }
    catch (e) { console.error('tasks.json 읽기 실패:', e.message); }
  }
}

// 저장 실패(폴더 삭제·디스크 오류 등)가 hook 처리를 끊으면 상태가 '작업 중'에 갇히므로, 여기서 예외를 삼킨다
function saveAgents() {
  const keep = [...agents.values()].map(({ id, name, cls, role, cwd, sessionId, hasHistory, xp, createdAt, queue, orderReceipts, rewardedTasks }) =>
    ({ id, name, cls, role, cwd, sessionId, hasHistory, xp, createdAt, queue, orderReceipts, rewardedTasks }));
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(`${DATA_FILE}.tmp`, JSON.stringify(keep, null, 2));
    renameSync(`${DATA_FILE}.tmp`, DATA_FILE);
    return true;
  } catch (e) {
    console.error('agents.json 저장 실패:', e.message);
    return false;
  }
}

function saveTasks() {
  try {
    writeFileSync(`${TASK_FILE}.tmp`, JSON.stringify(doneTasks, null, 2));
    renameSync(`${TASK_FILE}.tmp`, TASK_FILE);
    return true;
  } catch (e) { console.error('과업 저장 실패:', e.message); return false; }
}

const levelOf = (xp) => 1 + Math.floor(Math.sqrt(xp / 5));

function publicAgent(a) {
  const { queue, orderReceipts, rewardedTasks, ...rest } = a;
  return { ...rest, level: levelOf(a.xp), queue: queue.map((q) => ({ id: q.id, text: q.text })) };
}

// ───────────────────────── 브로드캐스트 ─────────────────────────
let wss;
function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(s);
}
const pushAgent = (a) => broadcast({ type: 'agent', agent: publicAgent(a) });

function log(agentId, icon, text, level = 'info') {
  const entry = { id: randomUUID(), t: Date.now(), agentId, icon, text, level };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.shift();
  broadcast({ type: 'log', entry });
}

function snapshot() {
  return {
    type: 'snapshot',
    classes: Object.fromEntries(Object.entries(CLASSES).map(([k, v]) => [k, { label: v.label, art: v.art, color: v.color }])),
    agents: [...agents.values()].map(publicAgent),
    logs,
    doneTasks,
    defaultCwd: DEFAULT_CWD,
  };
}

// ───────────────────────── PTY 관리 ─────────────────────────
function hookSettings() {
  const cmd = `"${process.execPath}" "${join(ROOT, 'hooks', 'emit.js')}"`;
  const h = [{ type: 'command', command: cmd, timeout: 5 }];
  const withMatcher = [{ matcher: '*', hooks: h }];
  return {
    hooks: {
      SessionStart: [{ hooks: h }],
      UserPromptSubmit: [{ hooks: h }],
      PreToolUse: withMatcher,
      PostToolUse: withMatcher,
      PostToolUseFailure: withMatcher,
      Notification: [{ hooks: h }],
      Stop: [{ hooks: h }],
      StopFailure: [{ hooks: h }],
      SubagentStop: [{ hooks: h }],
      SessionEnd: [{ hooks: h }],
    },
  };
}

function summon(a) {
  if (runtime.get(a.id)?.pty) return;
  if (!existsSync(a.cwd)) {
    log(a.id, '⚠️', `${a.name}의 작업 폴더가 없어요: ${a.cwd}`, 'error');
    return;
  }
  // 대화 기록이 아직 없으면 새 세션 ID로 시작 (빈 세션은 resume할 수 없음)
  if (!a.hasHistory) a.sessionId = randomUUID();

  const cls = CLASSES[a.cls] || CLASSES.developer;
  const systemPrompt = [cls.prompt, a.role].filter(Boolean).join('\n');
  const args = [
    '--settings', JSON.stringify(hookSettings()),
    '--append-system-prompt', systemPrompt,
    '-n', a.name,
    ...(a.hasHistory ? ['--resume', a.sessionId] : ['--session-id', a.sessionId]),
  ];

  const env = { ...process.env, JIMUSHO_AGENT_ID: a.id, JIMUSHO_PORT: String(PORT), JIMUSHO_TOKEN: HOOK_TOKEN, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  // 이 서버를 Claude Code 안에서 띄운 경우, 부모 세션 정보(CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_CHILD_SESSION 등)가
  // 상속되면 에이전트가 '자식 세션'으로 취급되어 대화 기록이 저장되지 않는다 → 독립 세션이 되도록 모두 제거
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT' || k.startsWith('CLAUDE_CODE_')) delete env[k];
  }

  let p;
  try {
    p = pty.spawn(CLAUDE_BIN, args, { name: 'xterm-256color', cols: 120, rows: 34, cwd: a.cwd, env });
  } catch (e) {
    log(a.id, '💥', `${a.name} 소환 실패: ${e.message}`, 'error');
    return;
  }

  const rt = { pty: p, buffer: '', bootTimer: null, dismissed: false };
  runtime.set(a.id, rt);
  a.status = 'booting';
  a.action = null;
  a.waitingMessage = null;
  saveAgents();
  pushAgent(a);
  log(a.id, '🚪', `${a.name}이(가) 길드에 출근했어요`);

  p.onData((d) => {
    rt.buffer += d;
    if (rt.buffer.length > MAX_BUFFER) rt.buffer = rt.buffer.slice(-MAX_BUFFER);
    broadcast({ type: 'pty', id: a.id, data: d });
  });

  p.onExit(({ exitCode }) => {
    clearTimeout(rt.bootTimer);
    runtime.delete(a.id);
    if (a.currentTask) finishTask(a, 'interrupted');
    // 해고된 동료: 이미 목록에서 제거됐으므로 다시 broadcast하지 않는다
    if (rt.fired || !agents.has(a.id)) return;
    a.status = 'offline';
    a.action = null;
    a.waitingMessage = null;
    pushAgent(a);
    if (rt.dismissed || exitCode === 0) log(a.id, '🌙', `${a.name}이(가) 퇴근했어요`);
    else log(a.id, '💥', `${a.name}의 프로세스가 비정상 종료됐어요 (종료 코드 ${exitCode})`, 'error');
  });

  // SessionStart hook이 오지 않으면 (폴더 신뢰 확인 등) 사람 확인이 필요한 상태로 표시
  rt.bootTimer = setTimeout(() => {
    if (a.status === 'booting') {
      a.status = 'waiting';
      a.waitingKind = 'permission';
      a.waitingMessage = '터미널에서 확인이 필요할 수 있어요 (폴더 신뢰 등)';
      pushAgent(a);
      log(a.id, '❗', `${a.name}: ${a.waitingMessage}`, 'warn');
    }
  }, 10000);
}

function writePrompt(a, text) {
  const rt = runtime.get(a.id);
  if (!rt) return false;
  // bracketed paste로 넣어야 여러 줄 지시가 중간에 제출되지 않는다
  rt.pty.write(`\x1b[200~${text}\x1b[201~`);
  setTimeout(() => rt.pty.write('\r'), 150);
  return true;
}

function flushQueue(a) {
  if (a.status !== 'idle' || !a.queue.length || !runtime.get(a.id)) return;
  const next = a.queue.shift();
  a.status = 'working';
  a.action = { kind: 'think', icon: '💭', text: '지시를 읽고 있어요' };
  saveAgents();
  writePrompt(a, next.text);
  pushAgent(a);
}

function finishTask(a, result) {
  const t = a.currentTask;
  if (!t) return;
  const done = { ...t, cwd: a.cwd, agentId: a.id, endedAt: Date.now(), result };
  doneTasks.unshift(done);
  if (doneTasks.length > 30) doneTasks.pop();
  a.currentTask = null;
  saveTasks();
  broadcast({ type: 'doneTasks', doneTasks });
}

// ───────────────────────── hook 처리 ─────────────────────────
const STOP_FAILURE_LABELS = {
  rate_limit: '사용량 한도 초과', overloaded: '서버 과부하', authentication_failed: '인증 실패',
  oauth_org_not_allowed: '조직 접근 거부', billing_error: '결제 오류', invalid_request: '잘못된 요청',
  model_not_found: '모델을 찾을 수 없음', server_error: '서버 오류', max_output_tokens: '출력 길이 한도 초과',
  unknown: '알 수 없는 오류',
};

function onHook(a, ev) {
  const name = ev.hook_event_name;
  switch (name) {
    case 'SessionStart': {
      clearTimeout(runtime.get(a.id)?.bootTimer);
      if (a.status === 'booting' || a.status === 'waiting') a.status = 'idle';
      a.waitingMessage = null;
      log(a.id, '☀️', `${a.name} 준비 완료${ev.source === 'resume' ? ' (이전 대화 이어서)' : ''}`);
      break;
    }
    case 'UserPromptSubmit': {
      if (a.currentTask) finishTask(a, 'replaced');
      a.currentTask = { id: randomUUID(), text: ev.prompt || '', startedAt: Date.now(), tools: 0, files: [], summary: '' };
      a.monster = null; // 새 과업: 첫 도구 사용 전까지는 직업 기본 몬스터
      a.status = 'working';
      a.waitingMessage = null;
      a.action = { kind: 'think', icon: '💭', text: '작전을 세우고 있어요' };
      if (!a.hasHistory) { a.hasHistory = true; saveAgents(); }
      log(a.id, '📜', `${a.name}이(가) 과업을 받았어요: "${short(ev.prompt, 50)}"`);
      break;
    }
    case 'PreToolUse': {
      // 종료 뒤 늦게 도착한 이벤트로 완료된 과업을 다시 시작하지 않는다.
      if (!a.currentTask) return;
      const d = describeTool(ev.tool_name, ev.tool_input);
      if (d.monster) a.monster = d.monster; // 생각·위임처럼 몬스터가 없는 행동은 직전 몬스터 유지
      a.action = d;
      if (d.kind === 'ask') {
        // 질문·계획 승인 도구는 실행 중이 아니라 사람의 답을 기다리는 중 → 공격 대신 확인 대기로 표시
        a.status = 'waiting';
        a.waitingKind = d.waitingKind;
        a.waitingMessage = d.waitingMessage;
      } else {
        a.status = 'working';
        a.waitingMessage = null;
      }
      if (a.currentTask) {
        a.currentTask.tools++;
        const input = ev.tool_input || {};
        const file = input.file_path || input.notebook_path;
        if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(ev.tool_name) && typeof file === 'string') {
          const absolute = resolve(a.cwd, file);
          const relative = absolute.startsWith(a.cwd + '/') ? absolute.slice(a.cwd.length + 1) : null;
          if (relative && !a.currentTask.files.includes(relative)) a.currentTask.files.push(relative);
        }
      }
      log(a.id, d.icon, `${a.name}: ${d.text}`);
      break;
    }
    case 'PostToolUse': {
      if (!a.currentTask) return;
      a.status = 'working';
      a.waitingMessage = null;
      a.action = { kind: 'think', icon: '💭', text: '결과를 살펴보고 있어요' };
      break;
    }
    case 'PostToolUseFailure': {
      if (!a.currentTask) return;
      a.waitingMessage = null;
      if (ev.is_interrupt) {
        // 터미널에서 Esc로 중단하면 Stop hook이 오지 않는다 → 여기서 과업을 정리해 '작업 중'에 갇히지 않게 한다
        finishTask(a, 'interrupted');
        a.status = 'idle'; a.action = null; a.monster = null;
        log(a.id, '✋', `${a.name}의 작업이 중단됐어요`, 'warn');
        break;
      }
      const d = describeTool(ev.tool_name, ev.tool_input);
      a.status = 'working';
      a.currentTask.failures = (a.currentTask.failures || 0) + 1;
      a.action = { kind: 'fail', icon: '💢', text: `실패: ${short(ev.error || d.text, 50)}` };
      log(a.id, '💢', `${a.name}: ${d.text} — 실패 (${short(ev.error, 60)})`, 'warn');
      break;
    }
    case 'Notification': {
      const msg = ev.message || '';
      if (a.status === 'waiting' && a.waitingKind === 'question') {
        log(a.id, '❓', `${a.name}: ${short(msg, 60)}`); // 질문 대기 중 알림이 질문 내용을 덮어쓰지 않게 한다
      } else if (/permission|approv|허용|권한/i.test(msg)) {
        a.status = 'waiting';
        a.waitingKind = 'permission';
        a.waitingMessage = msg;
        log(a.id, '❗', `${a.name}: 승인이 필요해요 — ${short(msg, 60)}`, 'warn');
      } else {
        log(a.id, '💤', `${a.name}: ${short(msg, 60)}`);
      }
      break;
    }
    case 'Stop': {
      // 상태 전환을 먼저 해 둔다 (뒤의 기록·저장이 실패해도 캐릭터가 공격 모션에 갇히지 않게)
      a.status = 'idle';
      a.action = null;
      a.monster = null;
      a.waitingMessage = null;
      if (a.currentTask) {
        a.currentTask.summary = typeof ev.last_assistant_message === 'string' ? ev.last_assistant_message.slice(0, 12000) : '';
        log(a.id, '📦', `${a.name}의 실행이 끝났어요. 결과를 확인해 주세요.`, 'success');
        finishTask(a, 'review');
        saveAgents();
      }
      break;
    }
    case 'StopFailure': {
      // API 오류(사용량 한도·인증 등)로 턴이 끝나면 Stop 대신 이 이벤트만 온다 → 실패로 마무리
      a.status = 'idle';
      a.action = null;
      a.monster = null;
      a.waitingMessage = null;
      const reason = STOP_FAILURE_LABELS[ev.error] || ev.error || '알 수 없는 오류';
      if (a.currentTask) {
        a.currentTask.summary = `${reason}로 실행이 중단됐어요.${ev.error_details ? `\n${short(ev.error_details, 500)}` : ''}${typeof ev.last_assistant_message === 'string' ? `\n${ev.last_assistant_message.slice(0, 2000)}` : ''}`;
        finishTask(a, 'failed');
      }
      log(a.id, '💥', `${a.name}의 실행이 실패했어요: ${reason}`, 'error');
      break;
    }
    case 'SubagentStop':
      log(a.id, '🧚', `${a.name}의 소환수가 임무를 마쳤어요`);
      break;
    case 'SessionEnd':
      log(a.id, '📕', `${a.name}의 세션이 끝났어요`);
      break;
  }
  pushAgent(a);
  if (name === 'Stop' || name === 'SessionStart') flushQueue(a);
}

// ───────────────────────── 클라이언트 명령 ─────────────────────────
function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9가-힣]+/g, '-').replace(/^-|-$/g, '') || 'agent';
}

function makeWorktree(dir, name) {
  const top = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const slug = `${slugify(name)}-${randomBytes(2).toString('hex')}`;
  const wt = join(dirname(top), `${basename(top)}-worktrees`, slug);
  execFileSync('git', ['-C', top, 'worktree', 'add', '-b', `jimusho/${slug}`, wt], { encoding: 'utf8', stdio: 'pipe' });
  return wt;
}

function handle(ws, msg) {
  const a = msg.id ? agents.get(msg.id) : null;
  const err = (message) => ws.send(JSON.stringify({ type: 'error', message, requestId: msg.requestId }));

  switch (msg.type) {
    case 'hire': {
      const name = String(msg.name || '').trim().slice(0, 20);
      if (!name) return err('이름을 입력해 주세요');
      if (!CLASSES[msg.cls]) return err('알 수 없는 직업이에요');
      let cwd = resolve(String(msg.cwd || '').trim() || DEFAULT_CWD);
      try {
        if (!statSync(cwd).isDirectory()) return err('작업 폴더가 디렉터리가 아니에요');
        if (msg.worktree) cwd = makeWorktree(cwd, name);
      } catch (e) {
        return err(`작업 폴더 준비 실패: ${e.stderr?.toString() || e.message}`);
      }
      const agent = {
        id: randomUUID(), name, cls: msg.cls, role: String(msg.role || '').slice(0, 2000), cwd,
        sessionId: randomUUID(), hasHistory: false, xp: 0, createdAt: Date.now(),
        status: 'offline', action: null, monster: null, waitingMessage: null, queue: [], currentTask: null,
      };
      agents.set(agent.id, agent);
      saveAgents();
      pushAgent(agent);
      log(agent.id, '🎉', `새 동료 ${name}(${CLASSES[msg.cls].label})을(를) 고용했어요!`, 'success');
      summon(agent);
      break;
    }
    case 'summon':
      if (a) summon(a);
      break;
    case 'dismiss': {
      const rt = runtime.get(a?.id);
      if (rt) { rt.dismissed = true; rt.pty.kill(); }
      break;
    }
    case 'fire': {
      if (!a) return;
      const rt = runtime.get(a.id);
      if (rt) { rt.dismissed = true; rt.fired = true; rt.pty.kill(); }
      agents.delete(a.id);
      saveAgents();
      broadcast({ type: 'agentRemoved', id: a.id });
      log(null, '👋', `${a.name}이(가) 파티를 떠났어요`);
      break;
    }
    case 'order': {
      if (!a) return err('에이전트를 찾을 수 없어요. 초안은 보관했어요.');
      const text = String(msg.text || '').trim();
      const requestId = String(msg.requestId || '').slice(0, 100);
      if (!text || text.length > 20000 || !requestId) return err('의뢰 내용과 요청 ID를 확인해 주세요 (최대 20,000자).');
      a.orderReceipts ||= [];
      const accepted = a.orderReceipts.find((r) => r.requestId === requestId);
      if (accepted) {
        ws.send(JSON.stringify({ type: 'orderAccepted', id: a.id, requestId, queueId: accepted.queueId }));
        return;
      }
      const item = { id: randomUUID(), text };
      a.queue.push(item);
      a.orderReceipts.push({ requestId, queueId: item.id });
      if (!saveAgents()) {
        a.queue.pop(); a.orderReceipts.pop();
        return err('저장에 실패했어요. 초안을 유지했으니 다시 시도해 주세요.');
      }
      ws.send(JSON.stringify({ type: 'orderAccepted', id: a.id, requestId, queueId: item.id }));
      log(a.id, '📮', `${a.name}에게 과업을 의뢰했어요${a.status === 'idle' ? '' : ' (대기열)'}: "${short(text, 40)}"`);
      if (!runtime.get(a.id)) summon(a);
      pushAgent(a);
      flushQueue(a);
      break;
    }
    case 'confirmTask': {
      const task = doneTasks.find((t) => t.id === msg.taskId && t.agentId === a?.id);
      if (!task || task.result !== 'review') return;
      const before = levelOf(a.xp);
      a.rewardedTasks ||= [];
      const alreadyRewarded = a.rewardedTasks.includes(task.id);
      if (!alreadyRewarded) {
        a.xp += 5; a.rewardedTasks.push(task.id);
        if (!saveAgents()) {
          a.xp -= 5; a.rewardedTasks.pop();
          return err('보상 저장에 실패했어요. 다시 시도해 주세요.');
        }
      }
      task.result = 'done';
      task.confirmedAt = Date.now();
      if (!saveTasks()) {
        task.result = 'review'; delete task.confirmedAt;
        pushAgent(a);
        return err('보상은 기록했지만 완료 기록 저장에 실패했어요. 다시 확인하면 중복 보상 없이 완료 처리됩니다.');
      }
      log(a.id, '🏆', `${a.name}의 결과 확인 완료! +5 경험치${levelOf(a.xp) > before ? ' · 레벨 업!' : ''}`, 'success');
      pushAgent(a);
      broadcast({ type: 'doneTasks', doneTasks });
      break;
    }
    case 'cancelQueued':
      if (a) { a.queue = a.queue.filter((q) => q.id !== msg.queueId); saveAgents(); pushAgent(a); }
      break;
    case 'approve':
      // 질문(AskUserQuestion)에 Enter를 보내면 첫 선택지가 골라지므로 승인 버튼으로 답하지 않는다
      if (a?.status === 'waiting' && a.waitingKind !== 'question') runtime.get(a.id)?.pty.write('\r');
      break;
    case 'deny':
    case 'interrupt': {
      const rt = runtime.get(a?.id);
      if (!rt || (msg.type === 'deny' && a.status !== 'waiting')) return;
      rt.pty.write('\x1b');
      if (msg.type === 'interrupt') {
        // Esc 중단 시에는 Stop hook이 오지 않을 수 있어 직접 정리한다
        setTimeout(() => {
          if (a.status === 'working' || a.status === 'waiting') {
            finishTask(a, 'interrupted');
            a.status = 'idle'; a.action = null; a.waitingMessage = null;
            log(a.id, '✋', `${a.name}의 작업을 멈췄어요`, 'warn');
            pushAgent(a);
          }
        }, 1200);
      }
      break;
    }
    case 'attach': {
      const rt = runtime.get(a?.id);
      ws.send(JSON.stringify({ type: 'ptyReplay', id: msg.id, data: rt?.buffer || '' }));
      break;
    }
    case 'ptyInput':
      runtime.get(a?.id)?.pty.write(String(msg.data));
      break;
    case 'resize': {
      const cols = Math.max(20, Math.min(400, msg.cols | 0));
      const rows = Math.max(5, Math.min(200, msg.rows | 0));
      runtime.get(a?.id)?.pty.resize(cols, rows);
      break;
    }
  }
}

// ───────────────────────── HTTP ─────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const STATIC = {
  '/vendor/xterm.js': join(ROOT, 'node_modules/@xterm/xterm/lib/xterm.js'),
  '/vendor/xterm.css': join(ROOT, 'node_modules/@xterm/xterm/css/xterm.css'),
  '/vendor/addon-fit.js': join(ROOT, 'node_modules/@xterm/addon-fit/lib/addon-fit.js'),
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${HOST}`);

  if (req.method === 'POST' && url.pathname === '/hook') {
    if (req.headers['x-jimusho-token'] !== HOOK_TOKEN) {
      res.writeHead(403).end();
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      res.writeHead(204).end();
      const a = agents.get(req.headers['x-agent-id']);
      if (!a) return;
      try { onHook(a, JSON.parse(body)); } catch (e) { console.error('hook 처리 오류:', e); pushAgent(a); }
    });
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/artifacts/')) {
    const task = doneTasks.find((t) => t.id === url.pathname.slice('/artifacts/'.length));
    const file = url.searchParams.get('path');
    if (!task || !file || !task.files?.includes(file)) return res.writeHead(404).end();
    try {
      const root = realpathSync(task.cwd);
      const target = realpathSync(resolve(root, file));
      if (!target.startsWith(root + '/') || !statSync(target).isFile()) return res.writeHead(403).end();
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`, 'cache-control': 'no-store' });
      return res.end(readFileSync(target));
    } catch { return res.writeHead(404).end(); }
  }

  if (req.method !== 'GET') return res.writeHead(405).end();
  let file = STATIC[url.pathname];
  if (!file) {
    const p = url.pathname === '/' ? '/index.html' : url.pathname;
    file = resolve(join(ROOT, 'public', p));
    if (!file.startsWith(join(ROOT, 'public'))) return res.writeHead(403).end();
  }
  if (!existsSync(file)) return res.writeHead(404).end('not found');
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
});

// 다른 웹사이트가 ws://127.0.0.1 로 붙어 PTY에 키 입력을 보내지 못하도록 Origin을 검사한다
wss = new WebSocketServer({
  server,
  verifyClient: ({ origin }) => !origin || origin === `http://${HOST}:${PORT}` || origin === `http://localhost:${PORT}`,
});

wss.on('connection', (ws) => {
  ws.send(JSON.stringify(snapshot()));
  ws.on('message', (raw) => {
    try { handle(ws, JSON.parse(raw)); } catch (e) { console.error('메시지 처리 오류:', e); if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: '요청 처리에 실패했어요. 입력을 확인하고 다시 시도해 주세요.' })); }
  });
});

loadAgents();
server.listen(PORT, HOST, () => {
  console.log(`🏰 오츠카레 사무소: http://localhost:${PORT}`);
});

function shutdown() {
  for (const rt of runtime.values()) rt.pty.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
