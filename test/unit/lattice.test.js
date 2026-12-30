// Lattice panels (daedala/solvers/lattice), each check with an answer known beforehand.
// - the patterns: rays through a panel, straight on and aslant, meet wood where the same pattern drawn as plain line segments says there is wood, and nowhere else. The segments come from the corners,
//   middles and sides of each triangle or square, and share nothing with the shader's own way of finding the nearest slip.
// - the solids: an icosahedron's twenty panels lie at its known distance and angle; a star's sixty meet edge to edge; a lamp in a closed cube of bare grid lights as much of its walls as is open.
// - the folding: flat on the table when open, shut to the icosahedron, and at no moment do two panels stand in each other.
// - round work: a drum is where its girth says, its pattern as high as it has climbed, and it meets itself where it closes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { PATTERNS, latticeSize, foldingLantern, icosahedronPanels, cubePanels, starPanels, screenPanels, roundPanels, placeLattice, packLattice, latticeWGSL } from '../../src/solvers/lattice.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const S3 = Math.sqrt(3), dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0), sub = (a, b) => a.map((x, i) => x - b[i]), add = (a, b) => a.map((x, i) => x + b[i]), mul = (a, s) => a.map(x => x * s), len = a => Math.hypot(...a), unit = a => mul(a, 1 / len(a)), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
let seed = 7; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };

// rays [ox, oy, oz, tmax, dx, dy, dz, 0] against things -> [t, panel, part, blocked, nx, ny, nz, across]
async function trace(things, rays, size) {
  const d = gpu.device, pack = packLattice(things, { size }), n = rays.length / 8, make = (data, usage) => { const b = d.createBuffer({ size: data.byteLength, usage: usage | 8 }); d.queue.writeBuffer(b, 0, data); return b; };
  const module = d.createShaderModule({ code: `${latticeWGSL()}
@group(0) @binding(3) var<storage, read> rays: array<vec4f>; @group(0) @binding(4) var<storage, read_write> found: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= arrayLength(&rays) / 2u) { return; } let o = rays[2u * i]; let r = rays[2u * i + 1u]; let h = lattice_nearest(o.xyz, r.xyz, o.w); let b = lattice_blocks(o.xyz, r.xyz, o.w); found[2u * i] = vec4f(h.t, f32(h.panel), f32(h.part), select(0., 1., b)); found[2u * i + 1u] = vec4f(h.n, h.across); }` });
  const bad = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error'); assert.deepEqual(bad.map(m => `${m.lineNum}: ${m.message}`), []);
  const pipeline = d.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } }), out = d.createBuffer({ size: n * 32, usage: 128 | 4 }), read = d.createBuffer({ size: n * 32, usage: 1 | 8 }), buffers = [make(pack.uniforms, 64), make(pack.panels, 64), make(pack.girth, 64), make(rays, 128), out];
  const e = d.createCommandEncoder(), c = e.beginComputePass(); c.setPipeline(pipeline); c.setBindGroup(0, d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) })); c.dispatchWorkgroups(Math.ceil(n / 64)); c.end(); e.copyBufferToBuffer(out, 0, read, 0, n * 32); d.queue.submit([e.finish()]);
  await read.mapAsync(1); const a = new Float32Array(read.getMappedRange()).slice(); [...buffers, read].forEach(b => b.destroy()); return i => ({ t: a[8 * i], panel: a[8 * i + 1], part: a[8 * i + 2], blocked: a[8 * i + 3] === 1, n: [a[8 * i + 4], a[8 * i + 5], a[8 * i + 6]], across: a[8 * i + 7] });
}

