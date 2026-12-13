// climate (src/solvers/climate.js): the FFT, temperature with height, the snowline and the biome classes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fft2, climate, biomes, BIOMES } from '../../src/solvers/climate.js';

test('fft2 round-trips and puts a sine in its bin', () => {
  const nx = 16, nz = 8, re = new Float64Array(nx * nz), im = new Float64Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) re[k * nx + i] = Math.cos(2 * Math.PI * 3 * i / nx);
  const keep = Float64Array.from(re);
  fft2(re, im, nx, nz);
  assert.ok(Math.abs(re[3] - nx * nz / 2) < 1e-9 && Math.abs(re[nx - 3] - nx * nz / 2) < 1e-9);
  fft2(re, im, nx, nz, true);
  for (let i = 0; i < keep.length; i++) assert.ok(Math.abs(re[i] - keep[i]) < 1e-12);
});

test('temperature falls at the lapse rate; snowline where it is -4 C', () => {
  const nx = 32, nz = 32, h = new Float32Array(nx * nz).fill(1000);
  const c = climate({ nx, nz, dx: 100, height: h, wind: [10, 0], latitude: 45, lapse: 6.5 });
  assert.ok(Math.abs(c.temperature[100] - (34 - 0.55 * 45 - 6.5)) < 1e-5);
  assert.ok(Math.abs(c.snowline - (34 - 0.55 * 45 + 4) / 6.5 * 1000) < 1e-6);
  // flat ground at sea level: only the background rain (no slopes to lift the air). (A raised plateau would not do: the
  // transform's padding fades the edges to zero, and air rising over that ramp rains into the field.)
  const flat = climate({ nx, nz, dx: 100, height: new Float32Array(nx * nz), wind: [10, 0], latitude: 45 });
  assert.ok(Math.abs(flat.rain[200] - 900) < 1e-3, `flat rain ${flat.rain[200]}`);
});

test('biomes follow temperature and rain, with mountain and shore classes', () => {
  const b = (T, P, S = 0.05, h = 100, extra = {}) => BIOMES[biomes({ temperature: [T], rain: [P], slope: [S], height: [h], ...extra })[0]];
  assert.equal(b(12, 1100), 'broadleaf forest');
  assert.equal(b(8, 1100), 'mixed forest');
  assert.equal(b(5, 1100), 'conifer forest');
  assert.equal(b(10, 2400), 'rainforest');
  assert.equal(b(14, 450), 'grassland');
  assert.equal(b(12, 200), 'steppe');
  assert.equal(b(-3, 600), 'alpine meadow');
  assert.equal(b(-9, 600), 'snow and ice');
  assert.equal(b(10, 1000, 1.5), 'bare rock and scree');
  assert.equal(b(10, 1000, 0.01, 1, { beach: [1] }), 'beach');
  assert.equal(b(10, 1000, 0.01, 1, { wet: [1] }), 'marsh');
  assert.equal(b(10, 1000, 0.01, -5, { water: [1] }), 'water');
});
