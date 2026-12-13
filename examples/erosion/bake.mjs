// Bake the eroded world for the page: cook the scenes' stages with Daedala and write web/public/data/ in the formats the page
// reads (raw little-endian grids, row = +z, col = +x, the world's x and z in [-size/2, size/2]; heights in metres).
//
//   node bake.mjs            (or `daedala bake` in this folder; the console runs it on first view)
//
// About 25 s from a cold cache on an M-series Mac, a few seconds after (the cache is .daedala/cache, about 0.5 GB).
import { mkdirSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook, closeGpu, recordOutput } from 'daedala';
import { SIZE, FINE, buildParams } from './scenes/world.ts';
import { SUN, sunDir, buildMasks, buildLight, buildSnowline } from './scenes/maps.ts';
import { buildTrees, buildRocks, buildCover } from './scenes/forest.ts';
import { buildModels } from './scenes/models.ts';

const ROOT = new URL('.', import.meta.url).pathname;
const OUT = join(ROOT, 'web/public/data');
const CACHE = join(ROOT, '.daedala/cache');
const SCENE = join(ROOT, 'scenes/bake.ts');        // the graphs below are the bake's own; this names them for the cache and the log
mkdirSync(OUT, { recursive: true });
const T0 = performance.now(), sec = t => ((performance.now() - t) / 1000).toFixed(1) + ' s';
const written = [];
function write(name, data, G, nodes) {
  const file = join(OUT, name);
  writeFileSync(file, data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  recordOutput(file, { graph: G, nodes });
  written.push(name);
}
async function cooked(name, build) {
  let outs = [];
  const G = graph(name, g => { outs = build(g); g.output(...Object.values(outs)); });
  G.file = SCENE;
  const t = performance.now();
  const { values } = await cook(G, { cacheDir: CACHE, log: m => process.env.VERBOSE && console.log(m) });
  console.log(`  cooked ${name} in ${sec(t)}`);
  const byName = {}; for (const [k, ref] of Object.entries(outs)) byName[k] = values.get(ref.name ?? ref);
  return { G, v: byName, names: Object.fromEntries(Object.entries(outs).map(([k, r]) => [k, r.name ?? r])) };
}
const u8 = x => Math.max(0, Math.min(255, Math.round(x * 255)));
const fieldOf = geo => [...geo.fields.values()][0];
function blur(a, n, passes) {
  let s = Float32Array.from(a); const t = new Float32Array(a.length);
  for (let k = 0; k < passes; k++) {
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const c = j * n + i; t[c] = (s[c - (i > 0 ? 1 : 0)] + 2 * s[c] + s[c + (i < n - 1 ? 1 : 0)]) / 4; }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const c = j * n + i; s[c] = (t[c - (j > 0 ? n : 0)] + 2 * t[c] + t[c + (j < n - 1 ? n : 0)]) / 4; }
  }
  return s;
}
function half(a, n) { const m = n / 2, o = new Float32Array(m * m); for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) { const c = 2 * j * n + 2 * i; o[j * m + i] = (a[c] + a[c + 1] + a[c + n] + a[c + n + 1]) / 4; } return o; }

console.log('erosion bake');

