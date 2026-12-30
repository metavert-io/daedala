// fragments' erodedLayer (daedala/solvers/mpm-fragments): what eroded is never taken into a fragment's crack band, and the
// crushed material is grown into dust pieces one layer each, so a page can draw each layer where it was until it went.
// A block of 8 x 8 x 8 cells whose end three cells deep eroded, the outer layer first: without layers the two cells next to
// the fragment join its band and one dust piece is left; with them, three dust pieces, one a layer, and the fragment
// keeps only its own cells.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fragments } from '../../src/solvers/mpm-fragments.js';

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
