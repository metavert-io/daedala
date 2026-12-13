import { useState } from 'react';
import { getJson, postJson, runOk } from '../lib/api';
import { useQuery } from '../lib/query';
import { useJobs } from '../lib/jobs';
import type { Project } from '../lib/projects';
import { cli } from '../lib/cli';
import { bytes, count, ms } from '../lib/format';
import { Action, Badge, CopyCli, Empty, ErrorNote, Spinner, Stat } from '../components/ui';
import { JobProgress } from '../components/JobTray';

type Row = { graph?: string; node?: string; op: string; cooks: number; ms: number; maxMs: number; peak: number | null; peakUp: number; bytes: number; share: number };
type Prof = { cooks: number; total: { ms: number; cooked: number; cached: number; cachedMs: number }; nodes: Row[]; ops: Row[] };
type Budgets = { available: boolean; dir: string; daedala: { dir: string; version: string | null; own: boolean }; budgets: { file: string; name: string; budget: number; unit: string; note: string | null; optional?: boolean }[] };

const SINCE: [string, string][] = [['', 'All time'], ['7d', '7 days'], ['24h', '24 hours'], ['1h', '1 hour']];

export function ProfileView({ project: p }: { project: Project }) {
  const [by, setBy] = useState<'ms' | 'peak'>('ms');
  const [since, setSince] = useState('');
  const argv = ['profile', '--project', p.dir, '--by', by, '--limit', '30', ...(since ? ['--since', since] : [])];
  const q = useQuery<Prof>(`profile:${p.dir}:${by}:${since}`, () => runOk<Prof>(argv));
  const r = q.data;
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div><h1>Profiling</h1><p className="lead">Where the time and memory go, from the cooked nodes in the run log (cache hits left out). Memory peaks need <code>DAEDALA_PROFILE=1</code> when it cooks.</p></div>
        <div className="actions">
          <div className="seg" role="group" aria-label="Rank by"><button type="button" aria-pressed={by === 'ms'} onClick={() => setBy('ms')}>Time</button><button type="button" aria-pressed={by === 'peak'} onClick={() => setBy('peak')}>Peak memory</button></div>
          <label className="hint" htmlFor="since">Since</label>
          <select id="since" className="select" value={since} onChange={e => setSince(e.target.value)}>{SINCE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <CopyCli text={cli(argv)} />
        </div>
      </div>
      <ErrorNote error={q.error} />
      {q.loading && <Spinner />}
      {r && <>
        <div className="stats">
          <Stat k="Cook time" v={ms(r.total.ms)} d={`${count(r.total.cooked)} nodes cooked`} />
          <Stat k="Cooks" v={count(r.cooks)} d={`${count(r.total.cached)} cache hits (${ms(r.total.cachedMs)})`} />
          <Stat k="Slowest node" v={r.nodes[0] ? ms(r.nodes[0].maxMs) : '–'} d={r.nodes[0] ? `${r.nodes[0].node} (${r.nodes[0].op})` : ' '} />
          <Stat k="Highest peak" v={bytes(Math.max(0, ...r.nodes.map(n => n.peak ?? 0)) || null)} d={r.nodes.some(n => n.peak) ? 'sampled' : 'not sampled: DAEDALA_PROFILE=1'} />
        </div>
        {!r.nodes.length && <div style={{ marginTop: 24 }}><Empty title="Nothing cooked in this window">Cook or bake, then look again. <code>DAEDALA_PROFILE=1 daedala bake</code> also samples memory.</Empty></div>}
        {!!r.nodes.length && <section className="section"><Table title={by === 'ms' ? 'Nodes by cook time' : 'Nodes by peak memory'} rows={r.nodes} by={by} node /></section>}
        {!!r.ops.length && <section className="section"><Table title={by === 'ms' ? 'Ops by cook time' : 'Ops by peak memory'} rows={r.ops} by={by} /></section>}
      </>}
      <Bench p={p} />
    </main>
  );
}

