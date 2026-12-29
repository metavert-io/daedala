// A piece of glass drawn while it is made (daedala/solvers/piecefield read by daedala/nodes/glass), each check with an answer known beforehand.
// - the outline: which way it faces, though its rows are not equally far apart.
// - the field: a hollow ball's exact distance, normal, bend and thickness, and each bit of the glass's own place, turn, heat and how tightly it is wound; the squares that share a list
//   of the skin near them give what trying all of it gives; a wall whose skin was dragged along over its inside is still told straight in; and where the glass is solid to its middle there is no skin along the axis.
// - the glass: a piece looks just as the same shape does turned and finished, wound canes and all, and however far it is wound through its thickness; what
//   turns while the shutter is open is evened out, no light lost; what is wound finer than a pixel is seen as its mean, and threads that run aslant are as sharp along the look as across it, and all that a look crosses which comes in at a lip is evened out; two parts that have run together have no seam; what the glass mirrors of itself is there, with as soft an edge as asked, and in clear glass too, whatever else waits; light along an outline is held down by how many pixels within it one looks; canes seen out of focus count once, however the way through the wall is cut up; canes wound so tight that a look passes dozens in one step stop it; canes begin and stop where they are told to; pinched together over the middle of an end they keep their width while the way round gets shorter, till they leave no gap; solid things stand before it and behind it; a pipe hides what is behind it.
// - what is raised on it: a height all over it that makes it another ball exactly, met where that ball is and facing as it does; lumps cost no light;
//   lumps that are solid colour hold as much of it along each line of sight as one finds who walks along it, on the near wall and on the far one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { wallProfile, createTurnedField } from '../../src/solvers/turned.js';
import { createPieceField, pieceProfile } from '../../src/solvers/piecefield.js';
import { createGlass, gatheredBy } from '../../src/nodes/glass.js';
import { createGlassCaustics } from '../../src/solvers/glasscaustics.js';
import { cos, exp, float, select, sin, vec2, vec3 } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// a hollow ball, open at the top: its wall 6 mm, wound `wind` radians a metre, hotter toward its inside
const R = 0.08, WALL = 0.006, N = 96, M = 8, J = M + 1, FAR = 0.62 * Math.PI, wind = 14;
const ball = (() => { const z = { N, M }; for (const k of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[k] = new Float64Array((N + 1) * J); for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) { const n = i * J + j, a = FAR * i / N, q = R + WALL * (0.5 - j / M); z.r[n] = q * Math.sin(a); z.y[n] = -q * Math.cos(a); z.s[n] = R * a; z.w[n] = j / M; z.turn[n] = wind * R * a; z.celsius[n] = 600 + 300 * j / M; } return z; })();
const field = (more = {}, set = {}, shape = ball) => createPieceField(gpu.renderer, { along: N, across: M, res: [512, 512], ...more }).set(shape, set).bake();

async function texels(t, W) {
  const b = gpu.device.createBuffer({ size: W * W * 8, usage: 9 }), e = gpu.device.createCommandEncoder(); e.copyTextureToBuffer({ texture: gpu.renderer.backend.get(t).texture }, { buffer: b, bytesPerRow: W * 8 }, [W, W]); gpu.device.queue.submit([e.finish()]);
  await b.mapAsync(1); const a = new Uint16Array(b.getMappedRange()).slice(); b.destroy(); const h = gpu.THREE.DataUtils.fromHalfFloat; return i => h(a[i]);
}

test('a piece\'s outline is its two skins and its lip; what it does not know stops the run', () => {
  const p = pieceProfile(ball); assert.equal(p.kind, 'piece'); assert.ok(Math.abs(p.thin - WALL) < 1e-9 && Math.abs(p.depth - WALL) < 1e-9); assert.ok(Math.abs(p.bounds.y0 + R + WALL / 2) < 1e-6);
  assert.throws(() => pieceProfile(ball, { lip: true }), /pieceProfile has no option 'lip'/); assert.throws(() => createPieceField(null, { size: 9 }), /createPieceField has no option 'size'/); assert.throws(() => createPieceField(null, { collar: { r: 0.01, tall: 1 } }), /collar has no option 'tall'/);
  // on a pipe, the glass laps up over the steel and thins to nothing there
  const pipe = pieceProfile(ball, { held: true, collar: { r: 0.02, high: 0.015, celsius: 640 } }).drawn, last = pipe.N * J; assert.ok(pipe.N > N && Math.abs(pipe.r[last] - 0.02) < 1e-3 && Math.abs(pipe.y[last] - ball.y[N * J] - 0.015) < 1e-3);
});

test('two rows that start from one place on the skin are one place, not a kink, on either skin', () => {
  // the ball again, with its twentieth row laid twice
  const z = { N: N + 1, M }, k = 20; for (const f of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[f] = Float32Array.from([...ball[f].slice(0, (k + 1) * J), ...ball[f].slice(k * J)]);
  // (the outer skin or the inner one, from the bottom up)
  const bends = (shape, outer) => { const s = pieceProfile(shape).surface, on = i => Math.hypot(s[i], s[i + 1]) > R === outer, b = []; for (let i = 0; i < s.length; i += 12) if (on(i) && on(i + 4)) b.push(s[i + 8]); return (outer ? b : b.reverse()).slice(0, k * 6); };
  for (const outer of [true, false]) { const a = bends(ball, outer), b = bends(z, outer), off = a.reduce((q, v, i) => Math.max(q, Math.abs(v - b[i]) / v), 0); if (process.env.SHOW) console.log(`a row laid twice, ${outer ? 'outer' : 'inner'} skin: its bend off by at most`, off); assert.ok(a.length === k * 6 && off < 0.02, `${outer ? 'outer' : 'inner'} skin: the bend is off by ${off}`); }
});

test('which way a skin faces is right where its rows are not equally far apart, and an edge that is cut square keeps its corners', () => {
  // a small ball, bent as sharply as a lip, whose rows are by turns one step and two apart: every place on either skin faces straight out from its middle (not beside the axis, nor beside the edge)
  const r = 0.008, wall = 0.002, rows = 24, z = { N: rows, M }; for (const f of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[f] = new Float64Array((rows + 1) * J);
  for (let i = 0; i <= rows; i++) for (let j = 0; j <= M; j++) { const n = i * J + j, a = FAR * (i + (i % 2 ? -1 / 3 : 0)) / rows, q = r + wall * (0.5 - j / M); z.r[n] = q * Math.sin(a); z.y[n] = -q * Math.cos(a); z.s[n] = r * a; z.w[n] = j / M; }
  const faces = pieceProfile(z).surface; let off = 0, n = 0; for (let i = 0; i < faces.length; i += 12) { const [x, y, nx, ny] = faces.slice(i, i + 4), q = Math.hypot(x, y), a = Math.atan2(x, -y); if (Math.abs(Math.abs(q - r) - wall / 2) > 2e-5 || a < 0.2 || a > FAR - 0.3) continue; n++; off = Math.max(off, Math.abs(nx * y - ny * x) / q); }
  if (process.env.SHOW) console.log('rows by turns one step and two apart: its normals are off by', off, 'over', n, 'places'); assert.ok(n > 80 && off < 3e-3, `off by ${off} over ${n} places`);
  const edge = pieceProfile(ball).surface, end = [ball.r[N * J], ball.y[N * J]]; let square = 0; for (let i = 0; i < edge.length; i += 12) if (Math.hypot(edge[i] - end[0], edge[i + 1] - end[1]) < 1e-6) { const a = Math.atan2(end[0], -end[1]), out = Math.sin(a) * edge[i + 2] - Math.cos(a) * edge[i + 3]; square = Math.acos(out); } assert.ok(square > 0.2 && square < 1.3, `at its corner the skin faces ${square} radians from straight out`);
});

gpuTest('the field of a hollow ball: how far, which way, how bent and how thick, and where each bit of the glass was, how far it has turned, how tightly it is wound and how hot it is', async () => {
  const W = 512, f = field(), d = await texels(f.distance, W), c = await texels(f.place, W), b = await texels(f.body, W), B = f.U.box.value; let far = 0, turn = 0, bend = 0, n = 0, inside = 0; const most = { s: 0, turned: 0, w: 0, thick: 0, celsius: 0, wound: 0 };
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const x = B.x + (i + 0.5) / W * B.z, y = B.y + (j + 0.5) / W * B.w, q = Math.hypot(x, y), a = Math.atan2(x, -y), k = 4 * (j * W + i), e = Math.abs(q - R) - WALL / 2; if (Math.abs(e) > 0.003 || a > FAR - 0.12) continue; n++;
    far = Math.max(far, Math.abs(d(k) / 100 - e)); const out = q < R ? -1 : 1, nx = d(k + 1), ny = d(k + 2); turn = Math.max(turn, out * (nx * x + ny * y) > 0 ? Math.abs(nx * y - ny * x) / q / Math.hypot(nx, ny) : 1); if (a > 0.06) bend = Math.max(bend, Math.abs(d(k + 3) * 100 * (R - (q < R ? 1 : -1) * WALL / 2) - 1));
    if (e > -1e-4) continue; inside++; const w = 0.5 - (q - R) / WALL; most.s = Math.max(most.s, Math.abs(c(k) + c(k + 1) - R * a)); most.turned = Math.max(most.turned, Math.abs(c(k + 2) + c(k + 3) - wind * R * a)); most.w = Math.max(most.w, Math.abs(b(k) - w)); most.thick = Math.max(most.thick, Math.abs(b(k + 1) / WALL - 1)); most.celsius = Math.max(most.celsius, Math.abs(b(k + 2) - 600 - 300 * w)); if (a > 0.06) most.wound = Math.max(most.wound, Math.abs(b(k + 3) / (wind * R / q) - 1));
  }
  if (process.env.SHOW) console.log({ n, inside, far, turn, bend, ...most });
  assert.ok(n > 10000 && far < 8e-6, `${(far * 1e6).toFixed(1)} um off over ${n} texels`); assert.ok(turn < 3e-3, `normals ${(Math.asin(turn) * 57.3).toFixed(3)} degrees off`); assert.ok(bend < 0.02, `its bend is ${bend} off`);
  assert.ok(inside > 3000 && most.s < 4e-5 && most.turned < 6e-4, `s ${most.s} m off, its turn ${most.turned} rad`); assert.ok(most.w < 4e-3 && most.thick < 0.01 && most.celsius < 1.5, `w ${most.w} off, its thickness ${most.thick}, its heat ${most.celsius} C`); assert.ok(most.wound < 0.01, `how tightly it is wound: ${most.wound} off`); f.dispose();
});

gpuTest('glass whose skin was dragged along over its inside: how deep a point lies, how thick the wall is there, how hot it is, where it was and how far it has turned are told straight in, on either side of either skin', async () => {
  // the same ball, but each line of its mesh across the wall leans, by 55 degrees: its inner end lies farther round (not at the axis, nor at the lip)
  const lean = Math.tan(55 / 57.2958) * WALL / R, ease = x => { const k = Math.min(Math.max(x, 0), 1); return k * k * (3 - 2 * k); }, much = a => ease((a - 0.05) / 0.4) * ease((FAR - a) / 0.3), z = { N, M }; for (const k of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[k] = Float64Array.from(ball[k]);
  for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) { const n = i * J + j, a0 = FAR * i / N, a = a0 + lean * much(a0) * j / M, q = R + WALL * (0.5 - j / M); z.r[n] = q * Math.sin(a); z.y[n] = -q * Math.cos(a); }
  const W = 512, f = field({}, {}, z), b = await texels(f.body, W), c = await texels(f.place, W), B = f.U.box.value; let inside = 0, near = 0; const most = { w: 0, thick: 0, celsius: 0, s: 0, turned: 0 };
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const x = B.x + (i + 0.5) / W * B.z, y = B.y + (j + 0.5) / W * B.w, q = Math.hypot(x, y), a = Math.atan2(x, -y), k = 4 * (j * W + i), out = Math.abs(q - R) - WALL / 2; if (out > 6e-4 || a < 0.65 || a > FAR - 0.5) continue; if (out > 0) near++; else inside++;
    const w = 0.5 - (q - R) / WALL; most.w = Math.max(most.w, Math.abs(b(k) - w)); most.thick = Math.max(most.thick, Math.abs(b(k + 1) / WALL - 1)); most.celsius = Math.max(most.celsius, Math.abs(b(k + 2) - 600 - 300 * w)); const was = R * (a - lean * w); most.s = Math.max(most.s, Math.abs(c(k) + c(k + 1) - was)); most.turned = Math.max(most.turned, Math.abs(c(k + 2) + c(k + 3) - wind * was));   // (also beyond the skin: a point on it is read between texels on either side)
  }
  if (process.env.SHOW) console.log({ inside, near, ...most });
  assert.ok(inside > 3000 && near > 600); assert.ok(most.w < 4e-3 && most.thick < 0.02 && most.celsius < 1.5 && most.s < 6e-5 && most.turned < 9e-4, `w ${most.w} off, its thickness ${most.thick}, its heat ${most.celsius} C, where it was ${most.s} m, how far it has turned ${most.turned} rad`); f.dispose();
});

