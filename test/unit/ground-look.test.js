// The stone tile's look controls (src/ground/stones.js), each off unless given:
// - left out, the tile is the same to the byte as before them;
// - profile 'dome': rounded stones with thickness (their height falls off toward the rim, where a slab stays flat-topped);
// - bury: stones sunk part of their thickness show smaller footprints, so more of them make the same cover;
// - lip: the sand next to each stone is raised (as sand, no colour), and thinned with it (it takes its stone's rank);
// - occlusion: dark at a stone's foot, open on open sand and on its top;
// - grit: grains below the stones in the matrix, their colour partly showing (alpha), low;
// - cluster: stones gathered at the scales given (their counts per cell far more spread than an even scatter's), the
//   clusters ranked to be thinned last;
// - jitter: each stone its own value and saturation;
// - paletteFrom: kinds drawn from a ground's own colour, the varnished share as asked; the exposure map finds crests and
//   hollows; litter pebbles' saturation jitter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { stoneTile, paletteFrom, STONE_PALETTES } from '../../src/ground/stones.js';
import { microRelief, reliefMaps } from '../../src/ground/relief.js';
import { scatterLitter, pebbleGeometry, annulus } from '../../src/nodes/litter.js';

const base = { size: 256, tile: 0.5, seed: 4, cover: 0.7, radius: [0.003, 0.03], height: 0.02, grain: 0.0015 };
const tile = o => stoneTile({ ...base, ...o });
const sha = a => createHash('sha256').update(a).digest('hex').slice(0, 16);
const refused = (fn, re) => assert.throws(fn, e => e instanceof Error && re.test(e.message), `refused (${re})`);
// stones by their hash (B) where the tile keeps it: [{ n, sum, max }] of their heights
function byStone(t) {
  const m = new Map();
  for (let o = 0; o < t.size * t.size; o++) if (t.albedo[o * 4 + 3] === 255) { const k = t.data[o * 4 + 2], s = m.get(k) ?? { n: 0, sum: 0, max: 0 }; s.n++; s.sum += t.data[o * 4]; s.max = Math.max(s.max, t.data[o * 4]); m.set(k, s); }
  return [...m.values()].filter(s => s.n > 20);
}

test('left out, the look controls change nothing', () => {
  const a = tile({}), b = tile({ profile: 'slab', lip: null, occlusion: null, grit: null, cluster: null, jitter: null, bury: null, facets: 0 });
  assert.equal(sha(b.data), sha(a.data)); assert.equal(sha(b.albedo), sha(a.albedo)); assert.deepEqual(b.mean, a.mean);
  assert.equal(a.occlusion, false); assert.equal(a.grits, 0);
  // (and the tile is the one it has always been: its bytes' fingerprint)
  assert.equal(sha(a.data), sha(stoneTile({ ...base }).data));
});

test('dome: rounded stones with thickness; bury: smaller footprints, more stones to the same cover', () => {
  // (the share of a stone near its top height: a slab's flat top holds more of it, a dome falls away from its crown)
  const crown = t => { const m = new Map(); for (let o = 0; o < t.size * t.size; o++) if (t.albedo[o * 4 + 3] === 255) { const k = t.data[o * 4 + 2], v = m.get(k) ?? []; v.push(t.data[o * 4]); m.set(k, v); } let f = 0, n = 0; for (const v of m.values()) if (v.length > 20) { const mx = Math.max(...v); f += v.filter(x => x > 0.8 * mx).length / v.length; n++; } return f / n; };
  const slab = crown(tile({})), dome = crown(tile({ profile: 'dome', round: [2, 0] }));
  assert.ok(dome < slab - 0.07, `near its top: a dome ${dome.toFixed(2)} of its area, a slab ${slab.toFixed(2)}`);
  const open = tile({ profile: 'dome' }), sunk = tile({ profile: 'dome', bury: [0.6, 0] });
  assert.ok(sunk.stones > 1.3 * open.stones, `buried: ${sunk.stones} stones to the same cover, ${open.stones} unburied`);
  assert.ok(Math.abs(sunk.cover - open.cover) < 0.05);
});

