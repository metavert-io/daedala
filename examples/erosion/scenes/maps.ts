// The maps the page reads, all from the eroded terrain (world.ts): where the water goes (hydrology: lakes filled to their
// spill point, discharge, a flow direction for the rain), what the ground is (slope, scree, silt, snow, fresh cuts), and the
// light baked at golden hour (sun visibility by marching the height field toward the sun; sky visibility by the occlusion
// op; light bounced off sunlit slopes).
//   daedala test scenes/maps.ts
import { graph } from 'daedala';
import { buildParams, buildTerrain, buildGrid } from './world.ts';

// golden hour: the sun low in the west-south-west (azimuth from +x toward +z, degrees), warm
export const SUN = { az: 172, el: 17, color: [1.0, 0.66, 0.36], angle: 3.2 };
export const sunDir = () => { const a = SUN.az * Math.PI / 180, e = SUN.el * Math.PI / 180; return [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)]; };

export function buildSnowline(g) {
  return g.once('snowline', () => g.param('snowline', { type: 'number', default: 760, min: 100, max: 2500, step: 10, doc: 'Height above which snow lies on gentle ground, m.' }));
}

// rivers and lakes: depressions filled to their spill level (priority flood), flow routed to the sea, discharge from rain
export function buildWater(g) {
  return g.once('water', () => {
    const p = buildParams(g);
    return g.hydrology('rivers', buildTerrain(g), { seaLevel: p.sea, rain: 1800, runoff: 0.6, minQ: 0.02, minLakeDepth: 1.5, edges: true, smooth: 2 });
  });
}

