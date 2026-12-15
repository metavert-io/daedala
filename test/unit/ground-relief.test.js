// Micro-relief (src/ground/relief.js, the microrelief op):
// - gradientNoise is 0 on its lattice, stays within +-1, and the seed picks its permutation;
// - the features keep off the sites, the routes and the clearing round the centre, and from each other by their gaps; the
//   same seed gives the same features;
// - on a site the ground is the settled ground exactly (to the bit), the relief fading in over siteFade beyond it;
// - a mound's sand lies downwind of its shrub; a rill runs along the fall it is given;
// - the maps: sand on the mounds and more in their lee than upwind, a ring site trampled as asked, litter only under shrubs,
//   a rectangle the same as the square it covers;
// - braidedBed's bars are drawn out along the flow, and turning the flow turns the bed;
// - every count, length and map size is bounded (RELIEF_LIMITS), and the op honours its sites and refuses bad ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { gradientNoise, microRelief, reliefMaps, braidedBed, RELIEF_LIMITS } from '../../src/ground/relief.js';
import { segmentDistance } from '../../src/ground/common.js';
import { rejectsWith } from './helpers.js';

const SITES = [{ id: 'ring', at: [0, 0], r: 1.15 }, { id: 'tent', at: [-6.5, -3.5], r: 2.3 }, { id: 'pile', at: [2.6, -1.2], r: 0.7 }, { id: 'seat', at: [-1.2, -1.4], r: 0.6 }];
const ROUTES = [[[0, 0], [-6.5, -3.5]], [[0, 0], [2.6, -1.2]], [[0, 0], [1.5, 1.0]]];
const DOWN = [Math.sin(160 * Math.PI / 180), -Math.cos(160 * Math.PI / 180)];
const settled = (x, z) => 0.012 * z + 0.004 * x + 0.01 * Math.sin(0.9 * x + 0.4 * z);
const base = (o = {}) => microRelief({ seed: 2417, settled, sites: SITES, routes: ROUTES, downwind: DOWN, ...o });
const refused = (fn, re) => assert.throws(fn, e => e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError) && re.test(e.message), `refused (${re})`);

test('gradientNoise: 0 on the lattice, bounded, seeded', () => {
  const n = gradientNoise(9137), m = gradientNoise(9138);
  for (let i = -5; i <= 5; i++) for (let k = -5; k <= 5; k++) assert.ok(n(i, k) === 0, 'zero on the lattice');
  let lo = 0, hi = 0, diff = 0;
  for (let i = 0; i < 20000; i++) { const x = (i * 0.7317) % 50 - 25, z = (i * 0.3119) % 50 - 25, v = n(x, z); lo = Math.min(lo, v); hi = Math.max(hi, v); if (Math.abs(v - m(x, z)) > 1e-9) diff++; }
  assert.ok(lo > -1 && hi < 1 && hi - lo > 1.2, `range ${lo.toFixed(3)}..${hi.toFixed(3)}`);
  assert.ok(diff > 15000, 'another seed, another noise');
  assert.equal(gradientNoise(9137)(3.3, -1.7), n(3.3, -1.7));
});

