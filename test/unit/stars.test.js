// The night sky (src/nodes/stars.js and its catalogue): the Yale Bright Star Catalogue as packed (its count and known
// stars' places and magnitudes), the frames (Polaris stands at the latitude's altitude at every hour, the galactic centre
// and the north galactic pole land where they are defined, the turn from the sky to the world is a rotation), B - V to
// temperature by Ballesteros' formula, the blackbody colours, the air's mass, every constellation line between real
// stars, and the sky made in Node (no GPU needed to build it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeCatalogue, findStar, altAz, galactic, equatorialToWorld, bvToKelvin, kelvinToRgb, airmass, createStarSky,
  STAR_NAMES, CONSTELLATIONS,
} from '../../src/nodes/stars.js';

const D = Math.PI / 180;
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test('the catalogue holds the Bright Star Catalogue: 9,110 entries, 9,096 of them stars', () => {
  const C = decodeCatalogue();
  assert.equal(C.count, 9110);
  let stars = 0, bright = 0;
  for (let i = 0; i < C.count; i++) if (!Number.isNaN(C.mag[i])) { stars++; if (C.mag[i] < 1.5) bright++; }
  assert.equal(stars, 9096);
  assert.ok(bright >= 20 && bright <= 24, `${bright} stars brighter than 1.5`);
});

test('known stars have their catalogue places and magnitudes', () => {
  const cases = [
    // name, HR, RA (deg), Dec (deg), V
    ['Vega', 7001, 279.2347, 38.7837, 0.03],
    ['Polaris', 424, 37.9529, 89.2642, 2.02],
    ['Antares', 6134, 247.3519, -26.432, 0.96],
    ['Sirius', 2491, 101.2872, -16.7161, -1.46],
    ['Deneb', 7924, 310.358, 45.2803, 1.25],
  ];
  for (const [name, hr, ra, dec, v] of cases) {
    const s = findStar(name);
    assert.ok(s, name);
    assert.equal(s.hr, hr, name);
    near(s.ra / D, ra, 0.01, `${name} RA`); near(s.dec / D, dec, 0.01, `${name} Dec`); near(s.mag, v, 0.011, `${name} V`);
  }
  assert.equal(findStar('HR 7001').hr, 7001);
  assert.equal(findStar('kaus australis').hr, STAR_NAMES['Kaus Australis']);
  assert.equal(findStar('No Such Star'), null);
});

test("Polaris stands at the latitude's altitude through the night (within its 0.74 degrees from the pole)", () => {
  const p = findStar('Polaris');
  for (const lat of [32, 50, 10]) for (let lst = 0; lst < 24; lst += 1.5) {
    const { alt, az } = altAz(p.ra / D / 15, p.dec / D, lat, lst);
    near(alt / D, lat, 0.76, `Polaris at lat ${lat}, LST ${lst}`);
    assert.ok(az / D < 2 || az / D > 358, `Polaris due north (az ${az / D})`);
  }
});

test('the galactic frame: the centre is l = 0, b = 0 and the north galactic pole b = 90', () => {
  const gc = galactic((17 + 45.6 / 60) * 15 * D, -28.94 * D);
  near(((gc.l + 180) % 360) - 180, 0, 0.06, 'centre l'); near(gc.b, 0, 0.06, 'centre b');
  const ngp = galactic(192.8595 * D, 27.1283 * D);
  near(ngp.b, 90, 0.01, 'pole b');
  // Deneb lies in the Milky Way's plane in Cygnus
  const d = findStar('Deneb'), dg = galactic(d.ra, d.dec);
  near(dg.l, 84.3, 0.2, 'Deneb l'); near(dg.b, 1.99, 0.2, 'Deneb b');
});

test('the turn from the sky to the world is a right-handed rotation; at lat 32 and LST 18.2 h the core is due south', () => {
  for (const [lst, lat] of [[0, 32], [7.3, -20], [18.2, 32]]) {
    const M = equatorialToWorld(lst, lat), r = i => [M[i * 3], M[i * 3 + 1], M[i * 3 + 2]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) near(dot(r(i), r(j)), i === j ? 1 : 0, 1e-12, `rows ${i}, ${j}`);
    const [a, b, c] = [r(0), r(1), r(2)], det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    near(det, 1, 1e-12, 'determinant');
  }
  const gc = altAz(17.7603, -28.936, 32, 18.2);
  near(gc.alt / D, 28.6, 0.5, 'core altitude'); near(gc.az / D, 187, 1.5, 'core azimuth');
  assert.ok(gc.dir[2] > 0.8, 'south is +z');
  // a star rising due east is at +x
  const east = altAz(18.2 + 6, 0, 32, 18.2);
  near(east.alt / D, 0, 1e-9, 'on the horizon'); near(east.dir[0], 1, 1e-9, 'east is +x');
});

