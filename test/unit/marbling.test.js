// Marbling (daedala/solvers/marbling), each check with an answer known beforehand.
// - the film in plain numbers: a drop with no resting density spreads as Barenblatt's exact solution; alone on a bare bath it opens to its own size and stops; in a full tray each colour
//   ends with its share of the surfactant.
// - the film on the GPU: the same exact spreading, the plain film's answer for one tap of drops, nothing lost; its map against the exact answer for a drop alone and for the shares of a full tray; a piece replayed is the same bits,
//   whatever steps the screen took, and a chapter taken up again goes on as it did.
// - the list: drops keep their areas, a short stroke is equation 14 of Jaffer's paper, a comb moves nothing on the whole; and the shader's walk back is the plain one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { MARBLE, PlainFilm, createMarbleFilm, createMarbleList, marbleWhence, marblingWGSL } from '../../src/solvers/marbling.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);
const show = (...a) => { if (process.env.SHOW) console.log(...a); };
let seed = 11; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const tapOf = (at, drops) => ({ kind: MARBLE.tap, at, drops: drops.map(([x, y, r, colour = 0]) => ({ x, y, r, colour, seed: 0 })) });
const sum = g => g.reduce((s, v) => s + v, 0);

// points (x, y) followed back by the shader -> [colour, x, y, seed] each
async function walk(list, maps, points, from = 0) {
  const d = gpu.device, n = points.length / 2, make = (data, usage) => { const b = d.createBuffer({ size: data.byteLength, usage: usage | 8 }); d.queue.writeBuffer(b, 0, data); return b; }, own = maps ? null : d.createTexture({ size: [2, 2, 2], format: 'rgba16float', usage: 4 | 2 });
  const module = d.createShaderModule({ code: `${marblingWGSL({ tray: list.tray })}
@group(0) @binding(3) var<storage, read> points: array<vec2f>; @group(0) @binding(4) var<storage, read_write> found: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= arrayLength(&points)) { return; } let h = marble_whence(points[i], ${list.count}, ${from}); found[i] = vec4f(f32(h.colour), h.at, h.seed); }` });
  assert.deepEqual((await module.getCompilationInfo()).messages.filter(m => m.type === 'error').map(m => `${m.lineNum}: ${m.message}`), []);
  const pipeline = d.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } }), out = d.createBuffer({ size: n * 16, usage: 128 | 4 }), read = d.createBuffer({ size: n * 16, usage: 1 | 8 }), ops = make(list.data, 128), at = make(points, 128);
  const e = d.createCommandEncoder(), c = e.beginComputePass(); c.setPipeline(pipeline); c.setBindGroup(0, d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ buffer: ops }, (maps ?? own).createView({ dimension: '2d-array' }), d.createSampler({ magFilter: 'linear', minFilter: 'linear' }), { buffer: at }, { buffer: out }].map((resource, binding) => ({ binding, resource })) }));
  c.dispatchWorkgroups(Math.ceil(n / 64)); c.end(); e.copyBufferToBuffer(out, 0, read, 0, n * 16); d.queue.submit([e.finish()]); await read.mapAsync(1); const a = new Float32Array(read.getMappedRange()).slice(); [ops, at, out, read, own].forEach(b => b?.destroy()); return a;
}
const areas = (list, n, half = 0.1) => { const A = {}; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const c = marbleWhence(list, (i + 0.5) / n * 2 * half - half, (j + 0.5) / n * 2 * half - half).colour; A[c] = (A[c] ?? 0) + (2 * half / n) ** 2; } return A; };

