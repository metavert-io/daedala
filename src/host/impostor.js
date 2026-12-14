// writeImpostor: the impostor op's atlas as the files a page loads (daedala/nodes/impostor's loadImpostorAtlas): three PNGs
// (colour: albedo in sRGB with coverage; normal: the object-frame normal as 0..1; extra: depth, roughness, translucency),
// each premultiplied by coverage over a cleared background as the page's own bake makes them, and a manifest beside them.
// The files are the program's own choice, used as given, except inside an MCP call, where they must stay inside the
// server's root (project/outdir.js scriptFile, writeImage likewise); each is written by an exclusive temporary file and a
// rename.
import { mkdirSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import { Geometry } from '../geo/geometry.js';
import { writeImage } from './image.js';
import { fail } from '../errors.js';
import { writeFileExclusive } from '../cache/writer.js';
import { scriptFile, scriptFileReal } from '../project/outdir.js';

/**
 * writeImpostor(result, file) -> { manifest, files, bytes }
 *  result: the impostor op's Geometry (detail.impostor and its field). file: the path without an extension; writes
 *  <file>.json, <file>.color.png, <file>.normal.png and <file>.extra.png.
 */
export function writeImpostor(result, file) {
  const det = result instanceof Geometry ? result.detail.impostor : null;
  if (!det) fail('bad_input', 'writeImpostor takes the result of the impostor op (a geometry with detail.impostor).');
  const f = result.fields.get(det.field), jsonAt = scriptFile(`${file}.json`, 'The impostor manifest');
  mkdirSync(dirname(jsonAt), { recursive: true });
  const base = basename(file), a = at => at('alpha');
  const files = { color: `${base}.color.png`, normal: `${base}.normal.png`, extra: `${base}.extra.png` };
  let bytes = 0;
  bytes += writeImage(f, { r: { layer: 'Cd_r', srgb: true }, g: { layer: 'Cd_g', srgb: true }, b: { layer: 'Cd_b', srgb: true }, a: 'alpha' }, `${file}.color.png`).bytes;
  bytes += writeImage(f, { r: (at) => (at('normal_x') * 0.5 + 0.5) * a(at), g: (at) => (at('normal_y') * 0.5 + 0.5) * a(at), b: (at) => (at('normal_z') * 0.5 + 0.5) * a(at), a: 'alpha' }, `${file}.normal.png`).bytes;
  bytes += writeImage(f, { r: (at) => (at('depth') * 0.5 + 0.5) * a(at), g: (at) => at('roughness') * a(at), b: (at) => at('translucency') * a(at), a: 'alpha' }, `${file}.extra.png`).bytes;
  const extent = det.extent ?? [det.radius, det.radius];
  const manifest = { kind: 'daedala-impostor', version: 1, frames: det.frames, size: det.size, height: det.height ?? det.size, hemi: det.hemi, W: det.W, H: det.H, cols: 1, rows: 1, slots: [{ col: 0, row: 0, center: det.center, radius: det.radius, extent }], center: det.center, radius: det.radius, extent, files };
  const json = JSON.stringify(manifest, null, 1);
  writeFileExclusive(jsonAt, json, { real: scriptFileReal() }); bytes += json.length;
  return { manifest, files, bytes };
}
