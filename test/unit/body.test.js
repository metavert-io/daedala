// body: the shapes' distances are right; a single ball comes out round at its radius with its normals outward; the skin
// is closed (every edge shared by two faces, wound the same way); two balls blend into one skin with a neck between them;
// skin weights sum to one, follow the nearest shape's bone and blend at the joint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBody, sdRoundCone, sdEllipsoid } from '../../src/solvers/body.js';

test('shapes: round cone and ellipsoid distances', () => {
  assert.ok(Math.abs(sdRoundCone([0, 0, 0], [0, 0, 0], [0, 1, 0], 0.2, 0.1) + 0.2) < 1e-9, 'inside at the wide end');
  assert.ok(Math.abs(sdRoundCone([0.5, 0, 0], [0, 0, 0], [0, 1, 0], 0.2, 0.2) - 0.3) < 1e-9, 'a plain capsule');
  assert.ok(Math.abs(sdRoundCone([0, 1.5, 0], [0, 0, 0], [0, 1, 0], 0.2, 0.1) - 0.4) < 1e-9, 'beyond the narrow end');
  assert.ok(Math.abs(sdEllipsoid([0.3, 0, 0], [0, 0, 0], [0.3, 0.1, 0.1])) < 1e-9, 'on the surface');
  assert.ok(sdEllipsoid([0, 0.2, 0], [0, 0, 0], [0.3, 0.1, 0.1]) > 0.05 && sdEllipsoid([0, 0, 0], [0, 0, 0], [0.3, 0.1, 0.1]) < 0);
});

const edgesOf = idx => { const m = new Map(); for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { const a = idx[t + e], b = idx[t + (e + 1) % 3]; const k = `${a},${b}`; m.set(k, (m.get(k) ?? 0) + 1); } return m; };

