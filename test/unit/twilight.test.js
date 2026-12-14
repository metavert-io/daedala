// The twilight sky (src/nodes/twilight.js): the zenith's light through twilight against measured values, the Earth's
// shadow's edge rising as the sun sinks and darker below it than above, the belt of Venus pinker than the sky above it,
// the glow over the set sun, the moonless night's floor, the hand-over from the day model, and the sky made in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zenithLuminance, twilightState, twilightJS, earthShadowTop, createTwilight } from '../../src/nodes/twilight.js';
import { skyRadianceJS } from '../../src/nodes/sky.js';

const D = Math.PI / 180;
const luma = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
// a direction at an elevation and a compass bearing (+x east, +z south)
const dirAt = (elDeg, bearingDeg) => { const e = elDeg * D, b = bearingDeg * D; return [Math.sin(b) * Math.cos(e), Math.sin(e), -Math.cos(b) * Math.cos(e)]; };
const SUN_AZ = 285;   // the sun sets a little north of west
const sunAt = altDeg => dirAt(altDeg, SUN_AZ);

test('the zenith dims through twilight as measured: about 400 cd/m2 at sunset, 8 at civil, 0.035 at nautical and 4e-4 at astronomical dusk', () => {
  const near = (a, b, f) => assert.ok(a / b < f && b / a < f, `${a} is not within a factor ${f} of ${b}`);
  near(zenithLuminance(0), 400, 1.01); near(zenithLuminance(6), 8, 1.01); near(zenithLuminance(12), 0.035, 1.01); near(zenithLuminance(18), 4e-4, 1.01);
  // monotone: never brighter as the sun sinks, and some seven orders of magnitude from sunset to the night's floor
  let last = Infinity;
  for (let d = -20; d <= 30; d += 0.25) { const L = zenithLuminance(d); assert.ok(L <= last + 1e-12, `brighter at ${d}`); last = L; }
  assert.ok(zenithLuminance(0) / zenithLuminance(30) > 1e6);
});

test('the Earth\'s shadow: its edge rises about as fast as the sun sinks, and the sky below it is darker than above', () => {
  for (const dep of [1, 2, 3, 4, 5]) {
    const top = earthShadowTop(dep);
    assert.ok(Math.abs(top - dep) < 0.6, `edge ${top} at a depression of ${dep}`);
    const S = twilightState(-dep), anti = SUN_AZ - 180;
    const below = luma(twilightJS(dirAt(Math.max(0.3, top - 2.5), anti), sunAt(-dep), S)), above = luma(twilightJS(dirAt(top + 2.5, anti), sunAt(-dep), S));
    assert.ok(below < 0.75 * above, `depression ${dep}: below the edge ${below}, above ${above}`);
  }
});

test('the belt of Venus is pinker than the sky above it, and gone by nautical dusk', () => {
  const dep = 2, S = twilightState(-dep), anti = SUN_AZ - 180, top = earthShadowTop(dep);
  const belt = twilightJS(dirAt(top + 5, anti), sunAt(-dep), S), high = twilightJS(dirAt(40, anti), sunAt(-dep), S);
  assert.ok(belt[0] / belt[2] > 1.6 * (high[0] / high[2]), `belt r/b ${belt[0] / belt[2]}, sky above ${high[0] / high[2]}`);
  assert.equal(twilightState(-12).belt, 0);
  assert.equal(twilightState(-12).shadowK, 0);
});

test('just after sunset the horizon under the set sun glows: brighter and redder than the antisolar horizon', () => {
  const dep = 3, S = twilightState(-dep);
  const west = twilightJS(dirAt(2, SUN_AZ), sunAt(-dep), S), east = twilightJS(dirAt(2, SUN_AZ - 180), sunAt(-dep), S);
  assert.ok(luma(west) > 2 * luma(east), `west ${luma(west)}, east ${luma(east)}`);
  assert.ok(west[0] / west[2] > east[0] / east[2]);
});

test('a moonless night keeps the airglow\'s floor, about 2e-4 cd/m2 at the zenith', () => {
  const L = luma(twilightJS([0, 1, 0], sunAt(-35), twilightState(-35)));
  assert.ok(L > 1e-4 && L < 1e-3, `${L}`);
});

test('the day model hands over smoothly: all day above five degrees, all twilight below half a degree down', () => {
  assert.equal(twilightState(6).wDay, 1); assert.equal(twilightState(-0.6).wDay, 0);
  // across the hand-over the zenith changes by no more than its measured fall over a degree of sun
  const prev = []; let last = null;
  for (let alt = 7; alt >= -2; alt -= 0.1) {
    const S = twilightState(alt), s = sunAt(alt), z = skyRadianceJS([0, 1, 0], sunAt(Math.max(alt, 1.15))), pz = luma(z);
    const day = skyRadianceJS([0, 1, 0], sunAt(Math.max(alt, 1.15))).map(v => v / pz);
    const L = luma(twilightJS([0, 1, 0], s, S, { day }));
    if (last != null) assert.ok(Math.abs(Math.log(L / last)) < 0.25, `a jump at ${alt.toFixed(1)}: ${last} -> ${L}`);
    last = L; prev.push(L);
  }
});

test('the sky builds in Node and its uniforms follow the sun', () => {
  const T = createTwilight({ units: 3.2e-5 });
  const S = T.update(sunAt(-4));
  assert.equal(T.U.wDay.value, 0); assert.ok(Math.abs(T.U.Lz.value - zenithLuminance(4)) < 1e-9); assert.ok(S.belt > 0);
  assert.ok(T.skyAt);
});
