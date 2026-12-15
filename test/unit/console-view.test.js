// Project pages: the manifest's page block (build, dist, entry), whether a build is out of date, `daedala build-page` and
// `daedala view`, and the console's page address: its own origin, a session per page (from a one-time ticket), files with
// MIME types, validators, ranges and caching, declared outputs in the page's public folder, no building on a GET, only
// trusted projects, and an API that refuses the page address.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir, trusted } from './helpers.js';

process.env.DAEDALA_HOME = tempDir();
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const { startConsole } = await import('../../src/console/server.js');
const { Devices, cookieName } = await import('../../src/console/auth.js');
const { parseRange } = await import('../../src/console/view.js');
const { pageStatus, buildPage } = await import('../../src/project/page.js');
const { validateManifest } = await import('../../src/project/manifest.js');
const reg = await import('../../src/project/registry.js');
const cli = (args, opts = {}) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 64e6, ...opts }); return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return null; } })() }; };
const put = (root, files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), text); } };
const past = (root, f, s = 60) => { const t = new Date(Date.now() - s * 1000); utimesSync(join(root, f), t, t); };

// a page project: a bake writes web/public/data, a plain-node build copies web/ into web/dist with a hashed script
const BUILD = `import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
rmSync('web/dist', { recursive: true, force: true });
mkdirSync('web/dist/assets', { recursive: true });
if (existsSync('web/public')) cpSync('web/public', 'web/dist', { recursive: true });
writeFileSync('web/dist/assets/app-5f3a9c1d.js', readFileSync('web/src/app.js', 'utf8'));
writeFileSync('web/dist/index.html', readFileSync('web/index.html', 'utf8').replace('%APP%', './assets/app-5f3a9c1d.js'));
console.log('built');
`;
const BAKE = `import { mkdirSync, writeFileSync } from 'node:fs';
mkdirSync('web/public/data', { recursive: true });
writeFileSync('web/public/data/values.json', JSON.stringify({ label: 'ramp', count: 1024 }));
writeFileSync('web/public/data/ramp.bin', Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256)));
`;
function pageProject(root, { name = 'delta', build = 'node build.mjs', bakes = true } = {}) {
  put(root, {
    'daedala.json': JSON.stringify({ name, title: 'Delta page', ...(bakes ? { bakes: [{ name: 'bake', run: 'node bake.mjs', outputs: ['web/public/data/**'] }], outputs: ['web/public/data/**'] } : {}), page: { ...(build ? { build } : {}), dist: 'web/dist', entry: 'index.html' } }, null, 2),
    'scenes/start.ts': "import { graph } from 'daedala';\nexport default graph('s', g => { g.grid('a', {}); });\n",
    'build.mjs': BUILD, 'bake.mjs': BAKE,
    'web/index.html': '<!doctype html><title>Delta page</title><h1>Delta page</h1><p id="out">loading</p><script type="module" src="%APP%"></script>',
    'web/src/app.js': "document.getElementById('out').textContent = 'ready';\n",
    '.env': 'SECRET=never-served\n',
  });
  for (const f of ['daedala.json', 'web/index.html', 'web/src/app.js', 'build.mjs', 'bake.mjs']) past(root, f, 120);
  return trusted(root);
}

test('page.build, page.dist and page.entry: strings inside the project', () => {
  assert.deepEqual(validateManifest({ name: 'a', page: { build: 'npx vite build web', dist: 'web/dist', entry: 'index.html', run: 'npx vite web', dev: 'http://127.0.0.1:4440/' } }), []);
  assert.match(validateManifest({ name: 'a', page: { dist: '/etc' } })[0].message, /inside the project/);
  assert.match(validateManifest({ name: 'a', page: { entry: '../x.html' } })[0].message, /inside the project/);
  assert.match(validateManifest({ name: 'a', page: { built: 'x' } })[0].message, /unknown field 'built'/);
  assert.match(validateManifest({ name: 'a', page: { dist: '.git', entry: 'config' } })[0].message, /never served from a dot folder/);
  assert.match(validateManifest({ name: 'a', page: { dist: 'node_modules/x' } })[0].message, /never served from a dot folder/);
});