// slope, flow accumulation, the flow field the raindrops follow, scree, silt, snow, fresh cuts, lakes
export function buildMasks(g) {
  return g.once('masks', () => {
    const p = buildParams(g);
    // a field of its own (the river and lake outlines hydrology adds, and the layers no map needs, are left behind)
    return g.fieldwrangle('masks', [buildGrid(g), buildWater(g)], {
      writes: ['height', 'filled', 'lake', 'slope', 'acc', 'flowx', 'flowz', 'debris', 'silt', 'snow', 'carve', 'lakeext', 'wet'],
      seed: p.seed + 5, params: { sea: p.sea, snowline: buildSnowline(g) },
      code: ({ n, nx, nz, dx, x, z, height, filled, lake, slope, acc, flowx, flowz, debris, silt, snow, carve, lakeext, wet, input, fbm, smooth, params: q, detail }) => {
        const src = [...input(1).geo.fields.values()][0];
        height.set(src.layer('height')); filled.set(src.layer('filled')); lake.set(src.layer('lake'));
        const discharge = src.layer('discharge'), erosion = src.layer('erosion'), alluvium = src.layer('alluvium');
        const blur = (a, passes) => {        // [1 2 1] / 4 each way, edges clamped
          let s = Float32Array.from(a), t = new Float32Array(n);
          for (let k = 0; k < passes; k++) {
            for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const c = j * nx + i; t[c] = (s[c - (i > 0 ? 1 : 0)] + 2 * s[c] + s[c + (i < nx - 1 ? 1 : 0)]) / 4; }
            for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const c = j * nx + i; s[c] = (t[c - (j > 0 ? nx : 0)] + 2 * t[c] + t[c + (j < nz - 1 ? nx : 0)]) / 4; }
          }
          return s;
        };
        const grad = (a, i, j) => {
          const c = j * nx + i, l = i > 0 ? c - 1 : c, r = i < nx - 1 ? c + 1 : c, u = j > 0 ? c - nx : c, d = j < nz - 1 ? c + nx : c;
          return [(a[r] - a[l]) / (((r - l) || 1) * dx), (a[d] - a[u]) / ((((d - u) / nx) || 1) * dx)];
        };
        const pct = (a, f, keep) => { const v = []; for (let i = 0; i < n; i++) if (keep(i)) v.push(a[i]); v.sort((u, w) => u - w); return v.length ? v[Math.min(v.length - 1, Math.floor(f * v.length))] : 0; };
        const land = i => height[i] > q.sea;
        // slope (degrees) and flow accumulation (log of discharge, 0 at the 60th percentile of land, 1 at the big rivers)
        const f0 = pct(discharge, 0.6, land) + 1e-6, fmax = pct(discharge, 0.9997, land);
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
          const c = j * nx + i, [gx, gz] = grad(height, i, j);
          slope[c] = Math.atan(Math.hypot(gx, gz)) * 180 / Math.PI;
          acc[c] = Math.min(1, Math.max(0, Math.log1p(discharge[c] / f0) / Math.log1p(fmax / f0)));
        }
        // the way water runs: steepest descent on the filled surface (lakes drain through their spill point), softened;
        // plain downhill on the smoothed ground where little water gathers; and a pull toward the nearest channel, so the
        // drops on a slope gather into the rivers
        // steepest descent on the filled surface; on its flats (filled lakes, levelled valley floors) each cell points the
        // way a breadth-first search from the flat's draining edge reached it, so every path leaves the flat (no sinks)
        const W = filled, d8x = new Float32Array(n), d8z = new Float32Array(n), done = new Uint8Array(n), queue = new Int32Array(n);
        let qh = 0, qt = 0;
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
          const c = j * nx + i; let best = 1e-5, bx = 0, bz = 0;
          for (let dz = -1; dz <= 1; dz++) for (let dxx = -1; dxx <= 1; dxx++) {
            if (!dxx && !dz) continue; const ii = i + dxx, jj = j + dz; if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
            const L = Math.hypot(dxx, dz), s = (W[c] - W[jj * nx + ii]) / L; if (s > best) { best = s; bx = dxx / L; bz = dz / L; }
          }
          if (bx || bz || height[c] < q.sea || i === 0 || j === 0 || i === nx - 1 || j === nz - 1) { d8x[c] = bx; d8z[c] = bz; done[c] = 1; queue[qt++] = c; }
        }
        while (qh < qt) {
          const c = queue[qh++], i = c % nx, j = (c - i) / nx;
          for (let dz = -1; dz <= 1; dz++) for (let dxx = -1; dxx <= 1; dxx++) {
            const ii = i + dxx, jj = j + dz; if ((!dxx && !dz) || ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
            const k = jj * nx + ii; if (done[k] || W[k] < W[c] - 1e-6 || W[k] - W[c] > 0.05) continue;
            const L = Math.hypot(dxx, dz); d8x[k] = -dxx / L; d8z[k] = -dz / L; done[k] = 1; queue[qt++] = k;
          }
        }
        const fx = blur(d8x, 1), fz = blur(d8z, 1), Hs = blur(height, 2), la = blur(acc, 6);
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
          const c = j * nx + i, [gx, gz] = grad(Hs, i, j), gm = Math.hypot(gx, gz) + 1e-9, fm = Math.hypot(fx[c], fz[c]) + 1e-9;
          const [cx, cz] = grad(la, i, j), cm = Math.hypot(cx, cz) + 1e-12;
          const w = smooth(0.15, 0.6, acc[c]), pull = Math.min(1, cm * dx * 60) * (1 - w);
          let ux = w * fx[c] / fm + (1 - w) * -gx / gm + 0.7 * pull * cx / cm, uz = w * fz[c] / fm + (1 - w) * -gz / gm + 0.7 * pull * cz / cm;
          const um = Math.hypot(ux, uz) + 1e-9; flowx[c] = ux / um; flowz[c] = uz / um;
        }
        // ground: scree where slumped and washed-down rock lies on steep ground, silt where the rivers and the rain laid it
        // on gentle ground, fresh cuts where the rain took the most, snow above the snowline on what is not too steep
        const dep = new Float32Array(n), cut = new Float32Array(n);
        for (let c = 0; c < n; c++) { dep[c] = Math.max(-erosion[c], 0); cut[c] = Math.max(erosion[c], 0); }
        const depS = blur(dep, 1), dmax = pct(depS, 0.995, land) + 1e-6, amax = pct(alluvium, 0.995, land) + 1e-6;
        for (let c = 0; c < n; c++) {
          const s = slope[c], h = height[c];
          debris[c] = Math.sqrt(Math.min(1, depS[c] / dmax)) * smooth(14, 28, s) * (1 - smooth(40, 50, s)) + 0.35 * smooth(46, 56, s) * smooth(q.sea + 60, q.sea + 300, h);
          debris[c] = Math.min(1, debris[c]);
          silt[c] = Math.min(1, Math.sqrt(Math.min(1, depS[c] / dmax)) * (1 - smooth(8, 18, s)) + Math.sqrt(Math.min(1, alluvium[c] / amax)) * (1 - smooth(6, 14, s)));
          carve[c] = smooth(0.2, 4, cut[c]);
          const nz2 = 90 * fbm(x[c] / 400, 1.7, z[c] / 400, 3, 0.5);
          snow[c] = smooth(q.snowline - 120, q.snowline + 160, h + nz2) * (1 - smooth(44, 60, s));
        }
        // lakes: deeper than a metre and a half, softened at the shore; wet: where the rain stops (sea and lakes)
        const pool = new Float32Array(n);
        for (let c = 0; c < n; c++) pool[c] = height[c] > q.sea + 1 ? smooth(0.15, 0.8, lake[c]) : 0;
        const pb = blur(pool, 2);
        for (let c = 0; c < n; c++) { lakeext[c] = smooth(0.05, 0.4, pb[c]); wet[c] = Math.max(height[c] < q.sea + 0.3 ? 1 : 0, smooth(0.1, 0.4, pb[c])); }
        let lakeCells = 0, snowCells = 0, landCells = 0; for (let c = 0; c < n; c++) { if (land(c)) landCells++; if (pool[c] > 0.5) lakeCells++; if (snow[c] > 0.5) snowCells++; }
        detail.masks = { f0, fmax, land: landCells * dx * dx, lakes: lakeCells * dx * dx, snow: snowCells * dx * dx };
      },
    });
  });
}

