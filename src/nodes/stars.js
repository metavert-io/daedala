// The night sky for a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/stars'): the real stars of the Yale
// Bright Star Catalogue where they stand for a latitude and a sidereal time, a field of fainter stars and the Milky Way's
// glow, dust and star clouds drawn in galactic coordinates, and optional constellation figures.
//
//   const sky = createStarSky({ lat: 32, magLimit: 6.5, faint: 9, radius: 100000 })
//   scene.add(sky.object)
//   sky.U.lst.value = 18.2                    local sidereal time (h); U.lat (deg) the observer's latitude
//   each frame: sky.update(camera, dt)        (places the sky round the camera, turns it, moves the twinkle)
//   sky.starAt('Vega') -> { hr, ra, dec (rad), mag, bv, kelvin, alt, az (rad, az clockwise from north), dir: [x, y, z] }
//   altAz(raHours, decDeg, latDeg, lstHours) -> { alt, az } (radians)       (also: equatorialToWorld, galactic, airmass,
//                                                                            bvToKelvin, kelvinToRgb, decodeCatalogue)
//
// Frame: +x east, +y up, +z south (north is -z); a compass bearing b is [sin b, 0, -cos b].
//
// Units: radiance in cd/m^2 times U.gain (1: as the sky really is, for an exposure that also takes a twilight sky in
// cd/m^2). A star is a point: its illuminance (V magnitude 0 is 2.54e-6 lux, times 10^(-0.4 m)) is spread over a small
// Gaussian of U.psf pixels, so its pixels sum to its illuminance over a pixel's solid angle whatever the resolution. The
// Milky Way's brightest star clouds are about 1.2e-3 cd/m^2 (19.9 mag/arcsec^2), its fainter reaches 2e-4; a dark site's
// natural sky between them (airglow and starlight: 21.9 mag/arcsec^2) is about 1.5e-4 cd/m^2 (U.airglow, 0 by default, as
// the page's own sky usually draws it). For a photograph's look an exposure of about 100 to 300 puts the Milky Way's core
// in the middle greys, and U.mw of 1.5 to 3 strengthens it as a processed astro photograph does.
//
// Uniforms (U): lst (h), lat (deg), gain, stars (star gain), mw (Milky Way gain), nebula (the emission and reflection
// nebulae's gain), twinkle (0..1+: scintillation, stronger toward the horizon), extinction (times k = 0.13, 0.21, 0.36 mag
// per airmass in r, g, b: a clear desert night), psf (px: a star's Gaussian sigma), saturation (star colours; 1 as
// computed), lines (0..1: the figures' opacity), lineColor, lineLevel (cd/m^2 at full opacity), lineWidth (px), airglow
// (cd/m^2 at the zenith, rising toward the horizon), time (s: set by update).
//
// Drawing: four meshes in object, all additive (transparent, depthWrite false, depthTest on, fog off), drawn after the
// opaque scene so the ground and everything on it hide what is behind them: the Milky Way's dome (renderOrder -10), the
// stars (-9), the figures (-8). They sit at `radius` round the camera: keep it inside the camera's far plane (a reversed
// depth buffer keeps it exact). Below altitude 0 nothing is drawn.
import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, uniform, attribute, varying, cameraPosition, cameraProjectionMatrix, cameraViewMatrix,
  positionWorld, screenSize, exp, sin, abs, max, min, clamp, mix, dot, normalize, length, atan, asin, pow, smoothstep, fwidth,
  select, Discard, If, texture3D, mat3,
} from 'three/tsl';
import { BSC_COUNT, BSC_B64, NAMES, FIGURES } from './stars-bsc.js';
import { loopGuard } from '../geo/limits.js';

// What a sky may be asked for: the faint field to magnitude `faint` (12 is some 2.8 million stars, so a field of more
// than `faintCount` is refused: give faintCount or a brighter limit), the dome's segments a side, the noise volume's
// size and period. Each a finite, positive number within these.
export const STAR_LIMITS = Object.freeze({ faint: 12, faintCount: 1 << 20, sphere: 256, noise: 256, noisePeriod: 64 });
const whole = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;

export { NAMES as STAR_NAMES, FIGURES as CONSTELLATIONS };
const D = Math.PI / 180;