test('byte ranges: one range, from the end, open-ended; past the end is unsatisfiable', () => {
  assert.deepEqual(parseRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=900-', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=990-2000', 1000), { start: 990, end: 999 });
  assert.equal(parseRange('bytes=1000-', 1000), 'bad');
  assert.equal(parseRange('bytes=5-2', 1000), 'bad');
  assert.equal(parseRange('bytes=0-1,5-6', 1000), null, 'several ranges: the whole file');
  assert.equal(parseRange('items=0-1', 1000), null);
});

test('pageStatus: not built, out of date when a file beside dist is newer, baked first when its outputs are missing', async () => {
  const root = pageProject(tempDir(), { name: 'charlie' });
  let st = pageStatus(root);
  assert.equal(st.viewable, true);
  assert.equal(st.built, null);
  assert.equal(st.stale, true);
  assert.equal(st.needsBake, true, 'every declared output missing, and a bake to make them');
  assert.equal(st.dist, 'web/dist');
  const r = await buildPage(root, { onOutput: () => {} });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.steps.map(s => s.step), ['bake', 'build']);
  st = pageStatus(root);
  assert.ok(st.built);
  assert.equal(st.stale, false);
  assert.equal(st.needsBake, false);
  // a source file changes: out of date, and it names the file
  writeFileSync(join(root, 'web/src/app.js'), "document.getElementById('out').textContent = 'changed';\n");
  st = pageStatus(root);
  assert.equal(st.stale, true);
  assert.equal(st.newestFile, 'web/src/app.js');
  // no page.dist: nothing to view
  const bare = tempDir();
  put(bare, { 'daedala.json': JSON.stringify({ name: 'bare' }) });
  assert.equal(pageStatus(bare).viewable, false);
  assert.equal(pageStatus(bare).reason, 'no_dist');
});

test('daedala build-page and daedala view: build (baking first when needed), --if-stale, and the links', () => {
  const home = tempDir(), env = { ...process.env, DAEDALA_HOME: home, DAEDALA_EXAMPLES: '0' };
  const root = pageProject(tempDir(), { name: 'echo' });
  assert.equal(cli(['project', 'add', root, '--json'], { env }).code, 0);
  // (adding registers it; the test's own project is trusted as its author would: round 15)
  assert.equal(cli(['project', 'trust', root, '--yes', '--json'], { env }).code, 0);
  let r = cli(['build-page', 'echo', '--json'], { env });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.steps.map(s => s.step), ['bake', 'build']);
  assert.match(r.err, /built/, "the build's own output goes to stderr");
  r = cli(['build-page', 'echo', '--if-stale', '--json'], { env });
  assert.equal(r.json.built, false);
  assert.equal(r.json.upToDate, true);
  r = cli(['view', 'echo', '--json'], { env });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json.running, false);
  assert.equal(r.json.slug, 'echo');
  assert.ok(r.json.links.some(l => l.link === 'http://localhost:4431/view/echo/'), JSON.stringify(r.json.links));
  r = cli(['view', 'echo'], { env });
  assert.match(r.out, /http:\/\/localhost:4431\/view\/echo\//);
  assert.match(r.out, /up to date/);
  assert.match(r.out, /not running/);
  // a project without a page says so
  const bare = tempDir();
  put(bare, { 'daedala.json': JSON.stringify({ name: 'bare2' }) });
  cli(['project', 'add', bare], { env });
  r = cli(['view', 'bare2', '--json'], { env });
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.out.trim()).error.code, 'no_page');
});