// g = (R^2 - r^2) / (8 k t), R^4 = 16 k N t / pi (Barenblatt 1952)
const spread = (k, N) => (x, y, t) => Math.max(0, (Math.sqrt(16 * k * N * t / Math.PI) - x * x - y * y) / (8 * k * t));
test('the plain film: a drop spreads as Barenblatt has it, nearer on a finer grid', () => {
  const k = 1e-3, exact = spread(k, 1e-3), errs = [];
  for (const n of [64, 128]) { const f = new PlainFilm({ w: 0.2, h: 0.2, nx: n, ny: n, k, rest: 0 }), each = fn => { for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) fn(j * n + i, (i + 0.5) * f.dx - 0.1, (j + 0.5) * f.dy - 0.1); };
    each((q, x, y) => { f.g[q] = exact(x, y, 0.1); }); f.run(1.1); let e = 0, s = 0; each((q, x, y) => { e += Math.abs(f.g[q] - exact(x, y, 1.2)); s += exact(x, y, 1.2); }); errs.push(e / s); }
  show('plain Barenblatt', errs); assert.ok(errs[1] < 0.03 && errs[1] < 0.7 * errs[0], String(errs));
});
test('the plain film: a drop alone opens to its own size and stops; in a full tray each colour ends with its share', () => {
  const lone = new PlainFilm({ w: 0.2, h: 0.2, nx: 160, ny: 160, k: 1.5e-3 }), area = Math.PI * 0.03 ** 2; lone.drop(0, 0, 0.012, area); lone.run(6); const wet = lone.g.filter(g => g > 0.5).length * lone.dx * lone.dy; assert.ok(Math.abs(wet / area - 1) < 0.04, String(wet / area)); assert.ok(Math.abs(lone.total() / area - 1) < 1e-9);
  const w = 0.2, h = 0.14, f = new PlainFilm({ w, h, nx: 100, ny: 70, k: 1.5e-3 }); f.g.fill(1.02); const base = f.total(), strong = 0.4 * w * h, x0 = -0.03, y0 = 0.015, r = 0.02; f.drop(x0, y0, r, strong); f.run(12, true); let inside = 0, n = 0; for (let y = -h / 2 + 5e-4; y < h / 2; y += 1e-3) for (let x = -w / 2 + 5e-4; x < w / 2; x += 1e-3) { const [a, b] = f.back(x, y); n++; if (Math.hypot(a - x0, b - y0) < r) inside++; }
  const want = (strong + 1.02 * Math.PI * r * r) / (base + strong); show('share', inside / n, want); assert.ok(Math.abs(inside / n / want - 1) < 0.03); assert.ok(Math.max(...f.g) - Math.min(...f.g) < 0.01, 'at rest it is even'); assert.ok(Math.abs(f.total() / (base + strong) - 1) < 1e-9);
});

