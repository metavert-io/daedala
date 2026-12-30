// The look of characters close up, on the CPU: coordinates on a hand's skin (character/skinmap), a garment's designed
// seams (character/tailor), a cap and a hat built to a head (character/headwear), strand cards and a ponytail
// (character/hair). Each against a known shape: a hand of cylinders, a leg of a cylinder, a head of an ellipsoid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handCoords, HAND_OFF } from '../../src/character/skinmap.js';
import { lineAlong, lineAround, lineThrough, seamField, seamMap, smoothLine } from '../../src/character/tailor.js';
import { headBand, capMesh, hatMesh } from '../../src/character/headwear.js';
import { strandAtlas, hairCards, ponytail, mulberry, turnCards } from '../../src/character/hair.js';

// a left hand: the wrist at the origin, the fingers along +z, the knuckles along +x (index at x 0.0 .. little finger at
// 0.06), the back up (+y); the thumb on the -x side, its tip below the knuckles' plane (the palm's side)
function handSkeleton() {
  const bones = [{ name: 'wrist.L', head: [0.03, 0, 0], tail: [0.03, 0, 0.03] }];
  const xs = [-0.025, 0.0, 0.02, 0.04, 0.058];
  for (let k = 1; k <= 5; k++) {
    const x = xs[k - 1], z0 = k === 1 ? 0.02 : 0.09, L = k === 1 ? [0.04, 0.035, 0.03] : [0.045, 0.028, 0.022];
    let z = z0, y = 0;
    for (let j = 1; j <= 3; j++) {
      const y1 = k === 1 ? y - 0.008 : y;
      bones.push({ name: `finger${k}-${j}.L`, head: [x, y, z], tail: [x, y1, z + L[j - 1]] }); z += L[j - 1]; y = y1;
    }
  }
  return bones;
}
// skin round each finger (cylinders of radius 9 mm) and over the hand (a slab), with outward normals
function handSkin(bones) {
  const P = [], N = [];
  for (let k = 2; k <= 5; k++) for (let j = 1; j <= 3; j++) {
    const b = bones.find(x => x.name === `finger${k}-${j}.L`);
    for (let s = 0; s < 6; s++) for (let a = 0; a < 16; a++) {
      const t = s / 6, th = a / 16 * Math.PI * 2, c = b.head.map((h, i) => h + (b.tail[i] - h) * t);
      P.push(c[0] + 0.009 * Math.sin(th), c[1] + 0.009 * Math.cos(th), c[2]); N.push(Math.sin(th), Math.cos(th), 0);
    }
  }
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) for (const s of [1, -1]) { P.push(-0.01 + 0.075 * i / 10, 0.012 * s, 0.01 + 0.075 * j / 10); N.push(0, s, 0); }
  P.push(0.03, 0.02, -0.2); N.push(0, 1, 0);           // the forearm, far up the arm
  return { positions: Float32Array.from(P), normals: Float32Array.from(N) };
}

test('hand coordinates: joints along each finger, the back and the palm, the hand itself, off the hand', () => {
  const bones = handSkeleton(), { positions, normals } = handSkin(bones), H = handCoords(bones, positions, normals);
  const at = (p) => { let best = 0, bd = Infinity; for (let i = 0; i < positions.length / 3; i++) { const d = Math.hypot(positions[i * 3] - p[0], positions[i * 3 + 1] - p[1], positions[i * 3 + 2] - p[2]); if (d < bd) { bd = d; best = i; } } return Array.from(H.slice(best * 4, best * 4 + 4)); };
  // (the index finger's last joint, on its back: along 2..3, the back, finger 2)
  const tipBack = at([0.0, 0.009, 0.09 + 0.045 + 0.028 + 0.015]);
  assert.equal(tipBack[3], 2); assert.ok(tipBack[0] > 2.4 && tipBack[0] < 3.05, `along ${tipBack[0]}`); assert.ok(tipBack[2] > 0.9, `dorsal ${tipBack[2]}`);
  const tipPalm = at([0.0, -0.009, 0.09 + 0.045 + 0.028 + 0.015]);
  assert.ok(tipPalm[2] < -0.9, 'the palm side of a finger');
  // (a finger's middle joint is at along 1; across + toward the little finger)
  const pip = at([0.02, 0.009, 0.09 + 0.045]);
  assert.equal(pip[3], 3); assert.ok(Math.abs(pip[0] - 1) < 0.15);
  const side = at([0.02 + 0.009, 0, 0.09 + 0.06]);
  assert.ok(side[1] > 0.8, `across ${side[1]}`);
  // (the hand itself: finger 0, along between the wrist and the knuckles; its back and its palm)
  const back = at([0.03, 0.012, 0.05]), palm = at([0.03, -0.012, 0.05]);
  assert.equal(back[3], 0); assert.ok(back[0] > -1 && back[0] < 0); assert.ok(back[2] > 0.9 && palm[2] < -0.9);
  assert.ok(back[1] > 0.3 && back[1] < 0.8, `across the hand ${back[1]}`);
  // (off the hand)
  assert.equal(at([0.03, 0.02, -0.2])[0], HAND_OFF);
  // (a skeleton without hands leaves everything off)
  assert.ok(handCoords([], positions, normals).every((v, i) => i % 4 !== 0 || v === HAND_OFF));
});