// ---------------------------------------------------------------- the catalogue
let decoded = null;
const fromB64 = (s, T) => {
  const bin = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary');
  const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new T(u8.buffer);
};
// -> { count, ra, dec (Float32Array, radians, J2000), mag, bv (Float32Array; NaN: none), hr(i) = i + 1 }
export function decodeCatalogue() {
  if (decoded) return decoded;
  const ra = fromB64(BSC_B64.ra, Float32Array), dec = fromB64(BSC_B64.dec, Float32Array), vm = fromB64(BSC_B64.vmag, Int16Array), bv0 = fromB64(BSC_B64.bv, Int16Array);
  const mag = new Float32Array(BSC_COUNT), bv = new Float32Array(BSC_COUNT);
  for (let i = 0; i < BSC_COUNT; i++) { mag[i] = vm[i] === 32767 ? NaN : vm[i] / 100; bv[i] = bv0[i] === 32767 ? NaN : bv0[i] / 100; }
  decoded = { count: BSC_COUNT, ra, dec, mag, bv };
  return decoded;
}
// a star's catalogue entry by proper name ('Vega', 'Kaus Australis'), 'HR 7001' or an HR number
export function findStar(name) {
  const C = decodeCatalogue();
  let hr = typeof name === 'number' ? name : null;
  if (hr === null) {
    const m = String(name).match(/^\s*HR\s*(\d+)\s*$/i);
    if (m) hr = +m[1];
    else { const k = String(name).replace(/[_\s]+/g, ' ').trim().toLowerCase(); const e = Object.entries(NAMES).find(([n]) => n.toLowerCase() === k); hr = e ? e[1] : null; }
  }
  if (!hr || hr < 1 || hr > C.count || Number.isNaN(C.mag[hr - 1])) return null;
  const i = hr - 1;
  return { hr, ra: C.ra[i], dec: C.dec[i], mag: C.mag[i], bv: Number.isNaN(C.bv[i]) ? null : C.bv[i] };
}

// ---------------------------------------------------------------- frames
// equatorial (J2000 unit vector: x to RA 0, z to the north pole) -> world (+x east, +y up, +z south), for a local sidereal
// time (h) and a latitude (deg): the rows of the 3 x 3 matrix
export function equatorialToWorld(lstHours, latDeg) {
  const th = lstHours * 15 * D, ph = latDeg * D, ct = Math.cos(th), st = Math.sin(th), cp = Math.cos(ph), sp = Math.sin(ph);
  return [-st, ct, 0, cp * ct, cp * st, sp, sp * ct, sp * st, -cp];
}
// J2000 equatorial -> galactic (x toward the centre, y toward l = 90, z to the north galactic pole)
export const GALACTIC = [-0.0548755604162154, -0.873437090234885, -0.4838350155487132, 0.4941094278755837, -0.4448296299600112, 0.7469822444972189, -0.8676661490190047, -0.1980763734312015, 0.4559837761750669];
const mul3 = (M, v) => [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];
const mulT3 = (M, v) => [M[0] * v[0] + M[3] * v[1] + M[6] * v[2], M[1] * v[0] + M[4] * v[1] + M[7] * v[2], M[2] * v[0] + M[5] * v[1] + M[8] * v[2]];
export const equatorialVector = (ra, dec) => [Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)];
// (ra, dec in radians) -> { l, b } in degrees, l in [0, 360)
export function galactic(ra, dec) {
  const g = mul3(GALACTIC, equatorialVector(ra, dec));
  return { l: ((Math.atan2(g[1], g[0]) / D) % 360 + 360) % 360, b: Math.asin(Math.max(-1, Math.min(1, g[2]))) / D };
}
// (ra in hours, dec in degrees) -> { alt, az } in radians, az clockwise from north
export function altAz(raHours, decDeg, latDeg, lstHours) {
  const w = mul3(equatorialToWorld(lstHours, latDeg), equatorialVector(raHours * 15 * D, decDeg * D));
  return { alt: Math.asin(Math.max(-1, Math.min(1, w[1]))), az: ((Math.atan2(w[0], -w[2]) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), dir: w };
}
// the air's mass along a line of sight at an altitude (radians): 1 at the zenith, about 38 at the horizon (Kasten and
// Young 1989)
export function airmass(alt) {
  const a = Math.max(-0.5, alt / D);
  return 1 / (Math.sin(Math.max(0, a) * D) + 0.50572 * Math.pow(a + 6.07995, -1.6364));
}

// ---------------------------------------------------------------- colour
// B - V -> effective temperature (K) (Ballesteros 2012)
export const bvToKelvin = bv => 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
// a blackbody's colour as linear sRGB (Rec. 709 primaries, D65 white) with luminance 1: Planck's law through the CIE 1931
// observer (Wyman, Sloan and Shirley's fit of the colour matching functions)
const lobe = (x, m, s1, s2) => { const t = (x - m) / (x < m ? s1 : s2); return Math.exp(-0.5 * t * t); };
export function kelvinToRgb(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 5) {
    const B = Math.pow(l, -5) / (Math.exp(1.4388e7 / (l * T)) - 1);
    X += B * (1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2));
    Y += B * (0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1));
    Z += B * (1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8));
  }
  X /= Y; Z /= Y; Y = 1;
  let r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z, g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z, b = 0.0557 * X - 0.204 * Y + 1.057 * Z;
  r = Math.max(0, r); g = Math.max(0, g); b = Math.max(0, b);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [r / lum, g / lum, b / lum];
}
const rgbTable = (() => {   // B - V from -0.4 to 2.2 in 128 steps
  const t = []; for (let i = 0; i < 128; i++) t.push(kelvinToRgb(bvToKelvin(-0.4 + 2.6 * i / 127))); return t;
})();
const rgbOfBv = bv => { const u = Math.max(0, Math.min(127, (bv + 0.4) / 2.6 * 127)), i = Math.min(126, Math.floor(u)), f = u - i, a = rgbTable[i], b = rgbTable[i + 1]; return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]; };

