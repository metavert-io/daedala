// writeImage: a field's layers packed into the channels of an 8-bit RGBA PNG (textures for pages: an atlas from bake, a tile
// from a fieldwrangle). The top row of the image is the field's last row (field rows run up, as v does in a texture that a
// page loads with flipY).
//
// The file is the program's own choice (a bake script's), used as given, except inside an MCP call, where it must stay
// inside the server's root, links followed (project/outdir.js scriptFile); it is written by an exclusive temporary file
// and a rename, never through a link, a pipe or a device standing at its name.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { encodePNG } from './png.js';
import { writeFileExclusive } from '../cache/writer.js';
import { scriptFile, scriptFileReal } from '../project/outdir.js';
import { makeFolder } from '../project/confine.js';
import { Geometry, Field } from '../geo/geometry.js';
import { fail, suggest } from '../errors.js';

const toSrgb = x => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);

/**
 * writeImage(source, channels, file, options?)
 *  source: a Field, or a Geometry with one field (or options.field naming it).
 *  channels: { r, g, b, a }, each one of
 *    'layer'               the layer's value, clamped to 0..1 ('normal.x' is read as 'normal_x')
 *    ['layer', lo, hi]     (value - lo) / (hi - lo): ['normal_x', -1, 1] for a signed normal
 *    0.5                   a constant
 *    (at, i) => value      your own: at('layer') is that layer at this texel, i its index
 *    { layer | fn, lo, hi, srgb }   the same with linear -> sRGB conversion
 *  A missing a is 1 (opaque). options: { field, srgb: true converts r, g and b from linear to sRGB }.
 * Returns { file, bytes, width, height }.
 */
export function writeImage(source, channels, file, options = {}) {
  let f = source;
  if (source instanceof Geometry) {
    if (options.field) f = source.fields.get(options.field);
    else if (source.fields.size === 1) f = [...source.fields.values()][0];
    if (!(f instanceof Field)) fail('missing_field', options.field ? `The geometry has no field '${options.field}'.` : `The geometry has ${source.fields.size} fields; name one with options.field.`, { hint: `Fields: ${[...source.fields.keys()].join(', ') || 'none'}.` });
  }
  if (!(f instanceof Field) || f.dims.length !== 2) fail('bad_field', 'writeImage needs a 2D field (an atlas from bake, a height field).');
  const [w, h] = f.dims, layer = name => {
    const n = String(name).replace('.', '_');
    if (!f.layers.has(n)) { const close = suggest(n, [...f.layers.keys()]); fail('missing_layer', `The field has no layer '${n}'.`, { hint: `Layers: ${[...f.layers.keys()].join(', ')}.${close.length ? ` Did you mean ${close.join(' or ')}?` : ''}` }); }
    return f.layers.get(n);
  };
  const cache = new Map(), get = name => { if (!cache.has(name)) cache.set(name, layer(name)); return cache.get(name); };
  const compile = (spec, key) => {
    if (spec === undefined) return key === 'a' ? () => 1 : () => 0;
    if (typeof spec === 'number') return () => spec;
    if (typeof spec === 'string') { const d = get(spec); return i => d[i]; }
    if (Array.isArray(spec)) { const d = get(spec[0]), lo = spec[1] ?? 0, hi = spec[2] ?? 1; return i => (d[i] - lo) / (hi - lo); }
    if (typeof spec === 'function') { let cur = 0; const at = name => get(name)[cur]; return i => { cur = i; return spec(at, i); }; }
    if (spec && typeof spec === 'object') {
      const inner = compile(spec.fn ?? spec.layer, key), lo = spec.lo ?? 0, hi = spec.hi ?? 1;
      return spec.srgb ? i => toSrgb(Math.min(1, Math.max(0, (inner(i) - lo) / (hi - lo)))) : i => (inner(i) - lo) / (hi - lo);
    }
    fail('bad_channel', `Channel ${key} must be a layer name, [layer, lo, hi], a number, a function or an object; got ${JSON.stringify(spec)}.`);
  };
  const fns = ['r', 'g', 'b', 'a'].map(k => compile(channels[k], k));
  for (const k of Object.keys(channels)) if (!['r', 'g', 'b', 'a'].includes(k)) fail('bad_channel', `Unknown channel '${k}': use r, g, b and a.`);
  const px = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const y = h - 1 - row;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = (row * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        let v = fns[c](i);
        if (!Number.isFinite(v)) fail('nan_written', `Channel ${'rgba'[c]} is ${v} at texel (${x}, ${y}).`);
        v = Math.min(1, Math.max(0, v));
        if (options.srgb && c < 3) v = toSrgb(v);
        px[o + c] = Math.round(v * 255);
      }
    }
  }
  const png = encodePNG(px, w, h), at = scriptFile(file, 'The image file');
  scriptFolder(at, 'The image file');
  writeFileExclusive(at, png, { real: scriptFileReal() });
  return { file, bytes: png.length, width: w, height: h };
}

// The folder of a file scriptFile returned, made when it is not there. Within an MCP call (a real path, checked inside the
// root): each folder made in its real parent, never through a link that came onto the path since (confine.js makeFolder);
// else the program's own path, as it gave it.
export function scriptFolder(at, what) {
  if (scriptFileReal()) makeFolder(dirname(at), { what: `${what}'s folder` });
  else mkdirSync(dirname(at), { recursive: true });
}
