// The console's second round and the core changes under it: pairing codes and devices, server mode's hosts and links,
// the registry (real paths, git worktrees, tidy, temporary folders), project thumbnails, the catalog, the guide, comparing
// two versions of a graph, a project's own command line (the manifest's cli) and long --json answers through a pipe.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { tempDir, trusted } from './helpers.js';

process.env.DAEDALA_HOME = tempDir();
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const auth = await import('../../src/console/auth.js');
const { consoleUrls } = await import('../../src/console/urls.js');
const { startConsole } = await import('../../src/console/server.js');
const reg = await import('../../src/project/registry.js');
const { imageInfo, thumbnailInfo } = await import('../../src/project/thumbnail.js');
const { validateManifest } = await import('../../src/project/manifest.js');
const { searchCatalog, buildCatalog } = await import('../../src/cli/catalog.js');
const cli = (args, opts = {}) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 64e6, ...opts }); return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return null; } })() }; };
const put = (root, files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), text); } };
const SCENE = "import { graph } from 'daedala';\nexport default graph('s', g => { g.grid('a', {}); });\n";

// ------------------------------------------------------------------ pairing and devices
test('pairing codes: 8 characters from an easy alphabet, single use, expire after 10 minutes', () => {
  const now = Date.now(), c = auth.createPairingCode({ now });
  assert.match(c.code, /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{8}$/);
  assert.equal(c.formatted, `${c.code.slice(0, 4)}-${c.code.slice(4)}`);
  assert.equal(statSync(auth.pairingFile()).mode & 0o777, 0o600);
  assert.ok(!readFileSync(auth.pairingFile(), 'utf8').includes(c.code), 'only hashes are stored');
  assert.equal(auth.redeemPairingCode('WRONGCOD', { now }), false);
  assert.equal(auth.redeemPairingCode(c.formatted.toLowerCase(), { now }), true, 'any case, with the dash');
  assert.equal(auth.redeemPairingCode(c.code, { now }), false, 'used up');
  const old = auth.createPairingCode({ now });
  assert.equal(auth.redeemPairingCode(old.code, { now: now + 10 * 60e3 + 1 }), false, 'expired');
  const codes = new Set(Array.from({ length: 50 }, () => auth.createPairingCode().code));
  assert.equal(codes.size, 50);
});

test('wrong tries are limited per address and in total; the overall cap never locks out this machine itself', () => {
  const a = new auth.Attempts({ perIp: 3, total: 5, windowMs: 1000 }), t = 1e6;
  for (let i = 0; i < 3; i++) { assert.equal(a.blocked('1.1.1.1', t), 0); a.fail('1.1.1.1', t); }
  assert.ok(a.blocked('1.1.1.1', t) > 0, 'one address');
  assert.equal(a.blocked('2.2.2.2', t), 0);
  a.fail('2.2.2.2', t); a.fail('3.3.3.3', t);
  assert.ok(a.blocked('4.4.4.4', t) > 0, 'in total');
  assert.equal(a.blocked('127.0.0.1', t, { exempt: true }), 0, 'the machine itself, not through a proxy (audit finding 21)');
  assert.equal(a.blocked('1.1.1.1', t + 1001), 0, 'the window passes');
  assert.equal(new auth.Attempts().total, 200, 'the default overall cap is high');
});