const LUX0 = 2.54e-6;   // illuminance of a V = 0 star (lux)

// ---------------------------------------------------------------- the Milky Way (TSL), in galactic degrees
// a smooth bump: exp(-((dl / sl)^2 + (db / sb)^2))
const bump = (dl, db, l0, b0, sl, sb) => { const x = dl.sub(l0).div(sl), y = db.sub(b0).div(sb); return exp(x.mul(x).add(y.mul(y)).negate()); };
// a lane between two points (dl, db) of a given half width (deg), Gaussian across
const lane = (dl, db, a, b, w) => {
  const px = dl.sub(a[0]), py = db.sub(a[1]), vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy;
  const t = clamp(px.mul(vx).add(py.mul(vy)).div(L2), 0, 1), dx = px.sub(t.mul(vx)), dy = py.sub(t.mul(vy));
  return exp(dx.mul(dx).add(dy.mul(dy)).div(w * w).negate());
};
// Noise for the Milky Way: tileable gradient (Perlin) noise baked once into a small 3D texture (96^3, a lattice of 8 x 8 x
// 8 cells repeating every 8 units, made in about 50 ms), so an octave is one filtered texture read instead of a gradient noise's hashing (the
// sky's dome costs a fifth as much); each octave is turned its own way so no lattice or repeat lines up
let NOISE = null;
export function noiseVolume(size = 96, period = 8) {
  // (checked whether or not the volume is made already: size^3 bytes, period^3 gradients)
  if (!whole(size, 2, STAR_LIMITS.noise) || !whole(period, 1, Math.min(size, STAR_LIMITS.noisePeriod))) throw new Error(`noiseVolume: size must be a whole number from 2 to STAR_LIMITS.noise (${STAR_LIMITS.noise}) and period from 1 to ${STAR_LIMITS.noisePeriod} (at most the size), got ${size} and ${period}`);
  if (NOISE) return NOISE;
  const R = rng(91), g = [];
  for (let i = 0; i < period * period * period; i++) { const z = 2 * R() - 1, ph = 2 * Math.PI * R(), r = Math.sqrt(1 - z * z); g.push([r * Math.cos(ph), r * Math.sin(ph), z]); }
  const G = (x, y, z) => g[((x % period) * period + (y % period)) * period + (z % period)];
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10), cell = size / period, data = new Uint8Array(size * size * size);
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x / cell, py = y / cell, pz = z / cell, ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz), fx = px - ix, fy = py - iy, fz = pz - iz;
    let v = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1, gr = G(ix + dx, iy + dy, iz + dz);
      const w = (dx ? fade(fx) : 1 - fade(fx)) * (dy ? fade(fy) : 1 - fade(fy)) * (dz ? fade(fz) : 1 - fade(fz));
      v += w * (gr[0] * (fx - dx) + gr[1] * (fy - dy) + gr[2] * (fz - dz));
    }
    data[(z * size + y) * size + x] = Math.max(0, Math.min(255, Math.round((v * 0.9 + 0.5) * 255)));
  }
  const t = new THREE.Data3DTexture(data, size, size, size);
  t.format = THREE.RedFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.unpackAlignment = 1;
  t.needsUpdate = true;
  NOISE = { texture: t, period };
  return NOISE;
}
// a fixed turn per octave (rotations about tilted axes)
const TURNS = [[0.36, 0.48, -0.8], [0.8, 0.6, 0], [-0.6, 0.8, 0.1], [0.2, -0.3, 0.93], [0.7, -0.1, -0.7], [-0.3, -0.9, 0.3], [0.55, 0.55, 0.62], [-0.8, 0.2, 0.55]].map((ax, i) => {
  const m = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(...ax).normalize(), 0.7 + i * 0.9)); return m;
});
// (one filtered read, with the texel position eased (a quintic) so the trilinear filter leaves no creases where texels
// are large on the screen)
const tnoise = (p) => {
  const N = noiseVolume(), size = N.texture.image.width, u = p.mul(size / N.period).add(0.5), i = u.floor(), f = u.sub(i);
  const e = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10));
  return texture3D(N.texture, i.add(e).sub(0.5).div(size)).r.mul(2).sub(1).mul(1.11);
};
// fractal noise on the sky's direction (unit vector p), octaves from f0 cycles per radian; octaves finer than the pixel
// footprint fp (radians) fade out, so nothing sparkles
const fbm = (p, f0, octaves, fp, seed = 0) => {
  let s = float(0), norm = 0, a = 1, f = f0;
  for (let i = 0; i < octaves; i++) {
    const w = clamp(float(1.6).sub(fp.mul(f * 3.2)), 0, 1);
    const k = (seed * 3 + i) % TURNS.length;
    s = s.add(tnoise(mat3(TURNS[k]).mul(p).mul(f).add(vec3(seed * 1.713 + i * 0.37, seed * 0.531 - i * 0.19, i * 0.777))).mul(w).mul(a));
    norm += a; a *= 0.55; f *= 2.03;
  }
  return s.div(norm);
};
// galactic latitude/longitude (deg) of a galactic unit vector
const lb = g => ({ l: atan(g.y, g.x).mul(1 / D), b: asin(clamp(g.z, -1, 1)).mul(1 / D) });