test('microRelief: features keep off the sites, routes and the clearing; spaced; seeded', () => {
  const R = base();
  assert.equal(R.mounds.length, 66); assert.equal(R.hollows.length, 9); assert.equal(R.rills.length, 11);
  for (const m of R.mounds) {
    assert.ok(Math.hypot(m.x, m.z) > 5.5 + m.radius - 1e-3, 'clear of the centre');
    for (const S of SITES) assert.ok(Math.hypot(m.x - S.at[0], m.z - S.at[1]) > S.r + 1.2 + m.radius - 1e-3, `clear of ${S.id}`);
    for (const [a, b] of ROUTES) assert.ok(segmentDistance(m.x, m.z, a, b) > 1.3 + m.radius - 1e-3, 'clear of the routes');
    for (const o of R.mounds) if (o !== m) assert.ok(Math.hypot(o.x - m.x, o.z - m.z) > o.radius + m.radius + 0.9 - 2e-3, 'mounds apart');
    assert.ok(m.height >= 0.07 && m.height <= 0.24 + 1e-9 && m.tail >= 1.3 && m.tail <= 1.9);
  }
  assert.deepEqual(R.mounds.filter(m => m.bare).length, Math.ceil((66 - 4) / 9));
  for (const k of R.rills) for (let u = 0; u <= 1; u += 0.125) { const x = k.a[0] + (k.b[0] - k.a[0]) * u, z = k.a[1] + (k.b[1] - k.a[1]) * u; assert.ok(Math.hypot(x, z) <= 23.5 + 0.01); for (const S of SITES) assert.ok(Math.hypot(x - S.at[0], z - S.at[1]) > S.r + 1.2 + 0.6 - 0.01); }
  assert.deepEqual(base().mounds, R.mounds, 'the same seed, the same features');
  assert.notDeepEqual(base({ seed: 7 }).mounds, R.mounds, 'another seed, others');
  assert.equal(base({ mounds: { count: 5 } }).mounds.length, 5);
});

test('microRelief: on a site the ground is the settled ground to the bit; the relief fades in beyond', () => {
  const R = base();
  let n = 0;
  for (const S of SITES) for (let k = 0; k < 400; k++) {
    const a = k * 2.399, r = S.r * Math.sqrt((k + 0.5) / 400), x = S.at[0] + Math.cos(a) * r, z = S.at[1] + Math.sin(a) * r;
    assert.equal(R.settledAt(x, z), 1); assert.ok(Object.is(R.heightAt(x, z), settled(x, z)), `flat at ${S.id}`); n++;
  }
  assert.equal(n, 1600);
  // beyond the fade the relief is all there; at the centre (a site) none of it
  const x = 3.9, z = 7.1; assert.equal(R.settledAt(x, z), 0);
  assert.ok(Math.abs(R.heightAt(x, z) - (settled(x, z) + R.reliefAt(x, z) - R.zero)) < 1e-15);
  // between, the share falls smoothly from 1 to 0 over siteFade
  const S = SITES[0], at = d => R.settledAt(S.at[0] + S.r + d, S.at[1]);
  assert.equal(at(0), 1); assert.ok(at(0.35) > 0.3 && at(0.35) < 0.7); assert.equal(at(0.71), 0);
});

test("microRelief: a mound's sand lies downwind of its shrub; a rill runs down the fall it is given", () => {
  const R = base();
  for (const m of R.mounds.slice(0, 12)) {
    let w = 0, a = 0; const L = m.radius * m.tail * 1.4;
    for (let u = -L; u <= L; u += L / 25) for (let v = -L; v <= L; v += L / 25) { const h = R.moundAt(m, m.x + u, m.z + v); w += h; a += h * (u * DOWN[0] + v * DOWN[1]); }
    assert.ok(a / w > 0.1 * m.radius, `mound at (${m.x}, ${m.z}): its sand ${(a / w).toFixed(3)} m downwind`);
  }
  // rills down a fall of bearing 300 (toward north-west)
  const F = base({ rills: { downhill: () => 300 } }), d = [Math.sin(300 * Math.PI / 180), -Math.cos(300 * Math.PI / 180)];
  for (const k of F.rills) { const L = Math.hypot(k.b[0] - k.a[0], k.b[1] - k.a[1]); assert.ok(Math.abs(((k.b[0] - k.a[0]) * d[0] + (k.b[1] - k.a[1]) * d[1]) / L - 1) < 1e-3, 'along the fall, from a to b'); }
  // a rill is a channel: lowest along its line, nothing a width away
  const k = F.rills[0], mx = (k.a[0] + k.b[0]) / 2, mz = (k.a[1] + k.b[1]) / 2;
  let deepest = 0; for (let o = -0.8; o <= 0.8; o += 0.01) deepest = Math.min(deepest, F.rillAt(k, mx - d[1] * o, mz + d[0] * o));
  assert.ok(deepest < -0.5 * k.depth, `the rill dips ${deepest.toFixed(4)} m (depth ${k.depth})`);
});