// ------------------------------------------------------------------ the page address
let c, root, base, vbase, device, me, stale;
const origin = () => ({ origin: base, 'content-type': 'application/json' });
// a ticket from the console for one project's page (as it is built), redeemed: that page's session cookie
async function pageSession(slug, who = me) {
  const t = await (await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...who }, body: JSON.stringify({ slug, asIs: true }) })).json();
  assert.ok(t.url, JSON.stringify(t));
  const r = await redeem(t.url);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.cookie;
}
// what the page address's own /~daedala/enter page does with a ticket in the URL's fragment: POST it, same-origin
async function redeem(url, headers = { origin: vbase, 'sec-fetch-site': 'same-origin' }) {
  const t = /#t=([A-Za-z0-9_-]+)/.exec(url)?.[1] ?? '';
  const r = await fetch(`${vbase}/~daedala/enter`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: `t=${t}` });
  return { status: r.status, json: await r.json().catch(() => null), set: r.headers.get('set-cookie'), cookie: r.headers.get('set-cookie')?.split(';')[0] ?? null };
}
// a request with headers fetch() would set itself (Sec-Fetch-Mode): as a browser sends them
const raw = (path, headers) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: c.viewPort, path, headers: { host: `localhost:${c.viewPort}`, ...headers } }, r => { r.resume(); res(r.statusCode); }).on('error', rej));
const waitBuild = async dir => { for (let i = 0; i < 150 && ['baking', 'building'].includes(c.builds.current(dir)?.state); i++) await new Promise(res => setTimeout(res, 100)); return c.builds.current(dir); };
before(async () => {
  root = pageProject(tempDir());
  await buildPage(root, { onOutput: () => {} });
  stale = pageProject(tempDir(), { name: 'foxtrot', bakes: false });
  reg.addProject(root, { via: 'example', kind: 'example' });
  reg.addProject(stale);
  c = await startConsole({ port: 0, viewPort: 0, runtimeFile: false });
  base = `http://localhost:${c.port}`; vbase = `http://localhost:${c.viewPort}`;
  const d = new Devices().create({ name: 'Test browser', ip: '127.0.0.1', via: 'pair' });
  device = d.device; me = { cookie: `${cookieName(c.port)}=${d.secret}`, 'x-daedala-key': d.key };
});
after(async () => { await c?.close(); });

test('the page address is another origin: its own port, and the console tells its pages where it is', async () => {
  assert.ok(c.viewPort && c.viewPort !== c.port);
  const s = await (await fetch(`${base}/api/session`, { headers: me })).json();
  assert.equal(s.view.port, c.viewPort);
  assert.equal(s.view.origin, vbase, 'the host the console was reached by, on the page port');
  const p = await (await fetch(`${base}/api/page?dir=${encodeURIComponent(root)}`, { headers: me })).json();
  assert.equal(p.url, `${vbase}/view/delta/`);
  assert.equal(p.page.stale, false);
  assert.equal(p.trust.state, 'trusted');
  // a host name the console does not answer to is refused here too
  const status = await new Promise((res, rej) => http.get({ host: '127.0.0.1', port: c.viewPort, path: '/view/delta/', headers: { host: 'evil.example' } }, r => { r.resume(); res(r.statusCode); }).on('error', rej));
  assert.equal(status, 421);
});

