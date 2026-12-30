// A windy sea's slopes in one account (solvers/slopes.js, nodes/sea.js slopeAccount, windwaves' slopes: 'measured-tail'): the spectrum's own
// total beside Cox and Munk's; the waves as drawn, read as a shader reads them at three distances, with the slopes left to the shading:
// what was measured; no floor under it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windModes } from '../../src/solvers/windwaves.js';
import { slopeMaps, readMap } from './_windmaps.js';
import { coxMunk, spectrumSlopes, slopeShare, slopeAccount, cascadeSlopeVariance } from '../../src/nodes/sea.js';

const heading = 265 * Math.PI / 180, SEA = { heading, fetch: 2000, cutoff: 8, seed: 5, size: 256, cascades: 4 };

test("the spectrum: Elfouhaily et al.'s total slope beside Cox and Munk's at 5, 7 and 10 m/s, and its shares add up", () => {
  for (const U of [5, 7, 10]) { const s = spectrumSlopes(U), all = s.up + s.cross; assert.ok(Math.abs(all / coxMunk(U).total - 1) < 0.2, `${U} m/s: ${all} beside ${coxMunk(U).total}`); }
  const cuts = [Infinity, 8, 0.375, 0.018, 0], parts = cuts.slice(1).map((to, i) => slopeShare(7, 2000, cuts[i], to));
  for (const k of ['up', 'cross']) assert.ok(Math.abs(parts.reduce((a, p) => a + p[k], 0) - 1) < 2e-3);
});

const drawnOf = m => (m.__sv ??= cascadeSlopeVariance(m, true));
const step = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };

test('drawn and spread together are the slopes measured, near, at a hundred metres and at the horizon', () => {
  const m = windModes({ ...SEA, wind: 7, slopes: 'measured-tail' }), acc = slopeAccount({}, { modes: m }), maps = [3, 40, 311].map(t => slopeMaps(m, t)), cw = Math.cos(heading), sw = Math.sin(heading);
  assert.ok(acc.exact && acc.rest.up > 0 && acc.rest.cross > 0);
  let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const report = [];
  for (const [name, fp] of [['near', 0.004], ['a hundred metres', 0.12], ['horizon', 5]]) {
    // (chopSlope's own weights; the maps read between their texels, at many places)
    const ws = m.bands.map(b => { const shortest = 2 * Math.PI / b.to, middle = 2 * Math.PI / Math.sqrt(b.from * b.to); return step(middle * 0.5, shortest * 0.5, fp); });
    let up = 0, cross = 0, n = 0;
    for (const mp of maps) for (let i = 0; i < 20000; i++) {
      const X = rnd() * 2000, Z = rnd() * 2000; let a = 0, b = 0;
      m.bands.forEach((bd, c) => {
        if (!ws[c]) return;
        a += ws[c] * readMap(mp[c][0], bd, X, Z); b += ws[c] * readMap(mp[c][1], bd, X, Z);
      });
      up += (a * cw + b * sw) ** 2; cross += (b * cw - a * sw) ** 2; n++;
    }
    // (what the shading is handed: undrawnSlopes, measured less the cascades' variance at their weights)
    const shown = m.bands.reduce((s, _, c) => { const k = drawnOf(m)[c]; return [s[0] + k.up * ws[c] ** 2, s[1] + k.cross * ws[c] ** 2]; }, [0, 0]);
    const spread = [acc.measured.up - shown[0], acc.measured.cross - shown[1]], total = up / n + cross / n + spread[0] + spread[1], want = acc.measured.up + acc.measured.cross;
    report.push(`${name}: drawn ${(up / n).toFixed(4)}/${(cross / n).toFixed(4)}, spread ${spread.map(x => x.toFixed(4)).join('/')}, total ${(total / want).toFixed(3)} of the measured`);
    assert.ok(Math.abs(total / want - 1) < 0.05, report.at(-1));
  }
  console.log(report.join('\n'));
});

test("measured-tail: the growth law's height and long waves kept, the short ones the published spectrum's", () => {
  const TAU = Math.PI * 2, a = windModes({ ...SEA, wind: 7 }), b = windModes({ ...SEA, wind: 7, slopes: 'measured-tail' }); assert.equal(a.slopes, null); assert.throws(() => windModes({ ...SEA, slopes: 'steep' }), /measured/);
  const sum = v => v.reduce((x, y) => x + y, 0);
  // (JONSWAP 1973's height for this wind and fetch: g^2 m0 / U^4 = 1.6e-7 g F / U^2)
  const law = 4 * Math.sqrt(1.6e-7 * 9.81 * 2000 / 49) * 49 / 9.81; assert.ok(Math.abs(4 * Math.sqrt(sum(a.lattice)) / law - 1) < 0.01);
  assert.ok(Math.abs(4 * Math.sqrt(sum(b.lattice)) / law - 1) < 0.05, `${4 * Math.sqrt(sum(b.lattice))} beside ${law} m`);
  for (const [i, x] of b.expected.entries()) assert.ok(Math.abs(b.lattice[i] / x - 1) < 0.1, `band ${i}: its modes ${b.lattice[i]}, the spectrum ${x}`);
  const part = (m, from, to) => { let up = 0, cross = 0, e2 = 0; const cw = Math.cos(heading), sw = Math.sin(heading); for (let e = 0; e < m.w.length; e++) { const k = Math.hypot(m.kx[e], m.kz[e]); if (!m.w[e] || k < TAU / from || k >= TAU / to) continue; const P = 2 * (m.h0[e * 4] ** 2 + m.h0[e * 4 + 1] ** 2); e2 += P; up += P * (m.kx[e] * cw + m.kz[e] * sw) ** 2; cross += P * (m.kz[e] * cw - m.kx[e] * sw) ** 2; } return { up, cross, e2 }; };
  assert.ok(Math.abs(part(b, 8, 3).e2 / part(a, 8, 3).e2 - 1) < 0.02);
  for (const [from, to] of [[0.8, 0.375], [0.375, 0.109], [0.109, 0.02]]) { const got = part(b, from, to), want = spectrumSlopes(7, 2000, from, to); for (const k of ['up', 'cross']) assert.ok(Math.abs(got[k] / want[k] - 1) < 0.12, `${from} to ${to} m ${k}: ${got[k]} beside ${want[k]}`); }
});

