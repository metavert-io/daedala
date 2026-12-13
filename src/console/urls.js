// The addresses a console answers on, for what people read: `daedala console url` and `pair`, and the server's own start-up
// message. Never 127.0.0.1 alone: localhost on this machine; in server mode this machine's names and addresses on the
// network; and a reverse proxy's public URL when one is configured (--public-url, or "publicUrl" in console.json).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname, networkInterfaces } from 'node:os';
import { daedalaHome } from '../project/home.js';
import { inferHosts, isLoopback } from './auth.js';

// <daedala home>/console-run.json: the running console's { pid, port, listen, tls, publicUrl }, while it runs
export const runFile = () => join(daedalaHome(), 'console-run.json');
export function readRun() {
  try {
    const r = JSON.parse(readFileSync(runFile(), 'utf8'));
    process.kill(r.pid, 0);   // still running?
    return r;
  } catch { return null; }
}

const withSlash = u => (u.endsWith('/') ? u : `${u}/`);
// [{ url, kind: 'public' | 'this machine' | 'network' }], the public one first
export function consoleUrls({ listen = '127.0.0.1', port = 4430, tls = false, publicUrl = null, interfaces = networkInterfaces(), host = hostname() } = {}) {
  const scheme = tls ? 'https' : 'http', out = [];
  if (publicUrl) { try { const u = new URL(publicUrl); out.push({ url: withSlash(u.origin + u.pathname.replace(/\/+$/, '')), kind: 'public' }); } catch { /* a bad URL is reported where it is given */ } }
  out.push({ url: `${scheme}://localhost:${port}/`, kind: 'this machine' });
  if (!isLoopback(listen)) {
    for (const n of inferHosts(listen, { interfaces, host })) {
      if (['localhost', '127.0.0.1', '::1'].includes(n) || /^127\./.test(n) || /^fe80:/i.test(n)) continue;   // loopback and link-local
      if (!n.includes('.') && !n.includes(':') && n !== String(host).toLowerCase()) continue;
      out.push({ url: `${scheme}://${n.includes(':') ? `[${n}]` : n}:${port}/`, kind: 'network' });
    }
  }
  return out.filter((x, i) => out.findIndex(y => y.url === x.url) === i);
}

// what `url` and `pair` describe: the running console's addresses, else the default one's
export function knownUrls({ port, publicUrl } = {}) {
  const run = readRun();
  let cfgPublic = null;
  try { cfgPublic = JSON.parse(readFileSync(join(daedalaHome(), 'console.json'), 'utf8')).publicUrl ?? null; } catch { /* none */ }
  if (run && (port === undefined || run.port === port)) return { running: true, ...run, urls: consoleUrls({ ...run, publicUrl: publicUrl ?? run.publicUrl }) };
  return { running: false, port: port ?? 4430, listen: '127.0.0.1', urls: consoleUrls({ port: port ?? 4430, publicUrl: publicUrl ?? cfgPublic }) };
}

// The page address (view.js): the console's port + 1 unless given; what `daedala view` prints links on. [] when the
// running console serves no pages (--no-view).
export const defaultViewPort = port => (port ? port + 1 : 0);
export function knownViewUrls() {
  const run = readRun();
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(join(daedalaHome(), 'console.json'), 'utf8')); } catch { /* none */ }
  if (run) return { running: true, viewPort: run.viewPort ?? null, urls: run.viewPort ? consoleUrls({ listen: run.listen, port: run.viewPort, tls: run.tls, publicUrl: run.publicViewUrl ?? null }) : [] };
  const viewPort = defaultViewPort(4430);
  return { running: false, viewPort, urls: consoleUrls({ port: viewPort, publicUrl: cfg.publicViewUrl ?? null }) };
}
