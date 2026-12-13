// Two versions of the graph compared (`daedala history <graph> --diff a --to b`): what was added, removed and changed, why
// each key changed, the settings before and after, and the cook times of both runs. The graph lights the changes.
import { useEffect, useState } from 'react';
import { runOk } from '../../lib/api';
import { useQuery } from '../../lib/query';
import { cli } from '../../lib/cli';
import { ago, ms, short } from '../../lib/format';
import { Badge, CopyCli, ErrorNote, Icon, Source, Spinner } from '../../components/ui';

export type Version = { hash: string; ts: string; run: string; source: string; agent?: string; nodes: number; added: number; removed: number; changed: number };
type Diff = { graph: string; a: { hash: string; ts: string; source: string | null; nodes: number }; b: { hash: string; ts: string; source: string | null; nodes: number }; added: string[]; removed: string[]; changed: { node: string; was: string; now: string; why: string; settings?: { name: string; was: unknown; now: unknown }[]; ms: { was: number | null; now: number | null } }[]; time: { was: number | null; now: number | null } | null };

export function Compare({ dir, graph, versions, onChanged, onSelect, onClose }: { dir: string; graph: string; versions: Version[]; onChanged: (m: Map<string, string> | null) => void; onSelect: (n: string) => void; onClose: () => void }) {
  const [a, setA] = useState(versions[1]?.hash ?? versions[0]?.hash ?? '');
  const [b, setB] = useState(versions[0]?.hash ?? '');
  // a new cook makes a new version: follow it, unless a version was picked by hand
  const [picked, setPicked] = useState(false);
  useEffect(() => { if (picked) return; setA(versions[1]?.hash ?? versions[0]?.hash ?? ''); setB(versions[0]?.hash ?? ''); }, [versions[0]?.hash, picked]); // eslint-disable-line react-hooks/exhaustive-deps
  const argv = ['history', graph, '--diff', a, '--to', b, '--project', dir];
  const q = useQuery<Diff>(a && b && a !== b ? `diff:${dir}:${graph}:${a}:${b}` : null, () => runOk<Diff>(argv), { staleMs: 600000 });
  useEffect(() => {
    if (!q.data) { onChanged(null); return; }
    const m = new Map<string, string>();
    for (const n of q.data.added) m.set(n, 'added');
    for (const c of q.data.changed) m.set(c.node, c.why);
    onChanged(m);
  }, [q.data, onChanged]);
  useEffect(() => () => onChanged(null), [onChanged]);
  const label = (v: Version) => `${short(v.hash, 8)} · ${ago(v.ts)} · ${v.source}${v.changed ? `, ${v.changed} changed` : v.added ? `, ${v.added} new` : ''}`;
  const d = q.data;
  return (
    <section className="compare" aria-labelledby="cmp-h">
      <div className="compare-head">
        <h2 id="cmp-h" style={{ fontSize: 16 }}>Compare two versions</h2>
        <div className="inline-form" style={{ flex: 1 }}>
          <label className="hint" htmlFor="cmp-a">From</label>
          <select id="cmp-a" className="select mono" value={a} onChange={e => { setPicked(true); setA(e.target.value); }}>{versions.map(v => <option key={v.hash} value={v.hash}>{label(v)}</option>)}</select>
          <label className="hint" htmlFor="cmp-b">to</label>
          <select id="cmp-b" className="select mono" value={b} onChange={e => { setPicked(true); setB(e.target.value); }}>{versions.map(v => <option key={v.hash} value={v.hash}>{label(v)}</option>)}</select>
          <CopyCli text={cli(argv)} />
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close the comparison"><Icon name="x" /></button>
      </div>
      {versions.length < 2 && <p className="hint">This graph has one version so far: cook it after a change to compare.</p>}
      {a === b && versions.length > 1 && <p className="hint">Pick two different versions.</p>}
      <ErrorNote error={q.error} />
      {q.loading && <Spinner label="Comparing" />}
      {d && (
        <div className="compare-body">
          <p><strong>{d.changed.length}</strong> changed, <strong>{d.added.length}</strong> added, <strong>{d.removed.length}</strong> removed{d.time ? <>; the cook took {ms(d.time.was)} then {ms(d.time.now)}</> : null}. <span className="hint">From {ago(d.a.ts)} by <Source source={d.a.source ?? '?'} /> to {ago(d.b.ts)} by <Source source={d.b.source ?? '?'} />.</span></p>
          {!!d.removed.length && <p className="hint">Removed: <span className="mono">{d.removed.join(', ')}</span></p>}
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Node</th><th>Why</th><th className="hide-sm">What changed</th><th className="r">Cook time</th></tr></thead>
            <tbody>
              {d.added.map(n => <tr key={`+${n}`}><td><button type="button" className="text-btn mono" onClick={() => onSelect(n)}>{n}</button></td><td><Badge kind="ok">added</Badge></td><td className="hide-sm" /><td /></tr>)}
              {d.changed.slice(0, 200).map(c => (
                <tr key={c.node}>
                  <td><button type="button" className="text-btn mono" onClick={() => onSelect(c.node)}>{c.node}</button></td>
                  <td><Badge kind={c.why === 'settings' ? 'info' : c.why === 'engine' ? 'warn' : undefined}>{c.why}</Badge></td>
                  <td className="mono hide-sm" style={{ fontSize: 12.5 }}>{c.settings ? c.settings.map(s => <div key={s.name}>{s.name}: {JSON.stringify(s.was)} → {JSON.stringify(s.now)}</div>) : <span className="hint">key {short(c.was, 8)} → {short(c.now, 8)}</span>}</td>
                  <td className="r">{c.ms.was !== null || c.ms.now !== null ? `${ms(c.ms.was)} → ${ms(c.ms.now)}` : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {d.changed.length > 200 && <p className="hint">and {d.changed.length - 200} more.</p>}
        </div>
      )}
    </section>
  );
}
