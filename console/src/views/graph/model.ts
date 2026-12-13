// The graph view's model, without React: kinds and their colours, lineage, the path back to why a node cooked again,
// grouping by name, the layout (left to right, optionally in swim-lanes by kind), cost scales and node search. Pure
// functions, so they are tested on their own and stay fast on graphs of hundreds of nodes.
import * as dagre from '@dagrejs/dagre';
import { CATEGORY_COLORS, categoryColor, categoryKey, categoryRank, OP_CATEGORIES } from '../../lib/palette';

export type GNode = { name: string; op: string; version: number; plugin?: string; inputs: string[]; settings: Record<string, unknown>; key: string };
export type GraphJson = { ok: boolean; graph: string; nodes: GNode[]; outputs: string[]; params?: { name: string; value: unknown; from: string }[] };
export type Why = { node: string; was: string; now: string; why: string; settings?: string[]; ts: string; source: string; run: string; hash: string };
export type NodeState = {
  state: 'cached' | 'memory' | 'stale' | 'failed' | 'cooking'; key: string; bytes: number | null; ms: number | null; points: number | null; prims: number | null; made: string | null; lastUsed: string | null;
  last: { ts: string; source: string; agent?: string; run: string; cached: false | 'memory' | 'disk'; ms: number; key: string } | null;
  why: Why[]; added?: { ts: string; source: string; hash: string };
  assert?: { ok: boolean; known?: string; checks?: { expect: string; ok: boolean }[]; values?: Record<string, unknown>; ts: string; source: string };
  error?: { code: string; message: string; hint?: string; node?: string; op?: string; pointer?: string };
};

// ------------------------------------------------------------------ kinds
// one colour per kind of op (its category), from the console's one palette (lib/palette.ts): an op's colour here is
// its colour in the catalog. Lanes and the legend follow the palette's pipeline order.
export const KIND_COLORS: Record<string, string> = Object.fromEntries([...OP_CATEGORIES, 'plugin', 'other'].map(k => [k, CATEGORY_COLORS[categoryKey(k)]]));
export const kindColor = (k: string | undefined) => categoryColor(k);
export const kindRank = (k: string | undefined) => categoryRank(k);

// ------------------------------------------------------------------ lineage
export type Adj = { ins: Map<string, string[]>; outs: Map<string, string[]> };
export function adjacency(nodes: { name: string; inputs: string[] }[]): Adj {
  const names = new Set(nodes.map(n => n.name)), ins = new Map<string, string[]>(), outs = new Map<string, string[]>();
  for (const n of nodes) { ins.set(n.name, n.inputs.filter(i => names.has(i))); outs.set(n.name, outs.get(n.name) ?? []); }
  for (const n of nodes) for (const i of ins.get(n.name)!) outs.get(i)!.push(n.name);
  return { ins, outs };
}
const walk = (start: string, next: Map<string, string[]>) => { const seen = new Set<string>(), stack = [...(next.get(start) ?? [])]; while (stack.length) { const x = stack.pop()!; if (seen.has(x)) continue; seen.add(x); stack.push(...(next.get(x) ?? [])); } return seen; };
// everything upstream (what it is made from) and downstream (what is made from it)
export function lineage(adj: Adj, name: string) { return { up: walk(name, adj.ins), down: walk(name, adj.outs) }; }

// ------------------------------------------------------------------ why it cooked again
// The node's last change, and the path back through the graph to what caused it: the nodes changed in the same graph
// version whose change is not just "an input changed" (their settings, op version or the engine), and the changed nodes
// between them and this one.
export function whyPath(adj: Adj, states: Record<string, NodeState | undefined>, name: string) {
  const mine = states[name]?.why?.[0];
  if (!mine) return null;
  const changed = new Map<string, Why>();
  for (const [n, s] of Object.entries(states)) { const w = s?.why?.find(x => x.hash === mine.hash); if (w) changed.set(n, w); }
  const up = lineage(adj, name).up;
  const roots = [...changed.values()].filter(w => w.why !== 'inputs' && (w.node === name || up.has(w.node)));
  const path = new Set<string>([name]);
  for (const r of roots) { path.add(r.node); for (const d of lineage(adj, r.node).down) if (up.has(d) && changed.has(d)) path.add(d); }
  return { change: mine, roots, path };
}