const DROPS = [[-0.03, 0.01, 0.018, 0], [0.012, -0.004, 0.015, 1], [0, 0.045, 0.012, 2], [-0.05, -0.03, 0.01, 3], [0.2, 0.15, 0.016, 4]], small = { nx: 256, ny: 180, layers: 4 };
gpuTest('the film on the GPU: one tap of drops as the plain film has it, and nothing lost', async () => {
  const film = await createMarbleFilm(gpu.device, small), t = tapOf(1, DROPS), T = film.tray, plain = new PlainFilm({ ...T, nx: 256, ny: 180 }); for (const d of t.drops) plain.drop(d.x, d.y, film.landing(d), Math.PI * d.r * d.r); plain.run(0.3, true); film.sync([t], 1.3); assert.ok(film.live);
  const g = await film.crowding(), cell = T.w * T.h / g.length, room = t.drops.reduce((s, d) => s + Math.PI * d.r * d.r, 0), off = g.reduce((s, v, q) => s + Math.abs(v - plain.g[q]), 0) / sum(plain.g); show('against plain', off, 'kept', sum(g) * cell / room - 1); assert.ok(off < 0.02, String(off)); assert.ok(Math.abs(sum(g) * cell / room - 1) < 2e-3);
  film.destroy();
});
gpuTest('the map: a drop alone, opened and at rest, has each of its points come from where its share of the surfactant says; a strong drop in a full tray ends with its share of the tray', async () => {
  // a dome (1 - r^2 / R^2)^2 has the part 1 - (1 - r^2 / R^2)^3 of all it holds within r, and what lies within a circle stays within it
  const film = await createMarbleFilm(gpu.device, { layers: 5, calm: 60 }), T = film.tray, r = 0.03, t = tapOf(0, [[0, 0, r, 1]]), R = film.landing(t.drops[0]); film.sync([t], 6); const list = createMarbleList(); list.tap(t, 0, film.landing);
  const P = [], want = []; for (let i = 0; i < 400; i++) { const m = (i + 0.5) / 400, q = Math.sqrt(m) * r, a = i * 2.39996; P.push(q * Math.cos(a), q * Math.sin(a)); want.push(Math.sqrt(1 - Math.cbrt(1 - m))); } const got = await walk(list, film.maps, new Float32Array(P)), off = []; for (let i = 0; i < 400; i++) if (got[4 * i] === 1) off.push(R * Math.abs(Math.hypot(got[4 * i + 1], got[4 * i + 2]) - want[i])); off.sort((a, b) => a - b); show('lone drop: found', off.length / 400, 'off by, middle (cells)', off[off.length >> 1] / (T.w / 512));
  assert.ok(off.length > 0.93 * 400, String(off.length)); assert.ok(off[off.length >> 1] < 0.5 * T.w / 512, 'half its points within half a cell');
  film.clear(); const ops = [0, 1, 2].map(at => tapOf(at, Array.from({ length: 120 }, () => [(rnd() - 0.5) * 0.46, (rnd() - 0.5) * 0.31, 0.018, 0]))), strong = tapOf(62, [[0.013, 0.007, 0.08, 1]]), L = film.landing(strong.drops[0]); film.sync(ops, 61.9); const g = await film.crowding(), cell = T.w * T.h / g.length; let all = 0, under = 0; g.forEach((v, q) => { all += v * cell; if (Math.hypot((q % 512 + 0.5) / 512 * T.w - T.w / 2 - 0.013, (Math.floor(q / 512) + 0.5) / 358 * T.h - T.h / 2 - 0.007) < L) under += v * cell; });
  ops.push(strong); film.sync(ops, 130); list.clear(); ops.forEach((o, i) => list.tap(o, i, film.landing)); const Q = []; for (let j = 0; j < 280; j++) for (let i = 0; i < 400; i++) Q.push(((i + 0.5) / 400 - 0.5) * T.w, ((j + 0.5) / 280 - 0.5) * T.h); const seen = await walk(list, film.maps, new Float32Array(Q)); let n = 0; for (let i = 0; i < Q.length / 2; i++) if (seen[4 * i] === 1) n++; const add = Math.PI * 0.08 ** 2, share = n / (Q.length / 2), due = (add + under) / (all + add);
  show('full tray: share', share, 'due', due); assert.ok(Math.abs(share / due - 1) < 0.03, `${share} of ${due}`); film.destroy();
});
gpuTest('the film on the GPU: with no resting density a drop spreads as Barenblatt has it', async () => {
  const k = 6e-4, r = 0.06, N = Math.PI * r * r, film = await createMarbleFilm(gpu.device, { tray: { w: 0.4, h: 0.4 }, nx: 320, ny: 320, layers: 1, k, rest: 0, land: 0.1 }), t = tapOf(0, [[0, 0, r]]), exact = spread(k, N), errs = []; for (const at of [0.5, 1]) { film.sync([t], at); const g = await film.crowding(); let e = 0, s = 0; g.forEach((v, q) => { const w = exact((q % 320 + 0.5) / 320 * 0.4 - 0.2, (Math.floor(q / 320) + 0.5) / 320 * 0.4 - 0.2, at); e += Math.abs(v - w); s += w; }); errs.push(e / s); }
  show('GPU Barenblatt', errs); assert.ok(errs.every(e => e < 0.03), String(errs)); film.destroy();
});
gpuTest('a sitting replayed is the same to the last bit, whatever steps the screen took, and so is one taken up again from an earlier tap; the paper clears its place', async () => {
  const stroke = (at, x, y, x1, y1) => ({ kind: MARBLE.stroke, at, x, y, x1, y1, near: 0.0075 }), ops = [tapOf(0.5, DROPS), tapOf(1.1, [[0.03, 0.02, 0.02, 1], [-0.1, 0, 0.03, 2]]), stroke(1.3, 0, 0, 0.004, 0.001), stroke(1.32, 0.004, 0.001, 0.008, 0.003), tapOf(1.7, [[0, 0, 0.02, 3]])], a = await createMarbleFilm(gpu.device, small), b = await createMarbleFilm(gpu.device, small);
  for (let t = 0; t < 2.5; t += 0.0131) a.sync(ops, t); a.sync(ops, 2.5); b.sync(ops, 2.5); const A = await a.crowding(), B = await b.crowding(); assert.deepEqual(A, B); assert.equal(a.count, 3);
  a.sync(ops, 1.4); assert.equal(a.count, 2); b.sync([], 0); assert.equal(b.count, 0); b.sync(ops, 1.4); const C = await a.crowding(), D = await b.crowding(), off = C.reduce((s, v, q) => s + Math.abs(v - D[q]), 0) / sum(D); show('taken up again: off by', off); assert.ok(off < 1e-3, 'kept in half floats, so to three places');
  const paper = { kind: MARBLE.tap, at: 3, drops: [], lift: [0.1, 0.08] }; a.sync([...ops, paper], 3); const E = await a.crowding(); E.forEach((v, q) => { const x = (q % 256 + 0.5) / 256 * 0.5 - 0.25, y = (Math.floor(q / 256) + 0.5) / 180 * 0.35 - 0.175; if (Math.abs(x) < 0.1 && Math.abs(y) < 0.08) assert.equal(v, 0); }); assert.ok(sum(E) > 0);
  assert.throws(() => b.sync([1, 2, 3, 4, 5].map(t => tapOf(t, [[0, 0, 0.01]])), 6), /maps for 4/); a.destroy(); b.destroy();
});
gpuTest('a grid whose rows are no multiple of 256 bytes keeps its maps all the same', async () => {
  const film = await createMarbleFilm(gpu.device, { nx: 201, ny: 141, layers: 2 }), t = tapOf(0, [[0.02, 0.03, 0.05, 6]]); film.sync([t], 6); assert.ok(!film.live); const list = createMarbleList(); list.tap(t, 0, film.landing); const P = []; for (let j = 0; j < 160; j++) for (let i = 0; i < 160; i++) P.push(0.02 + (i / 159 - 0.5) * 0.14, 0.03 + (j / 159 - 0.5) * 0.14); const got = await walk(list, film.maps, new Float32Array(P)); let n = 0; for (let i = 0; i < 160 * 160; i++) if (got[4 * i] === 6) n++; const area = n / 160 ** 2 * (0.14 * 160 / 159) ** 2;
  show('alone, of its own room', area / (Math.PI * 0.05 ** 2)); assert.ok(Math.abs(area / (Math.PI * 0.05 ** 2) - 1) < 0.05, String(area)); film.destroy();
});

