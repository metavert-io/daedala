// The graph canvas: SVG, laid out left to right. Panning and zooming write the transform straight to the DOM (no React
// render), and nodes are memoised, so graphs of hundreds of nodes stay smooth. A minimap shows where the view is.
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../../components/ui';
import { ICONS } from '../../icons/icons';
import { bytes, count, ms } from '../../lib/format';
import { edgePath, heat, kindColor, NODE, type GNode, type Layout, type NodeState, type VNode } from './model';

export type Mode = 'kind' | 'time' | 'size';
export type CanvasHandle = { jumpTo: (id: string) => void; fit: () => void };
type Props = {
  vnodes: VNode[]; layout: Layout; byName: Map<string, GNode>; states: Record<string, NodeState>; categories: Record<string, string>; outputs: Set<string>;
  mode: Mode; cost: (n: string) => number; edgeWeight: (from: string) => number;
  selected: string | null; focus: Set<string> | null; why: Set<string> | null; affected: Set<string> | null; changed: Map<string, string> | null;
  flashing: Set<string>; replay: string | null; thumbs: Map<string, string>; showThumbs: boolean;
  onSelect: (id: string | null) => void; onToggleGroup: (g: string) => void; onView?: (visible: string[], k: number) => void;
};

const STATE_ICON = { cached: 'circle-check', memory: 'circle-dashed', stale: 'clock', failed: 'circle-alert', cooking: 'loader-circle' } as const;
const STATE_COLOR = { cached: 'var(--ok)', memory: 'var(--muted)', stale: 'var(--warn)', failed: 'var(--bad)', cooking: 'var(--info)' } as const;
export const STATE_LABEL = { cached: 'cached', memory: 'kept in memory only', stale: 'stale: not cooked with its current settings', failed: 'failed', cooking: 'cooking' } as const;
const fitText = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

type NodeProps = { v: VNode; p: { x: number; y: number; w: number; h: number }; n?: GNode; st?: NodeState; kind: string; out: boolean; fill: string; sel: boolean; dim: boolean; why: boolean; affected: boolean; changed?: string; flash: boolean; replay: boolean; thumb?: string; onSelect: (id: string) => void; onToggleGroup: (g: string) => void; onHover: (id: string | null, x?: number, y?: number) => void };
const Node = memo(function Node({ v, p, n, st, kind, out, fill, sel, dim, why, affected, changed, flash, replay, thumb, onSelect, onToggleGroup, onHover }: NodeProps) {
  const x = p.x - p.w / 2, y = p.y - p.h / 2;
  const key = (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (v.kind === 'group') onToggleGroup(v.name); else onSelect(v.id); } };
  if (v.kind === 'group') {
    return (
      <g className={`gnode group ${dim ? 'dim' : ''}`} transform={`translate(${x},${y})`} tabIndex={0} role="button" aria-expanded={false} aria-label={`Group ${v.name}: ${v.members!.length} nodes, collapsed. Enter expands it.`} data-node={v.id}
        onClick={() => onToggleGroup(v.name)} onKeyDown={key}>
        <rect className="box" width={p.w} height={p.h} rx={8} />
        <rect className="box inner" x={6} y={6} width={p.w - 12} height={p.h - 12} rx={6} />
        <text className="name" x={18} y={30}>{fitText(v.name, 20)}</text>
        <text className="op" x={18} y={50}>{v.members!.length} nodes, collapsed</text>
        <text className="meta" x={p.w - 14} y={30} textAnchor="end">+</text>
      </g>
    );
  }
  const s = st?.state ?? 'stale', w = p.w;
  const meta = [st?.ms !== null && st?.ms !== undefined ? ms(st.ms) : null, st?.bytes ? bytes(st.bytes) : null, st?.prims ? `${count(st.prims)} prims` : st?.points ? `${count(st.points)} pts` : null].filter(Boolean).join(' · ') || STATE_LABEL[s].split(':')[0];
  const textW = thumb ? w - 92 : w;
  return (
    <g className={`gnode ${s} ${sel ? 'sel' : ''} ${dim ? 'dim' : ''} ${why ? 'why' : ''} ${affected ? 'affected' : ''} ${changed ? `changed-${changed}` : ''} ${flash ? 'flash' : ''} ${replay ? 'replay' : ''}`}
      transform={`translate(${x},${y})`} tabIndex={0} role="button" aria-pressed={sel} data-node={v.id}
      aria-label={`${v.name}, ${n?.op ?? ''} (${kind}), ${STATE_LABEL[s]}${st?.ms ? `, ${ms(st.ms)}` : ''}${out ? ', an output' : ''}${st?.error ? `. ${st.error.message}` : ''}`}
      onClick={() => onSelect(v.id)} onKeyDown={key} onMouseEnter={e => onHover(v.id, e.clientX, e.clientY)} onMouseLeave={() => onHover(null)} onFocus={() => s === 'failed' && onHover(v.id)} onBlur={() => onHover(null)}>
      <rect className="box" width={w} height={p.h} rx={7} style={{ fill }} />
      <rect className="kind-bar" width={5} height={p.h - 12} x={6} y={6} rx={2.5} fill={kindColor(kind)} />
      <text className="name" x={19} y={24}>{fitText(v.name, Math.floor((textW - 44) / 8))}</text>
      <text className="op" x={19} y={42}>{fitText(`${n?.op ?? ''}${n?.plugin ? ` (${n.plugin})` : ''}`, Math.floor((textW - 30) / 7.2))}</text>
      <text className="meta" x={19} y={59}>{fitText(meta, Math.floor((textW - (out ? 52 : 28)) / 6.6))}</text>
      {out && <text className="meta out" x={textW - 12} y={59} textAnchor="end">out</text>}
      <g className="badge" transform={`translate(${textW - 25},${9})`} style={{ color: STATE_COLOR[s] }}>
        <circle cx={8} cy={8} r={10} className="badge-ground" />
        <svg x={0} y={0} width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" className={s === 'cooking' ? 'spin-svg' : undefined} aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[STATE_ICON[s]] }} />
      </g>
      {thumb && <image href={thumb} x={w - 86} y={8} width={76} height={p.h - 16} preserveAspectRatio="xMidYMid slice" className="thumb-img" />}
    </g>
  );
});

