// writeVat: the vat op's result as the files a page loads (daedala/nodes/vat's loadVat): a manifest and one binary file with
// the rest mesh (positions, normals, uvs, triangles; for rigid, each point's piece and pivot) and the texture's data.
// The files are the program's own choice, used as given, except inside an MCP call, where they must stay inside the
// server's root (project/outdir.js scriptFile); each is written by an exclusive temporary file and a rename.
import { mkdirSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import { writeFileExclusive } from '../cache/writer.js';
import { scriptFile, scriptFileReal } from '../project/outdir.js';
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
  const binAt = scriptFile(`${file}.bin`, 'The VAT binary'), jsonAt = scriptFile(`${file}.json`, 'The VAT manifest');
  mkdirSync(dirname(binAt), { recursive: true });
  const bin = Buffer.concat(chunks); writeFileExclusive(binAt, bin, { real: scriptFileReal() });
  const manifest = { ...m, kind: m.kind, version: 1, generator: 'daedala-vat', bin: `${basename(file)}.bin`, buffers };
  delete manifest.field;
  mkdirSync(dirname(jsonAt), { recursive: true });
  writeFileExclusive(jsonAt, JSON.stringify(manifest, null, 1), { real: scriptFileReal() });
  return { manifest, bytes: bin.length };
}