// sky visibility: rays over the hemisphere against the terrain itself, measured on the surface the light falls on (the
// water's over the sea; the ground's below it is kept as ground)
export function buildSky(g) {
  return g.once('sky', () => {
    const p = buildParams(g);
    const surface = g.fieldwrangle('lit_surface', buildMasks(g), {
      writes: ['height', 'ground'], params: { sea: p.sea },
      code: ({ n, height, ground, params: q }) => { for (let c = 0; c < n; c++) { ground[c] = height[c]; height[c] = Math.max(height[c], q.sea); } },
    });
    return g.occlusion('sky', surface, { rays: 40, distance: 900, step: 2, heightStep: 2, attribute: 'ao', soft: true });
  });
}

// the light: sun visibility by marching toward the sun through the height field (a soft penumbra from how close the ray
// passes over the ground, the sun's disc widened for softer shadows), then the ambient light (the sky's blue by sky
// visibility, warm light bounced off nearby sunlit slopes)
export function buildLight(g) {
  return g.once('light', () => g.fieldwrangle('light', [buildGrid(g), buildSky(g)], {
    writes: ['height', 'ao', 'sun', 'ambr', 'ambg', 'ambb'],
    params: { sun: sunDir(), color: SUN.color, angle: SUN.angle, sky: [0.101, 0.131, 0.177], albedo: [0.30, 0.25, 0.19], bounce: 1.6, reach: 3000 },
    code: ({ n, nx, nz, dx, height, ao, sun, ambr, ambg, ambb, input, params: q, detail }) => {
      const src = [...input(1).geo.fields.values()][0], ground = src.layer('ground');
      height.set(src.layer('height')); ao.set(src.layer('ao'));       // the lit surface, for now; the ground again at the end
      const [sx, sy, sz] = q.sun, hl = Math.hypot(sx, sz), ux = sx / hl, uz = sz / hl, rise = sy / hl;   // per metre across
      const pen = Math.tan(q.angle * Math.PI / 180);
      const ox = -nx * dx / 2, oz = -nz * dx / 2;
      const at = (px, pz) => {
        const fx = Math.min(nx - 1.001, Math.max(0, (px - ox) / dx - 0.5)), fz = Math.min(nz - 1.001, Math.max(0, (pz - oz) / dx - 0.5));
        const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, c = j * nx + i;
        return (height[c] * (1 - tx) + height[c + 1] * tx) * (1 - tz) + (height[c + nx] * (1 - tx) + height[c + nx + 1] * tx) * tz;
      };
      let shadowed = 0;
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        const c = j * nx + i, px = ox + (i + 0.5) * dx, pz = oz + (j + 0.5) * dx, h0 = height[c] + 1.5;
        let best = Infinity, t = dx * 0.75;
        while (t < q.reach) {
          const qx = px + ux * t, qz = pz + uz * t;
          if (qx < ox || qz < oz || qx > -ox || qz > -oz) break;
          const above = h0 + rise * t - at(qx, qz);
          best = Math.min(best, above / t);
          if (above > 1500) break;
          t += Math.max(dx * 0.75, t * 0.02);
        }
        const v = Math.min(1, Math.max(0, 0.5 + 0.5 * best / pen));
        sun[c] = v * v * (3 - 2 * v);
        if (sun[c] < 0.5) shadowed++;
      }
      // light bounced from the ground round each cell: the sunlit share, averaged over a few hundred metres, off the albedo
      const lit = new Float32Array(n);
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        const c = j * nx + i, l = i > 0 ? c - 1 : c, r = i < nx - 1 ? c + 1 : c, u = j > 0 ? c - nx : c, d = j < nz - 1 ? c + nx : c;
        const gx = (height[r] - height[l]) / (2 * dx), gz = (height[d] - height[u]) / (2 * dx), m = Math.hypot(gx, 1, gz);
        lit[c] = sun[c] * Math.max(0, (-gx * q.sun[0] + q.sun[1] - gz * q.sun[2]) / m);
      }
      const R = 24, box = (a) => {                 // a box mean over (2R+1)^2 cells, twice
        let s = Float32Array.from(a); const t = new Float32Array(n);
        for (let pass = 0; pass < 2; pass++) {
          for (let j = 0; j < nz; j++) { let acc = 0, cnt = 0; for (let i = -R; i < nx + R; i++) { if (i + R < nx) { acc += s[j * nx + i + R]; cnt++; } if (i - R - 1 >= 0) { acc -= s[j * nx + i - R - 1]; cnt--; } if (i >= 0 && i < nx) t[j * nx + i] = acc / cnt; } }
          for (let i = 0; i < nx; i++) { let acc = 0, cnt = 0; for (let j = -R; j < nz + R; j++) { if (j + R < nz) { acc += t[(j + R) * nx + i]; cnt++; } if (j - R - 1 >= 0) { acc -= t[(j - R - 1) * nx + i]; cnt--; } if (j >= 0 && j < nz) s[j * nx + i] = acc / cnt; } }
        }
        return s;
      };
      const litNear = box(lit);
      for (let c = 0; c < n; c++) {
        const open = ao[c], hidden = 1 - open, b = q.bounce * hidden * litNear[c];
        ambr[c] = q.sky[0] * open + b * q.albedo[0] * q.color[0];
        ambg[c] = q.sky[1] * open + b * q.albedo[1] * q.color[1];
        ambb[c] = q.sky[2] * open + b * q.albedo[2] * q.color[2];
      }
      for (let c = 0; c < n; c++) height[c] = ground[c];         // the ground again for what reads this field
      detail.light = { shadowed: shadowed / n };
    },
  }));
}

export default graph('eroded-world-maps', g => {
  const masks = buildMasks(g), light = buildLight(g);
  // lakes hold still water at their spill level; rivers reach the sea
  g.assert('rivers_reach_the_sea', buildWater(g), { expect: ['detail.hydrology.rivers > 10', 'detail.hydrology.lakeCount >= 2', 'fields.terrain.layers.discharge.max > 0.05'], values: ['detail.hydrology'] });
  g.assert('flow_field_unit', masks, { expect: ['fields.terrain.layers.acc.max <= 1', 'fields.terrain.layers.acc.min >= 0', 'fields.terrain.layers.slope.max < 85'], values: ['detail.masks', 'fields.terrain.layers.slope'] });
  g.assert('snow_on_the_heights', masks, { expect: ['detail.masks.snow > 1e5', 'detail.masks.snow < 0.25 * detail.masks.land'], values: ['detail.masks'] });
  g.assert('sky_and_sun', light, { expect: ['fields.terrain.layers.ao.mean > 0.6', 'fields.terrain.layers.ao.min >= 0', 'detail.light.shadowed > 0.03', 'detail.light.shadowed < 0.5'], values: ['detail.light', 'fields.terrain.layers.ao'] });
  g.output(light);
});
