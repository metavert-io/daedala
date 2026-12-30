// Bond networks (solvers/bonds.js through the rigid world): a brick wall stands under its own weight with every bond whole;
// a ball's impact is shared between the ball and the pieces with momentum kept; a clay brick shear wall racked as
// Korswagen, Longo and Rots (2020) racked theirs (Engineering Structures 211:110365: 3.07 x 2.69 m, 210 x 100 x 50 mm
// bricks, 10 mm joints, 0.46 MPa overburden, both beams kept level, glued to the wall) carries about the lateral load they
// measured at 0.69 per mille drift, cracks in its mortar and not its bricks, and the crack runs diagonally through bed and
// head joints in steps, as theirs did (their Fig. 6 and 8: a stair-case crack at about 55-56 degrees, bricks first cut only
// in the seventh, last step).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRapier } from '../../src/host/physics.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { brickWall, voronoiCells, faceSection, cellVolume, MASONRY, BRICK, mohrCoulomb, jointModulus } from '../../src/solvers/bonds.js';

const floor = w => w.addStatic(new Float32Array([-9, 0, -9, 9, 0, -9, 9, 0, 9, -9, 0, 9]), new Uint32Array([0, 2, 1, 0, 3, 2]));

test('Voronoi cells of a box fill it, and a shared face is the same on both sides', () => {
  const seeds = [[0.2, 0.3, 0.4], [0.7, 0.2, 0.5], [0.5, 0.8, 0.3], [0.3, 0.6, 0.8], [0.8, 0.7, 0.7]];
  const cells = voronoiCells([0, 0, 0], [1, 1, 1], seeds);
  const V = cells.reduce((t, c) => t + c.volume, 0);
  assert.ok(Math.abs(V - 1) < 1e-9, `volumes sum to ${V}`);
  for (const [i, c] of cells.entries()) for (const f of c.faces) if (f.tag > i) {
    const g = cells[f.tag].faces.find(h => h.tag === i), a = faceSection(f.pts, f.n), b = faceSection(g.pts, g.n);
    assert.ok(Math.abs(a.A - b.A) < 1e-9 && Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 1e-9, `face ${i}|${f.tag}`);
  }
  // a 0.2 x 0.1 rectangle's second moments: b h^3 / 12 about each axis
  const s = faceSection([[0, 0, 0], [0.2, 0, 0], [0.2, 0.1, 0], [0, 0.1, 0]], [0, 0, 1]);
  const lo = Math.min(s.I1, s.I2), hi = Math.max(s.I1, s.I2);
  assert.ok(Math.abs(lo - 0.2 * 0.1 ** 3 / 12) < 1e-12 && Math.abs(hi - 0.1 * 0.2 ** 3 / 12) < 1e-12, `I ${s.I1} ${s.I2}`);
  // turned in its plane, a 4 x 1 face has the same two
  for (const deg of [22.5, 45, 100]) {
    const c = Math.cos(deg * Math.PI / 180), d = Math.sin(deg * Math.PI / 180), f = faceSection([[-2, -0.5], [2, -0.5], [2, 0.5], [-2, 0.5]].map(([x, y]) => [x * c - y * d, x * d + y * c, 0]), [0, 0, 1]);
    assert.ok(Math.abs(Math.min(f.I1, f.I2) - 4 / 12) < 1e-9 && Math.abs(Math.max(f.I1, f.I2) - 64 / 12) < 1e-9, `turned ${deg} degrees: I ${f.I1} ${f.I2}`);
    assert.ok(Math.abs(Math.min(f.c1, f.c2) - 0.5) < 1e-9 && Math.abs(Math.max(f.c1, f.c2) - 2) < 1e-9, `turned ${deg} degrees: c ${f.c1} ${f.c2}`);
  }
  assert.ok(Math.abs(cellVolume(cells[0].faces).volume - cells[0].volume) < 1e-12);
});