test('microRelief: swells calm at the centre and growing outward; extra is added', () => {
  const R = base({ mounds: { count: 0 }, hollows: { count: 0 }, rills: { count: 0 } });
  const spread = r0 => { let s = 0, n = 0; for (let k = 0; k < 2000; k++) { const a = k * 2.399, r = r0 + (k % 7) * 0.3, v = R.reliefAt(Math.cos(a) * r, Math.sin(a) * r); s += v * v; n++; } return Math.sqrt(s / n); };
  assert.ok(spread(20) > 1.5 * spread(1.5), `rms ${spread(1.5).toFixed(4)} near, ${spread(20).toFixed(4)} far`);
  const E = base({ mounds: { count: 0 }, hollows: { count: 0 }, rills: { count: 0 }, extra: (x, z) => (z > 10 ? -0.1 : 0) });
  assert.ok(Math.abs(E.reliefAt(3, 12) - (R.reliefAt(3, 12) - 0.1)) < 1e-15);
});

test('reliefMaps: sand on the mounds and in their lee, sites trampled as asked, litter under shrubs only; rectangles agree', () => {
  const R = base();
  const M = reliefMaps(R, { origin: [-24, -24], size: 48, n: 480, trample: { bySite: { ring: [1, 1.9] } }, litter: { n: 240 } });
  const at = (map, x, z, c) => { const n = map.n, i = Math.floor((x + 24) / 48 * n), j = Math.floor((z + 24) / 48 * n); return map.data[(j * n + i) * 4 + c] / 255; };
  let lee = 0, up = 0;
  for (const m of R.mounds) { assert.ok(at(M.features, m.x, m.z, 0) > 0.9, 'sand on the mound'); lee += at(M.features, m.x + DOWN[0] * m.radius * 1.6, m.z + DOWN[1] * m.radius * 1.6, 0); up += at(M.features, m.x - DOWN[0] * m.radius * 1.6, m.z - DOWN[1] * m.radius * 1.6, 0); }
  assert.ok(lee > 3 * up, `sand in the lee ${lee.toFixed(1)}, upwind ${up.toFixed(1)}`);
  assert.ok(at(M.features, 0.2, 0.1, 3) > 0.99, 'the ring trampled to its weight 1'); assert.ok(Math.abs(at(M.features, -1.2, -1.4, 3) - 0.75) < 0.01, 'a site at the default 0.75');
  for (const m of R.mounds) if (m.bare) assert.ok(at(M.litter, m.x, m.z, 0) < 0.05 || R.mounds.some(o => !o.bare && Math.hypot(o.x - m.x, o.z - m.z) < o.radius * 1.3), 'no litter under a bare mound'); else assert.ok(at(M.litter, m.x, m.z, 0) > 0.5, 'litter under a shrub');
  const rect = reliefMaps(R, { origin: [-24, -24], size: [48, 48], n: [480, 480], trample: { bySite: { ring: [1, 1.9] } } });
  assert.deepEqual(rect.features.data, M.features.data);
  assert.equal(rect.features.nx, 480);
});

test('braidedBed: bars drawn out along the flow; a turned flow turns the bed', () => {
  const bed = braidedBed({ noise: 9137 });
  const corr = (dx, dz) => { let s = 0, a = 0, b = 0; for (let k = 0; k < 4000; k++) { const x = (k * 1.913) % 200 - 100, z = (k * 0.617) % 40 - 20, p = bed(x, z), q = bed(x + dx, z + dz); s += p * q; a += p * p; b += q * q; } return s / Math.sqrt(a * b); };
  assert.ok(corr(3, 0) > corr(0, 3) + 0.2, `along ${corr(3, 0).toFixed(2)}, across ${corr(0, 3).toFixed(2)}`);
  const turned = braidedBed({ noise: 9137, flow: Math.PI / 2 });
  for (let k = 0; k < 200; k++) { const x = k * 0.37 - 30, z = k * 0.11 - 10; assert.ok(Math.abs(turned(-z, x) - bed(x, z)) < 1e-12, 'a quarter turn of the flow, the bed turned with it'); }
  let hi = 0; for (let k = 0; k < 20000; k++) hi = Math.max(hi, Math.abs(bed(k * 0.731 % 300, k * 0.173 % 300))); assert.ok(hi < 0.4, `within 0.4 m (${hi.toFixed(3)})`);
});