test('lip: the sand next to each stone raised, as sand; occlusion: dark at the feet, open on top', () => {
  const t = tile({ profile: 'dome', lip: { share: 0.3, width: 0.4 }, occlusion: { radius: 0.005 } }), plain = tile({ profile: 'dome' }), N = t.size;
  const raisedSand = x => { let n = 0; for (let o = 0; o < N * N; o++) if (x.albedo[o * 4 + 3] === 0 && x.data[o * 4] > 0) n++; return n; };
  assert.equal(raisedSand(plain), 0); assert.ok(raisedSand(t) > 0.03 * N * N, `${raisedSand(t)} texels of lip`);
  assert.equal(t.occlusion, true);
  // the sand right by a stone (a neighbour with colour) against sand with no stone within 4 texels, and the stones' tops
  let foot = 0, nf = 0, open = 0, no = 0, top = 0, nt = 0;
  const at = (i, j) => ((j + N) % N) * N + ((i + N) % N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const o = j * N + i, ao = t.data[o * 4 + 2];
    if (t.albedo[o * 4 + 3] === 255) { if (t.data[o * 4] > 110) { top += ao; nt++; } continue; }
    let near = false, far = true;
    for (let dj = -4; dj <= 4; dj++) for (let di = -4; di <= 4; di++) if (t.albedo[at(i + di, j + dj) * 4 + 3] === 255) { far = false; if (Math.abs(di) <= 1 && Math.abs(dj) <= 1) near = true; }
    if (near) { foot += ao; nf++; } else if (far) { open += ao; no++; }
  }
  assert.ok(foot / nf < open / no - 20, `at a stone's foot ${(foot / nf).toFixed(0)}, on open sand ${(open / no).toFixed(0)} (of 255)`);
  assert.ok(top / nt > 235, `on a stone's top ${(top / nt).toFixed(0)}`);
});

test('grit: grains in the matrix, their colour partly showing, low', () => {
  const t = tile({ grit: { cover: 0.2, size: [0.6, 0.6], height: 0.05, alpha: 0.4 } }), N = t.size;
  assert.ok(t.grits > 1000, `${t.grits} grains`);
  let n = 0; for (let o = 0; o < N * N; o++) if (t.albedo[o * 4 + 3] === Math.round(255 * 0.4)) { n++; assert.ok(t.data[o * 4] <= Math.ceil(255 * 0.05), 'low'); }
  assert.ok(n > 0.05 * N * N, `${n} texels of grit`);
  assert.equal(stoneTile({ ...base, grit: { cover: 0.2 } }).stones, tile({}).stones, 'the stones are the same with grit added');
});

test('cluster: stones gathered at its scales, the clusters thinned last; jitter: each stone its own value and saturation', () => {
  // (the stones a density of 0.35 keeps, by cells of the tile: the share of cells nearly empty of them)
  const empty = t => { const g = 16, N = t.size, c = new Array(g * g).fill(0); for (let o = 0; o < N * N; o++) if (t.albedo[o * 4 + 3] === 255 && t.data[o * 4 + 1] < 0.35 * 255) c[Math.floor((Math.floor(o / N) / N) * g) * g + Math.floor(((o % N) / N) * g)]++; const m = c.reduce((a, b) => a + b, 0) / c.length; return c.filter(v => v < 0.25 * m).length / c.length; };
  const even = tile({ cover: 0.6 }), clumped = tile({ cover: 0.6, cluster: { scales: [[0.15, 1]], strength: 0.5, rank: 0.8 } });
  assert.ok(empty(clumped) > empty(even) + 0.2, `cells nearly empty of the kept stones: ${empty(clumped).toFixed(2)} clustered, ${empty(even).toFixed(2)} even`);
  // where the stones are thick (the clusters) their ranks are lower
  const N = clumped.size; let rIn = 0, nIn = 0, rOut = 0, nOut = 0;
  for (let j = 0; j < N; j += 2) for (let i = 0; i < N; i += 2) { const o = j * N + i; if (clumped.albedo[o * 4 + 3] !== 255) continue; let k = 0; for (let d = -6; d <= 6; d += 3) for (let e = -6; e <= 6; e += 3) if (clumped.albedo[(((j + d + N) % N) * N + ((i + e + N) % N)) * 4 + 3] === 255) k++; if (k > 15) { rIn += clumped.data[o * 4 + 1]; nIn++; } else if (k < 8) { rOut += clumped.data[o * 4 + 1]; nOut++; } }
  assert.ok(rIn / nIn < rOut / nOut, `rank in clusters ${(rIn / nIn).toFixed(0)}, outside ${(rOut / nOut).toFixed(0)}`);
  const sats = t => byStone(t).length && (() => { const out = []; const m = new Map(); for (let o = 0; o < t.size * t.size; o++) if (t.albedo[o * 4 + 3] === 255) { const k = t.data[o * 4 + 2]; if (!m.has(k)) m.set(k, o); } for (const o of m.values()) { const r = t.albedo[o * 4], g = t.albedo[o * 4 + 1], b = t.albedo[o * 4 + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b); out.push(mx ? (mx - mn) / mx : 0); } const mean = out.reduce((a, b) => a + b, 0) / out.length; return Math.sqrt(out.reduce((a, b) => a + (b - mean) ** 2, 0) / out.length); })();
  const one = [{ share: 1, from: [150, 110, 80], to: [150, 110, 80], varnish: 0 }];
  assert.ok(sats(tile({ palette: one, jitter: { value: 0.2, saturation: 0.6 } })) > 1.5 * sats(tile({ palette: one })), 'saturation varies stone to stone');
});

