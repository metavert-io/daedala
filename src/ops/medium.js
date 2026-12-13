// medium: what a kind of water does to light (src/solvers/medium.js), as numbers to check and lookups to bake.
import { Geometry, Field } from '../geo/geometry.js';
import { fail } from '../errors.js';

const TYPES = ['ocean', 'reef', 'lagoon', 'coastal', 'turbid'];
const medium = {
  name: 'medium', version: 1, category: 'fields',
  summary: "Water's optics: absorption and scattering by wavelength (pure water, chlorophyll, dissolved organic matter, particles) turned into colours: what a line of sight keeps over a distance (beam), what daylight keeps going down (down), the water's own colour at a depth (body), the visibility. Outputs an atlas field with the three as rows over distance (pages use daedala/solvers/medium for the same as TSL nodes) and detail.medium.",
  inputs: { min: 0, max: 0 },
  settings: {
    type: { type: 'enum', values: TYPES, default: 'reef' },
    chl: { type: 'number', default: -1, doc: 'Chlorophyll (mg/m^3) in place of the type\'s; -1: the type\'s.' },
    murk: { type: 'number', default: 1, min: 0.05, doc: 'Scales every path: 2 halves the visibility.' },
  },
  reads: [], writes: ["atlas field 'medium' (rows beam, down, body; columns over distance: u^2 * maxDistance)", 'detail.medium'],
  example: "g.medium('water', { type: 'reef' })",
  cook: async (ctx, _, s) => {
    const { createMedium, WATER_TYPES } = await import('../solvers/medium.js');
    const type = s.chl >= 0 ? { ...WATER_TYPES[s.type], chl: s.chl } : s.type;
    const m = createMedium({ type, murk: s.murk });
    const N = 256, f = new Field({ kind: 'atlas', dims: [N, 3], dx: 1 }), at = (fn, k) => Float32Array.from({ length: N * 3 }, (_, q) => { const row = Math.floor(q / N), u = (q % N) / (N - 1), L = u * u * 240 / s.murk; return [m.cpu.beam, m.cpu.down, m.cpu.body][row](L)[k]; });
    f.setLayer('r', at(null, 0)); f.setLayer('g', at(null, 1)); f.setLayer('b', at(null, 2));
    const g = new Geometry(); g.fields.set('medium', f);
    const r3 = a => a.map(v => +v.toPrecision(4));
    g.detail.medium = { type: s.type, visibility: +(m.visibility / s.murk).toPrecision(4), criticalAngle: +(m.cpu.criticalAngle * 180 / Math.PI).toPrecision(5),
      beam: Object.fromEntries([1, 5, 10, 20, 40].map(L => [`m${L}`, r3(m.cpu.beam(L * s.murk))])), down: Object.fromEntries([1, 5, 10, 20, 40].map(d => [`m${d}`, r3(m.cpu.down(d * s.murk))])),
      body: Object.fromEntries([1, 5, 10, 20, 40].map(d => [`m${d}`, r3(m.cpu.body(d * s.murk))])) };
    if (!Number.isFinite(g.detail.medium.visibility)) fail('setting_range', 'The water absorbs nothing at mid-green.');
    return g;
  },
};

export default [medium];