// the pattern as sticks: [ax, ay, bx, by, half its width, half its depth], over a panel w by h, its first crossing at the lower left corner
function sticks(pattern, w, h, size) {
  const out = [], W = size.strip / 2, L = size.leaf / 2, Z = size.depth / 2, z = size.leafDepth / 2, put = (a, b, half, deep) => out.push([...a, ...b, half, deep]), mid = (...p) => [0, 1].map(k => p.reduce((s, q) => s + q[k], 0) / p.length), toward = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  if (pattern === 'squarehemp') { const S = size.side * S3 / 2 * 4 / 3; for (let i = -1; i * S < w + S; i++) for (let j = -1; j * S < h + S; j++) { const p = (x, y) => [(i + x) * S, (j + y) * S], odd = ((i + j) % 2 + 2) % 2, r = 1 - Math.SQRT1_2; put(p(0, 0), p(1, 0), W, Z); put(p(0, 0), p(0, 1), W, Z);
      const f = odd ? (x, y) => p(1 - x, y) : p; put(f(0, 0), f(1, 1), L, Z); for (const [c, corners] of [[f(1 - r, r), [[0, 0], [1, 0], [1, 1]]], [f(r, 1 - r), [[0, 0], [0, 1], [1, 1]]]]) for (const q of corners) put(c, f(...q), L, Z); } return out; }
  const A = size.side, H = A * S3 / 2, P = (i, j) => [i * H, j * A + (((i % 2) + 2) % 2) * A / 2], n = Math.ceil(w / H) + 1, m = Math.ceil(h / A) + 1;
  for (let i = -1; i < n; i++) for (let j = -2; j < m; j++) { const odd = ((i % 2) + 2) % 2, a = P(i, j), b = P(i, j + 1), c = P(i + 1, odd ? j + 1 : j), e = P(i + 1, odd ? j + 2 : j + 1); put(a, b, W, Z); put(a, c, W, Z); put(b, c, W, Z);
    for (const T of [[a, b, c], [b, c, e]]) { const g = mid(...T); T.forEach((v, k) => { const p = T[(k + 1) % 3], q = T[(k + 2) % 3]; if (pattern === 'hemp') put(v, g, L, z); if (pattern === 'stones') put(g, mid(p, q), L, z);
      if (pattern === 'sesame') put(toward(p, v, 0.19), toward(q, v, 0.19), L * 0.8, z); if (pattern === 'cherry') { put(toward(p, v, 0.735), toward(q, v, 0.735), L * 1.7, z); put(g, toward(mid(p, q), v, 0.735), L, z); } }); } }
  return out;
}
const off = (x, y, s) => { const [ax, ay, bx, by] = s, ux = bx - ax, uy = by - ay, l = Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy))); return Math.hypot(x - ax - l * ux, y - ay - l * uy); };

for (const pattern of PATTERNS) gpuTest(`${pattern}: rays meet wood where the pattern drawn as plain sticks has it, straight on and aslant`, async () => {
  const size = latticeSize({ round: 1e-6 }), half = [0.12, 0.11], T = { panels: [{ c: [0, 0, 0], n: [0, 0, 1], x: [1, 0, 0], kind: 1, half, pattern: PATTERNS.indexOf(pattern), spread: 1, scale: 1, mitre: [0, 0, 0, 0] }], ball: [0, 0, 0, 0.3] }, wood = sticks(pattern, 2 * half[0], 2 * half[1], size), N = 6000, rays = new Float32Array(N * 8), want = [];
  // each ray is walked in steps of 20 micrometres through the sticks' own depth; one that passes an edge by less than that is no test of either
  for (let i = 0; i < N; i++) { const at = [(rnd() - 0.5) * 0.18, (rnd() - 0.5) * 0.16], lean = i % 2 ? [(rnd() - 0.5) * 1.2, (rnd() - 0.5) * 1.2] : [0, 0], d = unit([...lean, -1]), o = add([...at, 0], mul(d, -0.05)); rays.set([...o, 1, ...d, 0], i * 8);
    let first = null, least = 1; const z0 = size.depth / 2, near = wood.filter(s => off(at[0] + half[0], at[1] + half[1], s) < 0.012); for (let z = z0; z >= -z0; z -= 2e-5) { const x = at[0] - lean[0] * z + half[0], y = at[1] - lean[1] * z + half[1]; for (const s of near) { if (Math.abs(z) > s[5]) continue; const e = off(x, y, s) - s[4]; least = Math.min(least, e); if (e < 0) { first = z; break; } } if (first !== null) break; } want.push({ first, least, d }); }
  const got = await trace([T], rays, size); let wrong = 0, sure = 0, hits = 0; const deep = [];
  want.forEach(({ first, least, d }, i) => { const g = got(i); assert.equal(g.panel >= 0, g.blocked, 'the shadow ray and the seeing ray agree'); if (first === null && least < 4e-5) return; sure++; if (first !== null) hits++; if ((first !== null) !== (g.panel >= 0)) { wrong++; return; } if (first !== null) deep.push(Math.abs(0.05 + first / d[2] - g.t)); });
  deep.sort((a, b) => a - b); if (process.env.SHOW) console.log(pattern, { sure, hits, wrong, depth95: deep[Math.floor(deep.length * 0.95)] });
  assert.ok(sure > N * 0.95 && hits > N * 0.1 && hits < N * 0.9, 'enough rays of either kind'); assert.ok(wrong <= sure * 0.003, `${wrong} of ${sure} rays differ`); assert.ok(deep[Math.floor(deep.length * 0.95)] < 1e-4, 'they meet it at the same depth');
});