export const Canvas = forwardRef<CanvasHandle, Props>(function Canvas(props, ref) {
  const { vnodes, layout: L, byName, states, categories, outputs, mode, cost, edgeWeight, selected, focus, why, affected, changed, flashing, replay, thumbs, showThumbs, onSelect, onToggleGroup, onView } = props;
  const box = useRef<HTMLDivElement>(null), layer = useRef<SVGGElement>(null), mini = useRef<SVGRectElement>(null);
  const view = useRef({ x: 0, y: 0, k: 1 });
  const [hover, setHover] = useState<{ id: string; x?: number; y?: number } | null>(null);
  const report = useRef<ReturnType<typeof setTimeout>>(undefined);
  const apply = useCallback(() => {
    const v = view.current;
    layer.current?.setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.k})`);
    const r = box.current?.getBoundingClientRect();
    if (r && mini.current) { mini.current.setAttribute('x', String(-v.x / v.k)); mini.current.setAttribute('y', String(-v.y / v.k)); mini.current.setAttribute('width', String(r.width / v.k)); mini.current.setAttribute('height', String(r.height / v.k)); }
    clearTimeout(report.current);
    report.current = setTimeout(() => {
      if (!onView || !r) return;
      const x0 = -v.x / v.k, y0 = -v.y / v.k, x1 = x0 + r.width / v.k, y1 = y0 + r.height / v.k;
      onView([...L.pos].filter(([, p]) => p.x + p.w / 2 > x0 && p.x - p.w / 2 < x1 && p.y + p.h / 2 > y0 && p.y - p.h / 2 < y1).map(([id]) => id), v.k);
    }, 250);
  }, [L, onView]);
  const fit = useCallback(() => {
    const r = box.current?.getBoundingClientRect(); if (!r) return;
    // fit, but never so small that the names cannot be read: a bigger graph starts at its inputs and pans
    const k = Math.max(0.7, Math.min(1.15, Math.min((r.width - 32) / L.width, (r.height - 32) / L.height)));
    view.current = { k, x: L.width * k <= r.width ? (r.width - L.width * k) / 2 : 8, y: L.height * k <= r.height ? (r.height - L.height * k) / 2 : 8 };
    apply();
  }, [L, apply]);
  const jumpTo = useCallback((id: string) => {
    const p = L.pos.get(id), r = box.current?.getBoundingClientRect(); if (!p || !r) return;
    const k = Math.max(view.current.k, 0.9);
    view.current = { k, x: r.width / 2 - p.x * k, y: r.height / 2 - p.y * k };
    apply();
    (box.current?.querySelector(`[data-node="${CSS.escape(id)}"]`) as SVGGElement | null)?.focus({ preventScroll: true });
  }, [L, apply]);
  useImperativeHandle(ref, () => ({ jumpTo, fit }), [jumpTo, fit]);
  // a node reached with Tab comes into view: the canvas pans just enough (the browser's own scrolling would shift the hidden overflow instead)
  const reveal = (e: React.FocusEvent<HTMLDivElement>) => {
    const id = (e.target as Element).getAttribute?.('data-node'), el = box.current; if (!id || !el) return;
    if (el.scrollLeft || el.scrollTop) { el.scrollLeft = 0; el.scrollTop = 0; }
    const p = L.pos.get(id); if (!p) return;
    const v = view.current, m = 24, W = el.clientWidth, H = el.clientHeight;
    const l = (p.x - p.w / 2) * v.k + v.x, r = (p.x + p.w / 2) * v.k + v.x, t = (p.y - p.h / 2) * v.k + v.y, b = (p.y + p.h / 2) * v.k + v.y;
    const dx = l < m ? m - l : r > W - m ? W - m - r : 0, dy = t < m ? m - t : b > H - m ? H - m - b : 0;
    if (dx || dy) { view.current = { ...v, x: v.x + dx, y: v.y + dy }; apply(); }
  };
  const shape = vnodes.map(v => v.id).join('|');
  useEffect(() => { fit(); }, [shape]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => apply()); ro.observe(el); return () => ro.disconnect(); }, [apply]);

  // pan and zoom
  useEffect(() => {
    const el = box.current; if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(), v = view.current, f = Math.exp(-e.deltaY * 0.0015), k = Math.max(0.12, Math.min(3, v.k * f)), cx = e.clientX - r.left, cy = e.clientY - r.top; view.current = { k, x: cx - (cx - v.x) * (k / v.k), y: cy - (cy - v.y) * (k / v.k) }; apply(); };
    let drag: { x: number; y: number; vx: number; vy: number; moved: boolean; id: number } | null = null;
    const down = (e: PointerEvent) => { if ((e.target as Element).closest('.gnode, .zoom-ctl, .minimap')) return; drag = { x: e.clientX, y: e.clientY, vx: view.current.x, vy: view.current.y, moved: false, id: e.pointerId }; el.setPointerCapture(e.pointerId); el.classList.add('dragging'); };
    const move = (e: PointerEvent) => { if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; view.current = { ...view.current, x: drag.vx + dx, y: drag.vy + dy }; apply(); };
    const up = () => { if (drag && !drag.moved) onSelect(null); drag = null; el.classList.remove('dragging'); };
    el.addEventListener('wheel', wheel, { passive: false }); el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    return () => { el.removeEventListener('wheel', wheel); el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
  }, [apply, onSelect]);
  const zoomBy = (f: number) => { const r = box.current!.getBoundingClientRect(), v = view.current, k = Math.max(0.12, Math.min(3, v.k * f)), cx = r.width / 2, cy = r.height / 2; view.current = { k, x: cx - (cx - v.x) * (k / v.k), y: cy - (cy - v.y) * (k / v.k) }; apply(); };
  const miniClick = (e: React.PointerEvent<SVGSVGElement>) => { const svg = e.currentTarget, r = svg.getBoundingClientRect(), s = Math.max(L.width / r.width, L.height / r.height), gx = (e.clientX - r.left) * s, gy = (e.clientY - r.top) * s, b = box.current!.getBoundingClientRect(), k = view.current.k; view.current = { k, x: b.width / 2 - gx * k, y: b.height / 2 - gy * k }; apply(); };

  // arrow keys move between connected nodes: left to an input, right to a consumer, up and down within a column
  const onKey = (e: KeyboardEvent) => {
    const id = (document.activeElement as Element | null)?.getAttribute?.('data-node');
    if (!id || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const me = vnodes.find(v => v.id === id); if (!me) return;
    let to: string | undefined;
    if (e.key === 'ArrowLeft') to = me.inputs[0];
    else if (e.key === 'ArrowRight') to = vnodes.find(v => v.inputs.includes(id))?.id;
    else { const p = L.pos.get(id)!, col = vnodes.filter(v => Math.abs(L.pos.get(v.id)!.x - p.x) < 2).sort((a, b) => L.pos.get(a.id)!.y - L.pos.get(b.id)!.y), i = col.findIndex(v => v.id === id); to = col[i + (e.key === 'ArrowDown' ? 1 : -1)]?.id; }
    if (to) { e.preventDefault(); jumpTo(to); }
  };

  const edgeEls = useMemo(() => L.edges.map(e => {
    const lit = focus ? (focus.has(e.v) || e.v === selected) && (focus.has(e.w) || e.w === selected) : false, onWhy = why?.has(e.v) && why?.has(e.w);
    const w = mode === 'kind' ? 1.4 : 1 + 4 * edgeWeight(e.v);
    return <path key={`${e.v}>${e.w}`} className={`gedge ${lit ? 'hl' : ''} ${onWhy ? 'why' : ''} ${focus && !lit ? 'dim' : ''}`} d={edgePath(e.points)} style={{ strokeWidth: w }} />;
  }), [L, focus, selected, why, mode, edgeWeight]);
  const fills = useMemo(() => new Map(vnodes.map(v => [v.id, mode === 'kind' ? 'var(--surface)' : heat(cost(v.id))])), [vnodes, mode, cost]);
  const hv = hover ? states[hover.id] : undefined;
  return (
    <div className="graph-canvas" ref={box} onKeyDown={onKey} onFocus={reveal}>
      <svg className="g" role="group" aria-label={`The graph: ${vnodes.length} boxes. Arrow keys move between connected nodes.`}>
        <g ref={layer}>
          {L.lanes?.map(l => <g key={l.kind} className="lane"><rect x={8} y={l.y} width={L.width - 16} height={l.h} rx={10} /><text x={20} y={l.y + 20} style={{ fill: kindColor(l.kind) }}>{l.kind}</text></g>)}
          {edgeEls}
          {vnodes.map(v => {
            const p = L.pos.get(v.id)!, n = byName.get(v.id);
            return <Node key={v.id} v={v} p={p} n={n} st={states[v.id]} kind={n ? categories[n.op] ?? 'other' : 'other'} out={outputs.has(v.id)} fill={fills.get(v.id)!}
              sel={selected === v.id} dim={!!focus && v.id !== selected && !focus.has(v.id)} why={!!why?.has(v.id)} affected={!!affected?.has(v.id)} changed={changed?.get(v.id)}
              flash={flashing.has(v.id)} replay={replay === v.id} thumb={showThumbs ? thumbs.get(v.id) : undefined} onSelect={onSelect} onToggleGroup={onToggleGroup} onHover={(id, x, y) => setHover(id ? { id, x, y } : null)} />;
          })}
        </g>
      </svg>
      {hover && hv?.state === 'failed' && hv.error && (
        <div className="gtip" role="tooltip" style={hover.x !== undefined ? { left: Math.min(hover.x - (box.current?.getBoundingClientRect().left ?? 0) + 12, (box.current?.clientWidth ?? 600) - 340), top: hover.y! - (box.current?.getBoundingClientRect().top ?? 0) + 12 } : { left: 12, top: 12 }}>
          <strong>{hover.id} failed</strong><span>{hv.error.message}</span>{hv.error.hint && <span className="hint">{hv.error.hint}</span>}
        </div>
      )}
      <svg className="minimap" viewBox={`0 0 ${L.width} ${L.height}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Minimap: click to move the view" onPointerDown={miniClick}>
        {L.edges.length < 1500 && L.edges.map(e => <path key={`${e.v}>${e.w}`} d={edgePath(e.points)} className="mini-edge" />)}
        {vnodes.map(v => { const p = L.pos.get(v.id)!, n = byName.get(v.id); return <rect key={v.id} x={p.x - p.w / 2} y={p.y - p.h / 2} width={p.w} height={p.h} rx={6} style={{ fill: v.id === selected ? 'var(--accent)' : kindColor(n ? categories[n.op] : 'other'), opacity: focus && v.id !== selected && !focus.has(v.id) ? 0.25 : 0.8 }} />; })}
        <rect ref={mini} className="mini-view" />
      </svg>
      <div className="zoom-ctl">
        <button type="button" className="icon-btn" onClick={() => zoomBy(1.25)} aria-label="Zoom in"><Icon name="plus" /></button>
        <button type="button" className="icon-btn" onClick={() => zoomBy(0.8)} aria-label="Zoom out"><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
        <button type="button" className="icon-btn" onClick={fit} aria-label="Fit the graph to the screen"><Icon name="maximize" /></button>
      </div>
    </div>
  );
});
export { NODE };