test('the materials are the measured ones, and the derived ones follow from them', () => {
  assert.equal(MASONRY.tension, 0.16e6); assert.equal(MASONRY.cohesion, 0.17e6); assert.equal(MASONRY.friction, 0.82);
  assert.equal(BRICK.tension, 6.31e6); assert.equal(BRICK.compression, 28.31e6); assert.equal(BRICK.E, 8049e6);
  // Mohr-Coulomb through the uniaxial strengths: fc = 2c cos(phi) / (1 - sin(phi)), ft = 2c cos(phi) / (1 + sin(phi))
  const { cohesion: c, friction: mu } = mohrCoulomb(2e6, 20e6), phi = Math.atan(mu);
  assert.ok(Math.abs(2 * c * Math.cos(phi) / (1 - Math.sin(phi)) - 20e6) < 1 && Math.abs(2 * c * Math.cos(phi) / (1 + Math.sin(phi)) - 2e6) < 1);
  // a course of brick and joint is as stiff as the masonry measured
  const Ej = jointModulus(MASONRY.Eperp, BRICK.E, 0.05, 0.01);
  assert.ok(Math.abs(0.06 / (0.05 / BRICK.E + 0.01 / Ej) - MASONRY.Eperp) < 1);
});

test('a brick wall on its footing stands under its own weight with every bond whole', async () => {
  const R = await getRapier(), wall = brickWall({ bricks: 5, courses: 8, split: 2 });
  const kinds = {}; for (const b of wall.bonds) kinds[b.kind] = (kinds[b.kind] ?? 0) + 1;
  assert.ok(kinds.bed > 0 && kinds.head > 0 && kinds.brick > 0 && kinds.footing > 0, JSON.stringify(kinds));
  const w = createRigidWorld(R, { dt: 1e-5, size: 0.1, gap: 0.001, friction: 0.82, restitution: 0 });
  floor(w); w.addPieces(wall.pieces);
  const net = w.addBonds(wall.bonds);
  assert.ok(net.stableDt() > 1e-5 / 4, `stable step ${net.stableDt()}`);
  for (let s = 0; s < 20000; s++) w.step();
  assert.equal(net.broken, 0); assert.equal(net.cracked, 0);
  const top = wall.pieces.length - 1, sag = wall.pieces[top].c[1] - w.transform(top).t.y;
  assert.ok(sag > 0 && sag < 1e-5, `top course settles ${sag} m`);
  w.free();
});

test('a ball into a wall in free space: momentum is shared, not made or lost; it breaks the mortar round the brick it hits', async () => {
  const R = await getRapier(), wall = brickWall({ bricks: 5, courses: 8, split: 2, footing: false });
  const w = createRigidWorld(R, { dt: 5e-6, size: 0.1, gap: 0.001, friction: 0.82, restitution: 0, gravity: 0 });
  const ks = w.addPieces(wall.pieces), net = w.addBonds(wall.bonds);
  const ball = w.addSphere([0.55, 0.25, -0.03], 0.025, { velocity: [0, 0, 30], restitution: 0.3 });
  const p0 = 0.51 * 30, mom = () => { const m = [0, 0, 0]; for (const k of [...ks, ball]) { const b = w.body(k), v = b.linvel(), M = b.mass(); m[0] += M * v.x; m[1] += M * v.y; m[2] += M * v.z; } return m; };
  const m0 = mom();
  assert.ok(Math.abs(m0[2] - w.body(ball).mass() * 30) < 1e-6 && Math.abs(m0[2] - p0) < 0.3);
  for (let s = 0; s < 4000; s++) w.step();
  const m1 = mom();
  assert.ok(Math.abs(m1[2] - m0[2]) / m0[2] < 0.01 && Math.hypot(m1[0], m1[1]) / m0[2] < 0.01, `momentum ${m0} -> ${m1}`);
  assert.ok(w.velocity(ball).z < 25, 'the ball gave up momentum');
  const c = net.counts;
  assert.ok((c.bed ?? 0) + (c.head ?? 0) >= 3, `joints broken ${JSON.stringify(c)}`);
  assert.ok((c.bed ?? 0) + (c.head ?? 0) < wall.bonds.length / 2, `the wall is not shattered: ${JSON.stringify(c)}`);
  w.free();
});