test("without a page's session: a page that sends people through the console; files say 401; the console's cookie is not one", async () => {
  for (const headers of [{}, { cookie: me.cookie }]) {
    const r = await fetch(`${vbase}/view/delta/`, { headers: { ...headers, accept: 'text/html', 'sec-fetch-dest': 'document' } });
    assert.equal(r.status, 401);
    const html = await r.text();
    assert.match(html, /Open this page from the console/);
    assert.ok(html.includes(`${base}/open/delta`), 'a link to the console, on the host it was reached by');
    assert.match(r.headers.get('content-security-policy'), /script-src 'nonce-/);
  }
  const a = await fetch(`${vbase}/view/delta/assets/app-5f3a9c1d.js`, { headers: { 'sec-fetch-dest': 'script' } });
  assert.equal(a.status, 401);
  assert.equal(a.headers.get('content-type'), 'text/plain; charset=utf-8');
});

test("with the page's session: the page, its MIME types, caching, 304s and byte ranges; never in a frame", async () => {
  const h = { cookie: await pageSession('delta') };
  assert.equal((await fetch(`${vbase}/view/delta`, { headers: h, redirect: 'manual' })).headers.get('location'), '/view/delta/');
  const page = await fetch(`${vbase}/view/delta/`, { headers: { ...h, 'sec-fetch-dest': 'document' } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(page.headers.get('cache-control'), 'private, no-cache');
  assert.equal(page.headers.get('cross-origin-resource-policy'), 'same-origin');
  // no page is framed, not even by another page of this address (audit finding 7)
  assert.equal(page.headers.get('x-frame-options'), 'DENY'); assert.equal(page.headers.get('content-security-policy'), "frame-ancestors 'none'");
  assert.match(await page.text(), /\.\/assets\/app-5f3a9c1d\.js/);
  const js = await fetch(`${vbase}/view/delta/assets/app-5f3a9c1d.js`, { headers: h });
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(js.headers.get('cache-control'), 'private, max-age=31536000, immutable', 'a hashed asset is kept');
  const etag = js.headers.get('etag');
  assert.equal((await fetch(`${vbase}/view/delta/assets/app-5f3a9c1d.js`, { headers: { ...h, 'if-none-match': etag } })).status, 304);
  const json = await fetch(`${vbase}/view/delta/data/values.json`, { headers: h });
  assert.equal(json.headers.get('content-type'), 'application/json; charset=utf-8');
  const part = await fetch(`${vbase}/view/delta/data/ramp.bin`, { headers: { ...h, range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 10-19/1024');
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.equal(part.headers.get('accept-ranges'), 'bytes');
  const tail = await fetch(`${vbase}/view/delta/data/ramp.bin`, { headers: { ...h, range: 'bytes=-4' } });
  assert.deepEqual([...new Uint8Array(await tail.arrayBuffer())], [252, 253, 254, 255]);
  const bad = await fetch(`${vbase}/view/delta/data/ramp.bin`, { headers: { ...h, range: 'bytes=5000-' } });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get('content-range'), 'bytes */1024');
  // If-Range with an old validator: the whole file
  assert.equal((await fetch(`${vbase}/view/delta/data/ramp.bin`, { headers: { ...h, range: 'bytes=0-1', 'if-range': 'W/"old"' } })).status, 200);
  const head = await fetch(`${vbase}/view/delta/data/ramp.bin`, { method: 'HEAD', headers: h });
  assert.equal(head.headers.get('content-length'), '1024');
  // a page's files are for the page: another site, or another origin of this host, gets nothing but a navigation
  assert.equal(await raw('/view/delta/data/values.json', { ...h, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors' }), 403);
  assert.equal(await raw('/view/delta/data/values.json', { ...h, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }), 403);
  assert.equal(await raw('/view/delta/data/values.json', { ...h, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }), 200);
  assert.equal(await raw('/view/delta/', { ...h, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }), 200);
});

test('only dist and the declared outputs in its public folder: no way out of the project, no dot files, no other files of it', async () => {
  const h = { cookie: await pageSession('delta') };
  for (const p of ['/view/delta/..%2f..%2fdaedala.json', '/view/delta/%2e%2e/%2e%2e/daedala.json', '/view/delta/.env', '/view/delta/assets/..%5c..%5cbuild.mjs'])
    assert.ok([400, 404].includes((await fetch(`${vbase}${p}`, { headers: h })).status), p);
  // fetch() normalises plain ../ itself; the server sees /view/build.mjs (no such project) or /daedala.json
  assert.notEqual((await fetch(`${vbase}/view/delta/../../daedala.json`, { headers: h })).status, 200);
  assert.equal((await fetch(`${vbase}/view/delta/build.mjs`, { headers: h })).status, 404, 'a project file that is neither in dist nor an output');
  assert.equal((await fetch(`${vbase}/view/delta/scenes/start.ts`, { headers: h })).status, 404);
  assert.equal((await fetch(`${vbase}/view/delta/`, { method: 'POST', headers: h })).status, 405);
  // a link inside dist to a dot file in it, or to a file outside: nothing (audit finding 10)
  writeFileSync(join(root, 'web/dist/.secret'), 'never'); symlinkSync('.secret', join(root, 'web/dist/plain.txt'));
  symlinkSync(join(root, '.env'), join(root, 'web/dist/env.txt'));
  assert.equal((await fetch(`${vbase}/view/delta/plain.txt`, { headers: h })).status, 404);
  assert.equal((await fetch(`${vbase}/view/delta/env.txt`, { headers: h })).status, 404);
  // a dist that is a link out of the project serves nothing
  const outside = tempDir(), hotel = tempDir();
  put(outside, { 'index.html': '<h1>outside</h1>' });
  put(hotel, { 'daedala.json': JSON.stringify({ name: 'hotel', page: { dist: 'site' } }) });
  symlinkSync(outside, join(hotel, 'site'));
  reg.addProject(hotel); trusted(hotel);
  const r = await fetch(`${vbase}/view/hotel/`, { headers: { cookie: await pageSession('hotel') } });
  assert.equal(r.status, 404);
  assert.doesNotMatch(await r.text(), /outside/);
  // outputs as wide as the project, an output folder that is a link to .git: still only dist and the public folder
  const india = pageProject(tempDir(), { name: 'india', bakes: false });
  put(india, { 'daedala.json': JSON.stringify({ name: 'india', outputs: ['**', 'data/**'], page: { build: 'node build.mjs', dist: 'web/dist' } }), '.git/config': '[core]\n', 'notes.txt': 'project notes' });
  symlinkSync(join(india, '.git'), join(india, 'data'));
  await buildPage(india, { onOutput: () => {} }); reg.addProject(india); trusted(india);
  const hi = { cookie: await pageSession('india') };
  for (const p of ['/view/india/daedala.json', '/view/india/notes.txt', '/view/india/config', '/view/india/data/config', '/view/india/build.mjs']) assert.equal((await fetch(`${vbase}${p}`, { headers: hi })).status, 404, p);
});

test("a page's dist that names a dot folder, node_modules, .git or .daedala serves nothing: by its text, or through a link", async () => {
  const { loadConfig } = await import('../../src/console/auth.js');
  // (the console's token as a Bearer header: the page address serves to it whatever a project's page says it is)
  const bearer = { authorization: `Bearer ${loadConfig({ create: false }).token}` };
  // by its text: the manifest is refused, so nothing of the project's page is served
  const romeo = tempDir();
  put(romeo, { '.git/config': '[remote "origin"]\n\turl = https://user:secret@example.com/x.git\n', '.daedala/log.jsonl': '{"secret":1}\n', 'daedala.json': JSON.stringify({ name: 'romeo', page: { dist: '.git', entry: 'config' } }) });
  reg.addProject(romeo); trusted(romeo);
  for (const p of ['/view/romeo/', '/view/romeo/config']) {
    const r = await fetch(`${vbase}${p}`, { headers: bearer });
    assert.notEqual(r.status, 200, p);
    assert.doesNotMatch(await r.text(), /secret/, p);
  }
  // through a link: a dist whose text is plain but leads into the project's .git, .daedala or node_modules
  for (const [name, target] of [['sierra', '.git'], ['tango', '.daedala'], ['uniform', 'node_modules/pkg']]) {
    const d = tempDir();
    put(d, { [`${target}/index.html`]: '<p>secret</p>', [`${target}/config`]: 'secret', 'daedala.json': JSON.stringify({ name, page: { dist: 'web/dist' } }) });
    mkdirSync(join(d, 'web'));
    symlinkSync(join(d, target), join(d, 'web', 'dist'));
    reg.addProject(d); trusted(d);
    for (const p of [`/view/${name}/`, `/view/${name}/index.html`, `/view/${name}/config`]) {
      const r = await fetch(`${vbase}${p}`, { headers: bearer });
      assert.notEqual(r.status, 200, `${name} ${p}`);
      assert.doesNotMatch(await r.text(), /secret/, `${name} ${p}`);
    }
  }
  // and a page as it should be is served to the same header
  assert.equal((await fetch(`${vbase}/view/delta/data/values.json`, { headers: bearer })).status, 200);
});

test('a node_modules folder in dist is never served, whatever case the address spells it in (on macOS and Windows one folder)', async () => {
  const h = { cookie: await pageSession('delta') };
  put(root, { 'web/dist/node_modules/dep/index.js': 'export const secret = 1;\n' });
  try {
    for (const p of ['/view/delta/node_modules/dep/index.js', '/view/delta/NODE_MODULES/dep/index.js', '/view/delta/Node_Modules/dep/index.js'])
      assert.equal((await fetch(`${vbase}${p}`, { headers: h })).status, 404, p);
    assert.equal((await fetch(`${vbase}/view/delta/data/values.json`, { headers: h })).status, 200, 'the page\'s own files, as before');
  } finally { rmSync(join(root, 'web/dist/node_modules'), { recursive: true, force: true }); }
});

test('a year of caching only for names with a bundler hash in assets/', async () => {
  const h = { cookie: await pageSession('delta') };
  writeFileSync(join(root, 'web/dist/assets/terrain-heightmap.png'), 'x');
  writeFileSync(join(root, 'web/dist/assets/index-DECzateg.css'), 'x');
  assert.equal((await fetch(`${vbase}/view/delta/assets/terrain-heightmap.png`, { headers: h })).headers.get('cache-control'), 'private, no-cache');
  const css = await fetch(`${vbase}/view/delta/assets/index-DECzateg.css`, { headers: h });
  assert.equal(css.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
});

test("declared outputs in the page's public folder: a file baked after the build is served from where the bake wrote it", async () => {
  const h = { cookie: await pageSession('delta') };
  writeFileSync(join(root, 'web/public/data/later.json'), '{"later":true}');
  const r = await fetch(`${vbase}/view/delta/data/later.json`, { headers: h });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { later: true });
  // a newer bake of a file dist has too: the newer one
  await new Promise(res => setTimeout(res, 2100));   // past the outputs' 2-second cache
  writeFileSync(join(root, 'web/public/data/values.json'), JSON.stringify({ label: 'fresh', count: 1 }));
  assert.equal((await (await fetch(`${vbase}/view/delta/data/values.json`, { headers: h })).json()).label, 'fresh');
});

test('opening a page never builds it: the console builds first (POST), then hands over a ticket; an out-of-date page is served as built', async () => {
  const slug = 'foxtrot';
  // a cross-site navigation with ?daedala=rebuild (what the audit found) starts nothing, signed in or not
  assert.equal(await raw(`/view/${slug}/?daedala=rebuild`, { cookie: me.cookie, 'sec-fetch-dest': 'document', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }), 401);
  assert.equal(c.builds.current(stale), null, 'no build started by a GET');
  // the console's View: it asks, and is told the page needs building first
  const t = await (await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug }) })).json();
  assert.equal(t.needsBuild, true); assert.equal(t.url, undefined); assert.equal(c.builds.current(stale), null);
  assert.equal((await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug, asIs: true }) })).status, 409, 'nothing built to open as it is');
  const b = await fetch(`${base}/api/page/build`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ dir: stale }) });
  assert.equal(b.status, 202);
  assert.equal((await waitBuild(stale)).state, 'done', JSON.stringify(c.builds.view(stale)));
  assert.ok(c.jobs.list.some(j => j.kind === 'build' && j.root === stale), 'the build ran as a console job');
  const h = { cookie: await pageSession(slug) };
  assert.match(await (await fetch(`${vbase}/view/${slug}/`, { headers: { ...h, 'sec-fetch-dest': 'document' } })).text(), /<h1>Delta page<\/h1>/);
  // out of date again: the page address serves the last build, and builds nothing
  writeFileSync(join(stale, 'web/src/app.js'), "document.getElementById('out').textContent = 'again';\n");
  const jobs = c.jobs.list.length;
  assert.equal((await fetch(`${vbase}/view/${slug}/`, { headers: { ...h, 'sec-fetch-dest': 'document' } })).status, 200);
  assert.equal((await fetch(`${vbase}/view/${slug}/assets/app-5f3a9c1d.js`, { headers: { ...h, 'sec-fetch-dest': 'script' } })).status, 200);
  assert.equal(c.jobs.list.length, jobs, 'still the last build');
  assert.equal((await (await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug }) })).json()).needsBuild, true);
  assert.ok((await (await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug, asIs: true }) })).json()).url, 'or the last build, as it is');
  // no index of every project, and no build status, on the page address
  const index = await (await fetch(`${vbase}/`, { headers: h })).text();
  assert.doesNotMatch(index, /delta|foxtrot/i); assert.match(index, /from the Daedala console/);
  assert.equal((await fetch(`${vbase}/~daedala/status/${slug}`, { headers: h })).status, 404);
});

