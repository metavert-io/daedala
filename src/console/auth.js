// The console's session token and the checks every request passes: Host (against DNS rebinding), Origin and Sec-Fetch-Site
// (against cross-site requests), then a session: a signed-in browser's device (a cookie and, sent by the app's own code,
// the device's key), or the console's token as an Authorization: Bearer header (scripts).
//
// The token lives in <daedala home>/console.json (mode 0600), with any extra host names the console answers to:
//   { "version": 1, "token": "<43 characters>", "created": "<ISO>", "allowHosts": ["my-mac.tailnet.ts.net"] }
// It never goes into a URL: browsers sign in with a pairing code, or a one-time sign-in link whose code is in the URL's
// fragment (never sent to a server, a proxy or a log). `daedala console url` prints such links.
//
// Why a key besides the cookie: a cookie belongs to a host name, not a port, so every other server on localhost (a
// project's dev server, another user's) receives the console's cookie. The key lives in the console app's own storage
// (its origin: this port only) and goes in a header only the app's code adds; the cookie alone opens nothing but the
// project thumbnails.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { hostname, networkInterfaces } from 'node:os';
import { daedalaHome, ensureHome } from '../project/home.js';
import { DaedalaError } from '../errors.js';
import { fileIn } from '../project/confine.js';
import { writeFileExclusive } from '../cache/writer.js';

export const CONFIG = 'console.json';
export const configFile = () => join(daedalaHome(), CONFIG);
export const LOCAL_HOSTS = ['127.0.0.1', 'localhost'];

export const newToken = () => randomBytes(32).toString('base64url');
// 'Ab3d…' and its length: enough to tell two tokens apart, never enough to use one
export const mask = t => (t ? `${t.slice(0, 4)}…(${t.length} chars)` : '(none)');
// a URL with its token masked, for logs and --json
export const maskUrl = u => String(u).replace(/([?&]token=)([^&#]+)/, (_, k, t) => k + mask(decodeURIComponent(t)));

// A private file in Daedala's home (0600, the home 0700): by an exclusive temporary file at a name no one can guess, 0600
// from the start, renamed over it; never through a link, and never a temporary file another writer shares (two requests to
// the console). The home is named from its setting and resolved here, the first time.
function writePrivate(file, text, what) {
  ensureHome();
  writeFileExclusive(fileIn(dirname(file), basename(file), { what, box: null, real: false }), text, { real: true, mode: 0o600 });
}
const writeConfig = (file, cfg) => writePrivate(file, JSON.stringify(cfg, null, 1) + '\n', "The console's config");

// Read console.json, making it (with a new token) when it is missing or has no token. Its mode is put back to 0600 when
// something widened it.
export function loadConfig({ create = true } = {}) {
  const file = configFile();
  let cfg = null;
  if (existsSync(file)) {
    try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
      throw new DaedalaError('bad_console_config', `${file} is not valid JSON: ${e.message}`, { hint: 'Delete it; `daedala console` makes a new one (with a new token).' });
    }
    try { if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600); } catch { /* best effort */ }
  }
  if (!cfg || typeof cfg !== 'object') cfg = {};
  if (typeof cfg.token !== 'string' || cfg.token.length < 30) {
    if (!create) return { file, token: null, allowHosts: [], publicUrl: null, publicViewUrl: null };
    cfg = { version: 1, ...cfg, token: newToken(), created: new Date().toISOString() };
    writeConfig(file, cfg);
  }
  const allowHosts = Array.isArray(cfg.allowHosts) ? cfg.allowHosts.filter(h => typeof h === 'string' && h.trim()).map(h => h.trim().toLowerCase()) : [];
  const url = k => (typeof cfg[k] === 'string' && /^https?:\/\//.test(cfg[k]) ? cfg[k] : null);
  return { file, token: cfg.token, created: cfg.created ?? null, allowHosts, publicUrl: url('publicUrl'), publicViewUrl: url('publicViewUrl') };
}

// A new token: every browser signed in with the old one has to sign in again.
export function rotateToken() {
  const file = configFile();
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none, or broken: start over */ }
  cfg = { version: 1, ...cfg, token: newToken(), created: new Date().toISOString() };
  writeConfig(file, cfg);
  return loadConfig();
}

// The token as it is on disk now, re-read at most every two seconds (so `daedala console rotate` takes effect at once).
export class TokenSource {
  constructor() { this.checked = 0; this.mtime = 0; this.cfg = loadConfig(); }
  get() {
    const now = Date.now();
    if (now - this.checked > 2000) {
      this.checked = now;
      try { const m = statSync(this.cfg.file).mtimeMs; if (m !== this.mtime) { this.mtime = m; this.cfg = loadConfig(); } } catch { this.cfg = loadConfig(); }
    }
    return this.cfg;
  }
}

const digest = s => createHash('sha256').update(String(s)).digest();
export const sameToken = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length > 0 && timingSafeEqual(digest(a), digest(b));

// ------------------------------------------------------------------ hosts and origins
// 'host', 'host:port', '[::1]:port' -> { name, port }
export function splitHost(h) {
  const s = String(h ?? '').trim().toLowerCase();
  if (!s) return null;
  const m = s.match(/^\[([^\]]+)\](?::(\d+))?$/) ?? s.match(/^([^:]+)(?::(\d+))?$/);
  return m ? { name: m[1], port: m[2] ? Number(m[2]) : null } : null;
}

