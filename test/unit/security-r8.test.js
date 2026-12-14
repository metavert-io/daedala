// Security round 8: what an op reads or writes by a path its scene names, and what a cook, a cache file and a setting may
// make it hold. Each test here failed before its fix.
//
//   - export and load stay inside the scene's project (and, through MCP, inside the server's root): an absolute path, a
//     .. that climbs out, a link to a folder outside, a link at the file's own name, and an agent's `set` routed into the
//     path by a param are all refused before a byte is read or written; inside the project they work as before.
//   - the writers a program calls itself (writeImage, writeVat, writeImpostor) stay inside an MCP root when called in one.
//   - a disk cache file is checked by its size and header before its body is read, and held to the cook's limits before
//     it is kept in memory.
//   - loops a setting could make endless are bounded: deterministic L-system rules, a maple lobe of no length, glacier
//     erosion with no step, ecoscatter's lattice, and the nested settings and durations that drove them (conifer
//     overrides, traffic, fire and snow durations, bake's occlusion rays, particle bursts, crag's levels of detail).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, clearMemo, writeImage } from '../../src/index.js';
import { call } from '../../src/cli/mcp.js';
import { withRunContext } from '../../src/project/context.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));

// a project with a scene file (the graph is built here; its file names the project it belongs to)
function project() {
  const proj = tempDir();
  writeFileSync(join(proj, 'daedala.json'), JSON.stringify({ name: 'p', scenes: ['scenes/*.mjs'] }));
  mkdirSync(join(proj, 'scenes'));
  return proj;
}
let n = 0;
const cookIn = (proj, build) => { const G = graph(`t${++n}`, build); G.file = join(proj, 'scenes', 's.mjs'); return cook(G, { cacheDir: join(proj, '.daedala', 'cache') }); };
const exportTo = (proj, file) => cookIn(proj, g => { g.export('e', g.box(`b${++n}`, { size: [1, 1, 1] }), { file }); });
const loadFrom = (proj, file) => cookIn(proj, g => { g.load(`m${++n}`, { file }); });
// a small model to load, written by export inside a project of its own
async function model(dir, name = 'm.glb') {
  const p = project();
  await exportTo(p, join(p, name));
  const bytes = readFileSync(join(p, name));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
  return join(dir, name);
}

test('export writes nothing outside its project: an absolute path, .., a linked folder, a link at its name', async () => {
  const proj = project(), away = tempDir();
  await rejectsWith('outside_project', () => exportTo(proj, join(away, 'abs.glb')));
  await rejectsWith('outside_project', () => exportTo(proj, '../../escape.glb'));
  await rejectsWith('outside_project', () => exportTo(proj, '../../' + away.split('/').pop() + '/dots.glb'));
  // a folder in the project that is a link out of it
  symlinkSync(away, join(proj, 'linked'));
  await rejectsWith('outside_project', () => exportTo(proj, '../linked/x.glb'));
  await rejectsWith('outside_project', () => exportTo(proj, '../linked/deep/x.glb'));
  // a link at the file's own name, to a file outside
  writeFileSync(join(away, 'victim.glb'), 'keep');
  mkdirSync(join(proj, 'out'));
  symlinkSync(join(away, 'victim.glb'), join(proj, 'out', 'v.glb'));
  await rejectsWith('outside_project', () => exportTo(proj, '../out/v.glb'));
  assert.equal(readFileSync(join(away, 'victim.glb'), 'utf8'), 'keep', 'the file the link led to is untouched');
  assert.deepEqual(readdirSync(away), ['victim.glb'], 'nothing was written outside');
  assert.equal(existsSync(join(proj, '..', 'escape.glb')), false);
});

test('export inside its project works as before: relative and absolute paths, a folder linked inside it; a plain file each time', async () => {
  const proj = project();
  const r = await exportTo(proj, '../out/a.glb');   // from scenes/: the project's out/
  assert.ok(lstatSync(join(proj, 'out', 'a.glb')).isFile());
  assert.equal(r.values.get('e').detail.export.file, '../out/a.glb');
  await exportTo(proj, join(proj, 'out', 'b.glb'));
  assert.ok(lstatSync(join(proj, 'out', 'b.glb')).isFile());
  mkdirSync(join(proj, 'real'));
  symlinkSync(join(proj, 'real'), join(proj, 'alias'));
  await exportTo(proj, '../alias/c.glb');
  assert.ok(lstatSync(join(proj, 'real', 'c.glb')).isFile(), 'written where the link inside the project leads');
  assert.equal(readFileSync(join(proj, 'real', 'c.glb')).readUInt32LE(0), 0x46546c67, 'a .glb');
});

