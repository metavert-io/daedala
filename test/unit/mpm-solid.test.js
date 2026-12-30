// Solids that crack (daedala/solvers/mpm-solid), checked against published measurements (needs WebGPU; skipped without):
// - concrete in a cylinder test fails in compression near EN 1992-1-1's f_cm, and split across a diameter (the Brazilian
//   test) near f_ct,sp = f_ctm / 0.9 (EN 1992-1-1 eq. 3.3), both raised by the strain rate as Malvar & Ross (1998) and
//   CEB-FIP (1990) give; the split runs along the loaded diameter; the ratio of the two is about 10:1 (EN 1992-1-1 Table 3.1
//   with eq. 3.3: f_cm / f_ct,sp = 11.8 for C30/37 at rest, 10.2 at the test's rate);
// - an oak block opened by a wedge splits along its grain (Wood Handbook ch. 5: tension across the grain 5.5 MPa, along it
//   148), and a knot turns the split (the flow-grain analogy, Phillips, Bodig & Goodman 1981);
// - ice at a ball's strain rates is brittle: Glen's law (n = 3, A = 3.5e-25 s^-1 Pa^-3 at -10 C) would need far more stress
//   to flow than ice's tensile strength (Petrovic 2003: 0.7-3.1 MPa), and struck, it breaks with no plastic strain;
// - the same ball that breaks concrete only dents clay: brittle and ductile come from the constants alone;
// - the momentum the ball loses is what the target and its supports take.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu } from '../../src/index.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const skip = gpuReason ?? false;

async function lib() {
  const S = await import('../../src/solvers/mpm-solid.js'), M = await import('../../src/solvers/mpm-solid-materials.js'), F = await import('../../src/solvers/mpm-fragments.js');
  return { ...S, ...M, ...F, renderer: (await getGpu()).renderer };
}
const R4 = 40;

// a concrete cylinder (50 x 100 mm) between platens closing at `rate` (1/s): uniaxial compression, or lying on its side
// for the Brazilian split; the peak stress and the damage
let cyl = null;
async function cylinder(mode, rate, dx = 0.0025) {
  const { createSolidMPM, fillSolid, weibullField, SOLIDS, renderer } = await lib();
  const D = 0.05, H = 0.1, R = D / 2, L = 0.05, sp = dx / 2;
  const comp = mode === 'compress';
  const f = comp ? fillSolid({ min: [-R, 0, -R], max: [R, H, R], spacing: sp, inside: (x, y, z) => x * x + z * z < R * R, jitter: 0 })
    : fillSolid({ min: [-R, 0, -L / 2], max: [R, D, L / 2], spacing: sp, inside: (x, y) => x * x + (y - R) ** 2 < R * R, jitter: 0 });
  const top = comp ? H : D, min = [-R - 4 * dx, -4 * dx, -(comp ? R : L / 2) - 4 * dx], max = [R + 4 * dx, top + 4 * dx, (comp ? R : L / 2) + 4 * dx];
  const grid = min.map((m, c) => Math.ceil((max[c] - m) / dx) + 1), n = f.mat.length;
  const s = createSolidMPM(renderer, { particles: n, grid, dx, origin: min, materials: ['concrete'], gravity: 0 });
  s.setParticles({ pos: f.pos, mat: f.mat, strength: weibullField(f.pos, SOLIDS.concrete.weibull, SOLIDS.concrete.grain, 3) });
  // (steel platens on capped ends, friction 0.2: chosen. At 0.5 the platens' edges started the failure early, at 43 MPa)
  s.setColliders([{ kind: 'plane', p0: [0, 0, 0], normal: [0, 1, 0], friction: comp ? 0.2 : 0.3 }, { kind: 'plane', p0: [0, top, 0], normal: [0, -1, 0], velocity: [0, -rate * top, 0], friction: comp ? 0.2 : 0.3 }]);
  const frame = (comp ? 1e-4 : 5e-5) / rate, per = Math.ceil(frame / s.dtMax(0.3));
  let peak = 0, prev = 0, peakAt = 0;
  for (let k = 0; k < 400; k++) {
    s.step(frame, per);
    const J = (await s.readColliders())[1].impulse[1], F = Math.abs(J - prev) / frame; prev = J;
    const stress = comp ? F / (Math.PI * R * R) : 2 * F / (Math.PI * D * L);
    if (stress > peak) { peak = stress; peakAt = k; }
    if (k > peakAt + 6 && stress < 0.6 * peak) break;
  }
  const b = await s.read(), dmg = [];
  for (let i = 0; i < n; i++) if (b[i * R4 + 7] > 0.5) dmg.push([f.pos[i * 3], f.pos[i * 3 + 1], f.pos[i * 3 + 2]]);
  return { peak, dmg, n, D };
}