const DEFAULT_PORT = { 'http:': 80, 'https:': 443 };
// names: this console's own names and addresses (inferHosts), answered on its own port (a Host without a port only when
// that port is 80 or 443); allow: extra names from --allow-host and console.json ('name' on any port, 'name:port' on that
// one), and the public URLs' hosts as 'name:port'.
export function hostAllowed(hostHeader, { port, allow = [], names = LOCAL_HOSTS }) {
  const h = splitHost(hostHeader);
  if (!h) return false;
  if (names.includes(h.name)) return h.port === port || (h.port === null && (port === 80 || port === 443));
  return allow.some(a => { const x = splitHost(a); return x && x.name === h.name && (x.port === null || x.port === h.port || (h.port === null && (x.port === 80 || x.port === 443))); });
}

// 'https://Name:443/x' -> 'https://name:443' (the port always written), or null
export function normalOrigin(u) {
  try { const x = new URL(u); if (!DEFAULT_PORT[x.protocol]) return null; return `${x.protocol}//${x.hostname.toLowerCase()}:${x.port || DEFAULT_PORT[x.protocol]}`; } catch { return null; }
}

// An Origin header the console takes: the very origin the request was addressed to (its Host, which must be allowed:
// the page that sent it was served from there), or a public URL's origin exactly (a proxy that rewrites Host). Another
// port or scheme of an allowed host is another site's. Without a Host to compare (a direct call), one of the console's
// own names on its port, or an allowed 'name:port'.
// proto: the request's own scheme when it is known (TLS, a trusted proxy's header, a direct connection): the Origin must
// have it too, and a Host without a port means that scheme's port.
export function originAllowed(origin, { port, allow = [], names = LOCAL_HOSTS, host = null, publicOrigins = [], proto = null }) {
  let u;
  try { u = new URL(origin); } catch { return false; }
  if (!DEFAULT_PORT[u.protocol]) return false;
  if (publicOrigins.map(normalOrigin).includes(normalOrigin(u))) return true;
  const h = splitHost(u.host);
  if (!h) return false;
  const p = h.port ?? DEFAULT_PORT[u.protocol];
  if (host !== null && host !== undefined) {
    if (proto && u.protocol !== `${proto}:`) return false;
    const r = splitHost(host);
    return !!r && r.name === h.name && (r.port ?? DEFAULT_PORT[proto ? `${proto}:` : u.protocol]) === p && hostAllowed(host, { port, allow, names });
  }
  if (names.includes(h.name)) return p === port;
  return allow.some(a => { const x = splitHost(a); return x && x.name === h.name && x.port !== null && x.port === p; });
}

export function cookieName(port) { return `daedala_console_${port}`; }
export function readCookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const k = part.indexOf('=');
    if (k > 0 && part.slice(0, k).trim() === name) { try { return decodeURIComponent(part.slice(k + 1).trim()); } catch { return null; } }
  }
  return null;
}