test('load reads nothing outside its project: an absolute path, .., a linked folder, a link at its name; inside it, links within it are read', async () => {
  const proj = project(), away = tempDir();
  const outside = await model(away);
  await rejectsWith('outside_project', () => loadFrom(proj, outside));
  await rejectsWith('outside_project', () => loadFrom(proj, `../../${away.split('/').pop()}/m.glb`));
  symlinkSync(away, join(proj, 'linked'));
  await rejectsWith('outside_project', () => loadFrom(proj, '../linked/m.glb'));
  mkdirSync(join(proj, 'models'));
  symlinkSync(outside, join(proj, 'models', 'link.glb'));
  await rejectsWith('outside_project', () => loadFrom(proj, '../models/link.glb'));
  // inside the project: a file, and a link to a file inside it
  const inside = await model(join(proj, 'models'), 'in.glb');
  symlinkSync(inside, join(proj, 'models', 'alias.glb'));
  for (const f of ['../models/in.glb', inside, '../models/alias.glb']) {
    const { values } = await loadFrom(proj, f);
    assert.equal([...values.values()][0].primCount, 12, f);
  }
});

test('the cache key of a load refuses a path outside the project without reading it', async () => {
  const proj = project(), away = tempDir();
  const outside = await model(away);
  const { registry } = await import('../../src/ops/index.js');
  const key = registry.get('load').keyExtra({ file: outside }, { file: join(proj, 'scenes', 's.mjs') });
  assert.match(key, /^refused:outside_project:/);
});

// an MCP fixture: a trusted project as the server's root, a scene whose paths come from params, and a folder outside
function mcpFixture() {
  const base = tempDir(), root = join(base, 'proj'), away = join(base, 'away');
  mkdirSync(join(root, 'scenes'), { recursive: true }); mkdirSync(away);
  writeFileSync(join(root, 'daedala.json'), JSON.stringify({ name: 'proj', scenes: ['scenes/*.mjs'] }));
  writeFileSync(join(root, 'scenes', 'out.mjs'), `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('out', g => { const file = g.param('out', { type: 'string', default: '../out/a.glb' }); g.export('e', g.box('b', { size: [1, 1, 1] }), { file }); });\n`);
  writeFileSync(join(root, 'scenes', 'in.mjs'), `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('in', g => { const file = g.param('model', { type: 'string', default: '../out/a.glb' }); g.load('m', { file }); });\n`);
  trusted(root);
  return { base, root, away, ctx: { root, cwd: root } };
}
const run = (a, ctx) => call('daedala_run', a, { source: 'mcp' }, ctx);

test("through MCP an agent's set cannot point export or load outside the root: absolute, .., or a link inside the root", async () => {
  const { root, away, ctx } = mcpFixture();
  // inside the root it works as before
  const ok = await run({ action: 'cook', scene: join(root, 'scenes', 'out.mjs') }, ctx);
  assert.equal(ok.code, 0, JSON.stringify(ok.result.error));
  assert.ok(lstatSync(join(root, 'out', 'a.glb')).isFile());
  const back = await run({ action: 'cook', scene: join(root, 'scenes', 'in.mjs') }, ctx);
  assert.equal(back.code, 0, JSON.stringify(back.result.error));
  // an agent's set, routed into the path by the scene's param
  writeFileSync(join(away, 'victim.glb'), 'keep');
  symlinkSync(away, join(root, 'linked'));
  for (const out of [join(away, 'x.glb'), '../../away/x.glb', '../linked/x.glb', join(away, 'victim.glb')]) {
    const r = await run({ action: 'cook', scene: join(root, 'scenes', 'out.mjs'), set: { out } }, ctx);
    assert.equal(r.result.error?.code, 'outside_root', `export to ${out}: ${JSON.stringify(r.result)}`);
  }
  assert.equal(existsSync(join(away, 'x.glb')), false, 'nothing written outside the root');
  assert.equal(readFileSync(join(away, 'victim.glb'), 'utf8'), 'keep');
  // and a model outside is not read
  const outside = await model(join(away, 'models'));
  for (const model of [outside, '../../away/models/m.glb', '../linked/models/m.glb']) {
    const r = await run({ action: 'cook', scene: join(root, 'scenes', 'in.mjs'), set: { model } }, ctx);
    assert.equal(r.result.error?.code, 'outside_root', `load from ${model}: ${JSON.stringify(r.result)}`);
  }
});

