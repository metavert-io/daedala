// Bake the four first scenes for the page: cook them with Daedala and write web/public/data/ in the formats the page reads.
//
//   node bake.mjs            (or `daedala bake` in this folder; the console runs it on first view)
//
// For each scene it cooks the scene file itself (so its checks run, and their results go into meta.json for the page's
// code panel), then a bake graph built from the same stage functions (the cache makes that second cook free) that writes:
//   hello/ground.glb, rocks.glb, vine.glb, pond.glb   the export op: glTF with colours (Cd) per point
//   city/block.glb                                     the export op, with each point's material id (_MAT), building (_BLD) and pane (_WID)
//   impostor/tower.json, .color.png, .normal.png, .extra.png   writeImpostor (daedala/nodes/impostor's loadImpostorAtlas)
//   vat/banner.json, .bin and vat/debris.json, .bin             writeVat (daedala/nodes/vat's loadVat)
//   meta.json                                          bytes for the loading bar, each scene's files, numbers and checks
import { mkdirSync, rmSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { graph, cook, loadGraph, closeGpu, recordOutput, writeImpostor, writeVat } from 'daedala';
import { buildGround, buildRocks, buildVine, buildPond, POND, RIPPLE } from './scenes/hello.ts';
import { buildBlock } from './scenes/city-block.ts';
import { buildImpostor } from './scenes/impostor.ts';
import { buildBanner, buildDebris } from './scenes/vat.ts';

const ROOT = new URL('.', import.meta.url).pathname;
const OUT = join(ROOT, 'web/public/data');
const CACHE = join(ROOT, '.daedala/cache');
const SCENE = join(ROOT, 'scenes/bake.ts');     // names the bake's own graphs for the cache and the log (no such file needed)
const T0 = performance.now(), sec = t => ((performance.now() - t) / 1000).toFixed(1) + ' s';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// Cook a graph built by `build` (which returns { key: node }) with the project's cache; values by those keys.
async function cooked(name, build) {
  let outs = {};
  const G = graph(name, g => { outs = build(g); g.output(...Object.values(outs)); });
  G.file = SCENE;
  const t = performance.now();
  const { values } = await cook(G, { cacheDir: CACHE, log: m => process.env.VERBOSE && console.log(m) });
  console.log(`  cooked ${name} in ${sec(t)}`);
  const v = {}; for (const [k, ref] of Object.entries(outs)) v[k] = values.get(ref.name ?? ref);
  return { G, v, nodes: Object.values(outs).map(r => r.name ?? r) };
}
// A scene file's own graph, cooked for its checks: [{ name, ok, checks: [{ expect, ok }], values }]
async function checksOf(file) {
  const t = performance.now(), scene = await loadGraph(join(ROOT, file));
  const targets = [...scene.nodes.values()].filter(n => n.op === 'assert').map(n => n.name);
  const { asserts } = await cook(scene, { cacheDir: CACHE, keepGoing: true, targets });
  const out = asserts.map(a => ({ name: a.node, ok: a.ok, checks: a.checks, values: a.values ?? {} }));
  const failed = out.filter(a => !a.ok);
  console.log(`  ${file}: ${out.length - failed.length} of ${out.length} checks pass (${sec(t)})`);
  for (const a of failed) console.log(`    FAILED ${a.name}: ${a.checks.filter(c => !c.ok).map(c => c.expect).join('; ')}`);
  return out;
}
// what a file under data/ weighs, and where it is from there
const bytesOf = f => statSync(join(OUT, f)).size;
const meta = { made: 'daedala', scenes: {} }, graphs = [];
const record = (files, G, nodes) => { for (const f of files) recordOutput(join(OUT, f), { graph: G, nodes }); };

console.log('hello bake');

// ---------------------------------------------------------------- hello: the ground, rocks and vine as glTF, the pond's surface
{
  const checks = await checksOf('scenes/hello.ts');
  const files = ['hello/ground.glb', 'hello/rocks.glb', 'hello/vine.glb', 'hello/pond.glb'];
  const at = f => '../web/public/data/' + f;     // export's file is relative to the graph's file (scenes/)
  const { G, v, nodes } = await cooked('bake-hello', g => ({
    ground: g.export('ground_glb', buildGround(g), { file: at(files[0]), attributes: ['Cd'] }),
    rocks: g.export('rocks_glb', buildRocks(g), { file: at(files[1]), attributes: ['Cd', 'copynum'] }),
    vine: g.export('vine_glb', buildVine(g), { file: at(files[2]), attributes: ['Cd'] }),
    pond: g.export('pond_glb', buildPond(g), { file: at(files[3]), attributes: [] }),
  }));
  files.forEach((f, k) => record([f], G, [nodes[k]]));                  // each file from its own export node
  graphs.push(G);
  const pond = v.ground.detail.pond;
  meta.scenes.hello = { files, bytes: files.reduce((s, f) => s + bytesOf(f), 0), checks, pond: { x: POND.x, z: POND.z, radius: POND.radius, level: POND.level, depth: POND.depth, volume: pond.volume }, ripple: RIPPLE, rocks: v.rocks.primCount ? new Set(v.rocks.points.data('copynum')).size : 0, triangles: Object.fromEntries(Object.entries(v).map(([k, g]) => [k, g.detail.export.primitives.reduce((s, p) => s + (p.mode === 'triangles' ? p.count : 0), 0)])) };
  console.log(`  hello: ${files.length} glTF files, ${(meta.scenes.hello.bytes / 1e6).toFixed(2)} MB`);
}

// ---------------------------------------------------------------- city block: the facade op's buildings with material ids
{
  const checks = await checksOf('scenes/city-block.ts');
  const files = ['city/block.glb'];
  const { G, v, nodes } = await cooked('bake-city', g => ({ block: g.export('block_glb', buildBlock(g), { file: '../web/public/data/' + files[0], attributes: ['mat', 'wid', 'bld'] }) }));
  record(files, G, nodes); graphs.push(G);
  const d = v.block.detail.facade;
  meta.scenes.city = { files, bytes: bytesOf(files[0]), checks, buildings: d.buildings, windows: d.windows, shopfronts: d.shopfronts, polygons: d.polygons };
  console.log(`  city: ${d.buildings} buildings, ${d.windows} windows, ${(meta.scenes.city.bytes / 1e6).toFixed(2)} MB`);
}

// ---------------------------------------------------------------- impostor: the tower's atlases
{
  const checks = await checksOf('scenes/impostor.ts');
  const { G, v, nodes } = await cooked('bake-impostor', g => ({ imp: buildImpostor(g) }));
  const w = writeImpostor(v.imp, join(OUT, 'impostor/tower'));
  const files = ['impostor/tower.json', ...Object.values(w.files).map(f => 'impostor/' + f)];
  record(files, G, nodes); graphs.push(G);
  const d = v.imp.detail.impostor;
  meta.scenes.impostor = { files, bytes: files.reduce((s, f) => s + bytesOf(f), 0), checks, frames: d.frames, size: d.size, W: d.W, H: d.H, radius: d.radius, extent: d.extent, triangles: d.triangles };
  console.log(`  impostor: ${d.frames} x ${d.frames} views, ${d.W} x ${d.H} atlases, ${(meta.scenes.impostor.bytes / 1e6).toFixed(2)} MB`);
}

// ---------------------------------------------------------------- vat: the banner and the debris
{
  const checks = await checksOf('scenes/vat.ts');
  const { G, v } = await cooked('bake-vat', g => { const b = buildBanner(g), d = buildDebris(g); return { banner: b.vat, debris: d.vat, broken: d.broken }; });
  writeVat(v.banner, join(OUT, 'vat/banner'));
  writeVat(v.debris, join(OUT, 'vat/debris'));
  const files = ['vat/banner.json', 'vat/banner.bin', 'vat/debris.json', 'vat/debris.bin'];
  record(files.slice(0, 2), G, ['banner_vat']);
  record(files.slice(2), G, ['debris_vat']); graphs.push(G);
  const b = v.banner.detail.vat, d = v.debris.detail.vat;
  meta.scenes.vat = { files, bytes: files.reduce((s, f) => s + bytesOf(f), 0), checks, banner: { frames: b.frames, fps: b.fps, points: b.points, loop: b.loop }, debris: { frames: d.frames, fps: d.fps, pieces: d.pieces, loop: d.loop, broken: v.broken.detail.rigid.broken } };
  console.log(`  vat: banner ${b.points} points x ${b.frames} frames, debris ${d.pieces} pieces x ${d.frames} frames, ${(meta.scenes.vat.bytes / 1e6).toFixed(2)} MB`);
}

// ---------------------------------------------------------------- meta.json
meta.bytes = Object.values(meta.scenes).reduce((s, x) => s + x.bytes, 0);
writeFileSync(join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));
recordOutput(join(OUT, 'meta.json'), graphs, { note: 'bytes, files, numbers and check results of the four scenes' });
const failed = Object.entries(meta.scenes).filter(([, s]) => s.checks.some(c => !c.ok)).map(([k]) => k);
const all = readdirSync(OUT, { recursive: true }).filter(f => statSync(join(OUT, f)).isFile());
console.log(`wrote ${all.length} files, ${(all.reduce((s, f) => s + bytesOf(f), 0) / 1e6).toFixed(1)} MB in ${relative(process.cwd(), OUT) || OUT}, in ${sec(T0)}`);
closeGpu();
if (failed.length) { console.log(`checks failed in: ${failed.join(', ')}`); process.exit(1); }
