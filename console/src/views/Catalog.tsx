// Everything Daedala can do, from `daedala catalog --json`: ops, the solvers and nodes pages import, page modules,
// commands, plugins and presets. Search as you type; each entry says what it does and how to use it from a scene, a
// page, the command line and an agent (MCP), every snippet with a copy button.
//
// Colour carries one meaning here, the category (lib/palette.ts, the graph viewer's colours too): a bar and a dot on
// each row, the section heads, the category chips (the legend and the filter in one) and a band on the entry. Kind
// is shown by shape, an icon and its name. Without search words the list is grouped by category in pipeline order.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { runOk } from '../lib/api';
import { useQuery } from '../lib/query';
import { setQuery, useLocation } from '../lib/router';
import { useProjects } from '../lib/projects';
import { categoryList, colourCategory, groupByCategory, KINDS, mcpText, opCategories, searchCatalog, type Entry } from '../lib/catalog';
import { cli } from '../lib/cli';
import { Badge, catStyle, CategoryTag, CopyCli, Empty, ErrorNote, Icon, KindTag, Spinner } from '../components/ui';

const keyOf = (e: Entry) => `${e.kind}:${e.name}`;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

// the list shows a summary's first 130 characters, cut at a word: no hidden text under a clamp
function short(s: string, n = 130) {
  if (!s || s.length <= n) return s;
  const cut = s.slice(0, n), at = cut.lastIndexOf(' ');
  return `${(at > n * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.(-]+$/, '')}…`;
}

