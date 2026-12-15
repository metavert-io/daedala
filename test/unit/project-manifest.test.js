// The project manifest (daedala.json): its checks, defaults and version range; globs; `daedala init` writing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateManifest, withDefaults, readManifest, findProjectRoot, inferManifest, versionCheck, writeManifest } from '../../src/project/manifest.js';
import { globToRegExp, expandGlobs, globBase } from '../../src/project/glob.js';
import { satisfies, parseRange } from '../../src/project/semver.js';
import { capture } from '../../src/cli/main.js';
import { rejectsWith, tempDir } from './helpers.js';

test('a good manifest has no problems; defaults fill in scenes, bakes, outputs and params', () => {
  const m = { name: 'rain-alley', title: 'Rain Alley', bakes: [{ name: 'bake', run: 'node bake.mjs', outputs: ['web/public/data/**'] }], page: { dev: 'http://127.0.0.1:4398/' }, daedala: '^0.1.0' };
  assert.deepEqual(validateManifest(m), []);
  const d = withDefaults(m);
  assert.deepEqual(d.scenes, ['scenes/**/*.ts']); assert.equal(d.params, 'daedala.params.json'); assert.deepEqual(d.outputs, []);
  assert.deepEqual(d.bakes[0].scenes, []);
  assert.deepEqual(withDefaults({ name: 'a', scenes: 'x/*.ts' }).scenes, ['x/*.ts']);
  assert.deepEqual(d.plugins, []);
});

test('plugins: an optional list of names or { name, ... } objects (the plugin registry reads it)', () => {
  assert.deepEqual(validateManifest({ name: 'a', plugins: ['daedala-plugin-x', { name: 'local', path: './plugins/local', version: '1.0.0' }] }), []);
  assert.deepEqual(validateManifest({ name: 'a', plugins: 'x' }).map(p => p.path), ['plugins']);
  assert.deepEqual(validateManifest({ name: 'a', plugins: ['', { path: 'x' }, 3] }).map(p => p.path), ['plugins[0]', 'plugins[1]', 'plugins[2]']);
});

test('every problem is reported with its path: unknown fields, bad names, duplicate bakes, globs leaving the project, bad ranges', () => {
  const p = validateManifest({ nam: 'x', bakes: [{ name: 'a', run: 'x' }, { name: 'a' }, { name: 'b', run: 'y', out: [] }], outputs: ['../secret/*'], page: { port: 4 }, daedala: 'banana' });
  const paths = p.map(x => x.path);
  for (const want of ['nam', 'name', 'bakes[1].name', 'bakes[1].run', 'bakes[2].out', 'outputs', 'page.port', 'daedala']) assert.ok(paths.includes(want), `${want} in ${paths.join(', ')}`);
  assert.deepEqual(validateManifest([]).map(x => x.path), ['']);
  assert.ok(validateManifest({ name: 'has space' }).length);
});

test('readManifest finds, checks and fills a manifest; the root is found from any folder or file below it', async () => {
  const dir = tempDir();
  await rejectsWith('no_manifest', () => readManifest(dir));
  writeFileSync(join(dir, 'daedala.json'), '{ not json');
  await rejectsWith('bad_manifest', () => readManifest(dir));
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'p', extra: 1 }));
  const e = await rejectsWith('bad_manifest', () => readManifest(dir));
  assert.equal(e.details.problems[0].path, 'extra');
  writeManifest(dir, { name: 'p', scenes: ['scenes/*.ts'] });
  const r = readManifest(dir);
  assert.equal(r.manifest.name, 'p'); assert.equal(r.dir, dir);
  mkdirSync(join(dir, 'scenes', 'deep'), { recursive: true });
  writeFileSync(join(dir, 'scenes', 'deep', 'a.ts'), '');
  assert.equal(findProjectRoot(join(dir, 'scenes', 'deep')), dir);
  assert.equal(findProjectRoot(join(dir, 'scenes', 'deep', 'a.ts')), dir);
  assert.equal(findProjectRoot(tempDir()), null);
  await rejectsWith('bad_manifest', () => writeManifest(dir, { name: '' }));
});

test('version ranges: carets, tildes, partials, comparators, alternatives; a -dev build counts as its release', () => {
  assert.ok(satisfies('0.1.0-dev', '^0.1.0')); assert.ok(!satisfies('0.2.0', '^0.1.0')); assert.ok(satisfies('0.1.7', '^0.1.0'));
  assert.ok(satisfies('1.4.0', '^1.2')); assert.ok(!satisfies('2.0.0', '^1.2')); assert.ok(satisfies('1.2.9', '~1.2.3')); assert.ok(!satisfies('1.3.0', '~1.2.3'));
  assert.ok(satisfies('0.1.0', '>=0.1')); assert.ok(satisfies('3.0.0', '*')); assert.ok(satisfies('1.9.0', '1.x')); assert.ok(!satisfies('2.0.0', '1.x'));
  assert.ok(satisfies('1.5.0', '>=1.0.0 <2')); assert.ok(!satisfies('2.1.0', '>=1.0.0 <2')); assert.ok(satisfies('3.1.0', '^1 || ^3'));
  assert.ok(satisfies('0.0.3', '^0.0.3')); assert.ok(!satisfies('0.0.4', '^0.0.3')); assert.ok(satisfies('1.2.3', '1.2.3')); assert.ok(!satisfies('1.2.4', '1.2.3'));
  assert.equal(parseRange('banana'), null);
  assert.deepEqual(versionCheck({ daedala: '^0.1.0' }, '0.1.0-dev'), { want: '^0.1.0', have: '0.1.0-dev', ok: true });
  assert.equal(versionCheck({}, '9.0.0').ok, true);
});

