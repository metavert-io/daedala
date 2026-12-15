// What the developer tools brought, held: each test here failed before its fix.
//   - A project's page addresses (page.preview, page.url) are part of what is trusted: a pull that points one elsewhere is
//     shown and asked about before a page shot opens it. A project with neither keeps its fingerprint byte for byte.
//   - The MCP server looks a tool and an argument up as its own name only: constructor, toString and __proto__ are none.
//   - load keeps the file's names clipped and counts them, so a small file that places one long-named mesh many times
//     cannot make its result's detail large; emptiesOf has no prototype for a name to reach.
//   - The machine finds a pivot as its own entry, builds each input's names once and counts that; its bodies are bounded.
//   - A page's dist or entry never names a dot folder, node_modules, .git or .daedala, by its text or through a link, so
//     neither the console's page address nor a shot serves one (the fingerprint can leave dist and entry out).
//   - load's parts filter reads a name clipped, so a long name placed many times costs nothing to pass over.
//   - A shot's errors, hints and details never name the served address, its port or its secret, whichever engine or path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, Geometry } from '../../src/index.js';
import { fingerprint, projectTrust, trustReview, reviewLines } from '../../src/project/trust.js';
import { validateManifest } from '../../src/project/manifest.js';
import { pageShot, findChrome } from '../../src/project/pageshot.js';
import { call } from '../../src/cli/mcp.js';
import { emptiesOf } from '../../src/geo/pieces.js';
import { GLTF_LIMITS } from '../../src/ops/load.js';
import { MACHINE_LIMITS } from '../../src/solvers/machine-limits.js';
import { rejectsWith, tempDir, trusted, workInTemp } from './helpers.js';

workInTemp();

// ------------------------------------------------------------------ the page's addresses are trusted
const manifest = (dir, m) => writeFileSync(join(dir, 'daedala.json'), JSON.stringify(m));

test('page.preview and page.url are part of what is trusted: a pull that adds one is shown and asked about', async () => {
  for (const key of ['preview', 'url']) {
    const dir = tempDir();
    manifest(dir, { name: 'pages', page: { dev: 'http://127.0.0.1:5173/' } });
    trusted(dir);
    assert.equal(projectTrust(dir).trusted, true);
    // (a pull points the page somewhere else)
    manifest(dir, { name: 'pages', page: { dev: 'http://127.0.0.1:5173/', [key]: 'https://elsewhere.example/' } });
    const t = projectTrust(dir);
    assert.equal(t.trusted, false, `a new page.${key} is a change`);
    assert.equal(t.state, 'changed');
    assert.ok(reviewLines(trustReview(dir)).join('\n').includes('https://elsewhere.example/'), 'the review shows the address');
    // nothing is fetched or opened until the person trusts it again
    await rejectsWith('project_changed', () => pageShot(dir, {}));
  }
});

test('a project with neither page.preview nor page.url keeps its fingerprint byte for byte; dist and entry are not in it', () => {
  const dir = tempDir();
  const page = { build: 'npx vite build web', dist: 'web/dist', entry: 'index.html', run: 'npx vite web', dev: 'http://127.0.0.1:4440/' };
  manifest(dir, { name: 'kept', scenes: ['scenes/*.ts'], bakes: [{ name: 'data', run: 'node bake.mjs' }], page });
  // (the items the fingerprint had before page.preview and page.url joined it, in their order, and their hash)
  const before = [['bake', 'bake data', 'node bake.mjs'], ['page', 'page.build', page.build], ['page', 'page.run', page.run], ['page', 'page.dev', page.dev], ['scenes', 'scenes', 'scenes/*.ts']];
  assert.equal(fingerprint(dir).hash, createHash('sha256').update(JSON.stringify(before)).digest('hex'));
  // dist and entry choose which of the project's own files are served: they change no fingerprint
  manifest(dir, { name: 'kept', scenes: ['scenes/*.ts'], bakes: [{ name: 'data', run: 'node bake.mjs' }], page: { ...page, dist: 'site/out', entry: 'start.html' } });
  assert.equal(fingerprint(dir).hash, createHash('sha256').update(JSON.stringify(before)).digest('hex'));
});

// ------------------------------------------------------------------ MCP: own names only
function scene() {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'));
  manifest(dir, { name: 'mcp', scenes: ['scenes/*.ts'] });
  writeFileSync(join(dir, 'scenes', 's.ts'), "import { graph } from 'daedala'; export default graph('s', g => { g.box('b', {}); });\n");
  return trusted(dir);
}

