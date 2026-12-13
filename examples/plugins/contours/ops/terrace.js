// terrace: heights stepped into terraces. An op is a plain object: name, version, category, summary, inputs, settings (each
// with a type, a default and a doc), an example, and cook(ctx, inputs, settings), which returns a new Geometry (never
// change an input: clone it). `daedala describe terrace` shows what is written here.
export default {
  name: 'terrace', version: 1, category: 'fields',
  summary: "Step heights into terraces: a height field's layer and the points' y. Each step is flat, then rises over the last share of its height (sharpness): rice paddies, mesas, a contour model.",
  inputs: { min: 1, max: 1, doc: 'A height field, a mesh or points.' },
  settings: {
    step: { type: 'number', default: 0.5, min: 1e-6, doc: 'Height of one terrace (m).' },
    sharpness: { type: 'number', default: 0.2, min: 0, max: 1, doc: 'Share of each step spent rising: 0 is a sheer wall, 1 leaves the slope as it was.' },
    offset: { type: 'number', default: 0, doc: 'A height where a terrace begins.' },
    layer: { type: 'string', default: 'height', doc: "The height fields' layer to step." },
  },
  reads: ['P', 'fields: <layer>'], writes: ['P', 'fields: <layer>', 'detail.terrace (levels, flat: the share of samples on a flat)'],
  example: "g.terrace('steps', ground, { step: 0.5, sharpness: 0.2 })",
  pitfalls: ['A height field coarser than a step cannot show its edges: give it a dx of a fifth of the step or less.'],
  cook(ctx, [src], s) {
    const g = src.clone(), levels = new Set();
    let flat = 0, n = 0;
    const terrace = h => {
      const t = (h - s.offset) / s.step, k = Math.floor(t), f = t - k, rise = 1 - s.sharpness;
      levels.add(k); n++;
      if (f < rise || s.sharpness === 0) { flat++; return s.offset + k * s.step; }
      return s.offset + (k + (f - rise) / s.sharpness) * s.step;
    };
    for (const field of g.fields.values()) {
      if (field.kind !== 'height' || !field.layers.has(s.layer)) continue;
      const d = field.layer(s.layer);
      for (let i = 0; i < d.length; i++) d[i] = terrace(d[i]);
    }
    if (g.pointCount) { const P = g.P; for (let i = 1; i < P.length; i += 3) P[i] = terrace(P[i]); }
    if (!n) ctx.fail('nothing_to_step', `terrace found no points and no height field with a '${s.layer}' layer.`, { hint: 'Give it a mesh, points or a height field.' });
    g.detail.terrace = { levels: levels.size, flat: +(flat / n).toFixed(4) };
    return g;
  },
};
