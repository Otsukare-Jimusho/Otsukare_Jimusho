// 방 "작업 방식"(integration): 퀘스트 하위 의뢰 결과를 한곳에 합치는 방식. 게시판 본체는 업무 종류와 무관하게 두고 여기만 방마다 다르다.
//  - mode 'none'(기본, 저장하지 않음): 합치기 단계 없음. git을 안 쓰거나 개발 업무가 아닌 방
//  - mode 'git': 동료 worktree 브랜치를 통합 브랜치에 합친다. 게시판이 integrate 도구로 요청하고 서버가 검증·병합한다
//    (게시판 자신은 읽기 + 게시판 도구만 — lock-guard 원칙 그대로)
// 공통 층(모든 방): 하위 의뢰를 보낼 때 앞 단계(deps) 보고 요약을 배정 글 끝에 붙인다(인계)
//
// export
//   validateIntegration(value) → { integration: null | { mode:'git', branch, verify } } | { error: m(...) }
//   integrationOf(room) → { mode, branch, verify }   (저장값이 이상하면 none)
//   handoffText(quest, sub, { nameOf, t }) → string   ('' = 붙일 것 없음)
//   syncText({ integration, agent, target, t }) → string
//   runIntegration({ wt, target, verify, message, timeoutMs, runVerify }) → Promise<{ ok, ... }>
//     reason: branchMissing · targetMissing · dirty · needsSync · verifyFailed · changed · (mergeWorktree의 reason)
//   createIntegrator({ roomOf, agentOf, log, enqueue, t, file, run }) → { dispatchExtra, integrate, assignGate, isIntegrated, idle }
//     index.js가 쓰는 연결부. 바깥 세상은 함수로만 받는다(테스트는 가짜 방·동료 + 실제 git)
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { m } from '../public/i18n.js';
import { writeFileAtomic } from './safe-write.js';
import { branchExists, worktreeDirty, containsBranch, countAhead, headOf, mergeWorktree, defaultTarget, BRANCH_PREFIX } from './worktree.js';
import type { Worktree } from './worktree.js';

export type Integration = { mode: 'git'; branch: string | null; verify: string | null };
export type IntegrationView = Integration | { mode: 'none'; branch: null; verify: null };
type Translate = (key: string, vars?: Record<string, unknown>) => string;
// quests.js 퀘스트 중 이 모듈이 읽는 필드
export type PlanItem = { key: string; title?: string; deps?: string[] };
export type QuestSub = { id: string; planKey?: string; agentId?: string | null; round?: number; status?: string; endedAt?: number | null; summary?: string; files?: string[]; branch?: string | null };
export type QuestLike = { id: string; roomId?: string; round?: number; plan?: { items?: PlanItem[] } | null; subs?: QuestSub[] };
export type IntegAgent = { id: string; name?: string; worktree?: Worktree | null };
export type VerifyResult = { ok: boolean; code: number | null; output: string; timedOut: boolean };
export type IntegrationResult =
  | { ok: true; already?: true; ahead: number; commit?: string; targetPath?: string | null; verified?: { command: string } | null }
  | { ok: false; reason: string; behind?: number; code?: number | null; timedOut?: boolean; output?: string; files?: string[]; error?: string; targetPath?: string };
export type RunIntegrationOpts = {
  wt: Worktree; target: string; verify?: string | null; message?: string; timeoutMs?: number;
  runVerify?: (command: string, cwd: string, timeoutMs: number) => Promise<VerifyResult>;
};

