// glass-bottle: a sealed refillable bottle of water burst by its internal pressure, against what is measured. It bursts at
// the pressure whose hoop stress p r / t is the glass's strength: 3.8 MPa, within the 2.8-4.0 MPa at which refillable
// bottles of its size burst (Mueller-Simon and Barklage-Hilgefort, Glastech. Ber. 62, 1989); its crack forks first at the
// mirror radius (A_b / sigma)^2 from the origin (Quinn, NIST SP 960-16e2, 2016, section 7.3) and runs no faster than the
// terminal crack speed; its pieces weigh what the bottle did; the water leaves at Joukowsky's u = p / (rho c).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bottleShape, burstPressure, bottleFracture, bottlePieces, burstKinematics, burstSpray, WATER } from '../../src/solvers/glass-bottle.js';
import { SODA_LIME } from '../../src/solvers/glass-cracks.js';

const S = bottleShape();

test('a litre bottle of water bursts where the hoop stress reaches the glass\'s strength, at the pressure such bottles burst at', () => {
  assert.ok(S.volume > 0.8e-3 && S.volume < 1.0e-3, `${S.volume * 1000} L`);
  const p = burstPressure({ strength: S.strength, R: S.R, wall: S.wall });
  assert.ok(Math.abs(p * (S.R - S.wall / 2) / S.wall - S.strength) < 1, 'p r / t is the strength');
  assert.ok(p >= 2.8e6 && p <= 4.0e6, `${p / 1e6} MPa`);
});

test('the crack forks first at the mirror radius, and no tip runs faster than the terminal crack speed', () => {
  const fr = bottleFracture({ shape: S, seed: 5 });
  const rb = (SODA_LIME.KB / S.strength) ** 2, at = fr.stats.firstFork.at;
  assert.ok(at >= rb && at <= rb + 0.0012 + 3 * 0.0015, `first fork ${at * 1000} mm, mirror ${rb * 1000} mm`);
  assert.ok(fr.stats.vMax <= SODA_LIME.vT + 1e-9);
  // each crack's own path at the terminal speed
  for (const c of fr.cracks.filter(c => c.len > 0.01)) { const P = c.pts, dt = P[P.length - 1] - P[2]; assert.ok(Math.abs(c.len / dt - SODA_LIME.vT) / SODA_LIME.vT < 0.02, `${c.len / dt} m/s`); }
  // it forks again as it runs, and the stress it runs on falls as the water lets go
  assert.ok(fr.stats.forks > 20 && fr.shards.length > 40, `${fr.stats.forks} forks, ${fr.shards.length} pieces`);
});

test('the pieces weigh what the bottle did; the water leaves at Joukowsky\'s speed, the spray from the cracks as they open', () => {
  const fr = bottleFracture({ shape: S, seed: 5 }), pieces = bottlePieces(fr, S, { centre: [0, 1, 0] });
  const m = pieces.reduce((a, p) => a + p.mass, 0);
  assert.ok(Math.abs(m - S.glassMass) / S.glassMass < 0.05, `${m} kg of ${S.glassMass}`);
  assert.equal(pieces.filter(p => p.kind === 'base').length, 1); assert.equal(pieces.filter(p => p.kind === 'neck').length, 1);
  const K = burstKinematics(S), p = burstPressure({ strength: S.strength, R: S.R, wall: S.wall });
  assert.ok(Math.abs(K.uJ - p / (WATER.rho * WATER.c)) < 1e-12 && K.uJ > 2 && K.uJ < 3.5, `u ${K.uJ} m/s`);
  // the energy it holds at the burst is the work the pressure did on it, water pumped in to that pressure (within 3 %)
  const work = p * p * S.volume / 2 * (1 / WATER.K + (2.5 - 2 * SODA_LIME.nu) * S.Rm / (SODA_LIME.E * S.wall));
  assert.ok(Math.abs(K.Ewater + K.Eglass - work) / work < 0.03, `${K.Ewater + K.Eglass} J of ${work} J`);
  const spray = burstSpray(fr, S, { centre: [0, 1, 0], count: 500, uJ: K.uJ });
  for (const d of spray) { const s = Math.hypot(...d.v); assert.ok(s >= 0.6 * K.uJ * 0.99 && s <= 1.4 * K.uJ * 1.12, `${s}`); assert.ok(d.t >= 0 && d.t <= fr.stats.tLast + 1e-9); }
});

test('a short, weak bottle, whose two first cracks turn round it before they fork, breaks in whole pieces as well', () => {
  const fr = bottleFracture({ shape: bottleShape({ body: 0.1 }), strength: 1e7, seed: 5 });
  assert.ok(fr.cracks.slice(0, 2).every(c => c.kind === 'ring'), 'both first cracks ran to the ends and turned');
  assert.ok(fr.shards.length > 1, `${fr.shards.length} pieces`);
  for (const s of fr.shards) for (const k of ['front', 'back', 'times']) assert.ok(Array.from(s[k]).every(Number.isFinite), `${k}: ${s[k]}`);
  for (const l of fr.lines) assert.ok(Array.from(l.pts).every(Number.isFinite), l.kind);
});