test('microRelief and reliefMaps: settings bounded and checked (RELIEF_LIMITS)', () => {
  refused(() => base({ mounds: { count: RELIEF_LIMITS.features + 1 } }), /mounds\.count/);
  refused(() => base({ hollows: { tries: RELIEF_LIMITS.tries + 1 } }), /hollows\.tries/);
  refused(() => base({ seed: NaN }), /seed/);
  refused(() => base({ sites: [{ at: [0, NaN], r: 1 }] }), /sites\[0\]/);
  refused(() => base({ sites: Array.from({ length: RELIEF_LIMITS.sites + 1 }, () => ({ at: [0, 0], r: 1 })) }), /sites/);
  refused(() => base({ mounds: { size: [0.2] } }), /mounds\.size/);
  refused(() => base({ rills: { downhill: 'north' } }), /downhill/);
  refused(() => base({ rills: { downhill: () => NaN } }), /downhill returned/);
  refused(() => base({ bounds: [10, 5] }), /bounds/);
  refused(() => base({ swells: { heights: [0.1, 0.1] } }), /swells\.heights/);
  refused(() => reliefMaps(base(), { origin: [0, 0], size: 10, n: 1 << 13 }), /RELIEF_LIMITS\.texels/);
  refused(() => reliefMaps(base(), { origin: [0, 0], size: [10, 10], n: [10, 10], litter: { n: 10 } }), /square/);
  refused(() => braidedBed({ bars: [[9, 3.6, 0.6]] }), /bars/);
});

test('the microrelief op: sites unchanged to the bit, the layers written, bad sites refused', async () => {
  const run = build => cook(graph('t', build), { cache: false, log: () => {} });
  const { values } = await run(g => { const f = g.heightfield('ground', { size: [30, 30], dx: 0.1, layers: { height: '0.01 * x + 0.02 * z' } }); g.output(f, g.microrelief('camp', f, { seed: 3, sites: [{ id: 'fire', at: [0, 0], r: 1.2 }, { id: 'tent', at: [-6, -3], r: 2.2 }], routes: [[[0, 0], [-6, -3]]], downwind: [0.34, 0.94], mounds: { count: 12, ring: { inner: 6, width: 7 } }, hollows: { count: 3 }, rills: { count: 3, ring: { inner: 7, width: 6 }, reach: 14 }, fall: [-0.7, -0.7] })); });
  const out = values.get('camp'), f = out.fields.get('terrain'), H = f.layer('height'), S = f.layer('settled');
  const D = out.detail.microrelief;
  assert.equal(D.siteChange, 0); assert.equal(D.counts.mounds, 12); assert.ok(D.tails > 0);
  let onSite = 0;
  const H0 = values.get('ground').fields.get('terrain').layer('height');
  for (let c = 0; c < H.length; c++) { if (S[c] < 1) continue; assert.ok(Object.is(H[c], H0[c]), 'unchanged on a site'); onSite++; }
  assert.ok(onSite > 1500, `${onSite} cells on the sites`);
  for (const l of ['sand', 'rill', 'crust', 'trample', 'settled']) { const a = f.layer(l); assert.ok(a.every(v => v >= 0 && v <= 1), `${l} in 0..1`); assert.ok(a.some(v => v > 0.5), `${l} somewhere`); }
  for (const k of D.rills) { const L = Math.hypot(k.b[0] - k.a[0], k.b[1] - k.a[1]); assert.ok(((k.b[0] - k.a[0]) * -0.7071 + (k.b[1] - k.a[1]) * -0.7071) / L > 0.999, 'rills down the fall'); }
  await rejectsWith('setting_value', () => run(g => g.microrelief('m', g.heightfield('h', { size: [4, 4], dx: 0.5 }), { sites: [{ at: [0], r: 1 }] })));
  await rejectsWith('missing_layer', () => run(g => g.microrelief('m', g.heightfield('h', { size: [4, 4], dx: 0.5 }), { layer: 'ground' })));
  // the nested settings are held to their shapes: a misspelt key, a route of one point, a count past the limit
  const small = o => run(g => g.microrelief('m', g.heightfield('h', { size: [4, 4], dx: 0.5 }), o));
  await rejectsWith('setting_value', () => small({ mounds: { cuont: 3 } }));
  await rejectsWith('setting_value', () => small({ routes: [[[0, 0]]] }));
  await rejectsWith('setting_value', () => small({ hollows: { count: 1e6 } }));
  await rejectsWith('setting_value', () => small({ swells: { heights: [0.1, 0.1] } }));
  await rejectsWith('setting_value', () => small({ rills: { downhill: 'south' } }));
  await rejectsWith('over_limit', () => run(g => g.microrelief('m', g.heightfield('h', { size: [400, 400], dx: 0.25 }), { mounds: { count: 4000, tries: 40000, ring: { inner: 6, width: 190 }, gap: 0 }, maps: false })));
});

