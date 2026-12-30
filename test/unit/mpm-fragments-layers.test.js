// fragments' erodedLayer (daedala/solvers/mpm-fragments): what eroded is never taken into a fragment's crack band, and the
// crushed material is grown into dust pieces one layer each, so a page can draw each layer where it was until it went.
// A block of 8 x 8 x 8 cells whose end three cells deep eroded, the outer layer first: without layers the two cells next to
// the fragment join its band and one dust piece is left; with them, three dust pieces, one a layer, and the fragment
// keeps only its own cells. And its `apart`: crushed material that has been thrown out is grit, not a skin between its grains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fragments, polar } from '../../src/solvers/mpm-fragments.js';

const N = 8, n = N * N * N, rest = new Float32Array(n * 3), damage = new Float32Array(n), gone = new Uint8Array(n), layer = new Int32Array(n).fill(-1);
for (let c = 0, i = 0; c < N; c++) for (let b = 0; b < N; b++) for (let a = 0; a < N; a++, i++) {
  rest.set([a + 0.5, b + 0.5, c + 0.5], i * 3);
  if (a < 3) { damage[i] = 1; gone[i] = 1; layer[i] = a; }
}
const lattice = { min: [0, 0, 0], spacing: 1, n: [N, N, N] }, slab = N * N;

test('without erodedLayer the eroded cells beside a fragment join its band', () => {
  const F = fragments({ rest, lattice, damage, gone, dustPieces: true, mesh: false, minCells: 1 });
  assert.equal(F.solidCount, 1);
  assert.equal(F.pieces[0].cells, 5 * slab + 2 * slab);
  assert.equal(F.pieces.length - F.solidCount, 1);
  assert.equal(F.pieces[1].cells, slab);
});

test('with erodedLayer nothing eroded is in a fragment, and each dust piece is one layer', () => {
  const F = fragments({ rest, lattice, damage, gone, dustPieces: true, erodedLayer: layer, mesh: false, minCells: 1 });
  assert.equal(F.solidCount, 1);
  assert.equal(F.pieces[0].cells, 5 * slab);
  for (const i of F.pieces[0].particles) assert.equal(gone[i], 0);
  const dust = F.pieces.slice(F.solidCount);
  assert.equal(dust.length, 3);
  for (const p of dust) {
    assert.ok(p.dust);
    assert.equal(p.cells, slab);
    assert.equal(new Set(Array.from(p.particles, i => layer[i])).size, 1);
  }
});

test('with apart, crushed material that has flown off is grit, and stays grit', () => {
  // (the outer two layers spread to four times their size across the block; the third, crushed too, still sits on it)
  const cur = Float32Array.from(rest), crushed = Uint8Array.from(damage);
  for (let i = 0; i < n; i++) if (rest[i * 3] < 2) { cur[i * 3] -= 4; cur[i * 3 + 1] = 4 + (rest[i * 3 + 1] - 4) * 4; cur[i * 3 + 2] = 4 + (rest[i * 3 + 2] - 4) * 4; }
  const longest = F => { const m = F.mesh, s = m.skin, w = m.weight, X = v => [0, 1, 2].map(e => { let x = 0; for (let j = 0; j < 4; j++) x += w[v * 4 + j] * (cur[s[v * 4 + j] * 3 + e] + m.position[v * 3 + e] - rest[s[v * 4 + j] * 3 + e]); return x; });
    let l = 0; for (let t = 0; t < m.index.length; t += 3) for (let k = 0; k < 3; k++) { const p = X(m.index[t + k]), q = X(m.index[t + (k + 1) % 3]); l = Math.max(l, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])); } return l; };
  const o = { rest, lattice, damage, current: cur, dustPieces: true, minCells: 1, band: 0, decimate: 1 };
  const all = fragments(o), F = fragments({ ...o, apart: 2.5 });
  assert.equal(all.loose, undefined);
  assert.ok(longest(all) > 3.5, `without it the skin stretches: ${longest(all)}`);
  assert.ok(longest(F) < 2.5, `with it nothing is stretched: ${longest(F)}`);
  for (let i = 0; i < n; i++) assert.equal(F.label[i] === -2, crushed[i] === 1 && rest[i * 3] < 2, `particle ${i}: ${F.label[i]}`);
  // back together, they stay away
  assert.equal(fragments({ ...o, current: rest, apart: 2.5, loose: F.loose }).grit.length, 2 * slab);
});

test('the rotation nearest a matrix is a rotation, of a flat piece and of a small one too', () => {
  const turn = (ax, a) => { const l = Math.hypot(...ax), [x, y, z] = ax.map(q => q / l), c = Math.cos(a), s = Math.sin(a), t = 1 - c; return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]; };
  // a shard one cell thick in the xz plane, a few mm across, turned: 48 particles 1.5 mm apart
  const X = []; for (let i = 0; i < 8; i++) for (let k = 0; k < 6; k++) X.push([(i - 3.5) * 0.0015, 0, (k - 2.5) * 0.0015]);
  for (const [ax, a] of [[[0, 0, 1], 3.1], [[1, 0, 0], Math.PI], [[1, 2, 3], 2], [[0, 1, 0], 0.3], [[1, 1, 0], 0]]) {
    const R = turn(ax, a), A = new Array(9).fill(0);
    for (const p of X) { const x = [0, 1, 2].map(i => R[i * 3] * p[0] + R[i * 3 + 1] * p[1] + R[i * 3 + 2] * p[2]); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i * 3 + j] += x[i] * p[j]; }
    const Q = polar(A);
    for (let i = 0; i < 9; i++) assert.ok(Math.abs(Q[i] - R[i]) < 1e-9, `turned ${a} about ${ax}: ${Array.from(Q)} for ${R}`);
  }
  // a mirror image has none of its own: the nearest rotation, not the reflection
  const M = polar([1, 0, 0, 0, 1, 0, 0, 0, -0.5]), det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  assert.ok(Math.abs(det - 1) < 1e-12, `determinant ${det}`);
});
