// render's options: a camera of its own, a clip plane that cuts (not keeps or drops whole triangles), filmstrips, several
// nodes drawn together (false colour where a node lacks the attribute), the machine's audit close up at the hit, the
// pixels held to RENDER_LIMITS before anything is made, the GPU's resources released after each render; and the command
// line's own checks (render's options, inspect --by, --force). The parsing and the limits run without a GPU; what draws
// skips itself when there is none.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { Geometry, render, getGpu, closeGpu } from '../../src/index.js';
import { parseCam, parseClip, parseFrames, clipTriangles, auditHitCamera, RENDER_RANGES } from '../../src/render/render.js';
import { RENDER_LIMITS, renderFits } from '../../src/geo/limits.js';
import { capture } from '../../src/cli/main.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// a PNG's pixels (RGBA, filter bytes undone for the None and Sub filters encodePNG writes)
function pixels(png) {
  const b = Buffer.from(png), w = b.readUInt32BE(16), h = b.readUInt32BE(20), idat = [];
  for (let o = 8; o < b.length;) { const len = b.readUInt32BE(o), type = b.subarray(o + 4, o + 8).toString(); if (type === 'IDAT') idat.push(b.subarray(o + 8, o + 8 + len)); o += 12 + len; }
  const raw = inflateSync(Buffer.concat(idat)), out = new Uint8Array(w * h * 4), stride = w * 4;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), prev = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[y * stride + x - 4] : 0, up = prev ? prev[x] : 0, c = x >= 4 && prev ? prev[x - 4] : 0;
      const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
      out[y * stride + x] = (row[x] + [0, a, up, (a + up) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? up : c][f]) & 255;
    }
  }
  return { w, h, at: (x, y) => out.subarray((y * w + x) * 4, (y * w + x) * 4 + 4) };
}
const BG = [0x1d, 0x21, 0x28];
const isBackground = px => Math.abs(px[0] - BG[0]) + Math.abs(px[1] - BG[1]) + Math.abs(px[2] - BG[2]) < 12;

// a triangle from y -1 to 1 (a tall one standing in the xy plane), and a quad
const tallTriangle = () => { const g = Geometry.fromPositions(new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0])); g.setPolys([[0, 1, 2]]); return g; };

test('the camera, clip and frames are parsed and held to their ranges', () => {
  assert.deepEqual(parseCam('4,2.5,5,0,1,0'), { eye: [4, 2.5, 5], look: [0, 1, 0] });
  assert.deepEqual(parseCam({ eye: [1, 2, 3], look: [0, 0, 0] }), { eye: [1, 2, 3], look: [0, 0, 0] });
  for (const bad of ['1,2,3', '0,0,0,0,0,0', '1,NaN,3,0,0,0', '1,,3,0,0,0', `1e9,0,0,0,0,0`, 'x'.repeat(300)]) assert.throws(() => parseCam(bad), e => e.code === 'bad_cam', bad.slice(0, 20));
  assert.deepEqual(parseClip('y<2.5'), { axis: 1, op: '<', value: 2.5 });
  assert.deepEqual(parseClip(' X >= -1.25 '), { axis: 0, op: '>=', value: -1.25 });
  for (const bad of ['w<1', 'y<', 'y<1e99', 'y<1; x>2']) assert.throws(() => parseClip(bad), e => e.code === 'bad_clip', bad);
  assert.deepEqual(parseFrames('0,15,-1'), [0, 15, -1]);
  assert.throws(() => parseFrames('0,foo'), e => e.code === 'bad_frame');
  assert.throws(() => parseFrames(Array.from({ length: RENDER_LIMITS.frames + 1 }, (_, i) => i).join(',')), e => e.code === 'bad_frame');
  assert.throws(() => parseFrames(String(RENDER_RANGES.frame + 1)), e => e.code === 'bad_frame');
});

