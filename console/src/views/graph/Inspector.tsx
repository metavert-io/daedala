// The node inspector: what the node is and its state, its settings against its op's schema (and how to turn one into a
// param), the params that feed it (edit one here: a preview of what re-cooks, then cook), its output, a 3D view, why it
// cooked again (and the path back to the change, lit in the graph) and its op's documentation.
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { run, runOk } from '../../lib/api';
import { invalidate, useQuery } from '../../lib/query';
import { runJob, useJobs, type LiveJob } from '../../lib/jobs';
import type { Project } from '../../lib/projects';
import { cli } from '../../lib/cli';
import { ago, bytes, count, ms, short } from '../../lib/format';
import { Action, Badge, CategoryTag, CopyCli, Empty, ErrorNote, Icon, Source, Spinner } from '../../components/ui';
import { Control, type Param } from '../Params';
import { STATE_LABEL } from './Canvas';
import type { GNode, GraphJson, NodeState } from './model';

const Preview3D = lazy(() => import('../Preview3D'));
const STATE_COLOR: Record<NodeState['state'], string> = { cached: 'var(--ok)', memory: 'var(--muted)', stale: 'var(--warn)', failed: 'var(--bad)', cooking: 'var(--info)' };

type Tab = 'overview' | 'settings' | 'edit' | 'output' | 'preview' | 'why' | 'docs';
type Described = { op: { name: string; version: number; category: string; summary: string; inputs: { min: number; max: number | 'any'; doc?: string }; settings: Record<string, { type: string; values?: unknown[]; default?: unknown; required?: boolean; min?: number; max?: number; doc?: string }>; reads: string[]; writes: string[]; example?: string; pitfalls: string[]; alwaysRuns?: boolean; source: { plugin: string; version: string; kind?: string; name?: string }; presets?: { name: string; summary?: string }[] } };
const stats = new Map<string, any>();

export function Inspector({ p, scene, abs, graph, node, st, kind, onSelect, onCook, job, onWhyPath, whyOn, onAffected }: { p: Project; scene: string; abs: string; graph: GraphJson; node: GNode; st: NodeState | undefined; kind: string; onSelect: (n: string | null) => void; onCook: (targets: string[]) => void; job?: LiveJob; onWhyPath: (on: boolean) => void; whyOn: boolean; onAffected: (s: Set<string> | null) => void }) {
  const [tab, setTab] = useState<Tab>('overview');
  const consumers = graph.nodes.filter(n => n.inputs.includes(node.name)).map(n => n.name);
  const describe = useQuery<Described>(`describe:${p.dir}:${node.op}`, () => runOk<Described>(['describe', node.op], { cwd: p.dir }), { staleMs: 300000 });
  const tabs: [Tab, string][] = [['overview', 'Overview'], ['settings', 'Settings'], ['edit', 'Edit'], ['output', 'Output'], ['preview', '3D'], ['why', 'Why'], ['docs', 'Docs']];
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex(t => t[0] === tab);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length][0]; setTab(n); document.getElementById(`tab-${n}`)?.focus(); }
  };
  const state = st?.state ?? 'stale';
  return (
    <aside className="inspector" aria-label={`Node ${node.name}`}>
      <div className="inspector-head">
        <div className="title">
          <span style={{ width: 10, height: 10, borderRadius: 3, background: STATE_COLOR[state], flex: 'none' }} aria-hidden="true" />
          <h2 className="mono" style={{ flex: 1 }}>{node.name}</h2>
          <button type="button" className="icon-btn" onClick={() => onSelect(null)} aria-label="Close the inspector"><Icon name="x" /></button>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Badge mono>{node.op} v{node.version}</Badge>
          <CategoryTag category={kind} />
          <Badge kind={state === 'cached' ? 'ok' : state === 'failed' ? 'bad' : state === 'stale' ? 'warn' : state === 'cooking' ? 'info' : undefined}>{STATE_LABEL[state]}</Badge>
          {graph.outputs.includes(node.name) && <Badge>output</Badge>}
          {node.plugin && <Badge kind="info">plugin {node.plugin}</Badge>}
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Inspector" onKeyDown={onKey}>
        {tabs.map(([id, label]) => <button key={id} id={`tab-${id}`} role="tab" type="button" aria-selected={tab === id} aria-controls={`panel-${id}`} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      <div className="inspector-body" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'overview' && <Overview p={p} scene={scene} node={node} st={st} consumers={consumers} onSelect={onSelect} onCook={onCook} job={job} />}
        {tab === 'settings' && <Settings node={node} d={describe.data} error={describe.error} p={p} />}
        {tab === 'edit' && <Edit p={p} scene={scene} abs={abs} graph={graph} node={node} onAffected={onAffected} job={job} />}
        {tab === 'output' && <Output p={p} abs={abs} scene={scene} node={node} st={st} />}
        {tab === 'preview' && <Suspense fallback={<Spinner label="Loading the 3D view" />}><Preview3D dir={p.dir} scene={scene} node={node.name} nodeKey={node.key} state={state} onCook={() => onCook([node.name])} cookCli={cli(['cook', scene, node.name], { cwd: p.dir })} /></Suspense>}
        {tab === 'why' && <Why p={p} graph={graph.graph} node={node} st={st} onPath={onWhyPath} pathOn={whyOn} />}
        {tab === 'docs' && <Docs d={describe.data} error={describe.error} op={node.op} p={p} />}
      </div>
    </aside>
  );
}

