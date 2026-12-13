// The graph view: a scene's nodes laid out left to right, coloured by kind of op (or tinted by cook time or output size),
// with each node's state as a badge. Select a node to light up everything it is made from and everything made from it;
// search jumps to a node; groups of nodes that share a name collapse into one box; the last cook replays; two versions
// compare. Cooking (here, from the command line or an agent) shows live: nodes flash as they cook.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getJson, logStream } from '../../lib/api';
import { useQuery } from '../../lib/query';
import { useJobs } from '../../lib/jobs';
import { setQuery, useLocation } from '../../lib/router';
import type { Project } from '../../lib/projects';
import { cli } from '../../lib/cli';
import { ago } from '../../lib/format';
import { Action, CopyCli, Empty, ErrorNote, Icon, Spinner } from '../../components/ui';
import { JobProgress } from '../../components/JobTray';
import { useShow } from '../Projects';
import { Canvas, type CanvasHandle, type Mode } from './Canvas';
import { Inspector } from './Inspector';
import { Timeline, type CookNode } from './Timeline';
import { Compare, type Version } from './Compare';
import { thumbnail } from './thumbs';
import { adjacency, collapse, costScale, groupsOf, kindColor, kindRank, layoutOf, lineage, NODE, searchNodes, whyPath, type GraphJson, type NodeState } from './model';

export type GraphState = {
  ok: boolean; graphJson: GraphJson; error?: { code: string; message: string; hint?: string }; cli: string; daedala: { dir: string; version: string | null; own: boolean };
  state: { graph: string; scene: string; nodes: Record<string, NodeState>; categories: Record<string, string>; lastNodes: CookNode[]; versions: Version[];
    lastCook: { ts: string; ok: boolean; ms: number; cooked: number; cached: number; source: string; agent?: string; run: string; error?: NodeState['error'] } | null; snapshot: { hash: string; ts: string } | null; cooking: string[] };
};
const ACTIVE = ['queued', 'running', 'cancelling'];
export const useGraphState = (dir: string, scene: string | undefined) =>
  useQuery<GraphState>(scene ? `graph:${dir}:${scene}` : null, () => getJson<GraphState>(`/api/graph-state?dir=${encodeURIComponent(dir)}&scene=${encodeURIComponent(scene!)}`), { staleMs: 4000 });

