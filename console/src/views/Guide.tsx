// The guide (docs/guide.md, served at /guide.md to anyone, since it holds no data): a table of contents, search, and a
// copy button on every example.
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '../lib/query';
import { inline, parse, type Block } from '../lib/markdown';
import { CopyCli, Empty, ErrorNote, Spinner } from '../components/ui';
import { Mark } from '../App';

type Section = { id: string; title: string; level: number; blocks: Block[] };
function sections(blocks: Block[]): Section[] {
  const out: Section[] = [];
  for (const b of blocks) {
    if (b.t === 'h' && b.level <= 2) out.push({ id: b.id, title: b.text, level: b.level, blocks: [b] });
    else (out[out.length - 1] ?? (out.push({ id: 'top', title: '', level: 1, blocks: [] }), out[0])).blocks.push(b);
  }
  return out;
}
const textOf = (s: Section) => s.blocks.map(b => ('text' in b ? b.text : 'items' in b ? b.items.join(' ') : 'rows' in b ? [...b.head, ...b.rows.flat()].join(' ') : '')).join(' ').toLowerCase();

export function GuideView({ standalone = false }: { standalone?: boolean }) {
  const q = useQuery<string>('guide', async () => { const r = await fetch('/guide.md', { credentials: 'same-origin' }); if (!r.ok) throw Object.assign(new Error('The guide is not in this copy of Daedala.'), { code: 'no_guide' }); return r.text(); }, { staleMs: 600000 });
  const [find, setFind] = useState('');
  const secs = useMemo(() => sections(parse(q.data ?? '')), [q.data]);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? secs.filter(s => s.level === 2 && words.every(w => textOf(s).includes(w))) : secs;
  useEffect(() => { if (q.data && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView(); }, [q.data]);
  const toc = secs.filter(s => s.level === 2);
  const body = (
    <div className="guide">
      <nav className="guide-toc" aria-label="Contents">
        <div className="field" style={{ marginBottom: 12 }}><label htmlFor="guide-find">Search the guide</label><input id="guide-find" className="input" value={find} onChange={e => setFind(e.target.value)} placeholder="pairing, params, mcp…" /></div>
        <ol className="list">{toc.map(s => <li key={s.id}><a className={`toc-link ${shown.includes(s) ? '' : 'dim'}`} href={`#${s.id}`}>{s.title}</a></li>)}</ol>
      </nav>
      <article className="guide-body">
        {words.length > 0 && !shown.length && <Empty title="Nothing in the guide matches">Try other words.</Empty>}
        {shown.map(s => <section key={s.id} aria-labelledby={s.id}>{s.blocks.map((b, i) => <Render key={i} b={b} />)}</section>)}
      </article>
    </div>
  );
  if (standalone) return (
    <main id="top" className="content">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}><div className="brand" style={{ padding: 0 }}><Mark /><span>Daedala</span></div><span className="grow" style={{ flex: 1 }} /><a className="btn btn--secondary" href="/">Sign in to the console</a></div>
      {q.loading ? <Spinner /> : <ErrorNote error={q.error} />}{q.data && body}
    </main>
  );
  return (
    <main id="top" className="content wide">
      <div className="page-head"><div><h1 className="sr-only">Guide</h1><p className="lead">Also <code>daedala guide</code> in a terminal, and <a className="link" href="/guide.md">as Markdown</a> for agents.</p></div><div className="actions"><CopyCli text="daedala guide" /></div></div>
      {q.loading && <Spinner />}<ErrorNote error={q.error} />{q.data && body}
    </main>
  );
}

function Render({ b }: { b: Block }) {
  switch (b.t) {
    case 'h': { const H = (`h${Math.min(4, b.level)}`) as 'h1'; return <H id={b.id}>{inline(b.text)}</H>; }
    case 'p': return <p>{inline(b.text)}</p>;
    case 'ul': return <ul>{b.items.map((it, i) => <li key={i}>{it.split('\n').map((l, j) => <span key={j} style={{ display: j ? 'block' : undefined }}>{inline(l)}</span>)}</li>)}</ul>;
    case 'ol': return <ol>{b.items.map((it, i) => <li key={i}>{inline(it)}</li>)}</ol>;
    case 'code': return <div className="guide-code">{b.lang !== 'text' && <CopyCli text={b.text} label="Copy the example" />}<pre className="pre" data-lang={b.lang}>{b.text}</pre></div>;
    case 'table': return <div className="table-wrap panel"><table className="table"><thead><tr>{b.head.map((h, i) => <th key={i}>{inline(h)}</th>)}</tr></thead><tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{inline(c)}</td>)}</tr>)}</tbody></table></div>;
  }
}
