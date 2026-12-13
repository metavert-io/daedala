import { useMemo, useState } from 'react';
import { runOk, type LogEvent } from '../lib/api';
import { useQuery } from '../lib/query';
import { runJob, useJobs } from '../lib/jobs';
import type { Project } from '../lib/projects';
import { Link } from '../lib/router';
import { cli } from '../lib/cli';
import { ago, plural } from '../lib/format';
import { Action, Badge, CopyCli, Empty, ErrorNote, Icon, Source, Spinner, Stat } from '../components/ui';
import { JobProgress } from '../components/JobTray';
import { useShow } from './Projects';

type Check = { graph: string; node: string; latest: LogEvent; history: LogEvent[] };
type TestResult = { file: string; graph?: string; node?: string; ok: boolean; known?: string; skipped?: boolean; note?: string; checks?: { expect: string; ok: boolean }[]; values?: Record<string, unknown>; error?: { code: string; message: string; hint?: string; node?: string } };
const fmt = (v: unknown) => (typeof v === 'number' ? String(+v.toPrecision(5)) : JSON.stringify(v));

export function ChecksView({ project: p }: { project: Project }) {
  const show = useShow(p.dir);
  const q = useQuery<LogEvent[]>(`asserts:${p.dir}`, async () => (await runOk<{ events: LogEvent[] }>(['log', '--project', p.dir, '--type', 'assert', '--limit', '5000'])).events);
  const { start, jobs } = useJobs();
  const [result, setResult] = useState<{ passed: number; failed: number; known: number; fixed: number; results: TestResult[] } | null>(null);
  const [err, setErr] = useState<any>(null);
  const [failing, setFailing] = useState(false);
  const checks = useMemo(() => {
    const m = new Map<string, Check>();
    for (const e of q.data ?? []) { const k = `${e.graph}\0${e.node}`; const c = m.get(k) ?? { graph: e.graph!, node: e.node!, latest: e, history: [] }; c.history.push(e); c.latest = e; m.set(k, c); }
    return [...m.values()].sort((a, b) => Number(a.latest.ok) - Number(b.latest.ok) || a.graph.localeCompare(b.graph) || a.node.localeCompare(b.node));
  }, [q.data]);
  const scenes = show.data?.scenes ?? [];
  const argv = ['test', ...scenes.map(s => `${p.dir}/${s}`)];
  const running = jobs.find(j => j.argv[0] === 'test' && j.root === p.dir && ['queued', 'running', 'cancelling'].includes(j.state));
  const runAll = async () => {
    setErr(null);
    const j = await runJob(start, argv, { kind: 'test', cwd: p.dir, label: `test ${plural(scenes.length, 'scene')} of ${p.name}`, invalidate: [`asserts:${p.dir}`, `card:${p.dir}`, `graph:${p.dir}`] });
    if (j.result && 'results' in j.result) setResult(j.result); else setErr(j.result?.error);
  };
  const passed = checks.filter(c => c.latest.ok).length, known = checks.filter(c => !c.latest.ok && c.latest.known).length, failed = checks.length - passed - known;
  const shown = failing ? checks.filter(c => !c.latest.ok) : checks;
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div><h1>Checks</h1><p className="lead">The asserts in the scenes: known answers, conservation, sanity. Each result here comes from the run log, with its history.</p></div>
        <div className="actions"><Action kind="primary" icon="list-checks" busy={!!running} disabled={!scenes.length} onClick={runAll} cli={cli(['test', ...scenes], { cwd: p.dir })}>Run every check</Action></div>
      </div>
      {running && <div className="card card-pad" style={{ marginBottom: 24 }}><JobProgress job={running} /></div>}
      <div className="stats" style={{ marginBottom: 24 }}>
        <Stat k="Passing" v={<span className="ok">{passed}</span>} d={`of ${plural(checks.length, 'check')}`} />
        <Stat k="Failing" v={<span className={failed ? 'bad' : ''}>{failed}</span>} d={failed ? 'needs a look' : 'none'} />
        <Stat k="Known failures" v={<span className={known ? 'warn' : ''}>{known}</span>} d="understood, marked known" />
        <Stat k="Last result" v={checks.length ? ago(checks.reduce((a, c) => (c.latest.ts > a ? c.latest.ts : a), '')) : 'never'} />
      </div>
      <ErrorNote error={err} />
      {result && <TestRun r={result} p={p} onClose={() => setResult(null)} />}
      <section className="section" aria-labelledby="hist-h">
        <div className="section-head">
          <h2 id="hist-h">Every check</h2>
          <div className="actions"><label className="check"><input type="checkbox" checked={failing} onChange={e => setFailing(e.target.checked)} />Failing only</label><CopyCli text={cli(['log', '--type', 'assert', '--project', p.dir])} /></div>
        </div>
        <ErrorNote error={q.error} />
        {q.loading && <Spinner />}
        {q.data && !checks.length && <Empty title="No checks have run yet">Run every check above, or cook a scene: its asserts run with it. A scene adds one with <code>g.assert('name', node, {'{'} expect: 'points &gt; 0' {'}'})</code>.</Empty>}
        {!!shown.length && (
          <div className="panel table-wrap">
            <table className="table">
              <thead><tr><th>Check</th><th>Now</th><th>What it checks</th><th>Values</th><th>History</th><th>Last run</th></tr></thead>
              <tbody>{shown.map(c => {
                const e = c.latest;
                return (
                  <tr key={`${c.graph}/${c.node}`}>
                    <td><Link className="link mono" to={`/p/${encodeURIComponent(p.slug)}/graph?node=${encodeURIComponent(c.node)}${sceneOf(show.data?.scenes ?? [], c.graph)}`}>{c.node}</Link><div className="hint mono">{c.graph}</div></td>
                    <td>{e.ok ? <Badge kind="ok">pass</Badge> : e.known ? <Badge kind="warn" title={e.known}>known</Badge> : <Badge kind="bad">fail</Badge>}</td>
                    <td className="mono" style={{ fontSize: 13 }}>{e.checks?.map(x => <div key={x.expect} className={x.ok ? '' : 'bad'}>{x.ok ? '' : '✗ '}{x.expect}</div>)}{e.known && <div className="hint" style={{ fontFamily: 'var(--font-text)' }}>{e.known}</div>}</td>
                    <td className="mono" style={{ fontSize: 13 }}>{e.values ? Object.entries(e.values).map(([k, v]) => <div key={k}>{k.split('.').pop()} = {fmt(v)}</div>) : '–'}</td>
                    <td><div className="dots" aria-label={`${c.history.filter(h => h.ok).length} of ${c.history.length} runs passed`}>{c.history.slice(-24).map((h, i) => <i key={i} className={h.ok ? '' : h.known ? 'known' : 'bad'} title={`${h.ts}: ${h.ok ? 'pass' : h.known ? 'known' : 'fail'}`} />)}</div></td>
                    <td className="hint">{ago(e.ts)} <Source source={e.source} agent={e.agent} /></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
// a graph is usually named after its scene file
const sceneOf = (scenes: string[], graph: string) => { const s = scenes.find(x => x.replace(/^.*\//, '').replace(/\.[^.]+$/, '') === graph); return s ? `&scene=${encodeURIComponent(s)}` : ''; };

function TestRun({ r, p, onClose }: { r: { passed: number; failed: number; known: number; fixed: number; results: TestResult[] }; p: Project; onClose: () => void }) {
  return (
    <section className="panel" aria-labelledby="run-h" style={{ marginBottom: 8 }}>
      <div className="panel-head">
        <h2 id="run-h">This run: <span className={r.failed ? 'bad' : 'ok'}>{r.passed} passed, {r.failed} failed</span>{r.known ? `, ${r.known} known` : ''}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Hide this run"><Icon name="x" /></button>
      </div>
      {!!r.fixed && <div style={{ padding: '12px 16px 0' }}><div className="note warn"><Icon name="triangle-alert" /><div>{plural(r.fixed, 'check')} marked known now pass{r.fixed === 1 ? 'es' : ''}: remove their known notes, so a later regression is not hidden.</div></div></div>}
      <ul className="list">
        {r.results.map((x, i) => (
          <li key={i} className="row" style={{ alignItems: 'flex-start' }}>
            {x.error ? <Badge kind="bad">error</Badge> : x.skipped ? <Badge>skip</Badge> : x.ok ? <Badge kind={x.known ? 'warn' : 'ok'}>{x.known ? 'fixed' : 'pass'}</Badge> : <Badge kind={x.known ? 'warn' : 'bad'}>{x.known ? 'known' : 'fail'}</Badge>}
            <div className="grow">
              <div><span className="mono">{x.file}</span>{x.node && <span className="mono"> {x.node}</span>}</div>
              {x.error ? <div className="bad">{x.error.code}{x.error.node ? ` in ${x.error.node}` : ''}: {x.error.message}{x.error.hint && <span className="hint"> {x.error.hint}</span>}</div> : x.checks?.length ? <div className="mono hint">{x.checks.map(c => `${c.ok ? '' : '✗ '}${c.expect}`).join('; ')}</div> : x.note ? <div className="hint">{x.note}</div> : null}
              {x.values && <div className="mono hint">{Object.entries(x.values).map(([k, v]) => `${k} = ${fmt(v)}`).join(', ')}</div>}
            </div>
            {x.file && <CopyCli text={cli(['test', x.file], { cwd: p.dir })} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