// Korswagen et al. 2020's walls, racked: the overburden first, then the top beam pushed sideways at constant speed, kept
// level and its vertical load held
async function rack({ bricks = 14, courses = 45, drift = 1e-3, seconds = 0.08, scatter = MASONRY.bondCoV, seed = 1 } = {}) {
  const R = await getRapier(), dt = 1e-5;
  const probe = brickWall({ bricks, courses, split: 2 }), Wd = probe.length, Ht = probe.height, beamPiece = probe.pieces.length;
  // (the joints scattered by the masonry's measured coefficient of variation; the contacts of pieces whose bonds have gone
  // at the residual friction, stiff, the shapes shrunk 0.1 mm)
  const wall = brickWall({ bricks, courses, split: 2, footingGlued: true, cap: 'glued', capPiece: beamPiece, scatter, seed });
  const w = createRigidWorld(R, { dt, size: 0.1, gap: 1e-4, friction: MASONRY.residualFriction, restitution: 0, contactHz: 10000 });
  w.addPieces(wall.pieces);
  const bh = 0.3, L = Float32Array.from([-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1].map((v, i) => v * [Wd / 2, bh / 2, 0.05][i % 3]));
  w.addPieces([{ local: L, c: [Wd / 2, Ht + bh / 2, 0.05], density: 360 / (Wd * bh * 0.1) }]);
  const net = w.addBonds(wall.bonds), B = w.body(beamPiece);
  B.setEnabledRotations(false, false, false, true); B.setEnabledTranslations(true, true, false, true);
  const N = 0.46e6 * Wd * 0.1, caps = net.list.map((b, i) => b.kind === 'cap' ? i : -1).filter(i => i >= 0);
  const lateral = () => caps.reduce((t, i) => t + net.state(i).force[0], 0);
  for (let s = 0; s < 0.03 / dt; s++) { B.applyImpulse({ x: 0, y: -N * Math.min(1, s * dt / 0.02) * dt, z: 0 }, true); B.setLinvel({ x: 0, y: B.linvel().y, z: 0 }, true); w.step(); }
  const x0 = B.translation().x, v = drift * Ht / seconds, curve = [];
  let firstJoint = null, firstBrick = null, bricksAt69 = null;
  for (let s = 0; s < seconds / dt; s++) {
    B.applyImpulse({ x: 0, y: -N * dt, z: 0 }, true); B.setLinvel({ x: v, y: B.linvel().y, z: 0 }, true);
    w.step();
    const d = (B.translation().x - x0) / Ht;
    for (const e of net.events) { if (e.kind === 'brick' && firstBrick === null) firstBrick = d; if ((e.kind === 'bed' || e.kind === 'head') && firstJoint === null) firstJoint = d; }
    if (s % 100 === 0) curve.push([d, lateral()]);
    if (bricksAt69 === null && d >= 0.69e-3) bricksAt69 = net.list.filter(b => b.kind === 'brick' && b.fmax > 1).length;
  }
  const out = { Wd, Ht, net, wall, curve, firstJoint, firstBrick, bricksAt69 };
  w.free();
  return out;
}