test('a build that fails: its message and output, for the console to show', async () => {
  const broken = pageProject(tempDir(), { name: 'golf', bakes: false, build: 'node -e "console.error(\'no vite here\'); process.exit(3)"' });
  reg.addProject(broken);
  assert.equal((await fetch(`${base}/api/page/build`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ dir: broken }) })).status, 202);
  assert.equal((await waitBuild(broken)).state, 'failed');
  const p = await (await fetch(`${base}/api/page?dir=${encodeURIComponent(broken)}`, { headers: me })).json();
  assert.match(p.build.error.message, /build/); assert.ok(p.build.output.some(l => /no vite here/.test(l)), 'what the build printed');
  assert.equal((await (await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug: 'golf' }) })).json()).needsBuild, true);
});

test('a page just built from these very files opens, even when its build touched a file beside dist', async () => {
  // the build writes dist, then a file in web/ (a cache, a log): newer than the page, though nothing changed since
  const lima = pageProject(tempDir(), { name: 'lima', bakes: false, build: 'node build.mjs && node -e "require(\'fs\').writeFileSync(\'web/build.log\', \'done\')"' });
  reg.addProject(lima);
  assert.equal((await fetch(`${base}/api/page/build`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ dir: lima }) })).status, 202);
  assert.equal((await waitBuild(lima)).state, 'done');
  assert.equal(pageStatus(lima).stale, true, 'the log is newer than the page');
  const t = await (await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug: 'lima' }) })).json();
  assert.ok(t.url, `a ticket, not another build: ${JSON.stringify(t)}`);
});