test('writeImage (and writeVat and writeImpostor, through the same check) stays inside the MCP root when called in one; outside one, the path is the program\'s', async () => {
  const box = tempDir(), away = tempDir();
  const { values } = await cook(graph('img', g => { g.heightfield('hf', { size: [2, 2], dx: 1, layers: { height: 'x' } }); }), { cacheDir: tempDir() });
  const hf = values.get('hf');
  await rejectsWith('outside_root', () => withRunContext({ source: 'mcp', box }, () => writeImage(hf, { r: 'height' }, join(away, 'x.png'))));
  assert.equal(existsSync(join(away, 'x.png')), false);
  withRunContext({ source: 'mcp', box }, () => writeImage(hf, { r: 'height' }, join(box, 'in', 'x.png')));
  assert.ok(lstatSync(join(box, 'in', 'x.png')).isFile());
  // a program of its own writes where it says, a link at the name replaced rather than written through
  writeFileSync(join(away, 'victim.png'), 'keep');
  symlinkSync(join(away, 'victim.png'), join(box, 'v.png'));
  writeImage(hf, { r: 'height' }, join(box, 'v.png'));
  assert.equal(readFileSync(join(away, 'victim.png'), 'utf8'), 'keep');
  assert.ok(lstatSync(join(box, 'v.png')).isFile());
  writeImage(hf, { r: 'height' }, join(away, 'mine.png'));
  assert.ok(existsSync(join(away, 'mine.png')));
});

// ------------------------------------------------------------------ the disk cache: a file's size and header before its body
// (in a child, whose peak memory says whether the body was read: the files are sparse, so they take no disk)
const cacheChild = body => spawnSync(process.execPath, ['--input-type=module', '-e', `import { graph, cook, clearMemo } from ${JSON.stringify(INDEX)};
import { readdirSync, writeFileSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv[1], cacheDir = join(dir, 'cache');
const G = () => graph('c', g => { g.box('b', { size: [1, 2, 3] }); });
await cook(G(), { cacheDir });
const file = join(cacheDir, readdirSync(cacheDir).find(f => f.endsWith('.dgeo')));
${body}
clearMemo();
const r = await cook(G(), { cacheDir });
console.log(JSON.stringify({ cached: r.nodes[0].cached, prims: r.values.get('b').primCount, peak: process.resourceUsage().maxRSS * 1024 }));`, tempDir()], { encoding: 'utf8', timeout: 120000 });

test('a cache file larger than a cache file may be is not read: the node cooks again', { skip: process.platform === 'win32' }, () => {
  const r = cacheChild(`truncateSync(file, ${1.5 * 2 ** 30});`);
  assert.equal(r.status, 0, r.stderr.slice(-400));
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.cached, false, 'cooked again'); assert.equal(out.prims, 6);
  assert.ok(out.peak < 1e9, `peak memory ${(out.peak / 1e9).toFixed(2)} GB: the file was read`);
});

