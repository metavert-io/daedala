// glass's look (daedala/nodes/broken-glass): what is chosen to look like photographs of lab glass, held to what those photographs
// show. Float glass is all but clear face-on and green along its edge (its look's absorption keeps Rubin's measured red,
// Solar Energy Materials 12, 1985, and takes more in the blue, as a picture's broad blue band does); a pane in a lab
// carries a faint film of prints and smudges and a little dust, most of it clear glass; laminated glass's interlayer
// bridges each crack from the piece on one side to the piece across it, so it is drawn out as they part; a crack's mirror
// knows where on the pane and how deep in the glass each corner lies (its fracture relief), and takes a page's probe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { GLASS_ABSORPTION, GLASS_LOOK_ABSORPTION, glassSurfaceMap, interlayerBridges, pieceTransforms, placeNodes, crackFaces, crackLines } from '../../src/nodes/broken-glass.js';

test('float glass is clear face-on and green along its edge', () => {
  const T = d => GLASS_LOOK_ABSORPTION.map(a => Math.exp(-a * d));
  // face-on, through 4 mm: green and blue all but untouched, the red a little less
  const face = T(0.004);
  assert.ok(face[1] > 0.97 && face[2] > 0.96 && face[0] > 0.93, `face-on ${face.map(x => x.toFixed(3))}`);
  // along an edge (15 cm of glass): green first, then blue, the red nearly gone
  const edge = T(0.15);
  assert.ok(edge[1] > edge[2] * 1.2 && edge[2] > edge[0] * 2, `edge ${edge.map(x => x.toFixed(3))}`);
  // the red is the measured one; the look takes only more blue than Rubin's 450 nm value
  assert.equal(GLASS_LOOK_ABSORPTION[0], GLASS_ABSORPTION[0]);
  assert.ok(GLASS_LOOK_ABSORPTION[2] > GLASS_ABSORPTION[2]);
});

test('a lab pane carries a faint film of prints and smudges and a little dust, most of it clear', () => {
  const S = glassSurfaceMap(THREE, { size: 1024, extent: 0.6, seed: 7 });
  const A = S.texture.image.data, n = A.length / 2;
  let filmed = 0, oil = 0, specks = 0;
  for (let i = 0; i < n; i++) { if (A[i * 2] > 5) filmed++; oil += A[i * 2] / 255; if (A[i * 2 + 1] > 0) specks++; }
  assert.ok(filmed / n > 0.01 && filmed / n < 0.4, `filmed share ${(filmed / n).toFixed(3)}`);
  assert.ok(oil / n < 0.08, `mean film ${(oil / n).toFixed(4)}`);
  assert.ok(specks > 200 && specks < n * 0.01, `dust texels ${specks}`);
  // (mipmapped to one texel, so a pane far off reads the average)
  assert.equal(S.texture.mipmaps.length, 11);
  // the same map for the same seed (made once, shared); another seed, another pane
  assert.equal(glassSurfaceMap(THREE, { size: 1024, extent: 0.6, seed: 7 }), S);
  const B = glassSurfaceMap(THREE, { size: 1024, extent: 0.6, seed: 8 }).texture.image.data;
  let diff = 0; for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) diff++;
  assert.ok(diff > A.length * 0.01);
});

test('a page\'s own mesh rides on the pieces: placeNodes gives the nodes that place the pieces themselves', () => {
  // (a bottle's cracks drawn on its wall, each half on the piece on its side: placed by the same transforms)
  const P = placeNodes(pieceTransforms(THREE, 4));
  for (const k of ['position', 'nW', 'normalView', 'q', 'scale']) assert.ok(P[k]?.isNode, `${k} is a node`);
  const m = new THREE.MeshBasicNodeMaterial(); m.positionNode = P.position;
  assert.equal(m.positionNode, P.position);
});