gpuTest('glass that is solid through to its middle: beside the axis one is as far from its skins as one is, and the floor of a hollow in it bends there as it does all round', async () => {
  // a ball with a small round hollow in it, a little above its middle, open at the top; from the ball's foot up to the hollow's floor it is solid, and its rows end on the axis one above the other
  const W = 512, H = 0.02, up = 0.01, solid = 60, z = { N, M }; for (const k of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[k] = new Float64Array((N + 1) * J);
  for (let i = 0; i <= N; i++) { const a = FAR * i / N, b = FAR * Math.max(0, i - solid) / (N - solid), f = Math.min(1, i / solid), inner = [H * Math.sin(b), i < solid ? -R + (R + up - H) * f : up - H * Math.cos(b)]; for (let j = 0; j <= M; j++) { const n = i * J + j, w = j / M; z.r[n] = R * Math.sin(a) * (1 - w) + inner[0] * w; z.y[n] = -R * Math.cos(a) * (1 - w) + inner[1] * w; z.s[n] = R * a; z.w[n] = w; z.celsius[n] = 900; } }
  const f = field({}, {}, z), d = await texels(f.distance, W), B = f.U.box.value, square = Math.hypot(B.z, B.w) / W * 16, lip = [N * J, N * J + M].map(n => [z.r[n], z.y[n]]), wide = [lip[1][0] - lip[0][0], lip[1][1] - lip[0][1]]; let near = 0, over = 0, under = 0, bend = 0, n = 0, m = 0, beside = 0;
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const x = B.x + (i + 0.5) / W * B.z, y = B.y + (j + 0.5) / W * B.w, q = Math.hypot(x, y), h = Math.hypot(x, y - up), k = 4 * (j * W + i); if (q > R + 0.003 || y > lip[1][1] - 0.003) continue;
    // (how far off the nearest skin is: to the unit near one; farther off never more than it is, nor less by more than two of the squares that share a list)
    const is = h < H ? H - h : -Math.min(R - q, h - H), t = Math.min(Math.max(((x - lip[0][0]) * wide[0] + (y - lip[0][1]) * wide[1]) / (wide[0] ** 2 + wide[1] ** 2), 0), 1); if (Math.hypot(x - lip[0][0] - t * wide[0], y - lip[0][1] - t * wide[1]) < Math.abs(is) + 0.003) continue; const told = d(k) / 100, short = Math.abs(is) - Math.abs(told); if (Math.abs(is) < 0.003) { near = Math.max(near, Math.abs(told - is)); n++; } else { over = Math.max(over, -short); under = Math.max(under, short); if (x < 0.002) beside++; }
    if (Math.abs(h - H) < 0.002 && x < 0.008) { bend = Math.max(bend, Math.abs(d(k + 3) * 100 * H - 1)); m++; }
  }
  const on = []; for (let i = 0, s = f.profile.surface; i < s.length; i += 12) if (s[i] < 1e-9 && s[i + 4] < 1e-9) on.push([s[i + 1], s[i + 5]]);
  if (process.env.SHOW) console.log({ n, near, over, under, square, beside, m, bend, on: on.length }); f.dispose();
  assert.equal(on.length, 0, `${on.length} pieces of skin lie along the axis`); assert.ok(n > 5000 && near < 2e-5, `${(near * 1e6).toFixed(1)} um off near the skins`); assert.ok(beside > 200 && over < 2e-5 && under < 2 * square, `farther in, up to ${(under * 1e3).toFixed(2)} mm less than it is, and ${(over * 1e3).toFixed(3)} mm more`); assert.ok(m > 500 && bend < 0.03, `the hollow's floor bends ${(bend * 100).toFixed(1)}% otherwise than it does`);
});

gpuTest('squares of texels that share a list of the skin near them read as every texel trying all of it does: to the bit near the skin, and never too far elsewhere', async () => {
  const W = 512, lists = field(), all = field({ tile: 0 }), a = await texels(lists.distance, W), b = await texels(all.distance, W); let near = 0, apart = 0, long = 0, wrong = 0;
  for (let k = 0; k < 4 * W * W; k += 4) { const x = a(k), y = b(k); if (x * y < 0) wrong++; if (Math.abs(y) < 0.3) { near++; for (let e = 0; e < 4; e++) if (a(k + e) !== b(k + e)) { apart++; break; } } else long = Math.max(long, Math.abs(x) - Math.abs(y)); }
  if (process.env.SHOW) console.log({ near, apart, long, wrong }); assert.ok(near > 30000); assert.equal(apart, 0); assert.equal(wrong, 0); assert.ok(long < 2e-3, `farther by ${long} cm than it is`); lists.dispose(); all.dispose();
});

// ---- the glass in it: every colour taken in alike, so that only the book-keeping is tried
const grey = { clear: 4, cobalt: 900, black: 1e9 }, optics = { pass: (g, l) => exp(float(l).mul(-grey[g])).toVec3(), glow: (g, l) => float(1).sub(exp(float(l).mul(-grey[g]))).toVec3() }, coats = [{ glass: 'cobalt', from: 0.10, to: 0.24, strength: 1 }];
const canes = more => ({ count: 16, rods: [{ at: 0, width: 0.30, depth: 0.45, thick: 0.30 }], ...more });
async function picture(make, { eye = [0, 0.03, 0.62], look = [0, -0.02, 0], fov = 17, size = [320, 180], scale = 1, more = {}, tune = () => {}, scene: put = null, depth = false } = {}) {
  const { renderer, THREE } = gpu, [W, H] = size, f = make(), g = createGlass({ field: f, optics, surroundings: () => vec3(0.2), light: () => vec3(1), samples: 1, bounces: 24, ...more }); tune(g.U);
  const cam = new THREE.PerspectiveCamera(fov, W / H, 0.05 * scale, 5 * scale), scene = new THREE.Scene(), rt = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: depth, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter }); cam.position.set(...eye).multiplyScalar(scale); cam.lookAt(...look.map(v => v * scale)); cam.updateMatrixWorld(); scene.add(g.mesh); put?.(scene, THREE, g);
  renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H), h = THREE.DataUtils.fromHalfFloat; renderer.setRenderTarget(null); rt.dispose(); f.dispose(); g.material.dispose();
  return { W, H, cam, at: (x, y) => [0, 1, 2, 3].map(e => h(px[4 * (y * W + x) + e])), lum: Float64Array.from({ length: W * H }, (_, i) => h(px[4 * i + 1])), cover: Float64Array.from({ length: W * H }, (_, i) => h(px[4 * i + 3])) };
}
const row = (p, y) => p.lum.subarray(y * p.W, (y + 1) * p.W), mean = a => a.reduce((q, v) => q + v, 0) / a.length;

