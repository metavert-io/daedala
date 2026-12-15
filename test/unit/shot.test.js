// daedala shot: a picture of a trusted project's page in a headless browser, with what the page reported. Its built page
// is served for the shot alone (127.0.0.1, through the console's own page-file code, stopped after); a running one must
// answer first. The browser: Playwright when it is installed, else Chrome over the DevTools pipe (both are tried here when
// both are there). What needs no browser runs everywhere; the rest skips itself when this machine has no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { decodePng } from '../../src/host/png.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageShot, findChrome, manifestPageUrl } from '../../src/project/pageshot.js';
import { classify, plan, projectsOf, runsProjectCode } from '../../src/console/runner.js';
import { capture } from '../../src/cli/main.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// Playwright, when this checkout has it (the console's devDependency, or Daedala's own node_modules): handed to the shot
// as a program would; never installed or downloaded by a test
const playwright = await (async () => {
  for (const from of [join(ROOT, 'package.json'), join(ROOT, 'console', 'package.json')]) {
    try { return await import(createRequire(from).resolve('playwright-core')); } catch { /* not here */ }
  }
  return null;
})();
const chrome = findChrome();
const engines = [...(chrome ? [['chrome', false]] : []), ...(playwright ? [['playwright', playwright]] : [])];
const noBrowser = engines.length ? false : 'no browser here (Chrome, Chromium or Playwright)';