test("a cache file whose header lists more than the file holds is refused from its header, before its body is read", { skip: process.platform === 'win32' }, () => {
  // a header of an empty geometry whose frames claim 4 GB, in a file of 1.5 GB (under the size cap)
  const r = cacheChild(`const h = JSON.stringify({ points: { count: 0, attribs: [] }, verts: { count: 0, attribs: [] }, prims: { count: 0, attribs: [] }, detail: {},
  primStart: { ctor: 'Uint32Array', offset: 0, length: 1 }, vertPoint: { ctor: 'Uint32Array', offset: 8, length: 0 }, primClosed: { ctor: 'Uint8Array', offset: 8, length: 0 },
  fields: [], frames: { fps: 1, times: { ctor: 'Float32Array', offset: 8, length: 1e9 }, attribs: [] } });
const len = Buffer.alloc(4); len.writeUInt32LE(Buffer.byteLength(h));
writeFileSync(file, Buffer.concat([Buffer.from('DGEO1\\n'), len, Buffer.from(h)]));
truncateSync(file, 1.5 * 2 ** 30);`);
  assert.equal(r.status, 0, r.stderr.slice(-400));
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.cached, false, 'cooked again'); assert.equal(out.prims, 6);
  assert.ok(out.peak < 1e9, `peak memory ${(out.peak / 1e9).toFixed(2)} GB: the file was read`);
});

test("a disk cache hit is held to the cook's limits before it is kept in memory, and from its header before its body is read", { skip: process.platform === 'win32' }, async () => {
  // kept in memory only when it is within the limits: a tighter cook's refusal leaves nothing behind
  const cacheDir = tempDir(), G = () => graph('m', g => { g.box('b', { size: [1, 1, 2] }); });
  await cook(G(), { cacheDir });
  clearMemo();
  await rejectsWith('over_limit', () => cook(G(), { cacheDir, limits: { points: 2 } }));
  assert.equal((await cook(G(), { cacheDir })).nodes[0].cached, 'disk', 'the refused result was not kept in memory');
  // a file whose header says it holds 75 million points (900 MB of them, sparse) is refused from its header
  const r = cacheChild(`const h = JSON.stringify({ points: { count: 75e6, attribs: [{ name: 'P', type: 'f32', size: 3, blob: { ctor: 'Float32Array', offset: 0, length: 225e6 } }] }, verts: { count: 0, attribs: [] }, prims: { count: 0, attribs: [] }, detail: {},
  primStart: { ctor: 'Uint32Array', offset: 900e6, length: 1 }, vertPoint: { ctor: 'Uint32Array', offset: 900e6 + 8, length: 0 }, primClosed: { ctor: 'Uint8Array', offset: 900e6 + 8, length: 0 }, fields: [], frames: null });
const len = Buffer.alloc(4); len.writeUInt32LE(Buffer.byteLength(h));
const head = Buffer.concat([Buffer.from('DGEO1\\n'), len, Buffer.from(h)]), base = head.length + ((8 - (head.length % 8)) % 8);
writeFileSync(file, head); truncateSync(file, base + 900e6 + 16);
clearMemo();
try { await cook(G(), { cacheDir, limits: { points: 1000 } }); console.log(JSON.stringify({ code: 'none' })); } catch (e) { console.log(JSON.stringify({ code: e.code, peak: process.resourceUsage().maxRSS * 1024 })); }
process.exit(0);`);
  assert.equal(r.status, 0, r.stderr.slice(-400));
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.code, 'over_limit');
  assert.ok(out.peak < 5e8, `peak memory ${(out.peak / 1e9).toFixed(2)} GB: the body was read`);
});