gpuTest('a piece looks as the same shape does turned and finished: its coat, its canes and how far they are wound', async () => {
  // (below the lip, which one rounds off and the other leaves as its last row ends)
  const skins = Array.from({ length: N + 1 }, (_, i) => [ball.r[i * J], ball.y[i * J], ball.r[i * J + M], ball.y[i * J + M]]), turned = () => createTurnedField(gpu.renderer, { res: [512, 512] }).set(wallProfile({ skins, per: 3 })).bake(), shot = { size: [480, 360] }, below = p => p.lum.subarray(100 * p.W);
  const a = below(await picture(() => field(), { ...shot, more: { coats, canes: canes() } })), [b, straight, other] = [below(await picture(turned, { ...shot, more: { coats, canes: canes({ twist: s => float(s).mul(wind) }) } })), below(await picture(turned, { ...shot, more: { coats, canes: canes() } })), below(await picture(turned, { ...shot, more: { coats, canes: canes({ twist: s => float(s).mul(-wind) }) } }))];
  const apart = q => mean(a.map((v, i) => Math.abs(v - q[i]))) / mean(q); if (process.env.SHOW) console.log('apart', apart(b), 'from straight canes', apart(straight), 'wound the other way', apart(other));
  assert.ok(apart(b) < 0.03, `${apart(b)} apart`); assert.ok(apart(straight) > 0.2 && apart(other) > 0.2);
});

gpuTest('two parts that have run together: along the seam between them there is no skin, and the glass looks as it does in one piece', async () => {
  // the ball, with three rows more, which go from its skin at row 40 three millimetres into the wall, back along the same line, and on from row 41's place
  const z = { N: N + 3, M }, seam = [40, 44], from = i => (i <= 40 ? i : i < seam[1] ? 40 : i - 3); for (const k of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[k] = Float64Array.from({ length: (N + 4) * J }, (_, n) => ball[k][from(Math.floor(n / J)) * J + n % J]);
  for (const [i, d] of [[41, 3e-3], [42, 3e-3 + 2e-6], [43, 2e-6]]) for (let j = 0; j <= M; j++) { const n = i * J + j, a = FAR * (40 + 0.25 * (i - 40)) / N, a0 = FAR * (i === 41 ? 40 : 40.02) / N, e = 1 - j / M, q = R + WALL * (0.5 - j / M) - d * e, b = a + (a0 - a) * e; z.r[n] = q * Math.sin(b); z.y[n] = -q * Math.cos(b); z.w[n] = 0.5 - (q - R) / WALL; z.s[n] = R * b; z.turn[n] = wind * R * b; }
  assert.throws(() => pieceProfile(z, { joined: [40, 200] }), /cannot be joined/);
  const look = (set, shape) => picture(() => createPieceField(gpu.renderer, { along: shape.N, across: M, res: [512, 512] }).set(shape, set).bake(), { size: [480, 360], more: { coats } }), a = (await look({}, ball)).lum, b = (await look({ joined: seam }, z)).lum, c = (await look({}, z)).lum, off = q => mean(a.map((v, i) => Math.abs(v - q[i]))) / mean(a);
  if (process.env.SHOW) console.log('joined:', off(b), 'with the seam as a skin of no width:', off(c)); assert.ok(off(b) < 2e-3, `${off(b)} apart`); assert.ok(off(c) > 4 * off(b));
});

gpuTest('glass that sees itself in its own skin: that image is there however few bounces the rest leaves it, its edge may be soft, and no light is lost by it', async () => {
  // a knob of black glass under a hollow ball of it, close by: seen from below, the ball's skin mirrors the knob aslant. All of it glows as a black body does
  const y0 = -0.110, r0 = 0.02, K = 40, z = { N, M }; for (const k of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[k] = new Float64Array((N + 1) * J);
  for (let i = 0; i <= N; i++) { const own = i < K, a = own ? 2.75 * i / (K - 1) : 0.10 + (FAR - 0.10) * (i - K) / (N - K), o = own ? [r0 * Math.sin(a), y0 - r0 * Math.cos(a)] : [(R + WALL / 2) * Math.sin(a), -(R + WALL / 2) * Math.cos(a)], q = own ? [0, Math.min(o[1], -R - WALL / 2 - 1e-5 * (K - i))] : [(R - WALL / 2) * Math.sin(a), -(R - WALL / 2) * Math.cos(a)];
    for (let j = 0; j <= M; j++) { const n = i * J + j, x = j / M; z.r[n] = o[0] + (q[0] - o[0]) * x; z.y[n] = o[1] + (q[1] - o[1]) * x; z.w[n] = x; z.s[n] = 0.001 * i; z.celsius[n] = 600; } }
  const black = { optics: { pass: (g, l) => exp(float(l).mul(-1e4)).toVec3(), glow: (g, l) => float(1).sub(exp(float(l).mul(-1e4))).toVec3() }, raised: { most: 0.001, wide: 0.001, at: () => vec3(0) } };
  const look = (tune, all = 0, bounces = 12) => picture(() => field({}, {}, z), { size: [480, 360], eye: [0, -0.15, 0.50], look: [0, -0.095, 0], fov: 9, more: { ...black, surroundings: () => vec3(all), bounces }, tune: U => { U.hot.value = 1; U.raised.value = 0; tune(U); } }), off = (a, b) => mean(a.map((v, i) => Math.abs(v - b[i])));
  // (with three bounces the ball's own glow, which is followed first, uses them up)
  const whole = (await look(() => {})).lum, few = (await look(() => {}, 0, 3)).lum, none = (await look(U => { U.itself.value = 1e3; })).lum, soft = (await look(U => { U.vague.value = 0.08; })).lum, lost = off(few, whole) / off(whole, none);
  // (its edge: the greatest step from one pixel to the next in what the image adds)
  const step = q => { let m = 0; for (let i = 1; i < q.length; i++) if (i % 480) m = Math.max(m, Math.abs(q[i] - none[i] - q[i - 1] + none[i - 1])); return m; }, even = await look(U => { U.vague.value = 0.08; }, 1), apart = even.lum.reduce((q, v, i) => (even.cover[i] > 0.99 ? Math.max(q, Math.abs(v - 1)) : q), 0);
  if (process.env.SHOW) console.log('lost with three bounces, of all of it:', lost, 'its edge, hard and soft:', step(whole), step(soft), 'its light, soft against hard', mean(soft.map((v, i) => v - none[i])) / mean(whole.map((v, i) => v - none[i])), 'where all is equally bright, off by at most', apart);
  assert.ok(lost < 0.05, `${lost} of it lost`); assert.ok(step(soft) < 0.35 * step(whole), `its edge: ${step(soft)} against ${step(whole)}`); assert.ok(apart < 0.01, `light made or lost: ${apart}`);
});

gpuTest('the image a clear piece has of itself in its own skin gets the bounces it was promised, whatever else waits: light that goes round in the hollow does not take them', async () => {
  // the same knob, black and hot, under the ball, which is clear glass now: light goes on into its hollow and back and forth there, and some of that is stronger than what is let through of the image
  const y0 = -0.110, r0 = 0.02, K = 40, z = { N, M }; for (const k of ['r', 'y', 'celsius', 'turn', 's', 'w']) z[k] = new Float64Array((N + 1) * J);
  for (let i = 0; i <= N; i++) { const own = i < K, a = own ? 2.75 * i / (K - 1) : 0.10 + (FAR - 0.10) * (i - K) / (N - K), o = own ? [r0 * Math.sin(a), y0 - r0 * Math.cos(a)] : [(R + WALL / 2) * Math.sin(a), -(R + WALL / 2) * Math.cos(a)], q = own ? [0, Math.min(o[1], -R - WALL / 2 - 1e-5 * (K - i))] : [(R - WALL / 2) * Math.sin(a), -(R - WALL / 2) * Math.cos(a)];
    for (let j = 0; j <= M; j++) { const n = i * J + j, x = j / M; z.r[n] = o[0] + (q[0] - o[0]) * x; z.y[n] = o[1] + (q[1] - o[1]) * x; z.w[n] = x; z.s[n] = 0.001 * i; z.celsius[n] = own ? 1000 : 20; } }
  const hot = T => float(T).greaterThan(500), optics = { pass: (g, l, T) => select(hot(T), exp(float(l).mul(-1e4)), float(1)).toVec3(), glow: (g, l, T) => select(hot(T), float(1).sub(exp(float(l).mul(-1e4))), float(0)).toVec3() }, raised = { most: 0.001, wide: 0.001, at: () => vec3(0) };
  const look = (bounces, itself) => picture(() => field({}, {}, z), { size: [480, 360], eye: [0, -0.15, 0.50], look: [0, -0.075, 0], fov: 13, more: { optics, raised, surroundings: () => vec3(0.2), bounces }, tune: U => { U.hot.value = 1; U.raised.value = 0; U.itself.value = itself; U.faint.value = 0.012; } });
  // the image: what is seen with it, less what is seen without
  const image = async bounces => { const a = (await look(bounces, 0.05)).lum, b = (await look(bounces, 1e3)).lum; return a.map((v, i) => v - b[i]); }, all = await image(40), light = all.reduce((q, v) => q + Math.abs(v), 0);
  for (const bounces of [6, 8, 10]) { const few = await image(bounces); let lost = 0, seen = 0, gone = 0; few.forEach((v, i) => { lost += Math.abs(v - all[i]); if (all[i] > 0.05) { seen++; if (v < all[i] * 0.5) gone++; } }); if (process.env.SHOW) console.log(bounces, 'bounces: off by', (lost / light).toFixed(3), 'of the image; of', seen, 'pixels where it is strong, it is missing in', gone);
    assert.ok(seen > 1500 && gone < 0.03 * seen, `${bounces} bounces: it is missing in ${gone} of the ${seen} pixels where it is strong`); assert.ok(lost < 0.2 * light, `${bounces} bounces: off by ${lost / light} of it`); }
});

gpuTest('light along an outline is held down where a lip is thinner than a pixel, and not where one looks along a broad one', async () => {
  // (black glass under a sky so bright that all of it is held down: so what is seen is the limit itself, 0.35 along an outline, 3 well inside it.) A bowl seen from a little above, a pixel a millimetre: at its left and right end one looks along its lip
  const bowl = T => createTurnedField(gpu.renderer, { res: [512, 512] }).set(wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = i / 60 * Math.PI * 0.5; return [i ? R * Math.sin(a) : 0, -R * Math.cos(a), T]; }), per: 6 })).bake(), black = { optics: { pass: () => vec3(0), glow: () => vec3(0) }, surroundings: () => vec3(300) };
  const look = T => picture(() => bowl(T), { size: [240, 136], eye: [0, 0.30, 0.55], look: [0, 0, 0], fov: 12.4, more: black, tune: U => { U.bright.value = 1; } }), at = (p, x, y, z) => { const v = new gpu.THREE.Vector3(x, y, z).project(p.cam); return [Math.round((v.x * 0.5 + 0.5) * p.W - 0.5), Math.round((0.5 - v.y * 0.5) * p.H - 0.5)]; };
  // its lip is a half round, T wide, whose top lies T / 2 over the last of its middle line; how bright the brightest of the pixels round a place on that top is
  const most = (p, T, x, z) => { const [i, j] = at(p, x, T / 2, z); let m = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) m = Math.max(m, p.lum[(j + b) * p.W + i + a]); return m; };
  const broad = await look(0.008), thin = await look(0.0008), ends = [-R, R].map(x => most(broad, 0.008, x, 0)), back = most(thin, 0.0008, 0, -R); if (process.env.SHOW) console.log('along a lip 8 mm wide', ends, 'across one of 0.8 mm, at the back', back);
  for (const v of ends) assert.ok(v > 2.4, `at the ends of a broad rim: ${v}`); assert.ok(back < 0.6, `at the back of a thin one: ${back}`);
});