test("an untrusted project's page: not served, not built, no ticket; the console gets what it would run", async () => {
  const fresh = pageProject(tempDir(), { name: 'kilo' });
  reg.addProject(fresh, { via: 'discover' });
  // (pageProject trusts what it makes, as a test's own: forget that, as for a project cloned from elsewhere)
  const { readProjectTrust, projectTrustFile } = await import('../../src/project/trust.js');
  const t = readProjectTrust(); delete t.projects[fresh]; writeFileSync(projectTrustFile(), JSON.stringify(t));
  // the review of what it runs comes back with the refusal (the app's trust dialog lists it)
  const r = await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug: 'kilo' }) });
  assert.equal(r.status, 409);
  const err = (await r.json()).error;
  assert.equal(err.code, 'project_untrusted');
  assert.deepEqual(err.details.trust.items.map(i => `${i.label}: ${i.value}`), ['bake bake: node bake.mjs', 'page.build: node build.mjs', 'scenes: scenes/**/*.ts']);
  const b = await fetch(`${base}/api/page/build`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ dir: fresh }) });
  assert.equal(b.status, 409); assert.equal(c.builds.current(fresh), null);
  const run = await fetch(`${base}/api/run`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ argv: ['bake', '--project', fresh] }) });
  assert.equal(run.status, 409); assert.equal((await run.json()).error.code, 'project_untrusted');
  const card = await (await fetch(`${base}/api/project-card?dir=${encodeURIComponent(fresh)}`, { headers: me })).json();
  assert.equal(card.trust.state, 'untrusted');
  // trusting it (the dialog's button: project trust with confirm) lets it run
  assert.equal((await fetch(`${base}/api/run`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ argv: ['project', 'trust', fresh, '--yes'] }) })).status, 409, 'needs confirm');
  const ok = await (await fetch(`${base}/api/run`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ argv: ['project', 'trust', fresh, '--yes'], confirm: true }) })).json();
  assert.equal(ok.result.trusted, true);
  assert.equal((await (await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug: 'kilo' }) })).json()).needsBuild, true);
});

