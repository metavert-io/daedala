// rockface: a steep face of a height field as a mesh from a signed-distance field (bedding, joints, roughness), extracted by
// surface nets: it follows the ground where the ground is gentle and at the box's sides, stands out and cuts in on the
// face (within the sink), has roofs where beds jut at their bottoms, and is wound outward.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';
import { rockDisplacement } from '../../src/ops/rockface.js';

const scene = (s = {}) => graph('rface', g => {
  // a face of about 63 deg rising south between two gentle benches
  const ground = g.heightfield('ground', { size: [160, 200], dx: 2, layers: { height: '100 + 120 / (1 + exp(-z / 15))' } });
  g.output(g.rockface('face', ground, { box: [[-60, 90, -70], [60, 230, 70]], dx: 1, margin: 12, ...s }));
});

test('the face stands on the ground: near it where gentle and at the sides, displaced within the sink on the face, wound outward', async () => {
  const out = (await cook(scene(), { cacheDir: tempDir() })).values.get('face'), d = out.detail.rockface, P = out.P, N = out.points.data('N'), steep = out.points.data('steep');
  assert.ok(d.triangles > 5000, `${d.triangles} triangles`);
  assert.ok(d.maxIn <= 3 + 1e-6 && d.maxOut > 0.5 && d.maxIn > 0.5, `out ${d.maxOut}, in ${d.maxIn}`);
  const ground = z => 100 + 120 / (1 + Math.exp(-z / 15));
  let far = 0, flat = 0, up = 0;
  for (let q = 0; q < out.pointCount; q++) {
    const x = P[q * 3], y = P[q * 3 + 1], z = P[q * 3 + 2], dist = Math.abs(y - ground(z));
    if (steep[q] < 0.01) { flat++; if (dist > 0.75) far++; }
    // outward: the normal has the ground's side (up and toward -z on this face, which rises to +z)
    if (N[q * 3 + 1] - 0.5 * N[q * 3 + 2] > 0) up++;
  }
  assert.ok(flat > 100 && far / flat < 0.01, `${far} of ${flat} undisplaced points off the ground by more than 0.75 m`);
  assert.ok(up / out.pointCount > 0.97, `${up} of ${out.pointCount} normals face out of the rock`);
  assert.ok(out.fields.get('terrain').layer('faceSink').some(v => v > 0), 'the ground under the face is to be sunk');
});

test('beds that jut at their bottoms make roofs: some of the face looks down', async () => {
  const out = (await cook(scene({ strata: { dip: 5, dipDir: 90, spacing: 6, ledge: 2.5, open: 0.9, roofs: 0.8 } }), { cacheDir: tempDir() })).values.get('face');
  assert.ok(out.detail.rockface.overhangArea > 5, `overhangs: ${out.detail.rockface.overhangArea.toFixed(1)} m^2`);
  const ov = out.points.data('overhang'); assert.ok(ov.filter(v => v > 0.5).length > 20, `${ov.filter(v => v > 0.5).length} points under roofs`);
});

test('strata: thick and thin beds when varied, alike when not; faults shift the beds block by block', () => {
  const base = { seed: 4, joints: [], rough: 0, roughScale: 5 }, strata = vary => ({ dip: 0, dipDir: 0, spacing: 7, ledge: 1, open: 0, roofs: 0, vary, packet: 6 });
  // the beds' thicknesses up a vertical line: where the phase up the bed wraps
  const beds = vary => { const f = rockDisplacement({ ...base, strata: strata(vary) }), out = []; let last = null, prev = f(13, -300, 17)[3]; for (let y = -300; y < 900; y += 0.05) { const ph = f(13, y, 17)[3]; if (ph < prev - 0.5) { if (last !== null) out.push(y - last); last = y; } prev = ph; } return out; };
  const stats = a => { const m = a.reduce((t, v) => t + v, 0) / a.length; return { cv: Math.sqrt(a.reduce((t, v) => t + (v - m) ** 2, 0) / a.length) / m, ratio: Math.max(...a) / Math.min(...a) }; };
  const even = stats(beds(0)), varied = stats(beds(0.75));
  assert.ok(varied.cv > 2 * even.cv && varied.ratio > 4, `varied beds: spread ${varied.cv.toFixed(2)}, thickest / thinnest ${varied.ratio.toFixed(1)}; even: ${even.cv.toFixed(2)}`);
  // across faults (planes across z), the beds jump at each; without them the phase changes smoothly along a level line
  const jumps = faults => { const f = rockDisplacement({ ...base, strata: strata(0), faults }); let n = 0, prev = f(0, 50, 0)[3]; for (let z = 0.5; z < 300; z += 0.5) { const ph = f(0, 50, z)[3], dd = Math.abs(ph - prev); if (Math.min(dd, 1 - dd) > 0.1) n++; prev = ph; } return n; };
  const none = jumps([]), some = jumps([{ strike: 0, dip: 90, spacing: 50, throw: 6, open: 0 }]);
  assert.ok(none === 0 && some >= 2, `jumps along 300 m: ${none} without faults, ${some} across six`);
});

