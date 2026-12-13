// A small Markdown renderer for the guide (docs/guide.md): headings, paragraphs, lists, tables, code blocks and inline
// code, bold, italics and links, turned into React elements (never HTML strings), so nothing in the text can run.
import type { ReactNode } from 'react';

export type Block =
  | { t: 'h'; level: number; text: string; id: string }
  | { t: 'p'; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'code'; lang: string; text: string }
  | { t: 'table'; head: string[]; rows: string[][] };

export const slug = (s: string) => s.toLowerCase().replace(/[`*]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function parse(md: string): Block[] {
  const lines = md.replace(/\r/g, '').split('\n'), out: Block[] = [];
  let i = 0;
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    const fence = /^```(\w*)/.exec(l);
    if (fence) { const body: string[] = []; i++; while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]); i++; out.push({ t: 'code', lang: fence[1], text: body.join('\n') }); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) { out.push({ t: 'h', level: h[1].length, text: h[2], id: slug(h[2]) }); i++; continue; }
    if (/^\s*\|/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const head = cells(l); i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push({ t: 'table', head, rows }); continue;
    }
    const li = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(l);
    if (li) {
      const ordered = /\d/.test(li[2]), items: string[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (m && m[1].length < 2) { items.push(m[3]); i++; continue; }
        if (m || (lines[i].trim() && /^\s{2,}/.test(lines[i]))) { items[items.length - 1] += `\n${lines[i].trim()}`; i++; continue; }
        break;
      }
      out.push({ t: ordered ? 'ol' : 'ul', items }); continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*[-*]\s|\s*\d+\.\s|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    out.push({ t: 'p', text: para.join(' ') });
  }
  return out;
}

// inline: `code`, **bold**, *italic*, [text](url)
export function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [], re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0, m: RegExpExecArray | null, n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const s = m[0], k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k}>{s.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k}>{inline(s.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inline(s.slice(1, -1), k)}</em>);
    else { const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(s)!; const href = /^(https?:|\/|#)/.test(lm[2]) ? lm[2] : lm[2].endsWith('.md') ? '/guide' : `#${slug(lm[2])}`; out.push(<a key={k} className="link" href={href} {...(/^https?:/.test(href) ? { target: '_blank', rel: 'noreferrer noopener' } : {})}>{lm[1]}</a>); }
    last = m.index + s.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