function Table({ title, rows, by, node = false }: { title: string; rows: Row[]; by: 'ms' | 'peak'; node?: boolean }) {
  const max = Math.max(1, ...rows.map(r => (by === 'ms' ? r.ms : r.peak ?? r.peakUp)));
  return (
    <>
      <div className="section-head"><h2>{title}</h2></div>
      <div className="panel table-wrap">
        <table className="table">
          <thead><tr><th>{node ? 'Node' : 'Op'}</th><th style={{ width: '24%' }}>{by === 'ms' ? 'Share of the time' : 'Peak'}</th><th className="r">Total</th><th className="r hide-sm">Slowest</th><th className="r hide-sm">Cooks</th><th className="r hide-sm">Peak</th><th className="r hide-sm">Raised it by</th><th className="r hide-sm">Cache file</th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={`${r.graph}/${r.node}/${r.op}`}>
              <td>{node ? <><span className="mono">{r.node}</span> <span className="hint">{r.graph} · {r.op}</span></> : <span className="mono">{r.op}</span>}</td>
              <td><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><div className="bar" style={{ flex: 1 }} aria-hidden="true"><span style={{ width: `${((by === 'ms' ? r.ms : r.peak ?? r.peakUp) / max) * 100}%` }} /></div><span className="hint num" style={{ width: 48, textAlign: 'right' }}>{by === 'ms' ? `${(r.share * 100).toFixed(1)}%` : ''}</span></div></td>
              <td className="r">{ms(r.ms)}</td><td className="r hide-sm">{ms(r.maxMs)}</td><td className="r hide-sm">{r.cooks}</td><td className="r hide-sm">{r.peak ? bytes(r.peak) : '–'}</td><td className="r hide-sm">{r.peakUp ? `+${bytes(r.peakUp)}` : '–'}</td><td className="r hide-sm">{r.bytes ? bytes(r.bytes) : '–'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </>
  );
}

function Bench({ p }: { p: Project }) {
  const q = useQuery<Budgets>(`budgets:${p.dir}`, () => getJson<Budgets>(`/api/budgets?dir=${encodeURIComponent(p.dir)}`), { staleMs: 300000 });
  const { get, jobs } = useJobs();
  const [jobId, setJobId] = useState<string | null>(null);
  const [err, setErr] = useState<any>(null);
  const job = get(jobId) ?? jobs.find(j => j.kind === 'bench');
  const measured: { name: string; value: number; unit: string; budget: number; over: boolean }[] = job?.result?.measured ?? [];
  const runBench = async () => { setErr(null); try { const r = await postJson<{ job: { id: string } }>('/api/bench', { dir: p.dir }); setJobId(r.job.id); } catch (e) { setErr(e); } };
  const d = q.data;
  return (
    <section className="section" aria-labelledby="bench-h">
      <div className="section-head">
        <h2 id="bench-h">Benchmarks and their budgets</h2>
        {d?.available && <Action icon="gauge" busy={!!job && ['queued', 'running'].includes(job.state)} onClick={runBench} cli={`cd ${d.daedala.dir} && npm run test:bench`}>Run the benchmarks</Action>}
      </div>
      <ErrorNote error={q.error ?? err} />
      {d && !d.available && <p className="hint">The Daedala this project cooks with ({d.daedala.dir}) has no test/bench folder: an installed copy does not ship its benchmarks.</p>}
      {job && ['queued', 'running'].includes(job.state) && <div className="card card-pad" style={{ marginBottom: 12 }}><JobProgress job={job} /></div>}
      {d?.available && (
        <div className="panel table-wrap">
          <table className="table">
            <thead><tr><th>Benchmark</th><th className="hide-sm">File</th><th className="r">Budget</th><th className="r">Measured</th><th className="hide-sm">Note</th></tr></thead>
            <tbody>{d.budgets.filter(b => !b.optional).map(b => {
              const m = measured.find(x => x.name === b.name);
              return <tr key={`${b.file}/${b.name}`}><td>{b.name}</td><td className="mono hint hide-sm">{b.file}</td><td className="r">{b.budget} {b.unit}</td><td className="r">{m ? <Badge kind={m.over ? 'bad' : 'ok'}>{m.value} {m.unit}</Badge> : <span className="hint">–</span>}</td><td className="hint hide-sm">{b.note ?? ''}</td></tr>;
            })}</tbody>
          </table>
          <p className="hint" style={{ padding: '8px 16px' }}>From <span className="mono">{d.dir}</span>. Each keeps the best of a few runs; a run over its budget fails <code>npm test</code>. The hard-surface sizes ({d.budgets.filter(b => b.optional).length}) run on their own: <code>node test/bench/heavy/hardsurface.bench.js</code>.</p>
        </div>
      )}
    </section>
  );
}
