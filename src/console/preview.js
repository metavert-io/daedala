// A cooked node's geometry as a small binary pack for the console's three.js preview: read from the node's cache file
// (nothing is cooked here), with its triangles, lines, points, per-point colours and heightfields turned into meshes.
//
// The pack: 'DPV1', a u32 header length, the header (JSON, padded to 4 bytes), then 4-byte aligned blocks:
//   header: { points, tris, lines, bounds: [min xyz, max xyz], frame?, fields: [...], notes: [...],
//             blocks: { positions: { offset, length }, colors?, tris?, lines? } }   (offsets from the first block)
//   positions f32 x3, colors f32 x3 (0..1), tris u32 x3 and lines u32 x2 (indices into positions)
//
// The cache folder and the file are the project's state (confine.js): the folder where it really is, only inside its project
// (or, for a trusted project, where its person linked it) and through no link out of an untrusted one; the file a plain file
// in it (never a link, a pipe or a device), at most PREVIEW_MAX bytes. A project need not be trusted to be previewed: what
// is read is its own cache, so it is read as a cook reads one (graph/cook.js readCacheFile: its size and header checked
// before its body is read, the header held to GEO_LIMITS from what it says the geometry holds), decoded with checks
// (geometry.js decode) and held to GEO_LIMITS again; and the pack is built in memory the size of the pack, not of the
// geometry (its triangles sampled as they are counted, never all listed first).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { decode, dgeoShape } from '../geo/geometry.js';
import { GEO_LIMITS, checkGeometry } from '../geo/limits.js';
import { readCacheFile } from '../graph/cook.js';
import { statePath } from '../project/confine.js';

const FULL = { tris: 3e6, points: 4e6, lines: 2e6, grid: 512 }, LIGHT = { tris: 24000, points: 20000, lines: 20000, grid: 64 };

export const PREVIEW_MAX = 512 * 1024 * 1024;

// The cache file of a key (16 hex or more), or null: a plain file in the cache folder where it really is (cacheDir is the
// project's <project>/.daedala/cache as named; statePath throws when it leads out). Links in it are passed over.
export function cacheFileFor(cacheDir, key) {
  if (!/^[0-9a-f]{16,64}$/.test(key)) return null;
  const at = statePath(cacheDir, "The project's cache");
  let names = [];
  try { names = readdirSync(at, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name); } catch { return null; }
  const f = names.find(n => n.startsWith(key) && n.endsWith('.dgeo'));
  return f ? join(at, f) : null;
}

// light: a small pack for a node's thumbnail in the graph (cached by file, since a cache file's content never changes)
// file: what cacheFileFor found; read as a plain file of at most PREVIEW_MAX bytes
const lightCache = new Map();
export function previewFromFile(file, { light = false } = {}) {
  if (light && lightCache.has(file)) { const c = lightCache.get(file); lightCache.delete(file); lightCache.set(file, c); return c; }
  const held = g => checkGeometry(g, GEO_LIMITS, 'The cached geometry');
  const buf = readCacheFile(file, h => held(dgeoShape(h)), { max: PREVIEW_MAX }), g = decode(buf);
  held(g);
  const r = { pack: previewPack(g, light ? LIGHT : FULL), bytes: buf.length };
  if (light) { lightCache.set(file, r); let total = 0; for (const v of lightCache.values()) total += v.pack.length; while (total > 64e6 && lightCache.size > 1) { const [k, v] = lightCache.entries().next().value; lightCache.delete(k); total -= v.pack.length; } }
  return r;
}