export function CatalogView() {
  const loc = useLocation();
  const { data: projects } = useProjects();
  const [projectDir, setProjectDir] = useState('');
  const q = useQuery<{ entries: Entry[]; counts: Record<string, number> }>(`catalog:${projectDir}`, () => runOk(['catalog', ...(projectDir ? ['--project', projectDir] : [])]), { staleMs: 300000 });
  const [text, setText] = useState(loc.query.get('q') ?? '');
  const [debounced, setDebounced] = useState(text);
  useEffect(() => { const t = setTimeout(() => setDebounced(text), 120); return () => clearTimeout(t); }, [text]);
  const kind = loc.query.get('kind');
  const catParam = loc.query.get('cat') ?? '';
  const picked = useMemo(() => categoryList(catParam), [catParam]);
  const [catsOpen, setCatsOpen] = useState(false);
  const all = useMemo(() => q.data?.entries ?? [], [q.data]);
  const opCat = useMemo(() => opCategories(all), [all]);
  // every category, in the palette's pipeline order, with how many entries the search and the kind leave in it
  const order = useMemo(() => groupByCategory(all, opCat).map(g => ({ category: g.category, colour: g.colour })), [all, opCat]);
  const catCounts = useMemo(() => { const c: Record<string, number> = {}; for (const e of searchCatalog(all, debounced, { kind })) c[e.category] = (c[e.category] ?? 0) + 1; return c; }, [all, debounced, kind]);
  const results = useMemo(() => searchCatalog(all, debounced, { kind, category: picked }), [all, debounced, kind, picked]);
  const grouped = !debounced.trim();
  const groups = useMemo(() => (grouped ? groupByCategory(results, opCat) : []), [grouped, results, opCat]);
  const sel = all.find(e => keyOf(e) === loc.query.get('e')) ?? null;
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const e of searchCatalog(all, debounced, { category: picked })) c[e.kind] = (c[e.kind] ?? 0) + 1; return c; }, [all, debounced, picked]);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') { e.preventDefault(); search.current?.focus(); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  // a category chip adds or takes away its category; none picked is every category
  const toggle = (c: string) => {
    const next = picked.includes(c) ? picked.filter(x => x !== c) : [...picked, c];
    const at = (x: string) => order.findIndex(o => o.category === x);
    setQuery({ cat: next.sort((a, b) => at(a) - at(b)).join(',') || null });
  };
  // the list fills the screen below the filters (they wrap to more rows on a narrower screen), so the page itself
  // does not scroll as well
  const wrap = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const set = () => el.style.setProperty('--list-top', `${Math.round(el.getBoundingClientRect().top + window.scrollY)}px`);
    set();
    const ro = new ResizeObserver(set);
    for (const x of document.querySelectorAll('.page-head, .catalog-filters')) ro.observe(x);
    window.addEventListener('resize', set);
    return () => { ro.disconnect(); window.removeEventListener('resize', set); };
  }, [q.data]);
  // the entry's row comes into the list's view, below its section's head, when the sections show: opened at an entry
  // (a link, a reload) or back from a search
  useEffect(() => {
    const l = list.current, row = l?.querySelector<HTMLElement>('.cat-row[aria-current="true"]');
    if (!grouped || !l || !row) return;
    const head = row.closest('.cat-group')?.querySelector<HTMLElement>('.cat-group-head')?.offsetHeight ?? 0;
    const r = row.getBoundingClientRect(), box = l.getBoundingClientRect();
    if (r.top >= box.top + head && r.bottom <= box.bottom) return;
    l.scrollTop = Math.max(0, r.top - box.top + l.scrollTop - head - 8);
  }, [q.data, grouped]);
  const argv = ['catalog', ...(debounced ? debounced.split(/\s+/).filter(Boolean) : []), ...(kind ? ['--kind', kind] : []), ...(picked.length ? ['--category', picked.join(',')] : [])];
  const row = (e: Entry) => {
    const on = !!sel && keyOf(sel) === keyOf(e), colour = colourCategory(e, opCat);
    return (
      <div key={keyOf(e)} role="listitem">
        <button type="button" className={`cat-row ${on ? 'sel' : ''}`} style={catStyle(colour)} aria-current={on ? 'true' : undefined} onClick={() => setQuery({ e: keyOf(e) })}>
          <span className="cat-top">
            <span className="mono cat-name">{e.name}</span>
            {e.source !== 'core' && <span className="badge mono cat-src" title={`from ${e.source}`}>{e.source}</span>}
            <span className="cat-meta"><KindTag kind={e.kind} /><CategoryTag category={e.category} colour={colour} /></span>
          </span>
          <span className="cat-sum">{short(e.summary)}</span>
        </button>
      </div>
    );
  };
  const total = Object.values(catCounts).reduce((a, b) => a + b, 0);
  return (
    <main className="content wide" id="top">
      <div className="page-head">
        <div><h1>Catalog</h1><p className="lead">Everything Daedala can do: {all.length ? `${all.length} entries` : 'ops, solvers, nodes, commands, plugins and presets'}, each with what it does and how to use it from a scene, a page, the command line or an agent.</p></div>
        <div className="actions">
          <label className="hint" htmlFor="cat-proj">Plugins of</label>
          <select id="cat-proj" className="select" value={projectDir} onChange={e => setProjectDir(e.target.value)}>
            <option value="">no project (the core)</option>
            {projects?.filter(p => !p.variantOf && !p.missing).map(p => <option key={p.dir} value={p.dir}>{p.title ?? p.name}</option>)}
          </select>
          <CopyCli text={cli(argv)} />
        </div>
      </div>
      <div className="catalog-filters">
        <div className="filter-row search">
          <label className="hint filter-label" htmlFor="cat-search">Search</label>
          <input id="cat-search" ref={search} className="input" style={{ maxWidth: 520 }} value={text} onChange={e => { setText(e.target.value); setQuery({ q: e.target.value || null }); }} placeholder="water, erode, curve resample, crowd… (press / to search)" autoComplete="off" />
        </div>
        <div className="filter-row">
          <span className="hint filter-label" aria-hidden="true">Kind</span>
          <div className="chips" role="group" aria-label="Kind">
            <button type="button" className="chip" aria-pressed={!kind} onClick={() => setQuery({ kind: null })}>Everything <span className="n">{Object.values(counts).reduce((a, b) => a + b, 0)}</span></button>
            {KINDS.map(({ kind: k, label, icon }) => <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => setQuery({ kind: kind === k ? null : k })}><Icon name={icon} />{label} <span className="n">{counts[k] ?? 0}</span></button>)}
          </div>
        </div>
        <div className="filter-row">
          <span className="hint filter-label" aria-hidden="true">Category</span>
          <button type="button" className="chip cat-toggle" aria-expanded={catsOpen} aria-controls="cat-chips" onClick={() => setCatsOpen(o => !o)}>
            <Icon name={catsOpen ? 'chevron-down' : 'chevron-right'} />Categories {picked.length ? <span className="n">{picked.length} picked</span> : <span className="n">all</span>}
          </button>
          <div id="cat-chips" className={`chips cat-chips ${catsOpen ? 'open' : ''}`} role="group" aria-label="Category">
            <button type="button" className="chip cat-chip cat-all" aria-pressed={!picked.length} onClick={() => setQuery({ cat: null })}>All <span className="n">{total}</span></button>
            {order.map(({ category, colour }) => {
              const n = catCounts[category] ?? 0;
              return <button key={category} type="button" className={`chip cat-chip ${n ? '' : 'none'}`} style={catStyle(colour)} aria-pressed={picked.includes(category)} onClick={() => toggle(category)}><i className="cat-dot" aria-hidden="true" />{category} <span className="n">{n}</span></button>;
            })}
          </div>
        </div>
      </div>
      <ErrorNote error={q.error} title="Could not read the catalog" />
      {q.loading && <Spinner label="Reading the catalog" />}
      {q.data && (
        <div className="catalog" ref={wrap}>
          <div className="catalog-list" ref={list} aria-label={`${results.length} results`}>
            {!results.length && <Empty title="Nothing matches">{picked.length || kind ? 'Try fewer or other words, or another kind or category: ' : 'Try fewer or other words: '}search reads names, categories and descriptions, and forgives a typo.</Empty>}
            {grouped
              ? groups.map(g => (
                <section key={g.category} className="cat-group" aria-labelledby={`cg-${slug(g.category)}`} style={catStyle(g.colour)}>
                  <h2 className="cat-group-head" id={`cg-${slug(g.category)}`}><i className="cat-dot" aria-hidden="true" />{g.category}<span className="n">{g.entries.length}</span></h2>
                  <div role="list" aria-labelledby={`cg-${slug(g.category)}`}>{g.entries.map(row)}</div>
                </section>
              ))
              : !!results.length && <div role="list" aria-label={`${results.length} results, best first`}>{results.slice(0, 300).map(row)}</div>}
            {!grouped && results.length > 300 && <p className="hint">and {results.length - 300} more: narrow the search.</p>}
          </div>
          <div className={`catalog-detail ${sel ? 'has-entry' : ''}`} style={sel ? catStyle(colourCategory(sel, opCat)) : undefined}>{sel ? <Detail e={sel} colour={colourCategory(sel, opCat)} /> : <Empty title="Pick an entry" icon="layers">Its settings, an example and how to use it from the command line and from an agent show here.</Empty>}</div>
        </div>
      )}
    </main>
  );
}