// a leg: a cylinder of radius 7 cm round x = 0.1 from y 0.1 to 0.9, its normals outward
function legMesh() {
  const P = [], N = [];
  for (let i = 0; i < 60; i++) for (let j = 0; j < 48; j++) { const y = 0.1 + i / 59 * 0.8, b = j / 48 * Math.PI * 2; P.push(0.1 + 0.07 * Math.cos(b), y, 0.07 * Math.sin(b)); N.push(Math.cos(b), 0, Math.sin(b)); }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N) };
}

test('designed seams: lines on the surface, signed distances, how far along, rows only where given', () => {
  const { positions, normals } = legMesh();
  const outer = lineAlong(positions, { axis: [[0.1, 0.9, 0], [0.1, 0.1, 0]], dir: [1, 0, 0] });
  // (the outer seam runs down the cylinder's outside: x = 0.17, z = 0)
  assert.ok(outer.length > 40 && outer.every(p => Math.abs(p[0] - 0.17) < 0.002 && Math.abs(p[2]) < 0.004), 'on the outside');
  const ring = lineAround(positions, { at: [0.1, 0.5, 0], axis: [0, 1, 0] });
  assert.ok(ring.every(p => Math.abs(Math.hypot(p[0] - 0.1, p[2]) - 0.07) < 0.003 && Math.abs(p[1] - 0.5) < 0.006), 'round the leg at its height');
  const front = lineThrough(positions, { points: [[0.1, 0.8], [0.1, 0.4]], side: 'front' });
  assert.ok(front.every(p => p[2] > 0.065), 'on the front');
  const top = lineThrough(positions, { points: [[0.17, 0.0]], side: 'top', samples: 2 });
  assert.ok(top.length && Math.abs(top[0][1] - 0.9) < 0.01, 'the top');
  const f = seamField(positions, normals, [{ points: outer, rows: 2 }, { points: ring, closed: true, rows: -1 }], { reach: 0.03 });
  // (a vertex 1 cm round from the outer seam either way: equal and opposite distances; the + side is left of the line
  // walking along it, the surface's normal up; the far side of the leg is beyond reach)
  const idx = (y, b) => Math.round((y - 0.1) / 0.8 * 59) * 48 + b;
  const a = idx(0.3, 2), c = idx(0.3, 46);
  assert.ok(Math.abs(Math.abs(f[a * 4]) - 0.07 * Math.sin(2 / 48 * 2 * Math.PI)) < 0.002 && Math.sign(f[a * 4]) === -Math.sign(f[c * 4]), 'signed either side');
  assert.equal(f[a * 4 + 3], 2);
  const far = idx(0.3, 24); assert.ok(Math.abs(f[far * 4] - 0.03) < 1e-6); assert.equal(f[far * 4 + 3], 0);
  // (along the seam: metres from its start, the top)
  assert.ok(Math.abs(f[idx(0.3, 0) * 4 + 1] - 0.6) < 0.02, `along ${f[idx(0.3, 0) * 4 + 1]}`);
  // (the ring's vertices: rows each side)
  assert.equal(f[idx(0.5, 12) * 4 + 3], -1);
  // (an edge array fills the third)
  const e = seamField(positions, normals, [], { edge: new Float32Array(positions.length / 3).fill(0.007) });
  assert.ok(Math.abs(e[2] - 0.007) < 1e-6);
  assert.deepEqual(smoothLine([[0, 0, 0], [1, 1, 0], [2, 0, 0]], 1)[1], [1, 0.5, 0]);
});