// ---------------------------------------------------------------- terrain, masks, flow, lakes, light
let p;
const T = await cooked('bake-terrain', g => { p = { ...buildParams(g), snowline: buildSnowline(g) }; return { masks: buildMasks(g), light: buildLight(g), cover: buildCover(g) }; });
const F = fieldOf(T.v.masks), FL = fieldOf(T.v.light), N = F.dims[0];
if (N !== FINE) throw new Error(`the terrain is ${N} cells, the page wants ${FINE}`);
const L = k => (F.layers.has(k) ? F.layer(k) : FL.layer(k)), H = L('height');
let hmin = Infinity, hmax = -Infinity; for (const h of H) { if (h < hmin) hmin = h; if (h > hmax) hmax = h; }
const h16 = new Uint16Array(N * N); for (let i = 0; i < N * N; i++) h16[i] = Math.round((H[i] - hmin) / (hmax - hmin) * 65535);
const terrainNodes = [T.names.masks, T.names.light, T.names.cover];
write('height.bin', h16, T.G, terrainNodes);
{
  const slope = L('slope'), debris = L('debris'), silt = L('silt'), snow = L('snow'), acc = L('acc'), ao = L('ao'), carve = L('carve'), lakeext = L('lakeext');
  const a = new Uint8Array(N * N * 4), b = new Uint8Array(N * N * 4), fl = new Uint8Array(N * N * 4), fx = L('flowx'), fz = L('flowz'), wet = L('wet'), sun = L('sun');
  for (let i = 0; i < N * N; i++) {
    a.set([u8(slope[i] / 75), u8(debris[i]), u8(silt[i]), u8(snow[i])], i * 4);
    b.set([u8(acc[i]), u8(ao[i]), u8(carve[i]), u8(lakeext[i])], i * 4);
    fl.set([u8(0.5 + 0.5 * fx[i]), u8(0.5 + 0.5 * fz[i]), u8(acc[i]), u8(wet[i])], i * 4);
  }
  write('masks_a.bin', a, T.G, terrainNodes); write('masks_b.bin', b, T.G, terrainNodes); write('flow.bin', fl, T.G, terrainNodes);
  write('light_sun.bin', Uint8Array.from(sun, u8), T.G, terrainNodes);
}
// lake surfaces: the filled level where water stands, spread a little past the shore so the page's lake mesh meets the banks
{
  const lake = L('lake'), filled = L('filled'), pool = new Float32Array(N * N), lvl = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) { pool[i] = H[i] > p.sea + 1 && lake[i] > 0.3 ? 1 : 0; lvl[i] = pool[i] * filled[i]; }
  const ws = blur(pool, N, 6), wl = blur(lvl, N, 6), M = N / 2, hs = half(ws, N), hl = half(wl, N), out = new Uint16Array(M * M);
  for (let i = 0; i < M * M; i++) out[i] = Math.round(Math.min(65535, Math.max(0, ((hs[i] > 1e-3 ? hl[i] / hs[i] : hmin) - hmin) / (hmax - hmin) * 65535)));
  write('lake_level.bin', out, T.G, terrainNodes);
}
// ambient light (sky + bounce, square-root coded against its brightest) at half resolution, with the forest cover
let ambMax = 0;
{
  const r = L('ambr'), gg = L('ambg'), bb = L('ambb'), cov = fieldOf(T.v.cover).layer('cover');
  const lum = new Float32Array(N * N); for (let i = 0; i < N * N; i++) lum[i] = Math.max(r[i], gg[i], bb[i]);
  const sorted = Float32Array.from(lum).sort(); ambMax = sorted[Math.floor(sorted.length * 0.9995)];
  const M = N / 2, hr = half(r, N), hg = half(gg, N), hb = half(bb, N), hc = half(cov, N), out = new Uint8Array(M * M * 4);
  for (let i = 0; i < M * M; i++) out.set([u8(Math.sqrt(Math.min(1, hr[i] / ambMax))), u8(Math.sqrt(Math.min(1, hg[i] / ambMax))), u8(Math.sqrt(Math.min(1, hb[i] / ambMax))), u8(hc[i])], i * 4);
  write('light_amb.bin', out, T.G, terrainNodes);
}
console.log(`  terrain ${N}^2, heights ${hmin.toFixed(0)}..${hmax.toFixed(0)} m, ${sec(T0)}`);

