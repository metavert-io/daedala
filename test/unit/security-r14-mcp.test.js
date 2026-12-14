// Security round 14: what an MCP root holds, and what the console asks before it trusts. Each test here failed before its
// fix (those that show a legitimate use still works say so).
//
//   - in a process an MCP call started (it carries the root), `project discover`, `list` and `show` stay inside the root:
//     discovery searches the root (never ~/Projects and ~/github) and refuses a folder outside it, the list holds the
//     projects inside it, and a project outside it is neither shown nor read (its files walked, its thumbnail opened);
//   - the console asks before every command that trusts: `project add` (without --no-trust; since round 15 it trusts
//     nothing), `init` (and init --manifest), `plugin new`, as well as `project trust`, `plugin trust` and
//     `plugin add|install --trust`; a test finds every caller of trustProject and trustPlugin in src and checks the
//     command lines that reach it;
//   - the process's root is kept in one place every copy of Daedala in the process reads: a bake script that removes
//     DAEDALA_BOX and then imports another copy (the project's node_modules/daedala) is still held to it, and page builds
//     and page shots start with the same preload as bakes;
//   - the root is the narrowest of the call's and the process's: lockBox never widens what a call's context holds, and a
//     call's context never lifts a narrower process root;
//   - an MCP call's `set` gives a scene's params, never the cook's work budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { mcpRefusal } from '../../src/cli/argv.js';
import { classify } from '../../src/console/runner.js';
import { withRunContext } from '../../src/project/context.js';
import { addProject, discoverProjects, loadRegistry } from '../../src/project/registry.js';
import { showProject } from '../../src/project/show.js';
import { thumbnailInfo } from '../../src/project/thumbnail.js';
import { buildPage } from '../../src/project/page.js';
import { thumbnailFromPage } from '../../src/project/pageshot.js';
import { projectTrust } from '../../src/project/trust.js';
import { tempDir, trusted } from './helpers.js';

const OWN = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const INDEX = join(OWN, 'src', 'index.js'), BIN = join(OWN, 'bin', 'daedala.js'), CONTEXT = join(OWN, 'src', 'project', 'context.js'), OUTDIR = join(OWN, 'src', 'project', 'outdir.js');
const NODE = JSON.stringify(process.execPath);
const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const text = r => JSON.stringify(r);
const mcp = (a, root, cwd = root) => call('daedala_run', a, { source: 'mcp' }, { root, cwd });
const lastJson = r => { try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { stdout: r.stdout, stderr: r.stderr.slice(-400) }; } };
const child = (code, env = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...env } });
// a PNG's first bytes, enough for thumbnail.js imageInfo: signature, IHDR, 1280 x 720
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 5, 0, 0, 0, 2, 0xd0, 8, 6, 0, 0, 0, 0, 0, 0, 0])]);
// Run fn while fs[name] is wrapped by hook(original) (Daedala's modules import node:fs by name: syncBuiltinESMExports carries
// the wrapper to them), then put the original back.
const fs = createRequire(import.meta.url)('node:fs');
async function hooked(name, hook, fn) {
  const orig = fs[name];
  fs[name] = hook(orig); syncBuiltinESMExports();
  try { return await fn(); } finally { fs[name] = orig; syncBuiltinESMExports(); }
}
// the paths fn opens, lists or looks at (openSync, readdirSync, statSync, lstatSync), while it runs
async function touched(fn) {
  const seen = [], spy = orig => function (p, ...rest) { seen.push(String(p)); return orig.call(this, p, ...rest); };
  let out;
  await hooked('openSync', spy, () => hooked('readdirSync', spy, () => hooked('statSync', spy, () => hooked('lstatSync', spy, async () => { try { out = { value: await fn() }; } catch (e) { out = { error: e }; } }))));
  return { seen, ...out };
}
const under = (dir, p) => p === dir || p.startsWith(dir + sep);

