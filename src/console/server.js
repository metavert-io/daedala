// The console's HTTP server. By default it listens on 127.0.0.1 only; with --listen <address> it is a server for other
// machines too (server mode). Every request passes the Host check (this machine's own names and addresses, plus a reverse
// proxy's); every API call also the Origin and cross-site checks and a session: a device's cookie and key (from pairing
// or a one-time sign-in link) or the token as a Bearer header (auth.js). Nothing of a project that is not trusted here
// runs (project/trust.js): the API refuses with 409 and the review the app's trust dialog shows. The API mirrors the CLI (POST /api/run { argv }), plus what streaming
// and binary data need: jobs with their progress, the project log as server-sent events, a node's geometry for the 3D
// preview, and the views' composites (views.js).
//
// Projects' pages are served on a second address, the page address (the same host, the console's port + 1 by default;
// view.js), never on the console's own origin: a page's scripts must not be able to call this API.
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { Attempts, checkRequest, clientOf, cookieName, createSigninCode, deviceName, Devices, inferHosts, isLoopback, mask, normalOrigin, redeemPairingCode, signinLink, splitHost, TokenSource } from './auth.js';
import { projectTrust, trustReview } from '../project/trust.js';
import { consoleUrls, defaultViewPort, runFile } from './urls.js';
import { PageBuilds, Tickets, viewHandler, viewOriginFor } from './view.js';
import { projectSlugs } from './slugs.js';
import { pageStatus } from '../project/page.js';
import { answered, cliText, daedalaFor, OWN_ROOT, OWN_VERSION, plan, runInProcess, runsProjectCode } from './runner.js';
import { AGENT_MARKERS, Jobs } from './jobs.js';
import { benchBudgets, graphState, parseBenchOutput, projectCard, projectThumb } from './views.js';
import { THUMB_TYPES } from '../project/thumbnail.js';
import { cacheFileFor, previewFromFile } from './preview.js';
import { cacheDirOfScene } from './views.js';
import { followLog } from '../project/log.js';
import { listProjects, realDir } from '../project/registry.js';
import { daedalaHome, ensureHome } from '../project/home.js';
import { fileIn, openPlainFile } from '../project/confine.js';
import { writeFileExclusive } from '../cache/writer.js';

export const DIST = join(OWN_ROOT, 'dist', 'console');
const SECURITY = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), usb=()',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };

// what a DaedalaError from a reader means as an HTTP status (anything else is the server's fault: 500)
const ERROR_STATUS = { project_untrusted: 409, project_changed: 409, outside_project: 403, outside_root: 403, bad_cache_file: 422, over_limit: 422 };
class HttpError extends Error { constructor(status, code, message, hint, details) { super(message); this.status = status; this.code = code; this.hint = hint; this.details = details; } }
// A project's code runs only when it is trusted here: else 409 with the review (details.trust), which the app's dialog shows
function trustedOr409(root, what) {
  const t = projectTrust(root);
  if (t.trusted) return t;
  const review = trustReview(root, t);
  throw new HttpError(409, t.state === 'changed' ? 'project_changed' : 'project_untrusted',
    t.state === 'changed' ? `${review.name} changed since you trusted it, so ${what} will not run until you trust it again.` : `${review.name} is not trusted on this machine, so ${what} will not run.`,
    'Review what it runs and trust it (the console asks you), or run `daedala project trust <dir>` where the console runs.', { trust: review });
}

const send = (res, status, body, headers = {}) => { res.writeHead(status, { ...SECURITY, ...headers }); res.end(body); };
const sendJson = (res, status, obj, headers = {}) => send(res, status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
const sendError = (res, e) => sendJson(res, e.status ?? 500, { ok: false, error: { code: e.code ?? 'crash', message: e.message ?? String(e), ...(e.hint ? { hint: e.hint } : {}), ...(e.details?.trust ? { details: { trust: e.details.trust } } : {}) } });

async function readJson(req, limit = 1 << 20) {
  let size = 0;
  const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'too_large', 'The request body is too large.'); chunks.push(c); }
  if (!size) return {};
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'json_only', 'Send JSON (Content-Type: application/json).');
  try { const j = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) return j; } catch { /* below */ }
  throw new HttpError(400, 'bad_json', 'The request body is not a JSON object.');
}