// a coarse leg: a cylinder of radius 7 cm round x = 0.1 from y 0.1 to 0.9 in 8 facets round (one facing +x) and 5 rings
// (20 cm apart), its triangles given: a garment's triangles are centimetres across
function coarseLeg() {
  const P = [], N = [], I = [], R = 8, H = 5;
  for (let i = 0; i < H; i++) for (let j = 0; j < R; j++) { const b = (j + 0.5) / R * Math.PI * 2, y = 0.1 + i / (H - 1) * 0.8; P.push(0.1 + 0.07 * Math.cos(b), y, 0.07 * Math.sin(b)); N.push(Math.cos(b), 0, Math.sin(b)); }
  for (let i = 0; i < H - 1; i++) for (let j = 0; j < R; j++) { const a = i * R + j, b = i * R + (j + 1) % R, c = a + R, d = b + R; I.push(a, c, b, b, c, d); }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N), index: Uint32Array.from(I) };
}

test('designed seams on a coarse mesh: with its triangles, every sample on the surface (not the nearest vertices)', () => {
  const { positions, index } = coarseLeg(), facet = 0.07 * Math.cos(Math.PI / 8);
  // (the outer seam: out from the axis along +x, on the facets between the vertices 20 cm apart)
  const outer = lineAlong(positions, { axis: [[0.1, 0.9, 0], [0.1, 0.1, 0]], dir: [1, 0, 0], index, samples: 32 });
  assert.equal(outer.length, 33);
  assert.ok(outer.every(p => Math.abs(p[0] - 0.1 - facet) < 1e-6 && Math.abs(p[2]) < 1e-6), 'each on the facet in front of the axis');
  const ring = lineAround(positions, { at: [0.1, 0.42, 0], axis: [0, 1, 0], index, samples: 24 });
  assert.equal(ring.length, 24);
  // (smoothed: a little inside the facets' corners)
  assert.ok(ring.every(p => { const r = Math.hypot(p[0] - 0.1, p[2]); return r <= 0.07 + 1e-6 && r >= facet - 0.002 && Math.abs(p[1] - 0.42) < 1e-6; }), 'round its facets at its height');
  // (a shoulder: a coarse cylinder lying along x at 1.4 m; under it, at the same x and z, a wall's vertices: the top
  // seam stays on the top, where the vertices' radius would find only the wall's at 1.1 m between the shoulder's rings)
  const P = [], I = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 8; j++) { const b = j / 8 * Math.PI * 2; P.push(0.05 + i * 0.06, 1.4 + 0.05 * Math.cos(b), 0.05 * Math.sin(b)); }
  for (let i = 0; i < 2; i++) for (let j = 0; j < 8; j++) { const a = i * 8 + j, b = i * 8 + (j + 1) % 8; I.push(a, b, a + 8, b, b + 8, a + 8); }
  const w0 = P.length / 3;
  for (let i = 0; i <= 12; i++) for (let k = 0; k < 2; k++) P.push(0.05 + i * 0.01, 1.1 - k * 0.1, 0.0);
  for (let i = 0; i < 12; i++) { const a = w0 + i * 2; I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const pos = Float32Array.from(P), idx = Uint32Array.from(I);
  const top = lineThrough(pos, { points: [[0.06, 0.0], [0.16, 0.0]], side: 'top', index: idx, samples: 20 });
  assert.ok(top.length > 15 && top.every(p => p[1] > 1.44 && p[1] <= 1.45 + 1e-6), `on the shoulder's top: ${Math.min(...top.map(p => p[1])).toFixed(3)}`);
});

// quads in the plane z = 0 (normal +z) or z = -0.01 (normal -z), each its own vertices; uvs from a rectangle
function quadGrid(x0, x1, y0, y1, { z = 0, nz = 1, uv: [u0, v0, u1, v1], nx = 4, ny = 4 }) {
  const P = [], N = [], U = [], I = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const s = i / nx, t = j / ny; P.push(x0 + (x1 - x0) * s, y0 + (y1 - y0) * t, z); N.push(0, 0, nz); U.push(u0 + (u1 - u0) * s, v0 + (v1 - v0) * t); }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1; if (nz > 0) I.push(a, b, c, b, d, c); else I.push(a, c, b, b, c, d); }
  return { P, N, U, I };
}
function joinGrids(list) {
  const P = [], N = [], U = [], I = [];
  for (const g of list) { const o = P.length / 3; P.push(...g.P); N.push(...g.N); U.push(...g.U); I.push(...g.I.map(i => i + o)); }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), index: Uint32Array.from(I) };
}
// a texel's decoded values: signed and unsigned seam distance, edge distance (m)
const at = (m, u, v) => { const x = Math.min(m.width - 1, Math.floor(u * m.width)), y = Math.min(m.height - 1, Math.floor(v * m.height)), o = (y * m.width + x) * 4;
  return { r: (m.data[o] / 255 * 2 - 1) * m.seam, g: m.data[o + 1] / 255 * m.seam, b: m.data[o + 2] / 255 * (m.edge + m.below) - m.below }; };

