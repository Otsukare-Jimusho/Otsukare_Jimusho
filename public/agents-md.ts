// 방 규칙 AGENTS.md 내보내기·불러오기 (기획서 v4 5장 3단계, 업무 계약 7.1·7.2)
//  - 순수 함수만 둔다(DOM·저장 없음). 다운로드·파일 고르기·미리보기 화면은 room-ui.js(dev6)
//  - 내보내기: 머리 HTML 주석 한 줄 + "# <방 이름>" + 방 규칙 + 붙은 묶음마다 "## <묶음 이름>" + (선택) "## 사무소 규칙"
//  - 불러오기: 내보낸 파일이면 머리 주석·"# <방 이름>"·사무소 절을 버리고, "## <제목>" 절은 묶음 후보로 돌려준다
//    (사용자가 "묶음으로 만들까요?"에서 고른다. 고르지 않은 절은 rulesWithBundles로 규칙 칸에 되붙인다)
//  - 가짜 머리말·길이 검사는 저장할 때 서버(rooms.js validateRules)가 한다. 여기 issues는 미리보기 표시용
import { t } from './i18n.js';

// rooms.js와 같은 한도 (tests/agents-md.test.js가 rooms.js 값과 같은지 확인한다)
export const RULES_MAX = 4000; // 방 규칙·묶음 본문 (UTF-16 길이)
export const NAME_MAX = 20; // 묶음 이름 (grapheme)
// 사무소 규칙 + 효과 방 규칙(방 규칙 + 묶음) 합계 한도 (PM 결정: additionalContext 1만 자 안에 세 블록이 들어가게)
// 미리보기는 사무소 규칙 몫을 모르므로 효과 규칙 단독으로만 본다. 정확한 검사는 저장 때 rooms.js(room.err.totalTooLong)
export const EFFECTIVE_MAX = 5000;