test('paletteFrom: kinds from the ground\'s own colour, the varnished share as asked; settings checked', () => {
  const sand = [0xb5, 0xa0, 0x83], P = paletteFrom(sand, { varnished: 0.1 });
  assert.ok(Math.abs(P.reduce((a, k) => a + k.share, 0) - 1) < 1e-9);
  const lum = c => 0.2126 * (c[0] / 255) ** 2.2 + 0.7152 * (c[1] / 255) ** 2.2 + 0.0722 * (c[2] / 255) ** 2.2, L = lum(sand);
  const dark = P.find(k => k.varnish === 1); assert.equal(dark.share, 0.1); assert.ok(lum(dark.to) < 0.3 * L, 'varnished: dark');
  const tan = P[0]; assert.ok(lum(tan.to) < L && lum(tan.to) > 0.6 * L && tan.share > 0.25, 'the tans a little darker than the ground');
  assert.ok(P.some(k => k.speckle), 'a speckled grey');
  assert.equal(paletteFrom(sand, { varnished: 0 }).find(k => k.varnish === 1), undefined);
  refused(() => paletteFrom(sand, { varnished: 0.5, grey: 0.5, brown: 0.2 }), /more than the whole/);
  refused(() => paletteFrom([300, 0, 0]), /ground\[0\]/);
  // and the stone tile takes it
  assert.ok(stoneTile({ ...base, size: 64, tile: 0.2, radius: [0.004, 0.02], palette: P }).stones > 5);
  assert.equal(STONE_PALETTES.desert.length, 7);
});

test('look settings checked', () => {
  refused(() => tile({ profile: 'cube' }), /profile/);
  refused(() => tile({ bury: [0.99, 0.5] }), /bury/);
  refused(() => tile({ lip: { share: 0.3 } }), /lip\.width/);
  refused(() => tile({ occlusion: { radius: 1 } }), /occlusion\.radius/);
  refused(() => tile({ grit: { cover: 0.9 } }), /grit\.cover/);
  refused(() => tile({ cluster: { scales: [[1e-6, 1]] } }), /cluster\.scales/);
  refused(() => tile({ jitter: { value: 2 } }), /jitter\.value/);
  refused(() => tile({ facets: 3 }), /facets/);
});

test('reliefMaps exposure: crests on the mounds, hollows in the hollows', () => {
  const R = microRelief({ seed: 5, downwind: [0.34, 0.94], swells: { heights: [0, 0, 0] }, rills: { count: 0 } });
  const M = reliefMaps(R, { origin: [-24, -24], size: 48, n: 240, exposure: { n: 240, scale: 1.2, depth: 0.03 } }), E = M.exposure;
  const at = (x, z, c) => E.data[(Math.floor((z + 24) / 0.2) * 240 + Math.floor((x + 24) / 0.2)) * 4 + c];
  let crest = 0; for (const m of R.mounds) crest += at(m.x, m.z, 0) > 128 ? 1 : 0;
  assert.ok(crest > 0.8 * R.mounds.length, `${crest} of ${R.mounds.length} mounds' tops are crests`);
  let hollow = 0; for (const h of R.hollows) hollow += at(h.x, h.z, 1) > 64 ? 1 : 0;
  assert.ok(hollow >= R.hollows.length - 1, `${hollow} of ${R.hollows.length} hollows`);
  assert.equal(Object.keys(reliefMaps(R, { origin: [-24, -24], size: 48, n: 60 })).join(), 'features,litter', 'only when asked');
  assert.throws(() => reliefMaps(R, { origin: [0, 0], size: [4, 4], n: [4, 4], exposure: { n: 4 } }), /square/);
});

