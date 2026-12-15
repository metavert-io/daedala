// Pictures of a project's page, taken in a browser, when someone asks for one (never on its own):
//
//   `daedala project thumbnail --from-page`: the project's thumbnail from its running page. It uses the manifest's
//   page.shot command (`node tools/shot.mjs <url> <out.png>`) when there is one, else a headless Chrome; writes the picture
//   into the project and sets daedala.json's "thumbnail" to it.
//
//   `daedala shot [project]`: a check of the page itself (pageShot). Its built page (page.dist, served for the shot alone
//   on 127.0.0.1 through the console's own page-file code, console/view.js) or its running one (--url, else page.preview,
//   page.dev or page.url, which must answer first) is opened in a headless browser, waited on until it says it is ready,
//   and taken as a PNG; the page's console errors and warnings, uncaught exceptions and failed loads come back with it.
//   The browser: Playwright's Chromium when Playwright is installed (playwright-core or playwright, imported only then:
//   Daedala depends on neither and never downloads a browser), else an installed Chrome or Chromium driven over the
//   DevTools protocol through a pipe (no port is opened for it).
//
// Ready: a page that sets `window.__daedalaReady = false` before its load event is waited on until it sets it to true
// (Daedala's examples do, once their first frame is drawn), or to { error: '...' } when it fails, which the shot reports;
// --ready <css selector> waits for an element instead; a page with neither is ready at its load event. Then --wait ms more
// (1000 for a page that says nothing, 100 for one that says it is ready) before the picture is taken. Waiting is bounded by
// --timeout (30 s): past it the shot fails (not_ready), and no picture is written.
//
// The picture: removed first when one is at --out (a plain file at that name in its real folder: an old one is never what
// a failed shot leaves), then written only once the browser has given it, by an exclusive temporary file and a rename,
// inside the project, never through a link (cache/writer.js writeFileExclusive).
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { closeSync, existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';

// a path with links followed as far as it exists (a file not written yet: its folder's real path, and its name)
import { DaedalaError } from '../errors.js';
import { MANIFEST, readManifest, writeManifest } from './manifest.js';
import { imageInfo, THUMB_EXT, THUMB_SIZE, thumbnailSpec } from './thumbnail.js';
import { assertRunnable, requireTrusted } from './trust.js';
import { fileIn, makeFolder, realish, removePlainFile } from './confine.js';
import { boxEnv } from './context.js';
import { pageSpec } from './page.js';
import { writeFileExclusive } from '../cache/writer.js';
import { locatePageFile, pageSegments, sendFile } from '../console/view.js';

export function findChrome(env = process.env) {
  const c = [env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  // (Playwright's browsers: in the home's cache, and in the account's own when HOME points elsewhere, as in a test's home)
  let own = null;
  try { own = userInfo().homedir; } catch { /* no account entry */ }
  const homes = [...new Set([homedir(), own].filter(Boolean))];
  for (const base of homes.flatMap(h => [join(h, 'Library', 'Caches', 'ms-playwright'), join(h, '.cache', 'ms-playwright')])) {
    try { for (const d of readdirSync(base).filter(x => x.startsWith('chromium_headless_shell-')).sort().reverse()) for (const s of readdirSync(join(base, d))) c.push(join(base, d, s, 'chrome-headless-shell')); } catch { /* none */ }
  }
  return c.find(p => p && existsSync(p)) ?? null;
}

const run = (cmd, args, { cwd, shell = false, env = process.env, timeoutMs = 120000 }) => new Promise(res => {
  // (through MCP, the server's root goes with it, and Daedala's run context as a preload, so the shot's own code takes the
  // root before it runs: context.js boxEnv)
  const child = spawn(cmd, args, { cwd, shell, env: { ...env, ...boxEnv(env) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', d => { err = (err + d).slice(-4000); });
  child.stdout.on('data', () => {});
  const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  child.on('error', e => { clearTimeout(t); res({ code: 127, err: String(e.message) }); });
  child.on('close', code => { clearTimeout(t); res({ code, err }); });
});

// page.shot as a command for the shell: its <url> and <out> (or <out.png>) stand for "$DAEDALA_SHOT_URL" and
// "$DAEDALA_SHOT_OUT", whose values come in the environment, so a URL or a path is never read as shell text. Windows'
// cmd.exe cannot be given them that way: a shot command with them is refused there. Returns spawn's { file, args, shell }.
export function shotCommand(shot, { platform = process.platform } = {}) {
  const uses = /<url>|<out(?:\.png)?>/.test(shot);
  if (platform === 'win32') {
    if (uses) throw new DaedalaError('shell_args_windows', `The page's shot command (${shot}) needs the URL and the file passed through the shell, which Daedala does not do on Windows.`, { hint: 'Leave "shot" out of daedala.json\'s page to take the picture with Chrome, or use macOS, Linux or WSL.' });
    return { file: shot, args: [], shell: true };
  }
  return { file: '/bin/sh', args: ['-c', shot.replace(/<url>/g, '"$DAEDALA_SHOT_URL"').replace(/<out(?:\.png)?>/g, '"$DAEDALA_SHOT_OUT"'), 'daedala-shot'], shell: false };
}

// The page a project's manifest names to open: the first of page.preview, page.dev and page.url that says something (an
// empty one is no page, and never hides the next), or null
export const manifestPageUrl = page => [page?.preview, page?.dev, page?.url].find(u => typeof u === 'string' && u.trim()) ?? null;

// An http or https URL, or a usage error saying where it came from (a file:, a javascript: or a word that is not a URL is
// never handed to a browser)
function httpUrl(target, from) {
  let u = null;
  try { u = new URL(String(target)); } catch { /* below */ }
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) throw new DaedalaError('usage', `${from} must be an http or https URL, not '${String(target).slice(0, 100)}'.`, { hint: 'e.g. http://127.0.0.1:5173/' });
  return u;
}
// Is the page at this URL answering? (5 s; a server error counts as not)
async function answering(target, hint) {
  try {
    const r = await fetch(target, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
    try { await r.body?.cancel(); } catch { /* read nothing */ }
    if (r.status >= 500) throw new Error(`it answered ${r.status}`);
  } catch (e) {
    throw new DaedalaError('page_not_running', `The page at ${target} is not answering (${e?.cause?.code ?? e.message}).`, { hint });
  }
}

export async function thumbnailFromPage(root, { url, out, alt } = {}) {
  // the page is the project's (its URL, its code in a browser, its shot command): only a trusted project's, whichever way
  // the picture is taken
  // (on the command line, through MCP and the console; a program that calls this itself still needs the trust)
  if (!assertRunnable(root, { what: 'its page' })) requireTrusted(root, { what: 'its page' });
  const { manifest, raw } = readManifest(root);
  const page = manifest.page ?? {};
  const target = url ?? manifestPageUrl(page);
  if (!target) throw new DaedalaError('no_page', `${manifest.name}'s daedala.json names no page to take a picture of.`, { hint: 'Give --url <url>, or add "page": { "dev": "http://127.0.0.1:<port>/" } to daedala.json.' });
  httpUrl(target, 'The page to take a picture of');
  await answering(target, page.run ? `Start it first (\`${page.run}\` in ${root}), then try again.` : 'Start the page first, then try again.');
  const rel = out ?? thumbnailSpec(manifest)?.src ?? 'thumbnail.png';
  if (!THUMB_EXT.includes(extname(rel).toLowerCase())) throw new DaedalaError('usage', `--out ${rel} must be a .png, .jpg or .webp file.`);
  const abs = resolve(root, rel);
  // inside the project once links are followed, a dangling one included (the browser writes the picture there: a link must
  // not send it elsewhere), and not a link itself (the shot writes to the name it is given)
  // and the shot is then taken to that checked place, never to the name again
  if (!abs.startsWith(resolve(root) + sep)) throw new DaedalaError('usage', `--out ${rel} must be inside the project.`);
  let isLink = false;
  try { isLink = lstatSync(abs).isSymbolicLink(); } catch { /* not there yet */ }
  if (isLink) throw new DaedalaError('usage', `--out ${rel} is a symbolic link: the picture is not written through it.`, { hint: 'Delete the link, or name another file.' });
  let at;
  try { at = realish(abs); } catch { at = null; }
  if (!at || !at.startsWith(realish(resolve(root)) + sep)) throw new DaedalaError('usage', `--out ${rel} must be inside the project.`);
  let used;
  if (page.shot) {
    const sh = shotCommand(page.shot);
    const r = await run(sh.file, sh.args, { cwd: root, shell: sh.shell, env: { ...process.env, DAEDALA_SHOT_URL: target, DAEDALA_SHOT_OUT: at } });
    if (r.code !== 0) throw new DaedalaError('shot_failed', `The page's shot command (${page.shot}) failed.`, { hint: r.err.split('\n').filter(Boolean).slice(-3).join(' ') || 'Run it yourself in the project to see why.' });
    used = 'page.shot';
  } else {
    const chrome = findChrome();
    if (!chrome) throw new DaedalaError('no_browser', 'No Chrome or Chromium was found to take the picture with.', { hint: 'Add a "shot" command to daedala.json\'s page, or set CHROME_PATH.' });
    const r = await run(chrome, ['--headless=new', '--hide-scrollbars', '--no-first-run', `--window-size=${THUMB_SIZE.width},${THUMB_SIZE.height}`, '--virtual-time-budget=8000', `--screenshot=${at}`, target], { cwd: root });
    if (r.code !== 0 || !existsSync(at)) throw new DaedalaError('shot_failed', 'The browser could not take the picture.', { hint: r.err.split('\n').filter(Boolean).slice(-2).join(' ') || 'Try the page in a browser.' });
    used = 'chrome';
  }
  const img = imageInfo(at);
  if (!img) throw new DaedalaError('shot_failed', `${rel} is not a picture after the shot.`, { hint: 'Check the shot command writes a PNG, JPEG or WebP to its <out.png> argument.' });
  const prev = thumbnailSpec(manifest);
  const thumbnail = { src: relative(root, abs).split(sep).join('/'), alt: alt ?? prev?.alt ?? `${manifest.title ?? manifest.name}: its page` };
  writeManifest(root, { ...raw, thumbnail });
  return { file: thumbnail.src, url: target, with: used, format: img.format, width: img.width, height: img.height, thumbnail, manifest: join(root, MANIFEST) };
}

// ------------------------------------------------------------------ daedala shot

// What one shot may ask for: the picture's size, the time it may wait for the page (load and ready together) and the time
// it lets the page draw once ready, in ms; the messages it keeps of each kind and their length; the bytes the browser's
// pipe may hold at once (a page that logs without end cannot take the process's memory)
export const SHOT_LIMITS = Object.freeze({ width: 4096, height: 4096, timeout: 120000, wait: 60000, messages: 50, message: 500, ready: 1024, query: 2048, pipe: 256 * 1024 * 1024 });
const DEFAULTS = { size: '1280x720', timeout: 30000, out: 'out/page-shot.png' };

// What the page says of itself: its hook (window.__daedalaReady), or whether the selector matches
const HOOK = "(() => { const r = globalThis.__daedalaReady; if (r === undefined) return { state: 'none' }; if (r === true) return { state: 'ready' }; if (r && typeof r === 'object' && 'error' in r) return { state: 'failed', error: String(r.error).slice(0, 2000) }; return { state: 'waiting' }; })()";
const matches = sel => `(() => { try { return { state: document.querySelector(${JSON.stringify(sel)}) ? 'ready' : 'waiting' }; } catch (e) { return { state: 'bad', error: String(e && e.message || e) }; } })()`;

// the browser's flags: headless, WebGPU on where the platform has it, nothing of the machine's profile
const browserArgs = () => ['--headless=new', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : process.platform === 'linux' ? ['--enable-features=Vulkan'] : [])];

// The page's messages, kept bounded: errors (console.error and assert, uncaught exceptions, failed loads) and warnings
function messages(mask) {
  const m = { errors: [], warnings: [] };
  const clip = t => mask(String(t ?? '')).replace(/\s+/g, ' ').trim().slice(0, SHOT_LIMITS.message);
  return {
    m,
    error(t) { if (m.errors.length < SHOT_LIMITS.messages) m.errors.push(clip(t)); },
    warning(t) { if (m.warnings.length < SHOT_LIMITS.messages) m.warnings.push(clip(t)); },
  };
}

// The optional Playwright package, by its own names only (never a path a project gives): null when it is not installed
async function playwrightModule(given) {
  if (given === false) return null;
  if (given) return given;
  for (const name of ['playwright-core', 'playwright']) {
    try { const mod = await import(name); if (mod?.chromium ?? mod?.default?.chromium) return mod; } catch { /* not installed */ }
  }
  return null;
}

const until = (ms, what) => new Promise((_, bad) => { const t = setTimeout(() => bad(new DaedalaError('not_ready', what)), Math.max(0, ms)); t.unref?.(); });
const race = (p, ms, what) => Promise.race([p, until(ms, what)]);
const pause = ms => new Promise(r => setTimeout(r, ms));

// Playwright's Chromium: { with, open(url) -> { status }, evaluate(expr), screenshot(), close() }
async function playwrightBrowser(mod, { width, height, log, env, mask = t => t }) {
  const chromium = mod.chromium ?? mod.default.chromium, args = browserArgs().filter(a => !a.startsWith('--headless'));
  let browser;
  try { browser = await chromium.launch({ headless: true, args, env }); } catch (e) {
    // (its own browser not installed: an installed Chrome, which Daedala never downloads either)
    const exe = findChrome();
    if (!exe) throw e;
    browser = await chromium.launch({ headless: true, args, env, executablePath: exe });
  }
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
  page.on('console', m => { const t = m.type(); if (t === 'error' || t === 'assert') log.error(m.text()); else if (t === 'warning') log.warning(m.text()); });
  page.on('pageerror', e => log.error(`Uncaught ${String(e?.stack ?? e?.message ?? e).split('\n')[0]}`));
  page.on('requestfailed', r => log.error(`Failed to load ${r.url()}: ${r.failure()?.errorText ?? 'failed'}`));
  return {
    with: 'playwright',
    async open(url, ms) {
      let resp;
      try { resp = await page.goto(url, { waitUntil: 'load', timeout: ms }); } catch (e) {
        if (/timeout/i.test(e?.name ?? '') || /Timeout/.test(e?.message ?? '')) throw new DaedalaError('not_ready', `The page did not finish loading in ${ms} ms.`);
        throw new DaedalaError('page_failed', `The page could not be opened: ${mask(String(e?.message ?? e).split('\n')[0])}`);
      }
      return { status: resp?.status() ?? null };
    },
    evaluate: expr => page.evaluate(expr),
    screenshot: () => page.screenshot({ type: 'png' }),
    close: () => browser.close().catch(() => {}),
  };
}

// An installed Chrome or Chromium over the DevTools protocol through a pipe (--remote-debugging-pipe: messages on fds 3 and
// 4, each ended by a NUL; no port), in a profile of its own made for the shot and removed after it
async function chromeBrowser(exe, { width, height, log, env, mask }) {
  const profile = mkdtempSync(join(tmpdir(), 'daedala-shot-'));
  const child = spawn(exe, [...browserArgs(), '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], env });
  let stderr = '', dead = null, held = 0, id = 0;
  const chunks = [], pending = new Map(), listeners = new Set();
  const gone = new Promise(res => { child.on('exit', code => { dead = `the browser exited (${code})`; res(); }); child.on('error', e => { dead = `the browser did not start (${e.message})`; res(); }); });
  gone.then(() => { for (const p of pending.values()) p.bad(new DaedalaError('shot_failed', `The browser stopped: ${mask(dead)}.`, { hint: mask(stderr.split('\n').filter(Boolean).slice(-3).join(' ')) || undefined })); pending.clear(); });
  child.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
  child.stdio[4].on('data', d => {
    held += d.length;
    if (held > SHOT_LIMITS.pipe) { child.kill('SIGKILL'); return; }
    let at;
    while ((at = d.indexOf(0)) >= 0) {
      chunks.push(d.subarray(0, at)); d = d.subarray(at + 1);
      const text = Buffer.concat(chunks).toString('utf8'); chunks.length = 0; held = d.length;
      let msg; try { msg = JSON.parse(text); } catch { continue; }
      if (msg.id !== undefined && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.bad(new DaedalaError('shot_failed', `The browser refused ${p.method}: ${mask(String(msg.error.message ?? '')).slice(0, SHOT_LIMITS.message)}`)); else p.ok(msg.result ?? {}); }
      else for (const f of listeners) f(msg);
    }
    if (d.length) chunks.push(d);
  });
  child.stdio[3].on('error', () => {});
  const send = (method, params = {}, sessionId) => {
    if (dead) return Promise.reject(new DaedalaError('shot_failed', `The browser stopped: ${dead}.`));
    return new Promise((ok, bad) => { pending.set(++id, { ok, bad, method }); child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`); });
  };
  const close = async () => {
    try { await race(send('Browser.close'), 3000, 'close'); } catch { /* killed below */ }
    if (!dead) child.kill('SIGKILL');
    await race(gone, 3000, 'exit').catch(() => {});
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* the system's temporary folder clears it */ }
  };
  try {
    await race(send('Browser.getVersion'), 20000, 'The browser did not start.');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const on = (method, f) => listeners.add(m => { if (m.sessionId === sessionId && m.method === method) f(m.params ?? {}); });
    const text = args => (args ?? []).map(a => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description ?? a.type ?? '')).join(' ');
    on('Runtime.consoleAPICalled', p => { if (p.type === 'error' || p.type === 'assert') log.error(text(p.args)); else if (p.type === 'warning') log.warning(text(p.args)); });
    on('Runtime.exceptionThrown', p => log.error(`Uncaught ${p.exceptionDetails?.exception?.description?.split('\n')[0] ?? p.exceptionDetails?.text ?? 'exception'}`));
    on('Log.entryAdded', p => { const e = p.entry ?? {}; if (e.level === 'error') log.error(`${e.text ?? ''}${e.url ? ` (${e.url})` : ''}`); else if (e.level === 'warning') log.warning(e.text); });
    let docStatus = null, frameId = null, loaded = false;
    on('Network.responseReceived', p => { if (p.type === 'Document' && (!frameId || p.frameId === frameId)) docStatus = p.response?.status ?? docStatus; });
    on('Page.loadEventFired', () => { loaded = true; });
    for (const d of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) await send(d, {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    return {
      with: 'chrome',
      async open(url, ms) {
        loaded = false;
        const nav = await race(send('Page.navigate', { url }, sessionId), ms, `The page did not answer in ${ms} ms.`);
        frameId = nav.frameId;
        if (nav.errorText) throw new DaedalaError('page_failed', `The page could not be opened: ${nav.errorText}.`);
        const t0 = Date.now();
        while (!loaded) { if (Date.now() - t0 > ms) throw new DaedalaError('not_ready', `The page did not finish loading in ${ms} ms.`); if (dead) throw new DaedalaError('shot_failed', `The browser stopped: ${dead}.`); await pause(50); }
        return { status: docStatus };
      },
      async evaluate(expr) {
        const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result?.value;
      },
      async screenshot() { const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId); return Buffer.from(r.data ?? '', 'base64'); },
      close,
      stderr: () => mask(stderr),
    };
  } catch (e) { await close(); throw e; }
}

// The project's built page, served for the shot alone: on 127.0.0.1, at a port the system picks, under a path no one can
// guess (the browser the shot starts is the one that knows it), its files found and sent by the console's own page code
// (console/view.js locatePageFile and sendFile: dist's files and a bake's data, real paths inside the project, no dot files,
// no links out, each sent from the file opened where it was checked). Only GET and HEAD. Stopped once the shot is taken.
async function serveBuiltPage(root, entry) {
  const token = randomBytes(18).toString('base64url'), prefix = `/${token}/`;
  const plain = (res, status, text) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(text); };
  const server = createServer((req, res) => {
    try {
      if (!['GET', 'HEAD'].includes(req.method)) return plain(res, 405, 'Only GET here.');
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (!path.startsWith(prefix)) return plain(res, 404, 'Not found.');
      const segs = pageSegments(path.slice(prefix.length));
      if (!segs) return plain(res, 400, 'Bad path.');
      const hit = locatePageFile(root, segs.length ? segs : entry.split('/'));
      if (!hit) return plain(res, 404, 'Not found.');
      return sendFile(req, res, hit.file, hit.opened, { immutable: hit.immutable });
    } catch {
      if (res.headersSent) { try { res.end(); } catch { /* closed */ } return; }
      return plain(res, 500, 'Something went wrong serving this page.');
    }
  });
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  const port = server.address().port, host = `127.0.0.1:${port}`, origin = `http://${host}`, base = `${origin}${prefix}`;
  // every form the served address may take in what a browser says: the page's own address (as written and URL-encoded) is
  // its path; the origin, the host and port, by 127.0.0.1 or localhost (a browser may write either), are nothing
  const named = [`http://localhost:${port}`, `localhost:${port}`, origin, host].flatMap(x => [x, encodeURIComponent(x)]);
  return {
    url: `${base}${entry.split('/').map(encodeURIComponent).join('/')}`,
    // (the path's secret and the served address are never shown: messages, hints, details and the result name the page's
    // own paths. A load outside the secret path, such as the browser's own /favicon.ico, is named by its path alone)
    mask: t => {
      let out = String(t ?? '');
      for (const b of [base, encodeURIComponent(base), `http://localhost:${port}${prefix}`, encodeURIComponent(`http://localhost:${port}${prefix}`)]) out = out.split(b).join('/');
      for (const x of named) out = out.split(x).join('');
      return out.split(token).join('…');
    },
    close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

// --size, --wait and --timeout as the CLI and a program give them
function shotNumbers({ size, wait, timeout }) {
  const m = /^(\d{1,5})x(\d{1,5})$/.exec(String(size ?? DEFAULTS.size));
  const [w, h] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  if (!(w >= 1 && h >= 1 && w <= SHOT_LIMITS.width && h <= SHOT_LIMITS.height)) throw new DaedalaError('usage', `--size must look like 1280x720, at most ${SHOT_LIMITS.width}x${SHOT_LIMITS.height} (got '${String(size).slice(0, 40)}').`);
  const ms = (v, max, what) => {
    if (v === undefined || v === null) return undefined;
    const n = Number(v);
    if (!(Number.isInteger(n) && n >= 0 && n <= max)) throw new DaedalaError('usage', `${what} must be whole milliseconds from 0 to ${max} (got '${String(v).slice(0, 40)}').`);
    return n;
  };
  return { width: w, height: h, wait: ms(wait, SHOT_LIMITS.wait, '--wait'), timeout: ms(timeout, SHOT_LIMITS.timeout, '--timeout') ?? DEFAULTS.timeout };
}

// Where the picture goes: a .png inside the project (links followed, its folder's real path), never a link itself.
// Returns { dir (real), name, rel }.
function shotOut(root, out) {
  const rel = String(out ?? DEFAULTS.out);
  if (extname(rel).toLowerCase() !== '.png') throw new DaedalaError('usage', `--out ${rel.slice(0, 200)} must be a .png file.`);
  const abs = resolve(root, rel), rootReal = realish(resolve(root));
  if (!abs.startsWith(resolve(root) + sep)) throw new DaedalaError('usage', `--out ${rel.slice(0, 200)} must be inside the project.`);
  let isLink = false;
  try { isLink = lstatSync(abs).isSymbolicLink(); } catch { /* not there yet */ }
  if (isLink) throw new DaedalaError('usage', `--out ${rel.slice(0, 200)} is a symbolic link: the picture is not written through it.`, { hint: 'Delete the link, or name another file.' });
  let dir;
  try { dir = realish(dirname(abs)); } catch { dir = null; }
  if (!dir || !(dir === rootReal || dir.startsWith(rootReal + sep))) throw new DaedalaError('usage', `--out ${rel.slice(0, 200)} must be inside the project.`);
  return { dir, name: basename(abs), rel: relative(root, abs).split(sep).join('/') };
}

/**
 * `daedala shot`: a picture of a trusted project's page, its built one (page.dist) or its running one (url, else the
 * manifest's page.preview, page.dev or page.url), with what the page reported. Options: { url, out ('out/page-shot.png'),
 * size ('1280x720'), wait (ms after ready), timeout (ms, 30000), ready (a CSS selector), query ('shot&t=4': added to the
 * page's address), failOnError, playwright (a Playwright module to use; false: never) }.
 * Returns { file, rel, url, served, with, width, height, ms, ready, errors, warnings }.
 */
export async function pageShot(root, { url, out, size, wait, timeout, ready, query, failOnError = false, playwright } = {}) {
  // the page is the project's code, run in a browser: only a trusted project's
  if (!assertRunnable(root, { what: 'its page' })) requireTrusted(root, { what: 'its page' });
  const { manifest } = readManifest(root);
  const page = manifest.page ?? {};
  const num = shotNumbers({ size, wait, timeout });
  if (ready !== undefined && !(typeof ready === 'string' && ready.trim() && ready.length <= SHOT_LIMITS.ready)) throw new DaedalaError('usage', `--ready takes a CSS selector of at most ${SHOT_LIMITS.ready} characters.`, { hint: "e.g. --ready 'canvas[data-ready]'" });
  if (query !== undefined && !(typeof query === 'string' && query.length <= SHOT_LIMITS.query)) throw new DaedalaError('usage', `--query takes at most ${SHOT_LIMITS.query} characters, e.g. 'shot&t=4'.`);
  const dest = shotOut(root, out);

  // the page: --url, else the built one when there is a dist, else the running one the manifest names
  let served = null, target, from;
  if (url !== undefined) { target = httpUrl(url, '--url').href; from = 'url'; }
  else {
    let spec = null;
    try { spec = pageSpec(root, manifest); } catch (e) { throw new DaedalaError('bad_manifest', e.message, { hint: e.hint }); }
    if (spec) {
      const built = locatePageFile(root, spec.entry.split('/'));
      if (!built) throw new DaedalaError('page_not_built', `${manifest.name}'s built page (${relative(root, spec.entryFile)}) is not there (or leads out of the project).`, { hint: 'Build it first (`daedala build-page`), or give --url <a running page>.' });
      try { closeSync(built.opened.fd); } catch { /* closed */ }
      from = 'dist';
    } else {
      const named = manifestPageUrl(page);
      if (!named) throw new DaedalaError('no_page', `${manifest.name}'s daedala.json has no page: no page.dist to serve, and no page.preview, page.dev or page.url to open.`, { hint: 'Add "page": { "dist": "web/dist" } to daedala.json, or give --url <url>.' });
      target = httpUrl(named, `daedala.json's page.${page.preview === named ? 'preview' : page.dev === named ? 'dev' : 'url'}`).href;
      from = 'manifest';
    }
    if (from === 'dist') served = spec;
  }
  if (!served) await answering(target, page.run ? `Start it first (\`${page.run}\` in ${root}), then try again.` : 'Start the page first, then try again.');

  // an old picture at --out is gone before the browser starts: a shot that fails leaves none
  removePlainFile(dest.dir, dest.name);
  let lstat = null;
  try { lstat = lstatSync(join(dest.dir, dest.name)); } catch { /* gone */ }
  if (lstat) throw new DaedalaError('bad_out', `--out ${dest.rel}: something that is not a plain file stands there (${lstat.isDirectory() ? 'a folder' : 'not a file'}), so the picture is not written.`, { hint: 'Name another file.' });

  const t0 = performance.now();
  let srv = null, browser = null;
  try {
    if (served) { srv = await serveBuiltPage(root, served.entry); target = srv.url; }
    const mask = srv ? srv.mask : t => t;
    const full = new URL(target);
    for (const [k, v] of new URLSearchParams(String(query ?? '').replace(/^\?/, ''))) full.searchParams.append(k, v);
    const log = messages(mask), env = { ...process.env, ...boxEnv(process.env) };
    const pw = await playwrightModule(playwright);
    if (pw) { try { browser = await playwrightBrowser(pw, { ...num, log, env, mask }); } catch { browser = null; } }
    if (!browser) {
      const exe = findChrome();
      if (!exe) throw new DaedalaError('no_browser', 'No browser was found to take the shot with.', { hint: 'Install Playwright (npm i -D playwright, then npx playwright install chromium), or Chrome or Chromium, or set CHROME_PATH.' });
      browser = await chromeBrowser(exe, { ...num, log, env, mask });
    }
    const deadline = Date.now() + num.timeout, left = () => Math.max(0, deadline - Date.now());
    const { status } = await browser.open(full.href, left());
    if (status !== null && status >= 400) throw new DaedalaError('page_failed', `The page answered ${status}${served ? ` (${relative(root, served.entryFile)})` : ''}.`, { hint: served ? 'Build the page again (`daedala build-page`).' : 'Check the address and that the page is served there.' });
    // ready: the selector, the page's own word, or its load event
    let how = ready !== undefined ? 'selector' : 'load', failed = null;
    for (;;) {
      let said;
      // (a page between documents, or busy, cannot answer yet: asked again until the time is up)
      try { said = await race(browser.evaluate(ready !== undefined ? matches(ready) : HOOK), Math.max(1, left()), 'evaluate'); } catch { said = { state: 'waiting' }; }
      if (said?.state === 'bad') throw new DaedalaError('usage', `--ready ${ready.slice(0, 200)} is not a CSS selector the page takes (${String(said.error).slice(0, 200)}).`);
      if (said?.state === 'ready') { if (ready === undefined) how = 'hook'; break; }
      if (said?.state === 'none') break;
      if (said?.state === 'failed') { how = 'hook'; failed = mask(said.error); break; }
      if (!left()) throw new DaedalaError('not_ready', `The page did not say it was ready within ${num.timeout} ms (${ready !== undefined ? `no element matched ${ready.slice(0, 200)}` : 'window.__daedalaReady stayed false'}).`, { hint: 'Give it longer (--timeout), or check the page in a browser: its errors are listed in details.', details: { errors: log.m.errors, warnings: log.m.warnings } });
      await pause(Math.min(100, left()));
    }
    await pause(Math.min(num.wait ?? (how === 'load' ? 1000 : 100), left() || 0));
    const png = await race(browser.screenshot(), Math.max(left(), 5000), 'The browser did not give the picture.');
    if (!(png?.length >= 24 && png.readUInt32BE(0) === 0x89504e47)) throw new DaedalaError('shot_failed', 'The browser gave no picture.');
    // (written where it was checked, the folder made in its real parent, by an exclusive temporary file and a rename)
    makeFolder(dest.dir, { what: "The shot's folder", code: 'bad_out' });
    const file = fileIn(dest.dir, dest.name, { what: 'The shot', real: true });
    writeFileExclusive(file, png, { real: true });
    const ms = Math.round(performance.now() - t0), shown = served ? `${relative(root, served.dist).split(sep).join('/')} (served on 127.0.0.1 for the shot)` : full.href;
    const result = { file, rel: dest.rel, url: shown, served: served ? 'dist' : from, with: browser.with, width: png.readUInt32BE(16), height: png.readUInt32BE(20), ms, ready: failed ? 'failed' : how, errors: log.m.errors, warnings: log.m.warnings };
    if (failed) throw new DaedalaError('page_failed', `The page said it failed: ${failed.slice(0, 300)}`, { hint: 'The picture shows it; its errors are listed in details.', details: result });
    if (failOnError && result.errors.length) throw new DaedalaError('page_errors', `The page reported ${result.errors.length} error${result.errors.length > 1 ? 's' : ''}: ${result.errors[0].slice(0, 200)}`, { hint: 'The picture shows it; every error is listed in details.', details: result });
    return result;
  } catch (e) {
    // (whatever went wrong while the page was served: its message, hint and details never name the served address or its
    // secret, whichever engine or path said it; an error from elsewhere (a browser library's own) becomes shot_failed)
    if (!srv) throw e;
    const err = e instanceof DaedalaError ? e : new DaedalaError('shot_failed', `The browser failed: ${srv.mask(String(e?.message ?? e).split('\n')[0]).slice(0, SHOT_LIMITS.message)}`);
    err.message = srv.mask(err.message);
    if (typeof err.hint === 'string') err.hint = srv.mask(err.hint);
    if (err.details !== undefined) { try { err.details = JSON.parse(srv.mask(JSON.stringify(err.details))); } catch { err.details = undefined; } }
    throw err;
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.close();
  }
}
