// Two simulations baked into vertex animation textures (VATs) that a page plays on the GPU instead of simulating
// (daedala/nodes/vat):
//   - a banner hung from a bar in a gusty wind (cloth): each point's offset from rest and its normal, every frame ('soft');
//   - a stone block thrown down onto an edge, glued pieces that break apart where it lands (fracture + rigid): each piece's
//     pivot and rotation, every frame ('rigid': the pieces keep their shape, and a frame is two texels a piece).
//
//   daedala test scenes/vat.ts
//   in a script (bake.mjs):  writeVat((await cook(g)).values.get('banner_vat'), 'web/public/data/vat/banner')
//   in a page (main.js):     const vat = await loadVat('data/vat/banner.json');
//                            const flags = createVatInstances(vat, material, { capacity: 40 }); flags.set(k, x, y, z, 1, yaw, offset)
import { graph } from 'daedala';

// ---------------------------------------------------------------- the banner: a 1.2 x 2 m sheet of light cloth pinned along its top
export function buildBanner(g) {
  return g.once('banner', () => {
    const wind = g.param('wind', { type: 'number', default: 2.2, min: 0, max: 12, step: 0.1, doc: 'Wind speed on the banner, m/s (+z).' });
    const gust = g.param('gust', { type: 'number', default: 0.9, min: 0, max: 1, step: 0.05, doc: 'How gusty the wind is (0 steady).' });
    const sheet = g.grid('sheet', { size: [1.2, 2], rows: 24, cols: 14 });
    const hung = g.transform('hung', sheet, { rotate: [90, 0, 0], translate: [0, 3, 0] });      // upright, from y = 2 to 4
    const pinned = g.wrangle('pinned', hung, { reads: ['P'], writes: { pin: 'f32' }, code: ({ n, P, pin }) => { for (let i = 0; i < n; i++) pin[i] = P[i * 3 + 1] > 3.99 ? 1 : 0; } });
    // four seconds at 30 frames a second; pingpong playback hides the jump from the last frame back to the first
    const banner = g.cloth('banner', pinned, { seconds: 4, wind: [0, 0, wind], gust, bend: 0.4, density: 0.3, bakeFps: 30 });
    return { banner, vat: g.vat('banner_vat', banner, { format: 'u16', loop: 'pingpong' }) };
  });
}

// ---------------------------------------------------------------- the block: 24 glued pieces thrown onto the ground
export function buildDebris(g) {
  return g.once('debris', () => {
    const glue = g.param('glue', { type: 'number', default: 40000, min: 0, max: 400000, step: 1000, doc: 'How hard a contact must push to break a glued piece free, N (0: never).' });
    const block = g.transform('block', g.box('cube', { size: [1, 1, 1] }), { rotate: [35, 20, 30], translate: [-1, 3.5, 0] });
    const pieces = g.fracture('pieces', block, { count: 24, seed: 4 });
    // all one glue group, thrown down and sideways (v, m/s: the rigid op averages it per piece)
    const glued = g.wrangle('glued', pieces, { writes: { stuck: 'f32', v: 'f32x3' }, code: ({ n, stuck, v }) => { stuck.fill(1); for (let i = 0; i < n; i++) v.set([2, -4, 0.6], i * 3); } });
    const ground = g.box('ground', { size: [10, 0.2, 10], center: [0, -0.1, 0] });
    const broken = g.rigid('broken', [glued, ground], { seconds: 4, gap: 0.002, bakeFps: 30, friction: 0.7, restitution: 0.15, glue: 'stuck', glueStrength: glue });
    return { pieces, broken, vat: g.vat('debris_vat', broken, { loop: 'clamp' }) };
  });
}

export default graph('vat', g => {
  const banner = buildBanner(g), debris = buildDebris(g);
  // the cloth hardly stretches; the wind blows it downwind (+z: the farthest any point moved from rest, over every frame,
  // is the top of the texture's box) and never upwind; the texture plays it back within a tenth of a millimetre
  g.assert('banner_blown', banner.banner, { expect: ['detail.cloth.stretch < 0.01'], values: ['detail.cloth.stretch'] });
  g.assert('banner_played', banner.vat, { expect: ["detail.vat.kind == 'soft'", 'detail.vat.hi[2] > 0.4', 'detail.vat.lo[2] > -0.05', 'detail.vat.error.max < 1e-4'], values: ['detail.vat.hi', 'detail.vat.lo', 'detail.vat.error', 'detail.vat.bytes'] });
  // fracture keeps the volume; the block breaks where it lands and the pieces come to rest on the ground
  g.assert('pieces_fill_the_block', debris.pieces, { expect: ['approx(detail.fracture.piecesVolume, detail.fracture.volume, 1e-4)', 'detail.fracture.pieces == 24'] });
  g.assert('block_broke_and_settled', debris.broken, { expect: ['detail.rigid.broken > 8', 'detail.rigid.maxSpeed < 0.05', 'bbox.min.y > -0.01'], values: ['detail.rigid.broken', 'detail.rigid.maxSpeed', 'bbox.min.y'] });
  g.assert('debris_played', debris.vat, { expect: ["detail.vat.kind == 'rigid'", 'detail.vat.pieces == 24', 'detail.vat.error.max < 2e-3'], values: ['detail.vat.error', 'detail.vat.bytes'] });
  g.output(banner.vat, debris.vat);
});
