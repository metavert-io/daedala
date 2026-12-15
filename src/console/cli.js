// `daedala console`: start the console, sign browsers in, see and revoke them.
//
//   daedala console [--port 4430] [--listen <address>] [--public-url <url>] [--tls-cert f --tls-key f] [--open]
//                   [--view-port <n>] [--public-view-url <url>] [--no-view]
//   daedala console pair                     a pairing code for the sign-in page (10 minutes, one use)
//   daedala console url [--base <url>]       a one-time sign-in link (its code in the URL's fragment), for your own terminal
//   daedala console devices | revoke <id|all>
//   daedala console rotate                   a new token; every browser signs in again
//   daedala console allow <name> | disallow <name>
//
// Codes are printed whole only without --json; every --json result, and the server's log in JSON, mask them. The console's
// token is never printed, nor put in a URL or a process's arguments.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DaedalaError } from '../errors.js';
import { configFile, createPairingCode, createSigninCode, isLoopback, listDevices, loadConfig, mask, maskLink, revokeDevice, rotateToken, signinLink, splitHost } from './auth.js';
import { knownUrls } from './urls.js';
import { fileIn } from '../project/confine.js';
import { writeFileExclusive } from '../cache/writer.js';

export const CONSOLE_HELP = `daedala console: a web app for your Daedala projects

  daedala console [--port 4430]              serve it on this machine only (127.0.0.1), until Ctrl-C
                  [--listen <address>]       server mode: listen on another address too (0.0.0.0: every interface,
                                             or one of this machine's addresses) so other machines can open it
                  [--public-url <url>]       the address a reverse proxy gives it (https://console.example.com);
                                             links use it, and its host is allowed
                  [--tls-cert f --tls-key f] serve HTTPS itself (PEM files)
                  [--allow-host <name>]      also answer to this host name (repeatable)
                  [--view-port <n>]          the port of the page address, where projects' pages are served
                                             (/view/<project>/): the console's port + 1 by default
                  [--public-view-url <url>]  the page address a reverse proxy gives it (--no-view: serve no pages)
                  [--open]                   open it in your browser
  daedala console pair                       a pairing code: type it on the console's sign-in page (10 minutes, once)
  daedala console url [--base <url>]         a one-time sign-in link for each address (10 minutes, once; keep it to yourself)
  daedala console devices                    the browsers signed in; revoke <id|all> signs one (or all) out
  daedala console rotate                     a new token, and every browser signs in again
  daedala console allow <name>               keep a host name in console.json; disallow <name> removes it

  Sign-in needs no password: a browser without a session shows a sign-in page that asks for a pairing code, or opens a
  one-time link (its code is in the link's #fragment, which no server or proxy sees). Every request is checked: its
  Host (this machine's names, or allowed ones), its Origin (against CSRF) and its session (a cookie, and a key only the
  console's own pages hold).
  Over plain HTTP on a network, sessions can be read by others on that network: put an HTTPS reverse proxy in front
  (Caddy, nginx, Tailscale serve, a tunnel) with --public-url, or pass --tls-cert and --tls-key.

  Project pages are served on the page address, apart from the console (another port of the same host), so a page's
  scripts can never call the console's API. A page opens from the console (View): it is built first when it is out of
  date, and the browser gets a session for that page alone. Only trusted projects' pages are served. Behind a reverse
  proxy, publish that port as well and give its address with --public-view-url.`;

const usage = m => Object.assign(new DaedalaError('usage', m, { hint: 'Run `daedala console --help`.' }), { exitCode: 2 });
// is a person reading this output on a terminal (not a service writing it to a log)?
const interactive = () => !!process.stdout.isTTY;

// Open the console in the browser, signed in: a one-time link, never on a command line (where `ps` shows it to every user
// here). It goes into a small page in a private folder (0700, the page 0600) that sends the browser on; the browser is
// given only that page's path, and the page is deleted soon after.
function openSignedIn(link) {
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'daedala-open-'));
    const file = join(dir, 'open.html'), to = JSON.stringify(link).replace(/</g, '\\u003c');
    writeFileSync(file, `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Daedala console</title><script>location.replace(${to})</script><p>Opening the Daedala console…</p>`, { mode: 0o600, flag: 'wx' });
    const opener = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]] : ['xdg-open', [file]];
    spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref();
    setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }, 120e3).unref();
  } catch { try { if (dir) rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
}

function parse(argv) {
  const a = { _: [], allow: [] };
  const VAL = ['--port', '--base', '--concurrency', '--listen', '--public-url', '--tls-cert', '--tls-key', '--view-port', '--public-view-url'];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--help' || x === '-h') a.help = true;
    else if (x === '--json') a.json = true;
    else if (x === '--open') a.open = true;
    else if (x === '--no-view') a.noView = true;
    else if (VAL.includes(x)) { if (i + 1 >= argv.length) throw usage(`${x} needs a value`); a[x.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i]; }
    else if (x === '--allow-host') { if (i + 1 >= argv.length) throw usage('--allow-host needs a host name'); a.allow.push(argv[++i]); }
    else if (x.startsWith('--')) throw usage(`unknown option ${x} for console`);
    else a._.push(x);
  }
  return a;
}