// ------------------------------------------------------------------ loops that never ended
// (in a child with a time limit: before the fix each of these ran without end or until memory ran out)
const cookChild = (build, timeout = 60000) => {
  const r = spawnSync(process.execPath, ['--max-old-space-size=1024', '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
try { await cook(graph('loop', ${build}), { cacheDir: process.argv[1] }); console.log('cooked'); } catch (e) { console.log(e.code); }`, tempDir()], { encoding: 'utf8', timeout });
  return r.status === 0 ? r.stdout.trim().split('\n').pop() : `stopped (${r.signal ?? r.status}): ${r.stderr.slice(-200)}`;
};

test('a deterministic L-system rule is held to the length cap like a chosen one', { timeout: 120000 }, () => {
  assert.equal(cookChild("g => { g.lsystem('l', { axiom: 'F', rules: { F: 'FF' }, iterations: 40 }); }"), 'too_big');
});

test('a maple leaf whose lobes fold to nothing (spread 0) is refused instead of drawing rows without end', { timeout: 120000 }, () => {
  assert.equal(cookChild("g => { g.leaf('m', { preset: 'maple', shape: { spread: 0, jitter: 0 } }); }"), 'over_limit');
});

test('glacier erode needs a step of some years; a deep-time run of too many updates is refused', { timeout: 120000 }, () => {
  const bed = "g.heightfield('bed', { size: [400, 400], dx: 20, layers: { height: '2300 + 0.11 * z' } })";
  assert.equal(cookChild(`g => { g.glacier('ice', ${bed}, { ela: 3000, years: 10, erode: { years: 100, every: 0 } }); }`), 'setting_range');
  assert.equal(cookChild(`g => { g.glacier('ice', ${bed}, { ela: 3000, years: 10, erode: { years: 1e9, every: 1 } }); }`), 'setting_range');
});

test('ecoscatter visits no more lattice sites than a field could hold', { timeout: 120000 }, () => {
  assert.equal(cookChild("g => { g.ecoscatter('t', g.heightfield('f', { size: [40, 40], dx: 4, layers: { height: '0', vegetation: '1', biome: '4' } }), { maxDensity: 0.04, spacing: 0.1, area: [0, 0, 1e8, 1e8] }); }"), 'over_limit');
});

test('settings that drove a loop without end are refused when the graph is built: overrides, durations, bursts, rays, levels of detail', async () => {
  const build = f => () => graph('b', f);
  await rejectsWith('setting_value', build(g => { g.conifer('c', [], { overrides: { whorl: 0 } }); }));
  await rejectsWith('setting_value', build(g => { g.conifer('c', [], { overrides: { nonsense: 1 } }); }));
  await rejectsWith('setting_value', build(g => { g.conifer('c', [], { overrides: { perWhorl: [1, 1e9] } }); }));
  const net = g => g.line('l', { points: [[0, 0, 0], [100, 0, 0]] });
  await rejectsWith('setting_range', build(g => { g.traffic('t', net(g), { seconds: 1e16 }); }));
  const hf = g => g.heightfield('h', { size: [10, 10], dx: 1 });
  await rejectsWith('setting_range', build(g => { g.firespread('f', hf(g), { models: ['GR2'], ignitions: [[0, 0]], seconds: 1e18, spotting: true }); }));
  await rejectsWith('setting_range', build(g => { g.snowcover('s', g.box('b', {}), { hours: 1e16 }); }));
  await rejectsWith('setting_range', build(g => { g.rime('r', g.box('b', {}), { hours: 1e16 }); }));
  await rejectsWith('setting_value', build(g => { g.bake('k', g.box('b', {}), { frame: [-1, -1, 1, 1], layers: ['occlusion'], occlusion: { dirs: 1e9 } }); }));
  await rejectsWith('setting_value', build(g => { g.bake('k', g.box('b', {}), { frame: [-1, -1, 1, 1], layers: ['occlusion'], occlusion: { steps: 1e9 } }); }));
  await rejectsWith('setting_type', build(g => { g.particles('p', [], { emitters: [{ at: [0, 0, 0], burst: 1e12 }] }); }));
  await rejectsWith('setting_range', build(g => { g.particles('p', [], { count: 1e9, emitters: [{ at: [0, 0, 0], burst: 10 }] }); }));
  await rejectsWith('setting_value', build(g => { g.leaf('l', { preset: 'maple', shape: { pairs: 1e9 } }); }));
  await rejectsWith('setting_range', build(g => { g.leaf('l', { preset: 'cedar', size: 1e9 }); }));
  // (crag's levels of detail are checked when the graph is built, whatever its inputs)
  await rejectsWith('setting_value', build(g => { const b = g.box('b', {}); g.crag('c', [b, b, b], { lods: [{ dx: 1e-6, reach: 1000 }] }); }));
  // the same values within reach build as before
  graph('ok', g => { g.conifer('c', [], { overrides: { whorl: 0.5, perWhorl: [3, 5], profile: 'cone' } }); g.leaf('l', { preset: 'blossom', size: 2 }); g.bake('k', g.box('b', {}), { frame: [-1, -1, 1, 1], layers: ['occlusion'], occlusion: { radius: 0.6, slab: 1e6, elevations: 64 } }); });
});