function Overview({ p, scene, node, st, consumers, onSelect, onCook, job }: { p: Project; scene: string; node: GNode; st?: NodeState; consumers: string[]; onSelect: (n: string) => void; onCook: (t: string[]) => void; job?: LiveJob }) {
  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Action kind="primary" icon="play" onClick={() => onCook([node.name])} disabled={!!job} cli={cli(['cook', scene, node.name], { cwd: p.dir })}>Cook this node</Action>
      </div>
      {st?.error && <ErrorNote error={st.error} title="This node failed in the last cook" />}
      {st?.error?.pointer && <pre className="pre">{st.error.pointer}</pre>}
      <dl className="kv">
        <dt>Key</dt><dd className="action"><span className="mono">{node.key}</span><CopyCli text={cli(['history', '--key', node.key, '--project', p.dir])} label="Copy history --key as CLI" /></dd>
        <dt>Cook time</dt><dd>{ms(st?.ms)}</dd>
        <dt>Cache file</dt><dd>{st?.bytes ? bytes(st.bytes) : state(st)}</dd>
        <dt>Points, prims</dt><dd className="num">{st?.points !== null && st?.points !== undefined ? `${count(st.points)}, ${count(st.prims)}` : '–'}</dd>
        <dt>Made</dt><dd>{st?.made ? ago(st.made) : '–'}{st?.lastUsed ? <span className="hint">, used {ago(st.lastUsed)}</span> : null}</dd>
        <dt>Last cooked</dt><dd>{st?.last ? <>{ago(st.last.ts)} by <Source source={st.last.source} agent={st.last.agent} /> {st.last.cached ? <span className="hint">({st.last.cached} cache hit)</span> : null}</> : 'not in the log'}</dd>
      </dl>
      {st?.assert && (
        <div className={`note ${st.assert.ok ? 'ok' : st.assert.known ? 'warn' : 'bad'}`}>
          <Icon name={st.assert.ok ? 'circle-check' : 'circle-alert'} />
          <div style={{ display: 'grid', gap: 4 }}>
            <strong>{st.assert.ok ? 'Check passes' : st.assert.known ? 'Known failure' : 'Check fails'}</strong>
            {st.assert.checks?.map(c => <span key={c.expect} className="mono" style={{ fontSize: 13 }}>{c.ok ? '✓' : '✗'} {c.expect}</span>)}
            {st.assert.values && <span className="mono hint">{Object.entries(st.assert.values).map(([k, v]) => `${k} = ${typeof v === 'number' ? +v.toPrecision(5) : JSON.stringify(v)}`).join(', ')}</span>}
            {st.assert.known && <span className="hint">{st.assert.known}</span>}
          </div>
        </div>
      )}
      <div>
        <h3 style={{ fontSize: 14, marginBottom: 8 }}>Inputs</h3>
        {node.inputs.length ? <div className="chips">{node.inputs.map(i => <button key={i} type="button" className="chip mono" onClick={() => onSelect(i)}><Icon name="arrow-left" />{i}</button>)}</div> : <p className="hint">None: it starts the chain.</p>}
      </div>
      <div>
        <h3 style={{ fontSize: 14, marginBottom: 8 }}>Used by</h3>
        {consumers.length ? <div className="chips">{consumers.map(i => <button key={i} type="button" className="chip mono" onClick={() => onSelect(i)}>{i}<Icon name="chevron-right" /></button>)}</div> : <p className="hint">Nothing: a leaf of the graph.</p>}
      </div>
    </>
  );
}
const state = (st?: NodeState) => (st?.state === 'memory' ? 'kept in memory only' : st?.state === 'stale' ? 'not cooked with this key' : '–');

