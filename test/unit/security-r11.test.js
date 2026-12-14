// Security round 11: what the third review of this pull request found in the helpers it added. Each test here failed
// before its fix.
//
//   - daedala.json and the plugin lockfile are written at their own names in the project's real folder: a link there is
//     replaced by the rename that writes them, never written through (to .git/config, a nested project's daedala.json);
//   - a path's folders are walked as it is written, the kernel's way, never with its `..` cut out of the text first: the
//     params file cannot be named so that it ends up outside the project or the MCP root;
//   - the MCP root only narrows: a context or a server inside one cannot clear it or take a root above it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeManifest } from '../../src/project/manifest.js';
import { writeLock } from '../../src/plugins/lock.js';
import { paramsFileIn } from '../../src/project/params.js';
import { inRealFolder } from '../../src/project/confine.js';
import { runBox, withRunContext } from '../../src/project/context.js';
import { rejectsWith, tempDir } from './helpers.js';

const MCP = fileURLToPath(new URL('../../src/cli/mcp.js', import.meta.url));
const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };

test('daedala.json and the plugin lockfile are written at their own names: a link there is replaced, never written through', () => {
  const proj = write(tempDir(), { '.git/config': '[core]\n', 'sub/daedala.json': '{"name":"sub"}' });
  // daedala.json a link to a file inside the project (git's config)
  symlinkSync(join(proj, '.git', 'config'), join(proj, 'daedala.json'));
  writeManifest(proj, { name: 'p' });
  assert.equal(readFileSync(join(proj, '.git', 'config'), 'utf8'), '[core]\n', 'the file the link led to is untouched');
  assert.ok(!lstatSync(join(proj, 'daedala.json')).isSymbolicLink(), 'the link was replaced by the manifest');
  assert.equal(JSON.parse(readFileSync(join(proj, 'daedala.json'), 'utf8')).name, 'p');
  // the lockfile a link to a nested project's daedala.json
  symlinkSync(join(proj, 'sub', 'daedala.json'), join(proj, 'daedala.plugins.json'));
  writeLock(proj, { plugins: {} });
  assert.equal(readFileSync(join(proj, 'sub', 'daedala.json'), 'utf8'), '{"name":"sub"}');
  assert.ok(!lstatSync(join(proj, 'daedala.plugins.json')).isSymbolicLink());
  // a link to a file outside the project: replaced too, the file outside untouched
  const away = write(tempDir(), { 'victim.json': 'keep' }), other = tempDir();
  symlinkSync(join(away, 'victim.json'), join(other, 'daedala.json'));
  try { writeManifest(other, { name: 'q' }); } catch { /* refused is fine too: nothing may reach the file outside */ }
  assert.equal(readFileSync(join(away, 'victim.json'), 'utf8'), 'keep');
});

test('a path\'s folders are walked as written: the params file cannot be named to end up outside the project or the MCP root', async () => {
  // the project (and the MCP root) P; P/out a link out of it, and a link out there back into P/a/b
  const P = tempDir(), outside = tempDir();
  mkdirSync(join(P, 'a', 'b'), { recursive: true });
  symlinkSync(outside, join(P, 'out'));
  symlinkSync(join(P, 'a', 'b'), join(outside, 'back'));
  assert.throws(() => paramsFileIn(P, 'out/back/../p.json'), e => e.code === 'bad_params_file');
  await rejectsWith('bad_params_file', () => withRunContext({ source: 'mcp', box: P }, () => paramsFileIn(P, 'out/back/../p.json')));
  // the walk itself: `..` is taken from where the link leads, and a path must end in a name
  assert.equal(inRealFolder(`${P}/out/back/../p.json`), join(P, 'a', 'p.json'));
  assert.throws(() => inRealFolder(`${P}/a/..`), e => e.code === 'bad_path');
  assert.equal(existsSync(join(outside, 'p.json')), false);
  // a params file inside the project, as before
  assert.equal(paramsFileIn(P, 'a/p.json'), join(P, 'a', 'p.json'));
});

test('the MCP root only narrows: an empty root keeps it, a root above it is refused, a server inside it starts nowhere above it', async () => {
  const box = tempDir(), inner = join(box, 'in'), away = tempDir();
  mkdirSync(inner);
  await withRunContext({ source: 'mcp', box }, async () => {
    assert.equal(withRunContext({ box: '' }, () => runBox()), box);
    assert.equal(withRunContext({ box: null }, () => runBox()), box);
    assert.throws(() => withRunContext({ box: '/' }, () => runBox()), e => e.code === 'outside_root');
    assert.equal(withRunContext({ box: inner }, () => runBox()), inner, 'a root inside it, as before');
  });
  // a server started by a process inside a root (DAEDALA_BOX), asked for a root outside it
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { serve } from ${JSON.stringify(MCP)};
try { await serve({ root: ${JSON.stringify(away)} }); console.log('served'); } catch (e) { console.log(e.code ?? String(e)); }`], { input: '', encoding: 'utf8', timeout: 30000, env: { ...process.env, DAEDALA_BOX: box } });
  assert.equal(r.stdout.trim().split('\n').pop(), 'outside_root', r.stdout + r.stderr);
});