test('clip cuts a triangle at the plane: the part past it is gone, the cut edge lies on it', () => {
  const pos = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
  const kept = clipTriangles({ pos }, parseClip('y<0')).pos;
  assert.ok(kept.length > 0);
  for (let i = 1; i < kept.length; i += 3) assert.ok(kept[i] <= 1e-9, `a kept corner at y ${kept[i]}`);
  // a quad (two triangles' worth) of area: the triangle's lower half, 3/4 of its area 2
  let area = 0;
  for (let t = 0; t < kept.length; t += 9) { const [ax, ay, , bx, by, , cx, cy] = kept.subarray(t, t + 9); area += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2; }
  assert.ok(Math.abs(area - 1.5) < 1e-6, `area ${area}`);
  assert.ok([...kept].some((v, i) => i % 3 === 1 && Math.abs(v) < 1e-9), 'the cut edge is on the plane');
  // attributes interpolated along the cut: a normal stays a normal's length, a uv between its corners'
  const nor = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uv = new Float32Array([0, 0, 1, 0, 0.5, 1]);
  const both = clipTriangles({ pos, nor, uv }, parseClip('y>=0'));
  for (let i = 0; i < both.uv.length; i += 2) assert.ok(both.uv[i + 1] >= 0.5 - 1e-6, 'the kept side is the upper half of the uv');
  assert.equal(clipTriangles({ pos }, parseClip('y>2')).pos.length, 0, 'all past it: nothing kept');
  assert.equal(clipTriangles({ pos }, parseClip('y<2')).pos.length, 9, 'all on the kept side: kept whole');
});

test('RENDER_LIMITS: width, height, frames, nodes and the pixels drawn in all, refused before anything is made', async () => {
  renderFits({ width: 8192, height: 8192 });
  renderFits({ width: 1920, height: 1080, frames: 16, nodes: 2 });
  for (const [o, code] of [[{ width: 8193, height: 10 }, 'over_limit'], [{ width: 1920, height: 1080, frames: 16, nodes: 3 }, 'over_limit'], [{ width: 10, height: 10, frames: 17 }, 'over_limit'], [{ width: 10, height: 10, nodes: RENDER_LIMITS.nodes + 1 }, 'over_limit'], [{ width: 1.5, height: 10 }, 'bad_size'], [{ width: 0, height: 10 }, 'bad_size']]) {
    assert.throws(() => renderFits(o), e => e.code === code, JSON.stringify(o));
  }
  // render() checks before it asks for the GPU: the same refusal with a GPU or without one
  const g = tallTriangle();
  await rejectsWith('over_limit', () => render([g, g, g], { width: 4096, height: 4096, frames: '0,1' }));
  await rejectsWith('bad_size', () => render(g, { width: 10.5, height: 10 }));
});

test('auditHitCamera looks at the finding\'s own point, at the frame of its time', () => {
  // a part that passed through the contact at t = 0.5 and ended far away: the finding's point, not where it ended
  const g = Geometry.fromPositions(new Float32Array([5, 5, 5]));
  g.points.set('name', 'str', 1, ['hammer']);
  g.frames = { fps: 2, times: new Float32Array([0, 0.5, 1]), attribs: new Map([['P', { size: 3, data: new Float32Array([0, 1, 0, 0, 0.2, 0, 5, 5, 5]) }]]) };
  g.detail.machine = { penetration: { ok: 0, worst: { pair: 'hammer / anvil', depth: 0.008, at: 0.5, point: [0.01, 0.2, 0] }, parts: [{ pair: 'hammer / anvil', depth: 0.008, at: 0.5, point: [0.01, 0.2, 0] }] } };
  const hit = auditHitCamera(g);
  assert.deepEqual(hit.focus, [0.01, 0.2, 0]);
  assert.deepEqual(hit.cam.look, [0.01, 0.2, 0]);
  assert.equal(hit.frame, 1, 'the frame nearest the hit');
  assert.equal(hit.shown, 'at the hit');
  const d = Math.hypot(...hit.cam.eye.map((v, c) => v - hit.focus[c]));
  assert.ok(d > 0.25 && d < 4.5, `a close-up: ${d}`);
  // a result with no frames (the machine's own: where each part ended) says so
  const h2 = Geometry.fromPositions(new Float32Array([5, 5, 5])); h2.detail.machine = g.detail.machine;
  assert.equal(auditHitCamera(h2).shown, 'as it ended');
  assert.equal(auditHitCamera(h2).frame, null);
  assert.equal(auditHitCamera(Geometry.fromPositions(new Float32Array([0, 0, 0]))), null, 'no audit: nothing to look at');
  assert.equal(auditHitCamera([h2, g]).frame, 1, 'the frames of whichever node drawn records them');
});