test('the interlayer bridges each crack from the piece on one side to the piece across it', () => {
  // two pieces of the front ply meeting along u = 0, cracked there
  const sq = (u0, u1) => [u0, -0.01, u1, -0.01, u1, 0.01, u0, 0.01];
  const c = [[-0.005, 0], [0.005, 0]], at = (P, k) => P.map((x, j) => x - c[k][j % 2]);
  const pieces = [{ front: at(sq(-0.01, 0), 0), c: c[0], ply: 0 }, { front: at(sq(0, 0.01), 1), c: c[1], ply: 0 }];
  const lines = [{ pts: [0, -0.008, 0, 0, 0, 0, 0, 0.008, 0], ply: 0 }];
  const debond = 0.0006, mesh = interlayerBridges(THREE, lines, pieces, { transforms: pieceTransforms(THREE, 2), debond });
  const g = mesh.geometry, P = g.getAttribute('position'), id = g.getAttribute('pid'), idB = g.getAttribute('pidB'), LB = g.getAttribute('locB');
  assert.equal(P.count, 12);   // two segments, a strip of two triangles each
  for (let i = 0; i < P.count; i++) {
    const a = id.getX(i), b = idB.getX(i);
    assert.notEqual(a, b);
    // at rest a corner and its partner across the crack lie 2 debond apart, on the sheet between the plies
    const pa = [P.getX(i) + c[a][0], P.getY(i) + c[a][1]], pb = [LB.getX(i) + c[b][0], LB.getY(i) + c[b][1]];
    assert.ok(Math.abs(Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) - 2 * debond) < 1e-9);
    assert.ok(P.getZ(i) > 0.0015 && P.getZ(i) < 0.002);
  }
  // the drawn-out sheet bows across the crack: its normal turns toward each piece's side by the bow, so a crack's
  // whitening is lit by the way it runs to the light (the crack runs along v here: across it is u)
  const N = g.getAttribute('normal');
  for (let i = 0; i < N.count; i++) {
    const side = Math.sign(P.getX(i) + c[id.getX(i)][0]);
    assert.ok(Math.abs(Math.hypot(N.getX(i), N.getY(i), N.getZ(i)) - 1) < 1e-6);
    assert.ok(Math.abs(Math.abs(N.getX(i)) - Math.sin(1)) < 1e-6 && Math.sign(N.getX(i)) === side, `normal ${N.getX(i)} on the ${side} side`);
    assert.ok(Math.abs(N.getZ(i) - Math.cos(1)) < 1e-6 && Math.abs(N.getY(i)) < 1e-9);
  }
});

test("a crack's mirror carries the fracture's relief and can be moved onto another environment", () => {
  const frame = { origin: [0, 1, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] }, h = 0.004;
  const lines = [{ pts: [0, 0, 0, 0.01, 0.002, 1e-6, 0.02, 0.003, 2e-6], release: 1 }];
  // (a stand-in for a page's prefiltered environment: what matters is only that it is one)
  const pmrem = () => Object.assign(new THREE.Texture(), { isPMREMTexture: true });
  const faces = crackFaces(THREE, lines, { frame, thickness: h, time: uniform(0), env: pmrem(), origin: [0, 0] });
  // each corner where it lies on the pane and how deep in the glass: the struck face's at -h/2, the back's at +h/2
  const cp = faces.geometry.getAttribute('cp');
  assert.equal(cp.count, 12);
  for (let i = 0; i < cp.count; i++) assert.ok(Math.abs(Math.abs(cp.getZ(i)) - h / 2) < 1e-9);
  assert.ok(Math.abs(cp.getX(3)) < 1e-9 && Math.abs(cp.getY(1) - 0.002) < 1e-9);
  // a probe's environment in place of the one it was made with; not without one
  assert.equal(faces.setEnvironment(pmrem(), 1), true);
  assert.equal(faces.setEnvironment(new THREE.Texture(), 1), false);
  const bare = crackFaces(THREE, lines, { frame, thickness: h, time: uniform(0) });
  assert.equal(bare.setEnvironment(pmrem(), 1), false);
  const hair = crackLines(THREE, lines, { frame, thickness: h, time: uniform(0), env: pmrem() });
  assert.equal(hair.setEnvironment(pmrem(), 2), true);
});

test('a crack that rides on a piece has its normal in the piece\'s own frame, as its corners are', () => {
  const frame = { origin: [0, 1, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] }, lines = [{ pts: [0, 0, 0, 0, 0.1, 1e-5], kind: 'radial' }], time = THREE.TSL.uniform(0);
  const free = crackFaces(THREE, lines, { frame, thickness: 0.004, time }), T = pieceTransforms(THREE, 1);
  const rides = crackFaces(THREE, lines, { frame, thickness: 0.004, time, attach: { transforms: T, pieceOf: () => ({ pid: 0, c: [0, 0] }) } });
  const n = m => Array.from(m.geometry.getAttribute('normal').array.slice(0, 3), x => x + 0);
  assert.deepEqual(n(free), [0, 0, 1], 'against the pane\'s U, in the world');
  assert.deepEqual(n(rides), [-1, 0, 0], 'across the crack, in the pane\'s own axes');
  assert.ok(rides.geometry.getAttribute('position').array.slice(0, 3).every((x, i) => Math.abs(x - [0, 0, -0.002][i]) < 1e-9));
});