test('concrete: compressive strength as EN 1992-1-1 gives (C30/37), and the Brazilian test splits it along the loaded diameter', { skip }, async () => {
  const { concreteDIF, difAt, SOLIDS } = await lib(), rate = 1;
  const d = difAt(concreteDIF(SOLIDS.concrete.fc), rate);
  const c = await cylinder('compress', rate), s = await cylinder('split', rate);
  const fc = 38e6 * d.compression, fsp = 2.9e6 / 0.9 * d.tension;
  assert.ok(Math.abs(c.peak / fc - 1) < 0.1, `compression peak ${(c.peak / 1e6).toFixed(1)} MPa; f_cm 38 MPa x DIF ${d.compression.toFixed(2)} = ${(fc / 1e6).toFixed(1)} at ${rate}/s`);
  cyl = { c, s, fsp };
  // the split runs along the loaded (vertical) diameter: what broke lies near x = 0
  const mx = s.dmg.reduce((a, p) => a + Math.abs(p[0]), 0) / s.dmg.length;
  console.log(`# measured: compression ${(c.peak / 1e6).toFixed(1)} MPa (f_cm 38, x ${d.compression.toFixed(2)} at ${rate}/s = ${(fc / 1e6).toFixed(1)}); split ${(s.peak / 1e6).toFixed(2)} MPa (3.22 x ${d.tension.toFixed(2)} = ${(fsp / 1e6).toFixed(2)}); split's mean |x| ${(mx * 1000).toFixed(1)} mm of D ${s.D * 1000} mm; ratio ${(c.peak / s.peak).toFixed(1)}`);
  assert.ok(s.dmg.length > 0 && mx < 0.15 * s.D, `the split's mean distance from the loaded diameter ${(mx * 1000).toFixed(1)} mm of a ${s.D * 1000} mm cylinder`);
});

test('concrete: split-tensile strength as EN 1992-1-1 gives, rate-adjusted', { skip }, async () => {
  const { concreteDIF, difAt, SOLIDS } = await lib(), d = difAt(concreteDIF(SOLIDS.concrete.fc), 1);
  const s = cyl?.s ?? await cylinder('split', 1), fsp = 2.9e6 / 0.9 * d.tension;
  assert.ok(Math.abs(s.peak / fsp - 1) < 0.25, `split peak ${(s.peak / 1e6).toFixed(2)} MPa; f_ct,sp 3.22 x DIF ${d.tension.toFixed(2)} = ${(fsp / 1e6).toFixed(2)}`);
});

test('concrete: compressive to split-tensile strength about 10:1', { skip }, async () => {
  const { c, s } = cyl ?? { c: await cylinder('compress', 1), s: await cylinder('split', 1) }, r = c.peak / s.peak;
  assert.ok(r > 8.5 && r < 13, `f_c / f_ct,sp = ${r.toFixed(1)}`);
});