// a project with a scene for the command line's checks
function project() {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'renders', scenes: ['scenes/*.ts'] }));
  writeFileSync(join(dir, 'scenes', 'a.ts'), `import { graph } from 'daedala';
globalThis.__cooks = globalThis.__cooks ?? 0;
export default graph('a', g => {
  g.generate('parts', { code: () => { globalThis.__cooks++; return { P: [0, 0, 0, 1, 0, 0, 1, 1, 0, 3, 0, 0, 4, 0, 0, 4, 1, 0], polys: [[0, 1, 2], [3, 4, 5]], primAttribs: { mat: { type: 'str', data: ['iron', 'oak'] } } }; } });
  const b = g.box('b', { size: [1, 1, 1] });
  g.wrangle('wavy', b, { writes: { v: 'f32' }, code: ({ n, P, v }) => { for (let i = 0; i < n; i++) v[i] = P[i * 3 + 1]; } });
});
`);
  return trusted(dir);
}

test('render on the command line: every option checked before anything cooks (the same with a GPU or without)', async () => {
  const dir = project(), scene = join(dir, 'scenes', 'a.ts');
  const run = async (...a) => (await capture(['render', scene, ...a], { source: 'cli' })).result.error;
  assert.equal((await run('b', '--cam', '1,2')).code, 'bad_cam');
  assert.equal((await run('b', '--clip', 'w<2')).code, 'bad_clip');
  assert.equal((await run('b', '--frames', 'x')).code, 'bad_frame');
  assert.equal((await run('b', '--fov', '200')).code, 'usage');
  assert.equal((await run('b', '--size', '9000x10')).code, 'over_limit');
  assert.equal((await run('b,wavy', '--size', '4096x4096', '--frames', '0,1,2')).code, 'over_limit');
  assert.equal((await run('b,,wavy')).code, 'usage');
  assert.equal((await run('b', '--color', 'not an attribute')).code, 'usage');
  assert.equal((await run('b', '--audit-hit', '--cam', '1,1,1,0,0,0')).code, 'usage');
  const unknown = await run('b,wavey');
  assert.equal(unknown.code, 'unknown_node');
  assert.match(unknown.hint, /wavy/);
});

test('inspect --by groups the prims (part, mat), and --force cooks again', async () => {
  const dir = project(), scene = join(dir, 'scenes', 'a.ts');
  const r = await capture(['inspect', scene, 'parts', '--by', 'mat'], { source: 'cli' });
  assert.equal(r.code, 0, JSON.stringify(r.result));
  assert.equal(r.result.stats.groups.count, 2);
  const iron = r.result.stats.groups.items.find(x => x.key === 'iron'), oak = r.result.stats.groups.items.find(x => x.key === 'oak');
  assert.deepEqual([iron.prims, oak.prims], [1, 1]);
  assert.ok(Math.abs(iron.bbox.center[0] - 0.5) < 1e-6 && Math.abs(oak.bbox.min[0] - 3) < 1e-6, JSON.stringify([iron.bbox, oak.bbox]));
  assert.equal((await capture(['inspect', scene, 'parts', '--by', 'nope'], { source: 'cli' })).result.error.code, 'missing_attribute');
  // cached, then cooked again with --force
  const before = globalThis.__cooks;
  await capture(['inspect', scene, 'parts'], { source: 'cli' });
  assert.equal(globalThis.__cooks, before, 'from the cache');
  await capture(['inspect', scene, 'parts', '--force'], { source: 'cli' });
  assert.equal(globalThis.__cooks, before + 1, '--force cooks it again');
});

gpuTest('clip: the part of a triangle past the plane is not drawn, and the camera frames what is kept', async () => {
  const img = await render(tallTriangle(), { view: 'front', width: 200, height: 200, clip: 'y<0' });
  const p = pixels(img.png);
  // (the kept part fills the frame from y -1 to 0, with a margin: the rows above it, where the cut-off tip would be, are empty)
  for (let x = 0; x < p.w; x++) for (let y = 0; y < 6; y++) assert.ok(isBackground(p.at(x, y)), `pixel ${x},${y} above the cut is drawn: ${[...p.at(x, y)]}`);
  let drawn = 0; for (let x = 0; x < p.w; x++) if (!isBackground(p.at(x, Math.floor(p.h * 0.6)))) drawn++;
  assert.ok(drawn > p.w * 0.5, `the kept part fills the frame: ${drawn} of ${p.w}`);
});