test('an icosahedron: twenty panels at its known distance, neighbours at 138.19 degrees; a star: sixty, each edge shared by two', () => {
  const size = latticeSize(), edge = 4 * size.side, I = icosahedronPanels({ size }); assert.equal(I.panels.length, 20); for (const p of I.panels) assert.ok(Math.abs(len(p.c) - edge * (3 + Math.sqrt(5)) / (4 * S3)) < 1e-9 && Math.abs(dot(p.n, p.x)) < 1e-9);
  const near = Math.max(...I.panels.slice(1).map(p => dot(p.n, I.panels[0].n))); assert.ok(Math.abs(180 - Math.acos(near) * 180 / Math.PI - 138.1897) < 1e-3);
  const S = starPanels({ size }), count = new Map(), corner = (p, k) => add(p.c, add(mul(p.x, edge / S3 * Math.cos(k * 2 * Math.PI / 3)), mul(cross(p.n, p.x), edge / S3 * Math.sin(k * 2 * Math.PI / 3)))), name = p => p.map(x => Math.round(x * 1e6) + 0).join(); assert.equal(S.panels.length, 60);
  for (const p of S.panels) for (let k = 0; k < 3; k++) { const e = [corner(p, k), corner(p, (k + 1) % 3)].map(name).sort().join(' '); count.set(e, (count.get(e) ?? 0) + 1); } assert.equal(count.size, 90); assert.ok([...count.values()].every(n => n === 2));
});

test('a lantern unfolds flat, shuts to the icosahedron, and no panel stands in another on the way', () => {
  const size = latticeSize({ clearance: 1e-4 }), L = foldingLantern({ size }), flat = L.pose(() => 0), shut = L.pose(() => 1); assert.deepEqual([...L.layer].sort().join(''), '01112222223333334445'.split('').sort().join('')); for (const p of flat) assert.ok(Math.abs(p.c[1] - L.half) < 1e-9 && p.n[1] < -1 + 1e-9);
  const I = icosahedronPanels({ size }); shut.forEach((p, j) => assert.ok(len(sub(sub(p.c, L.middle), I.panels[j].c)) < 1e-9));
  const deepest = ease => { const { pose } = foldingLantern({ size, ease: Math.max(ease, 1e-9) });
  // each panel as the solid it is: eight planes (faces, mitres, eased corners). Two are apart if some direction keeps them apart
  const M = [[-1, 0], [0.5, S3 / 2], [0.5, -S3 / 2]], R = L.face, h = L.half, k = R / L.inradius, planes = [[0, 0, 1, h], [0, 0, -1, h], ...M.map(m => [...m, -k, R - size.clearance]), ...M.map(m => [-m[0], -m[1], -2 * k - ease / (2 * h), 2 * R - 0.0006 - ease / 2])], corners = [];
  const det = (a, b, c) => dot(a, cross(b, c)); for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) for (let c = b + 1; c < 8; c++) { const [A, B, C] = [a, b, c].map(i => planes[i].slice(0, 3)), D = det(A, B, C); if (Math.abs(D) < 1e-9) continue; const p = mul(add(add(mul(cross(B, C), planes[a][3]), mul(cross(C, A), planes[b][3])), mul(cross(A, B), planes[c][3])), 1 / D); if (planes.every(q => dot(q.slice(0, 3), p) <= q[3] + 1e-9)) corners.push(p); }
  assert.ok(corners.length >= 6); const dirs = planes.map(q => unit(q.slice(0, 3))), edges = []; for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) { const e = cross(dirs[a], dirs[b]); if (len(e) > 1e-6) edges.push(unit(e)); }
  const world = p => { const y = cross(p.n, p.x), v = q => add(add(mul(p.x, q[0]), mul(y, q[1])), mul(p.n, q[2])); return { c: p.c, P: corners.map(q => add(p.c, v(q))), N: dirs.map(v), E: edges.map(v) }; };
  const overlap = (a, b) => { let least = Infinity; const along = n => { let a1 = -Infinity, b0 = Infinity; for (const p of a.P) a1 = Math.max(a1, dot(p, n)); for (const p of b.P) b0 = Math.min(b0, dot(p, n)); least = Math.min(least, a1 - b0); return least <= 0; }; for (const n of a.N) if (along(n)) return 0; for (const n of b.N) if (along(mul(n, -1))) return 0; for (const e of a.E) for (const f of b.E) { const n = cross(e, f); if (len(n) < 1e-6) continue; const u = unit(n); if (along(u) || along(mul(u, -1))) return 0; } return least; };
  // all hinges close together, but the lid, which waits for the ring under it
  let worst = 0; for (let s = 0; s <= 40; s++) { const u = s / 40, B = pose(j => Math.min(1, Math.max(0, L.layer[j] === 5 ? 3 * u - 2 : 1.5 * u))).map(world); for (let i = 0; i < 20; i++) for (let j = i + 1; j < 20; j++) if (len(sub(B[i].c, B[j].c)) < 2.4 * R) worst = Math.max(worst, overlap(B[i], B[j])); } return worst; };
  const eased = deepest(0.005), sharp = deepest(0); if (process.env.SHOW) console.log('deepest overlap (mm): corners eased', eased * 1000, 'left sharp', sharp * 1000);
  assert.ok(eased < 1e-4, `two panels stand ${(eased * 1000).toFixed(2)} mm in each other`); assert.ok(sharp > 3e-4, 'and with their inner corners left sharp they do: the check can tell');
});