// ------------------------------------------------------------------ grouping by name
// Nodes that share a name prefix (stack_ground, stack_rocks, stack_moss) form a group when there are at least minSize of
// them and the graph is not one group. The prefix ends at the first _ or -, or before trailing digits.
export const prefixOf = (name: string) => { const m = /^([A-Za-z][A-Za-z0-9]*?)(?:[_-]|\d+$)/.exec(name); return m ? m[1] : null; };
export function groupsOf(nodes: { name: string }[], minSize = 3) {
  const by = new Map<string, string[]>();
  for (const n of nodes) { const p = prefixOf(n.name); if (p) by.set(p, [...(by.get(p) ?? []), n.name]); }
  for (const [k, v] of by) if (v.length < minSize || v.length === nodes.length) by.delete(k);
  return by;
}
// The graph as drawn: each collapsed group one box; edges into and out of it, none inside it.
export type VNode = { id: string; kind: 'node' | 'group'; name: string; members?: string[]; inputs: string[] };
export function collapse(nodes: GNode[], groups: Map<string, string[]>, collapsed: Set<string>): VNode[] {
  const owner = new Map<string, string>();
  for (const g of collapsed) for (const m of groups.get(g) ?? []) owner.set(m, `group:${g}`);
  const out = new Map<string, VNode>();
  for (const n of nodes) {
    const id = owner.get(n.name) ?? n.name;
    const v = out.get(id) ?? (id.startsWith('group:') ? { id, kind: 'group' as const, name: id.slice(6), members: [], inputs: [] } : { id, kind: 'node' as const, name: n.name, inputs: [] });
    if (v.kind === 'group') v.members!.push(n.name);
    for (const i of n.inputs) { const src = owner.get(i) ?? i; if (src !== id && !v.inputs.includes(src)) v.inputs.push(src); }
    out.set(id, v);
  }
  return [...out.values()];
}