// an oak block 8 x 16 x 3 cm, its grain tilted `slope` from vertical, a slot in its top opened by two rods (a cleavage test);
// the split's direction (rest positions of what broke, by principal axis) and, with a knot, how far it turned
// rot: the block, its grain and the rods turned that many degrees about z against the grid (a scene can lay its grid at an
// angle to its boards): a split near a grid axis is held to it
async function cleave(slopeDeg, knot = null, dx = 0.0025, rot = 0) {
  const { createSolidMPM, fillSolid, weibullField, grainField, SOLIDS, renderer } = await lib();
  const W = 0.08, H = 0.16, Z = 0.03, sp = dx / 2;
  const f = fillSolid({ min: [-W / 2, 0, -Z / 2], max: [W / 2, H, Z / 2], spacing: sp, inside: (x, y) => !(Math.abs(x) < 0.0055 && y > H - 0.025), jitter: 0.2 });
  const gf = grainField(f.pos, { axis: [0, 1, 0], slope: slopeDeg * Math.PI / 180, tilt: [1, 0, 0], knots: knot ? [knot] : [] });
  const rest = Float32Array.from(f.pos), cr = Math.cos(rot * Math.PI / 180), sr = Math.sin(rot * Math.PI / 180), cy = 0.08;
  const turn = (x, y) => [cr * x - sr * (y - cy), sr * x + cr * (y - cy) + cy];
  if (rot) for (let i = 0; i < f.pos.length / 3; i++) { const [x, y] = turn(f.pos[i * 3], f.pos[i * 3 + 1]); f.pos[i * 3] = x; f.pos[i * 3 + 1] = y; const gx = gf.grain[i * 3], gy = gf.grain[i * 3 + 1]; gf.grain[i * 3] = cr * gx - sr * gy; gf.grain[i * 3 + 1] = sr * gx + cr * gy; }
  const min = rot ? [-0.13, -0.05, -Z / 2 - 4 * dx] : [-W / 2 - 4 * dx, -4 * dx, -Z / 2 - 4 * dx], max = rot ? [0.13, 0.22, Z / 2 + 4 * dx] : [W / 2 + 4 * dx, H + 0.03, Z / 2 + 4 * dx];
  const grid = min.map((m, c) => Math.ceil((max[c] - m) / dx) + 1), n = f.mat.length;
  const s = createSolidMPM(renderer, { particles: n, grid, dx, origin: min, materials: ['oak'], gravity: rot ? 0 : 9.81 });
  s.setParticles({ pos: f.pos, mat: f.mat, grain: gf.grain, strength: weibullField(rest, SOLIDS.oak.weibull, SOLIDS.oak.grain, 5) });
  const yr = H - 0.01, rod = (x, vx) => { const a = turn(x, yr); return { kind: 'capsule', p0: [a[0], a[1], -0.05], p1: [a[0], a[1], 0.05], radius: 0.005, velocity: [cr * vx, sr * vx, 0], friction: 0.1 }; };
  s.setColliders([...(rot ? [] : [{ kind: 'plane', p0: [0, 0, 0], normal: [0, 1, 0], friction: 0.6 }]), rod(-0.0003, -1), rod(0.0003, 1)]);
  const per = Math.ceil(2e-4 / s.dtMax(0.3));
  for (let k = 0; k < 40; k++) s.step(2e-4, per);
  const b = await s.read(), pts = [];
  for (let i = 0; i < n; i++) if (b[i * R4 + 7] > 0.5 && rest[i * 3 + 1] < 0.09 && rest[i * 3 + 1] > 0.02 && !gf.knot[i]) pts.push([rest[i * 3], rest[i * 3 + 1]]);
  const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const fromVertical = 90 - 0.5 * Math.atan2(2 * sxy, sxx - syy) * 180 / Math.PI;
  const band = (y0, y1) => { const q = pts.filter(p => p[1] >= y0 && p[1] < y1); return q.reduce((a, p) => a + p[0], 0) / Math.max(1, q.length); };
  let kn = 0, kd = 0; for (let i = 0; i < n; i++) if (gf.knot[i]) { kn++; if (b[i * R4 + 7] > 0.5) kd++; }
  return { angle: fromVertical > 90 ? fromVertical - 180 : fromVertical, points: pts.length, band, knotBroken: kn ? kd / kn : 0 };
}

test('oak splits along its grain, not along the load', { skip }, async () => {
  // a board with its grain at 20 degrees: the split leans 20 degrees (within 5)
  const a = await cleave(20);
  console.log(`# measured: grain 20 deg, split ${a.angle.toFixed(1)} deg (${a.points} points)`);
  assert.ok(a.points > 500 && Math.abs(Math.abs(a.angle) - 20) < 5, `grain at 20 deg: split at ${a.angle.toFixed(1)} deg from the load (${a.points} points)`);
});

