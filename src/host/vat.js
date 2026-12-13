// writeVat: the vat op's result as the files a page loads (daedala/nodes/vat's loadVat): a manifest and one binary file with
// the rest mesh (positions, normals, uvs, triangles; for rigid, each point's piece and pivot) and the texture's data.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import { Geometry } from '../geo/geometry.js';
import { textureData } from '../nodes/vat-core.js';
import { fail } from '../errors.js';

/** writeVat(result, file) -> { manifest, bytes }: writes <file>.json and <file>.bin (file without an extension). */
export function writeVat(result, file) {
  const m = result instanceof Geometry ? result.detail.vat : null;
  if (!m) fail('bad_input', 'writeVat takes the result of the vat op (a geometry with detail.vat).');
  const g = result, tri = [];
  for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], b = g.primStart[p + 1]; if (!g.primClosed[p] || b - a < 3) continue; for (let k = a + 1; k + 1 < b; k++) tri.push(g.vertPoint[a], g.vertPoint[k], g.vertPoint[k + 1]); }
  const parts = [['P', Float32Array.from(g.P)], ['N', Float32Array.from(g.points.data('N'))]];
  if (g.points.has('uv')) parts.push(['uv', Float32Array.from(g.points.data('uv'))]);
  parts.push(['index', Uint32Array.from(tri)]);
  if (g.points.has('vatPiece')) parts.push(['piece', Float32Array.from(g.points.data('vatPiece'))], ['pivot', Float32Array.from(g.points.data('vatPivot'))]);
  parts.push(['data', textureData(m, g.fields.get(m.field))]);
  const buffers = {}, chunks = []; let off = 0;
  for (const [k, a] of parts) { const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength), pad = (4 - (b.length % 4)) % 4; buffers[k] = { offset: off, length: a.length }; chunks.push(b, Buffer.alloc(pad)); off += b.length + pad; }
  mkdirSync(dirname(file), { recursive: true });
  const bin = Buffer.concat(chunks); writeFileSync(`${file}.bin`, bin);
  const manifest = { ...m, kind: m.kind, version: 1, generator: 'daedala-vat', bin: `${basename(file)}.bin`, buffers };
  delete manifest.field;
  writeFileSync(`${file}.json`, JSON.stringify(manifest, null, 1));
  return { manifest, bytes: bin.length };
}
