// The stone tile (src/ground/stones.js):
// - it covers what was asked (or as near as the stones fit), and the same seed gives the same tile;
// - sizes follow the power law: a steeper slope gives more small stones, and the small ones have the higher ranks (sand
//   buries them first), so the cover kept grows from none at density 0 to all of it at 1;
// - the tile wraps: its last column runs on into its first as smoothly as any two neighbours do;
// - varnish darkens the stones' tops; the palette's kinds come out in their shares;
// - the albedo is premultiplied (no colour where there is no stone) and the mean is the stones' own;
// - settings are checked and the work bounded (STONE_LIMITS).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stoneTile, coverTable, coverAt, STONE_LIMITS, STONE_PALETTES, checkPalette } from '../../src/ground/stones.js';

const small = o => stoneTile({ size: 192, tile: 0.4, seed: 3, cover: 0.7, radius: [0.002, 0.02], ...o });
const refused = (fn, re) => assert.throws(fn, e => e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError) && re.test(e.message), `refused (${re})`);
// the stones as the tile marks them: each texel's hash (B) names its stone, its rank (G) is the stone's
function stones(t) {
  const N = t.size, by = new Map();
  for (let o = 0; o < N * N; o++) { if (!t.data[o * 4]) continue; const k = t.data[o * 4 + 2]; const s = by.get(k) ?? { n: 0, rank: 0 }; s.n++; s.rank += t.data[o * 4 + 1]; by.set(k, s); }
  return [...by.values()].map(s => ({ area: s.n, rank: s.rank / s.n / 255 }));
}

test('stoneTile: covers what was asked, seeded', () => {
  const t = small();
  assert.ok(Math.abs(t.cover - 0.7) < 0.02, `cover ${t.cover}`);
  assert.ok(t.stones > 100, `${t.stones} stones`);
  const u = small();
  assert.deepEqual(u.data, t.data); assert.deepEqual(u.albedo, t.albedo);
  assert.notDeepEqual(small({ seed: 4 }).data, t.data);
  // a sparse tile stops at what was asked
  assert.ok(Math.abs(small({ cover: 0.3 }).cover - 0.3) < 0.02);
});

test('stoneTile: a power law of sizes; the small stones ranked higher, so the cover kept grows with density', () => {
  const shallow = small({ slope: 1.5 }), steep = small({ slope: 3.2 });
  const mean = t => { const s = stones(t); return s.reduce((a, b) => a + b.area, 0) / s.length; };
  assert.ok(mean(steep) < 0.8 * mean(shallow), `a steeper law, smaller stones: ${mean(steep).toFixed(1)} vs ${mean(shallow).toFixed(1)} texels`);
  const s = stones(shallow).sort((a, b) => a.area - b.area), q = Math.floor(s.length / 4);
  const r = list => list.reduce((a, b) => a + b.rank, 0) / list.length;
  assert.ok(r(s.slice(0, q)) > r(s.slice(-q)) + 0.1, `small ranked ${r(s.slice(0, q)).toFixed(2)}, large ${r(s.slice(-q)).toFixed(2)}`);
  const tab = coverTable(shallow, 16);
  assert.equal(tab.length, 17); assert.equal(tab[0], 0); assert.ok(Math.abs(tab[16] - shallow.cover) < 1e-9);
  for (let i = 1; i <= 16; i++) assert.ok(tab[i] >= tab[i - 1], 'never less at a higher density');
  assert.equal(coverAt(shallow.coverCurve, 0.5), shallow.coverAt(0.5));
});

test('stoneTile: the tile wraps', () => {
  const t = small({ cover: 0.8 }), N = t.size, h = (i, j) => t.data[(j * N + i) * 4];
  // texels across the seam belong to the same stones about as often as any two neighbouring columns
  const same = (a, b) => { let n = 0, s = 0; for (let j = 0; j < N; j++) { const x = h(a, j) > 0, y = h(b, j) > 0; if (x || y) { n++; if (x && y && t.data[(j * N + a) * 4 + 2] === t.data[(j * N + b) * 4 + 2]) s++; } } return s / n; };
  const seam = same(N - 1, 0), inner = (same(10, 11) + same(90, 91) + same(150, 151)) / 3;
  assert.ok(seam > 0.75 * inner, `across the seam ${seam.toFixed(2)}, inside ${inner.toFixed(2)}`);
});

