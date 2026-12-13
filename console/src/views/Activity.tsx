import { useEffect, useMemo, useState } from 'react';
import { logStream, runOk, type LogEvent } from '../lib/api';
import { useQuery } from '../lib/query';
import { useProjects, type Project } from '../lib/projects';
import { Link } from '../lib/router';
import { cli } from '../lib/cli';
import { bytes, clock, day, ms, plural } from '../lib/format';
import { CopyCli, Empty, ErrorNote, Icon, Source, Spinner } from '../components/ui';
import type { IconName } from '../icons/icons';

type Ev = LogEvent & { _dir: string };
type Run = { id: string; dir: string; events: Ev[]; source: string; agent?: string; command?: string; first: string; last: string; status: 'ok' | 'failed' | 'cancelled' | 'running'; graphs: string[]; cooked: number; cached: number; passed: number; failed: number; known: number; bakes: string[]; outputs: number; errors: Ev[] };
const SOURCES = ['cli', 'mcp', 'script', 'console'];
const KINDS: [string, string][] = [['all', 'Everything'], ['cook', 'Cooks'], ['bake', 'Bakes'], ['check', 'Checks'], ['error', 'Errors']];

function toRuns(events: Ev[]): Run[] {
  const m = new Map<string, Run>();
  for (const e of events) {
    const id = `${e._dir}\0${e.run}`;
    let r = m.get(id);
    if (!r) { r = { id: e.run, dir: e._dir, events: [], source: e.source, agent: e.agent, command: e.command, first: e.ts, last: e.ts, status: 'ok', graphs: [], cooked: 0, cached: 0, passed: 0, failed: 0, known: 0, bakes: [], outputs: 0, errors: [] }; m.set(id, r); }
    r.events.push(e); r.last = e.ts;
    if (!r.agent && e.agent) r.agent = e.agent;
    if (!r.command && e.command) r.command = e.command;
    if (e.type === 'cook.start' && e.graph && !r.graphs.includes(e.graph)) r.graphs.push(e.graph);
    if (e.type === 'cook.end') { r.cooked += e.cooked ?? 0; r.cached += Number(e.cached ?? 0); if (!e.ok) { r.status = 'failed'; r.errors.push(e); } }
    if (e.type === 'assert') { if (e.ok) r.passed++; else if (e.known) r.known++; else r.failed++; }
    if (e.type === 'bake.start' && e.bake && !r.bakes.includes(e.bake)) r.bakes.push(e.bake);
    if (e.type === 'bake.end' && !e.ok) { r.status = 'failed'; r.errors.push(e); }
    if (e.type === 'output') r.outputs++;
    if (e.type === 'cancel') r.status = 'cancelled';
  }
  for (const r of m.values()) {
    const starts = r.events.filter(e => e.type === 'cook.start').length + r.events.filter(e => e.type === 'bake.start').length;
    const ends = r.events.filter(e => e.type === 'cook.end').length + r.events.filter(e => e.type === 'bake.end').length;
    if (r.status === 'ok' && starts > ends && Date.now() - Date.parse(r.last) < 15 * 60e3) r.status = 'running';
  }
  return [...m.values()].sort((a, b) => b.last.localeCompare(a.last));
}

const key = (e: LogEvent) => `${e.ts}|${e.run}|${e.type}|${e.node ?? ''}|${e.pid ?? ''}|${e.file ?? ''}`;

