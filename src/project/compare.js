// Two versions of a graph compared (`daedala history <graph> --diff <a> [--to <b>]`, the console's "compare two runs"):
// the nodes added and removed, each changed node with why its key changed and its settings before and after, and the cook
// times of both versions' runs from the log. b defaults to the latest version.

import { DaedalaError } from '../errors.js';
import { readSnapshot, diffNodes } from './snapshots.js';
import { readLog } from './log.js';

function times(state, graph, run) {
  const m = new Map();
  if (!run) return m;
  for (const e of readLog(state, { run, graph, type: 'node' })) if (!e.cached) m.set(e.node, e.ms);
  return m;
}

export function compareVersions(state, graph, a, b) {
  const va = readSnapshot(state, graph, a), vb = readSnapshot(state, graph, b ?? undefined);
  if (!va || !vb) throw new DaedalaError('no_snapshot', `No version ${!va ? a : b} of graph '${graph}' in ${state}.`, { hint: `\`daedala history ${graph}\` lists its versions; the last 10 are kept in full.` });
  const d = diffNodes(va, vb), A = new Map(va.nodes.map(n => [n.name, n])), B = new Map(vb.nodes.map(n => [n.name, n]));
  const ta = times(state, graph, va.run), tb = times(state, graph, vb.run);
  const changed = d.changed.map(c => {
    const sa = A.get(c.node)?.settings ?? {}, sb = B.get(c.node)?.settings ?? {};
    const settings = c.settings?.map(name => ({ name, was: sa[name] ?? null, now: sb[name] ?? null }));
    return { ...c, ...(settings ? { settings } : {}), ms: { was: ta.get(c.node) ?? null, now: tb.get(c.node) ?? null } };
  });
  const sum = m => (m.size ? +[...m.values()].reduce((x, y) => x + y, 0).toFixed(1) : null);
  return {
    graph, a: { hash: va.hash, ts: va.ts, run: va.run ?? null, source: va.source ?? null, nodes: va.nodes.length }, b: { hash: vb.hash, ts: vb.ts, run: vb.run ?? null, source: vb.source ?? null, nodes: vb.nodes.length },
    added: d.added, removed: d.removed, changed, time: ta.size || tb.size ? { was: sum(ta), now: sum(tb) } : null,
  };
}