const checkHost = h => { const x = splitHost(h); if (!x || !/^[a-z0-9.:-]+$/.test(x.name)) throw usage(`'${h}' is not a host name (e.g. console.example.com, or name:port)`); return h.toLowerCase(); };
const checkUrl = u => { try { const x = new URL(u); if (!['http:', 'https:'].includes(x.protocol)) throw new Error(); return x.origin + x.pathname.replace(/\/+$/, ''); } catch { throw usage(`'${u}' is not a URL (e.g. https://console.example.com)`); } };

function editConfig(fn) {
  const cfg = loadConfig(), file = configFile();
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  fn(raw);
  // (0600, by an exclusive temporary file at a name no one can guess, renamed over it: never through a link)
  writeFileExclusive(fileIn(dirname(file), basename(file), { what: "The console's config", box: null, real: false }), JSON.stringify(raw, null, 1) + '\n', { real: true, mode: 0o600 });
  return { ...cfg, ...raw };
}

// "open one of these and enter the code": the addresses, public first
const listUrls = urls => urls.map(u => `  ${u.url}${u.kind === 'public' ? '  (public)' : u.kind === 'network' ? '  (on the network)' : ''}`).join('\n');
const plainWarning = (listen, tls) => (!isLoopback(listen) && !tls ? `Warning: this console serves plain HTTP on ${listen}. Anyone on the same network can read sessions and pairing codes in transit. Put an HTTPS reverse proxy in front of it (Caddy, nginx, Tailscale serve, a cloud tunnel) and give its address with --public-url, or pass --tls-cert and --tls-key.` : null);

