// Bake Liquid Lab's data for the page. The page solves the water live (daedala/solvers/liquid in the browser); what it loads
// is the scene round the water, and a short baked run of three scenes for machines that cannot run the solver live:
//   tank.glb      the tank (floor, walls, glass, frame, gate, nozzles, crates; a glTF node per part, a material per name)
//   block.glb     the dam break's concrete block (box, then bevel)
//   cliff.glb     the sea cliff with its slot (kit rock face, boolean); boulders.glb the stone op's boulders
//   pier.glb      the pier (kit timbers; a node per part)
//   *_sdf.bin     signed-distance volumes the live solver takes as its obstacles: int16, millimetres (block, notch, pile)
//   dam/, notch/, pier/   streamed caches of the liquid op's runs (daedala/cache: cache.json and gzipped chunks; whitewater/
//                 beside each), played by createCachePlayer for the page's "baked" option
//   meta.json     the layout (scenes/lib.ts), the params the runs were made with, every file and its size
//
//   node bake.mjs                 everything (or `daedala bake`)
//   node bake.mjs geometry        only the models and volumes;   node bake.mjs runs   only the baked runs
import { mkdirSync, writeFileSync, existsSync, rmSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook, recordOutput, closeGpu } from 'daedala';
import * as L from './scenes/lib.ts';
import { buildTank, tankDx } from './scenes/tank.ts';
import { buildDam } from './scenes/dam.ts';
import { jetSpeed } from './scenes/jets.ts';
import { buildNotchRock, buildNotch, notchParams } from './scenes/notch.ts';
import { buildPierModel, buildPier, pierParams } from './scenes/pier.ts';

const ROOT = new URL('.', import.meta.url).pathname, DATA = join(ROOT, 'web/public/data'), CACHE = join(ROOT, '.daedala/cache');
const SCENE = join(ROOT, 'scenes/lib.ts');   // the graphs' file: exports and caches are written relative to scenes/
const REL = '../web/public/data';
const T0 = performance.now(), secs = t => ((performance.now() - t) / 1000).toFixed(1) + ' s', log = (...a) => console.log(...a);
const steps = process.argv.slice(2), want = s => !steps.length || steps.includes(s);
mkdirSync(DATA, { recursive: true });

// The baked runs: how long, how often a frame is kept (the player moves each point on by its velocity between frames), and
// what of the water. A cache stores about 8 bytes a particle (positions as three uint16, velocities as three int8, gzipped;
// a particle's order is random, so it hardly compresses), and the live dam break at its 4 cm cell has 150,000: 1.2 MB a
// frame. So the dam break is baked at a 5.5 cm cell (60,000 particles), 15 frames a second, the water within 0.4 m of the top
// of its column (all of it once the column has fallen; for its first few tenths of a second the column's foot is left out);
// at sea, only what stands clear of the sea (20 cm at the notch, 5 cm at the pier: the page draws the sea round it), 10 and 15
// frames a second. About 32 MB in all.
const BAKED = {
  dam: { seconds: 3, fps: 15, dx: 0.055, surface: 0.4 },
  notch: { seconds: 6, fps: 10, surface: 0.4, above: 0.2 },
  pier: { seconds: 10, fps: 15, surface: 0.4, above: 0.05 },
};

// cook a graph whose file is the scenes' (so its cache is the project's), the named nodes as its outputs
async function cooked(name, build, { before } = {}) {
  const outs = [];
  const G = graph(name, g => { const r = build(g); for (const n of Object.values(r)) if (n?.name) outs.push(n); g.output(...outs); });
  G.file = SCENE;
  before?.(G);
  const t = performance.now();
  const { values } = await cook(G, { cacheDir: CACHE, log: m => process.env.VERBOSE && log(m) });
  log(`  cooked ${name} in ${secs(t)}`);
  return { G, values };
}
const params = G => Object.fromEntries([...G.params.entries()].map(([k, p]) => [k, p.value]));
const size = f => { try { const s = statSync(f); if (s.isFile()) return s.size; return readdirSync(f, { recursive: true }).reduce((a, n) => { const st = statSync(join(f, n)); return a + (st.isFile() ? st.size : 0); }, 0); } catch { return 0; } };

// a signed-distance volume as int16 millimetres (clamped at 32 m), with what the page needs to read it
function writeSdf(name, geo, G, node) {
  const f = [...geo.fields.values()].find(x => x.kind === 'volume' && x.layers.has('sdf')), d = f.layer('sdf'), q = new Int16Array(d.length);
  for (let i = 0; i < d.length; i++) q[i] = Math.max(-32767, Math.min(32767, Math.round(d[i] * 1000)));
  const file = join(DATA, `${name}_sdf.bin`);
  writeFileSync(file, q);
  recordOutput(file, { graph: G, node });
  return { file: `${name}_sdf.bin`, dims: f.dims, origin: f.origin, dx: f.dx, scale: 0.001, format: 'int16' };
}