test("a one-time ticket from the console, in the fragment: redeemed by a same-origin POST, a Strict session for that page alone", async () => {
  const t = await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { ...origin(), ...me }, body: JSON.stringify({ slug: 'delta', asIs: true }) });
  assert.equal(t.status, 200);
  const { url } = await t.json();
  // the ticket is in the fragment: no server, proxy or log sees it (round 2, finding 12)
  assert.match(url, new RegExp(`^${vbase}/~daedala/enter#t=[A-Za-z0-9_-]+$`), url);
  // GET and HEAD of the enter page redeem nothing: the page posts the ticket itself
  const page = await fetch(url.replace(/#.*/, ''));
  assert.equal(page.status, 200); assert.match(await page.text(), /Opening the page/);
  assert.equal((await fetch(url.replace(/#.*/, ''), { method: 'HEAD' })).status, 200);
  // a POST from another site or another origin of this host redeems nothing either
  assert.equal((await redeem(url, { origin: base, 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await redeem(url, { origin: 'https://evil.example' })).status, 403);
  const r = await redeem(url);
  assert.equal(r.status, 200); assert.deepEqual(r.json, { ok: true, to: '/view/delta/' });
  // SameSite=Strict (round 2, finding 9): a navigation from another site, or from a page on another port, carries it not
  assert.match(r.set, /^daedala_view_\d+=[^;]+; Path=\/view\/delta\/; HttpOnly; SameSite=Strict/);
  const vcookie = r.cookie;
  assert.equal((await fetch(`${vbase}/view/delta/data/ramp.bin`, { headers: { cookie: vcookie } })).status, 200, 'the page\'s own session');
  assert.equal((await fetch(`${vbase}/view/foxtrot/`, { headers: { cookie: vcookie, 'sec-fetch-dest': 'document' } })).status, 401, 'not another project\'s page');
  assert.equal((await redeem(url)).status, 403, 'a ticket works once');
  // the ticket names a device: revoking it ends the page session too
  const other = new Devices().create({ name: 'Other', ip: '127.0.0.1', via: 'pair' });
  const v2 = await pageSession('delta', { cookie: `${cookieName(c.port)}=${other.secret}`, 'x-daedala-key': other.key });
  assert.equal((await fetch(`${vbase}/view/delta/data/ramp.bin`, { headers: { cookie: v2 } })).status, 200);
  new Devices().revoke(other.device.id);
  await new Promise(res => setTimeout(res, 20));
  assert.equal((await fetch(`${vbase}/view/delta/data/ramp.bin`, { headers: { cookie: v2 } })).status, 401);
  // a ticket only for a browser (a script with the token gets none)
  assert.equal((await fetch(`${base}/api/view-ticket`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer nope' }, body: '{"slug":"delta"}' })).status, 401);
});

test("the console's API refuses the page address: another origin, or a same-site request", async () => {
  const r1 = await fetch(`${base}/api/session`, { headers: { ...me, origin: vbase } });
  assert.equal(r1.status, 403);
  const r2 = await fetch(`${base}/api/session`, { headers: { ...me, 'sec-fetch-site': 'same-site' } });
  assert.equal(r2.status, 403);
  assert.equal((await r2.json()).error.code, 'other_origin');
  const r3 = await fetch(`${base}/api/jobs`, { method: 'POST', headers: { ...me, origin: vbase, 'content-type': 'application/json' }, body: '{"argv":["version"]}' });
  assert.equal(r3.status, 403);
  // and the console's own origin serves no pages: /view/ there is the app, which hands over to the page address
  const app = await fetch(`${base}/view/delta/`);
  assert.match(await app.text(), /<div id="root">/);
  assert.equal(device.name, 'Test browser');
});

test('the page address can be turned off (--no-view)', async () => {
  const d = await startConsole({ port: 0, viewPort: null, runtimeFile: false });
  try {
    assert.equal(d.viewPort, null);
    const k = new Devices().create({ name: 'No view', ip: '127.0.0.1', via: 'pair' });
    const p = await (await fetch(`http://localhost:${d.port}/api/page?dir=${encodeURIComponent(root)}`, { headers: { cookie: `${cookieName(d.port)}=${k.secret}`, 'x-daedala-key': k.key } })).json();
    assert.equal(p.served, false);
    assert.equal(p.url, null);
    assert.equal(p.page.viewable, true);
  } finally { await d.close(); }
});

test("an example lists no branches: the worktrees of Daedala's repository are Daedala's, not the example's", () => {
  const top = tempDir(), wt = tempDir(), wg = join(top, '.git', 'worktrees', 'feature');
  const manifest = name => JSON.stringify({ name });
  put(top, { 'examples/sun/daedala.json': manifest('sun'), 'tools/moon/daedala.json': manifest('moon'), '.git/HEAD': 'ref: refs/heads/main\n' });
  put(wt, { 'examples/sun/daedala.json': manifest('sun'), 'tools/moon/daedala.json': manifest('moon'), '.git': `gitdir: ${wg}\n` });
  put(wg, { gitdir: `${join(wt, '.git')}\n`, commondir: '../..\n', HEAD: 'ref: refs/heads/feature\n' });
  reg.addProject(join(top, 'examples/sun'), { via: 'example', kind: 'example' });
  reg.addProject(join(top, 'tools/moon'));
  const list = reg.listProjects();
  const sun = list.find(p => p.name === 'sun'), moon = list.find(p => p.name === 'moon');
  assert.equal(sun.kind, 'example');
  assert.equal(sun.worktrees, undefined);
  assert.deepEqual(moon.worktrees.map(w => w.branch), ['feature']);
});