gpuTest('what a twist has wound finer than a pixel is seen as its mean, in a coat and in canes, on a skin seen aslant too: as the same picture drawn eight times as fine, and evened out', async () => {
  // the ball's bottom, looked at along it; wound forty times as tightly: its lines run round there a tenth of a millimetre apart and up, and a pixel is a millimetre and a half. (A coat whose blue goes up and down three times on the way round, and is told how wide a
  // sample is: over that width its mean is known. It glows, by as much as there is of it, on black glass, so that only the wall in front is seen)
  const wound = { ...ball, turn: ball.turn.map(v => v * 40) }, view = { eye: [0, -0.16, 0.50], look: [0, -0.066, 0], fov: 10 }, K = 3, F = 8, W = 96, H = 72, dark = { optics: { pass: (g, l) => exp(float(l).mul(-{ clear: 900, cobalt: 1 }[g])).toVec3(), glow: (g, l) => (g === 'cobalt' ? float(l).mul(1000).toVec3() : vec3(0)) }, surroundings: () => vec3(0) };
  const striped = { ...dark, coats: [{ glass: 'cobalt', from: 0.02, to: 0.10, strength: 1, vary: ({ turn, blur }) => { const x = float(blur).mul(K / 2).max(1e-4); return cos(turn.mul(K)).mul(select(x.lessThan(Math.PI), sin(x).div(x), float(0))).add(1); } }] }, lined = { ...dark, canes: canes({ rods: [{ at: 0, width: 0.30, depth: 0.10, thick: 0.10 }] }) };
  // (and canes that let some of the light through, a broad one and a thin one side by side: which of them a look happens to find must not matter)
  const milky = { ...dark, canes: canes({ rods: [{ at: 0, width: 0.145, depth: 0.06, thick: 0.10 }, { at: 0.5, width: 0.04, depth: 0.03, thick: 0.056 }] }) };
  for (const [what, more, white] of [['a coat', striped, 60000], ['canes', lined, 60000], ['milky canes', milky, 3000]]) {
    const look = f => picture(() => field({}, {}, wound), { ...view, size: [W * f, H * f], more, tune: U => { U.hot.value = 1; U.whiteness.value = white; } }), small = await look(1), fine = await look(F), all = new Float64Array(W * H), one = new Float64Array(W * H); let off = 0, chance = 0, n = 0;
    for (let y = 0; y < H * F; y++) for (let x = 0; x < W * F; x++) { const v = fine.lum[y * W * F + x], k = (y / F | 0) * W + (x / F | 0); all[k] += v / F / F; if (y % F === 3 && x % F === 3) one[k] = v; }
    for (let k = 0; k < W * H; k++) if (small.cover[k] > 0.99) { n++; off += (small.lum[k] - all[k]) ** 2; chance += (one[k] - all[k]) ** 2; }   // (chance: what a picture is off by that has one point of the pattern for each pixel)
    if (process.env.SHOW) console.log(what, 'off, as a share of what one point for each pixel is off by', Math.sqrt(off / chance).toFixed(3), 'over', n, 'pixels, by', Math.sqrt(chance / n).toFixed(4));
    assert.ok(Math.sqrt(off / chance) < 0.35, `${what}: ${Math.sqrt(off / chance)}`);
  }
});

gpuTest('threads that run aslant: where a look at a slanting skin goes along them they are sharp, and where it goes across them it takes in the more of them; at both, as the same picture drawn eight times as fine and evened out', async () => {
  // the ball's threads run at about 45 degrees. Seen from as much above, the look runs along them near its outline on one side, and square across them on the other
  const K = 40, F = 8, W = 120, H = 90, dark = { optics: { pass: (g, l) => exp(float(l).mul(-{ clear: 900, cobalt: 1 }[g])).toVec3(), glow: (g, l) => (g === 'cobalt' ? float(l).mul(1000).toVec3() : vec3(0)) }, surroundings: () => vec3(0) };
  const striped = { ...dark, coats: [{ glass: 'cobalt', from: 0.02, to: 0.10, strength: 1, vary: ({ turn, blur }) => { const x = float(blur).mul(K / 2).max(1e-4); return cos(turn.mul(K)).mul(select(x.lessThan(Math.PI), sin(x).div(x), float(0))).add(1); } }] }, 
    // (the canes lie in glass as clear as any, and black glass under the inner skin hides the far wall: glass that takes in 900 a metre would dim the canes too, but for their cut ends at the lip, which one look a pixel cannot even out)
    lined = { ...dark, optics: { ...dark.optics, pass: (g, l) => exp(float(l).mul(-{ clear: 4, black: 1e7 }[g])).toVec3() }, coats: [{ glass: 'black', from: 0.90, to: 0.98, strength: 1 }], canes: canes({ count: K, rods: [{ at: 0, width: 0.50, depth: 0.10, thick: 0.10 }] }) };
  for (const [what, more] of [['a coat', striped], ['canes', lined]]) {
    const look = f => picture(() => field(), { eye: [0, 0.36, 0.36], look: [0, -0.01, 0], fov: 18, size: [W * f, H * f], more, tune: U => { U.hot.value = 1; U.whiteness.value = 60000; } }), small = await look(1), fine = await look(F), all = new Float64Array(W * H); for (let y = 0; y < H * F; y++) for (let x = 0; x < W * F; x++) all[(y / F | 0) * W + (x / F | 0)] += fine.lum[y * W * F + x] / F / F;
    // each side of the picture by itself, near the ball's outline there: how strong the pattern is, against what it should be (1), and how far off the picture is, as a share of the pattern
    const strong = [0, 0]; for (const side of [0, 1]) {
      let n = 0, sum = 0; const at = []; for (let y = 0; y < H; y++) { let e = side ? W - 1 : 0; while (e >= 0 && e < W && small.cover[y * W + e] < 0.99) e += side ? -1 : 1; for (let k = 1; k < 14; k++) { const x = e + (side ? -k : k); if (x > 0 && x < W && small.cover[y * W + x] > 0.99 && y > H * 0.35 && y < H * 0.75) at.push(y * W + x); } }
      const mA = mean(at.map(k => all[k])), mS = mean(at.map(k => small.lum[k])); let ab = 0, aa = 0, d = 0; for (const k of at) { const a = all[k] - mA, b = small.lum[k] - mS; ab += a * b; aa += a * a; d += (small.lum[k] - all[k]) ** 2; }
      strong[side] = ab / aa; if (process.env.SHOW) console.log(what, side ? 'along' : 'across', 'over', at.length, 'pixels: its pattern', strong[side].toFixed(3), 'as strong as it should be; off by', Math.sqrt(d / aa).toFixed(3), 'of it');
      assert.ok(at.length > 300 && Math.abs(strong[side] - 1) < 0.1 && Math.sqrt(d / aa) < 0.25, `${what}, ${side ? 'along' : 'across'} its threads: ${strong[side]} as strong as it should be, and off by ${Math.sqrt(d / aa)} of it`);
    }
    assert.ok(Math.abs(strong[1] - strong[0]) < 0.05, `${what}: across its threads ${strong[0]} as strong as it should be, along them ${strong[1]}`);
  }
});

