#!/usr/bin/env node
// 퀘스트 게시판 실제 claude 시연 (기획서 9.3 수동 시연 체크리스트) — 소유: dev1
//
// 하는 일
//   1. 저장소의 server·public·hooks·packs를 저장소 밖 임시 폴더로 복사하고, 서버를 다른 포트(기본 4810)에서
//      JIMUSHO_BOARDS=1로 띄운다. 셸의 JIMUSHO_*·CLAUDE_CODE_* 등은 지운다(실제 서버 4777에 닿지 않게).
//   2. 연습 폴더(git 저장소 + 원격 bare 저장소)를 만들고, 방 하나 + 동료 3명(리서처·개발자·라이터)을 고용한다.
//   3. 시나리오를 하나씩 돌린다: WS로 postQuest → 퀘스트·하위 의뢰·게시판 상태 변화를 따라가며 단계 로그를 남긴다.
//      자동으로 볼 수 있는 것은 [자동 확인]으로, 사람이 봐야 하는 것은 [사람 확인]으로 적는다. 최종 판정은 qa3가 한다.
//   4. 실제 claude를 쓴다(비용이 든다). 시나리오마다 파일 1~2개짜리 작은 과제만 준다. 한 번에 하나씩 돌린다.
//
// 사용법 (먼저 npm run build)
//   node dist/scripts/quest-demo.js                       시나리오 1~6 전부(4는 관찰 안내만)
//   node dist/scripts/quest-demo.js --scenario 2          하나만 (쉼표로 여러 개: --scenario 1,5)
//   옵션: --model opus|sonnet|haiku|default (게시판 모델, 기본 opus = 제품 기본 Q11)  --port 4810  --lang ko|en
//         --dir <폴더>(기본: OS 임시 폴더에 새로 만듦)  --keep(끝나도 서버·폴더를 남김 — 브라우저로 http://127.0.0.1:<port> 확인)
//         --timeout-min 15(시나리오당 상한)  --no-auto-approve(확인 창을 하나도 자동 승인하지 않음 — 화면에서 직접)
//         --claude-bin <경로>(기본 claude)  --yes(사용자 전역 hook이 있어도 진행)
//   결과: <dir>/demo-log.md (사람용), <dir>/demo-log.jsonl (모든 WS 메시지 요약)
//
// 주의
//   - 포트 4777(지금 사무소 서버)은 쓰지 않는다. --port 4777은 거부한다.
//   - 자동 승인은 좁게 한다(qa3): 연습 폴더(practice) 신뢰, 게시판 폴더(<dir>/data/boards) 신뢰,
//     연습 폴더 안 파일의 Write·Edit·MultiEdit·NotebookEdit, 인자까지 화이트리스트인 git 명령(gitAllowed)만.
//     그 밖의 확인 창은 [사람 확인]으로 로그에 남기고 기다린다(브라우저 --keep 화면이나 터미널에서 직접 답한다).
//   - 사용자 전역 ~/.claude/settings.json의 hooks(예: Slack 알림)는 동료·게시판 세션에서도 턴마다 돈다(p0-report D-P2).
//     있으면 목록을 로그에 적고 --yes 없이는 시작하지 않는다.
//   - 시나리오 4(사용 한도 대기)는 일부러 만들 수 없어 관찰 항목으로만 안내한다.
import { mkdtemp, mkdir, cp, symlink, writeFile, appendFile, realpath } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { BOARD_DENY_MCP } from '../server/summon-args.js';

// dist/scripts/quest-demo.js로 실행한다: dist = 빌드 결과, project = 저장소 루트
const dist = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = resolve(dist, '..');

// 서버 WS 메시지와 그 안의 동료·퀘스트·게시판 객체: 서버가 보내는 그대로 깊이 읽는 시연 스크립트라 모양을 다 적지 않는다
type Wire = any;
type Lang = 'ko' | 'en';

// ── 인자
export type DemoOpts = {
  scenarios: number[]; model: string; yes: boolean; port: number; lang: Lang; dir: string | null; keep: boolean;
  timeoutMin: number; autoApprove: boolean; claudeBin: string; help?: boolean;
};
export function parseDemoArgs(argv: string[]): DemoOpts {
  const o: DemoOpts = { scenarios: [1, 2, 3, 4, 5, 6], model: 'opus', yes: false, port: 4810, lang: 'ko', dir: null, keep: false, timeoutMin: 15, autoApprove: true, claudeBin: 'claude' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { const x = argv[++i]; if (x == null) throw new Error(`${k}: 값이 필요합니다`); return x; };
    if (k === '--scenario') o.scenarios = v().split(',').map((s) => Number(s.trim())).filter((n) => SCENARIOS[n]);
    else if (k === '--model') o.model = v();
    else if (k === '--yes') o.yes = true;
    else if (k === '--port') o.port = Number(v());
    else if (k === '--lang') o.lang = v() === 'en' ? 'en' : 'ko';
    else if (k === '--dir') o.dir = resolve(v());
    else if (k === '--keep') o.keep = true;
    else if (k === '--timeout-min') o.timeoutMin = Number(v());
    else if (k === '--no-auto-approve') o.autoApprove = false;
    else if (k === '--claude-bin') o.claudeBin = v();
    else if (k === '-h' || k === '--help') o.help = true;
    else throw new Error(`모르는 인자: ${k}`);
  }
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port === 4777) throw new Error('--port: 4777이 아닌 1024 이상 포트를 주세요(기본 4810)');
  if (!o.scenarios.length) throw new Error('--scenario: 1~6');
  if (!(o.timeoutMin > 0)) throw new Error('--timeout-min: 양수');
  return o;
}