const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><body style="background:#161c1a;color:#e3e2da;font:16px/1.6 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh"><main style="max-width:34rem;padding:24px">${body}</main></body></html>`;

// Start the console. opts: { port (0: any free one), listen (the address: 127.0.0.1 by default), allow: [host names],
// publicUrl (a reverse proxy's address for it), tls: { cert, key } (PEM text), concurrency, viewPort (the page address's
// port: the console's + 1 by default, 0 any free one, null none), publicViewUrl (a reverse proxy's address for the pages) }.
// Returns { server, port, url, urls, viewPort, viewUrls, mode, jobs, close, signinLink(base) (a one-time sign-in link) }.
export async function startConsole({ port = 4430, listen = '127.0.0.1', allow = [], publicUrl = null, tls = null, concurrency = 2, runtimeFile = true, viewPort = defaultViewPort(port), publicViewUrl = null } = {}) {
  // a console's actions are a person's: the agent markers of whatever started the server would tag them otherwise
  for (const k of AGENT_MARKERS) delete process.env[k];
  const tokens = new TokenSource();
  const jobs = new Jobs({ concurrency });
  const started = new Date().toISOString();
  let boundPort = port;
  const mode = isLoopback(listen) ? 'local' : 'server';
  const pub = publicUrl ?? tokens.get().publicUrl ?? null;
  // a public URL's host as 'name:port', its port always written (a proxy's Host for it, with or without the default port)
  const hostOf = u => { try { const x = new URL(u); return `${x.hostname.toLowerCase()}:${x.port || (x.protocol === 'https:' ? 443 : 80)}`; } catch { return null; } };
  const pubHost = pub ? hostOf(pub) : null;
  const extra = () => [...new Set([...allow.map(h => h.toLowerCase()), ...tokens.get().allowHosts])];
  const allowed = () => [...new Set([...extra(), ...(pubHost ? [pubHost] : [])])];
  const pubView = publicViewUrl ?? tokens.get().publicViewUrl ?? null;
  const pubViewHost = pubView ? hostOf(pubView) : null;
  // behind a proxy on this machine (a public URL, or a name it answers to): its X-Forwarded-* headers are believed
  const proxied = () => !!(pub || pubView || extra().length);
  const client = req => clientOf(req, { proxied: proxied(), tls: !!tls });
  let boundViewPort = null;
  const builds = new PageBuilds(jobs), tickets = new Tickets();
  const viewOrigin = req => (boundViewPort ? viewOriginFor(req, { viewPort: boundViewPort, proto: client(req).proto, publicUrl: pub, publicViewUrl: pubView }) : null);
  const slugOf = root => projectSlugs().find(p => p.dir === root)?.slug ?? null;
  // this console's own names; in server mode the machine's addresses can change (a new network), so they are read again
  let names = inferHosts(listen), namesAt = Date.now();
  const ownNames = () => { if (mode === 'server' && Date.now() - namesAt > 30e3) { names = inferHosts(listen); namesAt = Date.now(); } return names; };
  const devices = new Devices(), attempts = new Attempts();
  const clientIp = req => client(req).ip;
  const secureCookie = req => (client(req).proto === 'https' ? '; Secure' : '');
  const setSession = (req, secret) => `${cookieName(boundPort)}=${encodeURIComponent(secret)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${secureCookie(req)}`;
  const clearSession = req => `${cookieName(boundPort)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie(req)}`;

  // the registered projects and their git worktrees (each is a project the console can open)
  const registered = () => new Set(listProjects().flatMap(p => [p.dir, ...(p.worktrees ?? []).filter(w => !w.missing).map(w => w.dir)]));
  const projectDir = (dir, { mustExist = true } = {}) => {
    if (typeof dir !== 'string' || !dir) throw new HttpError(400, 'usage', 'Give dir: a registered project\'s folder.');
    const abs = realDir(dir);
    if (!registered().has(abs)) throw new HttpError(404, 'not_registered', `${abs} is not a registered project.`, 'Register it first: `daedala project add <dir>`.');
    if (mustExist && !existsSync(abs)) throw new HttpError(404, 'missing', `${abs} is gone.`);
    return abs;
  };
  // a scene file inside the project, links followed (a link out of it is outside)
  const sceneIn = (root, scene) => {
    if (typeof scene !== 'string' || !scene) throw new HttpError(400, 'usage', 'Give scene: a scene file, relative to the project.');
    const abs = resolve(root, scene);
    if (!(abs === root || abs.startsWith(root + sep))) throw new HttpError(400, 'outside', 'The scene must be inside the project.');
    if (!/\.(ts|js|mjs)$/.test(abs) || !existsSync(abs)) throw new HttpError(404, 'graph_not_found', `No scene file ${scene} in ${root}.`);
    let real, realRoot;
    try { real = realpathSync.native(abs); realRoot = realpathSync.native(root); } catch { throw new HttpError(404, 'graph_not_found', `No scene file ${scene} in ${root}.`); }
    if (!real.startsWith(realRoot + sep)) throw new HttpError(400, 'outside', 'The scene must be inside the project (it is a link that leads out of it).');
    return abs;
  };

  // run one command line as the API does: in this process or as a job; resolves with the envelope
  async function runArgv(argv, { cwd, confirm = false, kind = 'run', label, isolate = false } = {}) {
    if (cwd !== undefined && cwd !== null) {
      if (typeof cwd !== 'string' || !existsSync(cwd) || !statSync(cwd).isDirectory()) throw new HttpError(400, 'bad_cwd', `cwd ${String(cwd).slice(0, 200)} is not a folder.`);
      cwd = realpathSync.native(cwd);
    } else cwd = undefined;
    const p = plan(argv, { cwd });
    if (p.refused) throw new HttpError(400, p.refused.code, p.refused.message, p.refused.hint);
    if (p.needsConfirm && confirm !== true) throw new HttpError(409, 'needs_confirm', 'Trusting a plugin or a project lets its code run with full access to your files: the request must say confirm: true.', 'The console asks you first, in a dialog.');
    if (runsProjectCode(p)) for (const r of p.roots) trustedOr409(r, 'its code');
    const daedala = { dir: p.copy.dir, version: p.copy.version, own: p.copy.own, ...(p.copy.cli ? { cli: p.copy.cli } : {}) };
    const cli = cliText(argv, { cwd: !argv.includes('--project') && (p.loads || ['find', 'describe'].includes(p.cmd)) ? cwd : undefined });
    // (the person's yes, which confirm: true carries, goes to a command that trusts as --yes: runner.js answered)
    const line = answered(argv, p, confirm);
    if (p.via === 'in-process' && !isolate) {
      const r = await runInProcess(line, { cwd });
      return { ok: r.result?.ok !== false && r.code === 0, code: r.code, result: r.result, via: 'in-process', run: r.run, ms: r.ms, daedala, cli };
    }
    const job = jobs.start({ argv: line, cwd: cwd ?? p.root ?? undefined, root: p.root, copy: p.copy, label: label ?? cliText(argv), kind });
    await job.done;
    return { ok: job.state === 'done', code: job.code, result: job.result, via: 'process', job: job.id, run: job.run ?? null, ms: job.ms, daedala, cli };
  }

  function sse(req, res) {
    res.writeHead(200, { ...SECURITY, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 2000\n\n');
    const beat = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(': keep-alive\n\n'); }, 15000);
    const closers = [() => clearInterval(beat)];
    const close = () => { while (closers.length) { try { closers.pop()(); } catch { /* closed */ } } };
    req.on('close', close);
    res.on('error', () => close());   // a client gone mid-write: stop, never crash the server
    const live = () => !res.writableEnded && !res.destroyed;
    return { send: (event, data, id) => { if (live()) res.write(`${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }, onClose: fn => closers.push(fn), end: () => { close(); if (live()) res.end(); } };
  }

  // signing in with a pairing code: no session yet (Host, Origin and site are checked), a few wrong tries at most
  async function pair(req, res) {
    if (req.method !== 'POST') throw new HttpError(405, 'method', 'POST a code here.');
    // wrong codes counted per client, apart for what came through the proxy and what came straight to this machine
    const c = client(req), ip = c.ip, wait = attempts.blocked(c.key, Date.now(), { exempt: isLoopback(c.peer) && !c.forwarded });
    if (wait) return sendJson(res, 429, { ok: false, error: { code: 'too_many_tries', message: 'Too many wrong codes from here. Wait a while, then try a new code.', hint: `Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}; \`daedala console pair\` makes a new code.`, retryAfter: wait } }, { 'retry-after': String(wait) });
    const b = await readJson(req, 4096);
    if (!redeemPairingCode(b.code)) {
      attempts.fail(c.key);
      return sendJson(res, 401, { ok: false, error: { code: 'bad_code', message: 'That code is not right, or it has expired or been used.', hint: 'Codes last 10 minutes and work once: run `daedala console pair` again for a new one.' } });
    }
    const { device, secret, key } = devices.create({ name: deviceName(req.headers['user-agent']), ip, via: /^[A-Za-z0-9_-]{40,}$/.test(String(b.code ?? '')) ? 'link' : 'pair' });
    // the key once, in this answer only (no other origin can read it): the app keeps it and sends it with every call
    return sendJson(res, 200, { ok: true, device: devices.view(device, true), key }, { 'set-cookie': setSession(req, secret) });
  }

  async function api(req, res, url, who) {
    const path = url.pathname, q = url.searchParams, m = req.method;
    const cfg = tokens.get();
    if (path === '/api/session' && m === 'GET') {
      return sendJson(res, 200, { ok: true, userHome: homedir(), version: OWN_VERSION, daedala: { dir: OWN_ROOT, version: OWN_VERSION }, home: daedalaHome(), pid: process.pid, started, port: boundPort, mode, listen, publicUrl: pub, allowHosts: allowed(), token: mask(cfg.token), device: who.device ? devices.view(who.device, true) : null, jobs: jobs.running().filter(j => j.kind !== 'internal').length, view: { port: boundViewPort, origin: viewOrigin(req), publicUrl: pubView } });
    }
    if (path === '/api/logout' && m === 'POST') { if (who.device) devices.revoke(who.device.id); return sendJson(res, 200, { ok: true }, { 'set-cookie': clearSession(req) }); }
    if (path === '/api/devices' && m === 'GET') { devices.refresh(); return sendJson(res, 200, { ok: true, devices: devices.list.map(d => devices.view(d, d.id === who.device?.id)) }); }
    const md = /^\/api\/devices\/([a-f0-9]{8}|others)\/revoke$/.exec(path);
    if (md && m === 'POST') {
      devices.refresh();
      const n = md[1] === 'others' ? devices.list.filter(d => d.id !== who.device?.id).reduce((a, d) => a + devices.revoke(d.id), 0) : devices.revoke(md[1]);
      const self = md[1] === who.device?.id;
      return sendJson(res, 200, { ok: true, revoked: n, signedOut: self }, self ? { 'set-cookie': clearSession(req) } : {});
    }
    if (path === '/api/run' && m === 'POST') {
      const b = await readJson(req);
      return sendJson(res, 200, await runArgv(b.argv, { cwd: b.cwd, confirm: b.confirm, isolate: b.isolate === true, kind: b.isolate === true ? 'internal' : 'run' }));
    }
    if (path === '/api/jobs' && m === 'POST') {
      const b = await readJson(req);
      let cwd = b.cwd;
      if (cwd !== undefined && cwd !== null) { if (typeof cwd !== 'string' || !existsSync(cwd) || !statSync(cwd).isDirectory()) throw new HttpError(400, 'bad_cwd', 'cwd is not a folder.'); cwd = realpathSync.native(cwd); } else cwd = undefined;
      const p = plan(b.argv, { cwd });
      if (p.refused) throw new HttpError(400, p.refused.code, p.refused.message, p.refused.hint);
      if (p.needsConfirm && b.confirm !== true) throw new HttpError(409, 'needs_confirm', 'Trusting a plugin or a project lets its code run with full access to your files: the request must say confirm: true.');
      if (runsProjectCode(p)) for (const r of p.roots) trustedOr409(r, 'its code');
      const job = jobs.start({ argv: answered(b.argv, p, b.confirm), cwd: cwd ?? p.root ?? undefined, root: p.root, copy: p.copy, label: typeof b.label === 'string' ? b.label.slice(0, 200) : cliText(b.argv), kind: ['run', 'cook', 'bake', 'test', 'render', 'thumb', 'discover', 'plugin', 'doctor', 'inspect'].includes(b.kind) ? b.kind : 'run' });
      return sendJson(res, 202, { ok: true, job: jobs.view(job), cli: cliText(b.argv) });
    }
    if (path === '/api/jobs' && m === 'GET') {
      const all = q.get('all') === '1';
      return sendJson(res, 200, { ok: true, jobs: [...jobs.list].reverse().filter(j => all || j.kind !== 'internal').slice(0, 60).map(j => { const v = jobs.view(j); if (q.get('results') !== '1') delete v.result; return v; }) });
    }
    let mj = /^\/api\/jobs\/([A-Za-z0-9]+)(\/events|\/cancel)?$/.exec(path);
    if (mj) {
      const job = jobs.get(mj[1]);
      if (!job) throw new HttpError(404, 'no_job', `No job ${mj[1]}.`);
      if (!mj[2] && m === 'GET') return sendJson(res, 200, { ok: true, job: jobs.view(job) });
      if (mj[2] === '/cancel' && m === 'POST') return sendJson(res, 200, { ok: true, cancelled: jobs.cancel(job), job: jobs.view(job) });
      if (mj[2] === '/events' && m === 'GET') {
        const s = sse(req, res);
        const after = Number(req.headers['last-event-id'] ?? q.get('after') ?? 0) || 0;
        const unsub = jobs.subscribe(job, e => { s.send('job', e, e.seq); if (e.type === 'state' && ['done', 'failed', 'cancelled'].includes(e.state)) setImmediate(() => { s.send('end', { state: e.state }); s.end(); }); }, { after });
        s.onClose(unsub);
        if (['done', 'failed', 'cancelled'].includes(job.state) && after >= (job.events.at(-1)?.seq ?? 0)) { s.send('end', { state: job.state }); s.end(); }
        return;
      }
    }
    if (path === '/api/log/stream' && m === 'GET') {
      const dirs = q.get('all') === '1' ? [...registered()] : q.getAll('dir').map(d => projectDir(d, { mustExist: false }));
      if (!dirs.length) throw new HttpError(400, 'usage', 'Give dir (repeatable) or all=1.');
      const s = sse(req, res);
      for (const d of dirs) s.onClose(followLog(join(d, '.daedala'), e => s.send('log', { dir: d, event: e }), { every: 250 }));
      s.send('ready', { dirs });
      return;
    }
    if (path === '/api/graph-state' && m === 'GET') {
      const root = projectDir(q.get('dir')), scene = sceneIn(root, q.get('scene'));
      // showing a graph imports its scene: the project (manifest or not) must be trusted
      trustedOr409(root, 'its scenes');
      const r = await runArgv(['graph', scene], { cwd: root, kind: 'internal', label: `graph ${q.get('scene')}` });
      if (!r.ok) return sendJson(res, 200, { ok: false, error: r.result?.error ?? { code: 'graph_failed', message: 'The scene could not be loaded.' }, cli: r.cli, daedala: r.daedala });
      return sendJson(res, 200, { ok: true, graphJson: r.result, state: graphState(scene, r.result, { jobs: jobs.running() }), cli: r.cli, daedala: r.daedala, ms: r.ms });
    }
    if (path === '/api/geometry' && m === 'GET') {
      const root = projectDir(q.get('dir')), scene = sceneIn(root, q.get('scene')), key = String(q.get('key') ?? '');
      if (!/^[0-9a-f]{16,64}$/.test(key)) throw new HttpError(400, 'usage', 'key must be 16 to 64 hex characters.');
      const file = cacheFileFor(cacheDirOfScene(scene), key);
      if (!file) throw new HttpError(404, 'not_cooked', 'This node has no cache file for its current key.', 'Cook it first (it may also be an op kept in memory only).');
      const { pack, bytes } = previewFromFile(file, { light: q.get('light') === '1' });
      // a key names its content for good: the browser may keep it
      return send(res, 200, pack, { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=86400, immutable', 'x-daedala-bytes': String(bytes) });
    }
    // a project's page: where it stands, building it, and a one-time link to it for a browser of this console
    if (path === '/api/page' && m === 'GET') {
      const root = projectDir(q.get('dir')), slug = slugOf(root), origin = viewOrigin(req);
      return sendJson(res, 200, { ok: true, slug, page: pageStatus(root), build: builds.view(root), url: origin && slug ? `${origin}/view/${encodeURIComponent(slug)}/` : null, served: !!boundViewPort, trust: trustReview(root) });
    }
    if (path === '/api/page/build' && m === 'POST') {
      const b = await readJson(req), root = projectDir(b.dir);
      trustedOr409(root, 'its page build');
      try { builds.start(root, { bake: b.bake === true ? true : b.bake === false ? false : 'auto' }); } catch (e) { throw new HttpError(400, e.code ?? 'no_page', e.message, e.hint); }
      return sendJson(res, 202, { ok: true, build: builds.view(root), cli: cliText(['build-page', ...(b.bake === true ? ['--bake'] : [])], { cwd: root }) });
    }
    // Opening a project's page from the console (the app's View): the page address serves only trusted projects' built
    // pages and never builds on its own, so this says what is needed first (trust, a build) or hands over a one-time
    // ticket for this browser and this project's page: { url }, { needsBuild, page, build } or { building, build }.
    if (path === '/api/view-ticket' && m === 'POST') {
      const b = await readJson(req, 4096);
      if (!who.device) throw new HttpError(400, 'needs_browser', 'A link to a page is for a browser signed in to the console.', 'Scripts can fetch a page with the token as a Bearer header.');
      const p = projectSlugs().find(x => x.slug === b.slug && !x.missing);
      if (!p) throw new HttpError(404, 'not_registered', `No registered project ${String(b.slug ?? '').slice(0, 80)}.`);
      const origin = viewOrigin(req);
      if (!origin) throw new HttpError(409, 'no_view', 'This console serves no project pages.', 'Start it without --no-view (and with --public-view-url behind a reverse proxy).');
      trustedOr409(p.dir, 'its page');
      const st = pageStatus(p.dir);
      if (!st.viewable) throw new HttpError(404, st.reason === 'no_dist' ? 'no_page' : st.reason ?? 'no_page', st.message, st.hint);
      const cur = builds.current(p.dir);
      if (cur && ['baking', 'building'].includes(cur.state)) return sendJson(res, 200, { ok: true, building: true, page: st, build: builds.view(p.dir) });
      // just built from these very files (a file the build touches can look newer than its output): as it is
      const fresh = cur?.state === 'done' && cur.after === st.newest && !!st.built;
      if (b.asIs !== true && !fresh && st.canBuild && (st.stale || !st.built)) return sendJson(res, 200, { ok: true, needsBuild: true, page: st, build: builds.view(p.dir) });
      if (!st.built) throw new HttpError(409, 'not_built', `${p.title ?? p.name}'s page is not built, and its daedala.json says how to build it nowhere (page.build).`, 'Build it yourself, or add page.build to daedala.json.');
      // the ticket in the fragment: never sent to a server, a proxy or a log (view.js redeems it with a same-origin POST)
      return sendJson(res, 200, { ok: true, url: `${origin}/~daedala/enter#t=${tickets.issue({ device: who.device.id, slug: p.slug })}` });
    }
    if (path === '/api/thumb' && m === 'GET') {
      // only the picture the project declares, inside the project, and only when it is one
      const root = projectDir(q.get('dir')), t = projectThumb(root);
      if (!t?.file || !t.exists || !THUMB_TYPES[t.format]) throw new HttpError(404, 'no_thumb', 'This project has no thumbnail.', 'Add "thumbnail": "thumbnail.jpg" (1280 x 720) to its daedala.json.');
      // the real path thumbnailInfo checked inside the project, opened as a plain file (never a link or a pipe put there since)
      let opened;
      try { opened = openPlainFile(t.file, { what: 'The thumbnail', real: true }); } catch { throw new HttpError(404, 'no_thumb', 'This project has no thumbnail.'); }
      res.writeHead(200, { ...SECURITY, 'content-type': THUMB_TYPES[t.format], 'cache-control': 'private, max-age=300', 'content-length': opened.size });
      createReadStream(null, { fd: opened.fd, end: Math.max(0, opened.size - 1) }).on('error', () => res.destroy()).pipe(res);
      return;
    }
    if (path === '/api/project-card' && m === 'GET') {
      const root = projectDir(q.get('dir'), { mustExist: false });
      const d = daedalaFor(existsSync(root) ? root : null);
      return sendJson(res, 200, { ok: true, card: projectCard(root), daedala: { dir: d.dir, version: d.version, own: d.own }, trust: existsSync(root) ? trustReview(root) : null, cooking: jobs.running().filter(j => j.root === root && j.kind !== 'internal').map(j => j.id) });
    }
    if (path === '/api/budgets' && m === 'GET') {
      const root = q.get('dir') ? projectDir(q.get('dir')) : null, d = daedalaFor(root);
      return sendJson(res, 200, { ok: true, daedala: { dir: d.dir, version: d.version, own: d.own }, ...benchBudgets(d.dir) });
    }
    if (path === '/api/bench' && m === 'POST') {
      const b = await readJson(req), root = b.dir ? projectDir(b.dir) : null;
      // a project's own Daedala (or its "cli" folder) holds its code: only a trusted project's benchmarks run
      if (root) trustedOr409(root, 'its benchmarks');
      const d = daedalaFor(root), dir = join(d.dir, 'test', 'bench');
      const files = benchBudgets(d.dir).available ? readdirSync(dir).filter(f => f.endsWith('.bench.js') && f !== 'hardsurface.bench.js').sort().map(f => join('test', 'bench', f)) : [];
      if (!files.length) throw new HttpError(404, 'no_benchmarks', `${d.dir} has no test/bench (an installed copy of Daedala does not ship them).`);
      const job = jobs.start({ argv: ['bench'], cwd: d.dir, root: null, copy: d, label: 'benchmarks (npm run test:bench)', kind: 'bench', exec: { cmd: process.execPath, args: ['--test', '--test-reporter=spec', ...files] },
        post: j => { if (j.result) j.result.measured = parseBenchOutput([...j.outputTail, ...(j.result.output ?? [])]); } });
      return sendJson(res, 202, { ok: true, job: jobs.view(job), cli: `cd ${d.dir} && npm run test:bench` });
    }
    throw new HttpError(404, 'no_route', `No API ${m} ${path}.`);
  }

  // /login?token=...: how older consoles signed a browser in, with the token in the URL (and so in history and proxy
  // logs). It is no longer taken: the page says how to sign in now. Nothing in the request is read.
  function login(req, res) {
    return send(res, 410, page('Daedala console: sign in', `<h1 style="font-weight:500">Sign-in links have changed</h1><p>This console no longer takes its token in a link. Open the console's address and sign in with a pairing code from <code>daedala console pair</code>, or open the one-time link <code>daedala console url</code> prints.</p>`), { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  }

  function serveStatic(req, res, url) {
    if (!['GET', 'HEAD'].includes(req.method)) return sendJson(res, 405, { ok: false, error: { code: 'method', message: 'Only GET here.' } });
    if (!existsSync(join(DIST, 'index.html'))) {
      return send(res, 503, page('Daedala console', '<h1 style="font-weight:500">The console\'s web files are missing</h1><p>This copy of Daedala has no <code>dist/console</code>. Build it: <code>cd console &amp;&amp; npm install &amp;&amp; npm run build</code>.</p>'), { 'content-type': 'text/html; charset=utf-8' });
    }
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { p = '/'; }
    let file = resolve(DIST, '.' + p);
    if (!(file === DIST || file.startsWith(DIST + sep))) file = join(DIST, 'index.html');
    let st = null;
    try { st = statSync(file); } catch { /* not a file */ }
    if (!st || st.isDirectory()) {
      if (extname(p)) return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
      file = join(DIST, 'index.html'); st = statSync(file);   // the app's own routes
    }
    const ext = extname(file), hashed = file.includes(`${sep}assets${sep}`);
    res.writeHead(200, { ...SECURITY, 'content-type': TYPES[ext] ?? 'application/octet-stream', 'content-length': st.size, 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  // the guide (docs/guide.md) holds no data: readable without signing in
  function guide(req, res) {
    const f = join(OWN_ROOT, 'docs', 'guide.md');
    if (!existsSync(f)) return send(res, 404, 'No guide in this copy of Daedala.', { 'content-type': 'text/plain; charset=utf-8' });
    return send(res, 200, req.method === 'HEAD' ? '' : readFileSync(f), { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-cache' });
  }

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const kind = url.pathname === '/login' ? 'login' : url.pathname === '/api/pair' ? 'pair' : url.pathname === '/guide.md' ? 'public' : url.pathname === '/api/thumb' && req.method === 'GET' ? 'thumb' : url.pathname.startsWith('/api/') || url.pathname === '/api' ? 'api' : 'static';
      devices.refresh();
      const cl = client(req);
      const who = checkRequest(req, { port: boundPort, allow: allowed(), names: ownNames(), token: tokens.get().token, devices, kind, publicOrigins: pub ? [pub] : [], proto: cl.protoKnown ? cl.proto : null });
      if (who.error) { const b = who.error; return sendJson(res, b.status, { ok: false, error: { code: b.code, message: b.message, ...(b.hint ? { hint: b.hint } : {}) } }); }
      if (kind === 'login') return login(req, res);
      if (kind === 'pair') return await pair(req, res);
      if (kind === 'public') return guide(req, res);
      if (kind === 'static') return serveStatic(req, res, url);
      if (who.device) devices.seen(who.device, clientIp(req));
      await api(req, res, url, who);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch { /* closed */ } return; }
      sendError(res, e instanceof HttpError ? e : { status: ERROR_STATUS[e?.code] ?? 500, code: e?.code && typeof e.code === 'string' ? e.code : 'crash', message: String(e?.message ?? e), hint: e?.hint, details: e?.details });
    }
  };
  const server = tls ? https.createServer({ cert: tls.cert, key: tls.key }, handler) : http.createServer(handler);
  server.keepAliveTimeout = 5000;
  await new Promise((res, rej) => {
    server.once('error', e => rej(e.code === 'EADDRINUSE' ? Object.assign(new Error(`Port ${port} on ${listen} is in use.`), { code: 'port_in_use', hint: `Another console (or program) has it: give --port <n>, or stop it.` }) : e.code === 'EADDRNOTAVAIL' ? Object.assign(new Error(`${listen} is not an address of this machine.`), { code: 'bad_listen', hint: 'Give 127.0.0.1 (this machine only), 0.0.0.0 (every interface) or one of its addresses.' }) : e));
    server.listen(port, listen, res);
  });
  boundPort = server.address().port;
  // the page address: same address, its own port, its own handler (view.js)
  let viewServer = null;
  if (viewPort !== null && viewPort !== false) {
    const handle = viewHandler({
      // the page address answers to its own names, the names given with --allow-host, and its own public URL's host (never
      // the console's public host: that is the console's)
      viewPort: () => boundViewPort, consolePort: () => boundPort, names: ownNames, allowed: () => [...extra(), ...(pubViewHost ? [pubViewHost] : [])],
      devices, token: () => tokens.get().token, builds, tickets, client,
      consoleOriginFor: req => {
        const h = splitHost(String(req.headers.host ?? '').toLowerCase()), proto = client(req).proto;
        // reached at the public page address: the console is at its public URL
        if (pub && pubViewHost && h && `${h.name}:${h.port ?? (proto === 'https' ? 443 : 80)}` === pubViewHost) { try { return new URL(pub).origin; } catch { /* below */ } }
        return h ? `${proto}://${h.name.includes(':') ? `[${h.name}]` : h.name}:${boundPort}` : null;
      },
    });
    viewServer = tls ? https.createServer({ cert: tls.cert, key: tls.key }, handle) : http.createServer(handle);
    viewServer.keepAliveTimeout = 5000;
    try {
      await new Promise((res, rej) => { viewServer.once('error', rej); viewServer.listen(viewPort, listen, res); });
    } catch (e) {
      server.closeAllConnections?.(); server.close();
      throw e.code === 'EADDRINUSE' ? Object.assign(new Error(`Port ${viewPort} on ${listen} (for project pages) is in use.`), { code: 'port_in_use', hint: 'Give --view-port <n>, or --no-view to serve no pages.' }) : e;
    }
    boundViewPort = viewServer.address().port;
  }
  const urls = consoleUrls({ listen, port: boundPort, tls: !!tls, publicUrl: pub });
  const viewUrls = boundViewPort ? consoleUrls({ listen, port: boundViewPort, tls: !!tls, publicUrl: pubView }) : [];
  const url = urls.find(u => u.kind === 'this machine')?.url ?? `http://localhost:${boundPort}/`;
  // where `daedala console url` and `pair` find it
  const rf = runFile();
  // (0600, by an exclusive temporary file renamed over it: a link at its name is replaced, never written through)
  if (runtimeFile) { try { ensureHome(); writeFileExclusive(fileIn(dirname(rf), basename(rf), { what: "The console's runtime file", box: null, real: false }), JSON.stringify({ pid: process.pid, port: boundPort, listen, tls: !!tls, publicUrl: pub, viewPort: boundViewPort, publicViewUrl: pubView, started }, null, 1) + '\n', { real: true, mode: 0o600 }); } catch { /* optional */ } }
  const dropRun = () => { try { if (runtimeFile && JSON.parse(readFileSync(rf, 'utf8')).pid === process.pid) rmSync(rf, { force: true }); } catch { /* gone */ } };
  process.once('exit', dropRun);
  const close = () => new Promise(res => {
    jobs.cancelAll(); dropRun();
    let n = viewServer ? 2 : 1;
    const one = () => { if (--n === 0) res(); };
    server.closeAllConnections?.(); server.close(one);
    if (viewServer) { viewServer.closeAllConnections?.(); viewServer.close(one); }
  });
  return { server, viewServer, port: boundPort, url, urls, viewPort: boundViewPort, viewUrls, mode, listen, jobs, builds, close, signinLink: (base = url) => signinLink(base, createSigninCode().code) };
}