function Settings({ node, d, error, p }: { node: GNode; d?: Described; error?: any; p: Project }) {
  const schema = d?.op.settings ?? {};
  const names = [...new Set([...Object.keys(schema), ...Object.keys(node.settings)])];
  return (
    <div>
      <ErrorNote error={error} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><p className="hint">As cooked (defaults filled in). Changed from the default in the accent.</p><CopyCli text={cli(['describe', node.op], { cwd: p.dir })} /></div>
      {names.map(k => {
        const s = schema[k], v = node.settings[k], changed = s && s.default !== undefined && JSON.stringify(s.default) !== JSON.stringify(v);
        return (
          <div key={k} className="setting">
            <div className="top"><span className="name">{k}</span><span className="type">{s ? `${s.type}${s.values ? ` (${s.values.join(' | ')})` : ''}${s.min !== undefined || s.max !== undefined ? ` ${s.min ?? ''}..${s.max ?? ''}` : ''}` : 'not in the op\'s schema'}{s?.default !== undefined ? `, default ${JSON.stringify(s.default)}` : ''}{s?.required ? ', required' : ''}</span></div>
            <div className={`val ${changed ? 'changed' : ''}`}>{v === undefined ? <span className="hint">not set</span> : typeof v === 'string' ? v : JSON.stringify(v)}</div>
            {s?.doc && <div className="doc">{s.doc}</div>}
            {s && ['number', 'int', 'bool', 'string', 'enum'].includes(s.type) && <ParamSnippet node={node.name} setting={k} s={s} v={v} />}
          </div>
        );
      })}
    </div>
  );
}