test('MCP: a tool named constructor or toString is no tool, and an inherited name is no argument', async () => {
  const dir = scene(), ctx = { root: dir, cwd: dir }, who = { source: 'mcp' };
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    for (const args of [{}, { a: 1 }]) {
      const r = await call(name, args, who, ctx);
      assert.equal(r.code, 2, `${name}: ${JSON.stringify(r.result)}`);
      assert.equal(r.result.error.code, 'unknown_tool', `${name}: ${JSON.stringify(r.result.error)}`);
    }
  }
  const scenePath = join(dir, 'scenes', 's.ts');
  // (arguments as a client sends them: parsed JSON, where __proto__ is a key of its own)
  for (const extra of ['{"__proto__": {"x": 1}}', '{"toString": ["arbitrary", 123]}', '{"constructor": 5}', '{"hasOwnProperty": "x"}']) {
    const a = { scene: scenePath, node: 'b', ...JSON.parse(extra) };
    for (const tool of ['daedala_render', 'daedala_inspect', 'daedala_test', 'daedala_catalog']) {
      const r = await call(tool, tool === 'daedala_catalog' ? JSON.parse(extra) : tool === 'daedala_test' ? { scene: scenePath, ...JSON.parse(extra) } : a, who, ctx);
      assert.equal(r.code, 2, `${tool} ${extra}: ${JSON.stringify(r.result).slice(0, 200)}`);
      assert.equal(r.result.error.code, 'usage', `${tool} ${extra}`);
      assert.match(r.result.error.message, /There is no argument/);
    }
  }
  // a required argument is the call's own: one only inherited is missing
  const proto = Object.create({ scene: scenePath, node: 'b' });
  const r = await call('daedala_inspect', proto, who, ctx);
  assert.equal(r.result.error.code, 'usage');
  assert.match(r.result.error.message, /is needed/);
});

// ------------------------------------------------------------------ load: the file's names, clipped and counted
// a .gltf whose node tree places one mesh node `leaves` times through a chain of nodes each naming the next twice (a DAG)
function dagGltf(file, { levels, name, meshName, emptyName, extras }) {
  const pos = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const nodes = Array.from({ length: levels }, (_, i) => ({ children: [i + 1, i + 1] }));
  nodes.push({ name, mesh: 0 });
  if (emptyName !== undefined) { nodes[0].children.push(nodes.length); nodes.push({ name: emptyName, translation: [9, 0, 0], ...(extras ? { extras } : {}) }); }
  writeFileSync(file, JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes,
    meshes: [{ name: meshName, primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: pos.length, uri: `data:application/octet-stream;base64,${pos.toString('base64')}` }],
    bufferViews: [{ buffer: 0, byteLength: pos.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
  }));
}