// ------------------------------------------------------------------ layout
export const NODE = { w: 196, h: 72, thumbW: 248 };
export type Layout = { pos: Map<string, { x: number; y: number; w: number; h: number }>; edges: { v: string; w: string; points: { x: number; y: number }[] }[]; width: number; height: number; lanes?: { kind: string; y: number; h: number }[] };
export function layoutOf(vnodes: VNode[], { lanes = false, laneOf = () => 'other', width = NODE.w }: { lanes?: boolean; laneOf?: (v: VNode) => string; width?: number } = {}): Layout {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 18, ranksep: 48, marginx: 28, marginy: 28 });
  g.setDefaultEdgeLabel(() => ({}));
  const ids = new Set(vnodes.map(v => v.id));
  for (const v of vnodes) g.setNode(v.id, { width: v.kind === 'group' ? width + 24 : width, height: v.kind === 'group' ? NODE.h + 16 : NODE.h });
  for (const v of vnodes) for (const i of v.inputs) if (ids.has(i)) g.setEdge(i, v.id);
  dagre.layout(g);
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const v of vnodes) { const d = g.node(v.id) as { x: number; y: number; width: number; height: number }; pos.set(v.id, { x: d.x, y: d.y, w: d.width, h: d.height }); }
  const gl = g.graph() as { width?: number; height?: number };
  let out: Layout = { pos, edges: g.edges().map(e => ({ v: e.v, w: e.w, points: ((g.edge(e) as { points?: { x: number; y: number }[] }).points ?? []) })), width: gl.width ?? 400, height: gl.height ?? 300 };
  if (lanes) out = toLanes(vnodes, out, laneOf);
  return out;
}
// Swim-lanes: the same left-to-right order, each kind of op in a band of its own.
function toLanes(vnodes: VNode[], L: Layout, laneOf: (v: VNode) => string): Layout {
  const kinds = [...new Set(vnodes.map(laneOf))].sort((a, b) => kindRank(a) - kindRank(b) || a.localeCompare(b));
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>(), lanes: { kind: string; y: number; h: number }[] = [];
  let y = 28;
  for (const k of kinds) {
    const members = vnodes.filter(v => laneOf(v) === k);
    const cols = new Map<number, VNode[]>();
    for (const v of members) { const x = Math.round(L.pos.get(v.id)!.x); cols.set(x, [...(cols.get(x) ?? []), v]); }
    const depth = Math.max(1, ...[...cols.values()].map(c => c.length)), h = depth * (NODE.h + 14) + 30;
    for (const [x, col] of cols) col.sort((a, b) => L.pos.get(a.id)!.y - L.pos.get(b.id)!.y).forEach((v, i) => { const p = L.pos.get(v.id)!; pos.set(v.id, { ...p, x, y: y + 30 + i * (NODE.h + 14) + p.h / 2 }); });
    lanes.push({ kind: k, y, h }); y += h + 10;
  }
  const edges = L.edges.map(e => { const a = pos.get(e.v)!, b = pos.get(e.w)!; return { ...e, points: [{ x: a.x + a.w / 2, y: a.y }, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, { x: b.x - b.w / 2, y: b.y }] }; });
  return { pos, edges, width: L.width, height: y + 18, lanes };
}
export function edgePath(pts: { x: number; y: number }[]) {
  if (pts.length < 2) return '';
  let d = `M${pts[0].x},${pts[0].y}`;
  if (pts.length === 2) return `${d}L${pts[1].x},${pts[1].y}`;
  d += `L${(pts[0].x + pts[1].x) / 2},${(pts[0].y + pts[1].y) / 2}`;
  for (let i = 1; i < pts.length - 1; i++) d += `Q${pts[i].x},${pts[i].y} ${(pts[i].x + pts[i + 1].x) / 2},${(pts[i].y + pts[i + 1].y) / 2}`;
  return `${d}L${pts[pts.length - 1].x},${pts[pts.length - 1].y}`;
}

// ------------------------------------------------------------------ cost
// 0..1 on a log scale between the smallest and largest positive value (so one 20 s node does not flatten the rest)
export function costScale(values: (number | null | undefined)[]) {
  const v = values.filter((x): x is number => typeof x === 'number' && x > 0);
  if (!v.length) return () => 0;
  const lo = Math.log(Math.min(...v)), hi = Math.log(Math.max(...v)), span = hi - lo || 1;
  return (x: number | null | undefined) => (typeof x === 'number' && x > 0 ? Math.max(0.04, (Math.log(x) - lo) / span) : 0);
}
// the heat a cost paints a node: from the panel's ground to ochre to coral
export function heat(t: number) {
  const a = [31, 39, 37], m = [125, 104, 60], z = [150, 80, 70];
  const u = t < 0.5 ? t * 2 : (t - 0.5) * 2, A = t < 0.5 ? a : m, B = t < 0.5 ? m : z;
  return `rgb(${A.map((c, i) => Math.round(c + (B[i] - c) * u)).join(',')})`;
}

// ------------------------------------------------------------------ search
export function searchNodes(nodes: GNode[], q: string, categories: Record<string, string> = {}) {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  const score = (n: GNode) => { const nm = n.name.toLowerCase(), op = n.op.toLowerCase(); return nm === t ? 100 : nm.startsWith(t) ? 70 : nm.includes(t) ? 50 : op === t ? 40 : op.includes(t) ? 25 : (categories[n.op] ?? '').includes(t) ? 10 : 0; };
  return nodes.map(n => ({ n, s: score(n) })).filter(x => x.s).sort((a, b) => b.s - a.s || a.n.name.localeCompare(b.n.name)).map(x => x.n);
}