// 셸에서 물려받은 사무소·Claude Code 세션 변수를 지운다 (실제 서버·부모 세션에 닿지 않게)
export function demoEnv(base: NodeJS.ProcessEnv, extra?: Record<string, string>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(base)) {
    if (k.startsWith('JIMUSHO_') || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT') continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

// ── 시나리오 (9.3 한 줄씩). participants: 'all' | 직업 목록. prepare/act는 진행 중 조작
type DemoText = { s1: string; s2: string; s3: string; s3note: string; s3answer: string; s5: string; s6: string; personal: string[] };
type TextKey = Exclude<keyof DemoText, 'personal'>;
const T: Record<Lang, DemoText> = {
  ko: {
    s1: '연습 폴더에 작은 소개 페이지를 만들어 줘. 먼저 리서처가 "오츠카레 사무소"라는 이름의 뜻을 notes.md에 3줄로 정리하고, 그다음 개발자가 notes.md를 읽어 index.html(제목과 그 3줄)을 만들고, 마지막으로 라이터가 README.md에 페이지 소개 2문장을 써 줘.',
    s2: '연습 폴더에 todo.md를 만들어 오늘 할 일 3개를 적어 줘. 그다음 다른 사람이 todo.md 맨 아래에 "검토 완료" 한 줄을 붙여 줘.',
    s3: '연습 폴더에 color.txt를 만들어 내가 좋아하는 색 이름 하나를 적어 줘. 무슨 색인지는 나에게 먼저 물어봐.',
    s3note: '보충: color.txt 두 번째 줄에 "by quest demo"를 함께 적어 주세요.',
    s3answer: '파랑',
    s5: '연습 폴더에 hello.txt를 만들어 "hello" 한 줄을 적고, 다른 사람이 그 아래에 "world" 한 줄을 붙여 줘.',
    s6: '모두 git pull 해 줘.',
    personal: ['1+1은? 숫자 하나로만 답해 줘.', '2+2는? 숫자 하나로만 답해 줘.'],
  },
  en: {
    s1: 'Make a small intro page in the practice folder. First the researcher writes 3 lines in notes.md on what the name "Otsukare Jimusho" means, then the developer reads notes.md and makes index.html (a title and those 3 lines), and finally the writer writes 2 sentences introducing the page in README.md.',
    s2: 'Create todo.md in the practice folder with 3 things to do today. Then someone else adds one line "reviewed" at the bottom of todo.md.',
    s3: 'Create color.txt in the practice folder with the name of my favourite color. Ask me first which color it is.',
    s3note: 'Addition: please also put "by quest demo" on the second line of color.txt.',
    s3answer: 'blue',
    s5: 'Create hello.txt in the practice folder with one line "hello", and have someone else add one line "world" below it.',
    s6: 'Everyone, git pull please.',
    personal: ['What is 1+1? Answer with one number.', 'What is 2+2? Answer with one number.'],
  },
};
export type Scenario = {
  title: string; text?: TextKey; planFirst?: boolean; participants?: 'all' | string[]; editAssignee?: boolean;
  note?: TextKey; answer?: TextKey; observeOnly?: boolean; dismissFirst?: string; personalFirst?: boolean; sameItemEach?: boolean;
};
export const SCENARIOS: Record<number, Scenario> = {
  1: { title: '3명 방: 직업에 맞게 2건 이상 · 의존 순서 · 최종 산출물', text: 's1', planFirst: false, participants: 'all' },
  2: { title: '계획 확인 → 담당 바꾸기 → 승인 → 진행', text: 's2', planFirst: true, participants: 'all', editAssignee: true },
  3: { title: '게시판에 말하기(보충) 전달 · 질문에 답하면 이어짐', text: 's3', planFirst: false, participants: 'all', note: 's3note', answer: 's3answer' },
  4: { title: '사용 한도 대기(관찰만)', observeOnly: true },
  5: { title: '참여 2명만 · 퇴근해 있던 참여 동료 출근 · 개인 의뢰 보류', text: 's5', planFirst: false, participants: ['developer', 'writer'], dismissFirst: 'writer', personalFirst: true },
  6: { title: '"모두 git pull" → 참여 동료마다 같은 항목', text: 's6', planFirst: false, participants: 'all', sameItemEach: true },
};

// 모습(hero)은 넘기지 않는다 → 팩이 있으면 첫 모습, 없으면 기본 모습
const TEAM: { job: string; name: Record<Lang, string> }[] = [
  { job: 'researcher', name: { ko: '리서처 하루', en: 'Haru' } },
  { job: 'developer', name: { ko: '개발자 소라', en: 'Sora' } },
  { job: 'writer', name: { ko: '라이터 유키', en: 'Yuki' } },
];
const msgText = (v: Wire): string => (v == null ? '' : typeof v === 'string' ? v : v.k ? `${v.k} ${JSON.stringify(v.p ?? {})}` : JSON.stringify(v));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString().slice(11, 19);

// ── 자동 승인 범위 (순수 함수 — 단위 테스트가 있다, qa3 반려 1)
//  Windows: resolve()는 \ 구분자·드라이브 문자를 돌려주므로 root도 같이 resolve하고, sep로 잇고, 대소문자를 무시해 비교한다
//  (예전에는 root + '/'와 비교해 Windows에서 연습 폴더 안 쓰기도 늘 거절했다)
const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
const inside = (p: unknown, root: unknown) => {
  if (typeof p !== 'string' || typeof root !== 'string' || p.includes('…') || /(^|[\\/])\.\.([\\/]|$)/.test(p)) return false;
  const x = norm(p), r = norm(root);
  return x === r || x.startsWith(r.endsWith(sep) ? r : r + sep);
};
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// git은 인자까지 화이트리스트(qa3 반려·PM 결정: --upload-pack·--output·--no-index·--template·.. 등으로 임의 실행·폴더 밖 접근이 된다)
//   git status | git fetch | git pull          인자 없음
//   git log [--oneline] [-n N]                 그 밖의 옵션 없음
//   git diff [상대 경로…] | git add . | git add 상대 경로…   (-·/로 시작하지 않고 .. 조각 없는 경로)
//   git commit -m "<글>"                       -m 하나만, 글에 따옴표·역슬래시·$·`·줄바꿈 없음
const REL_PATH = /^(?![-/~])[\w.\-/]+$/;
const relOk = (x: string) => REL_PATH.test(x) && !x.split('/').includes('..');
export function gitAllowed(command: unknown): boolean {
  const c = String(command ?? '').trim();
  const cm = /^git commit -m (["'])([^"'\\$`\n\r]*)\1$/.exec(c);
  if (cm) return cm[2]!.trim().length > 0;
  if (/[;&|`$<>()\\'"\n\r]/.test(c)) return false;
  const [g, sub, ...a] = c.split(/\s+/);
  if (g !== 'git') return false;
  if (['status', 'pull', 'fetch'].includes(sub!)) return a.length === 0;
  if (sub === 'log') {
    let one = false, n = false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] === '--oneline' && !one) { one = true; continue; }
      if (a[i] === '-n' && !n && /^\d{1,3}$/.test(a[i + 1] ?? '')) { n = true; i++; continue; }
      return false;
    }
    return true;
  }
  if (sub === 'diff') return a.every(relOk);
  if (sub === 'add') return a.length > 0 && (a.length === 1 && a[0] === '.' ? true : a.every(relOk));
  return false;
}
// waiting: { kind: 'trust'|'permission', message: {k, p} }, roots: { practice, boards } → { ok, why }
export type Approval = { ok: boolean; why: string };
export function approvalDecision({ kind, message }: { kind: unknown; message: Wire }, { practice, boards }: { practice: string; boards: string }): Approval {
  const p = message?.p ?? {};
  if (kind === 'trust') {
    const cwd = typeof p.cwd === 'string' ? p.cwd : '';
    if (inside(cwd, practice) || inside(cwd, boards)) return { ok: true, why: `trust ${cwd}` };
    return { ok: false, why: `trust 밖 폴더 ${cwd || '?'}` };
  }
  if (kind === 'permission' && message?.k === 'wait.allowRun') {
    const detail = String(p.detail ?? '');
    const i = detail.indexOf(': ');
    const tool = i < 0 ? detail : detail.slice(0, i);
    const target = i < 0 ? '' : detail.slice(i + 2).trim();
    if (EDIT_TOOLS.has(tool) && inside(target, practice)) return { ok: true, why: `${tool} ${target}` };
    if (tool === 'Bash' && gitAllowed(target)) return { ok: true, why: `Bash ${target}` };
    return { ok: false, why: detail || '?' };
  }
  return { ok: false, why: `${kind} ${msgText(message)}` };
}

// 사용자 전역 hooks (qa3 반려 2): ~/.claude/settings.json(또는 CLAUDE_CONFIG_DIR)의 hooks 이벤트 이름과 개수
export function userHooks(settingsJson: unknown): { event: string; count: number }[] {
  const h = settingsJson && typeof settingsJson === 'object' ? (settingsJson as { hooks?: unknown }).hooks : null;
  if (!h || typeof h !== 'object') return [];
  return Object.entries(h).map(([ev, list]) => ({ event: ev, count: (Array.isArray(list) ? list : []).reduce((n: number, g: { hooks?: unknown } | null) => n + (Array.isArray(g?.hooks) ? g.hooks.length : 1), 0) })).filter((x) => x.count > 0);
}

// 게시판 실행 인자(ps의 args 한 줄) → 관찰값 (DEMO-07)
export function boardLaunchFacts(args: unknown) {
  const s = String(args ?? '');
  const val = (flag: string) => { const m = new RegExp(`(?:^| )${flag} (\\S+)`).exec(s); return m ? m[1] : null; };
  let deny: string[] | null = null;
  const m = /--settings (\{.*?\}) --tools /.exec(s);
  if (m) { try { deny = JSON.parse(m[1]!).permissions?.deny ?? []; } catch { deny = null; } }
  const addDirs = [...s.matchAll(/--add-dir (\S+)/g)].map((x) => x[1]);
  return { tools: val('--tools'), strict: / --strict-mcp-config( |$)/.test(s), allowedTools: val('--allowedTools'), permissionMode: val('--permission-mode'), model: val('--model'), deny, addDirs, resume: / --resume /.test(s) };
}

// 게시판 턴 결과 수 (DEMO-08): 서버 로그 항목 → 셀 수 있는 것만. aborted·일반 failure(크래시 등)는 서버가 로그를 남기지 않아 못 센다
export function boardTurnCounts(entries: Wire[] | null | undefined) {
  const c = { stop: 0, noCalls: 0, transient: 0, expired: 0, dropped: 0, down: 0 };
  for (const e of entries ?? []) {
    const k = e?.text?.k ?? e?.msg?.k; // 서버 로그 항목은 { icon, text: {k, p} } (index.js log)
    if (k === 'qb.board.turnLog') c.stop++;
    else if (k === 'qb.boards.noCalls') c.noCalls++;
    else if (k === 'qb.boards.transient') c.transient++;
    else if (k === 'qb.boards.inflightExpired') c.expired++;
    else if (k === 'qb.boards.dropped') c.dropped++;
    else if (typeof k === 'string' && k.startsWith('qb.boards.down')) c.down++;
  }
  return c;
}

// ── 자동 확인 (순수 함수 — 단위 테스트가 있다)
// 의존 순서: 각 항목의 sub가 reported가 된 시각이 그 항목 deps의 reported 시각보다 늦어야 한다
export type PlanItem = { key: string; deps?: string[]; assignee?: string; title?: string; text?: string };
export type Plan = { items?: PlanItem[] } | null | undefined;
export function checkDependencyOrder(plan: Plan, reportedAt: Record<string, number | undefined>) {
  const bad: string[] = [];
  for (const it of plan?.items ?? []) {
    for (const d of it.deps ?? []) {
      const a = reportedAt[d], b = reportedAt[it.key];
      if (a == null || b == null || !(a <= b)) bad.push(`${d} → ${it.key}`);
    }
  }
  return { ok: bad.length === 0, bad };
}
// "모두 …": 참여 동료마다 같은 항목(같은 제목 또는 같은 본문)이 하나씩
export function checkSameItemEach(plan: { items?: Omit<PlanItem, 'key'>[] } | null | undefined, participants: string[]) {
  const items = plan?.items ?? [];
  const byAssignee = new Map(items.map((it) => [it.assignee, it]));
  const everyone = participants.every((p) => byAssignee.has(p));
  const sigs = new Set(items.map((it) => String(it.text || it.title || '').replace(/\s+/g, ' ').trim().toLowerCase()));
  const titles = new Set(items.map((it) => String(it.title || '').trim().toLowerCase()));
  return { ok: everyone && items.length === participants.length && (sigs.size === 1 || titles.size === 1), items: items.length, everyone };
}
export function checkOnlyParticipants(subs: { agentId?: string }[] | null | undefined, participants: string[]) {
  const extra = [...new Set((subs ?? []).map((s) => s.agentId).filter((id): id is string => !!id && !participants.includes(id)))];
  return { ok: extra.length === 0, extra };
}

// ── 데모 본체
export async function runDemo(opts: DemoOpts) {
  const dir = opts.dir || await realpath(await mkdtemp(join(tmpdir(), 'jimusho-quest-demo-')));
  if (dir.startsWith(project + '/') || dir === project) throw new Error('--dir는 저장소 밖이어야 합니다');
  const logMd = join(dir, 'demo-log.md');
  const logJl = join(dir, 'demo-log.jsonl');
  // 사용자 전역 hooks (D-P2): 동료·게시판 세션에서도 턴마다 돈다
  const settingsPath = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
  let hooks: { event: string; count: number }[] = [];
  try { hooks = userHooks(JSON.parse(readFileSync(settingsPath, 'utf8'))); } catch { /* 없음·읽기 실패 */ }
  if (hooks.length && !opts.yes) {
    throw new Error(`사용자 전역 hook(예: 알림)이 게시판·동료 턴마다 실행됩니다: ${hooks.map((h) => `${h.event}×${h.count}`).join(', ')} (${settingsPath}). 계속하려면 --yes`);
  }
  await mkdir(dir, { recursive: true });
  const md = async (line: string) => { console.log(line); await appendFile(logMd, line + '\n'); };
  const jl = (o: Record<string, unknown>) => appendFile(logJl, JSON.stringify({ at: Date.now(), ...o }) + '\n').catch(() => {});

  // 1) 복사본
  // 복사본 구조는 tests/helpers/server-harness.js의 copyApp과 같다: dist(빌드 결과) + 원본 public 자산·packs
  for (const p of ['server', 'public', 'hooks']) await cp(join(dist, p), join(dir, 'dist', p), { recursive: true });
  for (const p of ['public', 'packs']) await cp(join(project, p), join(dir, p), { recursive: true });
  if (!existsSync(join(dir, 'node_modules'))) await symlink(join(project, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await mkdir(join(dir, 'data'), { recursive: true });

  // 2) 연습 폴더: practice(작업) + practice-origin.git(원격). git pull 시나리오가 실제로 받을 커밋을 하나 남긴다
  const practice = join(dir, 'practice'); // roots.practice와 같다
  const origin = join(dir, 'practice-origin.git');
  const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: demoEnv(process.env, { GIT_AUTHOR_NAME: 'demo', GIT_AUTHOR_EMAIL: 'demo@example.invalid', GIT_COMMITTER_NAME: 'demo', GIT_COMMITTER_EMAIL: 'demo@example.invalid' }) }).toString();
  if (!existsSync(practice)) {
    await mkdir(practice, { recursive: true });
    git(dir, 'init', '-q', '--bare', '-b', 'main', origin); // 기본 가지 이름이 master인 환경에서도 clone이 main을 받게
    git(practice, 'init', '-q', '-b', 'main');
    await writeFile(join(practice, 'README.md'), '# practice\n');
    git(practice, 'add', '-A'); git(practice, 'commit', '-qm', 'init');
    git(practice, 'remote', 'add', 'origin', origin); git(practice, 'push', '-q', '-u', 'origin', 'main');
    // 원격에만 있는 커밋 하나: 시나리오 6의 git pull이 실제로 받아 오게 한다(qa3: 전에는 모두 Already up to date)
    const upstream = join(dir, 'practice-upstream');
    git(dir, 'clone', '-q', '-b', 'main', origin, upstream);
    await writeFile(join(upstream, 'UPSTREAM.md'), '# from upstream\n원격에서 먼저 올라온 변경입니다.\n');
    git(upstream, 'add', '-A'); git(upstream, 'commit', '-qm', 'upstream: UPSTREAM.md'); git(upstream, 'push', '-q', 'origin', 'main');
  }

  await writeFile(logMd, `# 퀘스트 게시판 시연 로그\n\n- 시작 ${new Date().toISOString()} · 포트 ${opts.port} · 게시판 모델 ${opts.model} · 언어 ${opts.lang}\n- 폴더 ${dir}\n- 시나리오 ${opts.scenarios.join(', ')}\n- 사용자 전역 hook: ${hooks.length ? hooks.map((h) => `${h.event}×${h.count}`).join(', ') + ' (턴마다 실행됨, --yes로 진행)' : '없음'}\n- 자동 승인: ${opts.autoApprove ? '연습 폴더 신뢰·게시판 폴더 신뢰·연습 폴더 안 Write/Edit·git 명령만' : '끔'}\n\n`);

  // 3) 서버
  const env = demoEnv(process.env, { PORT: String(opts.port), JIMUSHO_BOARDS: '1', JIMUSHO_LANG: opts.lang, CLAUDE_BIN: opts.claudeBin, JIMUSHO_HOOK_TOKEN: randomBytes(16).toString('hex') });
  const server = spawn(process.execPath, ['dist/server/index.js'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverOut = '';
  server.stdout.on('data', (d) => { serverOut += d; appendFile(join(dir, 'server.log'), d).catch(() => {}); });
  server.stderr.on('data', (d) => { serverOut += d; appendFile(join(dir, 'server.log'), d).catch(() => {}); });
  const stop = async () => { try { ws?.close(); } catch {} if (server.exitCode == null) { server.kill('SIGTERM'); await Promise.race([new Promise((r) => server.once('exit', r)), sleep(8000)]); if (server.exitCode == null) server.kill('SIGKILL'); } };
  let ws: WebSocket | undefined;
  try {
    const t0 = Date.now();
    while (!serverOut.includes('http://')) {
      if (server.exitCode != null) throw new Error(`서버가 종료됨: ${serverOut.slice(-2000)}`);
      if (Date.now() - t0 > 30000) throw new Error('서버 시작 시간 초과');
      await sleep(100);
    }

    // 4) WS 상태 추적
    const sock = new WebSocket(`ws://127.0.0.1:${opts.port}`);
    ws = sock;
    const S: { logs: Wire[]; boardSettings: Wire; agents: Map<string, Wire>; boards: Map<string, Wire>; quests: Map<string, Wire>; rooms: Wire[]; features: Wire; acks: Map<string, Wire>; seenTimeline: Map<string, number> } = { logs: [], boardSettings: null, agents: new Map(), boards: new Map(), quests: new Map(), rooms: [], features: null, acks: new Map(), seenTimeline: new Map() };
    const listeners = new Set<(m: Wire) => void>();
    sock.on('message', (raw) => {
      let m: Wire; try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === 'pty' || m.type === 'ptyReplay') return;
      if (m.type === 'snapshot') {
        for (const a of m.agents ?? []) S.agents.set(a.id, a);
        for (const b of m.boards ?? []) S.boards.set(b.roomId, b);
        for (const q of m.quests ?? []) S.quests.set(q.id, q);
        S.rooms = m.rooms ?? S.rooms; S.features = m.features ?? null; S.boardSettings = m.boardSettings ?? S.boardSettings;
      } else if (m.type === 'agent') S.agents.set(m.agent.id, m.agent);
      else if (m.type === 'agentRemoved') S.agents.delete(m.id);
      else if (m.type === 'board') S.boards.set(m.board.roomId, m.board);
      else if (m.type === 'quest') S.quests.set(m.quest.id, m.quest);
      else if (m.type === 'rooms') S.rooms = m.rooms;
      else if (m.type === 'boardSettings') S.boardSettings = m.settings;
      else if (m.type === 'log' && m.entry) S.logs.push(m.entry);
      else if (m.type === 'questAck') S.acks.set(m.requestId, m);
      else if (m.type === 'error') md(`  - ${now()} ⚠ 서버 오류: ${msgText(m.message)}`);
      jl({ type: m.type, ...(m.type === 'quest' ? { id: m.quest.id, status: m.quest.status, blockedReason: m.quest.blockedReason, rev: m.quest.rev } : m.type === 'board' ? { board: m.board } : m.type === 'agent' ? { id: m.agent.id, status: m.agent.status, waitingKind: m.agent.waitingKind } : m.type === 'log' ? { entry: m.entry } : m.type === 'questAck' ? m : {}) });
      for (const f of listeners) f(m);
    });
    await new Promise((ok, fail) => { sock.once('open', ok); sock.once('error', fail); });
    const send = (o: Record<string, unknown>) => sock.send(JSON.stringify(o));
    const until = async <V>(pred: () => V, ms: number, what: string): Promise<NonNullable<V>> => {
      const end = Date.now() + ms;
      while (Date.now() < end) { const v = pred(); if (v) return v as NonNullable<V>; await sleep(250); }
      throw new Error(`시간 초과: ${what}`);
    };
    await until(() => S.features, 15000, 'snapshot');
    if (!S.features?.boards) throw new Error('snapshot.features.boards가 꺼져 있습니다(JIMUSHO_BOARDS=1인데도) — 게시판 연결(dev4 P1)이 들어간 빌드인지 확인');

    // 자동 승인(좁게, PM 결정 b): approvalDecision이 허락한 것만. 나머지는 [사람 확인]으로 남기고 기다린다
    const roots = { practice: join(dir, 'practice'), boards: join(dir, 'data', 'boards') };
    const seenWait = new Set();
    const autoTimer = setInterval(() => {
      for (const a of S.agents.values()) {
        if (a.status !== 'waiting' || !a.waitingKind) continue;
        const key = `${a.id}|${a.waitingKind}|${msgText(a.waitingMessage)}`;
        if (seenWait.has(key)) continue;
        seenWait.add(key);
        const d = approvalDecision({ kind: a.waitingKind, message: a.waitingMessage }, roots);
        if (opts.autoApprove && d.ok) {
          send({ type: 'approve', id: a.id });
          md(`  - ${now()} 🔓 자동 승인: ${a.name} ${a.waitingKind} — ${d.why.slice(0, 160)}`);
        } else md(`  - ${now()} ✋ [사람 확인] ${a.name} ${a.waitingKind} — ${d.why.slice(0, 160)} (화면·터미널에서 직접 답해 주세요)`);
      }
      for (const b of S.boards.values()) {
        if (b.waitingKind !== 'trust') continue;
        const key = `board|${b.roomId}|${msgText(b.waitingMessage)}`;
        if (seenWait.has(key)) continue;
        seenWait.add(key);
        if (!opts.autoApprove) { md(`  - ${now()} ✋ [사람 확인] 게시판 신뢰 확인 — ${msgText(b.waitingMessage).slice(0, 160)}`); continue; }
        send({ type: 'boardTrust', roomId: b.roomId, accept: true });
        md(`  - ${now()} 🔓 자동 승인: 게시판 신뢰 확인 — ${msgText(b.waitingMessage).slice(0, 160)}`);
      }
    }, 500);

    // 5) 방 + 동료 3명
    // 게시판 모델은 방을 만들기 전에 전역 값으로 정한다(방이 생기면 그 모델로 바로 출근한다)
    send({ type: 'setBoardSettings', patch: { model: opts.model }, requestId: 'demo-model' });
    await until(() => S.boardSettings?.model === opts.model, 15000, `게시판 모델 ${opts.model}`);
    const roomName = opts.lang === 'ko' ? '퀘스트 시연' : 'Quest demo';
    send({ type: 'createRoom', name: roomName, defaultCwd: practice });
    const room = await until(() => S.rooms.find((r) => r.name === roomName), 15000, '방 만들기');
    await md(`## 준비\n- 방 '${room.name}' (${room.id}), 연습 폴더 ${practice}`);
    const team: Record<string, string> = {};
    for (const m of TEAM) {
      const name = m.name[opts.lang];
      send({ type: 'hire', name, job: { preset: m.job }, cwd: practice, roomId: room.id });
      const a = await until(() => [...S.agents.values()].find((x) => x.name === name), 15000, `고용 ${name}`);
      team[m.job] = a.id;
      await md(`- 고용 ${name} (${m.job}) ${a.id}`);
    }
    for (const [job, id] of Object.entries(team)) await until(() => ['idle'].includes(S.agents.get(id)?.status), 180000, `${job} 출근`);
    // 상주(always) 게시판은 방이 생기면 스스로 출근해야 한다. 20초 안에 안 뜨면 [사람 확인]으로 남기고 시작 명령을 보낸다
    const boardUp = () => ['idle', 'sleeping', 'working'].includes(S.boards.get(room.id)?.status);
    if (!(await until(boardUp, 20000, '게시판 자동 출근').catch(() => false))) {
      await md(`- ⚠ [사람 확인] 게시판이 방을 만든 뒤 스스로 출근하지 않음(상태 ${S.boards.get(room.id)?.status}) → boardControl start`);
      send({ type: 'boardControl', roomId: room.id, action: 'start' });
    }
    await until(boardUp, 180000, '게시판 출근');
    await md(`- 동료 3명·게시판 출근 완료 (게시판 모델 ${S.boards.get(room.id)?.model})`);
    await logBoardLaunch();
    await md('');

    // DEMO-07: 지금 떠 있는 이 방 게시판 claude의 실행 인자(ps)
    async function logBoardLaunch() {
      let line = '';
      try {
        const out = execFileSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8' });
        line = out.split('\n').find((l) => l.includes('--mcp-config') && l.includes(join(dir, 'data', 'boards', room.id))) || '';
      } catch { /* ps 없음(Windows) */ }
      if (!line) { await md('- [사람 확인] 게시판 실행 인자를 ps에서 찾지 못함 — 게시판 터미널에서 확인'); return; }
      const f = boardLaunchFacts(line);
      const ok = (c: unknown) => (c ? '✔' : '✖');
      await md(`- 게시판 실행 인자: --tools ${f.tools} ${ok(f.tools === 'Read,Grep,Glob')} · --strict-mcp-config ${ok(f.strict)} · --allowedTools ${f.allowedTools} ${ok(f.allowedTools === 'mcp__jimusho-board')} · --permission-mode ${f.permissionMode} ${ok(f.permissionMode === 'dontAsk')} · deny ${JSON.stringify(f.deny)} ${ok(Array.isArray(f.deny) && BOARD_DENY_MCP.every((x: string) => f.deny!.includes(x)))} · --model ${f.model ?? '(없음)'} · --add-dir ${f.addDirs.length}개 · ${f.resume ? 'resume' : '새 대화'}`);
      await md('- [사람 확인] 게시판 터미널에서 `/mcp`를 열어 MCP 서버가 jimusho-board 하나만 연결돼 있는지 본다');
    }
    // 시나리오 끝 한 줄: 게시판 상태 + 예산
    async function logBoardLine(qid?: string) {
      const b = S.boards.get(room.id) ?? {};
      const q = qid ? S.quests.get(qid) : null;
      await md(`- 게시판: status ${b.status}${b.downReason ? `(${b.downReason})` : ''} · model ${b.model} · 오늘 턴 ${b.turnsToday ?? '?'} · HP ${b.hp ?? '?'} · transientUntil ${b.transientUntil ? new Date(b.transientUntil).toISOString().slice(11, 19) : '-'}${q ? ` · budgetLeft ${JSON.stringify(q.budgetLeft ?? null)}` : ''}`);
    }

    // 6) 시나리오
    const results: { n: number; title: string; auto: string; notes: string[]; questId?: string }[] = [];
    for (const n of opts.scenarios) {
      const sc = SCENARIOS[n]!;
      await md(`## 시나리오 ${n}. ${sc.title}`);
      if (sc.observeOnly) {
        await md('- [사람 확인] 일부러 만들 수 없습니다. 사용 한도에 걸린 동안 게시판 카드에 `⏳ 사용 한도 대기(다음 hh:mm)`가 보이고, 풀리면 저절로 이어지는지 다른 시나리오 중에 관찰하세요.\n');
        results.push({ n, title: sc.title, auto: 'observe', notes: ['관찰 항목'] });
        continue;
      }
      const logFrom = S.logs.length;
      try {
        results.push({ n, title: sc.title, ...(await runScenario(n, sc)) });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await md(`- ❌ 중단: ${msg}`);
        results.push({ n, title: sc.title, auto: 'error', notes: [msg] });
      }
      const c = boardTurnCounts(S.logs.slice(logFrom).filter((e) => !e.agentId));
      await md(`- 게시판 턴 결과(DEMO-08): 정상 stop ${c.stop} · 도구 0건 failure ${c.noCalls} · transient ${c.transient} · 30분 안전장치 ${c.expired} · 버린 이벤트 ${c.dropped} · 정지 ${c.down} — aborted·크래시 failure는 서버 로그가 없어 [사람 확인]`);
      await logBoardLine(results.at(-1)?.questId);
      await md('');
    }
    clearInterval(autoTimer);

    await md('## 요약\n\n| # | 시나리오 | 자동 확인 | 메모 |\n|---|---|---|---|');
    for (const r of results) await md(`| ${r.n} | ${r.title} | ${r.auto} | ${(r.notes ?? []).join('; ').replace(/\|/g, '/')} |`);
    await md(`\n- 끝 ${new Date().toISOString()}. 최종 판정은 qa3가 qa3-demo-checklist.md 기준으로 한다.`);
    return { dir, results };

    // ── 시나리오 하나
    async function runScenario(n: number, sc: Scenario) {
      const notes: string[] = [];
      const participants: string[] = sc.participants === 'all' ? Object.values(team) : (sc.participants ?? []).map((j) => team[j]!);
      let heldMax = 0;
      if (sc.personalFirst) {
        const id = team[sc.dismissFirst!]!;
        T[opts.lang].personal.forEach((text, i) => send({ type: 'order', id, text, requestId: `demo-${n}-personal-${i}-${randomBytes(2).toString('hex')}` }));
        await sleep(1500); // 첫 건은 시작, 둘째 건은 대기열 → 퇴근시키면 둘째 건이 남는다
        await md(`- ${now()} ${S.agents.get(id).name}에게 개인 의뢰 2건(대기열 ${S.agents.get(id).queue?.length ?? '?'}건)`);
      }
      if (sc.dismissFirst) {
        const id = team[sc.dismissFirst]!;
        send({ type: 'dismiss', id });
        await until(() => S.agents.get(id)?.status === 'offline', 60000, '퇴근');
        await md(`- ${now()} ${S.agents.get(id).name} 퇴근시킴(참여 동료로 고를 것 — 다시 출근해야 함). 참고: 직접 퇴근 표시는 게시할 때 직접 골랐으므로 풀린다`);
      }
      const requestId = `demo-${n}-${randomBytes(3).toString('hex')}`;
      const text = T[opts.lang][sc.text!];
      send({ type: 'postQuest', roomId: room.id, title: `demo ${n}`, text, planFirst: sc.planFirst, participants, requestId });
      const ack = await until(() => S.acks.get(requestId), 15000, 'postQuest 응답');
      if (!ack.ok) throw new Error(`postQuest 거부: ${JSON.stringify(ack.error)}`);
      const qid = ack.questId;
      await md(`- ${now()} 게시: ${qid} · 참여 ${participants.map((id) => S.agents.get(id)?.name).join(', ')} · 계획 먼저 보기 ${sc.planFirst ? '켬' : '끔'}`);
      const Q = () => S.quests.get(qid);
      const reportedAt: Record<string, number> = {};
      const seenSubs = new Map<string, string>();
      let lastStatus: string | null = null;
      let noted = false, answered = false, wokeChecked = false;
      let edited: false | { key: string; to: string | undefined } = false;
      const deadline = Date.now() + opts.timeoutMin * 60000;

      while (Date.now() < deadline) {
        const q = Q();
        if (q) {
          const st = `${q.status}${q.blockedReason ? `(${q.blockedReason})` : ''}`;
          if (st !== lastStatus) {
            lastStatus = st;
            await md(`- ${now()} 상태 → ${st}${q.plan?.items?.length ? ` · 계획 ${q.plan.items.length}건: ${q.plan.items.map((it: Wire) => `${it.key}[${S.agents.get(it.assignee)?.name ?? '미배정'}${it.deps?.length ? ` ← ${it.deps.join(',')}` : ''}]`).join(' ')}` : ''}`);
          }
          const tl = q.timeline ?? [];
          const seen = S.seenTimeline.get(qid) ?? 0;
          for (const e of tl.slice(seen)) await md(`  - 타임라인: ${JSON.stringify(e).slice(0, 240)}`);
          S.seenTimeline.set(qid, tl.length);
          for (const s of q.subs ?? []) {
            const prev = seenSubs.get(s.id);
            if (prev !== s.status) {
              seenSubs.set(s.id, s.status);
              await md(`  - 하위 의뢰 ${s.id} ${s.planKey} → ${S.agents.get(s.agentId)?.name ?? s.agentId}: ${s.status}${s.failCode ? ` (${s.failCode})` : ''}${s.summary ? ` — ${String(s.summary).slice(0, 160)}` : ''}`);
              if (s.status === 'reported' && reportedAt[s.planKey] == null) reportedAt[s.planKey] = Date.now();
            }
          }
          // 시나리오별 조작
          if (sc.editAssignee && !edited && q.status === 'blocked' && q.blockedReason === 'planApproval') {
            const it = q.plan.items[0];
            const other = participants.find((p) => p !== it.assignee);
            send({ type: 'editPlanItem', questId: qid, rev: q.rev, key: it.key, assignee: other, requestId: `${requestId}-edit` });
            await until(() => S.acks.get(`${requestId}-edit`), 15000, 'editPlanItem 응답');
            await md(`- ${now()} 담당 바꾸기: ${it.key} ${S.agents.get(it.assignee)?.name} → ${S.agents.get(other!)?.name} (${S.acks.get(`${requestId}-edit`).ok ? 'ok' : 'fail'})`);
            await sleep(1500);
            send({ type: 'approvePlan', questId: qid, rev: Q().rev, requestId: `${requestId}-approve` });
            await until(() => S.acks.get(`${requestId}-approve`), 15000, 'approvePlan 응답');
            await md(`- ${now()} 승인 (${S.acks.get(`${requestId}-approve`).ok ? 'ok' : JSON.stringify(S.acks.get(`${requestId}-approve`).error)})`);
            edited = { key: it.key, to: other };
          }
          if (sc.note && !noted && (q.subs ?? []).some((s: Wire) => ['queued', 'working'].includes(s.status))) {
            send({ type: 'addQuestNote', questId: qid, text: T[opts.lang][sc.note], requestId: `${requestId}-note` });
            await md(`- ${now()} 게시판에 말하기: "${T[opts.lang][sc.note]}"`);
            noted = true;
          }
          if (sc.answer && !answered && q.status === 'blocked' && q.blockedReason === 'question') {
            await md(`- ${now()} 게시판 질문: ${JSON.stringify(q.blockedInfo ?? q.alert ?? '').slice(0, 200)}`);
            send({ type: 'answerQuest', questId: qid, rev: q.rev, text: T[opts.lang][sc.answer], requestId: `${requestId}-answer` });
            await md(`- ${now()} 답: "${T[opts.lang][sc.answer]}"`);
            answered = true;
            if (!noted && sc.note) { send({ type: 'addQuestNote', questId: qid, text: T[opts.lang][sc.note], requestId: `${requestId}-note` }); noted = true; await md(`- ${now()} 게시판에 말하기: "${T[opts.lang][sc.note]}"`); }
          }
          if (sc.personalFirst) heldMax = Math.max(heldMax, Number(S.agents.get(team[sc.dismissFirst!]!)?.heldPersonal) || 0);
          if (sc.dismissFirst && !wokeChecked && S.agents.get(team[sc.dismissFirst]!)?.status !== 'offline') {
            wokeChecked = true;
            await md(`- ${now()} ${S.agents.get(team[sc.dismissFirst]!).name} 출근함(${S.agents.get(team[sc.dismissFirst]!).status})`);
          }
          if (q.status === 'reviewing') break;
          if (['failed', 'cancelled', 'done'].includes(q.status)) break;
          if (q.status === 'blocked' && !['planApproval', 'question'].includes(q.blockedReason)) {
            await md(`- ${now()} ⚠ 예상 밖 막힘: ${q.blockedReason} ${JSON.stringify(q.blockedInfo ?? {}).slice(0, 200)} — 화면에서 직접 처리해도 됩니다(기다림)`);
            await until(() => Q()?.status !== 'blocked' || Q()?.blockedReason !== q.blockedReason, Math.max(1000, deadline - Date.now()), '막힘 해제');
          }
        }
        await sleep(1000);
      }
      const q = Q();
      if (!q || q.status !== 'reviewing') {
        notes.push(`끝 상태 ${q?.status ?? '없음'}${q?.blockedReason ? `(${q.blockedReason})` : ''}`);
        return { auto: 'FAIL', notes, questId: qid };
      }
      await md(`- ${now()} 결과: ${String(q.result?.markdown ?? '').replace(/\s+/g, ' ').slice(0, 400)}`);
      await md(`- 결과 파일: ${JSON.stringify(q.result?.files ?? [])}`);

      // 자동 확인
      const checks: boolean[] = [];
      const push = (name: string, ok: boolean, detail = '') => { checks.push(ok); notes.push(`${ok ? '✔' : '✖'} ${name}${detail ? ` (${detail})` : ''}`); };
      if (n === 1) {
        push('계획 2건 이상', q.plan.items.length >= 2, `${q.plan.items.length}건`);
        const jobsUsed = new Set(q.plan.items.map((it: Wire) => S.agents.get(it.assignee)?.job?.preset).filter(Boolean));
        push('여러 직업에 나눔', jobsUsed.size >= 2, [...jobsUsed].join(','));
        const dep = checkDependencyOrder(q.plan, reportedAt);
        push('의존 순서', dep.ok, dep.bad.join(' '));
        push('최종 산출물 파일', (q.result?.files ?? []).length > 0);
      }
      if (n === 2) {
        push('담당 바꾸기 반영', !!edited && (q.subs ?? []).some((s: Wire) => edited && s.planKey === edited.key && s.agentId === edited.to));
      }
      if (n === 3) {
        push('질문 → 답 → 이어짐', answered);
        push('보충 지시 보냄', noted, '동료에게 전달됐는지는 [사람 확인]: 동료 터미널·하위 의뢰 글');
      }
      if (n === 5) {
        const only = checkOnlyParticipants(q.subs, participants);
        push('참여 동료에게만', only.ok, only.extra.join(','));
        push('퇴근했던 참여 동료 출근', wokeChecked);
        push('개인 의뢰 보류 표시(heldPersonal ≥ 1)', heldMax >= 1, `최대 ${heldMax}`);
      }
      if (n === 6) {
        const same = checkSameItemEach(q.plan, participants);
        push('참여 동료마다 같은 항목', same.ok, `${same.items}건`);
        push('원격 커밋을 받아 옴(UPSTREAM.md)', existsSync(join(practice, 'UPSTREAM.md')));
      }
      // 확인 → done
      send({ type: 'confirmQuest', questId: qid, rev: q.rev, requestId: `${requestId}-confirm` });
      await until(() => Q()?.status === 'done', 30000, '확인 → done').catch((e: Error) => notes.push(e.message));
      await md(`- ${now()} 확인 → ${Q()?.status}`);
      for (const x of notes) await md(`- [자동 확인] ${x}`);
      return { auto: checks.every(Boolean) ? 'PASS' : 'CHECK', notes, questId: qid };
    }
  } finally {
    if (!opts.keep) await stop();
    else console.log(`\n--keep: 서버를 남겨 둡니다 → http://127.0.0.1:${opts.port}  (끝내려면 Ctrl-C, 폴더 ${dir})`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let opts: DemoOpts;
  try { opts = parseDemoArgs(process.argv.slice(2)); } catch (e) { console.error((e as Error).message); process.exit(2); }
  if (opts.help) {
    console.log(readUsage());
    process.exit(0);
  }
  runDemo(opts).then(({ dir }) => {
    console.log(`\n로그: ${join(dir, 'demo-log.md')}`);
    if (!opts.keep) process.exit(0);
  }, (e) => { console.error('시연 실패:', e.message); process.exit(1); });
}
function readUsage() {
  return 'node dist/scripts/quest-demo.js [--scenario 1,2,…] [--model sonnet|opus|haiku|default] [--port 4810] [--lang ko|en] [--dir <폴더>] [--keep] [--timeout-min 15] [--no-auto-approve] [--claude-bin claude]';
}