const meta = existsSync(join(DATA, 'meta.json')) ? JSON.parse((await import('node:fs')).readFileSync(join(DATA, 'meta.json'), 'utf8')) : {};
meta.made = 'Daedala (examples/liquid-lab/bake.mjs)';
meta.layout = { tank: L.TANK, dam: L.DAM, jets: L.JETS, float: L.FLOAT, notch: L.NOTCH, pier: L.PIER };

// ---------------------------------------------------------------- the models and the solver's volumes
if (want('geometry')) {
  log('geometry');
  const { G, values: V } = await cooked('bake-geometry', g => {
    const t = buildTank(g), n = buildNotchRock(g), p = buildPierModel(g);
    return {
      tankGlb: g.export('tank_glb', t.parts, { file: `${REL}/tank.glb`, parts: 'part', material: 'mat', attributes: [] }),
      blockGlb: g.export('block_glb', t.block, { file: `${REL}/block.glb`, attributes: [] }),
      cliffGlb: g.export('cliff_glb', n.cliff, { file: `${REL}/cliff.glb`, attributes: [] }),
      bouldersGlb: g.export('boulders_glb', n.boulders, { file: `${REL}/boulders.glb`, attributes: ['edge', 'own'] }),
      pierGlb: g.export('pier_glb', p.pier, { file: `${REL}/pier.glb`, parts: 'part', material: 'mat', attributes: [] }),
      blockSdf: t.blockSdf, notchSdf: n.sdf, pileSdf: p.sdf,
    };
  });
  meta.sdf = { block: writeSdf('block', V.get('block_sdf'), G, 'block_sdf'), notch: writeSdf('notch', V.get('notch_sdf'), G, 'notch_sdf'), pile: writeSdf('pile', V.get('pile_sdf'), G, 'pile_sdf') };
  meta.params = { ...(meta.params ?? {}), ...params(G) };
  for (const f of ['tank', 'block', 'cliff', 'boulders', 'pier']) log(`  ${f}.glb ${(size(join(DATA, `${f}.glb`)) / 1e6).toFixed(2)} MB`);
}

// ---------------------------------------------------------------- the baked runs
if (want('runs')) {
  log('runs');
  const dirOf = k => `${REL}/${k}`;
  const { G, values: V } = await cooked('bake-runs', g => {
    const { dam } = buildDam(g, { ...BAKED.dam, dir: dirOf('dam') });
    const { notch } = buildNotch(g, { ...BAKED.notch, dir: dirOf('notch') });
    const { run } = buildPier(g, { ...BAKED.pier, dir: dirOf('pier') });
    // (the params the page's live runs start from: the same as the baked runs')
    tankDx(g); jetSpeed(g); notchParams(g); pierParams(g);
    return { dam, notch, run };
  }, {
    // a run already cooked writes no files: when its cache folder is gone, drop its entry so it cooks (and writes) again
    before: G => { const keys = G.keys(); for (const [node, k] of [['dam_baked', 'dam'], ['notch_baked', 'notch'], ['pier_baked', 'pier']]) if (!existsSync(join(DATA, k, 'cache.json'))) rmSync(join(CACHE, `${keys.get(node)}.dgeo`), { force: true }); },
  });
  meta.params = { ...(meta.params ?? {}), ...params(G) };
  meta.baked = {};
  for (const [node, k] of [['dam_baked', 'dam'], ['notch_baked', 'notch'], ['pier_baked', 'pier']]) {
    const d = V.get(node).detail.liquid, sea = d.sea ?? null;
    meta.baked[k] = { dir: k, seconds: BAKED[k].seconds, fps: BAKED[k].fps, frames: d.cache?.frames ?? null, bytes: size(join(DATA, k)), particles: d.particles, ...(sea ? { time0: sea.time0, Hs: sea.Hs } : {}) };
    log(`  ${k}: ${meta.baked[k].frames} frames, ${(meta.baked[k].bytes / 1e6).toFixed(1)} MB`);
  }
}

// ---------------------------------------------------------------- meta.json: the files, their sizes, what each scene loads first
const has = f => existsSync(join(DATA, f));
meta.files = Object.fromEntries(readdirSync(DATA).filter(f => /\.(glb|bin)$/.test(f)).map(f => [f, size(join(DATA, f))]));
const first = { dam: ['tank.glb', 'block.glb', 'block_sdf.bin'], jet: ['tank.glb'], float: ['tank.glb'], notch: ['cliff.glb', 'boulders.glb', 'notch_sdf.bin'], pier: ['pier.glb', 'pile_sdf.bin'] };
meta.load = Object.fromEntries(Object.entries(first).map(([s, fs]) => [s, { files: fs.filter(has), bytes: fs.filter(has).reduce((a, f) => a + size(join(DATA, f)), 0) }]));
meta.bytes = meta.load.dam.bytes;
writeFileSync(join(DATA, 'meta.json'), JSON.stringify(meta, null, 1));
recordOutput(join(DATA, 'meta.json'), [], { note: 'layout, params, files' });
log(`data: ${(size(DATA) / 1e6).toFixed(1)} MB in web/public/data; ${secs(T0)} in all`);
await closeGpu();
process.exit(0);