export const KEY_HEADER = 'x-daedala-key';
// Every check for one request. Returns { error } (status, code, message, hint) or { device, bearer }.
// kind: 'static' and 'public' (the app's files, the guide: Host only), 'login' (an old token link: Host only), 'pair'
// (the sign-in form: Host, Origin and site, no session), 'thumb' (a project's thumbnail, for <img>: all of that, and a
// device's cookie is enough), 'api' (all of that and a session: a device's cookie and its key, or the token as Bearer).
export function checkRequest(req, { port, allow = [], names = LOCAL_HOSTS, token, devices = null, kind, publicOrigins = [], proto = null }) {
  if (!hostAllowed(req.headers.host, { port, allow, names })) {
    return { error: { status: 421, code: 'bad_host', message: `This console does not answer to the host '${String(req.headers.host ?? '').slice(0, 100)}'.`, hint: 'Open it by one of the addresses `daedala console url` prints; behind a reverse proxy, start it with --public-url <url> (or --allow-host <name>).' } };
  }
  if (kind === 'static' || kind === 'login' || kind === 'public') return {};
  const origin = req.headers.origin, site = req.headers['sec-fetch-site'];
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (origin === 'null') return { error: { status: 403, code: 'bad_origin', message: 'Requests from an opaque origin are refused.' } };
  if (origin !== undefined && !originAllowed(origin, { port, allow, names, host: req.headers.host, publicOrigins, proto })) {
    return { error: { status: 403, code: 'bad_origin', message: `Requests from ${String(origin).slice(0, 100)} are refused.`, hint: 'Only the console\'s own pages may call its API.' } };
  }
  if (site === 'cross-site') return { error: { status: 403, code: 'cross_site', message: 'Cross-site requests are refused.' } };
  // same-site is another origin of this host: a project's page on the console's page address (another port) is one
  if (site === 'same-site') return { error: { status: 403, code: 'other_origin', message: 'Requests from another origin of this host are refused.', hint: 'Only the console\'s own pages may call its API; project pages are served apart from it.' } };
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim();
  // a browser always sends Origin with a POST: a request that changes something with no Origin is not from the console's
  // pages (scripts use Authorization)
  if (unsafe && origin === undefined && !bearer) return { error: { status: 403, code: 'no_origin', message: 'A request that changes something needs an Origin header (or an Authorization header).' } };
  if (kind === 'pair') return {};
  if (bearer) return sameToken(bearer, token) ? { bearer: true } : { error: signedOut() };
  const cookie = readCookie(req.headers.cookie, cookieName(port));
  const device = cookie && devices ? devices.find(cookie) : null;
  if (!device) return { error: signedOut() };
  if (kind === 'thumb') return { device };
  // the cookie alone is not a session: every other server on this host name receives it (see the top of this file)
  const key = req.headers[KEY_HEADER];
  if (typeof key === 'string' && devices.keyOk(device, key)) return { device };
  return { error: { ...signedOut(), ...(device.keyHash ? {} : { message: 'This browser signed in to an older console: sign it in again.' }) } };
}
const signedOut = () => ({ status: 401, code: 'signed_out', message: 'This browser is not signed in to the console.', hint: 'Run `daedala console pair` where the console runs and type the code here, or open the one-time link `daedala console url` prints.' });

// a path to go to after signing in: only a path on this console
export function safeNext(next) {
  const n = String(next ?? '/');
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') && !/[\r\n]/.test(n) ? n : '/';
}

// ------------------------------------------------------------------ devices: one session per signed-in browser
// <daedala home>/console-devices.json (mode 0600): { version: 1, devices: [{ id, hash (sha256 of the session secret, never
// the secret), keyHash (sha256 of its key), name, created, lastSeen, ip, via: 'pair' | 'link' }] }. A browser's cookie
// holds its secret, the console app's storage its key (sent as the x-daedala-key header); revoking a device ends its
// session at once. A device from before keys (no keyHash) signs in again.
export const devicesFile = () => join(daedalaHome(), 'console-devices.json');
const sha = s => createHash('sha256').update(String(s)).digest('hex');

function readJsonFile(file, fallback) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } }
const writeSecret = (file, obj) => writePrivate(file, JSON.stringify(obj, null, 1) + '\n', "The console's sign-ins");

