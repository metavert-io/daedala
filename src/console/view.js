// Project pages, served by the console at /view/<project>/ on an address of their own: the console's host on another port
// (its port + 1 by default). A project's page is code (its own and whatever it loads); on the console's own origin it
// could call the console's API with the browser's session and run commands. On its own origin it cannot: the API
// refuses other origins and same-site requests, and the page reads only its own files.
//
// Signing in: each project's page has a session of its own, from a one-time ticket the console hands over (View, in the
// console: /open/<project> asks for one and comes here with it in the URL's fragment, /~daedala/enter). The console's
// cookie is not taken here.
// The session is tied to the console's device (revoking the device ends it) and to that one project.
//
// Serving: dist's files with their MIME types, ETags (304), byte ranges (206) and long caching for hashed assets; a file
// that is not in dist but is a declared output in the page's public folder is served from where the bake wrote it (and is
// preferred when it is newer than dist's copy), so new data needs no new build. Opening a page never builds it: the
// console's View builds first when the page is out of date. Only trusted projects' pages are served (project/trust.js).
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, createReadStream, statSync } from 'node:fs';
import { pipeline } from 'node:stream';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { hostAllowed, readCookie, sameToken, splitHost } from './auth.js';
import { assertRunnable, projectTrust } from '../project/trust.js';
import { SKIP_DIRS } from '../project/glob.js';
import { namedIn, openPlainFile, realPath } from '../project/confine.js';
import { projectSlugs } from './slugs.js';
import { outputFiles, pageSpec, pageStatus, pageSteps } from '../project/page.js';
import { readManifest } from '../project/manifest.js';
import { daedalaFor } from '../project/copy.js';

export const VIEW_TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.xml': 'application/xml', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon', '.ktx2': 'image/ktx2', '.hdr': 'image/vnd.radiance',
  '.exr': 'image/x-exr', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.obj': 'model/obj', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.wgsl': 'text/plain; charset=utf-8',
  '.bin': 'application/octet-stream',
};
// what every response from a page's address carries (no page is framed, not even by another page here); its own pages
// (sign-in, notices) add a strict CSP
const BASE = { 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'", 'referrer-policy': 'strict-origin-when-cross-origin' };
// a bundler's content hash in a file name (Vite: index-DECzateg.js): 8 characters, with a capital or a digit among them, so
// that a plain word (terrain-heightma...) never gets a year's caching
const hashed = name => { const m = /[-.]([A-Za-z0-9_-]{8})\.[A-Za-z0-9]+$/.exec(name); return !!m && /[A-Z0-9_]/.test(m[1]) && /[a-z]/.test(m[1]); };
const sha = s => createHash('sha256').update(String(s)).digest('hex');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Parse a Range header against a size: null (serve it all), 'bad' (416) or { start, end }. One range only; several
// are served whole, as RFC 9110 allows.
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') { const n = Number(m[2]); if (!n) return 'bad'; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (!(start <= end) || start >= size) return 'bad';
  return { start, end };
}

