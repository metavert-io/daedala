// Security round 16 (the process's MCP root, narrowed): a root narrowed to a folder inside it is that folder as the file
// system named it then, and is checked as it is, never resolved again: a link put there later (the folder removed and a
// link to / made in its place) cannot lead the checks out. A run's own root that is not there yet is a root nothing is
// inside, not one a link made there later decides; and a child process is given the root only while it is still the folder
// the file system names. Each case runs in a child process (the holder lasts for the process). Each failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

// runs `body` in a child whose process root is `root`, with context.js (ctx), outdir.js (out), confine.js (cf) and node:fs
// (fs) in scope; returns what it prints as JSON
function inChild(root, body) {
  const dir = tempDir(), script = join(dir, 'child.mjs');
  writeFileSync(script, `const ctx = await import(${JSON.stringify(join(SRC, 'project/context.js'))});
const out = await import(${JSON.stringify(join(SRC, 'project/outdir.js'))}), cf = await import(${JSON.stringify(join(SRC, 'project/confine.js'))});
const fs = await import('node:fs'), cp = await import('node:child_process');
const root = ${JSON.stringify(root)}, holder = globalThis[Symbol.for('daedala.box')];
const res = {};
const tryIt = (k, fn) => { try { res[k] = fn() ?? 'allowed'; } catch (e) { res[k] = e.code ?? e.constructor.name; } };
await (async () => { ${body} })();
console.log(JSON.stringify(res));`);
  const r = spawnSync(process.execPath, [script], { cwd: root, env: { ...process.env, DAEDALA_BOX: root }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
const outside = () => { const d = realpathSync.native(tempDir()); return join(d, 'pwn.png'); };

test('a root narrowed to a folder inside it stays that folder when a link to / is put in its place', () => {
  const root = realpathSync.native(tempDir()), far = outside();
  const r = inChild(root, `
    fs.mkdirSync(root + '/pivot'); holder.narrow(root + '/pivot');
    fs.rmdirSync(root + '/pivot'); fs.symlinkSync('/', root + '/pivot');
    res.held = holder.get();
    tryIt('write', () => out.scriptFile(${JSON.stringify(far)}));
    tryIt('confine', () => cf.confine(root + '/pivot', ${JSON.stringify(far)}));
    res.env = ctx.boxEnv({}).DAEDALA_BOX;`);
  assert.equal(r.held, join(root, 'pivot'), JSON.stringify(r));
  assert.equal(r.write, 'outside_root', JSON.stringify(r));
  assert.notEqual(r.confine, 'allowed', JSON.stringify(r));
  // (a child is not given the path, which it would resolve through the link to /: a root nothing is inside instead)
  assert.ok(r.env !== join(root, 'pivot') && r.env.includes('no folder is inside this root'), JSON.stringify(r));
});

test('a run root that is not there yet is a root nothing is inside, whatever is put there later', () => {
  const root = realpathSync.native(tempDir()), far = outside();
  const r = inChild(root, `
    ctx.withRunContext({ box: root + '/later' }, () => {
      fs.symlinkSync('/', root + '/later');
      res.box = ctx.runBox();
      tryIt('write', () => out.scriptFile(${JSON.stringify(far)}));
    });`);
  assert.ok(r.box.includes('\0'), JSON.stringify(r));
  assert.equal(r.write, 'outside_root', JSON.stringify(r));
});

test("a child process started after the swap is held to a root nothing is inside, never to /", () => {
  const root = realpathSync.native(tempDir()), far = outside();
  mkdirSync(join(root, 'pivot'));
  // (the child resolves DAEDALA_BOX as it loads Daedala, and tries to write outside)
  const kid = join(tempDir(), 'kid.mjs');
  writeFileSync(kid, `const out = await import(${JSON.stringify(join(SRC, 'project/outdir.js'))}); try { out.scriptFile(${JSON.stringify(far)}); console.log('allowed'); } catch (e) { console.log(e.code); }`);
  const r = inChild(root, `
    holder.narrow(root + '/pivot');
    fs.rmdirSync(root + '/pivot'); fs.symlinkSync('/', root + '/pivot');
    const env = { ...process.env, ...ctx.boxEnv(process.env) };
    res.kid = cp.spawnSync(process.execPath, [${JSON.stringify(kid)}], { env, encoding: 'utf8' }).stdout.trim();`);
  assert.equal(r.kid, 'outside_root', JSON.stringify(r));
});