function Snippet({ label, text, lang }: { label: string; text: string; lang?: string }) {
  return (
    <div className="snippet">
      <div className="snippet-head"><span className="hint">{label}</span><CopyCli text={text} label={`Copy ${label.toLowerCase()}`} /></div>
      <pre className="pre wrap" data-lang={lang}>{text}</pre>
    </div>
  );
}

function Detail({ e, colour }: { e: Entry; colour: string }) {
  const d = e.details, u = e.usage, settings = Object.entries(d.settings ?? {});
  return (
    <article aria-labelledby="cat-h" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16 }}>
      <header className="cat-detail-head">
        <h2 id="cat-h" className="mono">{e.name}</h2>
        <div className="cat-detail-tags"><KindTag kind={e.kind} /><CategoryTag category={e.category} colour={colour} />{e.source !== 'core' && <Badge mono>from {e.source}</Badge>}{d.version !== undefined && <span className="hint mono">v{String(d.version)}</span>}</div>
        <p>{e.summary}</p>
      </header>
      {d.inputs && <dl className="kv"><dt>Inputs</dt><dd>{d.inputs.min}..{String(d.inputs.max)}{d.inputs.doc ? <span className="hint"> {d.inputs.doc}</span> : null}</dd>{!!d.reads?.length && <><dt>Reads</dt><dd className="mono">{d.reads.join(', ')}</dd></>}{!!d.writes?.length && <><dt>Writes</dt><dd className="mono">{d.writes.join(', ')}</dd></>}{d.alwaysRuns ? <><dt>Cache</dt><dd>never cached: it always runs</dd></> : null}</dl>}
      {d.import && <dl className="kv"><dt>Import from</dt><dd className="mono">{d.import}</dd>{!!d.exports?.length && <><dt>Exports</dt><dd className="mono">{d.exports.join(', ')}</dd></>}</dl>}
      {!!settings.length && (
        <div>
          <h3 style={{ fontSize: 15, marginBottom: 6 }}>Settings</h3>
          <div className="table-wrap panel"><table className="table">
            <thead><tr><th>Setting</th><th>Type</th><th>Default</th><th className="hide-sm">What it does</th></tr></thead>
            <tbody>{settings.map(([k, s]) => <tr key={k}><td className="mono">{k}{s.required ? <span className="warn"> *</span> : null}</td><td className="mono">{s.type}{s.values ? ` (${s.values.join(' | ')})` : ''}{s.min !== undefined || s.max !== undefined ? ` ${s.min ?? ''}..${s.max ?? ''}` : ''}</td><td className="mono">{s.default !== undefined ? JSON.stringify(s.default) : s.required ? 'required' : '–'}</td><td className="hint hide-sm">{s.doc ?? ''}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}
      {u.scene && <Snippet label="In a scene" text={u.scene} lang="ts" />}
      {u.page && <Snippet label="In a page" text={u.page} lang="ts" />}
      {!!u.cli?.length && <Snippet label="Command line" text={u.cli.join('\n')} lang="sh" />}
      {u.mcp?.length ? <Snippet label="MCP tool call" text={u.mcp.map(mcpText).join('\n')} lang="json" /> : u.note ? <p className="hint">{u.note}</p> : null}
      {!!d.pitfalls?.length && <div><h3 style={{ fontSize: 15, marginBottom: 6 }}>Pitfalls</h3><ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>{d.pitfalls.map(x => <li key={x}>{x}</li>)}</ul></div>}
      {d.doc && d.doc !== e.summary && <details><summary className="hint" style={{ cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="file-code" />Its documentation</summary><pre className="pre wrap">{d.doc}</pre></details>}
    </article>
  );
}