export const INTEGRATION_MODES: unknown[] = ['none', 'git'];
export const INTEG_BRANCH_MAX = 200;
export const INTEG_VERIFY_MAX = 500;
export const VERIFY_TIMEOUT_MS = 15 * 60 * 1000;
export const VERIFY_OUTPUT_MAX = 2000;
const HANDOFF_SUMMARY_MAX = 600;
const HANDOFF_FILES_MAX = 10;
const HANDOFF_DEPS_MAX = 8;
// git 브랜치 이름으로 쓸 수 있는 글자만 (공백·~^:?*[\ 등은 거부). '-'로 시작하면 옵션으로 읽히니 거부
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._\/-]+$/;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function validateIntegration(input: unknown): { integration: Integration | null; error?: undefined } | { error: ReturnType<typeof m>; integration?: undefined } {
  if (input == null) return { integration: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: m('room.err.integInvalid') };
  const value = input as Record<string, unknown>;
  const mode = value.mode ?? 'none';
  if (!INTEGRATION_MODES.includes(mode)) return { error: m('room.err.integInvalid') };
  if (mode === 'none') return { integration: null };
  if (value.branch != null && typeof value.branch !== 'string') return { error: m('room.err.integBranch') };
  if (value.verify != null && typeof value.verify !== 'string') return { error: m('room.err.integVerify', { max: INTEG_VERIFY_MAX }) };
  const branch = str(value.branch), verify = str(value.verify);
  if (branch && (branch.length > INTEG_BRANCH_MAX || !BRANCH_RE.test(branch))) return { error: m('room.err.integBranch') };
  // 동료 브랜치(jimusho/*)를 통합 브랜치로 쓰면 다시 "동료끼리 병합"이 된다
  if (branch.startsWith(BRANCH_PREFIX)) return { error: m('room.err.integPeerBranch', { prefix: BRANCH_PREFIX }) };
  if (verify.length > INTEG_VERIFY_MAX || /[\r\n]/.test(verify)) return { error: m('room.err.integVerify', { max: INTEG_VERIFY_MAX }) };
  return { integration: { mode: 'git', branch: branch || null, verify: verify || null } };
}

export function integrationOf(room: { integration?: unknown } | null | undefined): IntegrationView {
  const v = validateIntegration(room?.integration);
  return v.integration || { mode: 'none', branch: null, verify: null };
}

const excerpt = (s: unknown, max: number) => {
  const cps = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim());
  return cps.length > max ? cps.slice(0, max).join('') + '…' : cps.join('');
};

// 앞 단계 인계: 이 sub의 계획 항목이 기다린(deps) 항목마다, 같은 차수에서 보고된 마지막 sub의 요약·파일
export function handoffText(quest: QuestLike, sub: QuestSub | null | undefined, { nameOf = () => null, t }: { nameOf?: (id: string | null | undefined) => string | null | undefined; t: Translate }): string {
  const item = (quest?.plan?.items || []).find((x) => x.key === sub?.planKey);
  const deps = Array.isArray(item?.deps) ? item.deps.slice(0, HANDOFF_DEPS_MAX) : [];
  const round = sub?.round ?? quest?.round ?? 1;
  const parts = [];
  for (const key of deps) {
    const done = (quest.subs || []).filter((s) => s.planKey === key && (s.round ?? 1) === round && (s.status === 'reported' || s.status === 'done'))
      .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0)).at(-1);
    if (!done) continue;
    const dep = quest.plan!.items!.find((x) => x.key === key);
    const lines = [t('qb.integ.handoffItem', { key, title: excerpt(dep?.title ?? key, 80), name: nameOf(done.agentId) || done.agentId || '?' })];
    const summary = excerpt(done.summary, HANDOFF_SUMMARY_MAX);
    lines.push('  ' + (summary || t('qb.integ.handoffNoSummary')));
    const files = (done.files || []).slice(0, HANDOFF_FILES_MAX);
    if (files.length) lines.push('  ' + t('qb.integ.handoffFiles', { files: files.join(', ') }) + (done.files!.length > files.length ? ' …' : ''));
    if (done.branch) lines.push('  ' + t('qb.integ.handoffBranch', { branch: done.branch }));
    parts.push(lines.join('\n'));
  }
  return parts.length ? [t('qb.integ.handoffHead'), ...parts].join('\n') : '';
}

// git 통합 방의 배정 글 끝에 붙이는 작업 규칙 (PM 워크플로: 시작·보고 전에 통합 브랜치를 받고, 동료 브랜치끼리는 합치지 않는다)
export function syncText({ integration, agent, target, t }: { integration: IntegrationView | null | undefined; agent: { worktree?: Worktree | null } | null | undefined; target: string | null | undefined; t: Translate }): string {
  if (integration?.mode !== 'git') return '';
  if (!agent?.worktree) return t('qb.integ.syncDirect', { target: target || t('qb.integ.targetUnknown') });
  const params = { target: target || t('qb.integ.targetUnknown'), branch: agent.worktree.branch, verify: integration.verify || '' };
  return t(integration.verify ? 'qb.integ.syncWorktreeVerify' : 'qb.integ.syncWorktree', params);
}