export class Devices {
  constructor() { this.dirty = false; this.load(); }
  load() { const j = readJsonFile(devicesFile(), null); this.list = Array.isArray(j?.devices) ? j.devices : []; try { this.mtime = statSync(devicesFile()).mtimeMs; } catch { this.mtime = 0; } }
  // another process (`daedala console revoke`) may have changed the file
  refresh() { try { const m = statSync(devicesFile()).mtimeMs; if (m !== this.mtime) this.load(); } catch { if (this.list.length) this.load(); } }
  save() { writeSecret(devicesFile(), { version: 1, devices: this.list }); try { this.mtime = statSync(devicesFile()).mtimeMs; } catch { /* written */ } this.dirty = false; }
  create({ name, ip, via }) {
    const secret = randomBytes(32).toString('base64url'), key = randomBytes(32).toString('base64url'), now = new Date().toISOString();
    const d = { id: randomBytes(4).toString('hex'), hash: sha(secret), keyHash: sha(key), name: String(name ?? 'A browser').slice(0, 80), created: now, lastSeen: now, ip: ip ?? null, via };
    this.list.push(d); this.save();
    return { device: d, secret, key };
  }
  keyOk(d, key) {
    if (typeof d?.keyHash !== 'string' || typeof key !== 'string' || key.length < 30) return false;
    const a = Buffer.from(d.keyHash), b = Buffer.from(sha(key));
    return a.length === b.length && timingSafeEqual(a, b);
  }
  find(secret) {
    if (typeof secret !== 'string' || secret.length < 30) return null;
    const h = Buffer.from(sha(secret));
    return this.list.find(d => d.hash.length === h.length && timingSafeEqual(Buffer.from(d.hash), h)) ?? null;
  }
  // last seen moves on at most once a minute on disk
  seen(d, ip) { const now = Date.now(); if (now - Date.parse(d.lastSeen) > 60e3) { d.lastSeen = new Date(now).toISOString(); if (ip) d.ip = ip; this.save(); } }
  revoke(id) { const n = this.list.length; this.list = id === 'all' ? [] : this.list.filter(d => d.id !== id); if (this.list.length !== n) { this.save(); return n - this.list.length; } return 0; }
  view(d, current) { const { hash, keyHash, ...rest } = d; return { ...rest, ...(current ? { current: true } : {}) }; }
}
export const listDevices = () => { const d = new Devices(); return d.list.map(x => d.view(x)); };
export const revokeDevice = id => new Devices().revoke(id);

// "Chrome on macOS" from a user agent
export function deviceName(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl\//.test(ua) ? 'curl' : 'A browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null;
  return os ? `${b} on ${os}` : b;
}

// ------------------------------------------------------------------ pairing: a short code instead of a password
// `daedala console pair` (or the console's own terminal) makes a code of 8 letters and digits, good for 10 minutes and
// one use; a browser that types it on the sign-in page gets a device session. Only their hashes are kept, in
// <daedala home>/console-pairing.json (mode 0600). 30^8 codes, and the server allows a few wrong tries per address and per
// ten minutes, so guessing one is hopeless.
export const pairingFile = () => join(daedalaHome(), 'console-pairing.json');
export const PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';   // no 0/O, 1/I/L, U: easy to read and type
export const PAIR_TTL = 10 * 60e3;
export const normalizeCode = c => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const formatCode = c => `${c.slice(0, 4)}-${c.slice(4)}`;

export function createPairingCode({ now = Date.now(), ttl = PAIR_TTL } = {}) {
  let code = '';
  // rejection sampling: bytes under 240 (8 x 30) map evenly onto the alphabet
  while (code.length < 8) for (const b of randomBytes(16)) if (b < 240 && code.length < 8) code += PAIR_ALPHABET[b % 30];
  const j = readJsonFile(pairingFile(), { codes: [] });
  const codes = (Array.isArray(j.codes) ? j.codes : []).filter(c => c.expires > now);
  codes.push({ hash: sha(code), created: now, expires: now + ttl });
  writeSecret(pairingFile(), { version: 1, codes: codes.slice(-20) });
  return { code, formatted: formatCode(code), expires: new Date(now + ttl).toISOString() };
}