test('a seam map: island borders stitched on one side, a mesh split where its uvs are not is no seam, open edges per island', () => {
  // (two panels 10 cm square meeting at x = 0.1, each its own uv island; the left one split down x = 0.05 with the same
  // uvs either side, as asset meshes are)
  const L1 = quadGrid(0, 0.05, 0, 0.1, { uv: [0.05, 0.1, 0.25, 0.5], nx: 2 }), L2 = quadGrid(0.05, 0.1, 0, 0.1, { uv: [0.25, 0.1, 0.45, 0.5], nx: 2 });
  const R = quadGrid(0.1, 0.2, 0, 0.1, { uv: [0.55, 0.1, 0.95, 0.5] });
  const mesh = joinGrids([L1, L2, R]);
  const m = seamMap(mesh, { size: 256, borders: () => 2 });
  assert.equal(m.overlap, 0); assert.ok(m.covered > 0 && m.texel > 0.0009 && m.texel < 0.0011, `texel ${m.texel}`);
  // (the left panel's side is stitched (+), the right's plain (-); each a distance to x = 0.1)
  const l = at(m, 0.45 - 0.02, 0.3), r = at(m, 0.55 + 0.02, 0.3);
  assert.ok(l.r > 0 && Math.abs(l.r - 0.005) < 0.0008 && Math.abs(l.g - l.r) < 0.0005, `left ${l.r}`);
  assert.ok(r.r < 0 && Math.abs(r.r + 0.005) < 0.0008, `right ${r.r}`);
  // (the split at x = 0.05 with one uv either side: no seam there)
  const mid = at(m, 0.25, 0.3); assert.ok(mid.g > m.seam * 0.99, `no seam at the split: ${mid.g}`);
  // (open edges: the panels' outer edges, each measured on its own island; the top edge 2 cm above)
  const e = at(m, 0.15, 0.1 + 0.4 * 0.8); assert.ok(Math.abs(e.b - 0.02) < 0.0008, `edge ${e.b}`);
  // (round each island its field carries on outward: the border's distance negative there, so a lookup there is exact)
  const out = at(m, 0.45 + 0.004, 0.3); assert.ok(out.r < 0, 'past the left panel: negative');
});

test('a seam map: an island meeting itself is stitched on one side only, not pixel by pixel', () => {
  // (a tube of radius 5 cm along y, its uvs cut open along x = +r: the cut is a seam between the island and itself)
  const P = [], N = [], U = [], I = [], R = 16, H = 5;
  for (let i = 0; i < H; i++) for (let j = 0; j <= R; j++) { const b = j / R * Math.PI * 2; P.push(0.05 * Math.cos(b), i * 0.05, 0.05 * Math.sin(b)); N.push(Math.cos(b), 0, Math.sin(b)); U.push(0.1 + 0.8 * j / R, 0.1 + 0.8 * i / (H - 1)); }
  for (let i = 0; i < H - 1; i++) for (let j = 0; j < R; j++) { const a = i * (R + 1) + j, b = a + 1, c = a + R + 1, d = c + 1; I.push(a, c, b, b, c, d); }
  const m = seamMap({ positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), index: Uint32Array.from(I) }, { size: 256, borders: () => 1 });
  // (along the cut, on each side, every pixel 4 mm in has the same sign; the two sides opposite)
  const du = 0.004 / (2 * Math.PI * 0.05) * 0.8, signs = [0.1 + du, 0.9 - du].map(u => new Set(Array.from({ length: 20 }, (_, k) => Math.sign(at(m, u, 0.15 + k * 0.035).r))));
  assert.ok(signs.every(s => s.size === 1), 'one sign along each side');
  assert.notEqual([...signs[0]][0], [...signs[1]][0]);
});