gpuTest('a look that comes in at a lip and runs along in the wall takes in all of the canes that it crosses there: as the same picture drawn eight times as fine and evened out, and far nearer to it than one point for each pixel is', async () => {
  // a cup seen from straight above, half a ball below and straight above that, its canes going up the wall at 45 degrees: every look at its lip goes down inside the wall at a few degrees to it, and from one side of a pixel to the other it comes to the canes at quite another height
  const TALL = 0.10, end = Math.PI * R / 2 + TALL, cup = { N, M }, F = 8, W = 160, far = 0.5, wide = 0.092; for (const k of ['r', 'y', 'celsius', 'turn', 's', 'w']) cup[k] = new Float64Array((N + 1) * J);
  for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) { const n = i * J + j, s = end * i / N, a = Math.min(s / R, Math.PI / 2), q = R + WALL * (0.5 - j / M); cup.r[n] = q * Math.sin(a); cup.y[n] = -q * Math.cos(a) + Math.max(s - Math.PI * R / 2, 0); cup.s[n] = s; cup.w[n] = j / M; cup.turn[n] = s / R; cup.celsius[n] = 600; }
  for (const depth of [0.20, 0.45]) {
    const more = { optics: { pass: (g, l) => exp(float(l).mul(-60)).toVec3(), glow: () => vec3(0) }, surroundings: () => vec3(0), canes: canes({ count: 40, rods: [{ at: 0, width: 0.50, depth, thick: 0.10 }] }) };
    const look = f => picture(() => field({}, {}, cup), { eye: [0, TALL + far, 1e-4], look: [0, TALL, 0], fov: 2 * Math.atan(wide / far) * 180 / Math.PI, size: [W * f, W * f], more, tune: U => { U.hot.value = 1; U.whiteness.value = 60000; } }), small = await look(1), fine = await look(F), all = new Float64Array(W * W), one = new Float64Array(W * W); let off = 0, chance = 0, n = 0;
    for (let y = 0; y < W * F; y++) for (let x = 0; x < W * F; x++) { const v = fine.lum[y * W * F + x], k = (y / F | 0) * W + (x / F | 0); all[k] += v / F / F; if (y % F === 3 && x % F === 3) one[k] = v; }
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) { const k = y * W + x, r = Math.hypot((x + 0.5) / W * 2 - 1, (y + 0.5) / W * 2 - 1) * wide; if (Math.abs(r - R) > WALL * 0.4 || small.cover[k] < 0.99) continue; n++; off += (small.lum[k] - all[k]) ** 2; chance += (one[k] - all[k]) ** 2; }
    if (process.env.SHOW) console.log(`canes at ${depth} of the wall: over ${n} pixels off by ${Math.sqrt(off / n).toFixed(4)}, one point for each by ${Math.sqrt(chance / n).toFixed(4)}: ${Math.sqrt(off / chance).toFixed(3)} of that`); assert.ok(n > 1500 && Math.sqrt(off / chance) < 0.8, `canes at ${depth} of the wall: ${Math.sqrt(off / chance)} of what one point for each pixel is off by`);
  }
});

gpuTest('glass wound round more than twice through its own thickness: its canes are where they are, in how few steps soever the way through it is taken', async () => {
  // the same ball ten times as big, seen from ten times as far, is the same picture; but there the way through the wall is cut into ten times as many pieces, and in none of them does the glass turn by half a turn
  const through = 2.4 * Math.PI * 2, size = k => ({ N, M, ...Object.fromEntries(['r', 'y', 's'].map(f => [f, ball[f].map(v => v * k)])), w: ball.w, celsius: ball.celsius, turn: ball.turn.map((v, n) => v + through * (ball.w[n] - 0.45)) });
  const rods = canes({ count: 6, rods: [{ at: 0, width: 0.30, depth: 0.45, thick: 0.02 }] }), look = (k, more = {}) => picture(() => field({}, {}, size(k)), { size: [480, 360], scale: k, more: { coats, canes: rods, pieces: 40, optics: { pass: (g, l) => optics.pass(g, float(l).div(k)), glow: (g, l) => optics.glow(g, float(l).div(k)) }, ...more }, tune: U => { U.whiteness.value = 60000 / k; } });
  const few = (await look(1)).lum, many = (await look(10)).lum, none = (await look(10, { canes: null })).lum, off = (a, b) => mean(a.map((v, i) => Math.abs(v - b[i]))), apart = off(few, many) / off(many, none); if (process.env.SHOW) console.log('apart, as a share of what the canes do', apart);
  assert.ok(apart < 0.12, `${apart} of what the canes do`);
});

gpuTest('canes seen out of focus: each counts once, in how many steps soever the way through the wall is taken', async () => {
  // the same ball ten times as big, seen from ten times as far, through a lens as wide: the same picture, but the way through its wall is cut into three pieces or into a dozen and more
  const size = k => ({ N, M, ...Object.fromEntries(['r', 'y', 's'].map(f => [f, ball[f].map(v => v * k)])), w: ball.w, celsius: ball.celsius, turn: ball.turn }), light = { pass: k => (g, l) => optics.pass(g, float(l).div(k)), glow: k => (g, l) => optics.glow(g, float(l).div(k)) };
  const look = (k, lens, more = {}) => picture(() => field({}, {}, size(k)), { size: [480, 360], scale: k, more: { coats, canes: canes(), pieces: 40, optics: { pass: light.pass(k), glow: light.glow(k) }, ...more }, tune: U => { U.whiteness.value = 60000 / k; U.lens.value = lens; } }), off = (a, b) => mean(a.map((v, i) => Math.abs(v - b[i])));
  for (const lens of [0, 0.01, 0.03]) {
    const few = (await look(1, lens)).lum, many = (await look(10, lens)).lum, none = (await look(10, lens, { canes: null })).lum, apart = off(few, many) / off(many, none); if (process.env.SHOW) console.log(`lens ${lens}: ${apart.toFixed(4)} apart, as a share of what the canes do`);
    assert.ok(apart < 0.05, `lens ${lens}: ${apart} of what the canes do`);
  }
});

gpuTest('what turns while the shutter is open: as many pictures of it, turned a little further each, laid over one another', async () => {
  // (in one picture, how long a cane in front hides a place and how long one behind it shows there are two numbers; where they cross, the two go
  // together, which no two numbers say: so the crossings stay a little off, and the light is still all there)
  const repeat = Math.PI * 2 / 16, STEPS = 24, shot = { more: { canes: canes(), coats }, size: [480, 360] }, still = (await picture(() => field(), shot)).lum, off = (a, b) => mean(a.map((v, i) => Math.abs(v - b[i]))) / mean(b);
  for (const share of [0.02, 0.15, 0.4, 1]) {
    const sweep = repeat * share, all = new Float64Array(still.length); for (let k = 0; k < STEPS; k++) (await picture(() => field(), { ...shot, tune: U => { U.turn.value = ((k + 0.5) / STEPS - 0.5) * sweep; } })).lum.forEach((v, i) => { all[i] += v / STEPS; });
    const one = (await picture(() => field(), { ...shot, tune: U => { U.sweep.value = sweep; } })).lum, apart = off(one, all), was = off(still, all); if (process.env.SHOW) console.log(`${share} of a repeat: ${apart.toFixed(4)} apart (${was.toFixed(4)} without it), light ${(mean(one) / mean(all)).toFixed(4)}`);
    assert.ok(apart < (share < 0.1 ? 0.003 : 0.4 * was), `${share} of a repeat: ${apart} apart, ${was} without it`); assert.ok(Math.abs(mean(one) / mean(all) - 1) < 0.01, `${share} of a repeat: ${mean(one)} against ${mean(all)}`);
  }
});

gpuTest('canes that turn clear as they get hot keep as much of their white as the heat has where they lie, not in the middle of the wall', async () => {
  // (the ball is 600 C at its outer skin and 900 C at its inner one: at its canes' depth its heat is known, and so is how white they are)
  const S = 3000, keeps = c => float(1).sub(float(c).sub(600).div(300).clamp(0, 1).mul(0.95)), share = c => 1 - 0.95 * (c - 600) / 300, off = (a, b) => mean(a.map((v, i) => Math.abs(v - b[i])));
  const look = (depth, S, more = {}) => picture(() => field(), { size: [480, 360], more: { coats, canes: canes({ rods: [{ at: 0, width: 0.30, depth, thick: 0.06 }], ...more }) }, tune: U => { U.whiteness.value = S; } });
  for (const depth of [0.1, 0.5, 0.85]) {
    const got = (await look(depth, S, { keeps })).lum, known = (await look(depth, S * share(600 + 300 * depth))).lum, all = (await look(depth, S)).lum, apart = off(got, known) / off(all, known); if (process.env.SHOW) console.log(`at ${depth} of the wall: ${apart.toFixed(4)} of the way from what it should be to all of its white`);
    assert.ok(apart < 0.03, `at ${depth} of the wall: ${apart} of the way from what it should be to all of its white`);
  }
});