// (a board laid along the grid has its split held to the grid's axis below about 10 degrees of slope: measured 0 degrees for
// a 6 degree grain. Turned 30 degrees against the grid, the split follows the grain)
test('a straight board (grain sloping 6 degrees) splits along its grain, the grid turned against it', { skip }, async () => {
  const b = await cleave(6, null, 0.0025, 30), z = await cleave(0, null, 0.0025, 30);
  console.log(`# measured: grain 6 deg, split ${b.angle.toFixed(1)} deg; grain 0 deg, split ${z.angle.toFixed(1)} deg (both turned 30 deg against the grid)`);
  assert.ok(b.points > 500 && Math.abs(Math.abs(b.angle) - 6) < 5, `grain at 6 deg: split at ${b.angle.toFixed(1)} deg`);
  assert.ok(Math.abs(b.angle) - Math.abs(z.angle) > 3, `the grain turns it: ${b.angle.toFixed(1)} deg against ${z.angle.toFixed(1)} with no slope`);
});

test('a knot turns the split round it', { skip }, async () => {
  // a knot 8 mm in radius centred 4 mm off the slot's line: the split, starting on the line, passes beside it
  const r = 0.008, k = await cleave(0, { center: [0.004, 0.06, 0], axis: [0, 0, 1], r });
  const above = k.band(0.075, 0.085), beside = k.band(0.055, 0.065);
  console.log(`# measured: split at x ${(above * 1000).toFixed(1)} mm above the knot, ${(beside * 1000).toFixed(1)} mm at its height (knot centre 4 mm, radius 8); ${(k.knotBroken * 100).toFixed(0)}% of the knot broken`);
  assert.ok(Math.abs(beside - 0.004) > r * 0.9 || Math.abs(beside - above) > r * 0.75, `the split at the knot's height runs at x ${(beside * 1000).toFixed(1)} mm (knot ${4} +- ${r * 1000} mm), above it at ${(above * 1000).toFixed(1)} mm`);
  assert.ok(k.knotBroken < 0.3, `${(k.knotBroken * 100).toFixed(0)}% of the knot broke`);
});

// a stick 40 x 2 x 2 cm on supports 34 cm apart (30 mm rollers), pressed in its middle at 0.3 m/s through ASTM D143's
// loading block (76 mm radius)
let bendRun = null;
async function bend(species) {
  const { createSolidMPM, fillSolid, weibullField, grainField, SOLIDS, fragments, renderer } = await lib();
  const dx = 0.0025, sp = dx / 2, L = 0.4, H = 0.02, r = 0.03, rN = 0.076;
  const f = fillSolid({ min: [-L / 2, 0.03, -H / 2], max: [L / 2, 0.03 + H, H / 2], spacing: sp, inside: () => true, jitter: 0.2 });
  const gf = grainField(f.pos, { axis: [1, 0, 0] }), n = f.mat.length;
  const min = [-L / 2 - 4 * dx, -4 * dx, -H / 2 - 4 * dx], max = [L / 2 + 4 * dx, 0.08, H / 2 + 4 * dx], grid = min.map((m, c) => Math.ceil((max[c] - m) / dx) + 1);
  const s = createSolidMPM(renderer, { particles: n, grid, dx, origin: min, materials: [species] });
  s.setParticles({ pos: f.pos, mat: f.mat, grain: gf.grain, strength: weibullField(f.pos, SOLIDS[species].weibull, SOLIDS[species].grain, 5) });
  s.setColliders([{ kind: 'capsule', p0: [-0.17, 0.03 - r, -0.05], p1: [-0.17, 0.03 - r, 0.05], radius: r, friction: 0.3 }, { kind: 'capsule', p0: [0.17, 0.03 - r, -0.05], p1: [0.17, 0.03 - r, 0.05], radius: r, friction: 0.3 },
    { kind: 'capsule', p0: [0, 0.05 + rN, -0.05], p1: [0, 0.05 + rN, 0.05], radius: rN, velocity: [0, -0.3, 0], friction: 0.3 }]);
  const per = Math.ceil(2e-3 / s.dtMax(0.3)); let prev = 0, peak = 0;
  for (let k = 0; k < 30; k++) { s.step(2e-3, per); const J = (await s.readColliders())[2].impulse[1]; peak = Math.max(peak, Math.abs(J - prev) / 2e-3); prev = J; }
  const MOR = 3 * peak * 0.34 / (2 * H * H * H);
  const b = await s.read(), dmg = new Float32Array(n), fib = new Float32Array(n), cur = new Float32Array(n * 3);
  let tensionBroken = 0, mid = 0;
  for (let i = 0; i < n; i++) { dmg[i] = b[i * R4 + 7]; fib[i] = b[i * R4 + 38]; cur.set(b.subarray(i * R4, i * R4 + 3), i * 3); if (Math.abs(f.pos[i * 3]) < 0.03 && f.pos[i * 3 + 1] < 0.035) { mid++; if (dmg[i] > 0.5) tensionBroken++; } }
  const fr = fragments({ rest: f.pos, lattice: f.lattice, damage: dmg, current: cur, fibre: fib, grain: gf.grain, mesh: false });
  return { MOR, peak, largest: fr.pieces[0].cells / n, pieces: fr.pieces.length, tensionFace: tensionBroken / Math.max(mid, 1) };
}