test('a seam map: designed lines measured across the surface, their sides meeting between two lines flagged, not reaching the far face', () => {
  // (a plate 20 x 10 cm facing +z, and its back 1 cm under it facing -z; two lines up the front 2 cm apart: between them
  // the first's minus side meets the second's plus side)
  const front = quadGrid(0, 0.2, 0, 0.1, { uv: [0.05, 0.05, 0.95, 0.45], nx: 8, ny: 4 }), back = quadGrid(0, 0.2, 0, 0.1, { z: -0.01, nz: -1, uv: [0.05, 0.55, 0.95, 0.95], nx: 8, ny: 4 });
  const mesh = joinGrids([front, back]), nF = front.P.length / 3;
  const keep = i => i < nF;
  // (a line slightly off the surface (1.5 mm over it) still reads 0 at it: the distance is the one across the surface)
  const lineA = { points: [[0.09, 0.0, 0.0015], [0.09, 0.1, 0.0015]], rows: 1, keep }, lineB = { points: [[0.11, 0.0, 0], [0.11, 0.1, 0]], rows: 1, keep };
  const m = seamMap(mesh, { size: 512, lines: [lineA, lineB] });
  const uOf = x => 0.05 + x / 0.2 * 0.9;
  const onA = at(m, uOf(0.09), 0.25); assert.ok(Math.abs(onA.r) < 0.0004, `on the line: ${onA.r}`);
  const nearA = at(m, uOf(0.085), 0.25); assert.ok(Math.abs(Math.abs(nearA.r) - 0.005) < 0.0006 && Math.abs(nearA.g - Math.abs(nearA.r)) < 0.0005);
  // (half way between them: the signed distance changes sign there though both lines are 1 cm off; the unsigned says so)
  const x1 = at(m, uOf(0.0995), 0.25), x2 = at(m, uOf(0.1005), 0.25);
  assert.ok(Math.sign(x1.r) !== Math.sign(x2.r), 'the sides meet between the lines');
  assert.ok(x1.g > 0.009 && x2.g > 0.009, 'but neither is near a seam');
  // (the back, 1 cm under the line, faces away from it: no seam there)
  const bk = at(m, uOf(0.09), 0.75); assert.ok(bk.g > m.seam * 0.99, `the back: ${bk.g}`);
});

// a head: an ellipsoid of skin 15 cm wide, 20 cm deep, 22 cm tall, centred at (0, 1.75, 0.05)
function headPoints() {
  const P = [];
  for (let i = 0; i < 80; i++) for (let j = 0; j < 160; j++) { const a = i / 79 * Math.PI, b = j / 160 * Math.PI * 2; P.push(0.075 * Math.sin(a) * Math.sin(b), 1.75 + 0.11 * Math.cos(a), 0.05 + 0.1 * Math.sin(a) * Math.cos(b)); }
  return Float32Array.from(P);
}
const eyes = { eyeL: [0.03, 1.74, 0.13], eyeR: [-0.03, 1.74, 0.13] };

test('a band round a head: clear of the skin all round, higher at the front than the back', () => {
  const pos = headPoints(), band = headBand(pos, { ...eyes, front: 0.04, back: 0.02, clearance: 0.006 });
  const yF = band.point(0)[1], yB = band.point(Math.PI)[1];
  assert.ok(yF > yB + 0.01, 'tilted: the front higher');
  for (let k = 0; k < 32; k++) {
    const th = k / 32 * Math.PI * 2, p = band.point(th);
    // (the ellipsoid's own radius at that height, in that direction)
    const yy = (p[1] - 1.75) / 0.11, s = Math.sqrt(Math.max(0, 1 - yy * yy)), r = 1 / Math.hypot(Math.sin(th) / (0.075 * s), Math.cos(th) / (0.1 * s));
    assert.ok(band.radius(th) > r + 0.002, `clear at ${th.toFixed(2)}`);
  }
  assert.throws(() => headBand(pos, { eyeL: [0, 5, 0], eyeR: [0, 5, 0] }), /no head/);
});

test('a six-panel cap: parts, eyelets, an opening at the back, a crown over the head, nothing loose', () => {
  const pos = headPoints(), band = headBand(pos, { ...eyes, front: 0.045, back: 0.012 }), cap = capMesh(band, { height: 0.1 });
  assert.deepEqual(cap.parts, ['crown', 'bill', 'under', 'button', 'strap']);
  assert.equal(cap.details.length, 6); assert.ok(cap.details.every(d => d.kind === 'eyelet' && Math.abs(Math.hypot(...d.normal) - 1) < 1e-6));
  assert.ok(!cap.positions.some(Number.isNaN) && cap.index.length % 3 === 0 && Math.max(...cap.index) < cap.vertices);
  for (const k of [0, 1, 2, 3, 4]) assert.ok(cap.part.includes(k), `part ${cap.parts[k]}`);
  // (no triangle in the opening: none of the crown's has its centre in the back's middle just above the strap)
  const o = cap.opening.at; let inOpening = 0;
  for (let t = 0; t < cap.index.length; t += 3) { const c = [0, 1, 2].map(a => (cap.positions[cap.index[t] * 3 + a] + cap.positions[cap.index[t + 1] * 3 + a] + cap.positions[cap.index[t + 2] * 3 + a]) / 3); if (Math.hypot(c[0] - o[0], c[1] - o[1], c[2] - o[2]) < 0.012 && cap.part[cap.index[t]] === 0) inOpening++; }
  assert.equal(inOpening, 0);
  // (the bill out in front; its stitching rows from its edge; the seams' rows each side)
  let billFront = -Infinity; for (let i = 0; i < cap.vertices; i++) if (cap.part[i] === 1) billFront = Math.max(billFront, cap.positions[i * 3 + 2]);
  assert.ok(billFront > 0.05 + 0.1 + 0.05, `bill reaches ${billFront}`);
  assert.ok(cap.seam.some((v, i) => i % 4 === 3 && v === -1));
  // (a point outside the crown is pulled in under it; one inside is left alone)
  const q = cap.inside([0.2, 1.8, 0.05]); assert.ok(Math.hypot(q[0], q[2] - 0.05) < 0.1);
  const r = cap.inside([0.01, 1.8, 0.05]); assert.deepEqual(r, [0.01, 1.8, 0.05]);
  assert.deepEqual(cap.proxies.map(c => c.name), ['crown', 'bill']); assert.ok((cap.proxies[1].a[2] + cap.proxies[1].b[2]) / 2 > band.point(0)[2] - 0.01, 'the bill out in front');
});