// Send one file: MIME type, validators, 304, ranges, HEAD. opened: the file as openPlainFile opened it ({ fd, size,
// mtimeMs }): what is sent is read from that descriptor, never from the path again (a link or a pipe put at the path since
// it was checked and opened is never what is sent); the descriptor is closed whatever happens.
export function sendFile(req, res, file, opened, { immutable = false, headers = {} } = {}) {
  const { fd } = opened, done = () => { try { closeSync(fd); } catch { /* closed */ } };
  try {
    const etag = `W/"${opened.size.toString(16)}-${Math.floor(opened.mtimeMs).toString(16)}"`, lastMod = new Date(Math.floor(opened.mtimeMs / 1000) * 1000).toUTCString();
    const h = { ...BASE, ...headers, 'content-type': VIEW_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', etag, 'last-modified': lastMod, 'accept-ranges': 'bytes',
      'cache-control': immutable ? 'private, max-age=31536000, immutable' : 'private, no-cache' };
    const inm = req.headers['if-none-match'], ims = req.headers['if-modified-since'];
    if ((inm && inm.split(',').map(x => x.trim()).some(t => t === etag || t === '*' || t.replace(/^W\//, '') === etag.replace(/^W\//, '')))
      || (!inm && ims && Date.parse(ims) >= Date.parse(lastMod))) { done(); res.writeHead(304, h); return res.end(); }
    let range = req.headers.range ? parseRange(req.headers.range, opened.size) : null;
    // If-Range: the range only when the file is still the one the client has part of
    const ifRange = req.headers['if-range'];
    if (range && ifRange && ifRange !== etag && !(Date.parse(ifRange) >= Date.parse(lastMod))) range = null;
    if (range === 'bad') { done(); res.writeHead(416, { ...BASE, 'content-range': `bytes */${opened.size}`, 'content-type': 'text/plain; charset=utf-8' }); return res.end('Range not satisfiable'); }
    const span = range ?? { start: 0, end: opened.size - 1 };
    if (range) res.writeHead(206, { ...h, 'content-range': `bytes ${range.start}-${range.end}/${opened.size}`, 'content-length': range.end - range.start + 1 });
    else res.writeHead(200, { ...h, 'content-length': opened.size });
    if (req.method === 'HEAD' || opened.size === 0) { done(); return res.end(); }
    // (from the descriptor, at most the size it had when it was opened; closed when the stream ends, fails or is cut off)
    pipeline(createReadStream(null, { fd, start: span.start, end: span.end, autoClose: true }), res, () => {});
  } catch (e) { done(); throw e; }
}

// a page of the view address's own: no scripts but its own (by nonce), nothing from elsewhere
function ownPage(res, status, title, body, { script = '', headers = {} } = {}) {
  const nonce = randomBytes(12).toString('base64');
  res.writeHead(status, {
    ...BASE, ...headers, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>:root{color-scheme:dark}body{background:#161c1a;color:#e3e2da;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;display:grid;place-items:center;min-height:100vh}
main{width:min(40rem,100% - 32px);padding:32px 0}h1{font-weight:500;font-size:26px;line-height:1.25;margin:0 0 12px}p{margin:0 0 14px;color:#c9c8bf}a{color:#9fd8c3}
code{font:14px ui-monospace,"SF Mono",Menlo,monospace;background:#202826;border:1px solid #2e3835;border-radius:4px;padding:1px 5px}
.btn{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border-radius:4px;background:#9fd8c3;color:#10211b;text-decoration:none;font-weight:500;margin:6px 12px 6px 0}
.btn.secondary{background:none;color:#e3e2da;border:1px solid #46524e}.muted{color:#b4b7ae;font-size:14px}
.bar{height:6px;border-radius:3px;background:#26302d;overflow:hidden;margin:18px 0}.bar i{display:block;height:100%;width:30%;background:#9fd8c3;animation:slide 1.4s ease-in-out infinite}
@keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(340%)}}@media (prefers-reduced-motion:reduce){.bar i{animation:none;width:100%;opacity:.5}}
pre{font:13px/1.5 ui-monospace,"SF Mono",Menlo,monospace;background:#101513;border:1px solid #2e3835;border-radius:6px;padding:12px 14px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:40vh;overflow:auto;color:#c9c8bf}
ol{padding-left:20px}li{margin:4px 0}.state{font-weight:500}.bad{color:#f0a39b}</style>
<main>${body}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ''}</html>`);
}

// The page builds: one at a time per project, each step a console job (the job tray shows them, they can be cancelled).
export class PageBuilds {
  constructor(jobs) { this.jobs = jobs; this.by = new Map(); }
  current(root) { return this.by.get(root) ?? null; }
  view(root) {
    const b = this.by.get(root);
    if (!b) return null;
    const job = b.job ? this.jobs.get(b.job) : null;
    return { state: b.state, step: b.step, steps: b.steps, started: b.started, ended: b.ended ?? null, error: b.error ?? null, job: b.job ?? null, jobs: b.jobIds,
      progress: job?.progress ?? null, output: (job?.outputTail ?? b.output ?? []).slice(-30) };
  }
  // start making the page unless that is under way; bake: 'auto' | true | false. Only a trusted project's (its build and
  // bake are its own commands).
  start(root, { bake = 'auto' } = {}) {
    assertRunnable(root, { via: 'console', what: 'its page build' });
    const had = this.by.get(root);
    if (had && ['baking', 'building'].includes(had.state)) return had;
    const { steps, status } = pageSteps(root, { bake });
    const b = { state: steps[0].step === 'bake' ? 'baking' : 'building', step: steps[0].step, steps: steps.map(s => s.step), started: new Date().toISOString(), jobIds: [], source: status.newest };
    this.by.set(root, b);
    (async () => {
      const copy = daedalaFor(root);
      for (const s of steps) {
        b.state = s.step === 'bake' ? 'baking' : 'building'; b.step = s.step;
        const job = s.step === 'bake'
          ? this.jobs.start({ argv: ['bake'], cwd: root, root, copy, kind: 'bake', label: 'daedala bake (for the page)' })
          // the build's own output goes to stderr, where the job streams it line by line
          : this.jobs.start({ argv: ['build-page'], cwd: root, root, copy, kind: 'build', label: s.label, exec: { cmd: `${s.cmd} 1>&2`, args: [], shell: true } });
        b.job = job.id; b.jobIds.push(job.id);
        await job.done;
        if (job.state !== 'done') {
          b.state = 'failed'; b.ended = new Date().toISOString(); b.output = job.outputTail.slice(-30);
          b.error = job.state === 'cancelled' ? { code: 'cancelled', message: `The ${s.step} was cancelled.` }
            : { code: `${s.step}_failed`, message: s.step === 'bake' ? 'Baking the page\'s data failed.' : `The page's build (${s.label}) failed.`, hint: job.result?.error?.message ?? null };
          return;
        }
      }
      const after = pageStatus(root);
      if (!after.built) { b.state = 'failed'; b.error = { code: 'no_entry', message: `The build finished but wrote no ${after.dist}/${after.entry}.`, hint: 'Check page.dist and page.entry in daedala.json against where the build writes.' }; }
      else { b.state = 'done'; b.after = after.newest; }
      b.ended = new Date().toISOString();
    })().catch(e => { b.state = 'failed'; b.ended = new Date().toISOString(); b.error = { code: 'crash', message: String(e?.message ?? e) }; });
    return b;
  }
}

// a path's segments from base to file: none a dot file or folder, nor node_modules, .git or .daedala (by any spelling
// the file system matches: confine.js namedIn; the paths here are real ones, each name as the file system holds it)
const clean = (base, file) => { const r = relative(base, file); return !!r && !r.startsWith('..') && !isAbsolute(r) && !r.split(sep).some(s => s.startsWith('.') || namedIn(SKIP_DIRS, s)); };
const openReal = f => { try { return openPlainFile(f, { what: 'A page file', real: true }); } catch { return null; } };
const closeOpened = o => { if (o) { try { closeSync(o.fd); } catch { /* closed */ } } };

// The file under a trusted project's built page (dist), or, for data a bake wrote after the build, in the page's public
// folder, that a path names: { file, opened: { fd, size, mtimeMs }, immutable } or null. segs: the path inside the page, one
// decoded segment at a time (pageSegments); outputsOf(root, fresh): the project's declared outputs. Real paths: a link that
// leads out of dist (or the project), or to a dot file, serves nothing; a dist that leads out of the project serves nothing.
// The file is opened here, once, at the real path that was checked (openPlainFile real: no link at its name, no pipe or
// device, and once open its path must still be that and name that file), and sent from that descriptor (sendFile): a page
// file swapped for a link, or a folder of it for a link elsewhere, after the check is never what is sent. The caller sends
// it, which closes the descriptor. The one copy of this: the console's page address and `daedala shot` serve with it.
export function locatePageFile(root, segs, outputsOf = r => outputFiles(r)) {
  let manifest, realRoot;
  try { manifest = readManifest(root).manifest; realRoot = realPath(root); } catch { return null; }
  const spec = pageSpec(root, manifest);
  if (!spec) return null;
  let distReal;
  try { distReal = realPath(spec.dist); } catch { distReal = null; }
  // dist is a folder of the project, and where it really is, none of the folders from the project to it is a dot folder,
  // node_modules, .git or .daedala (by any spelling the file system matches, as clean() reads every path here): a link that
  // leads out of the project, or into one of those, serves nothing; the file served is then checked from the project's
  // folder too, so the rule holds for every segment between the project and the file
  if (distReal && !clean(realRoot, distReal)) distReal = null;
  const rel = segs.join('/');
  let hit = null;
  if (distReal) {
    let f = resolve(distReal, ...segs);
    try {
      if (statSync(f).isDirectory()) f = join(f, 'index.html');
      const real = realPath(f);
      if (clean(distReal, real) && clean(realRoot, real)) { const opened = openReal(real); if (opened) hit = { file: real, opened, immutable: segs.includes('assets') && hashed(basename(real)) }; }
    } catch { /* not in dist */ }
  }
  // a declared output in the page's public folder (web/public/data/x.bin for data/x.bin, with dist web/dist: what the
  // build copies into dist), served when dist has no copy, or an older one
  if (rel) {
    const distRel = relative(root, spec.dist).split(sep).join('/'), pub = `${dirname(distRel) === '.' ? '' : `${dirname(distRel)}/`}public/${rel}`;
    if (outputsOf(root).includes(pub) || (!hit && outputsOf(root, true).includes(pub))) {
      try {
        const f = realPath(join(root, pub));
        if (clean(realRoot, f)) {
          const opened = openReal(f);
          if (opened && (!hit || opened.mtimeMs > hit.opened.mtimeMs)) { closeOpened(hit?.opened); hit = { file: f, opened, immutable: false }; } else closeOpened(opened);
        }
      } catch { /* gone */ }
    }
  }
  return hit;
}

// The path inside a page, one decoded segment at a time: null for a path that is not one (a .., a dot file, an encoded
// slash or a NUL, a segment that does not decode). '' segments (a trailing /) are left out.
export function pageSegments(path) {
  const segs = [];
  for (const s of String(path).split('/')) {
    let d;
    try { d = decodeURIComponent(s); } catch { d = null; }
    if (d === null || d.startsWith('.') || /[\\/\0]/.test(d)) return null;
    if (d) segs.push(d);
  }
  return segs;
}

// The request handler of the page address. ctx: { viewPort(), consolePort(), names(), allowed() (host names, with the
// public page address's), devices, token(), builds (PageBuilds), consoleOriginFor(req), tickets (Tickets),
// client(req) ({ proto }: https behind a TLS proxy) }.
//
// What it will not do: build or bake anything (a GET has no side effects: the console's View builds first, then hands
// over a ticket), serve a project that is not trusted here, list the projects or say how their builds stand (pages share
// this origin: one page must not learn about another), or serve a page's files to another site or another origin of
// this host (Sec-Fetch-Site), or into a frame.
export function viewHandler(ctx) {
  const sessions = new Map();   // sha(secret) -> { device, slug, exp }: a session is for one project's page
  const SESSION_MS = 12 * 3600e3;
  const viewCookie = () => `daedala_view_${ctx.viewPort()}`;
  const secure = req => (ctx.client?.(req)?.proto === 'https' ? '; Secure' : '');
  let slugCache = { at: 0, list: [] };
  // the registry's slugs, read again at most every 2 seconds (and at once for a name not found: it may be new)
  const slugs = (fresh = false) => { if (fresh || Date.now() - slugCache.at > 2000) slugCache = { at: Date.now(), list: projectSlugs() }; return slugCache.list; };
  const outCache = new Map();
  // the declared outputs, read again at most every 2 seconds (and at once when a file is not found: it may be new)
  const outputsOf = (root, fresh = false) => { const c = outCache.get(root); if (!fresh && c && Date.now() - c.at < 2000) return c.files; const files = outputFiles(root); outCache.set(root, { at: Date.now(), files }); return files; };

  // who may see this project's page: a session for it (from a ticket the console handed over), or the console's token as
  // a Bearer header (scripts). The console's own cookie is not taken here: it is not enough for the console either.
  function who(req, slug) {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim();
    if (bearer && sameToken(bearer, ctx.token())) return { bearer: true };
    const v = readCookie(req.headers.cookie, viewCookie());
    if (!v) return null;
    ctx.devices.refresh();
    const k = sha(v), s = sessions.get(k);
    if (!s) return null;
    if (s.exp <= Date.now() || !ctx.devices.list.some(x => x.id === s.device)) { sessions.delete(k); return null; }
    if (s.slug !== slug) return null;
    s.exp = Date.now() + SESSION_MS;
    return { device: s.device };
  }
  const isDocument = req => { const dest = req.headers['sec-fetch-dest']; return dest ? dest === 'document' : /text\/html/.test(req.headers.accept ?? ''); };
  const consoleLink = (req, to) => { const base = ctx.consoleOriginFor(req); return base ? `${base}${to}` : null; };

  function signIn(req, res, slug) {
    if (!isDocument(req)) { res.writeHead(401, { ...BASE, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end('Not signed in: open this page from the Daedala console.'); }
    const to = slug ? consoleLink(req, `/open/${encodeURIComponent(slug)}`) : null;
    return ownPage(res, 401, 'Open it from the console', `<h1>Open this page from the console</h1>
<p>Project pages are for people signed in to the Daedala console that serves them, and each opens from the console. This browser has no session for this page yet.</p>
${to ? `<p><a class="btn" href="${esc(to)}">Open it through the console</a></p><p class="muted">The console checks your session and brings you back here signed in. If it asks for a pairing code, run <code>daedala console pair</code> where the console runs.</p>`
    : '<p class="muted">Open the console, then the project, and press View.</p>'}`);
  }

  // A one-time ticket from the console (/api/view-ticket) arrives in the URL's fragment (/~daedala/enter#t=...), which no
  // server, proxy or log sees. GET (or HEAD) of /~daedala/enter is a page of this address's own that takes the ticket out of
  // the address and POSTs it here, same-origin; the answer sets the page's session (SameSite=Strict, a cookie only that
  // page's path gets) and the page goes on to it with a same-origin navigation, which carries a Strict cookie. Nothing is
  // redeemed on a GET or a HEAD.
  function enterPage(res) {
    return ownPage(res, 200, 'Opening the page', `<h1 id="h">Opening the page</h1><p id="p" class="muted">Signing this browser in to the page.</p>`, {
      script: `(function(){var m=/[#&]t=([A-Za-z0-9_-]+)/.exec(location.hash);history.replaceState(null,'',location.pathname);
function gone(){document.getElementById('h').textContent='This link has expired';document.getElementById('p').textContent='Links from the console to a page work once, for two minutes. Go back to the console and press View again.'}
if(!m){gone();return}
fetch('/~daedala/enter',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/x-www-form-urlencoded'},body:'t='+m[1]})
.then(function(r){return r.json()}).then(function(j){if(j&&j.ok&&typeof j.to==='string'&&j.to.indexOf('/view/')===0)location.replace(j.to);else gone()}).catch(gone)})();` });
  }
  async function enter(req, res) {
    const json = (status, obj, headers = {}) => { res.writeHead(status, { ...BASE, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...headers }); res.end(JSON.stringify(obj)); };
    // only this address's own page posts here
    const site = req.headers['sec-fetch-site'], origin = req.headers.origin, host = splitHost(req.headers.host);
    let fromHere = site === undefined || site === 'same-origin';
    if (origin !== undefined) { const o = (() => { try { return new URL(origin); } catch { return null; } })(); const oh = o && splitHost(o.host); fromHere = fromHere && !!oh && !!host && oh.name === host.name && (oh.port ?? (o.protocol === 'https:' ? 443 : 80)) === (host.port ?? (o.protocol === 'https:' ? 443 : 80)); }
    if (!fromHere) return json(403, { ok: false, error: 'not from this page' });
    let body = '';
    for await (const c of req) { body += c; if (body.length > 1024) return json(413, { ok: false }); }
    const grant = ctx.tickets.redeem(new URLSearchParams(body).get('t') ?? '');
    if (!grant) return json(403, { ok: false, error: 'expired' });
    const secret = randomBytes(32).toString('base64url'), path = `/view/${encodeURIComponent(grant.slug)}/`;
    sessions.set(sha(secret), { device: grant.device, slug: grant.slug, exp: Date.now() + SESSION_MS });
    if (sessions.size > 2000) sessions.delete(sessions.keys().next().value);
    return json(200, { ok: true, to: path }, { 'set-cookie': `${viewCookie()}=${secret}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure(req)}` });
  }

  const pageStatusSafe = dir => { try { return pageStatus(dir); } catch { return null; } };
  const plain = (res, status, text) => { res.writeHead(status, { ...BASE, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end(text); };

  return async function handle(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!hostAllowed(req.headers.host, { port: ctx.viewPort(), allow: ctx.allowed(), names: ctx.names() })) return plain(res, 421, 'This address does not answer to that host name.');
      const path = url.pathname;
      if (path === '/~daedala/enter' && req.method === 'POST') return await enter(req, res);
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { ...BASE, allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }); return res.end('Only GET here.'); }
      if (path === '/~daedala/enter') return enterPage(res);
      // a page's files are for the page itself (same-origin) or a person opening it: not for another site, nor for another
      // origin of this host (the console, a dev server), except a top-level navigation
      const site = req.headers['sec-fetch-site'], mode = req.headers['sec-fetch-mode'];
      if ((site === 'cross-site' || site === 'same-site') && mode !== 'navigate') return plain(res, 403, 'Not from another site.');
      const mv = /^\/view\/([^/]+)(\/.*)?$/.exec(path);
      if (!mv) {
        if (path === '/' || path === '/view' || path === '/view/') {
          const to = consoleLink(req, '/');
          return ownPage(res, 200, 'Project pages', `<h1>Project pages</h1><p>Each project's page opens from the Daedala console: open the project there and press View.</p>${to ? `<p><a class="btn" href="${esc(to)}">Open the console</a></p>` : ''}`);
        }
        return plain(res, 404, 'Not found.');
      }
      let slug = null;
      try { slug = decodeURIComponent(mv[1]); } catch { return plain(res, 400, 'Bad path.'); }
      const w = who(req, slug);
      if (!w) return signIn(req, res, slug);
      const p = slugs().find(x => x.slug === slug) ?? slugs(true).find(x => x.slug === slug);
      if (!p || p.missing) return ownPage(res, 404, 'No such project', `<h1>No project called ${esc(slug)}</h1><p>It is not registered with this console, or its folder is gone.</p>`);
      const root = p.dir;
      // a page is the project's code: only a trusted project's runs in a browser of this console
      if (!projectTrust(root).trusted) {
        const to = consoleLink(req, `/p/${encodeURIComponent(slug)}`);
        return ownPage(res, 403, `${p.title ?? p.name} is not trusted`, `<h1>${esc(p.title ?? p.name)} is not trusted on this machine</h1><p>Its page is not served until you trust the project: the console shows what it runs and asks.</p>${to ? `<p><a class="btn" href="${esc(to)}">Open it in the console</a></p>` : ''}`);
      }
      if (!mv[2]) { res.writeHead(301, { ...BASE, location: `/view/${encodeURIComponent(slug)}/`, 'cache-control': 'no-store' }); return res.end(); }
      // the path inside the page, one decoded segment at a time: no .., no dot files, no encoded slashes
      const segs = pageSegments(mv[2].slice(1));
      if (!segs) return plain(res, 400, 'Bad path.');
      const atEntry = segs.length === 0;
      if (atEntry) {
        const st = pageStatusSafe(root);
        if (!st?.viewable) return ownPage(res, 404, `${p.title ?? p.name} has no page`, `<h1>${esc(p.title ?? p.name)} has no page to show</h1><p>${esc(st?.message ?? 'Its daedala.json declares no page.')}</p>${st?.hint ? `<p class="muted">${esc(st.hint)}</p>` : ''}`);
        if (st.entry !== 'index.html') { res.writeHead(302, { ...BASE, location: `/view/${encodeURIComponent(slug)}/${st.entry.split('/').map(encodeURIComponent).join('/')}`, 'cache-control': 'no-store' }); return res.end(); }
        // opening a page builds nothing: the console's View builds it first (a page out of date is served as it was built)
        if (!st.built) {
          const to = consoleLink(req, `/open/${encodeURIComponent(slug)}`);
          return ownPage(res, 404, `${p.title ?? p.name}: not built`, `<h1>${esc(p.title ?? p.name)}: the page is not built yet</h1><p>${st.canBuild ? 'Open it from the console: View builds it first.' : `Its daedala.json says where the page is (${esc(st.dist)}) but not how to build it (page.build).`}</p>${to && st.canBuild ? `<p><a class="btn" href="${esc(to)}">Build and open it through the console</a></p>` : ''}`);
        }
      }
      const hit = locatePageFile(root, atEntry ? ['index.html'] : segs, outputsOf);
      if (!hit) return plain(res, 404, 'Not found.');
      return sendFile(req, res, hit.file, hit.opened, { immutable: hit.immutable });
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch { /* closed */ } return; }
      res.writeHead(500, { ...BASE, 'content-type': 'text/plain; charset=utf-8' });
      res.end('Something went wrong serving this page.');
    }
  };
}

// One-time tickets from the console to the page address: for one browser (its device) and one project's page, for two
// minutes, once.
export class Tickets {
  constructor() { this.map = new Map(); }
  issue({ device, slug }) {
    const t = randomBytes(24).toString('base64url');
    this.map.set(sha(t), { device, slug, exp: Date.now() + 120e3 });
    for (const [k, v] of this.map) if (v.exp < Date.now()) this.map.delete(k);
    return t;
  }
  redeem(t) {
    if (typeof t !== 'string' || !t) return null;
    const k = sha(t), v = this.map.get(k);
    if (!v) return null;
    this.map.delete(k);
    return v.exp >= Date.now() ? { device: v.device, slug: v.slug } : null;
  }
}

// the page address for a request that reached the console: the same host on the view port, or the public one. proto: the
// request's (https behind a TLS proxy the console believes: auth.js clientOf).
export function viewOriginFor(req, { viewPort, proto = 'http', publicUrl, publicViewUrl }) {
  const host = String(req.headers.host ?? '').toLowerCase();
  if (publicViewUrl) {
    let pubHost = null;
    try { pubHost = publicUrl ? new URL(publicUrl).host.toLowerCase() : null; } catch { /* none */ }
    if (!pubHost || pubHost === host) return new URL(publicViewUrl).origin;
  }
  const h = splitHost(host);
  if (!h || !viewPort) return null;
  return `${proto}://${h.name.includes(':') ? `[${h.name}]` : h.name}:${viewPort}`;
}
