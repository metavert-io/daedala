import { useState } from 'react';
import { runOk } from '../lib/api';
import { invalidate, useQuery } from '../lib/query';
import type { Project } from '../lib/projects';
import { useConfirm } from '../components/dialog';
import { useToast } from '../lib/toast';
import { cli } from '../lib/cli';
import { ago, bytes, count, plural, short } from '../lib/format';
import { Action, CopyCli, ErrorNote, Icon, Spinner, Stat } from '../components/ui';

type Group = { entries: number; bytes: number; graph?: string; op?: string };
type Report = { dir: string; entries: number; bytes: number; unindexed: number; superseded: { entries: number; bytes: number }; tmp: number; byGraph: Group[]; byOp: Group[]; largest: { key: string; bytes: number; graph: string | null; node: string | null; op: string | null; lastUsed: string | null; mtime: string }[] };
type Prune = { removed: number; bytes: number; byReason: Record<string, number>; tmp: number; dryRun: boolean; kept: number; keptBytes: number; entries: { key: string; graph: string | null; node: string | null; op: string | null; bytes: number; lastUsed: string | null; why: string }[]; engine?: { hash: string; src: string; birth: string } };

const WHY: Record<string, string> = { stale: 'made by another engine: never hit again', unused: 'superseded, or in no graph\'s latest version', old: 'not used since then', size: 'least recently used, over the cap', all: 'everything' };