function Output({ p, abs, scene, node, st }: { p: Project; abs: string; scene: string; node: GNode; st?: NodeState }) {
  const { start } = useJobs();
  const [res, setRes] = useState<any>(() => stats.get(node.key));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<any>(null);
  const go = useCallback(async () => {
    setBusy(true); setErr(null);
    const j = await runJob(start, ['inspect', abs, node.name], { kind: 'inspect', cwd: p.dir, quiet: true, label: `inspect ${scene} ${node.name}` });
    setBusy(false);
    if (j.result?.ok) { stats.set(node.key, j.result.stats); setRes(j.result.stats); } else setErr(j.result?.error);
  }, [start, abs, node, p.dir, scene]);
  useEffect(() => { setRes(stats.get(node.key)); setErr(null); }, [node.key]);
  useEffect(() => { if (!stats.has(node.key) && (st?.state === 'cached') && !busy) go(); }, [node.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Action icon="eye" busy={busy} onClick={go} cli={cli(['inspect', scene, node.name], { cwd: p.dir })}>{res ? 'Inspect again' : 'Inspect the output'}</Action>
        {st?.state !== 'cached' && !res && <span className="hint">Inspecting cooks the node first.</span>}
      </div>
      <ErrorNote error={err} />
      {res && <StatsView s={res} />}
    </>
  );
}

function StatsView({ s }: { s: any }) {
  const attrTable = (cls: string, t: Record<string, any>) => Object.keys(t ?? {}).length ? (
    <div key={cls}>
      <h3 style={{ fontSize: 14, margin: '8px 0' }}>{cls} attributes</h3>
      <div className="table-wrap"><table className="table"><thead><tr><th>Name</th><th>Type</th><th>Min</th><th>Max</th></tr></thead>
        <tbody>{Object.entries(t).map(([k, a]) => <tr key={k}><td className="mono">{k}</td><td className="mono">{a.type}[{a.size}]{a.nan ? <span className="bad"> {a.nan} NaN</span> : null}</td><td className="mono">{fmt(a.min)}</td><td className="mono">{fmt(a.max)}</td></tr>)}</tbody></table></div>
    </div>
  ) : null;
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <dl className="kv">
        <dt>Points</dt><dd className="num">{count(s.points)}</dd><dt>Prims</dt><dd className="num">{count(s.prims)}</dd><dt>Vertices</dt><dd className="num">{count(s.verts)}</dd>
        {s.bbox && <><dt>Size</dt><dd className="mono">{fmt(s.bbox.size)}</dd><dt>Centre</dt><dd className="mono">{fmt(s.bbox.center)}</dd></>}
        {s.mesh?.polygons > 0 && <><dt>Mesh</dt><dd>{count(s.mesh.polygons)} polygons, {count(s.mesh.edges)} edges, <span className={s.mesh.openEdges ? 'warn' : ''}>{count(s.mesh.openEdges)} open</span>, <span className={s.mesh.nonManifoldEdges ? 'warn' : ''}>{count(s.mesh.nonManifoldEdges)} non-manifold</span>, <span className={s.mesh.degenerate ? 'warn' : ''}>{count(s.mesh.degenerate)} degenerate</span></dd></>}
        {s.mesh?.polylines > 0 && <><dt>Lines</dt><dd>{count(s.mesh.polylines)} polylines</dd></>}
        {s.frames && <><dt>Frames</dt><dd>{JSON.stringify(s.frames).slice(0, 160)}</dd></>}
      </dl>
      {attrTable('Point', s.point)}{attrTable('Vertex', s.vertex)}{attrTable('Prim', s.prim)}
      {Object.entries(s.fields ?? {}).map(([name, f]: [string, any]) => (
        <div key={name}>
          <h3 style={{ fontSize: 14, margin: '8px 0' }}>Field <span className="mono">{name}</span> <span className="hint">{f.kind} {f.dims?.join(' x ')}, dx {f.dx}</span></h3>
          {attrTable('Layer', f.layers)}
        </div>
      ))}
      {Object.keys(s.detail ?? {}).length > 0 && <><h3 style={{ fontSize: 14 }}>Detail</h3><pre className="pre wrap">{JSON.stringify(s.detail, null, 1).slice(0, 4000)}</pre></>}
    </div>
  );
}
const fmt = (v: unknown): string => (Array.isArray(v) ? `[${v.map(fmt).join(', ')}]` : typeof v === 'number' ? String(+v.toPrecision(5)) : v === null || v === undefined ? '–' : String(v));