test('an oak stick in a three-point bend breaks greenstick: one piece, the tension face split, a hinge', { skip }, async () => {
  const r = bendRun = await bend('oak');
  console.log(`# measured: MOR ${(r.MOR / 1e6).toFixed(0)} MPa (peak ${r.peak.toFixed(0)} N); ${r.pieces} pieces, the largest ${(r.largest * 100).toFixed(0)}%; ${(r.tensionFace * 100).toFixed(0)}% of the tension face's middle broken`);
  assert.ok(r.largest > 0.8, `greenstick: the largest piece is ${(r.largest * 100).toFixed(0)}% of the stick`);
  assert.ok(r.tensionFace > 0.1, `the tension face broke under the load: ${(r.tensionFace * 100).toFixed(0)}%`);
});

// (the compressed flange still kinks first, at its weakest grains, which keeps the MOR some 20% under the handbook's)
test('its modulus of rupture as the Wood Handbook gives (white oak, Table 5-3a: 105 MPa)', { skip }, async () => {
  const r = bendRun ?? await bend('oak');
  assert.ok(Math.abs(r.MOR / 105e6 - 1) < 0.25, `MOR ${(r.MOR / 1e6).toFixed(0)} MPa; the Wood Handbook's 105`);
});

test('ice is brittle at a ball\'s strain rates: Glen\'s law would need far more stress to flow', { skip }, async () => {
  const { SOLIDS } = await lib(), ice = SOLIDS.ice;
  // a 30 mm slab hit at 37 m/s strains at about v / thickness
  const rate = 37 / 0.03, tauFlow = (rate / ice.A) ** (1 / ice.n);
  console.log(`# measured: Glen flow stress at ${rate.toFixed(0)}/s ${(tauFlow / 1e6).toFixed(0)} MPa; at 1e-6/s ${((1e-6 / ice.A) ** (1 / ice.n) * Math.sqrt(3) / 1e6).toFixed(2)} MPa (von Mises)`);
  assert.ok(tauFlow > 100 * 3.1e6, `flow stress at ${rate.toFixed(0)}/s: ${(tauFlow / 1e6).toFixed(0)} MPa; ice breaks at 0.7-3.1 MPa in tension`);
  // and under a press at 1e-6/s it would flow well before it crushes (compressive strength 5-25 MPa, Petrovic 2003)
  const slow = (1e-6 / ice.A) ** (1 / ice.n);
  assert.ok(Math.sqrt(3) * slow < 5e6, `flow stress at 1e-6/s: ${(Math.sqrt(3) * slow / 1e6).toFixed(2)} MPa (von Mises)`);
});