test('a clay brick shear wall racked: the lateral load measured, cracks in the mortar and not the bricks, a stepped diagonal crack', async t => {
  const { Ht, net, wall, curve, firstJoint, firstBrick, bricksAt69 } = await rack();
  const at = drift => { let best = curve[0]; for (const c of curve) if (Math.abs(c[0] - drift) < Math.abs(best[0] - drift)) best = c; return best[1]; };
  // the lateral load at their last step's drift, 0.69 per mille: their walls carried 105-113 kN there (Fig. 4)
  const F69 = at(0.69e-3);
  assert.ok(F69 > 0.8 * 110e3 && F69 < 1.2 * 110e3, `lateral load at 0.69 per mille ${F69 / 1e3} kN, measured about 110 kN`);
  // the initial stiffness: their walls' 110.4 kN/mm (Fig. 12); this model's rigid bricks and joint springs come out softer
  const K = at(0.18e-3) / (0.18e-3 * Ht);
  assert.ok(K > 0.6 * 110.4e6 && K < 1.2 * 110.4e6, `initial stiffness ${K / 1e6} kN/mm, measured 110.4`);
  // mortar fails before brick: joints break first, and up to their last step (0.69 per mille, where their bricks were
  // first cut) no brick bond breaks or even reaches its strength
  assert.ok(firstJoint !== null && (firstBrick === null || firstBrick > 0.69e-3), `first joint at ${firstJoint}, first brick at ${firstBrick}`);
  assert.equal(bricksAt69, 0);
  // the stepped diagonal crack: the joints well past their strength in the wall's body (away from the top and bottom four
  // courses, where it rocks) lie along a line 40-65 degrees from horizontal, through both bed and head joints
  const pts = net.list.map((b, i) => ((b.kind === 'bed' || b.kind === 'head') && (!b.alive || b.fmax > 5) && wall.bonds[i].at[1] > 0.25 && wall.bonds[i].at[1] < Ht - 0.25) ? [wall.bonds[i].at, b.kind] : null).filter(Boolean);
  const bed = pts.filter(p => p[1] === 'bed').length, head = pts.length - bed;
  assert.ok(pts.length > 60 && bed > 0.3 * pts.length && head > 0.3 * pts.length, `crack joints: ${bed} bed, ${head} head`);
  const mx = pts.reduce((t, p) => t + p[0][0], 0) / pts.length, my = pts.reduce((t, p) => t + p[0][1], 0) / pts.length;
  let sxx = 0, syy = 0, sxy = 0; for (const [p] of pts) { sxx += (p[0] - mx) ** 2; syy += (p[1] - my) ** 2; sxy += (p[0] - mx) * (p[1] - my); }
  const angle = Math.abs(0.5 * Math.atan2(2 * sxy, sxx - syy) * 180 / Math.PI), half = (sxx + syy) / 2, r = Math.sqrt((sxx - syy) ** 2 / 4 + sxy * sxy), spread = Math.sqrt((half - r) / (half + r));
  assert.ok(angle > 40 && angle < 65, `crack at ${angle} degrees, measured 55-56`);
  assert.ok(spread < 0.5, `the cracked joints form a band, not a cloud (minor/major ${spread})`);
  t.diagnostic(`F(0.69 per mille) ${(F69 / 1e3).toFixed(1)} kN, K ${(K / 1e6).toFixed(1)} kN/mm, first joint ${(firstJoint * 1e3).toFixed(2)} per mille, first brick ${firstBrick === null ? 'none' : (firstBrick * 1e3).toFixed(2) + ' per mille'}, crack ${angle.toFixed(0)} degrees, spread ${spread.toFixed(2)}, ${bed} bed + ${head} head joints`);
});