test('stoneTile: varnish darkens the tops; kinds in their shares; premultiplied albedo; the mean is the stones\'', () => {
  const lum = t => { let s = 0, n = 0; for (let o = 0; o < t.size * t.size; o++) if (t.albedo[o * 4 + 3]) { s += t.albedo[o * 4] + t.albedo[o * 4 + 1] + t.albedo[o * 4 + 2]; n++; } return s / n; };
  assert.ok(lum(small({ varnish: 0.6 })) < lum(small({ varnish: 0 })) - 3, 'darker with varnish');
  // one kind only: every stone between its two colours (give or take the per-stone and speckle variation)
  const red = [{ share: 1, from: [200, 40, 30], to: [180, 30, 20], varnish: 0, speckle: false }], t = small({ palette: red });
  for (let o = 0; o < t.size * t.size; o++) if (t.albedo[o * 4 + 3]) { assert.ok(t.albedo[o * 4] > 2 * t.albedo[o * 4 + 1], 'red'); }
  // two kinds, 3 to 1: their stones in about that share
  const two = small({ palette: [{ share: 3, from: [200, 200, 200], to: [200, 200, 200], varnish: 0 }, { share: 1, from: [40, 40, 40], to: [40, 40, 40], varnish: 0 }] });
  let pale = 0, dark = 0; for (let o = 0; o < two.size * two.size; o++) if (two.albedo[o * 4 + 3]) (two.albedo[o * 4] > 120 ? pale++ : dark++);
  assert.ok(pale / dark > 2 && pale / dark < 4.5, `pale to dark ${(pale / dark).toFixed(2)} (3 asked)`);
  for (let o = 0; o < t.size * t.size; o++) if (!t.albedo[o * 4 + 3]) assert.ok(!t.albedo[o * 4] && !t.data[o * 4], 'no colour, no height where there is no stone');
  assert.ok(t.mean[0] > 0.3 && t.mean[1] < 0.05, `the mean is the stones' own (${t.mean.map(v => v.toFixed(3))})`);
  assert.equal(STONE_PALETTES.desert.length, 7); checkPalette(STONE_PALETTES.desert);
});

test('stoneTile: settings checked, work bounded (STONE_LIMITS)', () => {
  refused(() => stoneTile({ size: STONE_LIMITS.size + 1 }), /size/);
  refused(() => stoneTile({ size: 64, radius: [0.02, 0.01] }), /radius\[1\]/);
  refused(() => stoneTile({ size: 64, tile: 1, radius: [0.01, 0.5] }), /radius\[1\]/);
  refused(() => stoneTile({ size: 64, tile: 1, radius: [0.001, 0.1] }), /radius\[0\]/);
  refused(() => stoneTile({ size: 1024, cover: 2 }), /cover/);
  refused(() => stoneTile({ size: 1024, palette: [] }), /palette/);
  refused(() => stoneTile({ size: 1024, palette: [{ share: 1, from: [300, 0, 0], to: [0, 0, 0] }] }), /palette\[0\]\.from/);
  refused(() => stoneTile({ size: 1024, sides: [2, 5] }), /sides/);
  refused(() => stoneTile({ size: 1024, wear: [] }), /wear/);
  refused(() => stoneTile({ size: 1024, seed: 1.5 }), /seed/);
  // big stones on a fine grid: refused before it starts, by the work it would take
  assert.throws(() => stoneTile({ size: 4096, tile: 4, cover: 1, radius: [0.5, 1], slope: 0, tries: 64 }), e => e.code === 'over_limit' && /STONE_LIMITS\.work/.test(e.message));
});

// One radius for every stone (radius [r, r]) is allowed: the size's share of a stone's rank was (r - r0) / (r1 - r0) = 0 / 0,
// so every rank was NaN, the rank bytes 0 and the cover curve empty (nothing kept even at density 1).
test('stoneTile: one radius for all still ranks the stones, and the cover kept reaches the cover at density 1', () => {
  const t = stoneTile({ size: 128, tile: 0.5, cover: 0.7, radius: [0.01, 0.01] });
  assert.ok(t.cover > 0.5, `cover ${t.cover}`);
  assert.ok(Math.abs(t.coverAt(1) - t.cover) < 1e-12, `kept at density 1: ${t.coverAt(1)} of ${t.cover}`);
  assert.ok(t.coverAt(0) === 0 && t.coverAt(0.5) > 0 && t.coverAt(0.5) < t.cover, `half: ${t.coverAt(0.5)}`);
  const ranks = stones(t).map(s => s.rank);
  assert.ok(ranks.every(r => r > 0.1 && r < 0.9), 'every stone ranked, by its draw alone');
  for (const v of t.coverCurve) assert.ok(Number.isFinite(v));
});

// A drawn pair's least and its spread together stay within the control's range: bury [0.6, 0.5] drew burials past the
// whole stone (1 - bury^2 below zero: a dome's edge NaN, and a division by 1 - bury at or below zero).
test('stoneTile: a drawn pair is held to its range as a whole (least + spread)', () => {
  refused(() => small({ profile: 'dome', bury: [0.6, 0.5] }), /bury\[1\]/);
  refused(() => small({ bury: [0.9, 0.1] }), /bury\[1\]/);
  refused(() => small({ profile: 'dome', round: [10, 7] }), /round\[1\]/);
  refused(() => small({ coat: { share: 0.3, from: [90, 64, 46], to: [60, 44, 34], strength: [0.7, 0.5] } }), /coat\.strength\[1\]/);
  refused(() => small({ grit: { cover: 0.2, rank: [0.5, 0.6] } }), /grit\.rank\[1\]/);
  refused(() => small({ grit: { cover: 0.2, size: [4, 5] } }), /grit\.size\[1\]/);
  // (the whole range still taken: a burial of 0.95 at most, every height finite)
  const t = small({ profile: 'dome', bury: [0.5, 0.45] });
  assert.ok(t.stones > 50);
  for (let o = 0; o < t.size * t.size * 4; o++) assert.ok(Number.isInteger(t.data[o]));
  const H = []; for (let o = 0; o < t.size * t.size; o++) H.push(t.data[o * 4]);
  assert.ok(H.some(v => v > 0), 'stones show');
});