// ---------------------------------------------------------------- forest and boulders
const S = await cooked('bake-scatter', g => ({ trees: buildTrees(g), rocks: buildRocks(g) }));
const MODEL_OF = { fir: 0, pine: 0, spruce: 1, birch: 1 };   // conifer_a (a fir's tiers) or conifer_b (a spruce's spire)
const counts = {};
{
  const t = S.v.trees, n = t.pointCount, P = t.P, sp = t.points.data('species'), sc = t.points.data('scale'), turn = t.points.data('turn');
  const names = t.detail.ecoscatter.species, treeline = p.snowline - 110;
  const rows = [[], []];
  for (let i = 0; i < n; i++) {
    const m = MODEL_OF[names[sp[i]]] ?? 0, y = P[i * 3 + 1];
    const tall = (12 + 8 * (1 - Math.min(1, Math.max(0, (y - p.sea) / (treeline - p.sea))))) * sc[i] * (m === 1 ? 0.95 : 1);
    rows[m].push([P[i * 3], y - 0.6, P[i * 3 + 2], tall, turn[i], (sc[i] - 0.75) * 2]);
  }
  const out = new Float32Array(n * 6); let k = 0; for (const r of rows) for (const v of r) { out.set(v, k); k += 6; }
  counts.trees = { conifer_a: rows[0].length, conifer_b: rows[1].length };
  write('trees.bin', out, S.G, [S.names.trees]);
}
{
  const r = S.v.rocks, n = r.pointCount, P = r.P, size = r.points.data('size'), yaw = r.points.data('yaw'), model = r.points.data('model');
  const rows = [[], []];
  for (let i = 0; i < n; i++) rows[model[i] > 0.5 ? 1 : 0].push([P[i * 3], P[i * 3 + 1] - 0.25 * size[i], P[i * 3 + 2], size[i], yaw[i], (i * 0.618034) % 1]);
  const out = new Float32Array(n * 6); let k = 0; for (const rr of rows) for (const v of rr) { out.set(v, k); k += 6; }
  counts.rocks = { boulder_a: rows[0].length, boulder_b: rows[1].length };
  write('rocks.bin', out, S.G, [S.names.rocks]);
}
console.log(`  ${counts.trees.conifer_a + counts.trees.conifer_b} trees, ${counts.rocks.boulder_a + counts.rocks.boulder_b} boulders, ${sec(T0)}`);

// ---------------------------------------------------------------- the models (the export op writes and records the file)
await cooked('bake-models', g => {
  const m = buildModels(g), list = Object.values(m).flatMap(x => [x.model, x.lo]);
  return { assets: g.export('assets', list, { file: join(OUT, 'assets.glb'), parts: 'part', attributes: ['wood'] }) };
});
written.push('assets.glb');

// ---------------------------------------------------------------- meta.json: what the page needs, and the bytes to load
const files = {
  height: 'height.bin uint16 res^2: (h - hmin) / (hmax - hmin) * 65535',
  masks_a: 'masks_a.bin rgba8 res^2: slope (0..75 degrees), scree, silt, snow',
  masks_b: 'masks_b.bin rgba8 res^2: flow accumulation (log), sky visibility, fresh cuts, lake extent',
  flow: 'flow.bin rgba8 res^2: direction x, z (0.5 + 0.5 d), accumulation, where the rain stops (sea, lakes)',
  lake_level: 'lake_level.bin uint16 (res/2)^2: lake surface, same scale as height',
  light_sun: 'light_sun.bin r8 res^2: soft sun visibility',
  light_amb: 'light_amb.bin rgba8 (res/2)^2: sqrt(ambient / amb_max) rgb, forest cover a',
  trees: 'trees.bin float32 x, y, z, height, turn, tint (metres): conifer_a then conifer_b',
  rocks: 'rocks.bin float32 x, y, z, size, turn, tint (metres): boulder_a then boulder_b',
  assets: 'assets.glb: conifer_a, conifer_b, boulder_a, boulder_b and their far copies (_lo); unit size',
};
const bytes = written.reduce((s, f) => s + statSync(join(OUT, f)).size, 0);
const meta = {
  made: 'Daedala', size: SIZE, res: N, sea: p.sea, snowline: p.snowline, hmin, hmax, params: p,
  layout: 'row = +z, col = +x; world x, z in [-size/2, size/2]; metres',
  light: { sun_dir: sunDir(), sun_color: SUN.color, sun_az: SUN.az, sun_el: SUN.el, amb_max: ambMax },
  counts, files, bytes,
};
writeFileSync(join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));
recordOutput(join(OUT, 'meta.json'), { graph: T.G, nodes: terrainNodes });
for (const f of readdirSync(OUT)) if (!written.includes(f) && f !== 'meta.json') console.log(`  (left over from an older bake: ${f})`);
console.log(`wrote ${written.length + 1} files, ${(bytes / 1e6).toFixed(1)} MB, in ${sec(T0)}`);
await closeGpu();