test('litter: each pebble its own saturation (jitter)', () => {
  const pal = [{ share: 1, from: [160, 110, 70], to: [160, 110, 70], varnish: 0 }];
  const sat = jitter => { const { meshes } = scatterLitter({ heightAt: () => 0, seed: 2, sets: [{ name: 'p', count: 300, tries: 300, geometry: () => pebbleGeometry(1), place: annulus({ radius: [0, 3] }), palette: pal, shade: [1, 0], jitter }] }); const c = meshes[0].instanceColor.array, s = []; for (let i = 0; i < meshes[0].count; i++) { const r = c[i * 3], g = c[i * 3 + 1], b = c[i * 3 + 2], mx = Math.max(r, g, b); s.push((mx - Math.min(r, g, b)) / mx); } const m = s.reduce((a, b) => a + b, 0) / s.length; return Math.sqrt(s.reduce((a, b) => a + (b - m) ** 2, 0) / s.length); };
  assert.ok(sat({ saturation: 0.5 }) > 0.05 && sat(null) < 1e-6, `jittered ${sat({ saturation: 0.5 }).toFixed(3)}, plain ${sat(null)}`);
});

test('rounded: a share water-worn, the rest angular; lip.from: a lip only round the bigger stones; coat: varnish on a share\'s tops', () => {
  // (angular stones' crowns are flatter (more of each near its top) than the water-worn ones')
  const crown = t => { const m = new Map(); for (let o = 0; o < t.size * t.size; o++) if (t.albedo[o * 4 + 3] === 255) { const k = t.data[o * 4 + 2], v = m.get(k) ?? []; v.push(t.data[o * 4]); m.set(k, v); } let f = 0, n = 0; for (const v of m.values()) if (v.length > 20) { const mx = Math.max(...v); f += v.filter(x => x > 0.8 * mx).length / v.length; n++; } return f / n; };
  const angular = crown(tile({ profile: 'dome', round: [6, 0], facets: 1, rounded: { share: 0, round: [2, 0] } })), worn = crown(tile({ profile: 'dome', round: [6, 0], facets: 1, rounded: { share: 1, round: [2, 0] } }));
  assert.ok(angular > worn + 0.1, `near the crown: angular ${angular.toFixed(2)}, water-worn ${worn.toFixed(2)}`);
  // a lip only where the stones are at least `from` in radius: fewer lip texels than round every stone
  const lipTexels = t => { let n = 0; for (let o = 0; o < t.size * t.size; o++) if (t.albedo[o * 4 + 3] === 0 && t.data[o * 4] > 0) n++; return n; };
  const all = lipTexels(tile({ profile: 'dome', lip: { share: 0.3, width: 0.4 } })), big = lipTexels(tile({ profile: 'dome', lip: { share: 0.3, width: 0.4, from: 0.024 } }));
  assert.ok(big > 0 && big < 0.7 * all, `lip texels: ${big} round the big ones, ${all} round all`);
  // the coat: the varnished share's tops darker and browner (the mean colour falls; the pale kind stays pale where uncoated)
  const one = [{ share: 1, from: [200, 190, 170], to: [200, 190, 170], varnish: 0 }], lum = t => t.mean[0] + t.mean[1] + t.mean[2];
  const bare = tile({ palette: one }), coated = tile({ palette: one, coat: { share: 0.5, from: [0x6e, 0x4e, 0x38], to: [0x3c, 0x2c, 0x22], strength: [0.6, 0] } }), allc = tile({ palette: one, coat: { share: 1, from: [0x6e, 0x4e, 0x38], to: [0x3c, 0x2c, 0x22], strength: [0.6, 0] } });
  assert.ok(lum(allc) < lum(coated) && lum(coated) < lum(bare), `mean brightness: none ${lum(bare).toFixed(3)}, half ${lum(coated).toFixed(3)}, all ${lum(allc).toFixed(3)} coated`);
  assert.ok(allc.mean[0] / allc.mean[2] > bare.mean[0] / bare.mean[2], 'browner');
  refused(() => tile({ coat: { share: 0.3, from: [1, 2], to: [0, 0, 0] } }), /coat\.from/);
  refused(() => tile({ rounded: { share: 2 } }), /rounded\.share/);
  refused(() => tile({ lip: { share: 0.2, width: 0.3, from: -1 } }), /lip\.from/);
});