gpuTest('a lamp in a shut cube of bare grid: as much light gets out as its openings leave, and none through its edges', async () => {
  const size = latticeSize({ round: 1e-6 }), C = cubePanels({ size, pattern: 'grid' }), a = C.panels[0].half[0], N = 40000, rays = new Float32Array(N * 8), way = []; for (let i = 0; i < N; i++) { const u = 2 * rnd() - 1, f = 2 * Math.PI * rnd(), r = Math.sqrt(1 - u * u), d = [r * Math.cos(f), u, r * Math.sin(f)]; way.push(d); rays.set([0, 0, 0, 5, ...d, 0], i * 8); }
  const got = await trace([C], rays, size); let edge = 0, passed = 0, out = 0; way.forEach((d, i) => { const m = Math.max(...d.map(Math.abs)), q = d.map(x => Math.abs(x) / m * a).sort((x, y) => x - y); if (q[1] > a - size.frame * 0.9) { edge++; if (got(i).panel < 0) passed++; } else if (got(i).panel < 0) out++; });
  if (process.env.SHOW) console.log({ edge, passed, open: out / (N - edge) }); assert.ok(edge > 1000 && passed === 0, `${passed} rays slipped out between two panels`);
  // seen from the middle, a strip of depth d hides more than its width; looked at straight on, the bare grid is open by (1 - w / (H/3)... )^2 of each triangle
  const H = size.side * S3 / 2, straight = (1 - 1.5 * size.strip / H) ** 2; assert.ok(out / (N - edge) < straight && out / (N - edge) > straight * 0.6, `${out / (N - edge)} against ${straight} straight on`);
});

gpuTest('a drum is where its girth says and as high as its pattern has climbed; it meets itself where it closes', async () => {
  const size = latticeSize({ round: 1e-6 }), around = 22, D = roundPanels({ size, around, rows: 8, pattern: 'grid' }), r = around * size.side * S3 / 2 / (2 * Math.PI); assert.ok(Math.abs(D.height - 8 * size.side) < 1e-6 && Math.abs(D.wide - r) < 1e-9);
  // from the axis straight at the strips that run up it: they stand every 1/around of a turn, also where the turn begins and ends
  const at = [], N = around * 4, rays = new Float32Array(N * 8); for (let i = 0; i < N; i++) { const f = i / N * 2 * Math.PI, y = 0.5 * size.side / 2 + 3 * size.side; at.push(i % 4 === 0); rays.set([0, y, 0, 1, Math.cos(f), 0, -Math.sin(f), 0], i * 8); }
  const got = await trace([D], rays, size); at.forEach((strip, i) => { if (strip) { assert.ok(got(i).panel === 0 && Math.abs(got(i).t - (r - size.depth / 2)) < 2e-5, `strip ${i / 4}: ${got(i).t}`); assert.equal(got(i).part, 0); } }); assert.ok(at.some((s, i) => !s && got(i).panel < 0), 'and there are openings between');
});

test('settings it does not have, and those that cannot be, stop the run', () => {
  assert.throws(() => latticeSize({ width: 1 }), /latticeSize has no option 'width'/); assert.throws(() => latticeSize({ strip: 0.02 }), /leaves no openings/); assert.throws(() => cubePanels({ pattern: 'oak' }), /no pattern 'oak'/); assert.throws(() => roundPanels({ around: 21 }), /even number/); assert.throws(() => roundPanels({ pattern: 'squarehemp' }), /no round form/); assert.throws(() => screenPanels({ fold: 0 }), /fold must be/);
  assert.throws(() => packLattice([starPanels(), starPanels()]), /120 panels, and room for 64/); assert.throws(() => packLattice([roundPanels(), roundPanels({ around: 20 }), roundPanels({ around: 24 })]), /more than 2 round forms/); assert.throws(() => latticeWGSL({ group: -1 }), /whole number/); assert.throws(() => foldingLantern({ cells: 0 }), /whole number/); assert.throws(() => packLattice([cubePanels()], { mostPanels: 1e9 }), /mostPanels must be a whole number from 1 to 800/);
  const T = placeLattice(cubePanels(), { to: [0, 1, 0], scale: 0.5 }); assert.ok(Math.abs(T.panels[0].scale - 0.5) < 1e-12 && Math.abs(T.ball[1] - 1) < 1e-12);
});