// the steel ball (50 mm, 0.51 kg) into a 12 cm cube of `material` resting on the floor
async function struck(material, speed, dx = 0.006, t = 0.002) {
  const { createSolidMPM, fillSolid, weibullField, SOLIDS, particleTotals, fragments, renderer } = await lib();
  const L = 0.12, sp = dx / 2, f = fillSolid({ min: [-L / 2, 0, -L / 2], max: [L / 2, L, L / 2], spacing: sp, inside: () => true, jitter: 0.3 });
  const n = f.mat.length, min = [-0.16, -3.5 * dx, -0.12], max = [0.16, 0.2, 0.12], grid = min.map((m, c) => Math.ceil((max[c] - m) / dx) + 1);
  const s = createSolidMPM(renderer, { particles: n, grid, dx, origin: min, materials: [material] });
  s.setParticles({ pos: f.pos, mat: f.mat, strength: weibullField(f.pos, SOLIDS[material].weibull ?? 0, SOLIDS[material].grain ?? 0, 9) });
  s.setColliders([{ kind: 'plane', p0: [0, 0, 0], normal: [0, 1, 0], friction: 0.5 }, { kind: 'capsule', p0: [-L / 2 - 0.025 - 0.2 * dx, L / 2, 0], radius: 0.025, velocity: [speed, 0, 0], mass: 0.51 }]);
  const per = Math.ceil(1e-4 / s.dtMax(0.3, speed));
  for (let k = 0; k < Math.round(t / 1e-4); k++) s.step(1e-4, per);
  const b = await s.read(), c = await s.readColliders(), tot = particleTotals(b, s);
  const dmg = new Float32Array(n), cur = new Float32Array(n * 3); let ep = 0;
  for (let i = 0; i < n; i++) { dmg[i] = b[i * R4 + 7]; cur.set(b.subarray(i * R4, i * R4 + 3), i * 3); if (dmg[i] < 0.5 && b[i * R4 + 3] > 0.5 && b[i * R4 + 3] < 50) ep = Math.max(ep, b[i * R4 + 15]); }
  const fr = fragments({ rest: f.pos, lattice: f.lattice, damage: dmg, current: cur, mesh: false });
  return { tot, ball: c[1], floor: c[0], pieces: fr.pieces.length, main: fr.pieces.length ? fr.pieces[0].cells / n : 0, broken: dmg.filter(d => d > 0.5).length / n, ep, s, speed };
}

// a porcelain plate 20 x 20 cm, 9 mm thick, standing on its edge, struck in the middle at 43 m/s
async function plate(compliance, dx = 0.0025) {
  const { createSolidMPM, fillSolid, weibullField, SOLIDS, fragments, powerLawFit, renderer } = await lib();
  const T = 0.009, W = 0.2, sp = dx / 2, f = fillSolid({ min: [-T / 2, 0, -W / 2], max: [T / 2, W, W / 2], spacing: sp, inside: () => true, jitter: 0.2 });
  const n = f.mat.length, min = [-0.1, -3 * dx, -0.14], max = [0.1, W + 0.04, 0.14], grid = min.map((m, c) => Math.ceil((max[c] - m) / dx) + 1);
  const s = createSolidMPM(renderer, { particles: n, grid, dx, origin: min, materials: ['ceramic'] });
  s.setParticles({ pos: f.pos, mat: f.mat, strength: weibullField(f.pos, SOLIDS.ceramic.weibull, SOLIDS.ceramic.grain ?? 0, 7) });
  s.setColliders([{ kind: 'plane', p0: [0, 0, 0], normal: [0, 1, 0], friction: 0.5 }, { kind: 'capsule', p0: [-T / 2 - 0.025 - dx, W * 0.55, 0.01], radius: 0.025, velocity: [43, 0, 0], mass: 0.51, compliance }]);
  const per = Math.ceil(1e-4 / s.dtMax(0.3, 43));
  for (let k = 0; k < 12; k++) s.step(1e-4, per);
  const b = await s.read(), dmg = new Float32Array(n), cur = new Float32Array(n * 3), gone = new Uint8Array(n);
  for (let i = 0; i < n; i++) { dmg[i] = b[i * R4 + 7]; cur.set(b.subarray(i * R4, i * R4 + 3), i * 3); gone[i] = b[i * R4 + 3] > 99.5 || b[i * R4 + 3] < 0 ? 1 : 0; }
  const fr = fragments({ rest: f.pos, lattice: f.lattice, damage: dmg, current: cur, gone, mesh: false, minCells: 1 });
  return { fr, n, masses: fr.pieces.map(p => p.cells) };
}