// 검증 명령 실행 (셸). 출력은 끝부분만 남긴다
export function defaultRunVerify(command: string, cwd: string, timeoutMs = VERIFY_TIMEOUT_MS): Promise<VerifyResult> {
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, { cwd, shell: true, windowsHide: true, env: { ...process.env, CI: process.env.CI ?? '1' } });
    } catch (e) { resolve({ ok: false, code: null, output: String((e as Error)?.message || e), timedOut: false }); return; }
    const keep = (c: string | Buffer) => { out = (out + c).slice(-VERIFY_OUTPUT_MAX * 2); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* 이미 끝남 */ } }, timeoutMs);
    child.on('error', (e) => keep(`\n${e.message}`));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: !timedOut && code === 0, code, output: out.slice(-VERIFY_OUTPUT_MAX), timedOut });
    });
  });
}

/**
 * 동료 브랜치를 통합 브랜치에 합친다.
 *  1. 동료 worktree에 커밋 안 된 변경이 없어야 한다 (dirty)
 *  2. 동료 브랜치가 통합 브랜치 끝을 이미 품고 있어야 한다 (needsSync) — 충돌은 동료가 자기 worktree에서 푼다
 *  3. 검증 명령을 동료 worktree에서 돌린다. 2가 참이면 병합 결과의 파일 트리 = 동료 브랜치 트리라서
 *     통합 폴더(다른 동료가 일하는 곳일 수 있다)를 건드리지 않고 병합본을 검증하는 셈이다
 *  4. 검증하는 동안 어느 쪽이든 움직였으면 병합하지 않는다 (changed)
 *  5. mergeWorktree(--no-ff)
 */
export async function runIntegration({ wt, target, verify = null, message, timeoutMs = VERIFY_TIMEOUT_MS, runVerify = defaultRunVerify }: RunIntegrationOpts): Promise<IntegrationResult> {
  if (!branchExists(wt.repo, wt.branch)) return { ok: false, reason: 'branchMissing' };
  if (!branchExists(wt.repo, target)) return { ok: false, reason: 'targetMissing' };
  if (worktreeDirty(wt.path)) return { ok: false, reason: 'dirty' };
  // 이미 통합 브랜치에 다 들어 있으면 합칠 것이 없다 (병합 커밋 때문에 아래 needsSync보다 먼저 본다)
  if (containsBranch(wt.repo, target, wt.branch)) return { ok: true, already: true, ahead: 0 };
  if (!containsBranch(wt.repo, wt.branch, target)) return { ok: false, reason: 'needsSync', behind: countAhead(wt.repo, wt.branch, target) };
  const ahead = countAhead(wt.repo, target, wt.branch);
  const before = { branch: headOf(wt.repo, wt.branch), target: headOf(wt.repo, target) };
  let verified: { command: string } | null = null;
  if (verify) {
    const v = await runVerify(verify, wt.path, timeoutMs);
    if (!v.ok) return { ok: false, reason: 'verifyFailed', code: v.code, timedOut: !!v.timedOut, output: v.output };
    verified = { command: verify };
  }
  if (headOf(wt.repo, wt.branch) !== before.branch || headOf(wt.repo, target) !== before.target || worktreeDirty(wt.path)) return { ok: false, reason: 'changed' };
  const r = mergeWorktree(wt, target, { message });
  if (!r.ok) return { ok: false, reason: r.reason, files: r.files, error: r.error, targetPath: r.targetPath };
  return { ok: true, commit: r.commit, ahead: r.ahead, targetPath: r.targetPath, verified };
}

