import { useEffect, useState } from 'react';
import { run, runOk } from '../lib/api';
import { invalidate, useQuery } from '../lib/query';
import { runJob, useJobs } from '../lib/jobs';
import type { Project } from '../lib/projects';
import { Link } from '../lib/router';
import { cli } from '../lib/cli';
import { ms, plural } from '../lib/format';
import { Action, Badge, CopyCli, Empty, ErrorNote, Icon, Spinner } from '../components/ui';
import { JobProgress } from '../components/JobTray';
import { useShow } from './Projects';

export type Param = { name: string; type: 'number' | 'int' | 'bool' | 'string' | 'enum' | 'vec2' | 'vec3' | 'vec4' | 'numbers' | 'strings'; default: unknown; min?: number; max?: number; step?: number; options?: unknown[]; doc?: string; value: unknown; from: 'default' | 'file' | 'set'; graphs: string[] };
type ParamsResult = { file: string; params: Param[]; undeclared: string[]; problems: { scene: string; error: { code: string; message: string; hint?: string } }[] };
type Recook = { scene: string; ok: boolean; cooked?: number; cached?: number; ms?: number; nodes?: { name: string; cached: false | string; ms: number }[]; error?: { code: string; message: string; hint?: string } };

// graph name -> scene file, from `daedala graph <scene>` of each scene
export function useSceneGraphs(p: Project, scenes: string[] | undefined) {
  return useQuery<Record<string, string>>(scenes ? `scenegraphs:${p.dir}` : null, async () => {
    const out: Record<string, string> = {};
    for (const s of scenes!) { const e = await run<{ graph: string }>(['graph', `${p.dir}/${s}`], { cwd: p.dir }); if (e.result?.ok) out[e.result.graph] = s; }
    return out;
  }, { staleMs: 60000 });
}

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function ParamsView({ project: p }: { project: Project }) {
  const proj = useShow(p.dir);
  const q = useQuery<ParamsResult>(`params:${p.dir}`, () => runOk<ParamsResult>(['params', '--project', p.dir]));
  const graphs = useSceneGraphs(p, proj.data?.scenes);
  const [recook, setRecook] = useState<Record<string, Recook[]>>({});
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div>
          <h1>Params</h1>
          <p className="lead">The values the scenes declare with <code>g.param</code>. A change writes {q.data ? <code>{q.data.file.split('/').pop()}</code> : 'the params file'} and cooks the scenes that use it again: only what depends on the value cooks.</p>
        </div>
        <div className="actions"><CopyCli text={cli(['params', '--project', p.dir])} /></div>
      </div>
      <ErrorNote error={q.error} />
      {q.loading && <Spinner label="Loading the scenes' params" />}
      {q.data?.problems.map(x => <div key={x.scene} style={{ marginBottom: 12 }}><ErrorNote error={x.error} title={`Could not load ${x.scene}`} /></div>)}
      {q.data && !q.data.params.length && <Empty title="No params declared">A scene declares one with <code>{"const wind = g.param('wind', { type: 'number', default: 4, min: 0, max: 30, doc: 'Wind, m/s' })"}</code>; it then shows here as a control.</Empty>}
      {!!q.data?.params.length && (
        <div className="panel">
          {q.data.params.map(prm => <ParamRow key={prm.name} p={p} prm={prm} scenes={prm.graphs.map(g => graphs.data?.[g]).filter((x): x is string => !!x)} results={recook[prm.name]} onResults={r => setRecook(m => ({ ...m, [prm.name]: r }))} />)}
        </div>
      )}
      {!!q.data?.undeclared.length && (
        <section className="section" aria-labelledby="und-h">
          <div className="section-head"><h2 id="und-h">Set but not declared</h2></div>
          <ul className="list panel">{q.data.undeclared.map(k => (
            <li key={k} className="row"><span className="mono grow">{k}</span><Action icon="trash-2" onClick={async () => { await runOk(['params', 'unset', k, '--project', p.dir]); invalidate(`params:${p.dir}`, `show:${p.dir}`); }} cli={cli(['params', 'unset', k, '--project', p.dir])}>Unset</Action></li>
          ))}</ul>
        </section>
      )}
    </main>
  );
}

