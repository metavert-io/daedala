// The weather op's rivulets on one wall (run on this thread or a worker): drip points along the edges that catch rain,
// and from each, particles running down the wall's grid past the openings, wetting it and laying down the dirt (and rust)
// they carry. job: { nu, nv, res, hole (1 in openings), edges: [{ u0, u1, v, catch, rust, short }], seed }; o: { drops,
// reach, spacing }. Returns { wet, dirt, rust, particles }.
import { rng } from '../rand.js';

export function wallRivulets(job, o) {
  const { nu, nv, res: step, hole, edges } = job, r = rng(job.seed);
  // normals in pairs (Box-Muller gives two for each pair of uniforms)
  let spare = 0, has = false;
  const gauss = () => {
    if (has) { has = false; return spare; }
    const m = Math.sqrt(-2 * Math.log(1 - r())), a = 2 * Math.PI * r();
    spare = m * Math.sin(a); has = true;
    return m * Math.cos(a);
  };
  const wet = new Float32Array(nu * nv), dirt = new Float32Array(nu * nv), rust = new Float32Array(nu * nv);
  const dep = 1 - Math.exp(-step / o.reach), keepLoad = 1 - dep, keepRust = 1 - dep * 0.7, keepWet = 1 - dep * 0.25;   // dirt laid down per step
  // drip points: a short edge (a sill, a unit) drips at its two ends and maybe its middle; a long one (a ledge, the
  // parapet) every metre or so
  const drips = [];
  for (const e of edges) {
    const len = e.u1 - e.u0, rate = Math.min(1, e.catch / 0.1);
    if (e.short) { drips.push([e.u0 + 0.03, e.v, rate * 1.4, e.rust], [e.u1 - 0.03, e.v, rate * 1.4, e.rust]); if (r() < 0.4) drips.push([e.u0 + len * (0.3 + 0.4 * r()), e.v, rate * 0.6, e.rust]); }
    else for (let u = e.u0 + o.spacing[0] * r(); u < e.u1; u += o.spacing[0] + (o.spacing[1] - o.spacing[0]) * r()) drips.push([u, e.v, rate * (0.4 + r()), e.rust]);
  }
  let particles = 0;
  for (const [u0, v0, rate, rusty] of drips) {
    const n = Math.max(1, Math.round(o.drops * rate));
    for (let q = 0; q < n; q++, particles++) {
      let u = u0 + gauss() * 0.02, v = v0 - step * 0.5, du = 0, load = 1, ru = rusty ? 1 : 0, wetW = 1;
      while (v > 0 && wetW > 0.03) {
        const iu = Math.floor(u / step), iv = Math.floor(v / step);
        if (iu < 0 || iu >= nu) break;
        const c = iv * nu + iu;
        if (!hole[c]) {
          wet[c] += wetW; dirt[c] += load * dep; rust[c] += ru * dep;
          load *= keepLoad; ru *= keepRust; wetW *= keepWet;
        }
        du = du * 0.65 + gauss() * 0.22 * step; u += du; v -= step;
      }
    }
  }
  return { wet, dirt, rust, particles };
}
