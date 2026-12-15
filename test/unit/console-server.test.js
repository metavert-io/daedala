// The console's server: the token and its file, the Host, Origin and cross-site checks, sign-in, API parity with the CLI,
// jobs with their events and cancellation, the log stream and the geometry preview. Always in a temporary DAEDALA_HOME.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

process.env.DAEDALA_HOME = tempDir();
delete process.env.DAEDALA_SOURCE;
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const { startConsole } = await import('../../src/console/server.js');
const { loadConfig, mask, hostAllowed, originAllowed, safeNext, checkRequest, cookieName } = await import('../../src/console/auth.js');
const { classify } = await import('../../src/console/runner.js');

const cli = (args, opts = {}) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, DAEDALA_SOURCE: '' }, ...opts });
  return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return null; } })() };
};

let c, base, token, proj;
const H = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
const api = async (path, { method = 'GET', body, headers } = {}) => {
  const r = await fetch(base + path, { method, headers: headers ?? H(), body: body === undefined ? undefined : JSON.stringify(body) });
  const ct = r.headers.get('content-type') ?? '';
  return { status: r.status, headers: r.headers, json: ct.includes('json') ? await r.json() : null, buf: ct.includes('json') ? null : Buffer.from(await r.arrayBuffer()) };
};
const runApi = argv => api('/api/run', { method: 'POST', body: { argv } });

// read server-sent events until stop(events) says so
async function sse(path, stop, { timeout = 20000 } = {}) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeout);
  const r = await fetch(base + path, { headers: { authorization: `Bearer ${token}` }, signal: ac.signal });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  const events = [];
  let buf = '';
  try {
    for await (const chunk of r.body) {
      buf += Buffer.from(chunk).toString('utf8');
      let k;
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, k); buf = buf.slice(k + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1];
        if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
        if (stop(events)) { ac.abort(); return events; }
      }
    }
  } catch (e) { if (e.name !== 'AbortError') throw e; } finally { clearTimeout(t); }
  return events;
}

before(async () => {
  const root = tempDir();
  proj = join(root, 'alpha');
  assert.equal(cli(['init', proj, '--yes', '--json']).code, 0);
  // a bake that waits, to cancel
  const m = JSON.parse(readFileSync(join(proj, 'daedala.json'), 'utf8'));
  m.bakes = [{ name: 'slow', run: `"${process.execPath}" -e "setTimeout(() => {}, 60000)"` }];
  writeFileSync(join(proj, 'daedala.json'), JSON.stringify(m, null, 2));
  // the test's own project, changed by the test (a bake added): trusted again, as its author would
  assert.equal(cli(['project', 'trust', proj, '--yes', '--json']).code, 0);
  const cooked = cli(['cook', join(proj, 'scenes', 'start.ts'), '--json']);
  assert.equal(cooked.code, 0, cooked.err);
  c = await startConsole({ port: 0 });
  base = c.url.replace(/\/$/, '');
  token = loadConfig().token;
});
after(async () => { await c?.close(); });