// the dust's optical depth (V) toward galactic direction g: the Great Rift, one long lane down the band's middle from
// Cygnus to the centre (meandering, pinching and widening), lifting north of the plane at the core into the Ophiuchus
// clouds; the Pipe (stem and bowl), Rho Ophiuchi and its streamers, the North America's gulf; patches, globules and
// filaments over the whole plane, from noise on the direction
export const dustDepth = Fn(([g, fp]) => {
  const { l, b } = lb(g);
  const core = exp(l.div(22).mul(l.div(22)).negate());
  const wide = fbm(g, 5, 3, fp, 1), wob = fbm(g, 11, 3, fp, 6);
  // the rift: its centre a little north of the plane (most north at the core), meandering by a degree or two
  const bd = float(0.7).add(core.mul(2.2)).add(wide.mul(2.8));
  const wd = float(1.5).add(core.mul(1.4)).add(bump(l, float(0), 50, 0, 26, 1).mul(1.2)).mul(clamp(float(1).add(wob.mul(1.3)), 0.35, 2.0));
  const span = smoothstep(-12, -2, l).mul(float(1).sub(smoothstep(84, 92, l)));   // from the centre to Deneb
  const across = b.sub(bd).div(wd);
  const rift = exp(across.mul(across).negate()).mul(span).mul(float(1.1).add(bump(l, float(0), 22, 0, 26, 1).mul(1.3)));
  // the dust everywhere near the plane: patchy, thinning away from it
  // (warped: wisps, not worms)
  const gw = g.add(vec3(wob, wide.mul(0.8), wob.mul(-0.5)).mul(0.028));
  const nP = fbm(gw, 16, 5, fp, 2);
  const patches = exp(abs(b.sub(0.6)).div(4.5).negate()).mul(smoothstep(0.12, 0.5, nP)).mul(1.3);
  // small dark globules and wisps, sparse, near the plane and in Ophiuchus
  const near = exp(abs(b.sub(1)).div(8).negate()).add(bump(l, b, 0, 10, 16, 9).mul(0.8));
  const gw2 = gw.add(vec3(nP, nP.mul(-0.7), nP.mul(0.4)).mul(0.012));
  const threads = smoothstep(0.22, 0.6, fbm(gw2, 36, 4, fp, 3)).mul(near).mul(0.8);
  // Ophiuchus: the dark clouds north of the core, the Pipe (stem and bowl), Rho Ophiuchi and its streamers; the Cygnus
  // rift's head near Deneb and the North America's gulf (drawn in warped coordinates and broken up, so none is a smooth
  // stroke)
  const lw = l.add(fbm(gw, 40, 3, fp, 9).mul(1.1)), bw = b.add(fbm(gw, 40, 3, fp, 10).mul(1.1));
  const broken = clamp(float(0.85).add(fbm(gw2, 26, 4, fp, 11).mul(1.0)), 0.3, 1.4);
  let named = bump(lw, bw, 3, 8.5, 12, 5.5).mul(0.7);
  named = named.add(lane(lw, bw, [-3.2, 7.4], [0.6, 4.4], 0.6).mul(2.4)).add(bump(lw, bw, 1.3, 4.0, 1.4, 1.1).mul(2.2));
  named = named.add(bump(lw, bw, -6.4, 16.6, 1.9, 1.6).mul(1.9));
  named = named.add(lane(lw, bw, [-5.5, 15.2], [1.5, 10.5], 0.65).mul(1.4)).add(lane(lw, bw, [-6.8, 15.8], [-1.0, 20.5], 0.5).mul(1.0));
  named = named.add(lane(lw, bw, [-9.5, 15.5], [-14, 19], 0.55).mul(0.8));
  named = named.add(bump(lw, bw, 82, 1.5, 4, 2).mul(0.8)).add(bump(lw, bw, 85.3, -0.6, 1.2, 1.1).mul(1.7));
  let tau = rift.mul(clamp(broken.mul(1.2), 0.3, 1.5)).add(patches).add(threads).add(named.mul(broken));
  // the edges ragged at every scale
  const edge = clamp(float(1).add(fbm(gw2, 30, 4, fp, 7).mul(0.45)), 0.6, 1.4);
  return tau.mul(edge);
});