export function GraphView({ project: p }: { project: Project }) {
  const show = useShow(p.dir);
  const loc = useLocation();
  const scenes = show.data?.scenes ?? [];
  const scene = loc.query.get('scene') ?? scenes[0];
  const sel = loc.query.get('node');
  const mode = (loc.query.get('color') as Mode | null) ?? 'kind';
  const abs = scene ? `${p.dir}/${scene}` : '';
  const gs = useGraphState(p.dir, scene);
  // a scene that fails to load answers { ok: false, error } with no graph and no state
  const graph = gs.data?.ok ? gs.data.graphJson : undefined;
  const gstate = gs.data?.ok ? gs.data.state : undefined;
  const { start, cancel, jobs } = useJobs();
  const job = jobs.find(j => ACTIVE.includes(j.state) && ((['cook', 'test', 'inspect', 'render'].includes(j.argv[0]) && j.argv[1] === abs) || (j.argv[0] === 'bake' && j.root === p.dir)));
  const canvas = useRef<CanvasHandle>(null);

  // ---------------------------------------------------------------- live: a running cook, and cooks from anywhere
  const [flashing, setFlashing] = useState<Set<string>>(new Set());
  const flash = useCallback((names: string[]) => {
    if (!names.length) return;
    setFlashing(s => new Set([...s, ...names]));
    setTimeout(() => setFlashing(s => { const n = new Set(s); for (const x of names) n.delete(x); return n; }), 1400);
  }, []);
  const seen = useRef(0);
  useEffect(() => {
    if (!job || !graph) { seen.current = 0; return; }
    const fresh = job.log.slice(seen.current); seen.current = job.log.length;
    flash(fresh.filter(e => e.event?.type === 'node' && e.event.graph === graph.graph && !e.event.cached).map(e => e.event!.node!));
  }, [job, graph, flash]);
  const reached = useMemo(() => {
    if (!job || !graph || !job.log.some(e => e.event?.type === 'cook.start' && e.event.graph === graph.graph)) return null;
    const m = new Map<string, { cached: false | 'memory' | 'disk'; ms?: number }>();
    for (const e of job.log) if (e.event?.type === 'node' && e.event.graph === graph.graph) m.set(e.event.node!, { cached: e.event.cached ?? false, ms: e.event.ms });
    return m;
  }, [job, graph]);
  const wasRunning = useRef(false);
  useEffect(() => { if (job) wasRunning.current = true; else if (wasRunning.current) { wasRunning.current = false; gs.refresh(); } }, [job, gs]);
  const graphName = graph?.graph;
  useEffect(() => {
    if (!graphName) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const stop = logStream([p.dir], (_, e) => {
      if (e.graph !== graphName) return;
      if (e.type === 'node' && !e.cached && !job) flash([e.node!]);
      if (e.type === 'cook.end') { clearTimeout(t); t = setTimeout(() => gs.refresh(), 300); }
    });
    return () => { clearTimeout(t); stop(); };
  }, [p.dir, graphName, !!job]); // eslint-disable-line react-hooks/exhaustive-deps

  const states = useMemo(() => {
    const out: Record<string, NodeState> = { ...(gstate?.nodes ?? {}) };
    if (reached) for (const n of graph?.nodes ?? []) {
      const r = reached.get(n.name), cur = out[n.name];
      if (!cur) continue;
      out[n.name] = r ? { ...cur, state: 'cached', ms: r.cached ? cur.ms : r.ms ?? cur.ms } : { ...cur, state: 'cooking' };
    }
    return out;
  }, [gstate, reached, graph]);

  // ---------------------------------------------------------------- what is drawn
  const categories = gstate?.categories ?? {};
  const byName = useMemo(() => new Map((graph?.nodes ?? []).map(n => [n.name, n])), [graph]);
  const adj = useMemo(() => adjacency(graph?.nodes ?? []), [graph]);
  const groups = useMemo(() => groupsOf(graph?.nodes ?? []), [graph]);
  const big = (graph?.nodes.length ?? 0) > 80;
  const [grouped, setGrouped] = useState<boolean | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const groupOn = grouped ?? big;
  const owner = useMemo(() => { const m = new Map<string, string>(); for (const [g, ms] of groups) for (const n of ms) m.set(n, g); return m; }, [groups]);
  const collapsed = useMemo(() => { if (!groupOn) return new Set<string>(); const c = new Set([...groups.keys()].filter(g => !expanded.has(g))); if (sel && owner.has(sel)) c.delete(owner.get(sel)!); return c; }, [groupOn, groups, expanded, sel, owner]);
  const vnodes = useMemo(() => collapse(graph?.nodes ?? [], groups, collapsed), [graph, groups, collapsed]);
  const [lanes, setLanes] = useState(false);
  const [thumbsOn, setThumbsOn] = useState(true);
  const layout = useMemo(() => layoutOf(vnodes, { lanes, laneOf: v => (v.kind === 'group' ? categories[byName.get(v.members![0])?.op ?? ''] : categories[byName.get(v.id)?.op ?? '']) ?? 'other', width: thumbsOn ? NODE.thumbW : NODE.w }), [vnodes, lanes, categories, byName, thumbsOn]);
  const outputs = useMemo(() => new Set(graph?.outputs ?? []), [graph]);
  const timeScale = useMemo(() => costScale(Object.values(states).map(s => s.ms)), [states]);
  const sizeScale = useMemo(() => costScale(Object.values(states).map(s => s.bytes)), [states]);
  const cost = useCallback((id: string) => { const s = states[id]; return mode === 'time' ? timeScale(s?.ms) : sizeScale(s?.bytes); }, [states, mode, timeScale, sizeScale]);
  const edgeWeight = useCallback((from: string) => sizeScale(states[from]?.bytes), [states, sizeScale]);

  // ---------------------------------------------------------------- selection, lineage and why
  const focus = useMemo(() => { if (!sel || !byName.has(sel)) return null; const l = lineage(adj, sel); return new Set([...l.up, ...l.down]); }, [sel, adj, byName]);
  const [whyOn, setWhyOn] = useState(false);
  useEffect(() => setWhyOn(false), [sel]);
  const why = useMemo(() => (whyOn && sel ? whyPath(adj, states, sel) : null), [whyOn, sel, adj, states]);
  const [affected, setAffected] = useState<Set<string> | null>(null);
  const [changed, setChanged] = useState<Map<string, string> | null>(null);
  const [replay, setReplay] = useState<string | null>(null);
  const [panel, setPanel] = useState<'none' | 'replay' | 'compare'>('none');
  const select = useCallback((id: string | null) => { if (id && !byName.has(id)) return; setQuery({ node: id }); }, [byName]);
  const jump = useCallback((id: string) => { if (owner.has(id)) setExpanded(e => new Set([...e, owner.get(id)!])); setQuery({ node: id }); setTimeout(() => canvas.current?.jumpTo(id), 60); }, [owner]);
  const toggleGroup = useCallback((g: string) => setExpanded(e => { const n = new Set(e); if (n.has(g)) n.delete(g); else n.add(g); return n; }), []);

  // ---------------------------------------------------------------- node thumbnails, for what is on screen
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  const onView = useCallback((visible: string[], k: number) => {
    if (!thumbsOn || k < 0.55) return;
    for (const id of visible.slice(0, 60)) {
      const s = states[id];
      if (!s || s.state !== 'cached' || thumbs.has(id) || !(s.points || s.prims || (s.bytes ?? 0) > 4000)) continue;
      thumbnail(p.dir, scene!, s.key).then(url => { if (url) setThumbs(t => new Map(t).set(id, url)); });
    }
  }, [thumbsOn, states, thumbs, p.dir, scene]);
  useEffect(() => setThumbs(new Map()), [scene]);

  // ---------------------------------------------------------------- search
  const [find, setFind] = useState('');
  const [hit, setHit] = useState(0);
  const found = useMemo(() => searchNodes(graph?.nodes ?? [], find, categories).slice(0, 8), [graph, find, categories]);
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.key === '/' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName ?? '')) { e.preventDefault(); searchBox.current?.focus(); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);

  // opening a link to a node: centre on it once the graph is drawn
  const centred = useRef<string | null>(null);
  useEffect(() => { if (!graph || !sel || centred.current === `${graph.graph}:${sel}`) return; centred.current = `${graph.graph}:${sel}`; const t = setTimeout(() => canvas.current?.jumpTo(sel), 120); return () => clearTimeout(t); }, [graph, sel]);

  const cook = (extra: string[] = [], targets: string[] = []) => start(['cook', abs, ...targets, ...extra], { kind: 'cook', cwd: p.dir, invalidate: [`graph:${p.dir}`, `show:${p.dir}`, `card:${p.dir}`] });
  if (show.data && !scenes.length) return <main className="content" id="top"><h1>Graph</h1><div style={{ marginTop: 24 }}><Empty title="No scenes in this project">The manifest's scene globs match no file whose default export is a graph.{show.data.modules?.length ? ` (${show.data.modules.length} helper modules are not scenes.)` : ''}</Empty></div></main>;
  const selNode = sel ? byName.get(sel) : undefined;
  const kinds = [...new Set(Object.values(categories))].sort((a, b) => kindRank(a) - kindRank(b) || a.localeCompare(b));

  return (
    <main id="top" className={`graph-layout ${selNode ? '' : 'no-inspector'}`}>
      <div className="graph-main">
        <h1 className="sr-only">Graph of {scene}</h1>
        <div className="graph-bar">
          <label className="field-inline" htmlFor="scene">Scene</label>
          <select id="scene" className="select mono" value={scene ?? ''} onChange={e => setQuery({ scene: e.target.value, node: null })}>{scenes.map(s => <option key={s} value={s}>{s}</option>)}</select>
          {job ? <button type="button" className="btn btn--secondary" onClick={() => cancel(job.id)}><Icon name="square" />Cancel</button>
            : <Action kind="primary" icon="play" onClick={() => cook()} disabled={!scene} cli={cli(['cook', scene ?? ''], { cwd: p.dir })}>Cook</Action>}
          <Action icon="refresh-cw" onClick={() => cook(['--force'])} disabled={!!job || !scene} cli={cli(['cook', scene ?? '', '--force'], { cwd: p.dir })} title="Cook every node again, ignoring the cache">Cook all again</Action>
          <label className="field-inline" htmlFor="gsearch-in">Find a node</label>
          <div className="gsearch" role="combobox" aria-expanded={!!found.length} aria-haspopup="listbox" aria-owns="gsearch-list">
            <input id="gsearch-in" ref={searchBox} className="input" value={find} placeholder="name or op ( / )" autoComplete="off" aria-autocomplete="list" aria-controls="gsearch-list" aria-activedescendant={found[hit] ? `gs-${found[hit].name}` : undefined}
              onChange={e => { setFind(e.target.value); setHit(0); }}
              onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setHit(h => Math.min(found.length - 1, h + 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setHit(h => Math.max(0, h - 1)); } else if (e.key === 'Enter' && found[hit]) { e.preventDefault(); jump(found[hit].name); setFind(''); } else if (e.key === 'Escape') setFind(''); }} />
            {!!found.length && <ul id="gsearch-list" role="listbox" className="gsearch-list">{found.map((n, i) => <li key={n.name} id={`gs-${n.name}`} role="option" aria-selected={i === hit} onMouseDown={e => { e.preventDefault(); jump(n.name); setFind(''); }}><span className="mono">{n.name}</span> <span className="hint">{n.op}</span></li>)}</ul>}
          </div>
          <div style={{ flex: 1 }} />
          <CopyCli text={cli(['graph', scene ?? ''], { cwd: p.dir })} />
        </div>
        <div className="graph-view-bar" role="toolbar" aria-label="View">
          <div className="seg" role="group" aria-label="Colour the nodes by">{(['kind', 'time', 'size'] as Mode[]).map(m => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setQuery({ color: m === 'kind' ? null : m })}>{m === 'kind' ? 'Kind' : m === 'time' ? 'Cook time' : 'Output size'}</button>)}</div>
          <button type="button" className="chip" aria-pressed={lanes} onClick={() => setLanes(l => !l)} title="Swim-lanes by kind of op"><Icon name="layers" />Lanes</button>
          {groups.size > 0 && <button type="button" className="chip" aria-pressed={groupOn} onClick={() => { setGrouped(!groupOn); setExpanded(new Set()); }} title="Collapse nodes that share a name into one box"><Icon name="package" />Groups</button>}
          <button type="button" className="chip" aria-pressed={thumbsOn} onClick={() => setThumbsOn(t => !t)} title="Small pictures of each cooked node's output"><Icon name="image" />Pictures</button>
          <button type="button" className="chip" aria-pressed={panel === 'replay'} onClick={() => setPanel(x => (x === 'replay' ? 'none' : 'replay'))} title="Replay the last cook"><Icon name="history" />Replay</button>
          <button type="button" className="chip" aria-pressed={panel === 'compare'} onClick={() => setPanel(x => (x === 'compare' ? 'none' : 'compare'))} title="Compare two versions of the graph"><Icon name="git-branch" />Compare</button>
        </div>
        <div className="legend" aria-label="Legend">
          {mode === 'kind' ? kinds.map(k => <span key={k}><i style={{ background: kindColor(k) }} />{k}</span>) : <span><i className="heat" />{mode === 'time' ? 'cook time, low to high' : 'output size, small to large'} · edges as thick as the data they carry</span>}
          <span className="sep" />
          {(['cached', 'memory', 'stale', 'cooking', 'failed'] as const).map(s => <span key={s}><i className={`st st-${s}`} />{s === 'memory' ? 'in memory' : s}</span>)}
          {gstate?.lastCook && <span className="sep" />}
          {gstate?.lastCook && <span>last cook {ago(gstate.lastCook.ts)} by {gstate.lastCook.source}</span>}
        </div>
        {job && <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--line)' }}><JobProgress job={job} /></div>}
        {gstate?.lastCook && !gstate.lastCook.ok && !job && <div style={{ padding: 12, borderBottom: '1px solid var(--line)' }}><ErrorNote error={gstate.lastCook.error} title={`The last cook failed ${ago(gstate.lastCook.ts)}`} /></div>}
        {why && <div className="why-bar" role="status"><Icon name="git-branch" />{why.roots.length ? <span>{sel} cooked again {ago(why.change.ts)} because {why.roots.map((r, i) => <span key={r.node}>{i ? '; ' : ''}<button type="button" className="text-btn mono" onClick={() => jump(r.node)}>{r.node}</button> {r.why === 'settings' ? `changed its settings (${r.settings?.join(', ')})` : r.why === 'engine' ? 'was made by a newer Daedala' : r.why === 'version' ? 'has a new op version' : `changed (${r.why})`}</span>)}. The path is lit.</span> : <span>No cause found in that version's record.</span>}<button type="button" className="icon-btn" onClick={() => setWhyOn(false)} aria-label="Hide the path"><Icon name="x" /></button></div>}
        {gs.data && !gs.data.ok && <div style={{ padding: 16 }}><ErrorNote error={gs.data.error} title={`Could not load ${scene}`} /></div>}
        <ErrorNote error={gs.error} />
        {graph ? (
          <Canvas ref={canvas} vnodes={vnodes} layout={layout} byName={byName} states={states} categories={categories} outputs={outputs} mode={mode} cost={cost} edgeWeight={edgeWeight}
            selected={sel} focus={focus} why={why?.path ?? null} affected={affected} changed={changed} flashing={flashing} replay={replay} thumbs={thumbs} showThumbs={thumbsOn}
            onSelect={select} onToggleGroup={toggleGroup} onView={onView} />
        ) : gs.loading ? <div style={{ padding: 24 }}><Spinner label="Loading the graph" /></div> : null}
        {graph && panel === 'replay' && <Timeline nodes={gstate?.lastNodes ?? []} categories={categories} onAt={setReplay} onSelect={jump} />}
        {graph && panel === 'compare' && <Compare dir={p.dir} graph={graph.graph} versions={gstate?.versions ?? []} onChanged={setChanged} onSelect={jump} onClose={() => setPanel('none')} />}
      </div>
      {selNode && graph && gstate && <Inspector p={p} scene={scene!} abs={abs} graph={graph} node={selNode} st={states[selNode.name]} kind={categories[selNode.op] ?? 'other'} onSelect={select} onCook={targets => cook([], targets)} job={job} onWhyPath={setWhyOn} whyOn={whyOn} onAffected={setAffected} />}
    </main>
  );
}