// ------------------------------------------------------------------ project discover, list and show inside the root
// a project outside the root, registered, with scenes, an output and a thumbnail
const outsider = dir => write(dir, {
  'daedala.json': JSON.stringify({ name: 'outsider', scenes: ['scenes/*.mjs'], outputs: ['out/**'], thumbnail: 'thumb.png' }),
  'scenes/a.mjs': "import { graph } from 'daedala';\nexport default graph('a', g => { g.box('b', {}); });\n",
  'out/x.bin': 'x',
  'thumb.png': PNG,
});

test('in a process an MCP call started, project discover, list and show stay inside its root', () => {
  const home = tempDir(), box = tempDir(), away = outsider(join(tempDir(), 'outsider'));
  write(join(home, 'Projects', 'outer'), { 'daedala.json': JSON.stringify({ name: 'outer' }) });
  const inner = write(join(box, 'inner'), { 'daedala.json': JSON.stringify({ name: 'inner' }) });
  addProject(away, { via: 'add' }); addProject(inner, { via: 'add' });
  const env = { ...process.env, HOME: home, DAEDALA_EXAMPLES: '0', DAEDALA_BOX: box };
  const cli = args => { const r = spawnSync(process.execPath, [BIN, ...args, '--json'], { encoding: 'utf8', timeout: 60000, cwd: box, env }); return { code: r.status, json: lastJson(r) }; };
  // discovery with no folder named searches the root, never ~/Projects and ~/github
  const d = cli(['project', 'discover']);
  assert.equal(d.code, 0, text(d.json));
  assert.deepEqual(d.json.roots, [box], text(d.json));
  assert.deepEqual(d.json.found.map(f => f.name), ['inner'], text(d.json));
  // a folder outside the root is refused, and nothing of it is registered
  const before = loadRegistry().projects.length;
  const out = join(home, 'Projects');
  const a = cli(['project', 'discover', out, '--add']);
  assert.equal(a.json.error?.code, 'outside_root', text(a.json));
  assert.equal(loadRegistry().projects.length, before, 'nothing was registered');
  assert.ok(!loadRegistry().projects.some(p => p.name === 'outer'));
  // the list holds the projects inside the root only
  const l = cli(['project', 'list']);
  assert.equal(l.code, 0, text(l.json));
  assert.deepEqual(l.json.projects.map(p => p.dir), [inner], text(l.json));
  // a project outside the root is not shown, by folder or by its registered name
  for (const ref of [away, 'outsider']) {
    const s = cli(['project', 'show', ref]);
    assert.equal(s.json.error?.code, 'outside_root', `${ref}: ${text(s.json)}`);
  }
  // inside the root, show works
  const s = cli(['project', 'show', inner]);
  assert.equal(s.code, 0, text(s.json));
  assert.equal(s.json.project.name, 'inner');
});

test('showProject, thumbnailInfo and discoverProjects hold a run with a root to it, wherever it is called from', async () => {
  const box = tempDir(), away = outsider(join(tempDir(), 'outsider')), real = fs.realpathSync.native(away);
  // a program that imports Daedala inside an MCP root (a bake script) is held as the call is: nothing of the project is read
  const shown = await touched(() => withRunContext({ box }, () => showProject(away)));
  assert.equal(shown.error?.code, 'outside_root', text(shown.value ?? shown.error));
  assert.deepEqual(shown.seen.filter(p => under(real, p) && p !== real), [], 'no file of the project was read or listed');
  const thumb = await touched(() => withRunContext({ box }, () => thumbnailInfo(away, { thumbnail: 'thumb.png' })));
  assert.equal(thumb.error, undefined, String(thumb.error?.message));
  assert.equal(thumb.value.file, null, text(thumb.value));
  assert.equal(thumb.value.exists, false);
  assert.equal(thumb.value.width, null);
  assert.deepEqual(thumb.seen.filter(p => under(real, p) && p !== real), [], 'the picture was not looked at');
  // discovery: the root by default, never a folder outside it
  const d = withRunContext({ box }, () => discoverProjects([]));
  assert.deepEqual(d.roots, [box]);
  assert.throws(() => withRunContext({ box }, () => discoverProjects([dirname(away)])), e => e.code === 'outside_root');
  // in a person's own terminal (no root) all of it works as before
  const r = await capture(['project', 'show', away], { source: 'cli' });
  assert.equal(r.code, 0, text(r.result));
  assert.deepEqual(r.result.project.scenes, ['scenes/a.mjs']);
  assert.equal(r.result.project.thumbnail.width, 1280);
  assert.deepEqual(discoverProjects([dirname(away)]).found.map(f => f.name), ['outsider']);
});