function ParamRow({ p, prm, scenes, results, onResults }: { p: Project; prm: Param; scenes: string[]; results?: Recook[]; onResults: (r: Recook[]) => void }) {
  const [v, setV] = useState<unknown>(prm.value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<any>(null);
  const { start, jobs } = useJobs();
  useEffect(() => setV(prm.value), [prm.value]);
  const dirty = JSON.stringify(v) !== JSON.stringify(prm.value);
  const assignment = `${prm.name}=${typeof v === 'string' ? v : JSON.stringify(v)}`;
  const setArgv = ['params', 'set', assignment, '--project', p.dir];
  const apply = async (unset = false) => {
    setBusy(true); setErr(null);
    try {
      await runOk(unset ? ['params', 'unset', prm.name, '--project', p.dir] : setArgv);
      invalidate(`params:${p.dir}`, `show:${p.dir}`);
      const out: Recook[] = [];
      for (const s of scenes) {
        const j = await runJob(start, ['cook', `${p.dir}/${s}`], { kind: 'cook', cwd: p.dir, label: `cook ${s} (${prm.name} changed)`, invalidate: [`graph:${p.dir}`, `card:${p.dir}`], quiet: true });
        out.push(j.result?.ok ? { scene: s, ok: true, cooked: j.result.cooked, cached: j.result.cached, ms: j.result.ms, nodes: j.result.nodes } : { scene: s, ok: false, error: j.result?.error });
      }
      onResults(out);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const live = jobs.find(j => j.argv[0] === 'cook' && scenes.some(s => j.argv[1] === `${p.dir}/${s}`) && ['queued', 'running', 'cancelling'].includes(j.state));
  const id = `param-${prm.name}`;
  return (
    <div className="param" style={{ display: 'grid' }}>
      <div>
        <label className="name" htmlFor={(prm.type === 'number' || prm.type === 'int') && prm.min !== undefined && prm.max !== undefined ? `${id}-range` : id}>{prm.name}</label>
        {prm.doc && <div className="doc">{prm.doc}</div>}
        <div className="hint" style={{ marginTop: 4 }}><Badge kind={prm.from === 'file' ? 'info' : undefined}>{prm.from === 'file' ? 'set in the file' : prm.from === 'set' ? '--set' : 'default'}</Badge> <span className="mono">{prm.type}</span>, default <span className="mono">{show(prm.default)}</span></div>
      </div>
      <div className="ctl">
        <Control id={id} prm={prm} v={v} setV={setV} onEnter={() => dirty && apply()} />
        {dirty && <span className="hint">was <span className="mono">{show(prm.value)}</span></span>}
      </div>
      <div className="acts">
        <Action kind="primary" icon="play" busy={busy} disabled={!dirty} onClick={() => apply()} cli={cli(setArgv)}>Apply and cook</Action>
        {prm.from === 'file' && <button type="button" className="icon-btn" onClick={() => apply(true)} disabled={busy} aria-label={`Reset ${prm.name} to its default`} title="Reset to the default"><Icon name="rotate-ccw" /></button>}
      </div>
      <div style={{ gridColumn: '1 / -1', display: 'grid', gap: 8 }}>
        <ErrorNote error={err} />
        {live && <JobProgress job={live} />}
        {results && !live && <RecookResult p={p} results={results} />}
        <div className="chips" style={{ alignItems: 'center' }}>
          <span className="hint">Used by {prm.graphs.map((g, i) => <span key={g}>{i ? ', ' : ''}<span className="mono">{g}</span></span>)}{scenes.length ? '; a change cooks' : ''}</span>
          {scenes.map(s => <Link key={s} className="chip mono" to={`/p/${encodeURIComponent(p.slug)}/graph?scene=${encodeURIComponent(s)}`}><Icon name="workflow" />{s}</Link>)}
          {!!scenes.length && <CopyCli text={scenes.map(s => cli(['cook', s], { cwd: p.dir })).join(' && ')} label="Copy the cook as CLI" />}
        </div>
      </div>
    </div>
  );
}

function RecookResult({ p, results }: { p: Project; results: Recook[] }) {
  return (
    <div className="note ok" role="status" style={{ display: 'grid', gap: 6 }}>
      {results.map(r => r.ok ? (
        <div key={r.scene} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <Icon name="circle-check" />
          <div>Cooked <Link className="link mono" to={`/p/${encodeURIComponent(p.slug)}/graph?scene=${encodeURIComponent(r.scene)}`}>{r.scene}</Link>: {plural(r.cooked ?? 0, 'node')} cooked again, {r.cached} from the cache, {ms(r.ms)}.
            {!!r.nodes?.filter(n => !n.cached).length && <div className="mono hint">{r.nodes.filter(n => !n.cached).map(n => `${n.name} ${ms(n.ms)}`).join(', ')}</div>}
          </div>
        </div>
      ) : <ErrorNote key={r.scene} error={r.error} title={`Cooking ${r.scene} failed`} />)}
    </div>
  );
}

export function Control({ id, prm, v, setV, onEnter }: { id: string; prm: Param; v: unknown; setV: (v: unknown) => void; onEnter: () => void }) {
  const key = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } };
  if (prm.type === 'bool') return <label className="switch"><input id={id} type="checkbox" role="switch" checked={!!v} onChange={e => setV(e.target.checked)} />{v ? 'on' : 'off'}</label>;
  if (prm.type === 'enum') return (
    (prm.options?.length ?? 0) <= 4
      ? <div className="seg" role="radiogroup" aria-labelledby={id}>{prm.options!.map(o => <button key={String(o)} type="button" role="radio" aria-checked={o === v} aria-pressed={o === v} onClick={() => setV(o)}>{String(o)}</button>)}<span id={id} className="sr-only">{prm.name}</span></div>
      : <select id={id} className="select" value={String(v)} onChange={e => setV(prm.options!.find(o => String(o) === e.target.value))}>{prm.options!.map(o => <option key={String(o)} value={String(o)}>{String(o)}</option>)}</select>
  );
  if (prm.type === 'number' || prm.type === 'int') {
    const num = typeof v === 'number' ? v : Number(v);
    const step = prm.step ?? (prm.type === 'int' ? 1 : prm.min !== undefined && prm.max !== undefined ? +((prm.max - prm.min) / 100).toPrecision(2) : 'any');
    return (
      <>
        {prm.min !== undefined && prm.max !== undefined && <input id={`${id}-range`} type="range" min={prm.min} max={prm.max} step={step} value={Number.isFinite(num) ? num : 0} onChange={e => setV(prm.type === 'int' ? Math.round(Number(e.target.value)) : Number(e.target.value))} onKeyDown={key} />}
        <label className="value"><span className="sr-only">{prm.name} </span>Value<input id={id} className="input mono" type="number" min={prm.min} max={prm.max} step={step} value={Number.isFinite(num) ? num : ''} onChange={e => setV(e.target.value === '' ? '' : Number(e.target.value))} onKeyDown={key} /></label>
      </>
    );
  }
  if (prm.type === 'vec2' || prm.type === 'vec3' || prm.type === 'vec4') {
    const n = Number(prm.type.slice(3)), arr = Array.isArray(v) ? v as number[] : [];
    return <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="group" aria-labelledby={id}><span id={id} className="sr-only">{prm.name}</span>{[...Array(n)].map((_, i) => <input key={i} className="input mono" style={{ width: 92 }} type="number" step="any" aria-label={`${prm.name} ${'xyzw'[i]}`} value={arr[i] ?? ''} onChange={e => { const a = [...arr]; a[i] = Number(e.target.value); setV(a); }} onKeyDown={key} />)}</div>;
  }
  if (prm.type === 'numbers' || prm.type === 'strings') {
    const text = Array.isArray(v) ? (v as unknown[]).join(', ') : String(v ?? '');
    return <input id={id} className="input mono wide" value={text} onChange={e => { const parts = e.target.value.split(',').map(x => x.trim()).filter(x => x !== ''); setV(prm.type === 'numbers' ? parts.map(Number) : parts); }} onKeyDown={key} />;
  }
  return <input id={id} className="input wide" value={String(v ?? '')} onChange={e => setV(e.target.value)} onKeyDown={key} />;
}