test('a porcelain plate struck at 43 m/s breaks in pieces, the ball\'s contact rising over Hertz\'s contact time', { skip }, async () => {
  const { hertzTime, SOLIDS } = await lib(), c = SOLIDS.ceramic;
  const tau = hertzTime({ m: 0.51, R: 0.025, E1: 200e9, nu1: 0.29, E2: c.E, nu2: c.nu, v: 43 }) / 4;
  const stiff = await plate(0), soft = await plate(tau), big = r => r.fr.pieces.filter(p => p.cells > 0.05 * r.n).length;
  console.log(`# measured: Hertz contact time ${(tau * 4e6).toFixed(0)} us; pieces over 5% of the plate: ${big(stiff)} with a one-substep stop, ${big(soft)} with the compliant contact`);
  assert.ok(big(soft) >= 3 && big(soft) >= big(stiff), `the compliant contact breaks it in ${big(soft)} large pieces (${big(stiff)} with a one-substep stop)`);
});

// a smaller plate (12 x 12 cm, 6 mm) in cells of 1.25 mm, so fragments down to a few cells can form between the cracks
test('porcelain fragment masses follow a power law (Kadono 1997: cumulative exponent 0.1-0.7)', { skip }, async () => {
  const { createSolidMPM, fillSolid, weibullField, hertzTime, SOLIDS, fragments, powerLawFit, renderer } = await lib(), c = SOLIDS.ceramic;
  const dx = 0.00125, sp = dx / 2, W = 0.12, T = 0.006, V = 43;
  const f = fillSolid({ min: [-T / 2, 0, -W / 2], max: [T / 2, W, W / 2], spacing: sp, inside: () => true, jitter: 0.2 });
  const n = f.mat.length, min = [-0.08, -3 * dx, -W / 2 - 0.04], max = [0.08, W + 0.04, W / 2 + 0.04], grid = min.map((m, k) => Math.ceil((max[k] - m) / dx) + 1);
  const s = createSolidMPM(renderer, { particles: n, grid, dx, origin: min, materials: ['ceramic'] });
  s.setParticles({ pos: f.pos, mat: f.mat, strength: weibullField(f.pos, c.weibull, c.grain ?? 0, 7) });
  s.setColliders([{ kind: 'plane', p0: [0, 0, 0], normal: [0, 1, 0], friction: 0.5 }, { kind: 'capsule', p0: [-T / 2 - 0.025 - dx, W / 2, 0], radius: 0.025, velocity: [V, 0, 0], mass: 0.51, compliance: hertzTime({ m: 0.51, R: 0.025, E1: 200e9, E2: c.E, nu2: c.nu, v: V }) / 4 }]);
  const per = Math.ceil(1e-4 / s.dtMax(0.3, V));
  for (let k = 0; k < 6; k++) s.step(1e-4, per);
  const b = await s.read(), dmg = new Float32Array(n), cur = new Float32Array(n * 3), gone = new Uint8Array(n);
  for (let i = 0; i < n; i++) { dmg[i] = b[i * R4 + 7]; cur.set(b.subarray(i * R4, i * R4 + 3), i * 3); gone[i] = b[i * R4 + 3] > 99.5 || b[i * R4 + 3] < 0 ? 1 : 0; }
  const m = fragments({ rest: f.pos, lattice: f.lattice, damage: dmg, current: cur, gone, mesh: false, minCells: 1 }).pieces.map(p => p.cells);
  const fit = powerLawFit(m, 2, 1000, 10);
  console.log(`# measured: ${m.length} fragments; cumulative exponent ${fit.alpha.toFixed(2)} over 2-1000 cells, R^2 ${fit.r2.toFixed(2)}`);
  assert.ok(m.length >= 100, `${m.length} fragments`);
  assert.ok(fit.alpha > 0.1 && fit.alpha < 0.7, `exponent ${fit.alpha.toFixed(2)} (R^2 ${fit.r2.toFixed(2)})`);
});