test('globs: *, ?, ** across folders, {a,b}; expansion skips node_modules and .daedala and stops at its limit', () => {
  const re = globToRegExp('scenes/**/*.{ts,mjs}');
  for (const f of ['scenes/a.ts', 'scenes/x/y/b.mjs']) assert.ok(re.test(f), f);
  for (const f of ['scenes/a.js', 'other/a.ts', 'scenes.ts']) assert.ok(!re.test(f), f);
  assert.ok(globToRegExp('web/public/data/**').test('web/public/data/garden/a.bin'));
  assert.ok(globToRegExp('a?.txt').test('ab.txt')); assert.ok(!globToRegExp('a?.txt').test('a/.txt'));
  assert.equal(globBase('web/public/data/**'), 'web/public/data'); assert.equal(globBase('**/*.ts'), '');
  const dir = tempDir();
  for (const f of ['scenes/a.ts', 'scenes/lib/b.ts', 'node_modules/x/scenes/c.ts', '.daedala/cache/d.ts', 'web/public/data/e.bin', 'web/src/f.js']) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), ''); }
  assert.deepEqual(expandGlobs(dir, ['scenes/**/*.ts']).files, ['scenes/a.ts', 'scenes/lib/b.ts']);
  assert.deepEqual(expandGlobs(dir, ['**/*.ts']).files, ['scenes/a.ts', 'scenes/lib/b.ts']);
  assert.deepEqual(expandGlobs(dir, ['web/public/data/**', 'web/**/*.js']).files, ['web/public/data/e.bin', 'web/src/f.js']);
  assert.equal(expandGlobs(dir, ['**'], { limit: 2 }).truncated, true);
});

test('inferManifest reads package.json: name, description, bake scripts, the dev and preview ports', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'Rocky Cove', description: 'A cove.', scripts: { bake: 'node bake.mjs', 'bake:sets': 'node bake-sets.mjs', dev: 'vite web --port 4402', preview: 'vite preview --port 4413', shot: 'node tools/shot.mjs' } }));
  const m = inferManifest(dir, { daedalaVersion: '0.1.0-dev' });
  assert.deepEqual(validateManifest(m), []);
  assert.equal(m.name, 'rocky-cove'); assert.equal(m.description, 'A cove.');
  assert.deepEqual(m.bakes.map(b => [b.name, b.run]), [['bake', 'npm run bake'], ['sets', 'npm run bake:sets']]);
  assert.equal(m.page.dev, 'http://127.0.0.1:4402/'); assert.equal(m.page.preview, 'http://127.0.0.1:4413/'); assert.equal(m.page.shot, 'npm run shot');
  assert.equal(m.daedala, '>=0.1.0');
});

test('daedala init writes daedala.json in a new project, and --manifest writes only it for an existing one', async () => {
  const dir = join(tempDir(), 'fresh');
  assert.equal((await capture(['init', dir, '--yes'])).code, 0);   // (init asks first; no terminal here: --yes)
  assert.deepEqual(validateManifest(JSON.parse(readFileSync(join(dir, 'daedala.json'), 'utf8'))), []);
  const old = tempDir();
  writeFileSync(join(old, 'package.json'), JSON.stringify({ name: 'old', scripts: { bake: 'node bake.mjs' } }));
  const r = await capture(['init', '--manifest', old, '--yes']);
  assert.equal(r.code, 0); assert.equal(r.result.manifest.name, 'old');
  assert.equal(readManifest(old).manifest.bakes[0].run, 'npm run bake');
  assert.equal((await capture(['init', '--manifest', old])).result.error.code, 'manifest_exists');
  assert.equal((await capture(['init', '--manifest', old, '--force', '--yes'])).code, 0);
  assert.equal((await capture(['init', '--manifest', join(old, 'nope')])).result.error.code, 'not_found');
});

test('the JSON schema and the checker agree on the fields', () => {
  const schema = JSON.parse(readFileSync(new URL('../../schema/daedala.schema.json', import.meta.url), 'utf8'));
  const m = { name: 'x' };
  for (const k of Object.keys(schema.properties)) assert.ok(!validateManifest({ ...m, [k]: undefined }).some(p => p.path === k && /unknown/.test(p.message)), k);
  assert.ok(validateManifest({ ...m, nope: 1 }).length);
  for (const k of Object.keys(schema.properties.bakes.items.properties)) assert.ok(!validateManifest({ ...m, bakes: [{ name: 'b', run: 'r', [k]: k === 'outputs' || k === 'scenes' ? [] : 'v' }] }).length, k);
  for (const k of Object.keys(schema.properties.page.properties)) assert.deepEqual(validateManifest({ ...m, page: { [k]: 'v' } }), [], k);
});