test('a wide-brimmed hat: creased and pinched crown above the head, a brim curled up at the sides, a band and its stain line', () => {
  const pos = headPoints(), band = headBand(pos, { ...eyes, front: 0.043, back: 0.022 }), hat = hatMesh(band, { height: 0.12 });
  assert.deepEqual(hat.parts, ['felt', 'band', 'binding', 'sweatband', 'under']);
  assert.ok(hat.part.includes(4), 'the brim\'s underside its own part');
  assert.ok(!hat.positions.some(Number.isNaN) && Math.max(...hat.index) < hat.vertices);
  // (the crown's top is creased: its middle lower than either side of the crease)
  const up = band.up, hOf = i => (hat.positions[i * 3] - band.centre[0]) * up[0] + (hat.positions[i * 3 + 1] - band.centre[1]) * up[1] + (hat.positions[i * 3 + 2] - band.centre[2]) * up[2];
  let mid = -Infinity, side = -Infinity;
  for (let i = 0; i < hat.vertices; i++) {
    if (hat.part[i] !== 0 || hOf(i) < 0.08) continue;
    const x = hat.positions[i * 3] - band.centre[0], z = hat.positions[i * 3 + 2] - band.centre[2]; if (Math.abs(z) > 0.02) continue;
    if (Math.abs(x) < 0.004) mid = Math.max(mid, hOf(i)); if (Math.abs(x - 0.035) < 0.004) side = Math.max(side, hOf(i));
  }
  assert.ok(side > mid + 0.008, `creased: middle ${mid.toFixed(3)} side ${side.toFixed(3)}`);
  // (the crown everywhere above the head: the head's top is 0.11 m over its centre; the crease's floor still clears it)
  assert.ok(mid > 1.86 - band.centre[1] - 0.01);
  // (the brim higher at the sides than at the front: its curl)
  let sideY = -Infinity, frontY = -Infinity;
  for (let i = 0; i < hat.vertices; i++) { if (hat.part[i] !== 2) continue; const x = hat.positions[i * 3] - band.centre[0], z = hat.positions[i * 3 + 2] - band.centre[2]; if (Math.abs(z) < 0.01) sideY = Math.max(sideY, hOf(i)); if (Math.abs(x) < 0.01 && z > 0) frontY = Math.max(frontY, hOf(i)); }
  assert.ok(sideY > frontY + 0.02, `curled: side ${sideY.toFixed(3)} front ${frontY.toFixed(3)}`);
  // (the stain line: 0 at the band's top, below it on the band and the sweatband)
  assert.ok(hat.stain.some(v => v < 0) && hat.stain.some(v => v > 0 && v < 0.02));
  // (capsules for keeping hands off it: the crown and a ring of eight round the brim, each end a point near the mesh)
  assert.equal(hat.proxies.length, 9); assert.ok(hat.proxies.every(c => c.r > 0 && c.a.length === 3 && !c.a.some(Number.isNaN)));
  const near = q => { let d = Infinity; for (let i = 0; i < hat.vertices; i++) d = Math.min(d, Math.hypot(hat.positions[i * 3] - q[0], hat.positions[i * 3 + 1] - q[1], hat.positions[i * 3 + 2] - q[2])); return d; };
  assert.ok(hat.proxies.filter(c => c.name.startsWith('brim')).every(c => near(c.a) < 0.01), 'the ring lies in the brim');
});