test('a ball: round at its radius, normals outward, a closed skin', () => {
  const r = 0.1, B = buildBody({ parts: [{ bone: 0, kind: 'ellipsoid', c: [0, 0, 0], radii: [r, r, r] }], cell: 0.01, blend: 0.01 });
  assert.ok(B.count > 200);
  let maxErr = 0, out = 0;
  for (let q = 0; q < B.count; q++) {
    const p = [B.positions[q * 3], B.positions[q * 3 + 1], B.positions[q * 3 + 2]], d = Math.hypot(...p);
    maxErr = Math.max(maxErr, Math.abs(d - r));
    if (p[0] * B.normals[q * 3] + p[1] * B.normals[q * 3 + 1] + p[2] * B.normals[q * 3 + 2] > 0.9 * d) out++;
  }
  assert.ok(maxErr < 0.008, `the skin within 8 mm of the ball (was ${maxErr.toFixed(4)})`);
  assert.equal(out, B.count, 'every normal points out');
  // closed and consistently wound: every directed edge once, and its reverse once
  const E = edgesOf(B.indices);
  for (const [k, n] of E) { assert.equal(n, 1, `edge ${k} used ${n} times one way`); const [a, b] = k.split(','); assert.ok(E.has(`${b},${a}`), 'every edge shared by two faces'); }
  // the faces face out: their normals agree with the field's
  let agree = 0;
  for (let t = 0; t < B.indices.length; t += 3) {
    const [a, b, c] = [B.indices[t], B.indices[t + 1], B.indices[t + 2]].map(i => [B.positions[i * 3], B.positions[i * 3 + 1], B.positions[i * 3 + 2]]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (n[0] * a[0] + n[1] * a[1] + n[2] * a[2] > 0) agree++;
  }
  assert.ok(agree > 0.99 * B.indices.length / 3, 'faces wound outward');
});

test('two balls on two bones blend into one skin; weights follow the bones and sum to one', () => {
  const B = buildBody({ parts: [{ bone: 0, kind: 'ellipsoid', c: [0, 0, 0], radii: [0.1, 0.1, 0.1] }, { bone: 1, kind: 'ellipsoid', c: [0, 0.17, 0], radii: [0.08, 0.08, 0.08], tag: 2 }], cell: 0.008, blend: 0.02, skinBlend: 0.02 });
  // one connected skin: the field between them is inside (a neck, no gap)
  assert.ok(B.field(0, 0.09, 0) < 0, 'the neck between them is inside the skin');
  // grows a little where they meet (a fillet), but not over the far sides
  assert.ok(B.field(0.0, -0.1, 0) > -0.01 && B.field(0, -0.1, 0) < 0.01, 'the far side of the first ball unmoved');
  let sumErr = 0, lowRight = 0, low = 0, highRight = 0, high = 0, mixed = 0, tag2 = 0;
  for (let q = 0; q < B.count; q++) {
    const w = [0, 1, 2, 3].map(s => B.skinWeight[q * 4 + s]), s = w.reduce((a, b) => a + b, 0); sumErr = Math.max(sumErr, Math.abs(s - 1));
    const y = B.positions[q * 3 + 1], b0 = B.skinIndex[q * 4], w1 = [0, 1, 2, 3].reduce((a, k) => a + (B.skinIndex[q * 4 + k] === 1 ? B.skinWeight[q * 4 + k] : 0), 0);
    if (y < -0.03) { low++; if (b0 === 0 && w1 < 0.05) lowRight++; }
    if (y > 0.2) { high++; if (w1 > 0.95) highRight++; }
    if (y > 0.07 && y < 0.11 && w1 > 0.2 && w1 < 0.8) mixed++;
    if (B.tag[q] === 2) tag2++;
  }
  assert.ok(sumErr < 1e-5, 'weights sum to one');
  assert.ok(lowRight / low > 0.98 && highRight / high > 0.98, 'each ball to its own bone');
  assert.ok(mixed > 10, 'blended at the joint');
  assert.ok(tag2 > 0 && tag2 < B.count, 'the second ball tagged');
});

test('a leg: a tapering round cone comes out tapering', () => {
  const B = buildBody({ parts: [{ bone: 0, kind: 'cone', a: [0, 0, 0], b: [0, 0.4, 0], r0: 0.03, r1: 0.05 }], cell: 0.006, blend: 0.006 });
  const radiusAt = y0 => { let r = 0, n = 0; for (let q = 0; q < B.count; q++) { const y = B.positions[q * 3 + 1]; if (Math.abs(y - y0) < 0.01) { r += Math.hypot(B.positions[q * 3], B.positions[q * 3 + 2]); n++; } } return r / n; };
  const r1 = radiusAt(0.08), r2 = radiusAt(0.32);
  assert.ok(r1 > 0.028 && r1 < 0.042 && r2 > 0.042 && r2 < 0.055 && r2 > r1, `tapers (${r1.toFixed(3)} -> ${r2.toFixed(3)})`);
});

test('cuts: a slit carved through a ball leaves two lips and walls tagged as the cut', () => {
  const B = buildBody({ parts: [{ bone: 0, kind: 'ellipsoid', c: [0, 0, 0], radii: [0.1, 0.1, 0.1], tag: 0 }], cell: 0.006, blend: 0.006,
    cuts: [{ kind: 'ellipsoid', c: [0, 0, 0.1], radii: [0.2, 0.008, 0.1] }], cutTag: 6 });
  let walls = 0, inSlit = 0;
  for (let q = 0; q < B.count; q++) {
    const x = B.positions[q * 3], y = B.positions[q * 3 + 1], z = B.positions[q * 3 + 2];
    if (B.tag[q] === 6) walls++;
    if (Math.abs(y) < 0.003 && z > 0.02 && Math.hypot(x, y, z) < 0.09) inSlit++;
  }
  assert.ok(walls > 30, 'the slit\'s walls');
  assert.equal(inSlit, 0, 'nothing left inside the slit');
  assert.ok(B.field(0, 0, 0.05) > 0 && B.field(0, 0.05, 0) < 0, 'the field is outside in the slit, inside elsewhere');
});

test('cuts: each cut may carry its own tag', () => {
  const B = buildBody({ parts: [{ bone: 0, kind: 'ellipsoid', c: [0, 0, 0], radii: [0.1, 0.1, 0.1], tag: 0 }], cell: 0.005, blend: 0.005,
    cuts: [{ kind: 'ellipsoid', c: [0.1, 0, 0], radii: [0.03, 0.03, 0.03], tag: 7 }, { kind: 'ellipsoid', c: [-0.1, 0, 0], radii: [0.03, 0.03, 0.03] }], cutTag: 3 });
  let seven = 0, three = 0;
  for (let q = 0; q < B.count; q++) { if (B.tag[q] === 7) { seven++; assert.ok(B.positions[q * 3] > 0); } if (B.tag[q] === 3) { three++; assert.ok(B.positions[q * 3] < 0); } }
  assert.ok(seven > 10 && three > 10);
});

test('cuts: a soft cut rounds the edge it leaves (a lip, not a step), and carves no less than a sharp one', () => {
  const ball = [{ bone: 0, kind: 'ellipsoid', c: [0, 0, 0], radii: [0.1, 0.1, 0.1], tag: 0 }];
  const slit = soft => ({ kind: 'ellipsoid', c: [0, 0, 0.1], radii: [0.2, 0.008, 0.1], ...(soft ? { soft } : {}) });
  const sharp = buildBody({ parts: ball, cell: 0.004, blend: 0.004, cuts: [slit(0)] }), round = buildBody({ parts: ball, cell: 0.004, blend: 0.004, cuts: [slit(0.01)] });
  // the sharpest turn between neighbouring faces where the slit's wall meets the ball's skin
  const crease = B => {
    const I = B.indices, P = B.positions, fn = [], edge = new Map();
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3, u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1; fn.push(n.map(x => x / l));
      for (let e = 0; e < 3; e++) { const p = I[t + e], q = I[t + (e + 1) % 3], k = p < q ? `${p},${q}` : `${q},${p}`; (edge.get(k) ?? edge.set(k, []).get(k)).push(t / 3); }
    }
    let worst = 0;
    for (const [k, f] of edge) {
      if (f.length !== 2) continue;
      const vi = +k.split(',')[0], y = P[vi * 3 + 1], z = P[vi * 3 + 2]; if (Math.abs(y) > 0.02 || z < 0.03) continue;
      const d = fn[f[0]][0] * fn[f[1]][0] + fn[f[0]][1] * fn[f[1]][1] + fn[f[0]][2] * fn[f[1]][2];
      worst = Math.max(worst, Math.acos(Math.max(-1, Math.min(1, d))));
    }
    return worst;
  };
  assert.ok(crease(round) < crease(sharp) - 0.25, `the soft edge turns less sharply (${crease(round).toFixed(2)} vs ${crease(sharp).toFixed(2)} rad)`);
  for (const p of [[0, 0.009, 0.08], [0.03, -0.0095, 0.09], [0, 0.05, 0]]) assert.ok(round.field(...p) >= sharp.field(...p) - 1e-9, 'never less carved');
});
