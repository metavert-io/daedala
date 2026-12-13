// Bake the growth example for its page: cook the scenes (the figure, the veins, the spores and blossoms, the plinth and the
// blossom model) and write web/public/data/ as raw little-endian arrays, one .bin each, described in meta.json: vein_*,
// host_*, blossom_*, spore_*, and the set as arrays too (plinth_*, flower_*) instead of a glTF file.
//
//   node bake.mjs            (or `daedala bake` in this folder; the console runs it on first view)
//
// Params (daedala.params.json, `daedala params set tips=5000`): tips, roots, seed (scenes/growth.ts).
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook, triangulate, recordOutput } from 'daedala';
import { buildSeeds, buildVeins, buildBloom } from './scenes/growth.ts';
import { buildPlinth, buildBlossom } from './scenes/set.ts';

const DATA = new URL('./web/public/data/', import.meta.url).pathname;
const SCENE = new URL('./scenes/growth.ts', import.meta.url).pathname;   // the cache is the project's (.daedala/ here)
const T0 = performance.now(), secs = t => ((performance.now() - t) / 1000).toFixed(1);

// cook a graph made of the scenes' stages; returns its values and the graph (for output provenance)
async function cooked(name, build) {
  let outs = [];
  const G = graph(name, g => { outs = build(g); g.output(...outs); });
  G.file = SCENE;
  const t0 = performance.now();
  const { values } = await cook(G, { log: m => process.env.VERBOSE && console.log(m) });
  console.log(`  cooked ${name} in ${secs(t0)} s`);
  return { values, G };
}

// ---------------------------------------------------------------- encoders (u16 over a range, n16 unit vectors)
const u16 = (a, hi) => Uint16Array.from(a, v => Math.max(0, Math.min(65535, Math.round(v / hi * 65535))));
const n16 = (v) => { const m = v.length / 3, o = new Int16Array(m * 3); for (let i = 0; i < m; i++) { const l = Math.hypot(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]) || 1; for (let c = 0; c < 3; c++) o[i * 3 + c] = Math.max(-32767, Math.min(32767, Math.round(v[i * 3 + c] / l * 32767))); } return o; };
const max = a => { let m = -Infinity; for (const v of a) if (v > m) m = v; return m; };
const percentile = (a, p) => { const s = Float32Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
// triangles as point numbers: 16-bit when the mesh has fewer than 65,536 points
const trianglesOf = geo => { const { tri } = triangulate(geo), T = geo.pointCount < 65536 ? Uint16Array : Uint32Array; return T.from(tri, k => geo.vertPoint[k]); };

const files = {};
function put(name, arr, from) {
  const file = join(DATA, name);
  writeFileSync(file, new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
  recordOutput(file, from);
  files[name] = { dtype: arr.constructor.name.replace('Array', '').toLowerCase(), count: arr.length, bytes: arr.byteLength };
}

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });

// ---------------------------------------------------------------- the growth: veins, spores, blossoms, the surface
const { values: v, G } = await cooked('bake-growth', g => {
  const veins = buildVeins(g), { blossoms, spores, surface } = buildBloom(g);
  return [veins, blossoms, spores, surface];
});
const { tips, roots, seed } = (() => { const p = Object.fromEntries([...G.params].map(([k, x]) => [k, x.value])); return { tips: p.tips, roots: p.roots, seed: p.seed }; })();
const veins = v.get('veins'), surface = v.get('surface'), blossoms = v.get('blossoms'), spores = v.get('spores_kept');
const from = nodes => ({ graph: G, nodes });

// veins: points (on the surface, with the surface's normal), when each is born, how wide, its branch order; the branch curves
const vBirth = veins.points.data('birth'), vWidth = veins.points.data('width');
const T = max(vBirth), WMAX = max(vWidth);
put('vein_pos.bin', Float32Array.from(veins.P), from(['veins']));
put('vein_nrm.bin', n16(veins.points.data('N')), from(['veins']));
put('vein_birth.bin', u16(vBirth, T), from(['veins']));
put('vein_width.bin', u16(vWidth, WMAX), from(['veins']));
put('vein_depth.bin', Uint8Array.from(veins.points.data('depth'), d => Math.min(255, d)), from(['veins']));
{
  const nC = veins.primCount, count = new Uint16Array(nC), cdepth = new Uint8Array(nC), pd = veins.prims.data('depth');
  for (let p = 0; p < nC; p++) { count[p] = veins.primStart[p + 1] - veins.primStart[p]; cdepth[p] = Math.min(255, pd[p]); }
  put('vein_curve_idx.bin', Uint32Array.from(veins.vertPoint.subarray(0, veins.primStart[nC])), from(['veins']));
  put('vein_curve_count.bin', count, from(['veins']));
  put('vein_curve_depth.bin', cdepth, from(['veins']));
}

