// The last cook of this graph, replayed: each node a bar in the order it ran, as long as it took; play it to watch the
// nodes light up in the graph in turn.
import { useEffect, useRef, useState } from 'react';
import { ms } from '../../lib/format';
import { Icon } from '../../components/ui';
import { kindColor } from './model';

export type CookNode = { node: string; op: string; ms: number; cached: false | 'memory' | 'disk'; ts: string; bytes: number | null };

export function Timeline({ nodes, categories, onAt, onSelect }: { nodes: CookNode[]; categories: Record<string, string>; onAt: (node: string | null) => void; onSelect: (n: string) => void }) {
  const total = nodes.reduce((a, n) => a + Math.max(n.ms, 0.05), 0);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const raf = useRef(0);
  const starts: number[] = []; { let acc = 0; for (const n of nodes) { starts.push(acc); acc += Math.max(n.ms, 0.05); } }
  const at = (x: number) => { for (let i = nodes.length - 1; i >= 0; i--) if (x >= starts[i]) return nodes[i]; return nodes[0]; };
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    if (!playing) return;
    const span = Math.min(8000, Math.max(2500, nodes.length * 60)), t0 = performance.now() - (t / total) * span;
    const step = (now: number) => { const x = Math.min(total, ((now - t0) / span) * total); setT(x); onAt(at(x)?.node ?? null); if (x < total && !reduced) raf.current = requestAnimationFrame(step); else setPlaying(false); };
    if (reduced) { setT(total); onAt(nodes.at(-1)?.node ?? null); setPlaying(false); return; }
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onAt(null), [onAt]);
  if (!nodes.length) return <p className="hint" style={{ padding: '8px 16px' }}>No cook of this graph in the log yet.</p>;
  const cur = at(t), cooked = nodes.filter(n => !n.cached);
  return (
    <div className="timeline-bar">
      <div className="timeline-ctl">
        <button type="button" className="icon-btn icon-btn--line" onClick={() => { if (t >= total) setT(0); setPlaying(p => !p); }} aria-label={playing ? 'Pause the replay' : 'Replay the last cook'}><Icon name={playing ? 'square' : 'play'} /></button>
        <label className="sr-only" htmlFor="replay-pos">Replay position</label>
        <input id="replay-pos" type="range" min={0} max={total} step={total / 400} value={t} onChange={e => { setPlaying(false); const x = Number(e.target.value); setT(x); onAt(at(x)?.node ?? null); }} />
        <span className="hint num" style={{ minWidth: 220 }}>{cur ? <><span className="mono">{cur.node}</span> {cur.cached ? `from the ${cur.cached} cache` : ms(cur.ms)}</> : ''}</span>
        <span className="hint">{nodes.length} nodes, {cooked.length} cooked, {ms(cooked.reduce((a, n) => a + n.ms, 0))}</span>
      </div>
      <div className="gantt" role="list" aria-label="The last cook, node by node">
        {nodes.map((n, i) => (
          <button key={`${n.node}-${i}`} type="button" role="listitem" className={`gantt-bar ${n.cached ? 'cached' : ''} ${cur === n ? 'cur' : ''}`} style={{ flexGrow: Math.max(n.ms, 0.05), background: n.cached ? undefined : kindColor(categories[n.op]) }}
            title={`${n.node} (${n.op}): ${n.cached ? `from the ${n.cached} cache` : ms(n.ms)}`} aria-label={`${n.node}: ${n.cached ? 'from the cache' : ms(n.ms)}`} onClick={() => { setT(starts[i]); onAt(n.node); onSelect(n.node); }} />
        ))}
      </div>
    </div>
  );
}
