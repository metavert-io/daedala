// The project registry and discovery, always in a temporary DAEDALA_HOME (the real ~/.daedala is never touched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, rejectsWith } from './helpers.js';
process.env.DAEDALA_HOME = tempDir();
const { addProject, removeProject, listProjects, discoverProjects, ensureRegistered, forgetRegistrationCache, registryFile, resolveProjectDir } = await import('../../src/project/registry.js');
const { daedalaHome } = await import('../../src/project/home.js');
const { capture } = await import('../../src/cli/main.js');

const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
const put = (root, files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), text); } };
const SCENE = "import { graph } from 'daedala';\nexport default graph('s', g => { g.grid('a', {}); });\n";

test('home: DAEDALA_HOME, else XDG_DATA_HOME/daedala, else ~/.daedala', () => {
  assert.equal(daedalaHome({ DAEDALA_HOME: '/x/y' }), '/x/y');
  assert.equal(daedalaHome({ XDG_DATA_HOME: '/data' }), '/data/daedala');
  assert.match(daedalaHome({}), /\.daedala$/);
});

test('add, list, remove: names from the manifest, missing folders marked, a shared name must be given as a folder', async () => {
  fresh();
  const a = tempDir(), b = tempDir(), c = tempDir();
  put(a, { 'daedala.json': JSON.stringify({ name: 'alpha', title: 'Alpha' }) });
  put(b, { 'package.json': JSON.stringify({ name: 'twin' }) });
  put(c, { 'package.json': JSON.stringify({ name: 'twin' }) });
  assert.equal(addProject(a).added, true); assert.equal(addProject(a).added, false);
  addProject(b); addProject(c);
  const l = listProjects();
  assert.deepEqual(l.map(p => p.name).sort(), ['alpha', 'twin', 'twin']);
  assert.equal(l.find(p => p.dir === a).title, 'Alpha'); assert.equal(l.find(p => p.dir === a).manifest, true); assert.equal(l.find(p => p.dir === b).manifest, false);
  await rejectsWith('ambiguous_project', () => removeProject('twin'));
  assert.equal(removeProject(b).dir, b);
  rmSync(c, { recursive: true });
  assert.equal(listProjects().find(p => p.dir === c).missing, true);
  assert.equal(removeProject('alpha').dir, a);
  await rejectsWith('not_registered', () => removeProject('alpha'));
  await rejectsWith('not_found', () => addProject(join(a, 'nope')));
  assert.equal(resolveProjectDir(undefined, join(a)), a);
});

test('a broken registry file is an error with a hint; a broken manifest is listed with its problems', async () => {
  fresh();
  const a = tempDir();
  put(a, { 'daedala.json': '{"name": "ok"}' });
  addProject(a);
  writeFileSync(join(a, 'daedala.json'), '{"name": 7}');
  assert.ok(listProjects()[0].problems.length);
  writeFileSync(registryFile(), 'garbage');
  await rejectsWith('bad_registry', () => listProjects());
});

test('auto-registration: once per folder per process, never throws, off with DAEDALA_NO_REGISTER=1', () => {
  fresh();
  const a = tempDir(), b = tempDir();
  put(a, { 'daedala.json': '{"name": "auto"}' });
  assert.equal(ensureRegistered(a), true); assert.equal(ensureRegistered(a), false);
  assert.equal(listProjects()[0].via, 'cook');
  process.env.DAEDALA_NO_REGISTER = '1';
  try { assert.equal(ensureRegistered(b), false); } finally { delete process.env.DAEDALA_NO_REGISTER; }
  assert.equal(listProjects().length, 1);
  assert.equal(ensureRegistered(join(b, 'missing')), false);
});

test('discovery: manifests, dependencies and scenes count; heavy, hidden and Daedala-itself folders are skipped; depth and symlinks are bounded', () => {
  fresh();
  const root = tempDir(), outside = tempDir();
  put(root, {
    'withManifest/daedala.json': '{"name": "m"}', 'withManifest/sub/daedala.json': '{"name": "nested"}',
    'withDep/package.json': JSON.stringify({ name: 'dep', dependencies: { daedala: 'file:../daedala' } }),
    'group/withScenes/scenes/a.ts': SCENE, 'group/notScenes/scenes/a.ts': 'export const x = 1;\n',
    'node_modules/hidden/daedala.json': '{"name": "nm"}', '.dot/daedala.json': '{"name": "dot"}', 'Library/x/daedala.json': '{"name": "lib"}',
    'engine/package.json': JSON.stringify({ name: 'daedala' }), 'engine/examples/scenes/a.ts': SCENE,
    'a/b/c/d/e/f/daedala.json': '{"name": "deep"}',
  });
  put(outside, { 'far/daedala.json': '{"name": "outside"}' });
  symlinkSync(outside, join(root, 'linkOut'));
  symlinkSync(join(root, 'withDep'), join(root, 'group', 'linkIn'));
  symlinkSync(root, join(root, 'group', 'loop'));
  const r = discoverProjects([root], { depth: 4 });
  const names = r.found.map(f => f.name).sort();
  assert.deepEqual(names, ['dep', 'm', 'withScenes']);
  const why = Object.fromEntries(r.found.map(f => [f.name, f.reasons.map(x => x.why)]));
  assert.deepEqual(why.m, ['manifest']); assert.deepEqual(why.dep, ['dependency']); assert.deepEqual(why.withScenes, ['scenes']);
  assert.equal(r.scanned.skippedDaedalaCopies, 1);
  assert.ok(discoverProjects([root], { depth: 8 }).found.some(f => f.name === 'deep'));
  assert.equal(discoverProjects([root], { maxDirs: 3 }).scanned.truncated, 'maxDirs');
});

test('project commands through the CLI: discover --add, list, show, remove, all as JSON', async () => {
  fresh();
  const root = tempDir();
  put(root, { 'p/daedala.json': JSON.stringify({ name: 'p', bakes: [{ name: 'bake', run: 'node bake.mjs', outputs: ['data/**'] }], outputs: ['data/**'] }), 'p/scenes/a.ts': SCENE, 'p/data/x.bin': 'abcd', 'p/daedala.params.json': '{"wind": 3}' });
  const d = await capture(['project', 'discover', root, '--add']);
  assert.equal(d.code, 0); assert.equal(d.result.found.length, 1); assert.equal(d.result.added.length, 1);
  const l = await capture(['project', 'list']);
  assert.equal(l.result.projects[0].name, 'p');
  const s = await capture(['project', 'show', 'p']);
  assert.equal(s.code, 0);
  const pr = s.result.project;
  assert.deepEqual(pr.scenes, ['scenes/a.ts']); assert.equal(pr.bakes[0].outputs.count, 1); assert.equal(pr.bakes[0].outputs.bytes, 4);
  assert.deepEqual(pr.params.values, { wind: 3 }); assert.equal(pr.registered, true); assert.equal(pr.daedala.ok, true);
  assert.equal((await capture(['project', 'remove', 'p'])).code, 0);
  assert.equal((await capture(['project', 'show', 'nope-not-here'])).result.error.code, 'not_registered');
  assert.equal((await capture(['project', 'frob'])).code, 2);
  assert.ok(existsSync(registryFile())); assert.ok(registryFile().startsWith(process.env.DAEDALA_HOME));
  assert.deepEqual(JSON.parse(readFileSync(registryFile(), 'utf8')).projects, []);
});