test("B - V to temperature by Ballesteros' formula", () => {
  near(bvToKelvin(0), 10125, 2, 'B-V 0');
  near(bvToKelvin(0.65), 5778, 3, 'the Sun');
  near(bvToKelvin(1.5), 3793, 3, 'B-V 1.5');
  near(bvToKelvin(-0.3), 16600, 30, "B-V -0.3 (a hot blue star)"); assert.ok(bvToKelvin(2) < 3200, "B-V 2 (a cool red giant)");
});

test('blackbody colours: luminance 1, red when cool, blue when hot, white near D65', () => {
  const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  for (const T of [2500, 3500, 5000, 6500, 10000, 30000]) near(lum(kelvinToRgb(T)), 1, 1e-9, `luminance at ${T} K`);
  const cool = kelvinToRgb(3500), hot = kelvinToRgb(12000), white = kelvinToRgb(6504);
  assert.ok(cool[0] > cool[2] * 2, 'a 3500 K star is red-orange');
  assert.ok(hot[2] > hot[0] * 1.2, 'a 12000 K star is blue-white');
  for (const v of white) near(v, 1, 0.08, 'a 6500 K blackbody is near white');
});

test('the air mass is 1 at the zenith, 2 at 30 degrees and about 38 at the horizon', () => {
  near(airmass(90 * D), 1, 0.001, 'zenith');
  near(airmass(30 * D), 1.995, 0.01, '30 degrees');
  near(airmass(0), 38.1, 0.5, 'horizon');
});

test('every constellation line joins two real stars, and the figures include the familiar ones', () => {
  const C = decodeCatalogue();
  for (const [abbr, f] of Object.entries(CONSTELLATIONS)) {
    assert.equal(f.lines.length % 2, 0, abbr);
    for (const hr of f.lines) assert.ok(hr >= 1 && hr <= C.count && !Number.isNaN(C.mag[hr - 1]), `${abbr}: HR ${hr}`);
  }
  for (const a of ['Sco', 'Sgr', 'Cyg', 'Lyr', 'Aql', 'UMa', 'UMi', 'Cas', 'Her', 'Boo', 'CrB', 'Oph', 'Peg', 'Cap', 'Dra', 'And', 'Per', 'Cep', 'Lib', 'Ser', 'Del', 'Sge', 'Aqr', 'Vir', 'Leo']) assert.ok(CONSTELLATIONS[a], a);
  // the Big Dipper: Dubhe, Merak, Phecda, Megrez, Alioth, Mizar, Alkaid all in Ursa Major's lines
  const uma = new Set(CONSTELLATIONS.UMa.lines);
  for (const n of ['Dubhe', 'Merak', 'Phecda', 'Megrez', 'Alioth', 'Mizar', 'Alkaid']) assert.ok(uma.has(STAR_NAMES[n]), n);
  assert.ok(new Set(CONSTELLATIONS.Sco.lines).has(STAR_NAMES.Antares));
});

test('the sky builds without a GPU: the catalogue to 6.5, a faint field to 9, Vega near the zenith at LST 18.6 h', () => {
  const sky = createStarSky({ lat: 32, lst: 18.62, faint: 9 });
  assert.ok(sky.count.catalogue > 8000 && sky.count.catalogue < 9000, `${sky.count.catalogue} catalogue stars`);
  assert.ok(sky.count.faint > 90000 && sky.count.faint < 125000, `${sky.count.faint} faint stars`);
  assert.equal(sky.object.children.length, 3);
  const vega = sky.starAt('Vega');
  near(vega.alt / D, 83.2, 0.3, 'Vega altitude');
  near(vega.kelvin, 10125, 50, 'Vega temperature');
  sky.U.lst.value = 12; sky.update({ position: { x: 0, y: 0, z: 0 } }, 1 / 60);
  assert.ok(sky.starAt('Vega').alt < vega.alt, 'the sky turns with U.lst');
  sky.dispose();
});