export function CacheView({ project: p }: { project: Project }) {
  const q = useQuery<Report>(`cache:${p.dir}`, () => runOk<Report>(['cache', '--project', p.dir]));
  const [keep, setKeep] = useState('30m');
  const [cap, setCap] = useState('');
  const base = ['cache', '--prune', '--project', p.dir, ...(keep && keep !== '30m' ? ['--keep-recent', keep] : [])];
  const stale = useQuery<Prune>(`cache-dry:${p.dir}:stale:${keep}`, () => runOk<Prune>([...base, '--stale', '--dry-run']));
  const unused = useQuery<Prune>(`cache-dry:${p.dir}:unused:${keep}`, () => runOk<Prune>([...base, '--unused', '--dry-run']));
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<any>(null);
  const r = q.data;

  const prune = async (label: string, flags: string[]) => {
    setErr(null); setBusy(label);
    try {
      const dry = await runOk<Prune>([...base, ...flags, '--dry-run']);
      setBusy(null);
      if (!dry.removed) { toast({ kind: 'info', text: `Nothing to prune: ${label}` }); return; }
      const ok = await confirm({
        title: `Prune ${plural(dry.removed, 'entry', 'entries')} (${bytes(dry.bytes)})?`, wide: true, danger: true, confirm: `Delete ${bytes(dry.bytes)}`,
        cli: cli([...base, ...flags]),
        body: <>
          <p>A preview, from <code>--dry-run</code>: these cache files go, {plural(dry.kept, 'entry', 'entries')} ({bytes(dry.keptBytes)}) stay. Nothing used in the last {keep || '30m'} goes. A pruned node just cooks again when it is next needed.</p>
          {dry.engine && <p className="hint">This project cooks with engine <span className="mono">{dry.engine.hash}</span> ({dry.engine.src}).</p>}
          <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
            <table className="table"><thead><tr><th>Node</th><th>Why</th><th className="r">Size</th><th>Last used</th></tr></thead>
              <tbody>{dry.entries.map(e => <tr key={e.key}><td><span className="mono">{e.graph ?? '?'} {e.node ?? short(e.key, 12)}</span>{e.op && <span className="hint"> ({e.op})</span>}</td><td className="hint">{e.why}</td><td className="r">{bytes(e.bytes)}</td><td className="hint">{e.lastUsed ? ago(e.lastUsed) : '–'}</td></tr>)}</tbody></table>
          </div>
          {dry.removed > dry.entries.length && <p className="hint">and {dry.removed - dry.entries.length} more.</p>}
        </>,
      });
      if (!ok) return;
      setBusy(label);
      const done = await runOk<Prune>([...base, ...flags]);
      toast({ kind: 'ok', text: `Pruned ${plural(done.removed, 'entry', 'entries')}, ${bytes(done.bytes)}` });
      invalidate(`cache:${p.dir}`, `cache-dry:${p.dir}`, `card:${p.dir}`, `show:${p.dir}`, `graph:${p.dir}`);
    } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  const max = Math.max(1, ...(r?.byGraph.map(g => g.bytes) ?? [1]));
  const maxOp = Math.max(1, ...(r?.byOp.map(g => g.bytes) ?? [1]));
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div><h1>Cache</h1><p className="lead">Every cooked node, stored by its key in <span className="mono">{r ? r.dir.replace(p.dir + '/', '') : '.daedala/cache'}</span>. Entries go stale when Daedala's engine changes, and unused when an edit supersedes them; both are safe to prune.</p></div>
        <div className="actions"><CopyCli text={cli(['cache', '--project', p.dir])} /></div>
      </div>
      <ErrorNote error={q.error} />
      <ErrorNote error={err} />
      {q.loading && <Spinner />}
      {r && <>
        <div className="stats">
          <Stat k="Size" v={bytes(r.bytes)} d={plural(r.entries, 'entry', 'entries')} />
          <Stat k="Stale" v={stale.data ? bytes(stale.data.bytes) : '…'} d={stale.data ? `${plural(stale.data.removed, 'entry', 'entries')}, another engine` : stale.error ? 'could not tell' : ' '} />
          <Stat k="Unused" v={unused.data ? bytes(unused.data.bytes) : '…'} d={unused.data ? `${plural(unused.data.removed, 'entry', 'entries')}; ${bytes(r.superseded.bytes)} superseded` : ' '} />
          <Stat k="Not indexed" v={count(r.unindexed)} d="from before the index" />
        </div>
        <section className="section panel" aria-labelledby="prune-h">
          <div className="panel-head"><h2 id="prune-h">Prune</h2><span className="hint">Each shows what it would delete first.</span></div>
          <div className="panel-body" style={{ display: 'grid', gap: 16 }}>
            <div className="inline-form">
              <Action kind="primary" icon="trash-2" busy={busy === 'stale'} disabled={!!busy || stale.data?.removed === 0} onClick={() => prune('stale', ['--stale'])} cli={cli([...base, '--stale'])}>Prune stale{stale.data ? ` (${bytes(stale.data.bytes)})` : ''}</Action>
              <Action icon="trash-2" busy={busy === 'unused'} disabled={!!busy || unused.data?.removed === 0} onClick={() => prune('unused', ['--unused'])} cli={cli([...base, '--unused'])}>Prune unused{unused.data ? ` (${bytes(unused.data.bytes)})` : ''}</Action>
            </div>
            <div className="inline-form">
              <div className="field" style={{ flex: '0 1 200px' }}><label htmlFor="cap">Size cap</label><input id="cap" className="input mono" value={cap} onChange={e => setCap(e.target.value)} placeholder="2G" /></div>
              <div className="field" style={{ flex: '0 1 200px' }}><label htmlFor="keep">Keep what was used within</label><input id="keep" className="input mono" value={keep} onChange={e => setKeep(e.target.value)} placeholder="30m" /></div>
              <div style={{ alignSelf: 'end' }}><Action icon="scissors" busy={busy === 'size'} disabled={!!busy || !cap.trim()} onClick={() => prune('size', ['--max-size', cap.trim()])} cli={cli([...base, '--max-size', cap.trim() || '<size>'])}>Prune to the cap</Action></div>
            </div>
            <p className="hint">{r.bytes && cap && parseSize(cap) ? `${bytes(r.bytes)} of a ${bytes(parseSize(cap))} cap: ${r.bytes > parseSize(cap)! ? `${bytes(r.bytes - parseSize(cap)!)} over` : 'under it'}.` : 'A cap removes the least recently used entries until the cache fits.'}</p>
            {cap && parseSize(cap) ? <div className={`bar ${r.bytes > parseSize(cap)! ? 'bad' : ''}`} role="img" aria-label={`${bytes(r.bytes)} of ${bytes(parseSize(cap))}`}><span style={{ width: `${Math.min(100, (r.bytes / parseSize(cap)!) * 100)}%` }} /></div> : null}
          </div>
        </section>
        <section className="section grid grid-2" aria-label="Sizes">
          <Groups title="By graph" rows={r.byGraph.map(g => ({ k: g.graph ?? '(unknown)', ...g }))} max={max} />
          <Groups title="By op" rows={r.byOp.map(g => ({ k: g.op ?? '(unknown)', ...g }))} max={maxOp} />
        </section>
        <section className="section" aria-labelledby="largest-h">
          <div className="section-head"><h2 id="largest-h">Largest entries</h2></div>
          <div className="panel table-wrap">
            <table className="table">
              <thead><tr><th>Node</th><th>Key</th><th className="r">Size</th><th>Last used</th><th>Why it might go</th></tr></thead>
              <tbody>{r.largest.map(e => {
                const why = stale.data?.entries.find(x => x.key === e.key)?.why ?? unused.data?.entries.find(x => x.key === e.key)?.why;
                return <tr key={e.key}><td><span className="mono">{e.graph ?? '?'} {e.node ?? ''}</span>{e.op && <span className="hint"> ({e.op})</span>}</td><td className="mono hint">{short(e.key, 12)}</td><td className="r">{bytes(e.bytes)}</td><td className="hint">{ago(e.lastUsed ?? e.mtime)}</td><td className="hint">{why ? WHY[why] ?? why : ''}</td></tr>;
              })}</tbody>
            </table>
          </div>
        </section>
      </>}
    </main>
  );
}

function Groups({ title, rows, max }: { title: string; rows: { k: string; entries: number; bytes: number }[]; max: number }) {
  return (
    <div className="panel">
      <div className="panel-head"><h3>{title}</h3></div>
      <table className="table"><tbody>{rows.slice(0, 14).map(g => (
        <tr key={g.k}><td className="mono" style={{ width: '40%', overflowWrap: 'anywhere' }}>{g.k}</td><td style={{ width: '35%' }}><div className="bar" aria-hidden="true"><span style={{ width: `${(g.bytes / max) * 100}%` }} /></div></td><td className="r">{bytes(g.bytes)}</td><td className="r hint">{g.entries}</td></tr>
      ))}</tbody></table>
      {rows.length > 14 && <p className="hint" style={{ padding: '8px 16px' }}>and {rows.length - 14} more</p>}
    </div>
  );
}

function parseSize(t: string): number | null { const m = t.trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/i); return m ? Math.round(Number(m[1]) * ({ '': 1, k: 1e3, m: 1e6, g: 1e9, t: 1e12 } as Record<string, number>)[m[2].toLowerCase()]) : null; }
export { Icon };