test('the list: drops keep their areas under later drops and forty short strokes round and round; a short stroke is equation 14', () => {
  const R = [0.02, 0.015, 0.012], want = R.map(r => Math.PI * r * r), m = createMarbleList(); m.drop(0, 0, R[0], 0); m.drop(0.012, 0.004, R[1], 1); m.drop(-0.02, 0.01, R[2], 2); const A = areas(m, 700); want.forEach((v, i) => assert.ok(Math.abs(A[i] / v - 1) < 0.003, `${i}: ${A[i] / v}`));
  for (let i = 0; i < 40; i++) { const a = i * 0.25, b = a + 0.25, q = 0.018; m.stroke(q * Math.cos(a), q * Math.sin(a), q * Math.cos(b), q * Math.sin(b), 0.0075); } const B = areas(m, 700); show('areas after strokes', want.map((v, i) => B[i] / v)); want.forEach((v, i) => assert.ok(Math.abs(B[i] / v - 1) < 0.03, `${i}: ${B[i] / v}`));
  const s = createMarbleList(), L = 0.006; s.stroke(-0.002, 0, 0.002, 0, L); const move = x => 0.002 * (Math.exp(-(x + 0.002) / L) + Math.exp(-(x - 0.002) / L)); assert.ok(Math.abs(marbleWhence(s, 0.02, 0).at[0] - (0.02 - move(0.02 - move(0.02) / 2))) < 1e-9);
});
test('the comb carries colour on at its teeth and back between them, nothing on the whole', () => {
  const m = createMarbleList(), g = 0.008, n = 4000; m.comb(-0.24, 0, 1, 0, 0.48, 0.045, g); const at = y => 0.02 - marbleWhence(m, 0.02, y).at[0]; let all = 0; for (let i = 0; i < n; i++) all += at((i + 0.5) / n * g); show('comb', at(0), at(g / 2), all / n); assert.ok(at(0) > 0.01 && at(g / 2) < 0 && Math.abs(all / n) < 1e-6);
});
gpuTest('the shader walks back as the plain numbers do, through every kind of entry, and from a later entry only', async () => {
  const m = createMarbleList({ tray: { w: 0.5, h: 0.35 } }), at = h => (rnd() - 0.5) * h; for (let i = 0; i < 60; i++) { m.drop(at(0.4), at(0.3), 0.01 + rnd() * 0.02, i % 9, rnd()); if (i % 6 === 1) { const x = at(0.3), y = at(0.3); m.stroke(x, y, x + at(0.006), y + at(0.006), 0.006); } if (i % 20 === 7) m.line(at(0.4), -0.16, 0, 1, 0.3, 0.05, 0.008); if (i === 30) m.comb(-0.24, 0, 1, 0, 0.48, 0.045, 0.008); if (i === 50) m.lift(0.1, 0.05); }
  const P = new Float32Array(8000); for (let i = 0; i < P.length; i += 2) { P[i] = at(0.49); P[i + 1] = at(0.34); } for (const from of [0, 40]) { const got = await walk(m, null, P, from); let same = 0, far = 0, bare = 0, gone = 0; for (let i = 0; i < 4000; i++) { const w = marbleWhence(m, P[2 * i], P[2 * i + 1], { from }); if (w.colour !== got[4 * i]) continue; same++; if (w.colour === -1) bare++; if (w.colour === -2) gone++; far = Math.max(far, Math.hypot(w.at[0] - got[4 * i + 1], w.at[1] - got[4 * i + 2]) > 0.02 ? 1 : 0); }
    show('from', from, 'same', same, 'bare', bare, 'gone', gone, 'far', far); assert.ok(same >= 3980 && bare > 100 && gone > 100, `${same} ${bare} ${gone}`); }
});
test('a full list says so, and wrong settings are refused with a message', async () => {
  const m = createMarbleList({ most: 2 }); assert.equal(m.drop(0, 0, 0.01, 1), true); assert.equal(m.lift(1, 1), true); assert.equal(m.line(0, 0, 1, 0, 1, 0.1, 0.01), false); assert.equal(m.count, 2); assert.equal(m.tap({ drops: [] }, 0), false); m.clear(); assert.equal(m.count, 0);
  assert.throws(() => createMarbleList({ size: 3 }), /no option 'size'/); assert.throws(() => createMarbleList({ most: 1e9 }), /from 1 to 65536/); assert.throws(() => marblingWGSL({ tray: { w: 0, h: 1 } }), /above 0/); assert.throws(() => new PlainFilm({ w: 1, h: 1, nx: 1e6, ny: 2 }), /from 2 to 1024/);
  await assert.rejects(createMarbleFilm(null, { nx: 1e6 }), /from 8 to 2048/); await assert.rejects(createMarbleFilm(null, { layers: 1000 }), /from 1 to 256/); await assert.rejects(createMarbleFilm(null, { nx: 2048, ny: 2048 }), /1 GiB/); await assert.rejects(createMarbleFilm(null, { speed: 1 }), /no option 'speed'/);
});