// the host: its mesh, when the growth reaches each point (arrival), how far the nearest vein is, how much sky it sees
const arrival = surface.points.data('arrival'), ARR = percentile(arrival, 0.999), VD = 0.25;
put('host_pos.bin', Float32Array.from(surface.P), from(['surface']));
put('host_nrm.bin', n16(surface.points.data('N')), from(['surface']));
put('host_idx.bin', trianglesOf(surface), from(['surface']));
put('host_arrival.bin', u16(arrival, ARR), from(['surface_arrival']));
put('host_veindist.bin', u16(surface.points.data('veindist'), VD), from(['surface_arrival']));
put('host_ao.bin', Uint8Array.from(surface.points.data('ao'), a => Math.round(Math.max(0, Math.min(1, a)) * 255)), from(['surface']));

// blossoms (at the vein ends) and spores (beside the veins): where, which way out, when, a random number, a size
for (const [name, geo, node] of [['blossom', blossoms, 'blossoms'], ['spore', spores, 'spores_kept']]) {
  put(`${name}_pos.bin`, Float32Array.from(geo.P), from([node]));
  put(`${name}_nrm.bin`, n16(geo.points.data('N')), from([node]));
  put(`${name}_birth.bin`, u16(geo.points.data('birth'), ARR), from([node]));
  put(`${name}_rand.bin`, u16(geo.points.data('rnd'), 1), from([node]));
  put(`${name}_size.bin`, u16(geo.points.data('size'), 1), from([node]));
}

// ---------------------------------------------------------------- the set: the plinth and the blossom model
const { values: s, G: GS } = await cooked('bake-set', g => [buildPlinth(g), buildBlossom(g)]);
const plinth = s.get('plinth'), flower = s.get('blossom'), fromSet = nodes => ({ graph: GS, nodes });
put('plinth_pos.bin', Float32Array.from(plinth.P), fromSet(['plinth']));
put('plinth_nrm.bin', n16(plinth.points.data('N')), fromSet(['plinth']));
put('plinth_idx.bin', trianglesOf(plinth), fromSet(['plinth']));
put('flower_pos.bin', Float32Array.from(flower.P), fromSet(['blossom']));
put('flower_nrm.bin', n16(flower.points.data('N')), fromSet(['blossom']));
put('flower_part.bin', Uint8Array.from(flower.points.data('part')), fromSet(['blossom']));
put('flower_shade.bin', Uint8Array.from(flower.points.data('shade'), x => Math.round(Math.max(0, Math.min(1, x)) * 255)), fromSet(['blossom']));
put('flower_idx.bin', trianglesOf(flower), fromSet(['blossom']));

// ---------------------------------------------------------------- meta.json: counts, scales, files, the byte total
const P = surface.P, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[i + c]); hi[c] = Math.max(hi[c], P[i + c]); }
const bytes = Object.values(files).reduce((a, f) => a + f.bytes, 0);
const meta = {
  made: 'Daedala (examples/growth: scenes/host.ts, growth.ts, set.ts)',
  params: { tips, roots, seed },
  counts: {
    tips: veins.detail.shortestpath.ends, veinPoints: veins.pointCount, veinCurves: veins.primCount, roots: veins.detail.shortestpath.starts,
    hostPoints: surface.pointCount, hostTris: files['host_idx.bin'].count / 3, blossoms: blossoms.pointCount, spores: spores.pointCount,
  },
  scale: { birthMax: T, arrivalMax: ARR, widthMax: WMAX, veinDistMax: VD },
  spread: surface.detail.arrival.spread,   // arrival = the nearest vein's birth + spread * the distance to it
  bbox: { min: lo, max: hi },
  hasAO: true,
  plinth: { top: max(Array.from({ length: plinth.pointCount }, (_, i) => plinth.P[i * 3 + 1])) },
  files,
  bytes,
};
writeFileSync(join(DATA, 'meta.json'), JSON.stringify(meta, null, 1));
recordOutput(join(DATA, 'meta.json'), [G, GS]);
console.log(`growth: ${meta.counts.tips} tips to ${meta.counts.roots} roots, ${meta.counts.veinCurves} branches (${meta.counts.veinPoints} points), ${meta.counts.spores} spores, ${meta.counts.blossoms} blossoms; host ${meta.counts.hostPoints} points`);
console.log(`wrote ${Object.keys(files).length + 1} files, ${(bytes / 1e6).toFixed(2)} MB, in ${secs(T0)} s`);
