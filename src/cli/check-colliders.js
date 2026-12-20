// `daedala check colliders <scene> [node...]`: each machine node's colliders, made as its run makes them (the op cooks up to
// the machine and hands its bodies to the check instead of running), checked by solvers/colliders-check.js: a cube dropped
// on every face of every fixed body's colliders at the machine's own settings and at a coarser step (how deep it went, and
// whether it came to rest on the face or held off it), every body's colliders against what it draws, and bodies that start
// inside each other. Its result says which settings it ran with.
import { join, dirname } from 'node:path';
import { cook } from '../graph/cook.js';
import { limitsFor, nodeMemory } from '../geo/limits.js';
import { DaedalaError, fail } from '../errors.js';
import { inGraphLoad } from '../project/loading.js';
import { getGpu } from '../host/gpu.js';

// opts: { cells: [{ rate, iterations }], prediction (m), cube (m), places, limit (m), hoverTol (m), drawnTol (m) }
// -> { ok, nodes: [{ node, settings, cells, faces, drops, worst, over, hovering, moving, skipped, drawn, born, ok }] }
export async function checkColliders(g, names = [], opts = {}) {
  const targets = names.length ? names : g.toJSON().nodes.filter(n => n.op === 'machine').map(n => n.name);
  if (!targets.length) throw new DaedalaError('not_found', `${g.name} has no machine node to check.`, { hint: '`daedala check colliders` checks the machine op\'s colliders; name a node if the graph has several.' });
  const CC = await import('../solvers/colliders-check.js'), MD = await import('../solvers/machine-drawn.js');
  const drawnTriangles = pc => { const geo = MD.drawnGeometry(pc), P = geo.getAttribute('position').array, I = geo.index ? geo.index.array : null, n = I ? I.length : P.length / 3, T = []; for (let k = 0; k < n; k += 3) { const v = [0, 1, 2].map(j => { const i = I ? I[k + j] : k + j; return [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; }); T.push(v); } geo.dispose?.(); return T; };
  const nodes = [];
  for (const name of targets) {
    const n = g.node(name);
    if (n.op !== 'machine') throw new DaedalaError('usage', `Node '${name}' is a ${n.op}, not a machine: \`daedala check colliders\` checks machines.`);
    // (its inputs cooked as a cook would, from the cache when they are there)
    const values = n.inputs.length ? (await cook(g, { targets: n.inputs })).values : new Map();
    const op = g.ops.get('machine'), limits = limitsFor(undefined, op.limits?.(n.settings)), mem = nodeMemory(limits, `machine '${name}'`);
    let result = null;
    const ctx = {
      node: name, op: 'machine', graph: g, key: '', gpu: getGpu, log: () => {}, report: () => {}, output: () => {}, keepGoing: true, limits,
      fail: (code, message, extra = {}) => fail(code, message, { node: name, op: 'machine', ...extra }),
      outDir: join(g.file ? dirname(g.file) : process.cwd(), 'out'), alloc: mem.alloc, reserve: mem.reserve,
      collidersOnly: (R, spec, s) => {
        const drops = CC.checkMachineColliders(R, spec, opts);
        // (a fractured body's pieces collide as their meshes cut into nearly convex parts, not as drawn pieces: left out)
        // (with collideAsDrawn the colliders are made from the draw pieces; without, a body's shapes are, and those are compared)
        const drawn = CC.checkDrawn({ ...spec, bodies: spec.bodies.filter(b => !b.drawFromPieces) }, { drawnColliders: MD.drawnColliders, drawnPoints: MD.drawnPoints, drawnTriangles }, { tol: opts.drawnTol ?? 1e-4, asDrawn: !!s?.collideAsDrawn });
        const born = CC.checkBorn(spec, { tol: opts.hoverTol ?? 1e-4 });
        result = { node: name, ...drops, drawn, born, ok: !drops.over.length && !drops.hovering.length && !drawn.some(d => !d.exact) && !born.length };
      },
    };
    await inGraphLoad(g, () => op.cook(ctx, n.inputs.map(i => values.get(i)), n.settings));
    if (!result) throw new DaedalaError('bad_machine', `Machine '${name}' made no colliders to check.`);
    nodes.push(result);
  }
  return { ok: nodes.every(r => r.ok), nodes };
}

// the result as text, for the terminal
export function collidersText(r) {
  const mm = x => (x * 1000).toFixed(3);
  const lines = [];
  for (const n of r.nodes) {
    const s = n.settings;
    lines.push(`${n.node}: ${n.ok ? 'ok' : 'findings'}. Settings: ${s.rate} steps a second x ${s.iterations} iterations, lengthUnit ${s.lengthUnit} m, ${s.scale} Rapier units a metre, prediction ${mm(s.prediction)} mm (${s.predictionFrom}); cells ${n.cells.map(c => `${c.rate}x${c.iterations}`).join(', ')}; cube at most ${mm(s.cube)} mm, ${s.seconds} s a drop`);
    lines.push(`  ${n.faces} faces of fixed bodies' colliders, ${n.drops} drops (${n.skipped} skipped, ${n.moving} still moving at the end); deepest ${mm(n.worst.depth)} mm, held off a face at rest at most ${mm(n.worst.hover)} mm`);
    for (const o of n.over.slice(0, 20)) lines.push(`  in ${mm(o.depth)} mm: ${o.body} shape ${o.shape}${o.name ? ` (${o.name})` : ''} face ${o.face.join(',')} at ${o.at.join(',')}, ${o.rate}x${o.iterations}${o.tipped ? ' tipped' : ''}`);
    if (n.over.length > 20) lines.push(`  ... ${n.over.length - 20} more over the limit (--json lists them)`);
    for (const o of n.hovering.slice(0, 20)) lines.push(`  held ${mm(o.gap)} mm off${o.predicted ? ' (on predicted contacts only)' : ''}: ${o.body} shape ${o.shape}${o.name ? ` (${o.name})` : ''} face ${o.face.join(',')} at ${o.at.join(',')}, ${o.rate}x${o.iterations}${o.tipped ? ' tipped' : ''}`);
    if (n.hint) lines.push(`  ${n.hint}`);
    if (n.hovering.length > 20) lines.push(`  ... ${n.hovering.length - 20} more held off (--json lists them)`);
    for (const d of n.drawn.slice(0, 20)) lines.push(`  ${d.body} draw[${d.piece}]${d.name ? ` (${d.name})` : ''} ${d.kind}: drawn outside its colliders ${mm(d.in)} mm, colliders off the drawing ${mm(d.out)} mm${d.exact ? ' (it collides as the exact shape; the drawing is faceted)' : ''}`);
    if (n.drawn.length > 20) lines.push(`  ... ${n.drawn.length - 20} more pieces off their drawing (--json lists them)`);
    for (const b of n.born.slice(0, 20)) lines.push(`  starts inside: ${b.a} ${mm(b.depth)} mm into ${b.b}`);
  }
  return lines.join('\n');
}