test('a hat\'s brim has its thickness: the underside below the top, its normals facing down and the top\'s up', () => {
  // (the underside and the top used to lie on one surface: the vertex normals, shared by place, then summed the two and
  // pointed either way at random, a ragged seam and blotches of dark across the underside where the fire lit it)
  const pos = headPoints(), band = headBand(pos, { ...eyes, front: 0.043, back: 0.022 }), hat = hatMesh(band, { height: 0.12, brim: { thickness: 0.004 } });
  const up = band.up, P = hat.positions, N = hat.normals, under = hat.parts.indexOf('under'), felt = hat.parts.indexOf('felt');
  const hOf = i => (P[i * 3] - band.centre[0]) * up[0] + (P[i * 3 + 1] - band.centre[1]) * up[1] + (P[i * 3 + 2] - band.centre[2]) * up[2];
  const nUp = i => N[i * 3] * up[0] + N[i * 3 + 1] * up[1] + N[i * 3 + 2] * up[2];
  // (the brim's top: felt vertices out past the crown's foot and low (the brim, not the crown))
  const out = i => Math.hypot(P[i * 3] - band.centre[0], P[i * 3 + 2] - band.centre[2]) - band.radius(Math.atan2(P[i * 3] - band.centre[0], P[i * 3 + 2] - band.centre[2]));
  let downs = 0, unders = 0, ups = 0, tops = 0;
  for (let i = 0; i < hat.vertices; i++) {
    if (hat.part[i] === under && out(i) > 0.01) { unders++; if (nUp(i) < -0.5) downs++; }
    if (hat.part[i] === felt && out(i) > 0.01 && hOf(i) < 0.03) { tops++; if (nUp(i) > 0.5) ups++; }
  }
  assert.ok(unders > 100 && downs === unders, `underside normals facing down: ${downs} of ${unders}`);
  assert.ok(tops > 100 && ups === tops, `top normals facing up: ${ups} of ${tops}`);
  // (at the same place round the brim and out along it, the underside is the thickness below the top)
  const key = i => `${Math.round(Math.atan2(P[i * 3] - band.centre[0], P[i * 3 + 2] - band.centre[2]) * 100)}:${Math.round(out(i) * 1000)}`;
  const topAt = new Map(); for (let i = 0; i < hat.vertices; i++) if (hat.part[i] === felt && out(i) > 0.01 && hOf(i) < 0.03) topAt.set(key(i), hOf(i));
  let pairs = 0, gap = Infinity; for (let i = 0; i < hat.vertices; i++) if (hat.part[i] === under && topAt.has(key(i))) { pairs++; gap = Math.min(gap, topAt.get(key(i)) - hOf(i)); }
  assert.ok(pairs > 50 && Math.abs(gap - 0.004) < 0.0015, `the brim ${gap.toFixed(4)} m thick (${pairs} pairs)`);
});