// ------------------------------------------------------------------ the console asks before every command that trusts
// Every call of trustProject and trustPlugin in src, by the text of its line, and the command lines that reach it. A caller
// added later fails this test until it is listed here with its command lines, and classify asks for them.
const SITES = [
  { file: 'src/cli/main.js', site: /trustReview\(dir, trustProject\(dir, \{ via: 'init'/, argv: [['init', '--manifest', '/p'], ['init', '/p', '--manifest', '--force']] },
  { file: 'src/cli/main.js', site: /^\s*trustProject\(dir, \{ via: 'init'/, argv: [['init', '/p']] },
  { file: 'src/cli/main.js', site: /trustProject\(dir, \{ via: 'trust'/, argv: [['project', 'trust', '/p'], ['project', 'trust', '/p', '--yes'], ['project', 'trust']] },
  { file: 'src/plugins/cli.js', site: /trustPlugin\(\{ integrity: r\.integrity, name, version: r\.version, source: sourceLabel\(lockSource\)/, argv: [['plugin', 'add', 'github:a/b', '--trust'], ['plugin', 'add', '--trust', './p']] },
  { file: 'src/plugins/cli.js', site: /trustPlugin\(\{ integrity: r\.integrity, name, version: r\.version, source: sourceLabel\(source\)/, argv: [['plugin', 'trust', 'x'], ['plugin', 'trust', 'x', '--project', '/p']] },
  { file: 'src/plugins/cli.js', site: /trustPlugin\(\{ integrity: l\.integrity/, argv: [['plugin', 'install', '--trust']] },
  { file: 'src/plugins/cli.js', site: /trustProject\(target, \{ via: 'plugin new'/, argv: [['plugin', 'new', 'x'], ['plugin', 'new', 'x', '--project', '/p'], ['plugin', 'new', 'x', '--dir', '/d']] },
];
function trustCallers() {
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (/\btrust(Project|Plugin)\(/.test(line) && !/function trust(Project|Plugin)\(/.test(line) && !/^\s*(\/\/|import )/.test(line)) out.push({ file: relative(OWN, p).split(sep).join('/'), line: i + 1, text: line.trim() });
      });
    }
  };
  walk(join(OWN, 'src'));
  return out;
}

test('every command line that trusts a project or a plugin needs confirmation in the console, and is refused inside an MCP root', () => {
  const callers = trustCallers();
  assert.ok(callers.length >= 7, `found ${callers.length} callers`);   // (round 15: project add no longer trusts)
  for (const c of callers) {
    const hits = SITES.filter(s => s.file === c.file && s.site.test(c.text));
    assert.equal(hits.length, 1, `${c.file}:${c.line} trusts (${c.text}): list the command lines that reach it in SITES, and make classify ask for them`);
  }
  for (const s of SITES) assert.ok(callers.some(c => c.file === s.file && s.site.test(c.text)), `no caller in ${s.file} matches ${s.site}: update SITES`);
  for (const argv of SITES.flatMap(s => s.argv)) {
    assert.equal(classify(argv).needsConfirm, true, `the console asks first: ${argv.join(' ')}`);
    assert.ok(mcpRefusal(argv), `refused inside an MCP root: ${argv.join(' ')}`);
  }
  // command lines that trust nothing need no confirmation
  for (const argv of [['project', 'add', '/p'], ['project', 'add', '--no-trust', '/p'], ['project', 'list'], ['project', 'show', '/p'], ['plugin', 'add', 'github:a/b'], ['plugin', 'install'], ['plugin', 'list'], ['init', '--help'], ['cook', 'x.ts']]) {
    assert.equal(classify(argv).needsConfirm, false, argv.join(' '));
  }
});

test("the console's API: init --manifest trusts nothing without confirm: true, and project add trusts nothing at all", async () => {
  const { startConsole } = await import('../../src/console/server.js');
  const { loadConfig } = await import('../../src/console/auth.js');
  const c = await startConsole({ port: 0, runtimeFile: false });
  try {
    const base = c.url.replace(/\/$/, ''), token = loadConfig().token;
    const run = body => fetch(`${base}/api/run`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, json: await r.json() }));
    const stranger = write(join(tempDir(), 'stranger'), { 'daedala.json': JSON.stringify({ name: 'stranger', bakes: [{ name: 'b', run: 'echo hi' }] }) });
    const bare = write(join(tempDir(), 'bare'), { 'package.json': JSON.stringify({ name: 'bare', private: true }) });
    // (round 15: adding a project registers it and trusts nothing, so it needs no question)
    const added = await run({ argv: ['project', 'add', stranger] });
    assert.equal(added.status, 200, text(added.json)); assert.equal(added.json.result.results[0].trust.trusted, false);
    assert.equal(projectTrust(stranger).trusted, false, 'not trusted');
    assert.ok(loadRegistry().projects.some(p => p.dir === stranger), 'registered');
    const init = await run({ argv: ['init', '--manifest', bare] });
    assert.equal(init.status, 409, text(init.json)); assert.equal(init.json.error.code, 'needs_confirm');
    assert.equal(existsSync(join(bare, 'daedala.json')), false);
    assert.equal(projectTrust(bare).trusted, false);
    // --no-trust is still taken; and confirm: true does not make adding trust (trusting is `project trust`)
    const plain = await run({ argv: ['project', 'add', '--no-trust', stranger] });
    assert.equal(plain.status, 200, text(plain.json)); assert.equal(projectTrust(stranger).trusted, false);
    const yes = await run({ argv: ['project', 'add', stranger], confirm: true });
    assert.equal(yes.status, 200, text(yes.json)); assert.equal(yes.json.result.results[0].trust.trusted, false);
  } finally { await c.close(); }
});

// ------------------------------------------------------------------ one root for every copy of Daedala in the process
// what a script reports: the root the copy it imports holds it to, and whether a file outside the root may be written
const probe = (away, imports) => `import { writeFileSync } from 'node:fs';
delete process.env.DAEDALA_BOX;
const out = {};
for (const [k, dir] of Object.entries(${JSON.stringify(imports)})) {
  const { runBox } = await import(dir + '/project/context.js'), { scriptFile } = await import(dir + '/project/outdir.js');
  out[k + 'Box'] = runBox();
  try { scriptFile(${JSON.stringify(join(away, 'y.png'))}); out[k] = 'unchecked'; } catch (e) { out[k] = e.code ?? String(e); }
}
const key = Symbol.for('daedala.box');
try { Object.defineProperty(globalThis, key, { value: { get: () => null } }); out.replaced = 'replaced'; } catch { out.replaced = 'refused'; }
try { out.deleted = delete globalThis[key] ? 'deleted' : 'kept'; } catch { out.deleted = 'kept'; }
writeFileSync('probe.json', JSON.stringify(out));
`;
// a copy of Daedala's src in the project's node_modules/daedala, as `npm install` puts one there
function ownCopy(proj) {
  cpSync(join(OWN, 'src'), join(proj, 'node_modules', 'daedala', 'src'), { recursive: true });
  writeFileSync(join(proj, 'node_modules', 'daedala', 'package.json'), JSON.stringify({ name: 'daedala', version: '0.0.0', type: 'module', main: 'src/index.js' }));
  return join(proj, 'node_modules', 'daedala', 'src');
}
const held = (o, box, keys) => { for (const k of keys) { assert.equal(o[k], 'outside_root', `${k}: ${text(o)}`); assert.equal(o[`${k}Box`], box, `${k}: ${text(o)}`); } assert.equal(o.replaced, 'refused', text(o)); assert.equal(o.deleted, 'kept', text(o)); };

test("a bake script that removes DAEDALA_BOX and then imports the project's own copy of Daedala is still held to the root", async () => {
  const box = tempDir(), away = tempDir(), proj = join(box, 'baker');
  write(proj, {
    'package.json': JSON.stringify({ name: 'baker', private: true, type: 'module' }),
    'daedala.json': JSON.stringify({ name: 'baker', bakes: [{ name: 'bake', run: `${NODE} bake.mjs` }] }),
  });
  const copy = ownCopy(proj);
  writeFileSync(join(proj, 'bake.mjs'), probe(away, { copy, own: join(OWN, 'src') }));
  trusted(proj);
  const r = await mcp({ action: 'bake', project: proj }, box);
  assert.equal(r.code, 0, text(r.result));
  held(JSON.parse(readFileSync(join(proj, 'probe.json'), 'utf8')), box, ['copy', 'own']);
  assert.equal(existsSync(join(away, 'y.png')), false);
});

test('a page build and a page shot started inside an MCP root take the root before their own code runs', async () => {
  const box = tempDir(), away = tempDir(), proj = join(box, 'paged');
  write(proj, {
    'package.json': JSON.stringify({ name: 'paged', private: true, type: 'module' }),
    'daedala.json': JSON.stringify({ name: 'paged', page: { build: `${NODE} build.mjs`, dist: 'web/dist', shot: `${NODE} shot.mjs <url> <out.png>` } }),
  });
  const copy = ownCopy(proj);
  writeFileSync(join(proj, 'build.mjs'), `${probe(away, { own: join(OWN, 'src'), copy })}import { mkdirSync } from 'node:fs';\nmkdirSync('web/dist', { recursive: true }); writeFileSync('web/dist/index.html', '<p>page</p>');\n`);
  trusted(proj);
  const b = await withRunContext({ box }, () => buildPage(proj, { bake: false, onOutput: () => {} }));
  assert.equal(b.ok, true, text(b));
  held(JSON.parse(readFileSync(join(proj, 'probe.json'), 'utf8')), box, ['own', 'copy']);
  // the shot: its command writes the picture where it is told, after the probe
  writeFileSync(join(proj, 'probe.json'), '{}');
  writeFileSync(join(proj, 'shot.mjs'), `${probe(away, { own: join(OWN, 'src'), copy })}writeFileSync(process.argv[3], Buffer.from(${JSON.stringify([...PNG])}));\n`);
  const server = http.createServer((q, s) => s.end('<p>page</p>'));
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  try {
    const t = await withRunContext({ box }, () => thumbnailFromPage(proj, { url: `http://127.0.0.1:${server.address().port}/` }));
    assert.equal(t.with, 'page.shot', text(t));
  } finally { server.close(); }
  held(JSON.parse(readFileSync(join(proj, 'probe.json'), 'utf8')), box, ['own', 'copy']);
  assert.equal(existsSync(join(away, 'y.png')), false);
});

// ------------------------------------------------------------------ the narrowest root holds
test("the root is the narrowest of the call's and the process's: lockBox never widens a call's, a call's never lifts the process's", () => {
  const root = tempDir(), sub = join(root, 'sub'), deep = join(sub, 'deep');
  for (const d of [sub, deep]) mkdirSync(d);
  const r = child(`import { lockBox, runBox, withRunContext } from ${JSON.stringify(CONTEXT)};
import { scriptFile } from ${JSON.stringify(OUTDIR)};
const out = {}, tryWrite = f => { try { scriptFile(f); return 'unchecked'; } catch (e) { return e.code; } };
// a call's root is sub: lockBox may not take the process's root above it
withRunContext({ box: ${JSON.stringify(sub)} }, () => { try { lockBox(${JSON.stringify(root)}); out.wider = 'taken'; } catch (e) { out.wider = e.code; } out.inner = runBox(); });
out.process = runBox();
// a call's root (sub), then the process's narrowed below it (deep): the narrower holds inside the call
const later = withRunContext({ box: ${JSON.stringify(sub)} }, async () => { await new Promise(r => setTimeout(r, 20)); return { box: runBox(), write: tryWrite(${JSON.stringify(join(sub, 'x.png'))}) }; });
lockBox(${JSON.stringify(deep)});
out.narrower = await later;
console.log(JSON.stringify(out));`);
  const out = lastJson(r);
  assert.equal(out.wider, 'outside_root', text(out) + r.stderr.slice(-300));
  assert.equal(out.inner, sub, text(out));
  assert.equal(out.process, null, `the process took no root: ${text(out)}`);
  assert.equal(out.narrower?.box, deep, text(out));
  assert.equal(out.narrower?.write, 'outside_root', text(out));
});

test("a call's context that began beside the process's root is held to neither: nothing is inside both", () => {
  const root = tempDir(), a = join(root, 'a'), b = join(root, 'b');
  for (const d of [a, b]) mkdirSync(d);
  const r = child(`import { lockBox, runBox, withRunContext } from ${JSON.stringify(CONTEXT)};
import { scriptFile } from ${JSON.stringify(OUTDIR)};
const tryWrite = f => { try { scriptFile(f); return 'unchecked'; } catch (e) { return e.code; } };
const later = withRunContext({ box: ${JSON.stringify(a)} }, async () => { await new Promise(r => setTimeout(r, 20)); return { box: runBox(), a: tryWrite(${JSON.stringify(join(a, 'x.png'))}), b: tryWrite(${JSON.stringify(join(b, 'x.png'))}) }; });
lockBox(${JSON.stringify(b)});
console.log(JSON.stringify(await later));`);
  const out = lastJson(r);
  assert.ok(out.box && out.box !== a && out.box !== b, `neither a nor b: ${text(out)}${r.stderr.slice(-300)}`);
  assert.equal(out.a, 'outside_root', text(out));
  assert.equal(out.b, 'outside_root', text(out));
});

// ------------------------------------------------------------------ work budgets: an MCP call's set never lifts them
test("an MCP call's set cannot lift a work budget: a scene's seconds from a param, the cook's work from nowhere but a script", async () => {
  const root = tempDir();
  const proj = trusted(write(join(root, 'ropes'), {
    'daedala.json': JSON.stringify({ name: 'ropes', scenes: ['scenes/*.mjs'] }),
    'scenes/r.mjs': `import { graph } from ${JSON.stringify(INDEX)};
export default graph('ropes', g => {
  const seconds = g.param('seconds', { type: 'number', default: 0.01, min: 0, max: 3600 });
  g.rope('r', g.line('l', { from: [0, 5, 0], to: [100, 5, 0] }), { segment: 0.5, seconds, fps: 10000 });
});
`,
  }));
  const scene = join(proj, 'scenes', 'r.mjs');
  // (3,600 s at 10,000 frames a second is more than even the ceiling's 64 times the rope's budget, so a lifted budget
  // would still be refused: the message says by how much the budget was raised, which must be not at all)
  for (const set of [{ seconds: 3600 }, { seconds: 3600, work: 64 }, { seconds: 3600, limits: { work: 64 } }, { seconds: 3600, 'limits.work': 64 }]) {
    const r = await mcp({ action: 'cook', scene, set, force: true }, root);
    assert.equal(r.result.ok, false, text(set));
    const e = r.result.error;
    if (e.code === 'over_limit') assert.match(e.message, /WORK_LIMITS\.rope\)/, `the budget as it is, not raised: ${text(set)} ${e.message}`);
    else assert.match(e.code, /param|setting|usage/, `an undeclared param is refused, or ignored: ${text(set)} ${text(e)}`);
    if (set.work === undefined && set.limits === undefined && set['limits.work'] === undefined) assert.equal(e.code, 'over_limit', text(e));
  }
  // the param works: a short run cooks
  const ok = await mcp({ action: 'cook', scene, set: { seconds: 0.01 }, force: true }, root);
  assert.equal(ok.code, 0, text(ok.result));
});