// A size that divides is drawn from a least above zero: a mound with no radius or tail (the op's tail measure stepped by
// R / 20 = 0 and never ended), a rill with no length, width or wave (0 / 0 in every cell along it), a hollow with no radii.
test('microRelief refuses features with no size; a feature handed in with none is no channel, never NaN', async () => {
  for (const [o, re] of [
    [{ mounds: { count: 1, radius: [0, 0] } }, /mounds\.radius\[0\]/], [{ mounds: { count: 1, tail: [0, 0] } }, /mounds\.tail\[0\]/],
    [{ mounds: { count: 1, size: [-0.5, 0.2] } }, /mounds\.size\[0\]/], [{ hollows: { count: 1, rx: [0, 0] } }, /hollows\.rx\[0\]/],
    [{ hollows: { count: 1, rz: [0, 0] } }, /hollows\.rz\[0\]/], [{ rills: { count: 1, length: [0, 0] } }, /rills\.length\[0\]/],
    [{ rills: { count: 1, width: [0, 0] } }, /rills\.width\[0\]/], [{ rills: { count: 1, wave: [0, 0] } }, /rills\.wave\[0\]/],
  ]) refused(() => base(o), re);
  // (the least sizes still make features, with finite heights)
  const R = base({ mounds: { count: 4, radius: [1e-3, 0], tail: [0.01, 0] }, hollows: { count: 2, rx: [1e-3, 0], rz: [1e-3, 0] }, rills: { count: 3, length: [0.01, 0], width: [1e-3, 0], wave: [1e-3, 0] } });
  assert.ok(R.mounds.length && R.hollows.length && R.rills.length);
  for (let x = -24; x <= 24; x += 0.37) for (let z = -24; z <= 24; z += 0.41) assert.ok(Number.isFinite(R.heightAt(x, z)));
  // (a rill handed in with no length, width or wave cuts no channel)
  const k = { a: [3, 3], b: [3, 3], width: 0.15, depth: 0.02, meander: 0.2, wave: 2, phase: 0 };
  for (const kk of [k, { ...k, b: [5, 3], width: 0 }, { ...k, b: [5, 3], wave: 0 }]) for (const [x, z] of [[3, 3], [4, 3], [3.5, 3.02]]) assert.equal(base().rillAt(kk, x, z), 0);
  // and reliefMaps skips such features rather than writing NaN over what is there (a byte NaN is 0)
  const B = base(), maps = r => reliefMaps(r, { origin: [-24, -24], size: 48, n: 256, litter: { n: 128 } });
  const want = maps(B), q = B.rills[0], m = B.mounds[0], h = B.hollows[0];
  const odd = { ...B, rills: [...B.rills, { ...q, b: q.a }, { ...q, width: 0 }, { ...q, wave: 0 }], mounds: [...B.mounds, { ...m, radius: 0 }], hollows: [...B.hollows, { ...h, rx: 0 }] };
  const got = maps(odd);
  assert.deepEqual(got.features.data, want.features.data); assert.deepEqual(got.litter.data, want.litter.data);
  // the op: refused, where before the tail measure never ended
  const run = (o, limits) => cook(graph('t', g => g.microrelief('m', g.heightfield('h', { size: [20, 20], dx: 1 }), o)), { cache: false, log: () => {}, ...(limits ? { limits } : {}) });
  await rejectsWith('setting_range', () => run({ mounds: { count: 1, radius: [0, 0] } }));
  await rejectsWith('setting_range', () => run({ mounds: { count: 1, tail: [0, 0] } }));
});