test('load: a long node name placed many times is clipped, and the names a result keeps are counted against its limits', async () => {
  const dir = tempDir(), file = join(dir, 'dag.gltf');
  dagGltf(file, { levels: 12, name: 'x'.repeat(100000), meshName: 'm' });   // 4,096 placements of one 100,000-character name
  const { values } = await cook(graph('t', g => { g.load('dag', { file }); }), { cacheDir: tempDir() });
  const parts = values.get('dag').detail.load.parts;
  assert.equal(parts.length, 4096);
  assert.ok(parts.every(p => p.name.length === GLTF_LIMITS.name), `each part's name clipped to ${GLTF_LIMITS.name}: ${parts[0].name.length}`);
  // the parts' names are counted with the result's other strings: past the cook's limit, over_limit before the result is made
  const e = await rejectsWith('over_limit', () => cook(graph('t2', g => { g.load('dag', { file }); }), { cacheDir: tempDir(), force: true, limits: { chars: 100000 } }));
  assert.match(e.message, /parts' names/);
  // a name that is not a string is no name: the mesh's, else mesh <n>; and the parts filter reads only strings
  const f2 = join(dir, 'numbers.gltf');
  dagGltf(f2, { levels: 1, name: 12345, meshName: { not: 'a name' } });
  const { values: v2 } = await cook(graph('t3', g => { g.load('a', { file: f2 }); }), { cacheDir: tempDir() });
  const a = v2.get('a');
  assert.deepEqual([...new Set(a.detail.load.parts.map(p => p.name))], ['mesh 0']);
  await rejectsWith('empty_file', () => cook(graph('t4', g => { g.load('b', { file: f2, parts: 'x' }); }), { cacheDir: tempDir() }));
  // an empty's name is clipped and its extras counted too
  const f3 = join(dir, 'empty.gltf');
  dagGltf(f3, { levels: 1, name: 'mesh', meshName: 'm', emptyName: 'p'.repeat(5000), extras: { note: 'n'.repeat(5000) } });
  const { values: v3 } = await cook(graph('t5', g => { g.load('c', { file: f3 }); }), { cacheDir: tempDir() });
  assert.equal(v3.get('c').detail.load.empties[0].name.length, GLTF_LIMITS.name);
  await rejectsWith('over_limit', () => cook(graph('t6', g => { g.load('c', { file: f3 }); }), { cacheDir: tempDir(), force: true, limits: { chars: 3000 } }));
});

// ------------------------------------------------------------------ empties by name, and the machine's pivots
test('emptiesOf: a glTF name is only ever its own entry (no prototype for __proto__ to set, none to inherit)', () => {
  const g = Geometry.fromPositions(new Float32Array([0, 0, 0]));
  g.detail.load = { empties: [
    { name: '__proto__', position: [1, 2, 3], quat: [0, 0, 0, 1], scale: [1, 1, 1], extras: { position: [99, 0, 0], quat: [0, 0, 0, 1] } },
    { name: 'pivot', position: [4, 5, 6], quat: [0, 0, 0, 1], scale: [1, 1, 1] },
    { name: 'pivot', position: [7, 7, 7], quat: [0, 0, 0, 1], scale: [1, 1, 1] },
  ] };
  const E = emptiesOf(g);
  assert.equal(Object.getPrototypeOf(E), null);
  assert.ok(Object.hasOwn(E, '__proto__'), 'an empty named __proto__ is an entry');
  assert.deepEqual(E.__proto__.position, [1, 2, 3]);
  assert.equal(E.extras, undefined, "the __proto__ empty's extras are not reachable as another name");
  assert.equal(E.toString, undefined);
  assert.deepEqual(E.pivot.position, [4, 5, 6], 'the first of two with one name');
});

test('machine: a pivot is an own entry of its input\'s empties (toString, extras and __proto__ are no pivots); bodies are bounded', async () => {
  const dir = tempDir(), file = join(dir, 'm.gltf');
  dagGltf(file, { levels: 1, name: 'mesh', meshName: 'm', emptyName: '__proto__', extras: { position: [99, 0, 0], quat: [0, 0, 0, 1] } });
  const none = g => g.points('none', { positions: [] });
  for (const pivot of ['toString', 'constructor', 'extras', 'hasOwnProperty']) {
    const e = await rejectsWith('bad_machine', () => cook(graph(`p_${pivot}`, g => { const n = none(g); g.machine('run', [n, n, g.load('model', { file })], { seconds: 0.05, collideAsDrawn: true, bodies: [{ name: 'b', drawFrom: { input: 2, pivot } }] }); }), { cacheDir: tempDir() }));
    assert.match(e.message, /has no empty named/, pivot);
  }
  // an empty really named __proto__ is a pivot like any other (where the file puts it, not where its extras say)
  const { values } = await cook(graph('proto', g => { const n = none(g); g.machine('run', [n, n, g.load('model', { file })], { seconds: 0.05, collideAsDrawn: true, bodies: [{ name: 'b', kind: 'fixed', drawFrom: { input: 2, pivot: '__proto__', collide: 'trimesh' } }] }); }), { cacheDir: tempDir() });
  const run = values.get('run'), i = run.points.data('name').indexOf('b');
  assert.ok(Math.abs(run.P[i * 3] - 9) < 1e-6, `placed at the empty: x ${run.P[i * 3]}`);
  // bodies, whatever they collide as, are bounded when the graph is built
  const lots = Array.from({ length: MACHINE_LIMITS.bodies + 1 }, (_, k) => ({ name: `b${k}`, kind: 'fixed', draw: [{ box: [0.1, 0.1, 0.1], collide: false }] }));
  const e = await rejectsWith('setting_range', () => cook(graph('lots', g => { g.machine('run', [], { seconds: 0.05, collideAsDrawn: false, bodies: lots }); }), { cacheDir: tempDir() }));
  assert.match(e.message, /MACHINE_LIMITS\.bodies/);
});

// ------------------------------------------------------------------ a page's dist never names a hidden folder
test('page.dist and page.entry never name a dot folder, node_modules, .git or .daedala: refused by their text, served nothing through a link', async () => {
  for (const [dist, entry] of [['.git', 'config'], ['.daedala', 'log.jsonl'], ['node_modules/x', 'index.html'], ['web/NODE_MODULES/x', 'index.html'], ['web/.cache', 'index.html'], ['web/dist', '.env'], ['web/dist', 'a/.git/config']]) {
    assert.match(validateManifest({ name: 'p', page: { dist, entry } }).map(p => p.message).join('; '), /never served from a dot folder or file, node_modules/, `${dist} ${entry}`);
  }
  assert.deepEqual(validateManifest({ name: 'p', page: { dist: './web/dist', entry: 'index.html' } }), []);
  // a shot of such a page: the manifest is refused before anything is served
  const dir = tempDir();
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = https://user:secret@example.com/x.git\n');
  manifest(dir, { name: 'git', page: { dist: '.git', entry: 'config' } });
  trusted(dir);
  await rejectsWith('bad_manifest', () => pageShot(dir, {}));
  // a dist whose text is plain but which is a link into the project's .git (or node_modules): nothing of it is served
  for (const target of ['.git', 'node_modules/pkg']) {
    const p = tempDir();
    mkdirSync(join(p, target), { recursive: true });
    writeFileSync(join(p, target, 'index.html'), '<p>not a page</p>');
    mkdirSync(join(p, 'web'));
    symlinkSync(join(p, target), join(p, 'web', 'dist'));
    manifest(p, { name: 'linked', page: { dist: 'web/dist' } });
    trusted(p);
    await rejectsWith('page_not_built', () => pageShot(p, {}));
  }
});

// ------------------------------------------------------------------ load's parts filter reads clipped names
test('load: a parts filter that matches nothing passes over a long name placed many times quickly', { timeout: 60000 }, async () => {
  const dir = tempDir(), file = join(dir, 'long.gltf');
  dagGltf(file, { levels: 12, name: 'A'.repeat(4000000), meshName: 'm' });   // 4,096 visits of one 4,000,000-character name
  const t0 = performance.now();
  await rejectsWith('empty_file', () => cook(graph('lp', g => { g.load('x', { file, parts: 'arm' }); }), { cacheDir: tempDir() }));
  const ms = performance.now() - t0;
  assert.ok(ms < 10000, `it read each name once, clipped: ${ms.toFixed(0)} ms`);
  // matching is on the clipped name (its first GLTF_LIMITS.name characters)
  const f2 = join(dir, 'tail.gltf');
  dagGltf(f2, { levels: 1, name: `${'A'.repeat(GLTF_LIMITS.name)}arm`, meshName: 'm' });
  await rejectsWith('empty_file', () => cook(graph('lp2', g => { g.load('y', { file: f2, parts: 'arm' }); }), { cacheDir: tempDir() }));
});

// ------------------------------------------------------------------ a shot's errors never name the served address
// The ports the shot's servers listen on (it serves the built page on one of the system's choosing)
const ports = [];
{ const listen = http.Server.prototype.listen; http.Server.prototype.listen = function (...a) { this.once('listening', () => { const ad = this.address(); if (ad && typeof ad === 'object') ports.push(ad.port); }); return listen.apply(this, a); }; }
// nothing in an error, its hint or its details names the served address: 127.0.0.1 or localhost with a port, the port,
// the secret in its path (when known), in plain or URL-encoded form
function assertMasked(e, { port, token } = {}) {
  const text = JSON.stringify({ message: e.message, hint: e.hint, details: e.details });
  for (const bad of ['127.0.0.1:', 'localhost:', '127.0.0.1%3A', 'localhost%3A', ...(port ? [`:${port}`, `%3A${port}`, String(port)] : []), ...(token ? [token] : [])]) assert.ok(!text.includes(bad), `the error names ${bad}: ${text.slice(0, 400)}`);
}
const site = html => { const d = tempDir(); mkdirSync(join(d, 'web', 'dist'), { recursive: true }); manifest(d, { name: 'site', page: { dist: 'web/dist' } }); writeFileSync(join(d, 'web', 'dist', 'index.html'), html); return trusted(d); };

test('shot with Playwright: a navigation error that names the served address is told without it', async () => {
  // (a Playwright whose navigation fails as Playwright's does, naming the address in its first line and its call log)
  let seen = null;
  const page = { on() {}, async goto(url) { seen = new URL(url); throw new Error(`page.goto: net::ERR_ABORTED at ${url}\nCall log:\n  - navigating to "${url}", waiting until "load"`); }, async evaluate() { return { state: 'none' }; }, async screenshot() { return Buffer.alloc(0); } };
  const fake = { chromium: { async launch() { return { async newContext() { return { async newPage() { return page; } }; }, async close() {} }; } } };
  const e = await rejectsWith('page_failed', () => pageShot(site('<p>x</p>'), { playwright: fake, size: '64x64' }));
  assert.ok(seen, 'the page was opened at the served address');
  assert.match(e.message, /ERR_ABORTED/);
  assertMasked(e, { port: seen.port, token: seen.pathname.split('/')[1] });
});

// a stand-in for Chrome on the DevTools pipe (fd 3 in, fd 4 out): it answers until asked to open a page, then either says
// on stderr where it was (every form of the address) and exits, or refuses the navigation naming it
function fakeChrome(mode) {
  const dir = tempDir(), file = join(dir, 'fake-chrome');
  writeFileSync(file, `#!${process.execPath}
const net = require('node:net');
const inp = new net.Socket({ fd: 3, readable: true, writable: false }), out = new net.Socket({ fd: 4, readable: false, writable: true });
const say = m => out.write(JSON.stringify(m) + '\\0');
let buf = '';
inp.on('data', d => {
  buf += d;
  let at;
  while ((at = buf.indexOf('\\0')) >= 0) {
    const m = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1);
    if (m.method === 'Page.navigate') {
      const u = m.params.url, local = u.replace('127.0.0.1', 'localhost');
      if (${JSON.stringify(mode)} === 'exit') { process.stderr.write('[ERROR] could not load ' + u + ' (' + encodeURIComponent(u) + ', ' + local + ')\\n'); process.exit(3); }
      say({ id: m.id, error: { code: -32000, message: 'Cannot navigate to ' + u + ' or ' + encodeURIComponent(local) } });
      continue;
    }
    say({ id: m.id, result: m.method === 'Target.createTarget' ? { targetId: 't' } : m.method === 'Target.attachToTarget' ? { sessionId: 's' } : {} });
  }
});
`);
  chmodSync(file, 0o755);
  return file;
}

test('shot with Chrome: what the browser says on its way out, or in refusing, is told without the served address', async () => {
  const prev = process.env.CHROME_PATH;
  try {
    for (const mode of ['exit', 'refuse']) {
      process.env.CHROME_PATH = fakeChrome(mode);
      const before = ports.length;
      const e = await rejectsWith('shot_failed', () => pageShot(site('<p>x</p>'), { playwright: false, size: '64x64', timeout: 10000 }));
      const port = ports[ports.length - 1];
      assert.ok(ports.length > before && port, 'the page was served');
      assert.match(`${e.message} ${e.hint ?? ''}`, mode === 'exit' ? /could not load/ : /Cannot navigate/);
      assertMasked(e, { port });
    }
  } finally { if (prev === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = prev; }
});

// the real browsers, on pages that stop or leave their own navigation: whatever they say, never the served address
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const playwright = await (async () => { for (const from of [join(ROOT, 'package.json'), join(ROOT, 'console', 'package.json')]) { try { return await import(createRequire(from).resolve('playwright-core')); } catch { /* not here */ } } return null; })();
const engines = [...(findChrome() ? [['chrome', false]] : []), ...(playwright ? [['playwright', playwright]] : [])];
for (const [name, pw] of engines) {
  test(`shot with ${name}: pages that stop, leave or download their own navigation are told without the served address`, async () => {
    const pages = [
      ['<!doctype html><script>window.stop()</script><p>x</p>', null],
      ['<!doctype html><script>location.replace("about:blank")</script>', null],
      ['<!doctype html><script>fetch("data/missing.json"); location.href = "nowhere.bin"</script>', null],
    ];
    for (const [html] of pages) {
      const before = ports.length;
      let out;
      try { out = await pageShot(site(html), { playwright: pw, size: '64x64', timeout: 3000 }); } catch (e) { out = e; }
      const port = ports.length > before ? ports[ports.length - 1] : null;
      assertMasked(out instanceof Error ? out : { message: '', hint: '', details: out }, { port });
    }
    // an entry the browser downloads rather than opens
    const d = tempDir();
    mkdirSync(join(d, 'web', 'dist'), { recursive: true });
    manifest(d, { name: 'download', page: { dist: 'web/dist', entry: 'page.bin' } });
    writeFileSync(join(d, 'web', 'dist', 'page.bin'), 'bytes');
    trusted(d);
    const before = ports.length;
    // (it fails at once as a download, page_failed; on a machine slow enough, not_ready first: either is told without the
    // served address)
    let e = null;
    try { await pageShot(d, { playwright: pw, size: '64x64', timeout: 20000 }); } catch (err) { e = err; }
    assert.ok(e && ['page_failed', 'not_ready'].includes(e.code), `the download fails: ${e?.code}`);
    assertMasked(e, { port: ports.length > before ? ports[ports.length - 1] : null });
  });
}