test('a rest below nothing is an error, not a floor', () => {
  const m = windModes({ ...SEA, wind: 7, slopes: 'measured-tail' });
  assert.throws(() => slopeAccount({}, { modes: { ...m, h0: m.h0.map(x => x * 1.5) } }), /more slope than was measured/);
});

test('light turned on its way in by ripples too small to draw: four ways mixed (entrySpread) beside many rays', async () => {
  const { exitLevelJS, mixLevelsJS } = await import('../../src/nodes/sdfwater.js'), { fresnelJS, SEA_IOR: n } = await import('../../src/nodes/sea.js');
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const into = (v, m) => { const c = -dot(v, m), k = 1 - (1 - c * c) / n / n; return v.map((x, i) => x / n + (c / n - Math.sqrt(k)) * m[i]); };
  const V = 0.0193, sV = Math.sqrt(V), below = l => { const z = Math.max(-6, Math.min(6, -l[0] / l[1])), D = 0.39894 * Math.exp(-z * z / 2), P = 1 / (1 + Math.exp(-(z * 1.5976 + z ** 3 * 0.07056))), z2 = z * z; return Math.max(0, Math.min(1, P - D * (l[2] / 6 * (z2 - 1) + l[3] / 24 * z * (z2 - 3) + l[2] ** 2 / 72 * z * (z2 * z2 - 10 * z2 + 15)))); };
  for (const [vu, vc] of [[0.006, 0.0111], [0.0152, 0.0141]]) {
    const off = { low: [], lowPlain: [], T: [] };
    while (off.low.length < 60) {
      const m = unit([g(), g() + 0.5, g()]), v = unit([g(), g() * 0.3, g()]); if (-dot(v, m) < 0.12) continue;
      const tu = unit(cross(m, [0, 0.3, 1])), tc = cross(m, tu), q = unit(m.map(x => -x + 0.35 * g())), d0 = into(v, m); if (dot(d0, q) < 0.55) continue;
      let W = 0, all = 0, low = 0;
      for (let r = 0; r < 15000; r++) {
        const a = g() * Math.sqrt(vu), b = g() * Math.sqrt(vc), f = m.map((x, i) => x + tu[i] * a + tc[i] * b), pr = -dot(f, v); if (pr <= 0) continue;
        const nn = unit(f), d = into(v, nn), co = dot(d, q), si = Math.sqrt(Math.max(1 - co * co, 1e-9)), t = d.map((x, i) => (x - co * q[i]) / si), bi = cross(q, t), zx = g() * sV, zz = g() * sV, L = Math.hypot(1, zx, zz), p2 = co + si * zx; W += pr; if (p2 <= 0) continue;
        const ci = Math.min(p2 / L, 1), k = 1 - n * n * (1 - ci * ci); if (k <= 0) continue;
        const ct = Math.sqrt(k), rs = (n * ci - ct) / (n * ci + ct), rp = (n * ct - ci) / (n * ct + ci), A = pr * (1 - fresnelJS(-dot(nn, v), n)) * (p2 / co) * (1 - (rs * rs + rp * rp) / 2), e = (ct - n * ci) / L;
        all += A; if ((n * co + e) * q[1] + (n * si + e * zx) * t[1] + e * zz * bi[1] < 0) low += A;
      }
      const share = low / all; if (all / W < 0.02 || share < 0.01 || share > 0.99) continue;
      let area = 0; const ways = [];
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const p = unit(m.map((c, i) => c + Math.SQRT2 * (x * Math.sqrt(vu) * tu[i] + y * Math.sqrt(vc) * tc[i]))), a = Math.max(-dot(p, v), 0); area += a; if (a < 1e-3) continue; const e = exitLevelJS(into(v, p), q, V, n); ways.push({ T: e.T * a * (1 - fresnelJS(a, n)), level: e.level }); }
      off.low.push(Math.abs(below(mixLevelsJS(ways).level) - share)); off.lowPlain.push(Math.abs(below(exitLevelJS(d0, q, V, n).level) - share)); off.T.push(Math.abs(ways.reduce((s, w) => s + w.T, 0) / area / (all / W) - 1));
    }
    const at = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))], say = `${vu}/${vc}: the share going below the level off by ${at(off.low, 0.5).toFixed(3)}, nine in ten within ${at(off.low, 0.9).toFixed(3)} (without it ${at(off.lowPlain, 0.5).toFixed(3)}, ${at(off.lowPlain, 0.9).toFixed(3)}); the light let through off by ${at(off.T, 0.9).toFixed(3)} at most for nine in ten`;
    console.log(say);
    assert.ok(at(off.low, 0.5) < 0.02 && at(off.low, 0.9) < 0.07 && at(off.T, 0.9) < 0.06, say);
    assert.ok(at(off.low, 0.5) < 0.6 * at(off.lowPlain, 0.5), say);
  }
});