test('behind a proxy: X-Forwarded-For and -Proto are believed only from loopback, and only when a proxy is configured', () => {
  const req = (peer, h = {}) => ({ socket: { remoteAddress: peer }, headers: h });
  // the client is the LAST address: the one our proxy added; what came before it the client wrote (round 2, finding 6)
  const fwd = { 'x-forwarded-for': '6.6.6.6, 100.64.1.2', 'x-forwarded-proto': 'https' };
  assert.deepEqual(auth.clientOf(req('127.0.0.1', fwd), { proxied: true }), { ip: '100.64.1.2', key: 'via:100.64.1.2', proto: 'https', protoKnown: true, forwarded: true, peer: '127.0.0.1' });
  assert.deepEqual(auth.clientOf(req('127.0.0.1', fwd), { proxied: false }), { ip: '127.0.0.1', key: 'direct:127.0.0.1', proto: 'http', protoKnown: true, forwarded: false, peer: '127.0.0.1' });
  assert.deepEqual(auth.clientOf(req('192.168.1.9', fwd), { proxied: true }), { ip: '192.168.1.9', key: 'direct:192.168.1.9', proto: 'http', protoKnown: true, forwarded: false, peer: '192.168.1.9' });
  assert.equal(auth.clientOf(req('::ffff:192.168.1.9'), { tls: true }).proto, 'https');
  // a forged '127.0.0.1' (or an empty list) through the proxy counts apart from this machine itself
  for (const xff of ['127.0.0.1', ',', '']) {
    const c = auth.clientOf(req('127.0.0.1', { 'x-forwarded-for': xff }), { proxied: true });
    assert.equal(c.forwarded, true); assert.ok(c.key.startsWith('via:'), c.key);
  }
  // from our proxy without -Proto, the scheme is not known (the Origin's is not checked against a guess)
  assert.equal(auth.clientOf(req('127.0.0.1', { 'x-forwarded-for': '1.2.3.4' }), { proxied: true }).protoKnown, false);
});

test('a scheme the request is known to have is the one its Origin must have (round 2, finding 10)', () => {
  const o = { port: 4430, allow: ['console.example.com:443'], host: 'console.example.com' };
  assert.ok(auth.originAllowed('https://console.example.com', { ...o, proto: 'https' }));
  assert.ok(!auth.originAllowed('http://console.example.com', { ...o, proto: 'https' }), 'plain http to an https console');
  assert.ok(!auth.originAllowed('https://localhost:4430', { port: 4430, host: 'localhost:4430', proto: 'http' }));
  assert.ok(auth.originAllowed('http://localhost:4430', { port: 4430, host: 'localhost:4430', proto: 'http' }));
});

test('wrong codes sent through the proxy, even claiming to be 127.0.0.1, never lock out this machine itself (round 2, finding 6)', async () => {
  const home = process.env.DAEDALA_HOME;
  process.env.DAEDALA_HOME = tempDir();
  const c = await startConsole({ port: 0, viewPort: null, runtimeFile: false, allow: ['box.example'] });
  const base = `http://localhost:${c.port}`, origin = { origin: base, 'content-type': 'application/json' };
  try {
    for (let i = 0; i < 6; i++) await fetch(`${base}/api/pair`, { method: 'POST', headers: { ...origin, 'x-forwarded-for': '127.0.0.1' }, body: '{"code":"AAAA-AAAA"}' });
    assert.equal((await fetch(`${base}/api/pair`, { method: 'POST', headers: { ...origin, 'x-forwarded-for': '127.0.0.1' }, body: '{"code":"AAAA-AAAA"}' })).status, 429, 'the forwarded client is limited');
    const code = auth.createPairingCode().code;
    assert.equal((await fetch(`${base}/api/pair`, { method: 'POST', headers: origin, body: JSON.stringify({ code }) })).status, 200, 'this machine, straight to the console, still signs in');
  } finally { await c.close(); process.env.DAEDALA_HOME = home; }
});