// the Milky Way's radiance (cd/m^2, before extinction) toward galactic direction g
const milkyWay = Fn(([g, fp, nebulaGain]) => {
  const { l, b } = lb(g);
  const lc = l.div(42), core = exp(lc.mul(lc).negate());
  // the disk: brighter toward the centre and in Cygnus, thicker toward the centre, dim toward the anticentre
  const A = float(1.6e-4).add(core.mul(3.2e-4)).add(bump(l, float(0), 70, 0, 30, 1).mul(3.6e-4)).add(bump(l, float(0), 38, 0, 18, 1).mul(1.3e-4));
  const H = float(4.2).add(exp(l.div(30).mul(l.div(30)).negate()).mul(3.0)).add(bump(l, float(0), 65, 0, 30, 1).mul(2.6));
  const bb = b.div(H);
  const disk = A.mul(exp(bb.mul(bb).negate()).mul(0.62).add(exp(abs(b).div(H.mul(2.1)).negate()).mul(0.38)).add(exp(abs(b).div(16).negate()).mul(0.16)));
  // the bulge (seen a little south of the plane), boxy
  const bx = abs(l).div(10.5), by = abs(b.add(2.6)).div(7.2);
  const bulge = exp(pow(pow(bx, 2.6).add(pow(by, 2.6)), 0.62).negate()).mul(1.0e-3);
  // the star clouds: Large Sagittarius, the Small one (M24), Scutum, Cygnus, Norma, Aquila
  const clouds = bump(l, b, 2.2, -4.6, 4.6, 3.2).mul(7.0e-4)
    .add(bump(l, b, 12.2, -0.9, 1.1, 0.75).mul(4.5e-4))
    .add(bump(l, b, 27.6, -1.8, 3.0, 2.2).mul(5.0e-4))
    .add(bump(l, b, 76, 1.5, 10, 5).mul(3.4e-4))
    .add(bump(l, b, -32, -1.5, 7, 3.5).mul(2.4e-4))
    .add(bump(l, b, 47, -2.5, 6, 3).mul(1.1e-4));
  // the light is clumped: star clouds within star clouds
  const clump = clamp(float(0.8).add(fbm(g, 9, 3, fp, 4).mul(0.6)).add(fbm(g, 48, 5, fp, 8).mul(0.75)), 0.3, 1.9);
  const light = disk.add(bulge).add(clouds).mul(clump);
  // colour: the old bulge warm, the disk whiter, a touch blue in Cygnus
  const warm = clamp(bulge.add(clouds.mul(0.35)).div(light.add(1e-6)).mul(1.2), 0, 1);
  const col = mix(vec3(0.93, 0.96, 1.0), vec3(1.0, 0.9, 0.76), warm).mul(mix(vec3(1), vec3(0.93, 0.97, 1.08), bump(l, b, 78, 1, 14, 6)));
  // the dust takes it out, reddening what it lets through
  const tau = dustDepth(g, fp);
  const through = exp(vec3(tau.mul(0.88), tau, tau.mul(1.14)).negate());
  // nebulae: Hα pink (the Lagoon, the Trifid, the Eagle and the Omega, the North America, IC 1396, round Sadr, Sh2-9 by
  // sigma Sco), Antares's yellow and rho Oph's blue reflection
  const ha = bump(l, b, 6.0, -1.25, 0.55, 0.45).mul(1.0).add(bump(l, b, 7.0, -0.25, 0.25, 0.25).mul(0.7))
    .add(bump(l, b, 17.0, 0.8, 0.35, 0.35).mul(0.55)).add(bump(l, b, 15.1, -0.7, 0.3, 0.3).mul(0.6))
    .add(bump(l, b, 85.6, -0.9, 1.6, 1.3).mul(0.55)).add(bump(l, b, 99.3, 3.7, 1.6, 1.6).mul(0.25))
    .add(bump(l, b, 78.2, 2.0, 3.0, 2.0).mul(0.3)).add(bump(l, b, -8.7, 17.0, 1.1, 1.1).mul(0.45));
  const pink = vec3(1.0, 0.28, 0.42).mul(ha.mul(2.4e-4).mul(clamp(fbm(g, 90, 3, fp, 5).mul(1.2).add(0.8), 0.2, 1.6)));
  const yellow = vec3(1.0, 0.72, 0.38).mul(bump(l, b, -8.05, 15.06, 1.3, 1.1).mul(2.6e-4));
  const blue = vec3(0.45, 0.62, 1.0).mul(bump(l, b, -6.31, 17.69, 0.9, 0.8).mul(2.0e-4));
  const neb = pink.add(yellow).add(blue).mul(exp(tau.mul(-0.35))).mul(nebulaGain);
  return light.mul(col).mul(through).add(neb);
});

// ---------------------------------------------------------------- the faint stars' places (CPU)
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function faintField(count, magMin, magMax, seed) {
  const R = rng(seed), dirs = new Float32Array(count * 3), mags = new Float32Array(count), bvs = new Float32Array(count);
  const kk = 0.46 * Math.LN10, e0 = Math.exp(kk * magMin), e1 = Math.exp(kk * magMax);
  // (a candidate is kept at least one time in twelve: far fewer tries than this)
  const guard = loopGuard('the faint stars', count * 64 + 1024);
  for (let n = 0; n < count;) {
    guard();
    // uniform on the sphere (galactic), kept by the stars' density: more toward the plane and the bulge
    const z = 2 * R() - 1, phi = 2 * Math.PI * R(), s = Math.sqrt(1 - z * z), g = [s * Math.cos(phi), s * Math.sin(phi), z];
    const l = Math.atan2(g[1], g[0]) / D, b = Math.asin(z) / D;
    const lx = l / 60, ly = l / 12, by = (b + 3) / 8;
    const dens = 0.22 + 1.3 * Math.exp(-Math.abs(b) / 9) * (0.5 + 0.5 * Math.exp(-lx * lx)) + 1.1 * Math.exp(-(ly * ly + by * by));
    if (R() * 2.6 > dens) continue;
    const e = mulT3(GALACTIC, g);
    dirs.set(e, n * 3);
    mags[n] = Math.log(e0 + (e1 - e0) * R()) / kk;
    // colours: mostly solar to orange giants among the faint, some white and blue
    const u = R(); bvs[n] = u < 0.18 ? -0.1 + R() * 0.5 : u < 0.6 ? 0.45 + R() * 0.55 : 0.95 + R() * 0.75;
    n++;
  }
  return { dirs, mags, bvs };
}