gpuTest('an opaque cane lets nothing through, also where the glass it lies in was stretched more at one depth than at another', async () => {
  // (the ball, in glass that bends no light, with all the light behind it: as it is, and stretched toward its outside or its inside, with canes at the same place in it. Where the first shows nothing but cane, so do the others. Seen aslant there, a cane is a little
  // bent on the way through it, which each piece of the way tells for itself)
  const clear = { pass: () => vec3(1), glow: () => vec3(0) }, look = (power, depth, thick) => picture(() => field({}, {}, { ...ball, w: ball.w.map(w => w ** power) }), { size: [480, 360], more: { optics: clear, ior: 1.0001, surroundings: () => vec3(1), light: () => vec3(0), canes: canes({ rods: [{ at: 0, width: 0.30, depth, thick }] }) }, tune: U => { U.whiteness.value = 1e5; U.white.value.set(0, 0, 0); } });
  const even = await look(1, 0.5, 0.2), W = even.W, dark = []; for (let y = 60; y < 320; y++) for (let x = 60; x < W - 60; x++) { let all = 0; for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) all = Math.max(all, even.lum[(y + b) * W + x + a]); if (all < 1e-3 && even.cover[y * W + x] > 0.99) dark.push(y * W + x); }
  for (const [power, thick] of [[2.5, 0.35], [2.5, 0.7], [0.4, 0.2], [0.4, 0.4]]) { const p = await look(power, 0.5 ** power, thick), through = dark.map(k => p.lum[k]), most = through.reduce((q, v) => Math.max(q, v), 0); if (process.env.SHOW) console.log(`w as its ${power}th power, canes ${thick} thick: over ${dark.length} pixels ${mean(through).toFixed(4)} comes through on the whole, ${most.toFixed(4)} at the most`);
    assert.ok(dark.length > 3000 && mean(through) < 0.001 && most < 0.02, `w as its ${power}th power, canes ${thick} thick: ${mean(through)} comes through on the whole, ${most} at the most`); }
});

gpuTest('canes wound so tight that a look passes dozens of them in one piece of its way, one behind the other, let none of it through', async () => {
  // (the ball from below, opaque black canes before even light, in glass that bends none; seen so near that each of them is wider than a pixel, where the wall leans so far to the look. So white that light tells each from the next, close as they are.
  // Over the canes' own depth a look goes 4 to 50 repeats aside there: whichever it meets, it is stopped. Looked for one by one from where that piece begins, up to 97 parts in a hundred came through)
  const clear = { pass: () => vec3(1), glow: () => vec3(0) }, shape = { ...ball, turn: ball.s.map(s => 1200 * s) }, rods = [{ at: 0, width: 0.25, depth: 0.10, thick: 0.10 }];
  for (const count of [48, 160]) for (const lean of [35, 50, 62]) for (const pieces of [2, 8]) {
    const at = lean * Math.PI / 180, p = await picture(() => field({}, {}, shape), { eye: [0, -0.62, 1e-3], look: [R * Math.sin(at), -R * Math.cos(at), 0], fov: 0.5, size: [240, 240], more: { optics: clear, ior: 1.0001, surroundings: () => vec3(1), light: () => vec3(0), canes: canes({ count, rods }) }, tune: U => { U.whiteness.value = 2e6; U.white.value.set(0, 0, 0); U.pieces.value = pieces; } });
    const most = p.lum.reduce((m, x) => Math.max(m, x), 0), cover = p.cover.reduce((m, x) => Math.min(m, x), 1); if (process.env.SHOW) console.log(`${count} times, leaning ${lean} degrees, in ${pieces} pieces: ${mean(p.lum).toFixed(4)} comes through on the whole, ${most.toFixed(4)} at the most`);
    assert.ok(cover > 0.99 && most < 0.01, `${count} times, leaning ${lean} degrees, in ${pieces} pieces: ${mean(p.lum)} comes through on the whole, ${most} at the most`);
  }
});

gpuTest('canes that begin and stop: none beyond their ends, as they were between them', async () => {
  // black glass under the canes, so that only the wall in front is seen
  // (and as well where they lie so close that a pixel takes in a third of a repeat, or two thirds, and sees only how much of it is white on the whole)
  const ends = [0.10, 0.14], dark = [{ glass: 'cobalt', from: 0.75, to: 0.95, strength: 40 }], none = await picture(() => field(), { more: { coats: dark } });
  for (const count of [16, 160, 320]) {
    const with_ = await picture(() => field(), { more: { coats: dark, canes: canes({ ends, count }) } }), all = await picture(() => field(), { more: { coats: dark, canes: canes({ count }) } });
    // the row of the picture that meets the front at s along the wall
    const rowOf = s => { const a = s / R, p = new gpu.THREE.Vector3(0, -R * Math.cos(a), R * Math.sin(a)).project(with_.cam); return Math.round((0.5 - p.y * 0.5) * with_.H - 0.5); };
    const apart = (p, q, y) => { const a = row(p, y).subarray(140, 180), b = row(q, y).subarray(140, 180); return mean(a.map((v, i) => Math.abs(v - b[i]))) / mean(row(all, y).subarray(140, 180)); }, read = Object.fromEntries([0.085, 0.12, 0.155].map(s => [s, [apart(with_, all, rowOf(s)), apart(with_, none, rowOf(s))]])); if (process.env.SHOW) console.log(read);
    assert.ok(read[0.12][0] < 0.01 && read[0.12][1] > 0.5, `between its ends: ${read[0.12]}`); for (const s of [0.085, 0.155]) assert.ok(read[s][0] > 0.5 && read[s][1] < 0.01, `beyond them, at ${s} m: ${read[s]}`);
  }
});

gpuTest('canes pinched together over the middle of an end: from where that begins they keep their width while the way round gets shorter, till they have closed and leave no gap; beyond it they are as they were', async () => {
  // the ball from below, its front wall's canes black and opaque before even light, in glass that bends none: on a ring round the middle, the dark part is what they cover. Uneven ones, each a little aside of its place
  const from = 0.040, rods = [{ at: 0, width: 0.16, depth: 0.10, thick: 0.10, uneven: 0.4, stray: 0.10 }, { at: 0.5, width: 0.08, depth: 0.08, thick: 0.08, uneven: 0.4, stray: 0.08 }], cover = 0.24, clear = { pass: () => vec3(1), glow: () => vec3(0) }, STEPS = 1440;
  const look = gathered => picture(() => field({}, {}, { ...ball, turn: new Float64Array(ball.turn.length) }), { eye: [0, -0.62, 1e-3], look: [0, 0, 0], fov: 12, size: [900, 900], more: { optics: clear, ior: 1.0001, surroundings: () => vec3(1), light: () => vec3(0), canes: canes({ count: 9, rods, ends: [-1, 0.07], ...(gathered && { gathered }) }) }, tune: U => { U.whiteness.value = 1e5; U.white.value.set(0, 0, 0); } });
  const dark = (p, s) => { const a = s / R, v = new gpu.THREE.Vector3(), q = R + WALL * 0.4; let n = 0; for (let i = 0; i < STEPS; i++) { const t = i / STEPS * 2 * Math.PI; v.set(q * Math.sin(a) * Math.cos(t), -q * Math.cos(a), q * Math.sin(a) * Math.sin(t)).project(p.cam); const x = Math.floor((v.x * 0.5 + 0.5) * p.W), y = Math.floor((0.5 - v.y * 0.5) * p.H); n += 1 - Math.min(p.lum[y * p.W + x], 1); } return n / STEPS; };
  const plain = await look(null), one = await look([from, 1]), pinched = await look([from, 40]), some = await look([from, 1.5]), told = gatheredBy([from, 40], rods);
  assert.ok(plain.lum.reduce((m, v, i) => Math.max(m, Math.abs(v - one.lum[i])), 0) < 1e-3, 'that take no more than their share, they are as they were');
  for (const s of [0.050, 0.030, 0.024, 0.020]) { const was = dark(plain, s), is = dark(pinched, s), want = was * told(s).times; if (process.env.SHOW) console.log(`${s * 1e3} mm: ${was.toFixed(3)} of the way round, pinched ${is.toFixed(3)}, for ${want.toFixed(3)} (each ${(from / s).toFixed(2)} times as wide)`);
    assert.ok(Math.abs(was - cover) < 0.03 && Math.abs(is - want) < 0.02, `${s} m from the middle they cover ${is} of the way round, not ${want}`); }
  const s = from * cover * 0.98, closed = dark(pinched, s), capped = dark(some, s), was = dark(plain, s); if (process.env.SHOW) console.log(`${(s * 1e3).toFixed(1)} mm: ${was.toFixed(3)}, closed ${closed.toFixed(4)}, half as wide again at the most ${capped.toFixed(3)}`);
  assert.ok(closed > 0.998, `where they would cover all of the way round, ${1 - closed} of it is left open`); assert.ok(Math.abs(capped / was - gatheredBy([from, 1.5], rods)(s).times) < 0.08, `told to take 1.5 times their share at the most, they take ${capped / was}`);
  for (const wrong of [[0, 2], [0.01, 0.5], [0.01, 2, 0.5], [0.01, 2, 1, 1]]) assert.throws(() => createGlass({ field: { profile: { kind: 'piece' }, U: { thin: {} } }, optics, surroundings: () => 0, light: () => 0, canes: canes({ gathered: wrong }) }), /gathered/);
});