// rooms.js FAKE_LINE과 같은 모양: 주입 블록의 머리말·구분선을 흉내 낸 줄
const FAKE_LINE = [
  /^\[\s*오츠카레 사무소\s*·/, /^\[\s*otsukare jimusho\s*·/i,
  /^===\s*방 규칙/, /^===\s*room rules/i,
  /^===\s*사무소 규칙/, /^===\s*office rules/i,
  /^===\s*직업·추가 지시/, /^===\s*job and extra instructions/i,
];
export const isFakeLine = (line: unknown) => FAKE_LINE.some((re) => re.test(String(line).trimStart()));

// 내보낸 파일의 표지: 언어와 관계없이 알아본다 (팩이 문구를 바꿔도 불러오기가 깨지지 않게 고정 문자열도 함께 본다)
//  (\b는 한글 뒤에서 경계로 잡히지 않아 쓰지 않는다)
const MARK_RE = /^<!--\s*(?:오츠카레 사무소에서 내보냄|Exported from Otsukare Jimusho)(?=\s|-->)(.*?)-->\s*$/i;
const OFFICE_HEADINGS = ['사무소 규칙', 'office rules'];

const nl = (s: unknown) => String(s ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
const body = (s: unknown) => nl(s).replace(/^\s*\n/, '').replace(/\s+$/, '');
const oneLine = (s: unknown) => String(s ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemeLen = (s: string) => (segmenter ? [...segmenter.segment(s)].length : [...s].length);
const pad2 = (n: number) => String(n).padStart(2, '0');

// now(Date | ms) → 로컬 날짜 YYYY-MM-DD
export function dateOf(now: Date | number = Date.now()) {
  const d = now instanceof Date ? now : new Date(Number(now));
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 다운로드 파일 이름 AGENTS-<방>.md (파일 이름에 못 쓰는 글자 → _)
export function agentsMdFileName(roomName: unknown) {
  const s = oneLine(roomName).replace(/[\\/:*?"<>|]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
  return `AGENTS-${s || 'room'}.md`;
}

// room: { name, rules, rulesRev }   (방 자체 규칙. 묶음을 합친 효과 규칙이 아니다)
// bundles: [{ name, rules }]       (방에 붙은 순서 = bundleIds 순)
// office: null | { rules, rulesRev }   includeOffice가 true이고 사무소 규칙이 있을 때만 절을 넣는다
// → 문자열 (끝 줄바꿈 하나)
export type BundleDraft = { name: string; rules: string };
export type ExportInput = {
  room?: { name?: string; rules?: string; rulesRev?: number } | null;
  bundles?: (BundleDraft | null | undefined)[];
  office?: { rules?: string; rulesRev?: number } | null;
  includeOffice?: boolean;
  lang?: string;
  now?: Date | number;
};
export function exportAgentsMd({ room, bundles = [], office = null, includeOffice = false, lang, now = Date.now() }: ExportInput = {}): string {
  const rev = Number(room?.rulesRev) || 0;
  const head = `<!-- ${t('agentsMd.exportedComment', { rev, date: dateOf(now) }, lang)} -->`;
  const out = [head, `# ${oneLine(room?.name) || '?'}`];
  const rules = body(room?.rules);
  if (rules) out.push(rules);
  for (const b of Array.isArray(bundles) ? bundles : []) {
    if (!b) continue;
    out.push(`## ${oneLine(b.name) || '?'}`);
    const r = body(b.rules);
    if (r) out.push(r);
  }
  const officeRules = body(office?.rules);
  if (includeOffice && officeRules) out.push(`## ${t('agentsMd.officeHeading', {}, lang)}`, officeRules);
  return `${out.join('\n\n')}\n`;
}

// 코드 울타리(``` · ~~~) 밖의 "## 제목" 줄만 절 머리로 본다. "###"는 본문
const H2 = /^ {0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const H1 = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function splitSections(lines: string[]) {
  const main: string[] = [];
  const sections: { name: string; lines: string[] }[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const f = line.match(FENCE);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
    }
    const h = !fence && !f ? line.match(H2) : null;
    if (h) { sections.push({ name: h[1].trim(), lines: [] }); continue; }
    (sections.length ? sections[sections.length - 1]!.lines : main).push(line);
  }
  return { main, sections };
}

const isOfficeHeading = (name: string, lang?: string) => {
  const n = name.trim().toLowerCase();
  return OFFICE_HEADINGS.includes(n) || n === t('agentsMd.officeHeading', {}, lang).trim().toLowerCase();
};

// 미리보기용 검사: 저장 때 서버가 거부할 것을 미리 보여 준다
export type MdIssue = {
  part: 'rules' | 'bundle' | 'all'; index?: number;
  kind: 'fakeLine' | 'tooLong' | 'nameEmpty' | 'nameChars' | 'nameTooLong' | 'bundleEmpty' | 'effectiveTooLong';
  line?: number; text?: string; length?: number; max?: number;
};
type Where = Pick<MdIssue, 'part' | 'index'>;
function issuesOf(rules: string, bundles: BundleDraft[]): MdIssue[] {
  const issues: MdIssue[] = [];
  const scan = (text: string, where: Where) => {
    text.split('\n').forEach((line, i) => {
      if (isFakeLine(line)) issues.push({ ...where, kind: 'fakeLine', line: i + 1, text: line });
    });
    if (text.length > RULES_MAX) issues.push({ ...where, kind: 'tooLong', length: text.length, max: RULES_MAX });
  };
  scan(rules, { part: 'rules' });
  bundles.forEach((b, index) => {
    const where: Where = { part: 'bundle', index };
    // rooms.js validateName과 같은 기준: 빈 값·#·20 grapheme 초과 (줄바꿈은 제목 한 줄이라 생기지 않는다)
    if (!b.name) issues.push({ ...where, kind: 'nameEmpty' });
    else if (b.name.includes('#')) issues.push({ ...where, kind: 'nameChars' });
    else if (graphemeLen(b.name.normalize('NFC')) > NAME_MAX) issues.push({ ...where, kind: 'nameTooLong', max: NAME_MAX });
    if (!b.rules) issues.push({ ...where, kind: 'bundleEmpty' }); // rooms.js room.err.bundleEmpty
    scan(b.rules, where);
  });
  return issues;
}

// text → { rules, bundles: [{ name, rules }], dropped, exported, meta, issues }
//  rules:    "## " 절 앞까지의 본문 (내보낸 파일이면 머리 주석·"# <방 이름>" 제외)
//  bundles:  "## <제목>" 절마다 하나 (묶음 후보). 내보낸 파일의 마지막 "## 사무소 규칙"부터 끝까지는 버린다
//  dropped:  버린 것 'comment' | 'title' | 'office' (나온 순서)
//  exported: 오츠카레 사무소가 내보낸 파일인지. meta: { roomName?, rev?, date? }
//  issues:   [{ part: 'rules'|'bundle', index?, kind: 'fakeLine'|'tooLong'|'nameEmpty'|'nameChars'|'nameTooLong'|'bundleEmpty', line?, text?, length?, max? }]
//            + 묶음을 모두 붙였을 때 합친 본문이 길면 { part: 'all', kind: 'effectiveTooLong', length, max }
export type ParsedAgentsMd = {
  rules: string; bundles: BundleDraft[]; dropped: ('comment' | 'title' | 'office')[]; exported: boolean;
  meta: { roomName?: string; rev?: number; date?: string }; issues: MdIssue[];
};
export function parseAgentsMd(text: unknown, { lang }: { lang?: string } = {}): ParsedAgentsMd {
  let lines = nl(text).split('\n');
  const dropped: ParsedAgentsMd['dropped'] = [];
  const meta: ParsedAgentsMd['meta'] = {};
  let exported = false;

  const first = lines.findIndex((l) => l.trim());
  const mark = first >= 0 ? lines[first]!.trim().match(MARK_RE) : null;
  if (mark) {
    exported = true;
    dropped.push('comment');
    const rest = mark[1] || '';
    const rev = rest.match(/v(\d+)/i);
    if (rev) meta.rev = Number(rev[1]);
    const date = rest.match(/\d{4}-\d{2}-\d{2}/);
    if (date) meta.date = date[0];
    lines = lines.slice(first + 1);
    const title = lines.findIndex((l) => l.trim());
    const h1 = title >= 0 ? lines[title]!.match(H1) : null;
    if (h1 && !lines[title]!.match(H2)) {
      meta.roomName = h1[1]!.trim();
      dropped.push('title');
      lines = lines.slice(title + 1);
    }
  }

  const { main, sections } = splitSections(lines);
  let kept = sections;
  if (exported) {
    // 사무소 절은 언제나 마지막에 쓰므로, 마지막으로 나온 사무소 머리부터 끝까지 버린다
    let at = -1;
    sections.forEach((s, i) => { if (isOfficeHeading(s.name, lang)) at = i; });
    if (at >= 0) { kept = sections.slice(0, at); dropped.push('office'); }
  }
  const rules = body(main.join('\n'));
  const bundles = kept.map((s) => ({ name: oneLine(s.name), rules: body(s.lines.join('\n')) }));
  const issues = issuesOf(rules, bundles);
  const all = effectiveLength(rules, bundles);
  if (bundles.length && all > EFFECTIVE_MAX) issues.push({ part: 'all', kind: 'effectiveTooLong', length: all, max: EFFECTIVE_MAX });
  return { rules, bundles, dropped, exported, meta, issues };
}

// rooms.js effectiveOf와 같은 방식으로 합친 길이: 방 규칙 + 묶음마다 "### <이름>\n본문", "\n\n"으로 잇기
export function effectiveLength(rules: unknown, bundles: BundleDraft[] = []) {
  const parts = [body(rules), ...bundles.map((b) => `### ${b.name}\n${body(b.rules)}`)].filter(Boolean);
  return parts.join('\n\n').length;
}

// 묶음으로 만들지 않은 절을 규칙 칸에 "## <제목>\n본문" 모양으로 되붙인다 (넘긴 순서 그대로)
export function rulesWithBundles(rules: unknown, bundles: BundleDraft[] = []) {
  const parts = [body(rules)];
  for (const b of bundles) {
    const r = body(b.rules);
    parts.push(r ? `## ${oneLine(b.name)}\n${r}` : `## ${oneLine(b.name)}`);
  }
  return parts.filter(Boolean).join('\n\n');
}