test('the token: 43 characters in console.json (mode 0600), never printed; `console url` prints one-time links instead', () => {
  const cfg = loadConfig();
  assert.ok(cfg.token.length >= 40);
  assert.equal(statSync(cfg.file).mode & 0o777, 0o600);
  assert.ok(!mask(cfg.token).includes(cfg.token.slice(4, 12)));
  const json = cli(['console', 'url', '--port', String(c.port), '--json']);
  assert.equal(json.code, 0);
  assert.ok(!json.out.includes(cfg.token), '--json must not print the token');
  assert.match(json.json.links[0].link, /#signin=.{4}…/);
  const plain = cli(['console', 'url', '--port', String(c.port)]);
  assert.ok(!plain.out.includes(cfg.token), 'the token is never in a link');
  // the code is in the fragment, which a browser never sends: no query string, no token
  assert.match(plain.out, new RegExp(`^http://localhost:${c.port}/#signin=[A-Za-z0-9_-]{43}`), plain.out);
  assert.ok(!plain.out.includes('127.0.0.1'), 'links never assume 127.0.0.1');
  const proxied = cli(['console', 'url', '--base', 'https://my-mac.example.ts.net:8458']);
  assert.match(proxied.out, /^https:\/\/my-mac\.example\.ts\.net:8458\/#signin=/);
});

test('hosts and origins: local names on the console\'s port, extra names only when allowed', () => {
  const o = { port: 4430, allow: ['my-mac.example.ts.net'] };
  assert.ok(hostAllowed('127.0.0.1:4430', o)); assert.ok(hostAllowed('localhost:4430', o));
  assert.ok(!hostAllowed('127.0.0.1:5173', o)); assert.ok(!hostAllowed('evil.example', o)); assert.ok(!hostAllowed('', o));
  // a local name without a port is port 80 or 443, not the console's (audit finding 15)
  assert.ok(!hostAllowed('localhost', o)); assert.ok(hostAllowed('localhost', { port: 443 }));
  assert.ok(hostAllowed('my-mac.example.ts.net', o)); assert.ok(hostAllowed('my-mac.example.ts.net:8458', o));
  assert.ok(originAllowed('http://127.0.0.1:4430', o)); assert.ok(!originAllowed('http://127.0.0.1:4431', o));
  assert.ok(!originAllowed('https://evil.example', o)); assert.ok(!originAllowed('file://x', o));
  // an allowed name: the Origin must be the very origin the request came to (its Host), not another port or scheme of it
  const h = { ...o, host: 'my-mac.example.ts.net:8458' };
  assert.ok(originAllowed('https://my-mac.example.ts.net:8458', h));
  assert.ok(!originAllowed('http://my-mac.example.ts.net:8080', h), 'another web app on the same host');
  assert.ok(!originAllowed('https://my-mac.example.ts.net', h), 'the same host on 443');
  assert.ok(!originAllowed('https://my-mac.example.ts.net:8458', o), 'an allowed name without its port, and no Host to compare');
  // a public URL is an exact origin, scheme and port included
  const pub = { port: 4430, allow: ['box.example:443'], host: '127.0.0.1:4430', publicOrigins: ['https://box.example'] };
  assert.ok(originAllowed('https://box.example', pub)); assert.ok(originAllowed('https://box.example:443', pub));
  assert.ok(!originAllowed('http://box.example', pub)); assert.ok(!originAllowed('https://box.example:8443', pub));
  assert.ok(hostAllowed('my-mac.example.ts.net:8458', { port: 4430, allow: ['my-mac.example.ts.net:8458'] }));
  assert.ok(!hostAllowed('my-mac.example.ts.net:9999', { port: 4430, allow: ['my-mac.example.ts.net:8458'] }));
  assert.ok(hostAllowed('box.example', { port: 4430, allow: ['box.example:443'] }), 'a Host without its default port');
  assert.equal(safeNext('/p/x'), '/p/x'); assert.equal(safeNext('//evil.example'), '/'); assert.equal(safeNext('https://evil.example'), '/'); assert.equal(safeNext('/\\evil.example'), '/');
  // a cookie alone, on a POST with no Origin: refused
  const req = { method: 'POST', headers: { host: '127.0.0.1:4430', cookie: `${cookieName(4430)}=tok` } };
  assert.equal(checkRequest(req, { port: 4430, allow: [], token: 'tok', kind: 'api' }).error.code, 'no_origin');
  // the console's token as a cookie (what an older console set) is no session at all
  req.headers.origin = 'http://127.0.0.1:4430';
  assert.equal(checkRequest(req, { port: 4430, allow: [], token: 'tok', kind: 'api' }).error.code, 'signed_out');
});

test('requests are refused without the token, from another host, origin or site', async () => {
  assert.equal((await api('/api/session', { headers: {} })).status, 401);
  assert.equal((await api('/api/session', { headers: { authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await api('/api/session', { headers: { authorization: `Bearer ${token.slice(0, -1)}x` } })).status, 401);
  // DNS rebinding: another Host
  const rebind = await new Promise(res => {
    import('node:http').then(({ request }) => {
      const r = request({ host: '127.0.0.1', port: c.port, path: '/api/session', headers: { host: `evil.example:${c.port}`, authorization: `Bearer ${token}` } }, x => { let s = ''; x.on('data', d => { s += d; }); x.on('end', () => res({ status: x.statusCode, body: JSON.parse(s) })); });
      r.end();
    });
  });
  assert.equal(rebind.status, 421); assert.equal(rebind.body.error.code, 'bad_host');
  const cross = await api('/api/run', { method: 'POST', body: { argv: ['version'] }, headers: { ...H(), origin: 'https://evil.example' } });
  assert.equal(cross.status, 403); assert.equal(cross.json.error.code, 'bad_origin');
  const site = await api('/api/session', { headers: { ...H(), 'sec-fetch-site': 'cross-site' } });
  assert.equal(site.status, 403);
  // the static app needs no token, but the Host check still applies
  const page = await fetch(base + '/');
  assert.ok([200, 503].includes(page.status));
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
});

test('sign-in: the token in a URL signs nobody in; a one-time link (code in the fragment) gives a cookie and a key, both needed', async () => {
  // the old token link: refused whatever it holds, and it says how to sign in now
  for (const t of ['wrong', token]) {
    const old = await fetch(`${base}/login?token=${encodeURIComponent(t)}&next=/p/alpha`, { redirect: 'manual' });
    assert.equal(old.status, 410); assert.equal(old.headers.get('set-cookie'), null); assert.match(await old.text(), /daedala console url/);
  }
  // `console url`'s link: the app posts the fragment's code to /api/pair
  const link = cli(['console', 'url', '--port', String(c.port)]).out.split('\n')[0], code = /#signin=([A-Za-z0-9_-]+)/.exec(link)[1];
  const ok = await fetch(`${base}/api/pair`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0' }, body: JSON.stringify({ code }) });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie'), { key, device } = await ok.json();
  assert.match(cookie, new RegExp(`^${cookieName(c.port)}=`)); assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/);
  assert.equal(device.via, 'link'); assert.ok(key.length >= 40);
  assert.equal((await fetch(`${base}/api/pair`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).status, 401, 'once');
  const value = cookie.split(';')[0];
  // the cookie alone is not a session: every other server on this host name gets it (audit finding 8)
  assert.equal((await fetch(`${base}/api/session`, { headers: { cookie: value } })).status, 401);
  assert.equal((await fetch(`${base}/api/session`, { headers: { cookie: value, 'x-daedala-key': 'x'.repeat(43) } })).status, 401);
  const s = await fetch(`${base}/api/session`, { headers: { cookie: value, 'x-daedala-key': key } });
  assert.equal(s.status, 200);
  const sj = await s.json();
  assert.ok(!JSON.stringify(sj).includes(token), 'the session never shows the token');
  assert.ok(!JSON.stringify(sj).includes(key), 'nor the key');
  // ...except for a thumbnail, which an <img> asks for with the cookie only
  assert.notEqual((await fetch(`${base}/api/thumb?dir=${encodeURIComponent(proj)}`, { headers: { cookie: value } })).status, 401);
  // the cookie and key with the console's Origin may POST; without an Origin they may not
  assert.equal((await fetch(`${base}/api/run`, { method: 'POST', headers: { cookie: value, 'x-daedala-key': key, 'content-type': 'application/json', origin: base }, body: JSON.stringify({ argv: ['version'] }) })).status, 200);
  assert.equal((await fetch(`${base}/api/run`, { method: 'POST', headers: { cookie: value, 'x-daedala-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ argv: ['version'] }) })).status, 403);
});

test('API parity: /api/run gives the same JSON as the CLI', async () => {
  for (const argv of [['project', 'list'], ['project', 'show', proj], ['history', '--project', proj], ['cache', '--project', proj], ['outputs', '--project', proj], ['params', '--project', proj], ['version'], ['find', 'noise']]) {
    const viaApi = await runApi(argv);
    assert.equal(viaApi.status, 200, JSON.stringify(viaApi.json));
    const viaCli = cli([...argv, '--json']);
    assert.deepEqual(viaApi.json.result, viaCli.json, `${argv.join(' ')}: the API and the CLI differ`);
    assert.equal(viaApi.json.code, viaCli.code);
    assert.equal(viaApi.json.cli, `daedala ${argv.map(a => (/^[A-Za-z0-9_\-+=.,/:@%^]+$/.test(a) ? a : `'${a}'`)).join(' ')}`);
  }
  // errors too, as the CLI's { ok: false, error }
  const e = await runApi(['describe', 'no_such_op']);
  assert.equal(e.json.ok, false); assert.equal(e.json.result.error.code, 'unknown_op'); assert.deepEqual(e.json.result, cli(['describe', 'no_such_op', '--json']).json);
  // a long command runs as a job, with the same JSON
  const g = await runApi(['graph', join(proj, 'scenes', 'start.ts')]);
  assert.equal(g.json.via, 'in-process');
  const cook = await runApi(['cook', join(proj, 'scenes', 'start.ts')]);
  assert.equal(cook.json.via, 'process'); assert.ok(cook.json.job);
  const cookCli = cli(['cook', join(proj, 'scenes', 'start.ts'), '--json']).json;
  for (const k of ['ok', 'graph', 'targets', 'cooked', 'cached']) assert.deepEqual(cook.json.result[k], cookCli[k]);
  assert.deepEqual(cook.json.result.nodes.map(n => [n.name, n.key, n.cached]), cookCli.nodes.map(n => [n.name, n.key, n.cached]));
  // console actions are logged as source console
  const log = (await runApi(['log', '--project', proj, '--source', 'console'])).json.result;
  assert.ok(log.events.some(e2 => e2.type === 'cook.end' && e2.source === 'console' && !e2.agent));
});

test('refused here: the console, mcp, --follow; trusting a plugin needs confirm', async () => {
  for (const argv of [['console'], ['mcp'], ['log', '--follow']]) { const r = await runApi(argv); assert.equal(r.status, 400); assert.equal(r.json.error.code, 'not_here'); }
  const t = await runApi(['plugin', 'trust', 'x', '--project', proj]);
  assert.equal(t.status, 409); assert.equal(t.json.error.code, 'needs_confirm');
  assert.equal(classify(['plugin', 'add', 'github:a/b', '--trust']).needsConfirm, true);
  assert.equal(classify(['plugin', 'add', 'github:a/b']).needsConfirm, false);
  assert.equal(classify(['cook', 'x.ts']).long, true); assert.equal(classify(['params', 'set', 'a=1']).loads, false);
  assert.equal((await api('/api/run', { method: 'POST', body: { argv: 'version' } })).status, 400);
});

test('jobs stream their progress from the log and end with the CLI\'s JSON', async () => {
  const r = await api('/api/jobs', { method: 'POST', body: { argv: ['cook', join(proj, 'scenes', 'start.ts'), '--force'], kind: 'cook' } });
  assert.equal(r.status, 202);
  const id = r.json.job.id;
  const events = await sse(`/api/jobs/${id}/events`, ev => ev.some(e => e.event === 'end'));
  const job = events.filter(e => e.event === 'job').map(e => e.data);
  assert.deepEqual(job.filter(e => e.type === 'state').map(e => e.state).filter(s => s !== 'queued'), ['running', 'done']);
  const logged = job.filter(e => e.type === 'log').map(e => e.event);
  assert.ok(logged.some(e => e.type === 'cook.start'), 'cook.start reaches the job');
  assert.ok(logged.filter(e => e.type === 'node').length >= 8, 'every node reaches the job');
  assert.ok(logged.every(e => e.source === 'console'));
  const result = job.find(e => e.type === 'result');
  assert.equal(result.result.ok, true); assert.equal(result.result.cooked, 8);
  const last = job.filter(e => e.type === 'log').at(-1);
  assert.ok(last.progress.done >= 8);
  // listed, with its result
  const view = (await api(`/api/jobs/${id}`)).json.job;
  assert.equal(view.state, 'done'); assert.ok(view.run);
});

test('cancel: a running bake and the script it started are stopped, and the log says so', async () => {
  const r = await api('/api/jobs', { method: 'POST', body: { argv: ['bake', 'slow', '--project', proj], kind: 'bake' } });
  const id = r.json.job.id;
  // wait until the bake has started (its bake.start reaches the job)
  await sse(`/api/jobs/${id}/events`, ev => ev.some(e => e.event === 'job' && e.data.type === 'log' && e.data.event.type === 'bake.start'));
  const pid = (await api(`/api/jobs/${id}`)).json.job.pid;
  const scriptPids = execFileSync('pgrep', ['-g', String(pid)], { encoding: 'utf8' }).trim().split('\n').map(Number).filter(p => p !== pid);
  assert.ok(scriptPids.length >= 1, 'the bake started its script in the job\'s process group');
  const t0 = Date.now();
  const cancel = await api(`/api/jobs/${id}/cancel`, { method: 'POST', body: {} });
  assert.equal(cancel.json.cancelled, true);
  const ended = await sse(`/api/jobs/${id}/events`, ev => ev.some(e => e.event === 'end'));
  assert.equal(ended.find(e => e.event === 'end').data.state, 'cancelled');
  assert.ok(Date.now() - t0 < 6000, 'cancelling takes seconds, not the bake\'s minute');
  const alive = p => { try { process.kill(p, 0); return true; } catch { return false; } };
  await new Promise(res => setTimeout(res, 300));
  assert.ok(![pid, ...scriptPids].some(alive), 'the job and its script are gone');
  const log = (await runApi(['log', '--project', proj, '--type', 'cancel'])).json.result.events;
  assert.ok(log.some(e => e.type === 'cancel' && e.job === id && e.source === 'console'));
  // the server kept answering while the bake ran, and does now
  assert.equal((await api('/api/session')).status, 200);
});

test('the log stream: events appended by any process arrive as server-sent events', async () => {
  const got = sse(`/api/log/stream?dir=${encodeURIComponent(proj)}`, ev => ev.some(e => e.event === 'log' && e.data.event.type === 'cook.end'));
  await new Promise(res => setTimeout(res, 400));
  cli(['cook', join(proj, 'scenes', 'start.ts'), '--json']);
  const events = await got;
  assert.ok(events.some(e => e.event === 'ready'));
  const end = events.find(e => e.event === 'log' && e.data.event.type === 'cook.end');
  assert.equal(end.data.dir, proj); assert.equal(end.data.event.source, 'cli');
  assert.equal((await api(`/api/log/stream?dir=${encodeURIComponent('/etc')}`)).status, 404, 'only registered projects');
});

test('graph state and the geometry preview of a cooked node', async () => {
  const g = (await api(`/api/graph-state?dir=${encodeURIComponent(proj)}&scene=scenes/start.ts`)).json;
  assert.equal(g.ok, true);
  assert.equal(g.state.graph, 'start');
  assert.equal(g.state.nodes.rocks.state, 'cached'); assert.ok(g.state.nodes.rocks.bytes > 0); assert.ok(g.state.nodes.rocks.ms >= 0);
  assert.equal(g.state.lastCook.ok, true);
  const key = g.state.nodes.rocks.key;
  const geo = await api(`/api/geometry?dir=${encodeURIComponent(proj)}&scene=scenes/start.ts&key=${key}`);
  assert.equal(geo.status, 200);
  assert.equal(geo.buf.toString('latin1', 0, 4), 'DPV1');
  const hl = geo.buf.readUInt32LE(4), header = JSON.parse(geo.buf.toString('utf8', 8, 8 + hl));
  assert.ok(header.points > 1000); assert.ok(header.tris > 1000); assert.equal(header.bounds.length, 6);
  // a heightfield becomes a grid mesh
  const hf = await api(`/api/geometry?dir=${encodeURIComponent(proj)}&scene=scenes/start.ts&key=${g.state.nodes.hills.key}`);
  const hh = JSON.parse(hf.buf.toString('utf8', 8, 8 + hf.buf.readUInt32LE(4)));
  assert.ok(hh.tris > 0); assert.equal(hh.fields[0].kind, 'height');
  assert.equal((await api(`/api/geometry?dir=${encodeURIComponent(proj)}&scene=scenes/start.ts&key=${'0'.repeat(16)}`)).json.error.code, 'not_cooked');
  assert.equal((await api(`/api/geometry?dir=${encodeURIComponent(proj)}&scene=scenes/start.ts&key=../../etc`)).status, 400);
  assert.equal((await api(`/api/graph-state?dir=${encodeURIComponent(proj)}&scene=../../etc/passwd`)).status, 400);
  const card = (await api(`/api/project-card?dir=${encodeURIComponent(proj)}`)).json;
  assert.equal(card.card.checks.failed, 0); assert.ok(card.card.checks.passed >= 2); assert.ok(card.card.cache.entries > 0);
});

test('static files stay inside dist/console', async () => {
  const r = await fetch(`${base}/..%2f..%2fpackage.json`);
  assert.notEqual(r.status, 500);
  const text = await r.text();
  assert.ok(!text.includes('"name": "daedala"'), 'nothing outside dist/console is served');
  if (existsSync(fileURLToPath(new URL('../../dist/console/index.html', import.meta.url)))) assert.match(await (await fetch(`${base}/p/alpha/graph`)).text(), /<div id="root">/);
});