gpuTest('canes that take twice their share everywhere look as canes twice as wide do, and with three times as much white in the way as three times as milky ones: straight on and aslant, near and so far off that a pixel takes in a whole repeat', async () => {
  const white = (rods, S, more, count = 16) => picture(() => field(), { size: [480, 360], more: { coats, canes: canes({ count, rods, keeps: c => float(1).sub(float(c).sub(600).div(1200)), ...more }) }, tune: U => { U.whiteness.value = S; } }), off = (a, b) => a.lum.reduce((m, v, i) => Math.max(m, Math.abs(v - b.lum[i])), 0), rod = (width, thick) => ({ at: 0.2, width, depth: 0.10, thick, lens: 0.5 });
  for (const count of [16, 160, 400]) for (const [name, narrow, broad] of [['one', [rod(0.12, 0.14)], [rod(0.24, 0.14)]], ['two unlike', [rod(0.12, 0.14), { ...rod(0.05, 0.08), at: 0.6 }], [rod(0.24, 0.14), { ...rod(0.10, 0.08), at: 0.6 }]]]) {
    const want = await white(broad, 5000, {}, count), got = await white(narrow, 5000, { gathered: [5, 2] }, count), without = await white(narrow, 5000, {}, count); if (process.env.SHOW) console.log(`${count} times ${name}: ${off(got, want).toExponential(1)} off at the most, ${off(without, want).toFixed(3)} without`);
    assert.ok(off(got, want) < 0.004 && off(without, want) > 0.05, `${count} times ${name}: ${off(got, want)} off, ${off(without, want)} without`); }
  // (closed: a quarter of the way round, four times over)
  const full = await white([rod(1, 0.14)], 15000, {}), deep = await white([rod(0.25, 0.14)], 5000, { gathered: [5, 4, 3] }), thin = await white([rod(0.25, 0.14)], 5000, { gathered: [5, 4] }); if (process.env.SHOW) console.log(`closed: ${off(deep, full).toExponential(1)} off, ${off(thin, full).toFixed(3)} with no more white`); assert.ok(off(deep, full) < 0.004 && off(thin, full) > 0.02, `closed: ${off(deep, full)} off, ${off(thin, full)} with no more white`);
});

gpuTest('glass that writes how far off it is: what is solid stands before it or behind it', async () => {
  // a white sheet upright through the ball's middle, a hand's breadth nearer, and as far behind; drawn after the glass
  const sheet = z => (scene, THREE) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })); m.material.colorNode = vec3(5); m.position.z = z; m.renderOrder = 9; m.material.transparent = true; scene.add(m); };
  const shot = { more: { deep: true }, depth: true, eye: [0, -0.02, 0.62] }, read = async z => picture(() => field(), { ...shot, scene: sheet(z) }), before = await read(0.12), through = await read(0.05), behind = await read(-0.2), y = 90;
  const white = (p, x) => p.at(x, y)[0] > 4.5, across = p => Array.from({ length: p.W }, (_, x) => (white(p, x) ? 0 : 1)).reduce((a, b) => a + b, 0), metres = (p, z) => across(p) / p.W * 2 * Math.tan(17 / 2 * Math.PI / 180) * (0.62 - z) * p.W / p.H;
  // (where the glass bulges through the sheet it shows; round that the sheet hides it)
  // (the picture's middle row crosses the ball 2 cm below its middle, and a ball seen from close by stands a little wider than it is)
  const big = R + WALL / 2, want = 2 * Math.sqrt(big ** 2 - 0.05 ** 2 - 0.02 ** 2), round = 2 * Math.sqrt(big ** 2 / (1 - (big / 0.62) ** 2) - 0.02 ** 2); if (process.env.SHOW) console.log({ before: across(before), through: metres(through, 0.05), want, behind: metres(behind, 0) });
  assert.equal(across(before), 0); assert.ok(Math.abs(metres(through, 0.05) / want - 1) < 0.01, `${metres(through, 0.05)} m of it stands through the sheet, not ${want}`); assert.ok(Math.abs(metres(behind, 0) / round - 1) < 0.01, `${metres(behind, 0)} m across in front of the sheet, not ${round}`);
});

gpuTest('a pipe the glass is gathered on hides what is behind it, and is seen through the glass where it stands clear of it', async () => {
  // a sheet upright through the ball's middle (z = 0) that nothing passes: through the front wall it is seen, and the back wall never is
  const pipe = shade => ({ holds: () => float(0).greaterThan(1), shade: () => vec3(shade), meets: ({ origin, dir }) => select(origin.z.greaterThan(1e-4).and(dir.z.lessThan(-1e-4)), origin.z.div(dir.z.negate()), float(1e9)) });
  // the back wall is black and the front one clear: only its hiding makes the picture bright
  const shot = { eye: [0, -0.02, 0.62], look: [0, -0.02, 0] }, back = [{ glass: 'cobalt', from: 0, to: 1, strength: 40, vary: ({ turn }) => select(turn.cos().lessThan(0), 1, 0) }], front = [{ ...back[0], vary: ({ turn }) => select(turn.cos().lessThan(0), 0, 1) }];
  const read = async more => { const p = await picture(() => field({}, {}), { ...shot, more }); return p.at(160, 90)[1]; }, half = async list => { const a = await read({ coats: list }), b = await read({ coats: list, core: pipe(3) }), c = await read({ coats: list, core: { ...pipe(3), meets: () => float(1e9) } }); return [a, b, c]; }, tall = await half(back), other = await half(front);
  if (process.env.SHOW) console.log({ tall, other });
  // one of the two is the wall behind (which side the turn is counted from does not matter here): there the pipe shows, light as it is; the other hides it
  const [clear, dark] = tall[1] > other[1] ? [tall, other] : [other, tall]; assert.ok(clear[1] > 2.4 && clear[1] < 3, `through a clear wall the pipe reads ${clear[1]} of its 3`); assert.ok(clear[0] < 0.2, `without it, the dark wall behind reads ${clear[0]}`); assert.ok(dark[1] < 0.2); assert.ok(Math.abs(clear[2] - clear[0]) < 1e-3, 'a pipe no ray meets changes nothing');
});

gpuTest('what is raised on it: with a height that makes its outside another ball, off to one side, rays meet that ball, and it faces as that ball does', async () => {
  const big = R + WALL / 2, off = 0.0012, Rb = big + off, shot = { eye: [0, -0.02, 0.62], look: [0, -0.02, 0], size: [240, 180] };
  // from the middle, along u: off u.x + sqrt(Rb^2 - off^2 (1 - u.x^2)); the glass is wound, so what is told is told by the turn it has been given
  const at = ({ turn, s }) => { const a = float(s).div(R), f = float(turn).add(float(s).mul(wind)), x = a.sin().mul(f.cos()), q = x.mul(x).oneMinus().mul(-off * off).add(Rb * Rb).sqrt(), d = x.div(q).mul(off * off).add(off), round = d.mul(a.sin().mul(f.sin()).negate()); return vec3(x.mul(off).add(q).sub(big), round, d.mul(a.cos().mul(f.cos())).add(round.mul(wind * R)).div(big)); };
  const read = (what, more) => picture(() => field(), { ...shot, more: { raised: { most: 2 * off + 1e-4, at, ...more }, core: { holds: () => float(1).greaterThan(0), shade: o => what(o) } } }), P = await read(({ point }) => point.sub(vec3(off, 0, 0)).length().sub(Rb).mul(1e5).add(20).toVec3()), Q = await read(({ normal }) => normal.negate().add(2)), { THREE } = gpu;
  let n = 0, far = 0, askew = 0, mid = 0, missed = 0; const o = new THREE.Vector3(...shot.eye), d = new THREE.Vector3(), c = new THREE.Vector3(off, 0, 0), h = new THREE.Vector3(), m = new THREE.Vector3();
  for (let y = 0; y < P.H; y++) for (let x = 0; x < P.W; x++) {
    d.set((x + 0.5) / P.W * 2 - 1, 1 - (y + 0.5) / P.H * 2, 0.5).unproject(P.cam).sub(o).normalize(); h.copy(o).sub(c); const b = h.dot(d), q = b * b - h.lengthSq() + Rb * Rb; if (q < 0) continue; h.copy(o).addScaledVector(d, -b - Math.sqrt(q)); if (h.y > R * -Math.cos(FAR - 0.15) || Math.hypot(h.x, h.z) < 0.004) continue;
    const slant = -d.dot(m.copy(h).sub(c).normalize()); if (slant < 0.15) continue; const p = P.at(x, y), f = Q.at(x, y); if (p[3] < 0.5) { missed++; continue; } n++; const e = Math.abs(p[0] - 20) * 1e-5, v = new THREE.Vector3(f[0] - 2, f[1] - 2, f[2] - 2).normalize().angleTo(m) * 57.3; far = Math.max(far, e); askew = Math.max(askew, v); mid += v;
  }
  if (process.env.SHOW) console.log({ n, missed, far, askew, mid: mid / n });
  // (the picture keeps its numbers to a tenth of a degree)
  assert.ok(n > 3000 && missed === 0, `${missed} rays of ${n} went through it`); assert.ok(far < 3e-5, `met ${far} m off`); assert.ok(askew < 0.6 && mid / n < 0.12, `it faces ${askew} degrees off at the most, ${mid / n} on the whole`);
});

