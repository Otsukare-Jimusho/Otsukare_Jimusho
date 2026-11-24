// 게시판 담당 프롬프트 (기획서 7.3 행동 원칙 1~10, 11.4 프롬프트 모양) — 소유: dev1
// 이 모듈은 index.js를 import하지 않는다. 순수 함수만 둔다.
//
// ── 계약 (W0 확정) ─────────────────────────────────────────────────────────────
//   BOARD_PROMPT_REV: number
//     게시판 시스템 프롬프트 판. 값이 바뀌면 boards가 새 대화로 출근시키고 digest를 보낸다(11.2·T3-11).
//   boardPrompt(room, t) → string
//     room = { id, name }, t = 서버 언어 번역 함수. --append-system-prompt 값.
//     systemPromptOf·jobPrompt를 거치지 않는다. 7.3 원칙 1~10 전부를 담는다. 예외를 던지지 않는다.
//     + D-Z19: "더 진행하지 않을 항목은 cancel_sub에 abandon:true(뒤 항목 취소). 실패 항목은 보통 다른 동료에게 다시 assign".
//   batchPrompt(header, events, t) → string   (dev5와 합의: dev1 담당, boards.js가 deps.batchPrompt로 부른다)
//     header = { batchId, active: [{ questId, status, open }] }   open = 미완료 하위 의뢰 수
//     events = outbox 이벤트 배열(contracts 1.1: { id, type, origin, questId?, subId?, taskRev?, at, tries, data? })
//       data 출발점(dev5): text(사람 글), summary(하위 보고 원문), failCode, title
//     첫 줄: 상태 한 줄 `[오츠카레 사무소 · 게시판 이벤트 · 묶음 <batchId> · 활성 퀘스트 n건(…)]`
//     그다음 이벤트마다 한 줄. summary·text는 300자 발췌, 줄바꿈은 공백으로. 사람·동료 글은 인용(데이터)으로 표시.
//     결과에 sanitizePaste(…, { quest: true })를 여기서 적용해 돌려준다(writePrompt가 한 번 더 해도 결과가 같다 — 멱등).
//     이벤트 줄: `• <type> · <questId>[ · sub <subId>][ · key <planKey>][ · round n][ · agent <id>][ · fail <code>][ · reason r][ · files n][ · human]`
//       사람·동료 글은 다음 줄에 `  text: "…"`(JSON 문자열 — 한 줄, 따옴표·줄바꿈 이스케이프)로 인용한다. data 필드는 D-E1.
//     빈 events여도 상태 한 줄은 만든다. 예외를 던지지 않는다.
// ───────────────────────────────────────────────────────────────────────────────

import { sanitizePaste } from './sanitize-paste.js';
import { integrationOf } from './integration.js';

export const BOARD_PROMPT_REV = 1;
export const EXCERPT_MAX = 300;

export type Translate = (key: string, params?: Record<string, unknown>) => string;
export type BoardRoom = { id?: string; name?: string; integration?: unknown };
// outbox 이벤트(contracts 1.1). 저장·외부에서 온 값이라 모양을 믿지 않고 하나씩 확인한다
export type BoardEvent = { type?: unknown; origin?: unknown; questId?: unknown; subId?: unknown; tries?: unknown; data?: unknown };
export type BatchHeader = { batchId?: unknown; active?: unknown };
type EventData = Record<string, unknown> & { round?: number; files?: number };


// 300자 발췌(코드 포인트 기준), 넘치면 … 를 붙인다
export function excerpt(text: unknown, max = EXCERPT_MAX): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  const cps = Array.from(s);
  return cps.length > max ? cps.slice(0, max).join('') + '…' : s;
}

