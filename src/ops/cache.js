// cache: write a result as a streamed cache (daedala/cache): a folder of compact, gzipped chunks of frames that a page plays
// back as it goes (createCachePlayer). Any point result with frames (rigid's bakeFps), or without (one frame), or a volume
// field (one frame of its layer). The liquid op writes its own run with its `cache` setting. The input passes through.
import { join } from 'node:path';
import { createCacheWriter } from '../cache/writer.js';
import { opOutDir } from '../project/outdir.js';
import { nodeMemory } from '../geo/limits.js';

const cacheOp = {
  name: 'cache', version: 1, category: 'export', sideEffect: true,
  summary: "Write the input as a streamed cache for pages (a folder: cache.json and gzipped chunks of frames, positions quantized to the box): its frames if it has them (rigid's bakeFps), else its points as one frame, or a volume field's layer. Pages play it with daedala/cache's createCachePlayer. Passes the input through.",
  inputs: { min: 1, max: 1 },
  settings: {
    dir: { type: 'string', required: true, doc: 'The folder to write (relative to the scene file, inside its project); a cache written there before is replaced (its own files only).' },
    field: { type: 'string', default: '', doc: 'A volume field to write instead of the points (its first layer, or `layer`).' },
    layer: { type: 'string', default: '', doc: 'The field layer to write.' },
    bits: { type: 'int', default: 8, min: 8, max: 16, doc: 'Volume values: 8 or 16 bits.' },
    framesPerChunk: { type: 'int', default: 15, min: 1, max: 1000 },
  },
  reads: ['P', 'frames: P', 'or a volume field'], writes: ['(files)', 'detail.cache'],
  example: "g.cache('rubble_cache', settled, { dir: 'web/public/cache/rubble' })",
  cook(ctx, [src], s) {
    const { root, dir } = opOutDir(ctx, s.dir, 'The cache folder');
    let manifest;
    if (s.field) {
      const f = src.fields.get(s.field);
      if (!f || f.kind !== 'volume') ctx.fail('missing_field', `The input has no volume field '${s.field}'.`);
      const name = s.layer || [...f.layers.keys()][0];
      const w = createCacheWriter(dir, { root, kind: 'volume', fps: 1, dims: f.dims, origin: f.origin, dx: f.dx, bits: s.bits === 16 ? 16 : 8, framesPerChunk: s.framesPerChunk });
      w.add({ data: f.layer(name) });
      manifest = w.close();
    } else {
      const n = src.pointCount;
      if (!n) ctx.fail('empty_input', 'Nothing to write: the input has no points.');
      const fr = src.frames, P = fr?.attribs?.get('P');
      const count = P ? P.data.length / (n * 3) : 1, fps = fr?.fps ?? 1;
      const frameP = k => (P ? P.data.subarray(k * n * 3, (k + 1) * n * 3) : src.P);
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < count; k++) { const a = frameP(k); for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], a[i * 3 + c]); hi[c] = Math.max(hi[c], a[i * 3 + c]); } }
      const w = createCacheWriter(dir, { root, kind: 'points', fps, box: [lo, hi.map((h, c) => Math.max(h, lo[c] + 1e-6))], framesPerChunk: s.framesPerChunk });
      // (a frame's velocities each, on the node's account: all of them together are the size of the input's frames)
      const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'cache');
      for (let k = 0; k < count; k++) {
        const a = frameP(k), b = frameP(Math.min(k + 1, count - 1)), v = mem.alloc(Float32Array, n * 3, "a frame's velocities");
        if (count > 1) for (let i = 0; i < n * 3; i++) v[i] = (b[i] - a[i]) * fps * (k + 1 < count ? 1 : 0);
        w.add({ P: a, v });
      }
      manifest = w.close();
    }
    ctx.output?.(join(dir, 'cache.json'));   // output provenance (.daedala/outputs.json)
    const g = src.clone();
    g.detail.cache = { dir, kind: manifest.kind, frames: manifest.frames, chunks: manifest.chunks.length, bytes: manifest.bytes };
    return g;
  },
};

export default [cacheOp];