export async function consoleMain(argv, { out }) {
  const a = parse(argv);
  const [sub] = a._;
  if (a.help) { out(a, { ok: true, help: CONSOLE_HELP }, CONSOLE_HELP); return 0; }
  const port = a.port !== undefined ? Number(a.port) : undefined;
  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port < 65536)) throw usage('--port must be a port number');
  const publicUrl = a.publicUrl !== undefined ? checkUrl(a.publicUrl) : undefined;
  const viewPort = a.viewPort !== undefined ? Number(a.viewPort) : undefined;
  if (viewPort !== undefined && !(Number.isInteger(viewPort) && viewPort >= 0 && viewPort < 65536)) throw usage('--view-port must be a port number');
  if (a.noView && (viewPort !== undefined || a.publicViewUrl !== undefined)) throw usage('--no-view serves no pages: leave out --view-port and --public-view-url');
  const publicViewUrl = a.publicViewUrl !== undefined ? checkUrl(a.publicViewUrl) : undefined;

  if (sub === 'url') {
    // one one-time code, on each address the console answers on: whichever link is opened first signs that browser in.
    // The code is in the link's #fragment, which the browser never sends to a server (or a proxy, or its logs).
    const k = knownUrls({ port, publicUrl }), c = createSigninCode();
    const bases = a.base ? [{ url: `${checkUrl(a.base)}/`, kind: 'given' }] : k.urls;
    const links = bases.map(b => ({ ...b, link: signinLink(b.url, c.code) }));
    // the whole links only on a terminal; --json (agents, logs) gets them masked
    out(a, { ok: true, running: k.running, expires: c.expires, links: links.map(l => ({ url: l.url, kind: l.kind, link: maskLink(l.link) })), note: 'The code is masked here; run `daedala console url` without --json in your own terminal for the links. `daedala console pair` gives a short code instead.' },
      links.map(l => `${l.link}${l.kind === 'public' ? '  (public)' : l.kind === 'network' ? '  (on the network)' : ''}`).join('\n') + `\n(one link works once, within 10 minutes)` + (k.running ? '' : '\n(the console is not running: start it with `daedala console`)'));
    return 0;
  }
  if (sub === 'pair') {
    const c = createPairingCode(), k = knownUrls({ port, publicUrl });
    out(a, { ok: true, code: `${c.formatted.slice(0, 2)}…`, expires: c.expires, running: k.running, urls: k.urls, note: 'The code is masked here; run `daedala console pair` without --json in your own terminal.' },
      `Pairing code: ${c.formatted}  (good for 10 minutes, once)\nOpen the console and enter it on the sign-in page:\n${listUrls(k.urls)}${k.running ? '' : '\n(the console is not running: start it with `daedala console`)'}`);
    return 0;
  }
  if (sub === 'devices') {
    const list = listDevices();
    out(a, { ok: true, devices: list }, list.length ? list.map(d => `${d.id}  ${d.name.padEnd(20)} signed in ${d.created.slice(0, 16).replace('T', ' ')} by ${d.via === 'pair' ? 'pairing code' : 'link'}, last seen ${d.lastSeen.slice(0, 16).replace('T', ' ')}${d.ip ? ` from ${d.ip}` : ''}`).join('\n') : 'No browsers are signed in.');
    return 0;
  }
  if (sub === 'revoke') {
    const id = a._[1];
    if (!id) throw usage('console revoke needs a device id (daedala console devices) or all');
    const n = revokeDevice(id);
    if (!n && id !== 'all') throw new DaedalaError('no_device', `No signed-in browser has the id ${id}.`, { hint: '`daedala console devices` lists them.' });
    out(a, { ok: true, revoked: n }, `signed out ${n} browser${n === 1 ? '' : 's'}`);
    return 0;
  }
  if (sub === 'rotate') {
    const cfg = rotateToken(), n = revokeDevice('all');
    out(a, { ok: true, token: mask(cfg.token), file: cfg.file, revoked: n }, `new token ${mask(cfg.token)} in ${cfg.file}; ${n} browser${n === 1 ? '' : 's'} signed out (sign in again with \`daedala console pair\`)`);
    return 0;
  }
  if (sub === 'allow' || sub === 'disallow') {
    if (!a._[1]) throw usage(`console ${sub} needs a host name`);
    const h = checkHost(a._[1]);
    const cfg = editConfig(raw => { const list = Array.isArray(raw.allowHosts) ? raw.allowHosts : []; raw.allowHosts = sub === 'allow' ? [...new Set([...list, h])] : list.filter(x => x.toLowerCase() !== h); });
    out(a, { ok: true, allowHosts: cfg.allowHosts, file: cfg.file }, `allowed hosts: ${cfg.allowHosts.join(', ') || 'none (this machine\'s own names only)'}`);
    return 0;
  }
  if (sub) throw usage(`unknown console command '${sub}' (pair, url, devices, revoke, rotate, allow, disallow)`);

  const allow = a.allow.map(checkHost), listen = a.listen ?? '127.0.0.1';
  if ((a.tlsCert === undefined) !== (a.tlsKey === undefined)) throw usage('--tls-cert and --tls-key go together');
  let tls = null;
  if (a.tlsCert) { try { tls = { cert: readFileSync(a.tlsCert), key: readFileSync(a.tlsKey) }; } catch (e) { throw new DaedalaError('not_found', `Could not read the TLS files: ${e.message}`, { hint: 'Give PEM files: --tls-cert cert.pem --tls-key key.pem.' }); } }
  const { startConsole } = await import('./server.js');
  let c;
  const p0 = port ?? 4430;
  try { c = await startConsole({ port: p0, listen, allow, publicUrl, tls, concurrency: a.concurrency !== undefined ? Math.max(1, Number(a.concurrency) || 2) : 2, viewPort: a.noView ? null : viewPort ?? (p0 ? p0 + 1 : 0), publicViewUrl: publicViewUrl ?? null }); } catch (e) {
    if (['port_in_use', 'bad_listen'].includes(e.code)) throw new DaedalaError(e.code, e.message, { hint: e.hint });
    throw e;
  }
  const cfg = loadConfig(), hosts = [...new Set([...allow, ...cfg.allowHosts])], warning = plainWarning(listen, tls);
  // a live code only on a terminal: output that goes to a file (a service's log, a pipe) would keep a working credential
  const code = interactive() && !a.json ? createPairingCode() : null;
  out(a, { ok: true, mode: c.mode, listen, port: c.port, urls: c.urls, viewPort: c.viewPort, viewUrls: c.viewUrls, allowHosts: hosts, token: mask(cfg.token), pairing: code ? { code: `${code.formatted.slice(0, 2)}…`, expires: code.expires } : { how: 'daedala console pair' }, ...(warning ? { warning } : {}), pid: process.pid },
    [`daedala console (${c.mode === 'local' ? 'this machine only' : `server mode, listening on ${listen}`}) on:`, listUrls(c.urls),
      ...(c.viewPort ? [`project pages (/view/<project>/) on port ${c.viewPort}${c.viewUrls.some(u => u.kind === 'public') ? `, ${c.viewUrls.find(u => u.kind === 'public').url}` : ''}`] : ['project pages: off (--no-view)']),
      code ? `sign in a browser with the pairing code ${code.formatted} (good for 10 minutes, once); \`daedala console pair\` makes another${process.stdin.isTTY ? ', or press Enter here' : ''}`
        : 'sign in a browser with a pairing code: run `daedala console pair` where the console runs',
      ...(warning ? [warning] : []), 'Ctrl-C stops it'].join('\n'));
  if (a.open) openSignedIn(c.signinLink(c.urls.find(u => u.kind === 'this machine')?.url));
  let onLine = null;
  if (process.stdin.isTTY && interactive() && !a.json) {
    onLine = () => { const p = createPairingCode(); process.stdout.write(`pairing code ${p.formatted} (10 minutes, once)\n`); };
    process.stdin.on('data', onLine);
  }
  await new Promise(res => {
    const stop = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); if (onLine) { process.stdin.off('data', onLine); process.stdin.pause(); } c.close().then(res); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  });
  return 0;
}
