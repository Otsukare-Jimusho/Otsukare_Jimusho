// 의뢰 결과(에이전트의 마지막 응답)를 보여 주기 위한 작은 마크다운 렌더러.
// 안전 원칙: 원문의 HTML은 전부 이스케이프하고, 마크다운 문법만 정해진 태그로 바꾼다.
// 링크는 http(s)·mailto·상대 경로만 허용한다 (javascript: 등은 글자 그대로 남는다).
// 지원: 제목, 문단(줄바꿈 유지), 굵게·기울임·취소선, 인라인 코드, 코드 블록, 링크·자동 링크,
//       목록(중첩·번호·체크박스), 인용, 구분선, 표(GFM)

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
const SAFE_URL = /^(https?:\/\/|mailto:|\/(?!\/)|\.{1,2}\/|#)/i;

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

// ── 인라인 ──
export function inline(text: unknown): string {
  const codes: string[] = [];
  let s = String(text).replace(/\u0000/g, '');
  // 코드 안은 다른 문법을 적용하지 않도록 먼저 빼 둔다
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _ticks, code: string) => {
    codes.push(`<code>${esc(code.replace(/^ (.*) $/, '$1'))}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;.*?&quot;)?\)/g, (all, label: string, url: string) =>
    (SAFE_URL.test(url) ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>` : all));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]*[^\s<.,:;!?)\]'&])/g, (_, pre: string, url: string) => `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)]);
}
const inlineLines = (text: string) => inline(text).replace(/\n/g, '<br>');

// ── 블록 ──
const isTableStart = (lines: string[], i: number) => lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-');
const isBlockStart = (lines: string[], i: number) => {
  const l = lines[i];
  return FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || LIST.test(l) || isTableStart(lines, i);
};

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function renderTable(header: string, sep: string, rows: string[]): string {
  const aligns = splitRow(sep).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
  const cell = (tag: string, c: string, i: number) => `<${tag}${aligns[i] ? ` style="text-align:${aligns[i]}"` : ''}>${inline(c)}</${tag}>`;
  const head = splitRow(header);
  const body = rows.map((r) => {
    const cells = splitRow(r);
    return `<tr>${head.map((_, i) => cell('td', cells[i] ?? '', i)).join('')}</tr>`;
  }).join('');
  return `<div class="md-table"><table><thead><tr>${head.map((c, i) => cell('th', c, i)).join('')}</tr></thead>${body ? `<tbody>${body}</tbody>` : ''}</table></div>`;
}

type ListItem = { indent: number; ordered: boolean; num: number; text: string };
function renderList(lines: string[]): string {
  const items: ListItem[] = [];
  for (const l of lines) {
    const mm = l.match(LIST);
    if (mm) items.push({ indent: mm[1].replace(/\t/g, '    ').length, ordered: /\d/.test(mm[2]), num: parseInt(mm[2], 10), text: mm[3] });
    else if (items.length && l.trim()) items[items.length - 1].text += '\n' + l.trim();
  }
  let i = 0;
  const item = (it: ListItem) => {
    const task = it.text.match(/^\[([ xX])\]\s+([\s\S]*)$/);
    if (!task) return `<li>${inlineLines(it.text)}</li>`;
    return `<li class="task-item"><input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> ${inlineLines(task[2])}</li>`;
  };
  const build = (): string => {
    const first = items[i];
    const tag = first.ordered ? 'ol' : 'ul';
    let html = `<${tag}${first.ordered && first.num !== 1 ? ` start="${first.num}"` : ''}>`;
    while (i < items.length && items[i].indent >= first.indent) {
      if (items[i].indent > first.indent) {
        // 더 들여 쓴 항목 → 바로 앞 항목 안에 중첩 목록으로 넣는다
        const nested = build();
        html = html.endsWith('</li>') ? `${html.slice(0, -5)}${nested}</li>` : `${html}<li>${nested}</li>`;
        continue;
      }
      if (items[i].ordered !== first.ordered) break;
      html += item(items[i++]);
    }
    return `${html}</${tag}>`;
  };
  let out = '';
  while (i < items.length) out += build();
  return out;
}

function renderBlocks(lines: string[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = line.match(FENCE);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(fence[1][0].repeat(fence[1].length)) && !lines[i].trim().replace(/[`~]/g, ''))) body.push(lines[i++]);
      i++; // 닫는 울타리 (없으면 끝까지 코드)
      out.push(`<pre><code${fence[2] ? ` class="lang-${esc(fence[2])}"` : ''}>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      const n = heading[1].length;
      out.push(`<h${n}>${inline(heading[2])}</h${n}>`);
      i++;
      continue;
    }
    if (HR.test(line)) { out.push('<hr>'); i++; continue; }
    if (isTableStart(lines, i)) {
      const header = lines[i];
      const sep = lines[i + 1];
      i += 2;
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(lines[i++]);
      out.push(renderTable(header, sep, rows));
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++].replace(QUOTE, ''));
      out.push(`<blockquote>${renderBlocks(body)}</blockquote>`);
      continue;
    }
    if (LIST.test(line)) {
      const body: string[] = [];
      while (i < lines.length) {
        const l = lines[i];
        if (LIST.test(l) || (l.trim() && /^\s/.test(l))) { body.push(l); i++; continue; }
        if (!l.trim()) {
          // 빈 줄 뒤에 목록·들여 쓴 줄이 이어지면 같은 목록이다
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && (LIST.test(lines[j]) || /^\s/.test(lines[j]))) { i = j; continue; }
        }
        break;
      }
      out.push(renderList(body));
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && (!para.length || !isBlockStart(lines, i))) para.push(lines[i++].trim());
    out.push(`<p>${inlineLines(para.join('\n'))}</p>`);
  }
  return out.join('');
}

export function renderMarkdown(src: unknown): string {
  if (src == null) return '';
  return renderBlocks(String(src).replace(/\r\n?/g, '\n').split('\n'));
}