export function previewPack(g, L = FULL) {
  const MAX_TRIS = L.tris, MAX_POINTS = L.points, MAX_LINES = L.lines, MAX_GRID = L.grid;
  const notes = [];
  let P = g.pointCount && g.points.has('P') ? g.points.data('P') : new Float32Array(0);
  let frame = null;
  const fp = g.frames?.attribs?.get('P');
  if (fp && fp.size === 3 && g.frames.times.length) {
    const n = g.frames.times.length, k = n - 1, len = g.pointCount * 3;
    if (fp.data.length >= (k + 1) * len) { P = fp.data.subarray(k * len, (k + 1) * len); frame = { index: k, of: n, time: g.frames.times[k] }; notes.push(`the last of ${n} frames`); }
  }
  let colors = null;
  if (g.pointCount && g.points.has('Cd')) { const a = g.points.get('Cd'); if (a.type === 'f32' && a.size === 3) colors = a.data; }

  // triangles of the closed polygons, as point indices
  let tris = null, lines = null;
  if (g.primCount) {
    // (the fan triangles of the closed polygons, geometry.js triangulate's, counted first and every step-th kept as it
    // is met: never the whole list, which a polygon of millions of corners would make gigabytes of)
    let nt = 0;
    for (let p = 0; p < g.primCount; p++) if (g.primClosed[p]) nt += Math.max(0, g.primStart[p + 1] - g.primStart[p] - 2);
    if (nt) {
      const step = nt > MAX_TRIS ? Math.ceil(nt / MAX_TRIS) : 1;
      if (step > 1) notes.push(`every ${step}th of ${nt} triangles`);
      tris = new Uint32Array(Math.ceil(nt / step) * 3);
      let o = 0, t = 0;
      for (let p = 0; p < g.primCount; p++) {
        if (!g.primClosed[p]) continue;
        const a = g.primStart[p], b = g.primStart[p + 1];
        for (let v = a + 1; v + 1 < b; v++, t++) if (t % step === 0) { tris[o++] = g.vertPoint[a]; tris[o++] = g.vertPoint[v]; tris[o++] = g.vertPoint[v + 1]; }
      }
      tris = tris.subarray(0, o);
    }
    let nl = 0;
    for (let p = 0; p < g.primCount; p++) if (!g.primClosed[p]) nl += Math.max(0, g.primStart[p + 1] - g.primStart[p] - 1);
    if (nl) {
      const step = nl > MAX_LINES ? Math.ceil(nl / MAX_LINES) : 1;
      if (step > 1) notes.push(`every ${step}th of ${nl} line segments`);
      lines = new Uint32Array(Math.ceil(nl / step) * 2);
      let o = 0, k = 0;
      for (let p = 0; p < g.primCount; p++) {
        if (g.primClosed[p]) continue;
        for (let v = g.primStart[p]; v + 1 < g.primStart[p + 1]; v++, k++) if (k % step === 0) { lines[o++] = g.vertPoint[v]; lines[o++] = g.vertPoint[v + 1]; }
      }
      lines = lines.subarray(0, o);
    }
  }
  // points alone: thin them when there are too many
  if (!tris && !lines && P.length / 3 > MAX_POINTS) {
    const n = P.length / 3, step = Math.ceil(n / MAX_POINTS), out = new Float32Array(Math.ceil(n / step) * 3);
    let o = 0;
    for (let i = 0; i < n; i += step) { out[o++] = P[i * 3]; out[o++] = P[i * 3 + 1]; out[o++] = P[i * 3 + 2]; }
    notes.push(`every ${step}th of ${n} points`);
    P = out.subarray(0, o);
    if (colors) colors = null;
  }

  // heightfields become a grid mesh (thinned to at most MAX_GRID samples a side), after the geometry's own points; a cache
  // file may hold any number of them, so at most MAX_FIELDS are drawn and MAX_GRID_TOTAL samples in all
  const fields = [], MAX_FIELDS = 16, MAX_GRID_TOTAL = 4 * MAX_GRID * MAX_GRID;
  let drawn = 0, samples = 0, left = 0;
  for (const [name, f] of g.fields ?? []) {
    fields.push({ name, kind: f.kind, dims: f.dims, layers: [...f.layers.keys()] });
    if (f.kind !== 'height' || !f.layers.has('height')) continue;
    const [nx, nz] = f.dims, sx = Math.max(1, Math.ceil(nx / MAX_GRID)), sz = Math.max(1, Math.ceil(nz / MAX_GRID));
    const gx = Math.ceil(nx / sx), gz = Math.ceil(nz / sz), h = f.layer('height'), base = P.length / 3;
    if (drawn >= MAX_FIELDS || samples + gx * gz > MAX_GRID_TOTAL || h.length < nx * nz) { left++; continue; }
    drawn++; samples += gx * gz;
    const grid = new Float32Array(gx * gz * 3);
    for (let j = 0; j < gz; j++) for (let i = 0; i < gx; i++) {
      const ix = Math.min(nx - 1, i * sx), iz = Math.min(nz - 1, j * sz), o = (j * gx + i) * 3;
      grid[o] = f.origin[0] + (ix + 0.5) * f.dx; grid[o + 1] = h[iz * nx + ix]; grid[o + 2] = f.origin[2] + (iz + 0.5) * f.dx;
    }
    const gt = new Uint32Array((gx - 1) * (gz - 1) * 6);
    let o = 0;
    for (let j = 0; j + 1 < gz; j++) for (let i = 0; i + 1 < gx; i++) {
      const a = base + j * gx + i, b = a + 1, c = a + gx, d = c + 1;
      gt[o++] = a; gt[o++] = c; gt[o++] = b; gt[o++] = b; gt[o++] = c; gt[o++] = d;
    }
    const np = new Float32Array(P.length + grid.length); np.set(P); np.set(grid, P.length); P = np;
    if (colors) { const nc = new Float32Array(P.length); nc.set(colors); nc.fill(0.6, colors.length); colors = nc; }
    tris = tris ? concatU32(tris, gt) : gt;
    if (sx > 1 || sz > 1) notes.push(`field '${name}' thinned to ${gx} x ${gz}`);
  }
  if (left) notes.push(`${left} more heightfield${left > 1 ? 's' : ''} not drawn`);
  if ([...(g.fields?.values() ?? [])].some(f => f.kind === 'volume')) notes.push('volumes are not drawn: the inspector lists them');

  const n = P.length / 3, bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const v = P[i * 3 + c]; if (Number.isFinite(v)) { if (v < bounds[c]) bounds[c] = v; if (v > bounds[c + 3]) bounds[c + 3] = v; } }
  if (!n) bounds.fill(0);

  const blocks = {}, parts = [];
  let off = 0;
  const put = (name, arr) => { if (!arr || !arr.length) return; blocks[name] = { offset: off, length: arr.length }; const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); parts.push(b); off += b.length; };
  put('positions', P); put('colors', colors && colors.length === P.length ? colors : null); put('tris', tris); put('lines', lines);
  const header = { points: n, tris: tris ? tris.length / 3 : 0, lines: lines ? lines.length / 2 : 0, bounds, ...(frame ? { frame } : {}), fields, notes, blocks };
  let hj = Buffer.from(JSON.stringify(header));
  const pad = (4 - (hj.length % 4)) % 4;
  if (pad) hj = Buffer.concat([hj, Buffer.from(' '.repeat(pad))]);
  const head = Buffer.alloc(8);
  head.write('DPV1', 0, 'latin1'); head.writeUInt32LE(hj.length, 4);
  return Buffer.concat([head, hj, ...parts]);
}

function concatU32(a, b) { const c = new Uint32Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; }
