// Small projects for the console's end-to-end tests and screenshots, in a throwaway DAEDALA_HOME: made with `daedala init`
// (so trusted), given a param, a bake and a known failure (trusted again after what they run changed), and cooked once;
// and one from elsewhere (echo), registered without trust.
//   node e2e/fixture.mjs <dir>     prints { home, projects: [dirs] }
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const DAEDALA = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');

const ALPHA = `// Rolling ground with rocks scattered over it; the rocks' size is a param.
import { graph } from 'daedala';

export default graph('start', g => {
  const radius = g.param('rock_radius', { type: 'number', default: 0.2, min: 0.05, max: 0.5, step: 0.05, doc: 'How big the rocks are, in metres' });
  const ground = g.heightfield('ground', { size: [20, 20], dx: 0.1, layers: { height: '0.8 * exp(-(x * x + z * z) / 30) - 0.2', water: 'max(0 - height, 0)' } });
  const hills = g.fieldnoise('hills', ground, { amplitude: 0.3, size: 4, seed: 1 });
  const spots = g.scatter('spots', g.grid('area', { size: [16, 16], rows: 20, cols: 20 }), { count: 30, seed: 2 });
  const rocks = g.copytopoints('rocks', [g.sphere('rock', { radius, rows: 8, cols: 12 }), spots], { align: 'none' });
  g.assert('a_hill', hills, { expect: 'fields.terrain.layers.height.max > 0.4', values: ['fields.terrain.layers.height.max'] });
  g.assert('rocks_are_closed', rocks, { expect: ['mesh.openEdges == 0', 'points > 1000'], values: ['prims'] });
});
`;
const BETA = `// A lumpy stone, smoothed; how rough it is is a param.
import { graph } from 'daedala';

export default graph('stone', g => {
  const rough = g.param('roughness', { type: 'enum', options: ['smooth', 'rough'], default: 'rough', doc: 'How weathered the stone looks' });
  const ball = g.sphere('ball', { radius: 1, rows: 48, cols: 64 });
  const lumpy = g.noise('lumpy', ball, { direction: 'normal', amplitude: rough === 'rough' ? 0.35 : 0.15, frequency: 1.2, seed: 7 });
  const stone = g.smooth('stone', lumpy, { iterations: 6, strength: 0.5 });
  g.assert('stone_is_closed', stone, { expect: 'mesh.openEdges == 0', values: ['points'] });
  g.assert('stone_is_tiny', stone, { expect: 'bbox.size[0] < 0.5', known: '2026-12-12: the stone is meant to be a boulder; nobody has fixed this check yet', values: ['bbox.size[0]'] });
});
`;
const BAKE = `// Writes the stone's size for a page, and records which node it came from.
import { writeFileSync, mkdirSync } from 'node:fs';
import { cook, loadGraph, stats, recordOutput } from 'daedala';
const g = await loadGraph('scenes/stone.ts');
const r = await cook(g, { targets: ['stone'] });
mkdirSync('out', { recursive: true });
writeFileSync('out/stone.json', JSON.stringify(stats(r.values.get('stone')).bbox));
recordOutput('out/stone.json', { graph: g, nodes: ['stone'] });
`;