// ---------------------------------------------------------------- the sky
export function createStarSky({ lat = 32, lst = 18, magLimit = 6.5, faint = 9, faintCount = null, radius = 100000, seed = 7, sphere = [96, 48] } = {}) {
  const L = STAR_LIMITS, bad = msg => { throw new Error(`createStarSky: ${msg}`); };
  for (const [k, v] of [['lat', lat], ['lst', lst], ['magLimit', magLimit], ['seed', seed]]) if (!Number.isFinite(v)) bad(`${k} must be a number, got ${v}`);
  if (!(Number.isFinite(faint) && faint <= L.faint)) bad(`faint must be a magnitude up to STAR_LIMITS.faint (${L.faint}), got ${faint}`);
  if (faintCount !== null && !whole(faintCount, 0, L.faintCount)) bad(`faintCount must be a whole number up to STAR_LIMITS.faintCount (${L.faintCount}), got ${faintCount}`);
  if (!(Number.isFinite(radius) && radius > 0)) bad(`radius must be a positive number, got ${radius}`);
  if (!Array.isArray(sphere) || !whole(sphere[0], 3, L.sphere) || !whole(sphere[1], 2, L.sphere)) bad(`sphere must be [segments around (3 to ${L.sphere}), segments up (2 to ${L.sphere})], got ${JSON.stringify(sphere)}`);
  const U = {
    lst: uniform(lst), lat: uniform(lat), gain: uniform(1), stars: uniform(1), mw: uniform(1), nebula: uniform(1),
    twinkle: uniform(1), extinction: uniform(1), psf: uniform(0.75), saturation: uniform(1.25),
    lines: uniform(0), lineColor: uniform(new THREE.Color(0.55, 0.7, 1.0)), lineLevel: uniform(1.6e-3), lineWidth: uniform(1.1),
    airglow: uniform(0), time: uniform(0),
    eqToWorld: uniform(new THREE.Matrix3()), worldToGal: uniform(new THREE.Matrix3()),
  };
  const R = radius;
  const group = new THREE.Group(); group.name = 'star sky';
  const C = decodeCatalogue();

  // the common light path: airmass, extinction per channel, the horizon's fade
  const kRGB = vec3(0.13, 0.21, 0.36);
  const throughAir = Fn(([up]) => {
    const altDeg = asin(clamp(up, -1, 1)).mul(1 / D);
    const X = float(1).div(sin(max(altDeg, 0).mul(D)).add(pow(max(altDeg, -0.5).add(6.07995), -1.6364).mul(0.50572)));
    const ext = pow(vec3(10), kRGB.mul(X).mul(U.extinction).mul(-0.4));
    return vec4(ext.mul(smoothstep(-0.3, 0.25, altDeg)), X);
  });

  // ---- the Milky Way's dome (and the optional airglow)
  {
    const geo = new THREE.SphereGeometry(R, sphere[0], sphere[1]);
    const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    mat.colorNode = Fn(() => {
      const dir = normalize(positionWorld.sub(cameraPosition));
      const fp = max(length(fwidth(dir)), 1e-5);
      const g = U.worldToGal.mul(dir);
      const air = throughAir(dir.y);
      const mwL = milkyWay(g, fp, U.nebula).mul(U.mw);
      const altR = asin(clamp(dir.y, 0, 1));
      const vanRhijn = float(1).div(max(float(1).sub(float(0.9724).mul(pow(float(1).sub(sin(altR).mul(sin(altR))), 1))), 0.05).sqrt());
      const glow = vec3(0.86, 1.0, 0.93).mul(U.airglow).mul(vanRhijn).mul(mix(vec3(1), air.xyz, 0.6)).mul(smoothstep(-0.02, 0.01, dir.y));
      return vec4(mwL.mul(air.xyz).add(glow).mul(U.gain), 1);
    })();
    const dome = new THREE.Mesh(geo, mat); dome.name = 'milky way'; dome.renderOrder = -10; dome.frustumCulled = false;
    group.add(dome);
  }

  // ---- the stars: the catalogue's to magLimit and a synthetic field to `faint`, one instanced quad each
  const bright = [];
  for (let i = 0; i < C.count; i++) if (C.mag[i] <= magLimit) bright.push(i);
  // (the sky holds about 4,800 stars to magnitude 6, some three times as many each magnitude fainter: 115,000 to 9)
  const nF = faint > magLimit ? (faintCount ?? Math.round(4800 * (Math.pow(10, 0.46 * (faint - 6)) - Math.pow(10, 0.46 * (magLimit - 6))))) : 0;
  if (nF > L.faintCount) bad(`a faint field to magnitude ${faint} is ${nF} stars, more than STAR_LIMITS.faintCount (${L.faintCount}): give faintCount, or a brighter faint`);
  const F = nF > 0 ? faintField(nF, magLimit, faint, seed) : null;
  const N = bright.length + nF;
  const sdir = new Float32Array(N * 3), sinfo = new Float32Array(N * 4), scol = new Float32Array(N * 3);
  const Rr = rng(seed + 1);
  const put = (k, e, mag, bv, dusty) => {
    sdir.set(e, k * 3);
    const c = rgbOfBv(Number.isFinite(bv) ? bv : 0.6);
    scol.set(c, k * 3);
    sinfo[k * 4] = LUX0 * Math.pow(10, -0.4 * mag); sinfo[k * 4 + 1] = mag; sinfo[k * 4 + 2] = Rr() * 1000; sinfo[k * 4 + 3] = dusty;
  };
  bright.forEach((i, k) => put(k, equatorialVector(C.ra[i], C.dec[i]), C.mag[i], C.bv[i], 0));
  for (let j = 0; j < nF; j++) put(bright.length + j, [F.dirs[j * 3], F.dirs[j * 3 + 1], F.dirs[j * 3 + 2]], F.mags[j], F.bvs[j], 1);
  {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('sdir', new THREE.InstancedBufferAttribute(sdir, 3));
    geo.setAttribute('sinfo', new THREE.InstancedBufferAttribute(sinfo, 4));
    geo.setAttribute('scol', new THREE.InstancedBufferAttribute(scol, 3));
    geo.instanceCount = N;
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
    const corner = attribute('position', 'vec3').xy, info = attribute('sinfo', 'vec4');
    const dirW = U.eqToWorld.mul(attribute('sdir', 'vec3'));
    const air = throughAir(dirW.y);
    // twinkle: a few incommensurate flickers a star, deeper through more air, colour flickering low down
    const ph = info.z, t = U.time;
    const amp = clamp(pow(air.w, 1.5).mul(0.035), 0, 0.55).mul(U.twinkle);
    const flick = (o) => sin(t.mul(ph.mul(0.0131).fract().mul(9).add(4.1)).add(ph.add(o))).add(sin(t.mul(ph.mul(0.0173).fract().mul(13).add(7.3)).add(ph.mul(1.7).add(o)))).mul(0.5);
    const chroma = clamp(air.w.sub(3).div(8), 0, 1).mul(0.6);
    const tw = vec3(flick(0), flick(chroma.mul(1.3)), flick(chroma.mul(2.6))).mul(amp).add(1);
    // a faint star of the synthetic field is dimmed by the dust in front of it (the catalogue's magnitudes already are)
    const dust = select(info.w.greaterThan(0.5), exp(dustDepth(U.worldToGal.mul(dirW), float(4e-3)).negate()), float(1));
    // where it lands and how wide: the brightest grow gently
    const center = cameraPosition.add(dirW.mul(R));
    const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(center, 1)));
    // the brightest grow (the eye's and the lens's spread) and wear a faint halo (scattering in the air and the optics)
    const sigma = U.psf.mul(float(1).add(clamp(float(4).sub(info.y), 0, 6).mul(0.2)));
    const halo = clamp(float(2.5).sub(info.y).div(3), 0, 1).mul(0.035);
    const reach = select(halo.greaterThan(0), float(11), float(3));
    const half = max(sigma.mul(reach), 1.5);
    const pix = float(2).div(cameraProjectionMatrix.element(1).element(1).mul(screenSize.y));   // a pixel's angle (rad)
    // peak radiance: illuminance over a pixel's solid angle, spread over the Gaussian (the halo's share taken from it);
    // faint stars' colours paler, as they look
    const sat = U.saturation.mul(clamp(float(8.2).sub(info.y).div(4.5), 0.3, 1));
    const colour = mix(vec3(dot(attribute('scol', 'vec3'), vec3(0.2126, 0.7152, 0.0722))), attribute('scol', 'vec3'), sat);
    const peak = info.x.mul(U.gain).mul(U.stars).mul(dust).div(pix.mul(pix).mul(sigma.mul(sigma)).mul(2 * Math.PI).mul(halo.mul(16).add(1)));
    const lum = varying(colour.mul(air.xyz).mul(tw).mul(peak));
    const vq = varying(corner.mul(half.div(sigma)));
    const vHalo = varying(halo);
    mat.vertexNode = vec4(clip.xy.add(corner.mul(half).mul(2).div(screenSize).mul(clip.w)), clip.z, clip.w);
    mat.colorNode = Fn(() => {
      const r2 = dot(vq, vq);
      If(r2.greaterThan(select(vHalo.greaterThan(0), float(121), float(9))), () => { Discard(); });
      return vec4(lum.mul(exp(r2.mul(-0.5)).add(vHalo.mul(exp(r2.mul(-1 / 32))))), 1);
    })();
    const mesh = new THREE.Mesh(geo, mat); mesh.name = 'stars'; mesh.renderOrder = -9; mesh.frustumCulled = false;
    group.add(mesh);
  }

  // ---- the constellation figures: great-circle arcs between their stars, stopping short of each star
  {
    const P = [], A = [], B = [], S = [], idx = [];
    for (const f of Object.values(FIGURES)) for (let k = 0; k < f.lines.length; k += 2) {
      const a = findStar(f.lines[k]), b = findStar(f.lines[k + 1]); if (!a || !b) continue;
      const ea = equatorialVector(a.ra, a.dec), eb = equatorialVector(b.ra, b.dec);
      const ang = Math.acos(Math.max(-1, Math.min(1, ea[0] * eb[0] + ea[1] * eb[1] + ea[2] * eb[2])));
      const gapA = (0.55 + 0.12 * Math.max(0, 3 - a.mag)) * D, gapB = (0.55 + 0.12 * Math.max(0, 3 - b.mag)) * D;
      if (ang <= gapA + gapB) continue;
      const slerp = u => { const s = Math.sin(ang), wa = Math.sin((1 - u) * ang) / s, wb = Math.sin(u * ang) / s; return [ea[0] * wa + eb[0] * wb, ea[1] * wa + eb[1] * wb, ea[2] * wa + eb[2] * wb]; };
      const n = Math.max(1, Math.ceil((ang - gapA - gapB) / (1.5 * D)));
      for (let s = 0; s < n; s++) {
        const u0 = (gapA + (ang - gapA - gapB) * s / n) / ang, u1 = (gapA + (ang - gapA - gapB) * (s + 1) / n) / ang, p0 = slerp(u0), p1 = slerp(u1);
        const base = P.length / 3;
        for (const [end, side] of [[0, -1], [0, 1], [1, 1], [1, -1]]) { P.push(0, 0, 0); A.push(...p0); B.push(...p1); S.push(side, end); }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    geo.setAttribute('la', new THREE.Float32BufferAttribute(A, 3));
    geo.setAttribute('lb', new THREE.Float32BufferAttribute(B, 3));
    geo.setAttribute('lside', new THREE.Float32BufferAttribute(S, 2));
    geo.setIndex(idx);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
    const da = U.eqToWorld.mul(attribute('la', 'vec3')), db = U.eqToWorld.mul(attribute('lb', 'vec3')), side = attribute('lside', 'vec2');
    const VP = (d) => cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(cameraPosition.add(d.mul(R)), 1)));
    const ca = VP(da), cb = VP(db);
    const sa = ca.xy.div(ca.w).mul(screenSize), sb = cb.xy.div(cb.w).mul(screenSize);
    const along = normalize(sb.sub(sa).add(vec2(1e-6, 0))), perp = vec2(along.y.negate(), along.x);
    const c = select(side.y.greaterThan(0.5), cb, ca);
    const halfW = U.lineWidth.mul(0.5).add(1);
    const behind = min(ca.w, cb.w).lessThan(0);
    const vAcross = varying(side.x.mul(halfW));
    const vUp = varying(select(side.y.greaterThan(0.5), db.y, da.y));
    mat.vertexNode = select(behind, vec4(0, 0, 2, 1), vec4(c.xy.add(perp.mul(side.x).mul(halfW).mul(2).div(screenSize).mul(c.w)), c.z, c.w));
    mat.colorNode = Fn(() => {
      const a = clamp(U.lineWidth.mul(0.5).add(0.5).sub(abs(vAcross)), 0, 1).mul(smoothstep(0.0, 0.03, vUp));
      return vec4(vec3(U.lineColor).mul(a.mul(U.lines).mul(U.lineLevel).mul(U.gain)), 1);
    })();
    const mesh = new THREE.Mesh(geo, mat); mesh.name = 'constellations'; mesh.renderOrder = -8; mesh.frustumCulled = false;
    group.add(mesh);
  }

  const E = new THREE.Matrix3(), G = new THREE.Matrix3().set(...GALACTIC), W = new THREE.Matrix3();
  const api = {
    object: group, U, count: { catalogue: bright.length, faint: nF },
    // call each frame: follows the camera, turns the sky for U.lst and U.lat, moves the twinkle on
    update(camera, dt = 1 / 60) {
      group.position.copy(camera.position);
      E.set(...equatorialToWorld(U.lst.value, U.lat.value));
      U.eqToWorld.value.copy(E);
      W.copy(E).transpose(); U.worldToGal.value.multiplyMatrices(G, W);
      U.time.value += dt;
    },
    // a named star where it stands now ('Vega', 'HR 7001'): alt and az in radians (az clockwise from north)
    starAt(name) {
      const s = findStar(name); if (!s) return null;
      const w = mul3(equatorialToWorld(U.lst.value, U.lat.value), equatorialVector(s.ra, s.dec));
      return { ...s, kelvin: s.bv === null ? null : bvToKelvin(s.bv), alt: Math.asin(Math.max(-1, Math.min(1, w[1]))), az: ((Math.atan2(w[0], -w[2]) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), dir: w };
    },
    dispose() { group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); },
  };
  return api;
}