test('strand cards: an atlas of single hairs, cards lying along the flow, a ponytail and its tie', () => {
  const A = strandAtlas({ width: 256, height: 128, cards: 4, strands: 30, seed: 2 });
  assert.equal(A.data.length, 256 * 128 * 4);
  // (denser at the roots than at the tips; green runs root to tip)
  const cover = y => { let s = 0; for (let x = 0; x < 256; x++) s += A.data[(y * 256 + x) * 4 + 3]; return s / 256 / 255; };
  assert.ok(cover(8) > cover(120) + 0.1, `roots ${cover(8).toFixed(2)} tips ${cover(120).toFixed(2)}`);
  assert.equal(A.data[(127 * 256) * 4 + 1], 255);
  assert.deepEqual(strandAtlas({ width: 64, height: 32, cards: 2, seed: 4 }).data, strandAtlas({ width: 64, height: 32, cards: 2, seed: 4 }).data);
  // (drawn together in locks, wet hair's: at the roots the hairs lie as they did, toward the tips by their lock's middle (each hair its own lock, not the nearest); nothing gathered or curled, the same picture)
  const o = { width: 256, height: 128, cards: 2, strands: 40, seed: 3 }, loose = strandAtlas(o), wet = strandAtlas({ ...o, gather: 0.95, locks: 2 });
  const off = (T, y) => { let q = 0, n = 0; for (let x = 0; x < 256; x++) { const a = T.data[(y * 256 + x) * 4 + 3], d = (x + 0.5) % 64 - 32; q += a * d * d; n += a; } return Math.sqrt(q / n); };   // (rms, from the nearest lock's middle)
  assert.deepEqual(strandAtlas({ ...o, locks: 5, gather: 0, curl: null }).data, loose.data);
  assert.ok(Math.abs(off(wet, 10) / off(loose, 10) - 1) < 0.06 && off(wet, 100) < 0.75 * off(loose, 100), `wet ${off(wet, 10)} ${off(wet, 100)}, loose ${off(loose, 10)} ${off(loose, 100)}`);
  // (in coils: each hair swings a tenth of a card either way, so a few hairs cover more of the card)
  const few = { width: 256, height: 128, cards: 1, strands: 3, seed: 5 }, seen = T => { let n = 0; for (let x = 0; x < 256; x++) { let hit = 0; for (let y = 4; y < 60; y++) hit ||= T.data[(y * 256 + x) * 4 + 3] > 40; n += hit; } return n; };
  assert.ok(seen(strandAtlas({ ...few, curl: { across: 0.1, turns: 4 } })) > 1.8 * seen(strandAtlas(few)), 'coils');
  // a scalp: a sphere; cards only below its middle, flowing down
  const P = [], I = [], N = [], R = 16, C = 32;
  for (let i = 0; i <= R; i++) for (let j = 0; j <= C; j++) { const a = i / R * Math.PI, b = j / C * Math.PI * 2, n = [Math.sin(a) * Math.sin(b), Math.cos(a), Math.sin(a) * Math.cos(b)]; P.push(n[0] * 0.09, 1.75 + n[1] * 0.09, n[2] * 0.09); N.push(...n); }
  for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) { const a = i * (C + 1) + j, b = a + C + 1; I.push(a, b, a + 1, a + 1, b, b + 1); }
  const m = hairCards({ positions: Float32Array.from(P), index: Uint32Array.from(I), normals: Float32Array.from(N) }, { count: 200, where: p => (p[1] < 1.74 ? 1 : 0), length: 0.02, segments: 3 });
  assert.equal(m.positions.length / 3, 200 * 8);
  for (let v = 0; v < m.positions.length / 3; v++) {
    assert.ok(m.root[v * 3 + 1] < 1.74);
    const t = m.tangents.slice(v * 4, v * 4 + 3); assert.ok(Math.abs(Math.hypot(...t) - 1) < 1e-4 && t[1] < 0.2, 'strands run down');
  }
  assert.ok(m.along.every(a => a >= 0 && a <= 1) && m.along.includes(0) && m.along.includes(1));
  const pt = ponytail({ path: [[0, 1.78, -0.1], [0, 1.6, -0.13], [0, 1.5, -0.13]], cards: 12, segments: 8 });
  assert.equal(pt.index.length / 3, 12 * 8 * 2);
  assert.ok(pt.tie.index.length > 0 && !pt.positions.some(Number.isNaN));
  // (gathered at the tie, full below it)
  const spread = (lo, hi) => { let r = 0; for (let v = 0; v < pt.along.length; v++) if (pt.along[v] >= lo && pt.along[v] <= hi) r = Math.max(r, Math.hypot(pt.positions[v * 3], pt.positions[v * 3 + 2] - pt.centre[0][2])); return r; };
  assert.ok(spread(0, 0) < spread(0.2, 0.5));
  const r1 = mulberry(5), r2 = mulberry(5); assert.equal(r1(), r2());
});

test('turning a ponytail\'s cards about its tie: the root held, the tip turned by the angle, directions turned too', () => {
  // a tail straight down from a tie at (0, 1, 0), 0.3 m long, its points at along 0, 0.5 and 1
  const rest = Float32Array.from([0, 1, 0, 0, 0.85, 0, 0, 0.7, 0]), along = Float32Array.from([0, 0.5, 1]), out = new Float32Array(9);
  turnCards(rest, along, out, { pivot: [0, 1, 0], axis: [0, 0, 1], angle: Math.PI / 2, ramp: [0, 0.35] });
  // (the root where it was; the tip a quarter turn round z: from straight down to +x)
  assert.deepEqual(Array.from(out.slice(0, 3)), [0, 1, 0]);
  assert.ok(Math.abs(out[6] - 0.3) < 1e-6 && Math.abs(out[7] - 1) < 1e-6, `tip ${out.slice(6)}`);
  // (sway grows toward the tip)
  turnCards(rest, along, out, { pivot: [0, 1, 0], axis: [0, 0, 1], angle: 0, sway: [0.01, 0, 0] });
  assert.ok(out[0] === 0 && Math.abs(out[6] - 0.01) < 1e-9 && out[3] > 0 && out[3] < 0.01);
  // (directions: no pivot, stride 4 keeps the fourth)
  const T = Float32Array.from([0, -1, 0, 1]), To = new Float32Array(4);
  turnCards(T, Float32Array.from([1]), To, { axis: [0, 0, 1], angle: Math.PI / 2, stride: 4 });
  assert.ok(Math.abs(To[0] - 1) < 1e-6 && Math.abs(To[1]) < 1e-6 && To[3] === 1);
});