// The work is counted before it is done: the placement's tries (each against the clearing, every route and site and every
// feature placed so far) and the maps' passes (the trampled ground: every cell of its box against every site and route), on
// the op's WORK_LIMITS.microrelief, a caller's count, or RELIEF_LIMITS.work.
test('microrelief counts its placement and its maps before it does them; standalone callers are held too', async () => {
  const run = (o, limits) => cook(graph('t', g => g.microrelief('m', g.heightfield('h', { size: [2, 2], dx: 1 }), o)), { cache: false, log: () => {}, ...(limits ? { limits } : {}) });
  const many = n => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, at: [100 + i, 100], r: 0.1 }));
  const far = n => Array.from({ length: n }, (_, i) => [[200 + i, 200], [201 + i, 200]]);
  // (a field of four cells: before, the tries ran uncounted and only the cells were held to the budget)
  const tight = { work: 1e-3 };   // (WORK_LIMITS.microrelief / 1000: about 4.3 million)
  const e = await rejectsWith('over_limit', () => run({ sites: many(50), routes: far(50), mounds: { count: 4096, tries: 100000, gap: 1e4 }, hollows: { count: 0 }, rills: { count: 0 }, maps: false }, tight));
  assert.match(e.message, /WORK_LIMITS\.microrelief/);
  await run({ sites: many(50), routes: far(50), mounds: { count: 4096, tries: 30000, gap: 1e4 }, hollows: { count: 0 }, rills: { count: 0 }, maps: false }, tight);
  // the trampled ground's box against every route, on a field of 64 x 64 (before: only the cells were counted)
  const span = Array.from({ length: 2000 }, (_, i) => [[-32 + (i % 64), -32], [31 - (i % 64), 31]]);
  const field = (o, limits) => cook(graph('t', g => g.microrelief('m', g.heightfield('h', { size: [64, 64], dx: 1 }), o)), { cache: false, log: () => {}, ...(limits ? { limits } : {}) });
  const none = { mounds: { count: 0 }, hollows: { count: 0 }, rills: { count: 0 } };
  await rejectsWith('over_limit', () => field({ ...none, routes: span }, tight));
  await field({ ...none, routes: span, maps: false }, tight);
  // a caller's count, and RELIEF_LIMITS.work for a worker's own calls
  const counter = budget => { let t = 0; return { add(n) { t += n; if (t > budget) throw Object.assign(new Error(`past ${budget}`), { code: 'over_limit' }); }, get total() { return t; } }; };
  assert.throws(() => microRelief({ sites: many(50), routes: far(50), mounds: { count: 4096, tries: 100000, gap: 1e4 }, work: counter(1e6) }), /past 1000000/);
  const c = counter(Infinity); base({ work: c }); assert.ok(c.total > 1000, `placement counted: ${c.total}`);
  const R = base(), routes = Array.from({ length: 300 }, (_, i) => [[-24 + i * 0.16, -24], [24 - i * 0.16, 24]]);
  assert.throws(() => reliefMaps(R, { origin: [-24, -24], size: 48, n: 128, trample: { routes }, work: counter(1e6) }), /past 1000000/);
  assert.equal(RELIEF_LIMITS.work, 2 ** 32);
  refused(() => reliefMaps(R, { origin: [-24, -24], size: 48, n: 4096, trample: { routes } }), /RELIEF_LIMITS\.work/);
  refused(() => base({ work: 5 }), /work must be a count/);
});