// 방 이름은 프롬프트 안에서 따옴표 안에 들어간다 → 줄바꿈·제어 문자를 지우고 길이를 줄인다
const roomName = (room: BoardRoom | null | undefined) => excerpt(sanitizePaste(room?.name ?? room?.id ?? ''), 60).replace(/['"]/g, '’');

// room.integration(방 작업 방식)이 git이면 통합 절을 덧붙인다. 그 밖의 방은 기본 프롬프트 그대로(git이라는 말이 없다)
export function boardPrompt(room: BoardRoom | null | undefined, t: Translate): string {
  try {
    const base = t('qb.boardPrompt.text', { room: roomName(room) });
    const integ = integrationOf(room);
    if (integ.mode !== 'git') return base;
    const target = integ.branch ? `\`${integ.branch}\`` : t('qb.boardPrompt.gitTargetBase');
    const verify = integ.verify ? t('qb.boardPrompt.gitVerify', { verify: integ.verify }) : t('qb.boardPrompt.gitNoVerify');
    return `${base}\n\n${t('qb.boardPrompt.git', { target, verify })}`;
  } catch {
    return '';
  }
}

const ID_RE = /^[\w.:-]{1,80}$/;
const id = (v: unknown): string | null => (typeof v === 'string' && ID_RE.test(v) ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
const word = (v: unknown): string | null => (typeof v === 'string' && ID_RE.test(v) ? v : null);
const quoted = (v: unknown) => JSON.stringify(excerpt(v));

function eventLines(ev: BoardEvent | null | undefined): string[] {
  if (!ev || typeof ev !== 'object') return [];
  const d = (ev.data && typeof ev.data === 'object' ? ev.data : {}) as EventData;
  const parts = [word(ev.type) ?? 'event'];
  const q = id(ev.questId); if (q) parts.push(q);
  const sub = id(ev.subId); if (sub) parts.push(`sub ${sub}`);
  const key = id(d.planKey ?? d.key); if (key) parts.push(`key ${key}`);
  if (Number.isInteger(d.round)) parts.push(`round ${d.round}`);
  const agent = id(d.agentId); if (agent) parts.push(`agent ${agent}`);
  const fc = d.failCode != null ? excerpt(d.failCode, 60) : ''; if (fc) parts.push(`fail ${JSON.stringify(fc)}`);
  const reason = word(d.reason); if (reason) parts.push(`reason ${reason}`);
  const change = word(d.change); if (change) parts.push(`change ${change}${id(d.assignee) ? ' → ' + id(d.assignee) : ''}`);
  if (Number.isInteger(d.files) && d.files! > 0) parts.push(`files ${d.files}`);
  const ids = (xs: unknown) => (Array.isArray(xs) ? xs.map(id).filter(Boolean).slice(0, 30).join(',') : '');
  if (ids(d.add)) parts.push(`add ${ids(d.add)}`);
  if (ids(d.remove)) parts.push(`remove ${ids(d.remove)}`);
  if (ev.origin === 'human') parts.push('human');
  if (Number.isInteger(ev.tries) && (ev.tries as number) > 0) parts.push(`retry ${ev.tries}`);
  const out = [`• ${parts.join(' · ')}`];
  if (d.title != null && String(d.title).trim()) out.push(`  title: ${quoted(d.title)}`);
  if (d.text != null && String(d.text).trim()) out.push(`  text: ${quoted(d.text)}`);
  if (d.summary != null && String(d.summary).trim()) out.push(`  summary: ${quoted(d.summary)}`);
  return out;
}

export function batchPrompt(header: BatchHeader | null | undefined, events: unknown, t: Translate): string {
  try {
    const active: unknown[] = Array.isArray(header?.active) ? header.active : [];
    const list = active.map((x) => { const a = x as { questId?: unknown; status?: unknown; open?: unknown } | null; return [id(a?.questId), word(a?.status), Number.isInteger(a?.open) ? t('qb.boardPrompt.open', { n: a!.open }) : null].filter(Boolean).join(' '); }).filter(Boolean).join(', ');
    const head = t('qb.boardPrompt.batchHeader', { batchId: id(header?.batchId) ?? '?', n: active.length, list: list || '-' });
    const lines = (Array.isArray(events) ? events as BoardEvent[] : []).flatMap(eventLines);
    const tail = t('qb.boardPrompt.batchTail');
    return sanitizePaste([head, ...lines, tail].join('\n'), { quest: true });
  } catch {
    return '';
  }
}