gpuTest('several nodes drawn together, false-coloured where they have the attribute; a filmstrip; a camera of its own', async () => {
  const a = tallTriangle(); a.points.set('v', 'f32', 1, new Float32Array([0, 1, 2]));
  const b = Geometry.fromPositions(new Float32Array([2, 0, 0, 3, 0, 0, 3, 1, 0])); b.setPolys([[0, 1, 2]]);
  const both = await render([a, b], { color: 'v', width: 160, height: 100 });
  assert.equal(both.range.attrib, 'v');
  assert.deepEqual([both.range.min, both.range.max], [0, 2]);
  await rejectsWith('missing_attribute', () => render([b, b], { color: 'v', width: 16, height: 16 }));
  a.frames = { fps: 1, times: new Float32Array([0, 1, 2, 3]), attribs: new Map([['P', { size: 3, data: new Float32Array(Array.from({ length: 4 }, (_, k) => [-1, -1 + k, 0, 1, -1 + k, 0, 0, 1 + k, 0]).flat()) }]]) };
  const strip = await render(a, { frames: '0,1,2,3', width: 200, height: 120, cam: '0,0,8,0,1,0', fov: 50 });
  assert.deepEqual(strip.frames, [0, 1, 2, 3]);
  assert.deepEqual([strip.width, strip.height], [200, 120]);
  assert.deepEqual(strip.views, ['cam']);
});

gpuTest('every render gives back what it made on the GPU: geometries and textures return to where they were', async () => {
  const { renderer } = await getGpu();
  const a = tallTriangle(); a.points.set('uv', 'f32', 2, new Float32Array([0, 0, 1, 0, 0.5, 1]));
  a.frames = { fps: 1, times: new Float32Array([0, 1]), attribs: new Map([['P', { size: 3, data: new Float32Array([...a.P, ...a.P]) }]]) };
  await render(a, { width: 64, height: 64, checker: 8 });   // (the first: three.js's own lasting resources)
  const m0 = { ...renderer.info.memory };
  for (let k = 0; k < 3; k++) {
    await render([a, a], { width: 64, height: 64, checker: 8, frames: '0,1', wireframe: true, axes: true });
    await render(a, { width: 64, height: 64, view: 'sheet', normals: true, clip: 'x<0.2' });
  }
  const m1 = renderer.info.memory;
  assert.ok(m1.geometries <= m0.geometries, `geometries ${m0.geometries} -> ${m1.geometries}`);
  assert.ok(m1.textures <= m0.textures, `textures ${m0.textures} -> ${m1.textures}`);
});

gpuTest('render --audit-hit: a machine\'s deepest interpenetration, close up, in a file of its own name', async () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'hit', edition: 2, scenes: ['scenes/*.ts'] }));
  // a dynamic block started 8 mm into a fixed one: the audit finds it at once
  writeFileSync(join(dir, 'scenes', 'm.ts'), `import { graph } from 'daedala';
export default graph('m', g => {
  g.machine('run', [], { seconds: 0.1, audit: { limit: 0.003 }, bodies: [
    { name: 'bench', kind: 'fixed', draw: [{ box: [0.2, 0.05, 0.2] }] },
    { name: 'block', at: [0, 0.092, 0], draw: [{ box: [0.05, 0.05, 0.05] }] },
  ] });
});
`);
  trusted(dir);
  const scene = join(dir, 'scenes', 'm.ts');
  const plain = await capture(['render', scene, 'run', '--size', '120x80'], { source: 'cli' });
  assert.equal(plain.code, 0, JSON.stringify(plain.result));
  const hit = await capture(['render', scene, 'run', '--size', '120x80', '--audit-hit'], { source: 'cli' });
  assert.equal(hit.code, 0, JSON.stringify(hit.result));
  assert.match(hit.result.file, /run-audit\.png$/);
  assert.notEqual(hit.result.file, plain.result.file, 'the close-up never writes over the plain picture');
  assert.ok(existsSync(plain.result.file) && existsSync(hit.result.file));
  assert.match(hit.result.auditHit.pair, /bench|block/);
  assert.ok(hit.result.auditHit.depth > 0.003);
  assert.equal(hit.result.auditHit.shown, 'as it ended');
});