test('the console: pair a browser, list it, revoke it; wrong codes are refused, then rate-limited', async () => {
  const c = await startConsole({ port: 0, runtimeFile: false });
  const base = `http://localhost:${c.port}`, origin = { origin: base, 'content-type': 'application/json' };
  try {
    // signed out: the sign-in page is the app itself; the API says so
    assert.equal((await fetch(`${base}/api/session`)).status, 401);
    const code = auth.createPairingCode().code;
    const ok = await fetch(`${base}/api/pair`, { method: 'POST', headers: { ...origin, 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130.0' }, body: JSON.stringify({ code }) });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0], { key } = await ok.json(), me = { cookie, 'x-daedala-key': key };
    assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    const s = await (await fetch(`${base}/api/session`, { headers: me })).json();
    assert.equal(s.device.name, 'Chrome on macOS'); assert.equal(s.mode, 'local');
    // a second device, by a one-time link (its code in the fragment: the app posts it)
    const link = auth.createSigninCode().code;
    const phoneIn = await fetch(`${base}/api/pair`, { method: 'POST', headers: { ...origin, 'user-agent': 'Mozilla/5.0 (iPhone) Safari/604.1' }, body: JSON.stringify({ code: link }) });
    const phoneMe = { cookie: phoneIn.headers.get('set-cookie').split(';')[0], 'x-daedala-key': (await phoneIn.json()).key };
    const list = (await (await fetch(`${base}/api/devices`, { headers: me })).json()).devices;
    assert.equal(list.length, 2); assert.equal(list.find(d => d.current).via, 'pair'); assert.ok(list.some(d => d.name === 'Safari on iOS' && d.via === 'link'));
    assert.ok(!JSON.stringify(list).includes('hash'), 'no hashes leave the server');
    // revoke the phone: its session stops working at once
    const phone = list.find(d => d.via === 'link');
    assert.equal((await fetch(`${base}/api/devices/${phone.id}/revoke`, { method: 'POST', headers: { ...me, origin: base } })).status, 200);
    assert.equal((await fetch(`${base}/api/session`, { headers: phoneMe })).status, 401);
    assert.equal(cli(['console', 'devices', '--json']).json.devices.length, 1);
    // the token as a cookie (what the console set before devices) is no session any more
    const token = auth.loadConfig().token;
    const legacy = await fetch(`${base}/api/session`, { headers: { cookie: `${auth.cookieName(c.port)}=${encodeURIComponent(token)}` } });
    assert.equal(legacy.status, 401); assert.equal(legacy.headers.get('set-cookie'), null);
    // pairing needs the console's own Origin; wrong codes, then too many
    assert.equal((await fetch(`${base}/api/pair`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"code":"AAAA-AAAA"}' })).status, 403);
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push((await fetch(`${base}/api/pair`, { method: 'POST', headers: origin, body: JSON.stringify({ code: 'AAAA-AAAA' }) })).status);
    assert.deepEqual(tries.slice(0, 5), [401, 401, 401, 401, 401]); assert.equal(tries[5], 429);
    const good = auth.createPairingCode().code;
    assert.equal((await fetch(`${base}/api/pair`, { method: 'POST', headers: origin, body: JSON.stringify({ code: good }) })).status, 429, 'locked even for a right code until the window passes');
    // the CLI's revoke reaches the running console
    assert.equal(cli(['console', 'revoke', 'all', '--json']).code, 0);
    assert.equal((await fetch(`${base}/api/session`, { headers: me })).status, 401);
    // the guide is public: it holds no data
    const g = await fetch(`${base}/guide.md`);
    assert.equal(g.status, 200); assert.match(g.headers.get('content-type'), /text\/markdown/); assert.match(await g.text(), /^# The Daedala guide/);
  } finally { await c.close(); }
});

test('server mode: hosts are worked out from the machine; links never assume 127.0.0.1', () => {
  const interfaces = { lo0: [{ address: '127.0.0.1' }, { address: '::1' }], en0: [{ address: '192.168.1.20' }, { address: 'fe80::1%en0' }, { address: 'fd7a:115c::5' }] };
  assert.deepEqual(auth.inferHosts('127.0.0.1', { interfaces, host: 'mini' }).sort(), ['127.0.0.1', '::1', 'localhost']);
  const all = auth.inferHosts('0.0.0.0', { interfaces, host: 'Mini.lan' });
  for (const h of ['mini.lan', 'mini.lan.local', 'mini', '192.168.1.20', 'fd7a:115c::5', 'localhost']) assert.ok(all.includes(h), h);
  const one = auth.inferHosts('192.168.1.20', { interfaces, host: 'mini' });
  assert.ok(one.includes('192.168.1.20')); assert.ok(!one.includes('fd7a:115c::5'));
  const names = all, o = { port: 4430, allow: [], names };
  assert.ok(auth.hostAllowed('192.168.1.20:4430', o)); assert.ok(auth.hostAllowed('mini.lan.local:4430', o)); assert.ok(auth.hostAllowed('[fd7a:115c::5]:4430', o));
  assert.ok(!auth.hostAllowed('192.168.1.20:5173', o)); assert.ok(!auth.hostAllowed('evil.example:4430', o));
  assert.ok(auth.originAllowed('http://192.168.1.20:4430', o)); assert.ok(!auth.originAllowed('http://192.168.1.21:4430', o));
  assert.ok(auth.originAllowed('http://192.168.1.20:4430', { ...o, host: '192.168.1.20:4430' })); assert.ok(!auth.originAllowed('http://mini.lan:4430', { ...o, host: '192.168.1.20:4430' }));
  // a reverse proxy's public URL: its host is allowed on its own port
  assert.ok(auth.hostAllowed('console.example.com', { port: 4430, allow: ['console.example.com'], names }));
  const urls = consoleUrls({ listen: '0.0.0.0', port: 4430, publicUrl: 'https://console.example.com/', interfaces, host: 'mini.lan' });
  assert.equal(urls[0].url, 'https://console.example.com/'); assert.equal(urls[0].kind, 'public');
  assert.ok(urls.some(u => u.url === 'http://localhost:4430/'));
  assert.ok(urls.some(u => u.url === 'http://192.168.1.20:4430/' && u.kind === 'network'));
  assert.ok(urls.some(u => u.url === 'http://[fd7a:115c::5]:4430/'));
  assert.ok(!urls.some(u => /127\.0\.0\.1|fe80/.test(u.url)));
  assert.deepEqual(consoleUrls({ listen: '127.0.0.1', port: 4430, interfaces, host: 'mini' }).map(u => u.url), ['http://localhost:4430/']);
});

test('`console pair` and `console url` print the code and links; --json masks them', () => {
  const pair = cli(['console', 'pair']);
  assert.match(pair.out, /^Pairing code: [A-Z0-9]{4}-[A-Z0-9]{4}  \(good for 10 minutes, once\)/);
  assert.match(pair.out, /http:\/\/localhost:4430\//);
  const code = /Pairing code: (\S+)/.exec(pair.out)[1];
  assert.equal(auth.redeemPairingCode(code), true);
  const pj = cli(['console', 'pair', '--json']).json;
  assert.match(pj.code, /^..…$/); assert.ok(pj.expires);
  const url = cli(['console', 'url', '--public-url', 'https://console.example.com']);
  assert.match(url.out, /^https:\/\/console\.example\.com\/#signin=[A-Za-z0-9_-]{40,}  \(public\)/m);
  assert.match(url.out, /^http:\/\/localhost:4430\/#signin=/m);
  assert.ok(!url.out.includes(auth.loadConfig().token), 'never the token');
  // one code for every address: whichever link is opened first signs in, once
  const codes = [...url.out.matchAll(/#signin=([A-Za-z0-9_-]+)/g)].map(m => m[1]);
  assert.equal(new Set(codes).size, 1);
  assert.equal(auth.redeemPairingCode(codes[0]), true); assert.equal(auth.redeemPairingCode(codes[0]), false);
  const uj = cli(['console', 'url', '--json']).json;
  assert.ok(uj.links.every(l => /#signin=.{4}…/.test(l.link)));
  // rotate: a new token, and every browser signed out
  auth.createPairingCode();
  assert.equal(cli(['console', 'rotate', '--json']).json.ok, true);
});

// ------------------------------------------------------------------ the registry
test('the registry keeps real paths: a project reached through a symlink is one entry', () => {
  process.env.DAEDALA_HOME = tempDir(); reg.forgetRegistrationCache();
  const a = tempDir(), link = join(tempDir(), 'link');
  put(a, { 'daedala.json': JSON.stringify({ name: 'alpha' }) });
  symlinkSync(a, link);
  assert.equal(reg.addProject(link).added, true);
  assert.equal(reg.addProject(a).added, false);
  assert.equal(reg.listProjects().length, 1); assert.equal(reg.listProjects()[0].dir, a);
  assert.equal(reg.resolveProjectDir(link), a);
});

function repoWithWorktree() {
  const root = tempDir(), main = join(root, 'proj'), wt = join(root, 'proj-feature'), wg = join(main, '.git', 'worktrees', 'proj-feature');
  put(main, { 'daedala.json': JSON.stringify({ name: 'proj' }), 'scenes/s.ts': SCENE, '.git/HEAD': 'ref: refs/heads/main\n' });
  put(wt, { 'daedala.json': JSON.stringify({ name: 'proj' }), 'scenes/s.ts': SCENE, '.git': `gitdir: ${wg}\n` });
  put(wg, { gitdir: `${join(wt, '.git')}\n`, commondir: '../..\n', HEAD: 'ref: refs/heads/feature\n' });
  return { main, wt };
}

test('git worktrees: one project, the main checkout first, its worktrees as branches; a cook registers the main checkout', () => {
  process.env.DAEDALA_HOME = tempDir(); reg.forgetRegistrationCache();
  const { main, wt } = repoWithWorktree();
  const g = reg.gitInfo(wt);
  assert.equal(g.worktree, true); assert.equal(g.main, main); assert.equal(g.branch, 'feature');
  assert.equal(reg.gitInfo(main).worktree, false);
  // a cook in the worktree registers the main checkout, not the worktree
  assert.equal(reg.ensureRegistered(wt), true);
  assert.deepEqual(reg.loadRegistry().projects.map(p => p.dir), [main]);
  const l = reg.listProjects();
  assert.equal(l.length, 1); assert.equal(l[0].git.branch, 'main');
  assert.deepEqual(l[0].worktrees.map(w => [w.dir, w.branch, w.registered]), [[wt, 'feature', false]]);
  // a registered worktree (from an older Daedala) folds under its main checkout, and tidy removes it
  reg.addProject(wt);
  assert.equal(reg.listProjects().length, 1);
  assert.equal(reg.findProject('proj').dir, main, 'the name means the main checkout');
  const dry = reg.tidyRegistry({ dryRun: true });
  assert.equal(dry.removed.length, 1); assert.equal(reg.loadRegistry().projects.length, 2, 'a dry run changes nothing');
  const r = reg.tidyRegistry();
  assert.match(r.removed[0].why, /worktree \(branch feature\)/);
  assert.deepEqual(reg.loadRegistry().projects.map(p => p.dir), [main]);
  assert.equal(cli(['project', 'tidy', '--json']).json.removed.length, 0);
});

test('temporary folders: a cook never registers one, unless Daedala\'s home is temporary too', () => {
  const temp = tempDir(), home = tempDir();
  process.env.DAEDALA_TEMP_ROOTS = temp;   // only `temp` counts as temporary here
  try {
    process.env.DAEDALA_HOME = home; reg.forgetRegistrationCache();
    const p = join(temp, 'scratch'); put(p, { 'daedala.json': JSON.stringify({ name: 'scratch' }) });
    assert.equal(reg.ensureRegistered(p), false);
    assert.equal(reg.addProject(p).added, true, 'adding one by hand still works');
    writeFileSync(reg.registryFile(), JSON.stringify({ version: 1, projects: [{ dir: p, name: 'scratch', added: '', via: 'cook' }] }));
    assert.equal(reg.tidyRegistry().removed[0].why, 'a temporary folder a cook registered');
    process.env.DAEDALA_HOME = join(temp, 'home'); reg.forgetRegistrationCache();
    assert.equal(reg.ensureRegistered(p), true, 'a temporary home takes temporary projects');
  } finally { delete process.env.DAEDALA_TEMP_ROOTS; }
});

// ------------------------------------------------------------------ thumbnails
function png(w, h) {
  const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  const crc = b => { let x = 0xffffffff; for (const v of b) x = t[(x ^ v) & 0xff] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ih), chunk('IDAT', deflateSync(Buffer.alloc((w * 3 + 1) * h))), chunk('IEND', Buffer.alloc(0))]);
}

test('thumbnails: the manifest field, checked; sizes read from PNG, JPEG and WebP headers; warnings, never errors', async () => {
  assert.deepEqual(validateManifest({ name: 'p', thumbnail: 'thumb.jpg' }), []);
  assert.deepEqual(validateManifest({ name: 'p', thumbnail: { src: 'a/t.webp', alt: 'x' } }), []);
  assert.match(validateManifest({ name: 'p', thumbnail: '../t.png' })[0].message, /inside the project/);
  assert.match(validateManifest({ name: 'p', thumbnail: 't.gif' })[0].message, /\.jpg, \.png or \.webp/);
  assert.match(validateManifest({ name: 'p', thumbnail: { src: 't.png', size: 2 } })[0].message, /unknown field 'size'/);
  const d = tempDir();
  writeFileSync(join(d, 'a.png'), png(1280, 720));
  assert.deepEqual(imageInfo(join(d, 'a.png')), { format: 'png', width: 1280, height: 720 });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x02, 0xd0, 0x05, 0x00, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  writeFileSync(join(d, 'b.jpg'), jpeg);
  assert.deepEqual(imageInfo(join(d, 'b.jpg')), { format: 'jpeg', width: 1280, height: 720 });
  const webp = Buffer.alloc(30); webp.write('RIFF', 0); webp.write('WEBP', 8); webp.write('VP8X', 12); webp.writeUIntLE(1279, 24, 3); webp.writeUIntLE(719, 27, 3);
  writeFileSync(join(d, 'c.webp'), webp);
  assert.deepEqual(imageInfo(join(d, 'c.webp')), { format: 'webp', width: 1280, height: 720 });
  writeFileSync(join(d, 'd.png'), 'not a picture');
  assert.equal(imageInfo(join(d, 'd.png')), null);
  const good = thumbnailInfo(d, { thumbnail: { src: 'a.png', alt: 'Hills' } });
  assert.equal(good.exists, true); assert.deepEqual(good.warnings, []);
  assert.match(thumbnailInfo(d, { thumbnail: 'gone.png' }).warnings[0], /missing/);
  assert.match(thumbnailInfo(d, { thumbnail: 'd.png' }).warnings[0], /not a JPEG, PNG or WebP/);
  writeFileSync(join(d, 'small.png'), png(200, 100));
  assert.ok(thumbnailInfo(d, { thumbnail: { src: 'small.png', alt: 'x' } }).warnings.some(w => /only 200 x 100/.test(w)));
  assert.ok(thumbnailInfo(d, { thumbnail: 'a.png' }).warnings.some(w => /no alt text/.test(w)));
  // project show and doctor: the details and warnings
  process.env.DAEDALA_HOME = tempDir();
  put(d, { 'daedala.json': JSON.stringify({ name: 'pic', thumbnail: { src: 'a.png', alt: 'Hills' } }) });
  const s = cli(['project', 'show', d, '--json']).json.project;
  assert.deepEqual([s.thumbnail.src, s.thumbnail.width, s.thumbnail.height, s.thumbnail.exists, s.thumbnail.alt], ['a.png', 1280, 720, true, 'Hills']);
  assert.ok(!('file' in s.thumbnail), 'no absolute paths in it');
  put(d, { 'daedala.json': JSON.stringify({ name: 'pic' }) });
  assert.match(cli(['project', 'show', d, '--json']).json.project.warnings[0], /no thumbnail/);
  // the console serves the declared picture and nothing else
  put(d, { 'daedala.json': JSON.stringify({ name: 'pic', thumbnail: 'a.png' }) });
  reg.addProject(d);
  const c = await startConsole({ port: 0, runtimeFile: false }), token = auth.loadConfig().token, H = { authorization: `Bearer ${token}` };
  try {
    const r = await fetch(`http://localhost:${c.port}/api/thumb?dir=${encodeURIComponent(d)}`, { headers: H });
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
    put(d, { 'daedala.json': JSON.stringify({ name: 'pic', thumbnail: 'd.png' }) });
    assert.equal((await fetch(`http://localhost:${c.port}/api/thumb?dir=${encodeURIComponent(d)}`, { headers: H })).status, 404, 'a file that is not a picture is not served');
  } finally { await c.close(); }
});

// ------------------------------------------------------------------ the catalog and the guide
test('catalog: every kind, each with a description and its usage; fuzzy search; the command and MCP', async () => {
  const all = await buildCatalog({ help: (await import('../../src/cli/main.js')).run ? readFileSync(fileURLToPath(new URL('../../src/cli/main.js', import.meta.url)), 'utf8').match(/const HELP = `([\s\S]*?)`;/)[1] : '' });
  const kinds = new Set(all.map(e => e.kind));
  for (const k of ['op', 'solver', 'node', 'module', 'command', 'plugin']) assert.ok(kinds.has(k), k);
  assert.deepEqual(all.filter(e => !e.summary).map(e => e.name), []);
  const op = all.find(e => e.kind === 'op' && e.name === 'shallow');
  assert.ok(op.details.settings.manning); assert.ok(op.usage.scene.includes('g.shallow')); assert.deepEqual(op.usage.mcp[0], { tool: 'daedala_describe', arguments: { op: 'shallow' } });
  const swe = all.find(e => e.name === 'solvers/swe');
  assert.match(swe.summary, /^Shallow water on the GPU/, 'a provenance note is not a description');
  assert.match(swe.usage.page, /from 'daedala\/solvers\/swe'/);
  assert.equal(searchCatalog(all, 'shallow')[0].name, 'shallow');
  assert.ok(searchCatalog(all, 'shalow').some(e => e.name === 'shallow'), 'a typo');
  assert.ok(searchCatalog(all, 'water', { kind: 'solver' }).every(e => e.kind === 'solver'));
  assert.deepEqual(searchCatalog(all, 'zzzqqq'), []);
  const two = searchCatalog(all, '', { category: 'simulate,city' });
  assert.deepEqual([...new Set(two.map(e => e.category))].sort(), ['city', 'simulate'], 'several categories, joined by commas');
  assert.equal(searchCatalog(all, '', { category: ['simulate', 'city'] }).length, two.length);
  assert.equal(cli(['catalog', '--category', 'simulate,city', '--json']).json.count, two.length);
  // every category the catalog has wears a colour of the console's palette (console/src/lib/palette.ts), not the fallback
  const { categoryKey } = await import('../../console/src/lib/palette.ts');
  assert.deepEqual([...new Set(all.filter(e => e.kind !== 'preset').map(e => e.category))].filter(c => categoryKey(c) === 'other'), []);
  const r = cli(['catalog', 'rain', 'channels', '--json']).json;
  assert.ok(r.entries.some(e => e.name === 'erode')); assert.ok(r.counts.op > 50);
  assert.equal(cli(['catalog', 'erode', '--json']).json.entry.name, 'erode', 'a name alone gives that entry in full');
  assert.match(cli(['catalog', 'erode']).out, /^erode \(op, fields\)/);
  assert.equal(cli(['catalog', '--kind', 'nope', '--json']).code, 2);
  // catalog is one of the MCP server's actions (the one list every front end reads, cli/argv.js)
  assert.ok((await import('../../src/cli/mcp.js')).ACTIONS.includes('catalog'));
});

test('the guide: printed whole or by section', () => {
  const all = cli(['guide']);
  assert.equal(all.code, 0); assert.match(all.out, /^# The Daedala guide/);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) assert.match(all.out, new RegExp(`^## ${n}\\. `, 'm'));
  const s = cli(['guide', '8', '--json']).json;
  assert.match(s.markdown, /^## 8\. The console/); assert.equal(s.sections.length, 10);
  assert.equal(cli(['guide', 'no such section']).code, 1);
});

// ------------------------------------------------------------------ history --diff, the manifest's cli, a long answer
test('history --diff: two versions of a graph compared, with why and the settings before and after', () => {
  process.env.DAEDALA_HOME = tempDir();
  const d = tempDir();
  put(d, { 'daedala.json': JSON.stringify({ name: 'cmp' }), 'scenes/s.ts': "import { graph } from 'daedala';\nexport default graph('cmp', g => { const r = g.param('r', { type: 'number', default: 1 }); g.sphere('ball', { radius: r, rows: 6, cols: 8 }); });\n" }); trusted(d);
  cli(['cook', join(d, 'scenes', 's.ts')]);
  cli(['params', 'set', 'r=2', '--project', d]);
  cli(['cook', join(d, 'scenes', 's.ts')]);
  const h = cli(['history', 'cmp', '--project', d, '--json']).json.snapshot.history;
  const r = cli(['history', 'cmp', '--diff', h[1].hash, '--project', d, '--json']).json;
  assert.equal(r.changed.length, 1);
  assert.deepEqual(r.changed[0].settings, [{ name: 'radius', was: 1, now: 2 }]);
  assert.equal(r.changed[0].why, 'settings');
  assert.match(cli(['history', 'cmp', '--diff', h[1].hash, '--project', d]).out, /~ ball \(settings: radius 1 -> 2\)/);
  assert.equal(cli(['history', 'cmp', '--diff', 'ffff', '--project', d]).code, 1);
});

test('a project\'s own command line (manifest "cli") runs its scene commands in the console', async () => {
  process.env.DAEDALA_HOME = tempDir();
  const d = tempDir();
  // the project's own wrapper: it marks that it ran, then runs Daedala's command line
  put(d, { 'daedala.json': JSON.stringify({ name: 'own', cli: 'node tools/run.mjs' }), 'scenes/s.ts': SCENE, 'tools/run.mjs': `import { writeFileSync } from 'node:fs';\nwriteFileSync('ran-through-cli.txt', 'yes');\nconst { run } = await import(${JSON.stringify(new URL('../../src/cli/main.js', import.meta.url).href)});\nconst code = await run(process.argv.slice(2));\nprocess.stdout.write('', () => process.exit(code));\n` });
  reg.addProject(d); trusted(d);
  const c = await startConsole({ port: 0, runtimeFile: false }), token = auth.loadConfig().token;
  try {
    const r = await (await fetch(`http://localhost:${c.port}/api/run`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ argv: ['graph', join(d, 'scenes', 's.ts')], cwd: d }) })).json();
    assert.equal(r.via, 'process'); assert.equal(r.daedala.cli, 'node tools/run.mjs'); assert.equal(r.result.graph, 's');
    assert.equal(readFileSync(join(d, 'ran-through-cli.txt'), 'utf8'), 'yes');
  } finally { await c.close(); }
});

test('a long --json answer arrives whole through a pipe', () => {
  const d = tempDir();
  put(d, { 'scenes/big.ts': "import { graph } from 'daedala';\nexport default graph('big', g => { let p = g.grid('n0', {}); for (let i = 1; i < 900; i++) p = g.transform('node_number_' + i, p, { translate: [0.001, 0, 0] }); });\n" });
  // execFileSync reads through a pipe
  const out = execFileSync(process.execPath, [BIN, 'graph', join(d, 'scenes', 'big.ts'), '--json', '--allow-loose'], { encoding: 'utf8', maxBuffer: 64e6, env: { ...process.env, DAEDALA_NO_REGISTER: '1' } });
  assert.ok(out.length > 100000, `${out.length} bytes`);
  assert.equal(JSON.parse(out).nodes.length, 900);
});

before(() => {}); after(() => {});