// A one-time sign-in link's code: long and random (nobody types it), good for 10 minutes and one use, kept as a hash with
// the pairing codes. It goes in a link's fragment (#signin=<code>), which browsers never send to a server.
export const LINK_CODE = /^[A-Za-z0-9_-]{40,64}$/;
export function createSigninCode({ now = Date.now(), ttl = PAIR_TTL } = {}) {
  const code = randomBytes(32).toString('base64url');
  const j = readJsonFile(pairingFile(), { codes: [] });
  const codes = (Array.isArray(j.codes) ? j.codes : []).filter(c => c.expires > now);
  codes.push({ hash: sha(code), created: now, expires: now + ttl, kind: 'link' });
  writeSecret(pairingFile(), { version: 1, codes: codes.slice(-20) });
  return { code, expires: new Date(now + ttl).toISOString() };
}
export const signinLink = (base, code) => `${String(base).replace(/\/?$/, '/')}#signin=${code}`;
// a sign-in link with its code masked, for --json and logs
export const maskLink = u => String(u).replace(/(#signin=)([A-Za-z0-9_-]+)/, (_, k, c) => k + mask(c));

// true when the code is a live one (it is then used up): a pairing code (8 letters and digits, any case, dashes
// ignored) or a sign-in link's code (exactly as printed)
export function redeemPairingCode(input, { now = Date.now() } = {}) {
  const raw = String(input ?? ''), code = LINK_CODE.test(raw) ? raw : normalizeCode(raw);
  if (code.length !== 8 && !LINK_CODE.test(code)) return false;
  const j = readJsonFile(pairingFile(), { codes: [] }), h = Buffer.from(sha(code));
  const live = (Array.isArray(j.codes) ? j.codes : []).filter(c => c.expires > now);
  const hit = live.find(c => typeof c.hash === 'string' && c.hash.length === h.length && timingSafeEqual(Buffer.from(c.hash), h));
  if (hit || live.length !== (j.codes ?? []).length) writeSecret(pairingFile(), { version: 1, codes: live.filter(c => c !== hit) });
  return !!hit;
}

// Wrong tries: at most `perIp` per client and `total` overall in each `windowMs`; then 429 until the window passes. The
// overall cap is high (guessing a live code is hopeless well below it) and never holds back this machine itself
// (exempt: a request from loopback that no proxy forwarded), so nobody elsewhere can lock its owner out.
export class Attempts {
  constructor({ perIp = 5, total = 200, windowMs = 10 * 60e3 } = {}) { Object.assign(this, { perIp, total, windowMs }); this.fails = []; }
  prune(now) { this.fails = this.fails.filter(f => now - f.t < this.windowMs); }
  blocked(ip, now = Date.now(), { exempt = false } = {}) {
    this.prune(now);
    const mine = this.fails.filter(f => f.ip === ip);
    if (mine.length >= this.perIp) return Math.ceil((mine[0].t + this.windowMs - now) / 1000);
    if (!exempt && this.fails.length >= this.total) return Math.ceil((this.fails[0].t + this.windowMs - now) / 1000);
    return 0;
  }
  fail(ip, now = Date.now()) { this.fails.push({ ip, t: now }); }
}

// ------------------------------------------------------------------ where the console is reachable
export const isLoopback = a => ['127.0.0.1', '::1', 'localhost'].includes(String(a)) || /^127\./.test(String(a));

// Who sent a request and how: { ip, key, proto, protoKnown, forwarded, peer }. X-Forwarded-For and -Proto are believed
// only from a proxy on this machine (the connection comes from loopback) and only when one is configured (proxied: a public
// URL or an allowed host); otherwise anyone could claim https, or another address. The client is the LAST address in
// X-Forwarded-For: the one our proxy added (whatever came before it, the client wrote). key: what wrong codes are counted
// by, apart for forwarded and direct requests, so nothing sent through the proxy counts against this machine itself.
// proto is known (protoKnown) with TLS, from a trusted X-Forwarded-Proto, or on a direct connection (http); a request from
// our proxy that does not say leaves it unknown.
export function clientOf(req, { proxied = false, tls = false } = {}) {
  const peer = String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
  const trust = proxied && isLoopback(peer);
  const xff = req.headers['x-forwarded-for'], forwarded = trust && xff !== undefined;
  const ip = forwarded ? String(xff).split(',').map(x => x.trim()).filter(Boolean).pop() ?? 'unknown' : peer;
  const xfp = trust ? String(req.headers['x-forwarded-proto'] ?? '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean).pop() : undefined;
  const proto = tls ? 'https' : xfp === 'https' ? 'https' : 'http';
  return { ip, key: `${forwarded ? 'via' : 'direct'}:${ip}`, proto, protoKnown: tls || !trust || !!xfp, forwarded, peer };
}

// The names and addresses a console listening on `listen` answers to: always localhost and the loopback addresses; in
// server mode (any other address) also this machine's name, name.local and the addresses of its interfaces (all of them
// for 0.0.0.0 or ::, else just the one it listens on).
export function inferHosts(listen, { interfaces = networkInterfaces(), host = hostname() } = {}) {
  const names = new Set(['localhost', '127.0.0.1', '::1']);
  if (isLoopback(listen)) return [...names];
  const h = String(host || '').toLowerCase();
  if (h) { names.add(h); if (!h.endsWith('.local')) names.add(`${h}.local`); names.add(h.split('.')[0]); }
  const all = listen === '0.0.0.0' || listen === '::';
  for (const list of Object.values(interfaces ?? {})) for (const i of list ?? []) {
    if (!i?.address) continue;
    const a = i.address.toLowerCase().replace(/%.*$/, '');
    if (all || a === String(listen).toLowerCase()) names.add(a);
  }
  if (!all) names.add(String(listen).toLowerCase());
  return [...names];
}