// a trusted project with a built page (page.dist web/dist) whose index.html is html
function site(html, { manifest = {} } = {}) {
  const dir = tempDir();
  mkdirSync(join(dir, 'web', 'dist'), { recursive: true });
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'shotsite', page: { dist: 'web/dist' }, ...manifest }));
  writeFileSync(join(dir, 'web', 'dist', 'index.html'), html);
  return trusted(dir);
}
// a port nothing listens on (taken from the system, then closed)
const closedPort = () => new Promise(ok => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
// listening servers in this process (the shot's own must be gone after it)
const servers = () => process.getActiveResourcesInfo().filter(r => r === 'TCPServerWrap').length;
// the colour of a PNG's middle pixel (Daedala's own PNG reader)
function middle(file) {
  const { width, height, data } = decodePng(readFileSync(file)), i = ((height >> 1) * width + (width >> 1)) * 4;
  return [data[i], data[i + 1], data[i + 2]];
}
// the shot's server is gone once its handle has closed (the system closes it on the loop's next turn)
async function serversSettle(before) {
  for (let k = 0; k < 50 && servers() > before; k++) await new Promise(r => setTimeout(r, 10));
  return servers();
}

test('shot is a project command the console runs as a job, with the trust check first', () => {
  const dir = site('<p>hi</p>');
  const c = classify(['shot', dir]);
  assert.equal(c.long, true);
  assert.equal(runsProjectCode(c), true, 'the page is the project\'s code: the console asks to trust it first (409)');
  assert.deepEqual(projectsOf(['shot', dir], ROOT), [dir]);
  assert.equal(plan(['shot', dir], { cwd: ROOT }).via, 'process', 'never on the console\'s in-process queue');
  assert.deepEqual(projectsOf(['shot', '--project', dir], ROOT), [dir]);
});

test('shot refuses before any browser starts: an untrusted project, a picture outside the project, a page it cannot have', async () => {
  // untrusted
  const loose = tempDir();
  writeFileSync(join(loose, 'daedala.json'), JSON.stringify({ name: 'loose', page: { dist: 'web/dist' } }));
  await rejectsWith('project_untrusted', () => pageShot(loose, {}));
  const cli = await capture(['shot', loose], { source: 'cli' });
  assert.equal(cli.result.error.code, 'project_untrusted');
  // --out: outside, a link, not a .png
  const dir = site('<p>hi</p>'), outside = tempDir();
  await rejectsWith('usage', () => pageShot(dir, { out: '../escape.png' }));
  await rejectsWith('usage', () => pageShot(dir, { out: 'out/a.jpg' }));
  mkdirSync(join(dir, 'out'), { recursive: true });
  symlinkSync(join(outside, 'x.png'), join(dir, 'out', 'link.png'));
  await rejectsWith('usage', () => pageShot(dir, { out: 'out/link.png' }));
  symlinkSync(outside, join(dir, 'away'));
  await rejectsWith('usage', () => pageShot(dir, { out: 'away/x.png' }));
  // --size, --wait, --timeout, --ready, --query
  for (const o of [{ size: '1280' }, { size: '5000x10' }, { wait: -1 }, { wait: 1.5 }, { timeout: 10 ** 9 }, { ready: '' }, { ready: 'x'.repeat(2000) }, { query: 'q'.repeat(3000) }]) await rejectsWith('usage', () => pageShot(dir, o));
  // a dist that leads out of the project (by its text, or through a link) is not served
  const bad = site('<p>hi</p>', { manifest: { page: { dist: '../outside' } } });
  await rejectsWith('bad_manifest', () => pageShot(bad, {}));
  const linked = tempDir();
  writeFileSync(join(outside, 'index.html'), '<p>not the project\'s</p>');
  mkdirSync(join(linked, 'web'));
  symlinkSync(outside, join(linked, 'web', 'dist'));
  writeFileSync(join(linked, 'daedala.json'), JSON.stringify({ name: 'linked', page: { dist: 'web/dist' } }));
  trusted(linked);
  await rejectsWith('page_not_built', () => pageShot(linked, {}));
  // a running page's address: http or https only, whichever field gave it; an empty field never hides the next
  const named = page => { const d = tempDir(); writeFileSync(join(d, 'daedala.json'), JSON.stringify({ name: 'named', page })); return trusted(d); };
  await rejectsWith('usage', () => pageShot(named({ dev: 'file:///etc/passwd' }), {}));
  await rejectsWith('usage', () => pageShot(named({ url: '--headless=old' }), {}));
  await rejectsWith('usage', () => pageShot(named({ dev: 'http://127.0.0.1:1/' }), { url: 'javascript:alert(1)' }));
  assert.equal(manifestPageUrl({ preview: '', dev: 'http://127.0.0.1:5173/' }), 'http://127.0.0.1:5173/');
  assert.equal(manifestPageUrl({ preview: '  ', url: 'http://x/' }), 'http://x/');
  await rejectsWith('no_page', () => pageShot(named({ preview: '' }), {}));
});

test('shot fails clearly when the page\'s server is not running, and leaves no picture behind', async () => {
  const port = await closedPort(), d = tempDir();
  writeFileSync(join(d, 'daedala.json'), JSON.stringify({ name: 'down', page: { preview: '', dev: `http://127.0.0.1:${port}/`, run: 'npx vite web' } }));
  trusted(d);
  const e = await rejectsWith('page_not_running', () => pageShot(d, {}));
  assert.match(e.message, new RegExp(`127\\.0\\.0\\.1:${port}`), 'the dev address (an empty preview hides nothing)');
  assert.match(e.hint, /npx vite web/);
  assert.equal(existsSync(join(d, 'out', 'page-shot.png')), false);
});

for (const [name, pw] of engines) {
  test(`shot with ${name}: the built page served on 127.0.0.1 and stopped, its ready word waited for, its errors reported`, async () => {
    const dir = site(`<!doctype html><html><body style="margin:0;background:#228844"><script>
window.__daedalaReady = false;
console.error('boom from the page'); console.warn('a warning'); fetch('data/missing.json'); fetch('/outside-the-page.json');
setTimeout(() => { document.body.style.background = '#cc3333'; document.title = location.search; window.__daedalaReady = true; }, 300);
</script></body></html>`);
    // an old picture where the shot goes: gone whatever happens
    mkdirSync(join(dir, 'out'), { recursive: true });
    writeFileSync(join(dir, 'out', 'page-shot.png'), 'an old picture');
    const before = servers();
    const r = await pageShot(dir, { playwright: pw, size: '320x200', query: 'shot&t=2' });
    assert.equal(await serversSettle(before), before, 'the shot\'s server is stopped');
    assert.equal(r.served, 'dist');
    assert.equal(r.with, name);
    assert.equal(r.ready, 'hook');
    assert.deepEqual([r.width, r.height], [320, 200]);
    assert.ok(readFileSync(r.file).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'a fresh PNG, not the old file');
    const [red, green] = middle(r.file);
    assert.ok(red > 150 && green < 100, `taken once the page said it was ready (red), not before (green): ${red},${green}`);
    assert.ok(r.errors.some(e => /boom from the page/.test(e)), JSON.stringify(r.errors));
    assert.ok(r.errors.some(e => /404/.test(e)), 'a failed load is an error');
    assert.ok(r.warnings.some(w => /a warning/.test(w)));
    assert.ok(!JSON.stringify(r).includes('127.0.0.1:'), `the served address (and its path's secret) is never shown: ${JSON.stringify(r).match(/.{0,60}127\.0\.0\.1:.{0,60}/g)}`);
    // --fail-on-error: the same picture, and the errors, as a failure
    const e = await rejectsWith('page_errors', () => pageShot(dir, { playwright: pw, size: '64x64', failOnError: true }));
    assert.ok(existsSync(e.details.file));
  });

  test(`shot with ${name}: a selector to wait for, a page that says it failed, a page that never says it is ready`, async () => {
    const sel = site('<!doctype html><body><script>setTimeout(() => { const d = document.createElement("div"); d.id = "done"; document.body.append(d); }, 200);</script></body>');
    const r = await pageShot(sel, { playwright: pw, size: '64x64', ready: '#done' });
    assert.equal(r.ready, 'selector');
    const failing = site('<!doctype html><body><script>window.__daedalaReady = false; setTimeout(() => { window.__daedalaReady = { error: "no WebGPU here" }; }, 100);</script></body>');
    const f = await rejectsWith('page_failed', () => pageShot(failing, { playwright: pw, size: '64x64' }));
    assert.match(f.message, /no WebGPU here/);
    assert.ok(existsSync(f.details.file), 'the picture of the failure is kept');
    const never = site('<!doctype html><body><script>window.__daedalaReady = false;</script></body>');
    mkdirSync(join(never, 'out'), { recursive: true });
    writeFileSync(join(never, 'out', 'page-shot.png'), 'an old picture');
    await rejectsWith('not_ready', () => pageShot(never, { playwright: pw, size: '64x64', timeout: 1500 }));
    assert.equal(existsSync(join(never, 'out', 'page-shot.png')), false, 'a shot that fails leaves no picture, not the old one');
    const plain = site('<!doctype html><body style="background:#3355cc">no hook</body>');
    assert.equal((await pageShot(plain, { playwright: pw, size: '64x64', wait: 0 })).ready, 'load');
  });
}

// a built-in example's page, built with Vite into a project of the test's own and taken: Vite resolved from this checkout
// (Daedala's own dependency, or the console's), never fetched
const vitePath = (() => { for (const from of [join(ROOT, 'package.json'), join(ROOT, 'console', 'package.json')]) { try { return createRequire(from).resolve('vite'); } catch { /* not here */ } } return null; })();
test('shot takes a built-in example\'s page: built, served on 127.0.0.1 for the shot, its own word on whether it started', { skip: noBrowser || (vitePath ? false : 'Vite is not installed here'), timeout: 120000 }, async () => {
  const dir = tempDir(), example = join(ROOT, 'examples', 'hello');
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'hello-page', page: { dist: 'web/dist' } }));
  const vite = await import(vitePath), { daedala } = await import('../../src/plugins/vite.js');
  await vite.build({ root: join(example, 'web'), configFile: false, base: './', cacheDir: join(dir, '.vite'), plugins: [daedala()], resolve: { dedupe: ['three'] }, logLevel: 'silent', build: { target: 'esnext', outDir: join(dir, 'web', 'dist'), emptyOutDir: true, chunkSizeWarningLimit: 8000 } });
  assert.ok(existsSync(join(dir, 'web', 'dist', 'index.html')));
  trusted(dir);
  const before = servers();
  let r;
  // its data is not baked here: the page says so through its ready word (or, with data and a GPU, that it is ready)
  try { r = await pageShot(dir, { playwright: playwright ?? false, size: '640x400', timeout: 30000 }); } catch (e) {
    assert.equal(e.code, 'page_failed', `${e.code}: ${e.message}`);
    r = e.details;
    assert.match(e.message, /data|WebGPU/);
  }
  assert.equal(await serversSettle(before), before, 'the server is stopped');
  assert.equal(r.served, 'dist');
  assert.ok(['hook', 'failed'].includes(r.ready), r.ready);
  assert.deepEqual([r.width, r.height], [640, 400]);
  assert.ok(existsSync(r.file));
  if (r.ready === 'failed') assert.ok(r.errors.length > 0, 'what went wrong is listed');
});

test('every built-in example\'s page shell says when it is ready, or that it failed', () => {
  for (const ex of ['hello', 'wind', 'sand', 'erosion', 'growth', 'destruction', 'liquid-lab']) {
    const shell = readFileSync(join(ROOT, 'examples', ex, 'web', 'src', 'shell.js'), 'utf8');
    assert.match(shell, /globalThis\.__daedalaReady = false;/, ex);
    assert.match(shell, /globalThis\.__daedalaReady = true;/, ex);
    assert.match(shell, /globalThis\.__daedalaReady = \{ error:/, ex);
  }
});