export function ActivityView({ project }: { project?: Project }) {
  const { data: projects } = useProjects();
  const list = project ? [project] : (projects ?? []).filter(p => !p.missing);
  const dirs = list.map(p => p.dir);
  const names = new Map(list.map(p => [p.dir, p]));
  const q = useQuery<Ev[]>(dirs.length ? `log:${dirs.join('|')}` : null, async () => {
    const all = await Promise.all(dirs.map(d => runOk<{ events: LogEvent[] }>(['log', '--project', d, '--limit', project ? '1500' : '400']).then(r => r.events.map(e => ({ ...e, _dir: d }))).catch(() => [] as Ev[])));
    return all.flat().sort((a, b) => a.ts.localeCompare(b.ts));
  }, { staleMs: 5000 });
  const [live, setLive] = useState<Ev[]>([]);
  const [on, setOn] = useState(false);
  useEffect(() => { setLive([]); if (!dirs.length) return; return logStream(dirs, (dir, e) => setLive(l => [...l.slice(-3000), { ...e, _dir: dir }]), setOn); }, [dirs.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const events = useMemo(() => { const seen = new Set<string>(), out: Ev[] = []; for (const e of [...(q.data ?? []), ...live]) { const k = key(e) + e._dir; if (!seen.has(k)) { seen.add(k); out.push(e); } } return out; }, [q.data, live]);

  const [source, setSource] = useState<string | null>(null);
  const [agent, setAgent] = useState<string | null>(null);
  const [kind, setKind] = useState('all');
  const [text, setText] = useState('');
  const [hits, setHits] = useState(false);
  const runs = useMemo(() => toRuns(events), [events]);
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const r of runs) c[r.source] = (c[r.source] ?? 0) + 1; return c; }, [runs]);
  const agents = useMemo(() => [...new Set(runs.filter(r => r.source === 'mcp' && r.agent).map(r => r.agent!.split('/')[0]))], [runs]);
  const shown = runs.filter(r => (!source || r.source === source) && (!agent || r.agent?.split('/')[0] === agent)
    && (kind === 'all' || (kind === 'cook' && r.graphs.length) || (kind === 'bake' && r.bakes.length) || (kind === 'check' && r.passed + r.failed + r.known) || (kind === 'error' && (r.status === 'failed' || r.failed)))
    && (!text || `${r.command ?? ''} ${r.graphs.join(' ')} ${r.bakes.join(' ')} ${r.agent ?? ''} ${r.events.map(e => e.node ?? '').join(' ')}`.toLowerCase().includes(text.toLowerCase())));
  const [open, setOpen] = useState<Set<string>>(new Set());
  const isOpen = (r: Run, i: number) => open.has(r.dir + r.id) !== (i < 2 || r.status === 'failed');
  const toggle = (r: Run) => setOpen(s => { const n = new Set(s); const k = r.dir + r.id; if (n.has(k)) n.delete(k); else n.add(k); return n; });

  let lastDay = '';
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div>
          <h1>{project ? 'Activity' : 'All activity'}</h1>
          <p className="lead">Every cook, bake, check and error from the run log{project ? '' : ` of ${plural(dirs.length, 'project')}`}, whoever ran it: the command line, an agent over MCP, a script or this console.</p>
        </div>
        <div className="actions">
          <span className={`live ${on ? 'on' : ''}`} role="status"><i />{on ? 'Live' : 'Connecting…'}</span>
          {project && <CopyCli text={cli(['log', '--project', project.dir])} />}
        </div>
      </div>
      <div className="grid" style={{ gap: 12, marginBottom: 24 }}>
        <div className="chips" role="group" aria-label="Who ran it">
          <button type="button" className="chip" aria-pressed={!source} onClick={() => { setSource(null); setAgent(null); }}>Everyone <span className="n">{runs.length}</span></button>
          {SOURCES.map(s => <button key={s} type="button" className="chip" aria-pressed={source === s} onClick={() => { setSource(source === s ? null : s); setAgent(null); }}>{s} <span className="n">{counts[s] ?? 0}</span></button>)}
          {source === 'mcp' && agents.map(a => <button key={a} type="button" className="chip" aria-pressed={agent === a} onClick={() => setAgent(agent === a ? null : a)}><Icon name="radio" />{a}</button>)}
        </div>
        <div className="inline-form">
          <div className="seg" role="group" aria-label="What">{KINDS.map(([k, l]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}</div>
          <label className="hint" htmlFor="act-search">Search</label>
          <input id="act-search" className="input" style={{ maxWidth: 280 }} value={text} onChange={e => setText(e.target.value)} placeholder="Graph, node, bake or agent" />
          <label className="check"><input type="checkbox" checked={hits} onChange={e => setHits(e.target.checked)} />Show cache hits</label>
        </div>
      </div>
      <ErrorNote error={q.error} />
      {q.loading && <Spinner label="Reading the log" />}
      {!q.loading && !shown.length && <Empty title={events.length ? 'Nothing matches' : 'No activity yet'}>{events.length ? 'Change the filters above.' : 'Cook a scene (from here, the CLI or an agent) and it shows up here as it happens.'}</Empty>}
      <div className="timeline">
        {shown.slice(0, 150).map((r, i) => {
          const d = day(r.first), sep = d !== lastDay; lastDay = d;
          const p = names.get(r.dir);
          return (
            <div key={r.dir + r.id} style={{ display: 'contents' }}>
              {sep && <h2 className="hint" style={{ fontSize: 13, fontWeight: 500, margin: '8px 0 0' }}>{d}</h2>}
              <RunCard r={r} open={isOpen(r, i)} onToggle={() => toggle(r)} project={project ? undefined : p} hits={hits} />
            </div>
          );
        })}
      </div>
    </main>
  );
}