gpuTest('lumps on clear glass in even light cannot be seen, and no ray slips between them; the caustics, which do not know them, say so', async () => {
  const most = 0.0010, T = 60, L = 1100, at = ({ turn, s }) => { const a = float(turn).mul(T), b = float(s).mul(L), k = most / 4; return vec3(a.cos().add(1).mul(b.cos().add(1)).mul(k), a.sin().mul(-T).mul(b.cos().add(1)).mul(k), b.sin().mul(-L * R / (R + WALL / 2)).mul(a.cos().add(1)).mul(k)); };
  const clear = { pass: () => vec3(1), glow: () => vec3(0) }, plain = await picture(() => field(), { more: { optics: clear } }), lumpy = await picture(() => field(), { more: { optics: clear, raised: { most, at } } }), off = await picture(() => field(), { more: { optics: clear, raised: { most, at } }, tune: U => { U.raised.value = 0; } });
  let least = 1, worst = 0, holes = 0, same = 0; plain.cover.forEach((c, i) => { if (c > 0.99) { if (lumpy.cover[i] < 0.99) holes++; worst = Math.max(worst, Math.abs(lumpy.lum[i] / 0.2 - 1)); } same = Math.max(same, Math.abs(off.lum[i] - plain.lum[i])); least = Math.min(least, lumpy.cover[i] - c); }); if (process.env.SHOW) console.log({ holes, worst, least, same });
  assert.equal(holes, 0); assert.ok(worst < 0.01, `${worst} of the light is gone or too much`); assert.ok(same < 1e-6, 'switched off, it changes nothing');
  assert.throws(() => createGlass({ field: { profile: { kind: 'wall' }, U: { thin: {} } }, optics, surroundings: () => 0, light: () => 0, raised: { most, at } }), /raised is for a piece being made/); assert.throws(() => createGlass({ field: { profile: { kind: 'piece' }, U: { thin: {} } }, optics, surroundings: () => 0, light: () => 0, raised: { most: 0.01, at } }), /up to 0.003 m/);
  const f = field(), g = createGlass({ field: f, optics: clear, surroundings: () => vec3(0), light: () => vec3(1), raised: { most, at } }); assert.throws(() => createGlassCaustics(gpu.renderer, { glass: g, sources: [{ name: 'a', points: [[0, 1, 0]] }] }), /set its U.raised to 0/); f.dispose(); g.material.dispose();
});

gpuTest('solid pieces of coloured glass lying in the skin: along each line of sight as much colour as lies on it, straight on and aslant, where a layer with the same colour spread through it is far off; and as much where a ray has gone too wide to see them', async () => {
  // glass that bends no light, so that each line of sight is straight and can be walked: lumps 1 mm high and a fortieth of the way round wide, each reaching 1.8 mm into the wall below its top. (To a ray more than 5 mm wide they are as high everywhere as they are on the whole, and one that spreads by 0.08 from the first skin on is that wide at the far wall)
  const most = 0.0010, deep = 0.3, T = 40, L = 500, big = R + WALL / 2, still = { ...ball, turn: new Float64Array(ball.turn.length) }, A = grey.cobalt * 0.5, shot = { eye: [0, -0.02, 0.62], look: [0, -0.02, 0], fov: 14, size: [240, 180] }, k = most / 4;
  const at = ({ turn, s, blur }) => { const a = float(turn).mul(T), b = float(s).mul(L), v = vec3(a.cos().add(1).mul(b.cos().add(1)).mul(k), a.sin().mul(-T).mul(b.cos().add(1)).mul(k), b.sin().mul(-L * R / big).mul(a.cos().add(1)).mul(k)); return blur ? select(float(blur).mul(float(s).div(R).sin()).mul(R / 2).greaterThan(0.0025), vec3(k, 0, 0), v) : v; }, high = (a, s) => (Math.cos(a * T) + 1) * (Math.cos(s * L) + 1) * k;
  const clear = { mixes: g => g === 'pair', pass: (g, l, T, share) => (g === 'cobalt' ? exp(float(l).mul(-grey[g])) : g === 'pair' ? exp(float(l).mul(-grey.cobalt).mul(share)) : float(1)).toVec3(), glow: () => vec3(0) }, look = (coat, tune) => picture(() => field({}, {}, still), { ...shot, tune, more: { optics: clear, ior: 1.0001, raised: { most, at, wide: 0.004 }, coats: [{ glass: 'cobalt', from: -most / WALL, to: deep, strength: 0.5, ...coat }] } });
  const lumps = { under: ({ turn, s, blur, on }) => { const h = at({ turn, s, blur }).x; return h.mul(deep / most).add(h.mul(float(1).sub(on)).div(WALL)); } }, solid = await look(lumps), second = await look({ ...lumps, glass: 'pair', vary: () => vec2(1, 0), other: () => float(1) }), first = await look({ ...lumps, glass: 'pair', vary: () => vec2(1, 1), other: () => float(0) }), gone = U => { U.lens.value = 0.04; }, wide = await look(lumps, gone);
  // (and only the lumps themselves, by a plain coat that knows nothing of `under`)
  const bare = await look({ to: 0, strength: 1 }), bareWide = await look({ to: 0, strength: 1 }, gone);
  // (as a layer: the same glass, spread evenly from the lumps' tops to where they end)
  const layer = await look({ vary: ({ turn, s }) => at({ turn, s }).x.mul((1 + deep * WALL / most) / (most + deep * WALL)) });
  // (pieces of two glasses in one place: all of them the second, which is that glass, they are what they were; all of them the first, which is clear here, there is nothing to see)
  { let same = 0, seen = 0, count = 0; for (let y = 2; y < solid.H; y += 5) for (let x = 2; x < solid.W; x += 5) { const v = solid.at(x, y)[1]; if (v <= 0) continue; count++; same = Math.max(same, Math.abs(second.at(x, y)[1] - v)); if (first.at(x, y)[1] < 0.198) seen++; } assert.ok(count > 100 && same < 1e-4, `pieces of a second glass are ${same} off the same pieces of one`); assert.ok(seen < 0.02 * count, `pieces of clear glass show in ${seen} of ${count} places`); }
  const { THREE } = gpu, o = new THREE.Vector3(...shot.eye), d = new THREE.Vector3(), p = new THREE.Vector3(), off = [0, 0, 0, 0, 0], worst = [0, 0, 0, 0, 0]; let n = 0, m = 0, colour = 0;
  for (let y = 2; y < solid.H; y += 5) for (let x = 2; x < solid.W; x += 5) {
    d.set((x + 0.5) / solid.W * 2 - 1, 1 - (y + 0.5) / solid.H * 2, 0.5).unproject(solid.cam).sub(o).normalize(); const b = o.dot(d), q = b * b - o.lengthSq() + R * R; if (q < 0) continue; const reach = Math.sqrt(b * b - o.lengthSq() + (big + most) ** 2), dt = 2e-5; let inside = 0, front = 0, back = 0, stands = 0, evened = 0, top = -1;
    for (let t = -b - reach; t < -b + reach; t += dt) { p.copy(o).addScaledVector(d, t); const r = p.length(); if (r < R - WALL / 2 || r > big + most) continue; const s = R * Math.acos(-p.y / r), h = high(Math.atan2(p.z, p.x), s), w = 0.5 - (r - R) / WALL, far = t > -b; top = Math.max(top, p.y); if ((r < big || r - big < h) && w < h * deep / most) { inside += dt; if (!far) front += dt; } if (far && r < big && w < k * deep / most + k / WALL) back += dt; if (r >= big && r - big < h) stands += dt; if (r >= big && r - big < (far ? k : h)) evened += dt; }
    if (top > R * -Math.cos(FAR - 0.2)) continue; n++; colour += inside; const crosses = o.lengthSq() - b * b < (R - WALL / 2 - 0.002) ** 2; m += crosses;   // (a ray that grazes the wall and never comes into the hollow has not gone wide by its far end)
    [[solid, inside], [layer, inside], [wide, front + back], [bare, 2 * stands], [bareWide, 2 * evened]].forEach(([c, mm], i) => { if ((i === 2 || i === 4) && !crosses) return; const e = Math.abs(c.at(x, y)[1] - 0.2 * Math.exp(-A * mm)) / 0.2; off[i] += e; worst[i] = Math.max(worst[i], e); });
  }
  if (process.env.SHOW) console.log({ n, m, colour: colour / n * 1e3, off: off.map((v, i) => v / (i === 2 || i === 4 ? m : n)), worst });
  assert.ok(n > 500 && colour / n > 1.5e-3); assert.ok(off[0] / n < 0.01 && worst[0] < 0.2, `${off[0] / n} of the light off, ${worst[0]} at the worst`); assert.ok(off[1] > 8 * off[0], `as a layer ${off[1] / n}`); assert.ok(m > 500 && off[2] / m < 0.01 && worst[2] < 0.2, `gone wide, ${off[2] / m} of the light off, ${worst[2]} at the worst`);
  assert.ok(off[3] / n < 0.01 && worst[3] < 0.2, `with a plain coat ${off[3] / n} of the light off, ${worst[3]} at the worst`); assert.ok(off[4] / m < 0.01 && worst[4] < 0.2, `with a plain coat, gone wide, ${off[4] / m} of the light off, ${worst[4]} at the worst`);
});