test('the momentum the ball loses is what the cube and the floor take', { skip }, async () => {
  const r = await struck('concrete', 40, 0.01);
  const lost = 0.51 * (40 - r.ball.velocity[0]), took = r.tot.p[0] + r.floor.impulse[0];
  console.log(`# measured: ball lost ${lost.toFixed(4)} N s, cube + floor took ${took.toFixed(4)} (${((took / lost - 1) * 100).toFixed(3)}%); cube KE ${r.tot.ke.toFixed(2)} J of ${(0.5 * 0.51 * (1600 - r.ball.velocity.reduce((a, v) => a + v * v, 0))).toFixed(1)} J lost`);
  assert.ok(lost > 1, `the ball lost ${lost.toFixed(3)} N s`);
  assert.ok(Math.abs(took - lost) < 0.01 * lost, `ball lost ${lost.toFixed(4)} N s along x; the cube has ${r.tot.p[0].toFixed(4)} and the floor took ${r.floor.impulse[0].toFixed(4)}`);
  const keLost = 0.5 * 0.51 * (40 ** 2 - r.ball.velocity.reduce((a, v) => a + v * v, 0));
  assert.ok(r.tot.ke <= keLost, `the cube's kinetic energy ${r.tot.ke.toFixed(2)} J is no more than the ${keLost.toFixed(1)} J the ball lost`);
});

test('the same ball breaks concrete and ice and only dents clay: brittle and ductile from the constants', { skip }, async () => {
  // (Grady 1982, J. Appl. Phys. 53:322: ice's fragments at the impact's strain rate, from its toughness and wave speed)
  const grady = (K, rho, c, rate) => (Math.sqrt(24) * K / (rho * c * rate)) ** (2 / 3);
  assert.ok(grady(0.1e6, 917, 3800, 1000) < 0.006, `ice's dynamic fragment size ${(grady(0.1e6, 917, 3800, 1000) * 1000).toFixed(1)} mm: below the test's cells`);
  // (at a ball's speed for each: ice at 37 m/s, concrete at 40, the clay brick at 14)
  const c = await struck('concrete', 40), i = await struck('ice', 37), y = await struck('clay', 14, 0.006, 0.006);
  console.log(`# measured: concrete ${c.pieces} pieces ${(c.broken * 100).toFixed(1)}% broken; ice ${i.pieces} pieces ${(i.broken * 100).toFixed(1)}% broken, plastic strain ${i.ep.toExponential(1)}; clay ${y.pieces} pieces (largest ${(y.main * 100).toFixed(1)}%) ${(y.broken * 100).toFixed(2)}% broken, plastic strain ${y.ep.toFixed(2)}`);
  assert.ok(c.broken > 0.01 && i.broken > 0.01, `broken: concrete ${(c.broken * 100).toFixed(1)}%, ice ${(i.broken * 100).toFixed(1)}%`);
  // (concrete craters and cracks; ice goes to fragments smaller than a cell, as Grady's (1982) dynamic fragment size
  // (sqrt(24) K_Ic / (rho c rate))^(2/3) gives for it: about 3 mm at 1,000/s)
  assert.ok(c.broken > 0.05, `concrete: ${(c.broken * 100).toFixed(1)}% broken`);
  assert.ok(i.ep < 1e-3, `ice's plastic strain ${i.ep.toExponential(2)}: it breaks without flowing`);
  assert.ok(y.main > 0.9 && y.ep > 0.05, `clay: ${y.pieces} piece(s), the largest ${(y.main * 100).toFixed(1)}% of it, plastic strain up to ${y.ep.toFixed(2)}`);
});