function RunCard({ r, open, onToggle, project, hits }: { r: Run; open: boolean; onToggle: () => void; project?: Project; hits: boolean }) {
  const what = r.bakes.length ? `bake ${r.bakes.join(', ')}` : r.graphs.length ? `${r.command === 'test' ? 'test' : r.command === 'inspect' ? 'inspect' : r.command === 'render' ? 'render' : 'cook'} ${r.graphs.join(', ')}` : r.command ?? r.events[0]?.type ?? 'run';
  const icon: IconName = r.status === 'failed' ? 'circle-alert' : r.status === 'cancelled' ? 'circle-x' : r.status === 'running' ? 'loader-circle' : 'circle-check';
  const visible = r.events.filter(e => hits || !(e.type === 'node' && e.cached));
  const [all, setAll] = useState(false);
  const id = `run-${r.dir.replace(/[^A-Za-z0-9]/g, '')}-${r.id}`;
  return (
    <article className={`run ${r.status === 'failed' ? 'failed' : ''}`} aria-labelledby={id}>
      <div className="run-head">
        <Icon name={icon} className={`${r.status === 'failed' ? 'bad' : r.status === 'running' ? 'spin' : r.status === 'cancelled' ? 'muted' : 'ok'}`} label={r.status} />
        <div className="grow">
          <div id={id} className="what">{what}{project && <> <Link className="hint" to={`/p/${encodeURIComponent(project.slug)}/activity`}>in {project.title ?? project.name}</Link></>}</div>
          <div className="when">{clock(r.first)}{r.last !== r.first ? `–${clock(r.last)}` : ''} · {[r.cooked ? `${r.cooked} cooked` : '', r.cached ? `${r.cached} cached` : '', r.passed + r.failed + r.known ? `${r.passed} passed${r.failed ? `, ${r.failed} failed` : ''}${r.known ? `, ${r.known} known` : ''}` : '', r.outputs ? plural(r.outputs, 'file') + ' written' : ''].filter(Boolean).join(', ') || plural(r.events.length, 'event')}</div>
        </div>
        <Source source={r.source} agent={r.agent} />
        <CopyCli text={cli(['log', '--project', r.dir, '--run', r.id])} />
        <button type="button" className="icon-btn" onClick={onToggle} aria-expanded={open} aria-controls={`${id}-ev`} aria-label={open ? 'Hide the events' : 'Show the events'}><Icon name={open ? 'chevron-down' : 'chevron-right'} /></button>
      </div>
      {!open && r.errors.length > 0 && <div style={{ padding: '0 16px 12px' }}>{r.errors.slice(0, 1).map(e => <ErrorLine key={key(e)} e={e} />)}</div>}
      {open && (
        <div className="run-events" id={`${id}-ev`}>
          {(all ? visible : visible.slice(0, 120)).map(e => <EventRow key={key(e)} e={e} />)}
          {visible.length > 120 && !all && <div style={{ padding: '0 16px' }}><button type="button" className="text-btn" onClick={() => setAll(true)}>Show all {visible.length} events</button></div>}
          {!visible.length && <div className="ev"><span /><span /><span className="hint">Only cache hits: tick Show cache hits.</span></div>}
        </div>
      )}
    </article>
  );
}

function ErrorLine({ e }: { e: Ev }) {
  const err = e.error;
  return <div className="hint"><span className="bad">{err ? `${err.code}${err.node ? ` in ${err.node}` : ''}: ${err.message}` : `${e.type === 'bake.end' ? `bake ${e.bake} exited with ${e.exit}` : 'failed'}`}</span>{err?.hint ? ` ${err.hint}` : ''}</div>;
}

