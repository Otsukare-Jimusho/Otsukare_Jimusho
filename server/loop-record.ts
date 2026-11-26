// 랄프 모드(자동 반복 퀘스트의 loop.fresh) 작업 기록: 새 세션으로 시작하는 동료에게 붙여 줄 지난 차수 기록 (순수 함수)
//  - 기록 원본은 퀘스트 저장값이다: 차수별 하위 의뢰 보고 요약(sub.summary·files)과, 게시판이 다음 차수를 열 때 남긴 사유
//    (timeline boardNote, round = 새 차수, loop = 사용 횟수 — quests.js nextRound)
//  - 대화가 비어 있으므로 이것이 이어받을 맥락의 전부다. 길면 오래된 차수부터 뺀다
//
// loopRecord(quest, { t, nameOf, max? }) → string   배정 글 끝에 붙일 글('\n\n'로 시작). 그대로 덧붙이면 된다

export type RecordSub = { round?: number; planKey?: string; agentId?: string | null; status?: string; summary?: string; files?: string[] };
export type RecordEntry = { kind?: string; round?: unknown; loop?: unknown; text?: unknown };
export type RecordQuest = { round?: number; subs?: RecordSub[]; timeline?: RecordEntry[] };
type T = (key: string, p?: Record<string, unknown>) => string;

export const RECORD_MAX = 6000; // 붙이는 기록 전체 상한(자)
export const SUMMARY_CLIP = 600; // 하위 의뢰 요약 하나 상한(자)
const FILES_SHOWN = 8;
const ST_KEY = { reported: 'qb.loopRecord.st.reported', failed: 'qb.loopRecord.st.failed' } as const;

const clipText = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

function roundBlock(q: RecordQuest, r: number, { t, nameOf }: { t: T; nameOf: (id: string) => string }): string | null {
  const lines: string[] = [];
  for (const s of q.subs || []) {
    if ((s.round ?? 1) !== r) continue;
    const st = s.status === 'reported' || s.status === 'done' ? 'reported' : s.status === 'failed' ? 'failed' : null;
    if (!st) continue; // 취소·진행 중은 기록하지 않는다
    const summary = clipText(oneLine(s.summary), SUMMARY_CLIP) || t('qb.loopRecord.noSummary');
    const files = (s.files || []).slice(0, FILES_SHOWN);
    const more = (s.files || []).length - files.length;
    const fileTxt = files.length ? ` ${t('qb.loopRecord.files', { files: files.join(', ') + (more > 0 ? ` +${more}` : '') })}` : '';
    lines.push(`- [${s.planKey || '?'}] ${s.agentId ? nameOf(s.agentId) : '?'} · ${t(ST_KEY[st])}: ${summary}${fileTxt}`);
  }
  // 이 차수를 마치고 다음 차수를 연 사유 (새 차수 번호로 저장돼 있다)
  const why = (q.timeline || []).filter((e) => e.kind === 'boardNote' && e.round === r + 1 && e.loop != null).map((e) => oneLine(e.text)).filter(Boolean).pop();
  if (why) lines.push(`- ${t('qb.loopRecord.reason', { text: clipText(why, SUMMARY_CLIP) })}`);
  if (!lines.length) return null;
  return `### ${t('qb.loopRecord.round', { n: r })}\n${lines.join('\n')}`;
}

export function loopRecord(q: RecordQuest | null | undefined, { t, nameOf = (id) => id, max = RECORD_MAX }: { t: T; nameOf?: (id: string) => string; max?: number }): string {
  if (!q) return '';
  const round = Math.max(1, q.round ?? 1);
  const blocks: string[] = [];
  let used = 0, omitted = 0;
  for (let r = round - 1; r >= 1; r--) { // 최근 차수부터 담고, 넘치면 그보다 오래된 차수는 뺀다
    const b = roundBlock(q, r, { t, nameOf });
    if (!b) continue;
    if (omitted || used + b.length > max) { omitted++; continue; }
    blocks.unshift(b); used += b.length;
  }
  const parts = [t('qb.loopRecord.head', { round })];
  if (blocks.length) parts.push(t('qb.loopRecord.intro'), ...blocks);
  if (omitted) parts.push(t('qb.loopRecord.omitted', { n: omitted }));
  parts.push(t('qb.loopRecord.ask'));
  return '\n\n' + parts.join('\n\n');
}