// The feature map reliefMaps makes for the op (RGBA bytes over the field: a value a cell) is held to its sizes and
// counted on the node's account before the input is copied.
test('the microrelief op reserves its feature map and holds it to RELIEF_LIMITS before it copies its input', async () => {
  const [op] = (await import('../../src/ops/microrelief.js')).default;
  const { nodeMemory, GEO_LIMITS } = await import('../../src/geo/limits.js');
  const { values } = await cook(graph('t', g => g.heightfield('h', { size: [100, 100], dx: 1 })), { cache: false, log: () => {} });
  const src = values.get('h'), defaults = Object.fromEntries(Object.entries(op.settings).map(([k, v]) => [k, v.default]));
  const order = [];
  const ctxOf = () => { const mem = nodeMemory(GEO_LIMITS, 'microrelief'); return { limits: GEO_LIMITS, alloc: mem.alloc, reserve: (n, what) => { order.push(['reserve', n]); return mem.reserve(n, what); }, fail: (code, msg) => { throw Object.assign(new Error(msg), { code }); } }; };
  const clone = src.clone.bind(src); src.clone = () => { order.push(['clone']); return clone(); };
  op.cook(ctxOf(), [src], { ...defaults, mounds: { count: 3 }, hollows: { count: 1 }, rills: { count: 1 } });
  assert.deepEqual(order.slice(0, 2), [['reserve', 100 * 100], ['clone']]);
  order.length = 0;
  op.cook(ctxOf(), [src], { ...defaults, maps: false, mounds: { count: 3 } });
  assert.deepEqual(order, [['clone']], 'no maps, nothing to reserve');
  // (a field past RELIEF_LIMITS.texels is refused before it is copied or anything placed)
  const big = { fields: new Map([['terrain', { dims: [5000, 5000], layers: new Map([['height', { length: 25e6 }]]), count: 25e6 }]]), points: { map: new Map() }, verts: { map: new Map() }, prims: { map: new Map() }, clone() { order.push(['clone']); return this; } };
  order.length = 0;
  assert.throws(() => op.cook({ ...ctxOf(), limits: { ...GEO_LIMITS, values: 2e8 } }, [big], defaults), /RELIEF_LIMITS\.texels/);
  assert.deepEqual(order, []);
});

test('reliefMaps takes size and n as one number each or two, and refuses a list of one', () => {
  const R = base();
  for (const o of [{ size: [10, 10], n: [400] }, { size: [10], n: [40, 40] }, { size: [10, 10, 10], n: [40, 40] }, { size: 10, n: [4, 4, 4] }]) refused(() => reliefMaps(R, { origin: [0, 0], ...o }), /size and n/);
  const a = reliefMaps(R, { origin: [-5, -5], size: [10, 10], n: [40, 40] }), b = reliefMaps(R, { origin: [-5, -5], size: 10, n: 40 });
  assert.deepEqual(a.features.data, b.features.data);
  // (its own settings: what divides is above zero)
  refused(() => reliefMaps(R, { origin: [0, 0], size: 10, n: 40, sand: { width: 0 } }), /sand\.width/);
  refused(() => reliefMaps(R, { origin: [0, 0], size: 10, n: 40, litter: { n: 20, spread: 0 } }), /litter\.spread/);
  refused(() => reliefMaps(R, { origin: [0, 0], size: 10, n: 40, trample: { routeEdge: [0.2] } }), /routeEdge/);
  refused(() => reliefMaps(R, { origin: [0, 0], size: 10, n: 40, trample: { routes: [[[0, 0]]] } }), /trample\.routes\[0\]/);
});