// Racked on past its peak, a panel fails along one stepped crack and its halves slide apart as blocks (Korswagen, Longo and
// Rots 2020, Fig. 6 and 8: one stair-case crack through bed and head joints; the micro-models of Lourenco and Rots 1997
// reproduce it with joints that soften over their fracture energies and keep their friction). The half-size of their wall
// (1.54 x 1.32 m, the same rig: both beams level, glued, 0.46 MPa held on the top), its joints' strengths scattered by the
// masonry's measured coefficient of variation (MASONRY.bondCoV) and their friction falling to the residual one measured
// (MASONRY.residualFriction), pushed 20 mm: the damage stays in one band, which opens by the drift, not spread through
// every bed joint.
test('a racked panel pushed past its peak fails along one stepped crack that opens by centimetres', { timeout: 300000 }, async t => {
  const R = await getRapier(), dt = 1e-5, bricks = 7, courses = 22, push = 0.02, speed = 0.1;
  const probe = brickWall({ bricks, courses, split: 2 }), Wd = probe.length, Ht = probe.height, beamPiece = probe.pieces.length;
  const wall = brickWall({ bricks, courses, split: 2, footingGlued: true, cap: 'glued', capPiece: beamPiece, scatter: MASONRY.bondCoV, seed: 1 });
  const w = createRigidWorld(R, { dt, size: 0.1, gap: 1e-4, friction: MASONRY.residualFriction, restitution: 0, contactHz: 10000 });
  w.addPieces(wall.pieces);
  const bh = 0.15, L = Float32Array.from([-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1].map((v, i) => v * [Wd / 2 + 0.05, bh / 2, 0.08][i % 3]));
  w.addPieces([{ local: L, c: [Wd / 2, Ht + bh / 2, 0.05], density: 7850 * 0.25 }]);
  const net = w.addBonds(wall.bonds), B = w.body(beamPiece);
  B.setEnabledRotations(false, false, false, true); B.setEnabledTranslations(true, true, false, true);
  const N = 0.46e6 * Wd * 0.1, caps = net.list.map((b, i) => b.kind === 'cap' ? i : -1).filter(i => i >= 0);
  for (let s = 0; s < 0.03 / dt; s++) { B.applyImpulse({ x: 0, y: -N * Math.min(1, s * dt / 0.02) * dt, z: 0 }, true); B.setLinvel({ x: 0, y: B.linvel().y, z: 0 }, true); w.step(); }
  const x0 = B.translation().x, y0 = B.translation().y, start = wall.pieces.map((p, k) => w.transform(k).t.x);
  let F69 = null, peak = 0;
  for (let s = 0, tt = 0; s < push / speed / dt; s++, tt += dt) {
    B.applyImpulse({ x: 0, y: -N * dt, z: 0 }, true); B.setLinvel({ x: speed * Math.min(1, tt / 0.01), y: B.linvel().y, z: 0 }, true);
    w.step();
    if (s % 20 === 0) { const F = caps.reduce((t, i) => t + net.state(i).force[0], 0), d = B.translation().x - x0; peak = Math.max(peak, F); if (F69 === null && d >= 0.69e-3 * Ht) F69 = F; }
  }
  const moved = wall.pieces.map((p, k) => w.transform(k).t.x - start[k]), drop = y0 - B.translation().y;
  // per course in the wall's body, its widest head joint: where along the course, and how wide
  const widest = [];
  for (let cj = 2; cj < courses - 2; cj++) {
    const row = wall.pieces.map((p, k) => [p.c[0], moved[k], p.course]).filter(r => r[2] === cj).sort((a, b) => a[0] - b[0]);
    let best = [0, 0]; for (let i = 0; i + 1 < row.length; i++) { const o = row[i + 1][1] - row[i][1]; if (o > best[1]) best = [(row[i][0] + row[i + 1][0]) / 2, o]; }
    widest.push([best[0], (cj + 0.5) * (Ht / courses), best[1]]);
  }
  const open = widest.filter(p => p[2] > 0.5 * push);
  assert.ok(open.length >= 0.75 * widest.length, `${open.length} of ${widest.length} courses open by more than ${push / 2 * 1e3} mm: ${widest.map(p => (p[2] * 1e3).toFixed(0)).join(' ')}`);
  // those openings line up: one diagonal, corner to corner (a line fit through them, its spread across small)
  const mx = open.reduce((t, p) => t + p[0], 0) / open.length, my = open.reduce((t, p) => t + p[1], 0) / open.length;
  let sxx = 0, syy = 0, sxy = 0; for (const p of open) { sxx += (p[0] - mx) ** 2; syy += (p[1] - my) ** 2; sxy += (p[0] - mx) * (p[1] - my); }
  const angle = Math.abs(0.5 * Math.atan2(2 * sxy, sxx - syy) * 180 / Math.PI), half = (sxx + syy) / 2, r = Math.sqrt((sxx - syy) ** 2 / 4 + sxy * sxy), spread = Math.sqrt(Math.max(0, half - r) / (half + r));
  assert.ok(angle > 25 && angle < 65 && spread < 0.2, `the openings lie along ${angle.toFixed(0)} degrees, spread ${spread.toFixed(2)}`);
  // the damage stays in that band: most bed joints never lose their bond
  const beds = net.list.filter(b => b.kind === 'bed'), gone = beds.filter(b => !b.alive).length;
  assert.ok(gone < 0.3 * beds.length, `${gone} of ${beds.length} bed bonds gone`);
  // the light-damage load is still theirs (half their walls' 105-113 kN at 0.69 per mille: half the overburden force), the
  // peak no higher than the joints' sliding bound (cohesion plus friction over the whole bed), and the top does not sink
  assert.ok(F69 > 0.8 * 55e3 && F69 < 1.2 * 55e3, `lateral load at 0.69 per mille ${(F69 / 1e3).toFixed(1)} kN, theirs scaled 52.5-56.5`);
  assert.ok(peak < (MASONRY.cohesion + MASONRY.friction * 0.46e6) * Wd * 0.1, `peak ${(peak / 1e3).toFixed(1)} kN`);
  assert.ok(drop < 0.002, `the top came down ${(drop * 1e3).toFixed(1)} mm`);
  t.diagnostic(`openings ${widest.map(p => (p[2] * 1e3).toFixed(0)).join(' ')} mm; ${angle.toFixed(0)} degrees, spread ${spread.toFixed(2)}; bed bonds gone ${gone}/${beds.length}; F(0.69 per mille) ${(F69 / 1e3).toFixed(1)} kN, peak ${(peak / 1e3).toFixed(1)} kN; top down ${(drop * 1e3).toFixed(2)} mm`);
  w.free();
});