test('smoothing takes out the steps surface nets leave: neighbouring triangles turn less from each other', async () => {
  // the mean angle between triangles that share an edge, over the face, without smoothing and with the default two passes
  const jag = async smooth => {
    const out = (await cook(scene({ smooth }), { cacheDir: tempDir() })).values.get('face'), P = out.P, nT = out.primCount, nrm = [], edges = new Map();
    for (let t = 0; t < nT; t++) {
      const v = [0, 1, 2].map(k => out.vertPoint[out.primStart[t] + k]), [a, b, c] = v.map(q => [P[q * 3], P[q * 3 + 1], P[q * 3 + 2]]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
      nrm.push(n.map(x => x / l));
      for (let k = 0; k < 3; k++) { const p0 = v[k], p1 = v[(k + 1) % 3], key = p0 < p1 ? `${p0},${p1}` : `${p1},${p0}`; (edges.get(key) ?? edges.set(key, []).get(key)).push(t); }
    }
    let s2 = 0, n = 0;
    for (const ts of edges.values()) if (ts.length === 2) { const [p, q] = ts.map(t => nrm[t]); s2 += Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))); n++; }
    return s2 / n * 180 / Math.PI;
  };
  const raw = await jag(0), smoothed = await jag(2);
  assert.ok(smoothed < 0.85 * raw, `mean turn between neighbours: ${smoothed.toFixed(2)} deg smoothed, ${raw.toFixed(2)} deg raw`);
});

test('a mask turns the relief off: where the ice is, the face is the ground and nothing is sunk', async () => {
  // the same face, its western half under ice
  const g = graph('rmask', gg => {
    const ground = gg.heightfield('ground', { size: [160, 200], dx: 2, layers: { height: '100 + 120 / (1 + exp(-z / 15))', ice: '20 / (1 + exp(x * 2))' } });
    gg.output(gg.rockface('face', ground, { box: [[-60, 90, -70], [60, 230, 70]], dx: 1, margin: 12, mask: 'ice', maskAbove: 1 }));
  });
  const out = (await cook(g, { cacheDir: tempDir() })).values.get('face'), P = out.P, steep = out.points.data('steep'), sink = out.fields.get('terrain').layer('faceSink');
  let west = 0, westOn = 0, east = 0, eastOn = 0;
  for (let q = 0; q < out.pointCount; q++) { const x = P[q * 3]; if (x < -6) { west++; if (steep[q] > 0.01) westOn++; } else if (x > 6) { east++; if (steep[q] > 0.5) eastOn++; } }
  assert.ok(west > 100 && westOn === 0, `${westOn} of ${west} points under the ice have relief`);
  assert.ok(eastOn > 100, `${eastOn} of ${east} points on the bare rock have it`);
  const f = out.fields.get('terrain'), [nx] = f.dims; let sunkWest = 0; for (let c = 0; c < sink.length; c++) { const x = f.origin[0] + ((c % nx) + 0.5) * f.dx; if (x < -6 && sink[c] > 0) sunkWest++; }
  assert.equal(sunkWest, 0, 'nothing sunk under the ice');
});