const WHY: Record<string, string> = {
  settings: 'its settings changed', inputs: 'an input changed upstream', version: 'its op\'s version changed', engine: 'Daedala\'s own code changed (or a file it reads)', op: 'it became another op',
};
function Why({ p, graph, node, st, onPath, pathOn }: { p: Project; graph: string; node: GNode; st?: NodeState; onPath: (on: boolean) => void; pathOn: boolean }) {
  const list = st?.why ?? [];
  return (
    <>
      {!!list.length && <div><button type="button" className={`btn ${pathOn ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={pathOn} onClick={() => onPath(!pathOn)}><Icon name="git-branch" />{pathOn ? 'Showing the path in the graph' : 'Show the path back to the change'}</button></div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <p className="hint">From the graph's snapshots: each time this node's key changed, and why.</p>
        <CopyCli text={cli(['history', graph, '--project', p.dir])} />
      </div>
      {!list.length && !st?.added && <Empty title="No change recorded">This node has had the same key since the graph's first snapshot.</Empty>}
      <ol className="list">
        {list.map(c => (
          <li key={`${c.hash}-${c.now}`} style={{ padding: '12px 0', display: 'grid', gap: 4 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><Badge kind={c.why === 'settings' ? 'info' : c.why === 'engine' ? 'warn' : undefined}>{c.why}</Badge><span>{WHY[c.why] ?? c.why}</span></div>
            {c.settings && <div className="mono" style={{ fontSize: 13 }}>changed: {c.settings.join(', ')}</div>}
            <div className="hint">{ago(c.ts)} by <Source source={c.source} />, key <span className="mono">{short(c.was, 8)}</span> → <span className="mono">{short(c.now, 8)}</span>, graph version <span className="mono">{short(c.hash, 8)}</span></div>
          </li>
        ))}
        {st?.added && <li style={{ padding: '12px 0' }}><Badge>added</Badge> <span className="hint">first in the graph {ago(st.added.ts)} (version <span className="mono">{short(st.added.hash, 8)}</span>)</span></li>}
      </ol>
      <p className="hint">Key now: <span className="mono">{node.key}</span></p>
    </>
  );
}

function Docs({ d, error, op, p }: { d?: Described; error?: any; op: string; p: Project }) {
  if (error) return <ErrorNote error={error} />;
  if (!d) return <Spinner />;
  const o = d.op;
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
        <div><h3 className="mono">{o.name} <span className="hint">v{o.version}, {o.category}</span></h3><p style={{ marginTop: 6 }}>{o.summary}</p></div>
        <CopyCli text={cli(['describe', op], { cwd: p.dir })} />
      </div>
      <dl className="kv">
        <dt>Inputs</dt><dd>{o.inputs.min}..{o.inputs.max}{o.inputs.doc ? <span className="hint"> {o.inputs.doc}</span> : null}</dd>
        {!!o.reads.length && <><dt>Reads</dt><dd className="mono">{o.reads.join(', ')}</dd></>}
        {!!o.writes.length && <><dt>Writes</dt><dd className="mono">{o.writes.join(', ')}</dd></>}
        <dt>From</dt><dd>{o.source.plugin === 'core' ? 'Daedala\'s core' : `plugin ${o.source.plugin} ${o.source.version} (${o.source.kind})`}</dd>
        {o.alwaysRuns && <><dt>Cache</dt><dd>never cached: it always runs (it writes files)</dd></>}
      </dl>
      {o.example && <div><h3 style={{ fontSize: 14, marginBottom: 6 }}>Example</h3><pre className="pre wrap">{o.example}</pre></div>}
      {!!o.pitfalls.length && <div><h3 style={{ fontSize: 14, marginBottom: 6 }}>Pitfalls</h3><ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>{o.pitfalls.map(x => <li key={x} className="hint" style={{ color: 'var(--ink)' }}>{x}</li>)}</ul></div>}
      {!!o.presets?.length && <div><h3 style={{ fontSize: 14, marginBottom: 6 }}>Presets</h3><ul className="list">{o.presets.map(x => <li key={x.name} style={{ padding: '6px 0' }}><span className="mono">{x.name}</span> <span className="hint">{x.summary}</span></li>)}</ul></div>}
    </>
  );
}

// A setting is code; to turn it in the console, the scene reads it from a param. The snippet does that.
function ParamSnippet({ node, setting, s, v }: { node: string; setting: string; s: { type: string; values?: unknown[]; min?: number; max?: number; doc?: string }; v: unknown }) {
  const pname = `${node}_${setting}`.replace(/[^A-Za-z0-9_]/g, '_');
  const spec = [`type: '${s.type === 'enum' ? 'enum' : s.type}'`, `default: ${JSON.stringify(v)}`, ...(s.min !== undefined ? [`min: ${s.min}`] : []), ...(s.max !== undefined ? [`max: ${s.max}`] : []), ...(s.values ? [`options: ${JSON.stringify(s.values)}`] : []), ...(s.doc ? [`doc: ${JSON.stringify(s.doc.slice(0, 80))}`] : [])].join(', ');
  const code = `const ${pname} = g.param('${pname}', { ${spec} });\n// then in g.<op>('${node}', ...): { ${setting}: ${pname} }`;
  return (
    <details className="make-param"><summary className="hint">Tune it here: make it a param</summary>
      <div className="snippet"><div className="snippet-head"><span className="hint">In the scene</span><CopyCli text={code} label="Copy the param" /></div><pre className="pre wrap">{code}</pre></div>
    </details>
  );
}

// The params that feed this graph, with controls from their schemas. Which nodes a value re-cooks is found by building
// the graph with the new value (no cook) and comparing keys; the graph lights them before anything changes.
function perturb(p: Param): unknown {
  const v = p.value;
  if (p.type === 'bool') return !v;
  if (p.type === 'enum') return p.options?.find(o => o !== v) ?? v;
  if (p.type === 'number' || p.type === 'int') { const n = Number(v), step = p.step ?? (p.type === 'int' ? 1 : Math.max(1e-3, Math.abs(n) * 0.01)); return p.max !== undefined && n + step > p.max ? n - step : n + step; }
  if (Array.isArray(v)) return v.map(x => (typeof x === 'number' ? x + 0.001 : x));
  return `${v}~`;
}
const assignment = (name: string, v: unknown) => `${name}=${typeof v === 'string' ? v : JSON.stringify(v)}`;
async function keysWith(abs: string, cwd: string, set: string[]) {
  const r = await run<{ nodes: { name: string; key: string }[] }>(['graph', abs, ...set.flatMap(s => ['--set', s])], { cwd, isolate: true });
  if (!r.result?.ok) throw Object.assign(new Error(r.result?.error?.message ?? 'The graph could not be built with that value.'), r.result?.error ?? {});
  return new Map(r.result.nodes.map(n => [n.name, n.key]));
}

function Edit({ p, scene, abs, graph, node, onAffected, job }: { p: Project; scene: string; abs: string; graph: GraphJson; node: GNode; onAffected: (s: Set<string> | null) => void; job?: LiveJob }) {
  const params = useQuery<{ params: Param[] }>(`params:${p.dir}`, () => runOk(['params', '--project', p.dir]));
  const mine = useMemo(() => (params.data?.params ?? []).filter(x => x.graphs.includes(graph.graph)), [params.data, graph.graph]);
  const current = useMemo(() => new Map(graph.nodes.map(n => [n.name, n.key])), [graph]);
  // which params reach this node (one build each, in a process of its own; kept for this graph version)
  const reach = useQuery<Record<string, string[]>>(mine.length ? `reach:${p.dir}:${graph.graph}:${[...current.values()].join('').slice(0, 64)}` : null, async () => {
    const out: Record<string, string[]> = {};
    for (const prm of mine) { try { const k = await keysWith(abs, p.dir, [assignment(prm.name, perturb(prm))]); out[prm.name] = [...k].filter(([n, key]) => current.get(n) !== key).map(([n]) => n); } catch { out[prm.name] = []; } }
    return out;
  }, { staleMs: 600000 });
  useEffect(() => () => onAffected(null), [onAffected]);
  if (params.loading) return <Spinner label="Reading the params" />;
  if (!mine.length) return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Empty title="No params feed this graph">A node's settings are written in its scene. To tune one here, declare a param in the scene and pass it to the setting: the Settings tab has the code for each.</Empty>
      <CopyCli text={cli(['params', '--project', p.dir])} />
    </div>
  );
  const ordered = [...mine].sort((a, b) => Number(reach.data?.[b.name]?.includes(node.name) ?? false) - Number(reach.data?.[a.name]?.includes(node.name) ?? false));
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <p className="hint">Change a value: the graph lights the nodes it would cook again. Apply writes {p.dir.split('/').pop()}'s params file and cooks; the nodes flash as they cook.</p>
      {ordered.map(prm => <EditParam key={prm.name} p={p} scene={scene} abs={abs} prm={prm} affectsMe={reach.data?.[prm.name]?.includes(node.name)} reachCount={reach.data?.[prm.name]?.length} current={current} onAffected={onAffected} busyJob={job} />)}
    </div>
  );
}

function EditParam({ p, scene, abs, prm, affectsMe, reachCount, current, onAffected, busyJob }: { p: Project; scene: string; abs: string; prm: Param; affectsMe?: boolean; reachCount?: number; current: Map<string, string>; onAffected: (s: Set<string> | null) => void; busyJob?: LiveJob }) {
  const [v, setV] = useState<unknown>(prm.value);
  const [preview, setPreview] = useState<string[] | null>(null);
  const [err, setErr] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const { start } = useJobs();
  useEffect(() => setV(prm.value), [prm.value]);
  const dirty = JSON.stringify(v) !== JSON.stringify(prm.value);
  useEffect(() => {
    if (!dirty) { setPreview(null); onAffected(null); return; }
    const t = setTimeout(async () => {
      try { const k = await keysWith(abs, p.dir, [assignment(prm.name, v)]); const changed = [...k].filter(([n, key]) => current.get(n) !== key).map(([n]) => n); setPreview(changed); setErr(null); onAffected(new Set(changed)); }
      catch (e) { setErr(e); setPreview(null); onAffected(null); }
    }, 350);
    return () => clearTimeout(t);
  }, [v, dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const setArgv = ['params', 'set', assignment(prm.name, v), '--project', p.dir], cookArgv = ['cook', scene];
  const apply = async () => {
    setBusy(true); setErr(null);
    try {
      await runOk(setArgv);
      invalidate(`params:${p.dir}`, `show:${p.dir}`);
      await runJob(start, ['cook', abs], { kind: 'cook', cwd: p.dir, label: `cook ${scene} (${prm.name} changed)`, invalidate: [`graph:${p.dir}`, `card:${p.dir}`], quiet: true });
      onAffected(null); setPreview(null);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="setting">
      <div className="top"><label className="name" htmlFor={`edit-${prm.name}`}>{prm.name}</label>{affectsMe ? <Badge kind="info">feeds this node</Badge> : reachCount !== undefined ? <span className="hint">feeds {reachCount} other node{reachCount === 1 ? '' : 's'}</span> : null}</div>
      {prm.doc && <div className="doc">{prm.doc}</div>}
      <div className="param-ctl"><Control id={`edit-${prm.name}`} prm={prm} v={v} setV={setV} onEnter={() => dirty && apply()} /></div>
      {preview && <div className="hint">{preview.length ? <>Cooks {preview.length} node{preview.length === 1 ? '' : 's'} again: <span className="mono">{preview.slice(0, 8).join(', ')}{preview.length > 8 ? ', …' : ''}</span></> : 'Cooks nothing again: no node uses this value.'}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Action kind="primary" icon="play" busy={busy} disabled={!dirty || !!busyJob} onClick={apply} cli={`${cli(setArgv)} && ${cli(cookArgv, { cwd: p.dir })}`}>Apply and cook</Action>
        {dirty && <button type="button" className="btn btn--secondary" onClick={() => setV(prm.value)}>Undo</button>}
      </div>
      <ErrorNote error={err} />
    </div>
  );
}