// a helper module a scene imports: no default export, so it is not a scene (a shared hull shape, say)
const HELPER = `// Shapes the stone scene shares. Not a scene: it has no default export.
export const roughness = kind => (kind === 'rough' ? 0.35 : 0.15);
`;
// 300 small nodes in six groups that share a name prefix: a big graph, cheap to cook
const BIG = `import { graph } from 'daedala';
export default graph('town', g => {
  for (const part of ['road', 'house', 'tree', 'lamp', 'wall', 'well']) {
    let prev = g.grid(part + '_base', { size: [4, 4], rows: 2, cols: 2 });
    for (let i = 1; i < 50; i++) prev = g.transform(part + '_' + i, prev, { translate: [0.01, 0, 0] });
  }
});
`;
// a project with a page, registered as one of Daedala's examples: its bake writes web/public/data, its build (plain
// node, no bundler) copies web/ into web/dist with a hashed script; never baked or built here, so opening it does both
const DELTA_BUILD = `import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
rmSync('web/dist', { recursive: true, force: true });
mkdirSync('web/dist/assets', { recursive: true });
if (existsSync('web/public')) cpSync('web/public', 'web/dist', { recursive: true });
writeFileSync('web/dist/assets/app-5f3a9c1d.js', readFileSync('web/src/app.js', 'utf8'));
writeFileSync('web/dist/index.html', readFileSync('web/index.html', 'utf8').replace('%APP%', './assets/app-5f3a9c1d.js'));
console.log('built web/dist');
`;
const DELTA_BAKE = `import { mkdirSync, writeFileSync } from 'node:fs';
mkdirSync('web/public/data', { recursive: true });
writeFileSync('web/public/data/values.json', JSON.stringify({ label: 'ramp', count: 1024 }));
writeFileSync('web/public/data/ramp.bin', Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256)));
`;
const DELTA_HTML = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Delta page</title><style>body{background:#10151a;color:#e8ecef;font:18px system-ui;margin:0;display:grid;place-items:center;min-height:100vh}</style><main><h1>Delta page</h1><p id="out">loading</p></main><script type="module" src="%APP%"></script></html>';
const DELTA_APP = "const v = await (await fetch('./data/values.json')).json();\ndocument.getElementById('out').textContent = `${v.label}: ${v.count} values`;\n";

// a 1280 x 720 PNG: a quiet gradient (a thumbnail the project provides)
function png(w, h) {
  const table = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  const crc = buf => { let x = 0xffffffff; for (const b of buf) x = table[(x ^ b) & 0xff] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 30 + (x * 60) / w; raw[o + 1] = 50 + (y * 90) / h; raw[o + 2] = 45 + (x * 40) / w; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function makeFixture(dir) {
  rmSync(resolve(dir), { recursive: true, force: true });
  mkdirSync(resolve(dir), { recursive: true });
  // the real path: cwd-based paths are real, and a project reached through a symlink (/var -> /private/var) is
  // otherwise registered twice
  const root = realpathSync(resolve(dir));
  const home = join(root, 'home');
  const env = { ...process.env, DAEDALA_HOME: home, DAEDALA_SOURCE: 'cli' };
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'DAEDALA_AGENT', 'DAEDALA_RUN']) delete env[k];
  const d = (...args) => execFileSync(process.execPath, [BIN, ...args], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const alpha = join(root, 'alpha'), beta = join(root, 'beta');
  d('init', alpha, '--json');
  writeFileSync(join(alpha, 'scenes', 'start.ts'), ALPHA);
  d('init', beta, '--json');
  writeFileSync(join(beta, 'scenes', 'stone.ts'), BETA);
  rmSync(join(beta, 'scenes', 'start.ts'));
  writeFileSync(join(beta, 'bake.mjs'), BAKE);
  writeFileSync(join(beta, 'scenes', 'a-helper.ts'), HELPER);
  const gamma = join(root, 'gamma');
  d('init', gamma, '--json');
  writeFileSync(join(gamma, 'scenes', 'start.ts'), BIG);
  const m = JSON.parse(readFileSync(join(beta, 'daedala.json'), 'utf8'));
  Object.assign(m, { title: 'Beta stone', description: 'A weathered stone, for the console\'s tests.', bakes: [{ name: 'bake', run: 'node bake.mjs', outputs: ['out/*.json'], doc: 'The stone\'s size, for a page.' }], outputs: ['out/**'] });
  writeFileSync(join(beta, 'daedala.json'), JSON.stringify(m, null, 2) + '\n');
  // a bake added: what beta runs changed since init trusted it, and its author trusts it again
  d('project', 'trust', beta, '--yes', '--json');
  // as `npm install` would: the file: dependency daedala init wrote, linked
  for (const p of [alpha, beta, gamma]) { mkdirSync(join(p, 'node_modules'), { recursive: true }); symlinkSync(DAEDALA, join(p, 'node_modules', 'daedala')); }
  const ma = JSON.parse(readFileSync(join(alpha, 'daedala.json'), 'utf8'));
  Object.assign(ma, { title: 'Alpha hills', description: 'Hills and scattered rocks, for the console\'s tests.' });
  ma.thumbnail = { src: 'thumbnail.png', alt: 'Green hills with grey rocks' };
  writeFileSync(join(alpha, 'daedala.json'), JSON.stringify(ma, null, 2) + '\n');
  writeFileSync(join(alpha, 'thumbnail.png'), png(1280, 720));
  const mg = JSON.parse(readFileSync(join(gamma, 'daedala.json'), 'utf8'));
  Object.assign(mg, { title: 'Gamma town', description: 'A big graph: 300 nodes in six groups.' });
  writeFileSync(join(gamma, 'daedala.json'), JSON.stringify(mg, null, 2) + '\n');
  // alpha is a git repository with a worktree on another branch (made by hand: what git writes, without git)
  const wt = join(root, 'alpha-feature'), wg = join(alpha, '.git', 'worktrees', 'alpha-feature');
  mkdirSync(wg, { recursive: true });
  writeFileSync(join(alpha, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  cpSync(alpha, wt, { recursive: true, filter: f => !f.includes(`${sep}.git`) && !f.includes(`${sep}node_modules`) && !f.includes(`${sep}.daedala`) });
  writeFileSync(join(wt, '.git'), `gitdir: ${wg}\n`);
  writeFileSync(join(wg, 'gitdir'), `${join(wt, '.git')}\n`);
  writeFileSync(join(wg, 'commondir'), '../..\n');
  writeFileSync(join(wg, 'HEAD'), 'ref: refs/heads/feature\n');
  // delta: a page project, one of the examples
  const delta = join(root, 'delta');
  d('init', delta, '--json');
  for (const [f, text] of [['build.mjs', DELTA_BUILD], ['bake.mjs', DELTA_BAKE], ['web/index.html', DELTA_HTML], ['web/src/app.js', DELTA_APP]]) { mkdirSync(join(delta, f, '..'), { recursive: true }); writeFileSync(join(delta, f), text); }
  const md = JSON.parse(readFileSync(join(delta, 'daedala.json'), 'utf8'));
  Object.assign(md, { title: 'Delta page', description: 'A page with baked data, for the console\'s tests.', bakes: [{ name: 'bake', run: 'node bake.mjs', outputs: ['web/public/data/**'] }], outputs: ['web/public/data/**'], page: { build: 'node build.mjs', dist: 'web/dist', entry: 'index.html' } });
  writeFileSync(join(delta, 'daedala.json'), JSON.stringify(md, null, 2) + '\n');
  d('project', 'trust', delta, '--yes', '--json');
  mkdirSync(join(delta, 'node_modules'), { recursive: true }); symlinkSync(DAEDALA, join(delta, 'node_modules', 'daedala'));
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { addProject } from ${JSON.stringify(join(DAEDALA, 'src', 'project', 'registry.js'))}; addProject(${JSON.stringify(delta)}, { via: 'example', kind: 'example' });`], { env });
  // echo: a project from elsewhere (not made here): registered without trust, so nothing of it runs until trusted
  const echo = join(root, 'echo');
  for (const [f, text] of [['scenes/start.ts', ALPHA.replace("graph('start'", "graph('echo'")], ['bake.mjs', "console.log('echo baked');\n"], ['daedala.json', JSON.stringify({ name: 'echo', title: 'Echo from elsewhere', description: 'A project someone else made.', bakes: [{ name: 'bake', run: 'node bake.mjs' }] }, null, 2) + '\n'], ['package.json', JSON.stringify({ name: 'echo', private: true, type: 'module' }) + '\n']]) { mkdirSync(join(echo, f, '..'), { recursive: true }); writeFileSync(join(echo, f), text); }
  mkdirSync(join(echo, 'node_modules'), { recursive: true }); symlinkSync(DAEDALA, join(echo, 'node_modules', 'daedala'));
  d('project', 'add', '--no-trust', echo, '--json');
  // cooked once (registers both), tested, and beta baked
  d('cook', join(alpha, 'scenes', 'start.ts'), '--json');
  d('test', join(beta, 'scenes', 'stone.ts'), '--json');
  d('cook', join(gamma, 'scenes', 'start.ts'), '--json');
  try { d('bake', '--project', beta, '--json'); } catch { /* the bake's failure shows in the console */ }
  return { root, home, projects: [alpha, beta, gamma, delta, echo], worktree: wt };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(makeFixture(process.argv[2] ?? '/tmp/daedala-console-fixture')));
}