// 실패 사유 → 게시판에 보낼 안내 (다음에 무엇을 맡길지까지 적는다)
const FAIL_TEXT: Record<string, string> = {
  dirty: 'qb.integ.ev.fail.dirty', needsSync: 'qb.integ.ev.fail.needsSync', verifyFailed: 'qb.integ.ev.fail.verifyFailed',
  changed: 'qb.integ.ev.fail.changed', conflict: 'qb.integ.ev.fail.conflict', targetDirty: 'qb.integ.ev.fail.targetDirty',
  branchMissing: 'qb.integ.ev.fail.branchMissing', targetMissing: 'qb.integ.ev.fail.targetMissing',
};
const lastReported = (quest: QuestLike, key: string) => (quest.subs || [])
  .filter((s) => s.planKey === key && (s.round ?? 1) === (quest.round ?? 1) && (s.status === 'reported' || s.status === 'done'))
  .sort((x, y) => (x.endedAt ?? 0) - (y.endedAt ?? 0)).at(-1);

export type IntegratorOpts = {
  roomOf: (roomId: string | undefined) => { integration?: unknown } | null | undefined;
  agentOf: (id: string | null | undefined) => IntegAgent | null | undefined;
  log?: (agentId: string, icon: string, text: unknown, level: string, extra: { roomId: string }) => void;
  enqueue?: (roomId: string, ev: Record<string, unknown>) => void;
  t: Translate;
  file?: string | null;
  run?: (opts: RunIntegrationOpts) => Promise<IntegrationResult>;
  onSaveError?: (e: unknown) => void;
};
export function createIntegrator({ roomOf, agentOf, log = () => {}, enqueue = () => {}, t, file = null, run = runIntegration, onSaveError = () => {} }: IntegratorOpts) {
  // 통합 브랜치에 들어간 sub 기록 (data/integrations.json { [subId]: { questId, branch, target, commit, at } }).
  //  동료 브랜치는 보고 뒤에도 앞으로 나가므로 "지금 브랜치가 통합 브랜치에 들어 있나"만으로는 판단할 수 없다
  type Done = { questId: string; branch: string; target: string; commit: string | null; at: number };
  let done: Record<string, Done> = {};
  if (file) { try { done = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { done = {}; } }
  const save = () => {
    if (!file) return;
    try { mkdirSync(dirname(file), { recursive: true }); writeFileAtomic(file, JSON.stringify(done, null, 2)); } catch (e) { onSaveError(e); }
  };
  const running = new Map<string, { subId: string; promise: Promise<unknown> }>(); // roomId → { subId, promise } (방마다 한 번에 하나: 통합 브랜치가 하나이므로)
  const targetOf = (integ: IntegrationView, a: { worktree?: Worktree | null } | null | undefined) => integ.branch || (a?.worktree ? defaultTarget(a.worktree) : null);

  // 하위 의뢰 배정 글 끝에 붙일 것: 모든 방 = 앞 단계 인계, git 방 = 작업 규칙
  function dispatchExtra(a: IntegAgent | null | undefined, quest: QuestLike | null | undefined, subId: string): string {
    try {
      const sub = quest?.subs?.find((s) => s.id === subId);
      if (!quest || !sub) return '';
      const integ = integrationOf(roomOf(quest.roomId));
      const target = integ.mode === 'git' ? targetOf(integ, a) : null;
      const parts = [
        handoffText(quest, sub, { nameOf: (id) => agentOf(id)?.name ?? null, t }),
        syncText({ integration: integ, agent: a, target, t }),
      ].filter(Boolean);
      return parts.length ? `\n\n${parts.join('\n\n')}` : '';
    } catch { return ''; }
  }

  function finish({ roomId, quest, sub, a, wt, target, res }: { roomId: string; quest: QuestLike; sub: QuestSub; a: IntegAgent; wt: Worktree; target: string; res: IntegrationResult }) {
    const base = { roomId, questId: quest.id, subId: sub.id };
    const data = { agentId: a.id, planKey: sub.planKey };
    if (res.ok) {
      done[sub.id] = { questId: quest.id, branch: wt.branch, target, commit: res.commit ?? null, at: Date.now() };
      save();
      const text = res.already ? t('qb.integ.ev.already', { branch: wt.branch, target })
        : t('qb.integ.ev.merged', { branch: wt.branch, target, commit: res.commit, count: res.ahead, verify: res.verified ? res.verified.command : '-' });
      log(a.id, '🔀', res.already ? m('log.integAlready', { name: a.name, branch: wt.branch, target })
        : m('log.integMerged', { name: a.name, branch: wt.branch, target, count: res.ahead, commit: res.commit }), 'success', { roomId });
      enqueue(roomId, { ...base, type: 'integration.merged', data: { ...data, text } });
      return;
    }
    const detail = res.reason === 'conflict' ? (res.files || []).join(', ')
      : res.reason === 'verifyFailed' ? (res.timedOut ? 'timeout · ' : '') + String(res.output || '').slice(-600)
      : res.reason === 'needsSync' ? String(res.behind ?? '')
      : res.reason === 'targetDirty' ? String(res.targetPath || '')
      : String(res.error || '');
    const text = t(FAIL_TEXT[res.reason] || 'qb.integ.ev.fail.other', { branch: wt.branch, target, detail, reason: res.reason });
    log(a.id, '⚠️', m('log.integFailed', { name: a.name, branch: wt.branch, target, reason: res.reason }), 'warn', { roomId });
    enqueue(roomId, { ...base, type: 'integration.failed', data: { ...data, reason: res.reason, text } });
  }

  // 게시판 integrate 도구 (board-api). 검증·병합은 비동기 — 끝나면 게시판 outbox에 결과 이벤트
  function integrate({ roomId, quest, sub }: { roomId: string; quest: QuestLike; sub: QuestSub }) {
    const integ = integrationOf(roomOf(roomId));
    if (integ.mode !== 'git') return { ok: false, error: 'integrationOff' };
    const a = agentOf(sub.agentId);
    if (!a) return { ok: false, error: 'noSuchAgent' };
    if (!a.worktree) return { ok: false, error: 'noWorktree' };
    const target = targetOf(integ, a);
    if (!target) return { ok: false, error: 'noTarget' };
    if (running.has(roomId)) return { ok: false, error: { code: 'integrationBusy', detail: running.get(roomId)!.subId } };
    const wt = { ...a.worktree };
    log(a.id, '🔀', m('log.integStart', { name: a.name, branch: wt.branch, target }), 'info', { roomId });
    const promise = Promise.resolve()
      .then(() => run({ wt, target, verify: integ.verify, message: t('merge.mergeMsg', { branch: wt.branch, target, name: a.name }) }))
      .catch((e): IntegrationResult => ({ ok: false, reason: 'git', error: String(e?.message || e) }))
      .then((res) => finish({ roomId, quest, sub, a, wt, target, res }))
      .catch(() => {})
      .finally(() => running.delete(roomId));
    running.set(roomId, { subId: sub.id, promise });
    return { ok: true, result: { started: true, branch: wt.branch, target, verify: integ.verify } };
  }

  // 배정 게이트 (board-api assign): git 방에서 앞 항목의 마지막 보고 sub가 worktree 동료의 것이면 통합됐어야 한다.
  //  통합 기록이 없어도 그 동료 브랜치가 이미 통합 브랜치에 들어 있으면(사람이 [병합] 버튼으로 합침) 통과.
  //  동료가 해고됐거나 worktree가 없거나 브랜치가 사라졌으면 막지 않는다(영영 못 나아가지 않게)
  function assignGate({ roomId, quest, planKey }: { roomId: string; quest: QuestLike; planKey: string }): { ok: true } | { ok: false; keys: string[] } {
    const integ = integrationOf(roomOf(roomId));
    if (integ.mode !== 'git') return { ok: true };
    const item = (quest.plan?.items || []).find((x) => x.key === planKey);
    const keys: string[] = [];
    for (const key of item?.deps || []) {
      const sub = lastReported(quest, key);
      if (!sub || done[sub.id]) continue;
      const wt = agentOf(sub.agentId)?.worktree;
      if (!wt || !branchExists(wt.repo, wt.branch)) continue;
      const target = targetOf(integ, { worktree: wt });
      if (!target || !branchExists(wt.repo, target)) continue;
      if (!containsBranch(wt.repo, target, wt.branch)) keys.push(key);
    }
    return keys.length ? { ok: false, keys } : { ok: true };
  }

  return {
    dispatchExtra, integrate, assignGate,
    isIntegrated: (subId: string) => !!done[subId],
    idle: () => Promise.all([...running.values()].map((r) => r.promise)), // 테스트용: 진행 중인 통합이 끝날 때까지
  };
}