test('pebbleGeometry cuts: flat faces (an angular clast), and none asked, the pebble it always was', () => {
  const plain = pebbleGeometry(7), same = pebbleGeometry(7, { cuts: 0 }), cut = pebbleGeometry(7, { cuts: 6 });
  assert.deepEqual(Array.from(same.attributes.position.array), Array.from(plain.attributes.position.array));
  // (the share of triangles facing nearly the same way as another: flat faces share their normal)
  const normals = g => { const P = g.attributes.position.array, out = []; for (let i = 0; i < P.length; i += 9) { const a = [P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]], b = [P[i + 6] - P[i], P[i + 7] - P[i + 1], P[i + 8] - P[i + 2]], n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], l = Math.hypot(...n) || 1; out.push(n.map(v => v / l)); } return out; };
  const flatShare = g => { const ns = normals(g.index ? g.toNonIndexed() : g); let k = 0; for (const n of ns) if (ns.filter(m => n[0] * m[0] + n[1] * m[1] + n[2] * m[2] > 0.9995).length > 3) k++; return k / ns.length; };
  assert.ok(flatShare(cut) > flatShare(plain) + 0.15, `triangles on flat faces: ${flatShare(cut).toFixed(2)} cut, ${flatShare(plain).toFixed(2)} plain`);
  assert.throws(() => pebbleGeometry(1, { cuts: 99 }), /cuts/);
});

test('paletteFrom value and greySaturation; a dome\'s foot rounded and run into its lip (no groove)', () => {
  const sand = [0xb5, 0xa0, 0x83], lum = c => 0.2126 * (c[0] / 255) ** 2.2 + 0.7152 * (c[1] / 255) ** 2.2 + 0.0722 * (c[2] / 255) ** 2.2;
  const A = paletteFrom(sand), B = paletteFrom(sand, { value: 0.8 }), C = paletteFrom(sand, { greySaturation: [0.5, 0.6] });
  assert.deepEqual(paletteFrom(sand, { value: 1, greySaturation: [0.2, 0.3] }), A, 'the defaults as before');
  for (let i = 0; i < A.length; i++) { if (A[i].varnish === 0.05) assert.deepEqual(B[i], A[i], 'the pale kind unscaled'); else assert.ok(lum(B[i].to) < 0.85 * lum(A[i].to), 'darker'); }
  const sat = c => (Math.max(...c) - Math.min(...c)) / Math.max(...c), grey = k => k.find(x => x.speckle);
  assert.ok(sat(grey(C).to) > sat(grey(A).to) + 0.05, 'warmer greys');
  // between a lipped dome and its own lip (the same rank either side), no texel lower than both: no groove at its foot
  const t = tile({ profile: 'dome', bury: [0.4, 0], lip: { share: 0.3, width: 0.4 } }), N = t.size;
  let steps = 0, grooves = 0;
  for (let j = 0; j < N; j++) for (let i = 1; i < N - 1; i++) for (const sd of [1, -1]) {
    const o = j * N + i, A = o - sd, C = o + sd;
    if (t.albedo[A * 4 + 3] !== 255 || t.albedo[o * 4 + 3] !== 0 || t.data[A * 4 + 1] !== t.data[o * 4 + 1] || t.data[C * 4 + 1] !== t.data[o * 4 + 1]) continue;
    steps++; if (t.data[o * 4] + 2 < Math.min(t.data[A * 4], t.data[C * 4])) grooves++;
  }
  assert.ok(steps > 500 && grooves <= 0.002 * steps, `${grooves} grooves in ${steps} steps from a stone onto its lip`);
});