function EventRow({ e }: { e: Ev }) {
  let icon: IconName = 'info', cls = '', body: React.ReactNode = e.type;
  switch (e.type) {
    case 'cook.start': icon = 'play'; body = <>cook <span className="mono">{e.graph}</span>: {plural(Number(e.nodes ?? 0), 'node')}{e.targets?.length ? <span className="hint"> for {e.targets.slice(0, 4).join(', ')}{e.targets.length > 4 ? ', …' : ''}</span> : null}{e.force ? ' (forced)' : ''}</>; break;
    case 'node': icon = e.cached ? 'database' : 'box'; body = <><span className="mono">{e.node}</span> <span className="hint">({e.op})</span> {e.cached ? <span className="hint">from the {e.cached} cache</span> : <>{ms(e.ms)}{e.bytes ? <span className="hint">, {bytes(e.bytes)}</span> : null}{e.peakUp ? <span className="hint">, peak +{bytes(Number(e.peakUp))}</span> : null}{e.gpuErrors ? <span className="bad">, {String(e.gpuErrors)} GPU errors</span> : null}</>}</>; break;
    case 'assert': icon = e.ok ? 'circle-check' : e.known ? 'triangle-alert' : 'circle-x'; cls = e.ok ? 'ok' : e.known ? 'warn' : 'bad'; body = <>{e.ok ? 'pass' : e.known ? 'known' : 'FAIL'} <span className="mono">{e.node}</span>{e.checks ? <span className="hint">: {e.checks.map(c => `${c.ok ? '' : '✗ '}${c.expect}`).join('; ')}</span> : null}{e.known ? <span className="hint"> ({e.known})</span> : null}</>; break;
    case 'cook.end': icon = e.ok ? 'circle-check' : 'circle-alert'; cls = e.ok ? 'ok' : 'bad'; body = <>{e.ok ? 'done' : 'FAILED'} <span className="mono">{e.graph}</span>: {e.cooked} cooked, {String(e.cached)} cached, {ms(e.ms)}{e.error && <span className="hint ev-detail"><span className="bad">{e.error.code}{e.error.node ? ` in ${e.error.node}` : ''}: {e.error.message}</span>{e.error.hint ? ` Hint: ${e.error.hint}` : ''}</span>}{e.error?.pointer && <pre className="pre" style={{ marginTop: 6 }}>{e.error.pointer}</pre>}</>; break;
    case 'bake.start': icon = 'hammer'; body = <>bake <span className="mono">{e.bake}</span>: <span className="mono hint">{e.run_cmd}</span></>; break;
    case 'bake.end': icon = e.ok ? 'circle-check' : 'circle-alert'; cls = e.ok ? 'ok' : 'bad'; body = <>bake <span className="mono">{e.bake}</span> {e.ok ? 'done' : `FAILED (exit ${e.exit})`} in {ms(e.ms)}: {plural(e.outputs?.written ?? 0, 'file')} written, {bytes(e.outputs?.bytes ?? 0)} in its outputs</>; break;
    case 'output': icon = 'file'; body = <>wrote <span className="mono">{e.file}</span>{e.bytes !== undefined ? <span className="hint"> ({bytes(e.bytes)})</span> : null}</>; break;
    case 'cancel': icon = 'circle-x'; cls = 'warn'; body = <>cancelled from the console: <span className="mono">daedala {(e.argv as string[] | undefined)?.join(' ')}</span></>; break;
    case 'cache.prune': icon = 'trash-2'; body = <>pruned {plural(Number(e.removed ?? 0), 'cache entry', 'cache entries')} ({bytes(Number(e.bytes ?? 0))}): {String(e.why ?? '')}</>; break;
    default: body = <><span className="mono">{e.type}</span> <span className="hint">{JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => !['ts', 'type', 'run', 'source', 'pid', 'agent', 'command', '_dir'].includes(k)))).slice(0, 200)}</span></>;
  }
  return <div className={`ev ${cls}`}><span className="t">{clock(e.ts)}</span><Icon name={icon} /><div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{body}</div></div>;
}
