// Daedala's built-in example projects (examples/<name>/): every manifest is valid and complete (a bake, outputs, a page
// that builds to static files, a thumbnail with alt text), every thumbnail is there and 16:9, and the examples are
// registered on their own as kind 'example', once per Daedala home. (Their scenes' checks run with `npm run test:examples`.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { validateManifest, readManifest } from '../../src/project/manifest.js';
import { imageInfo, thumbnailInfo } from '../../src/project/thumbnail.js';
import { expandGlobs } from '../../src/project/glob.js';
import { builtinExamples, seedExamples, seedFile, EXAMPLES_DIR, EXAMPLE_ORDER } from '../../src/project/examples.js';
const { addProject, listProjects, removeProject, forgetRegistrationCache } = await import('../../src/project/registry.js');

const examples = builtinExamples();

test('the built-in examples are the seven, in order', () => {
  assert.deepEqual(examples.map(e => e.name), EXAMPLE_ORDER);
});

for (const ex of examples) {
  test(`example ${ex.name}: a valid, complete manifest`, () => {
    const raw = JSON.parse(readFileSync(join(ex.dir, 'daedala.json'), 'utf8'));
    assert.deepEqual(validateManifest(raw), []);
    const m = readManifest(ex.dir).manifest;
    assert.equal(m.name, ex.dir.split(/[\\/]/).pop(), 'the name is the folder\'s');
    for (const k of ['title', 'description']) assert.ok(typeof m[k] === 'string' && m[k].length > 10, `${k} says what it is`);
    assert.ok(expandGlobs(ex.dir, m.scenes).files.length > 0, 'scenes match files');
    assert.ok(m.bakes.some(b => b.name === 'bake'), 'a bake named "bake" (the console runs it on first view)');
    for (const b of m.bakes) assert.ok(b.outputs?.length, `bake ${b.name} declares its outputs`);
    assert.ok(m.outputs.length, 'outputs declared');
    assert.ok(m.outputs.every(o => o.startsWith('web/public/data/')), 'outputs go to web/public/data/ (git-ignored, copied into the build)');
    assert.equal(m.page?.dist, 'web/dist');
    assert.equal(m.page?.entry, 'index.html');
    assert.ok(m.page?.build, 'page.build says how to build the page');
    assert.ok(existsSync(join(ex.dir, 'web', 'index.html')), 'the page\'s source is there');
    assert.ok(existsSync(join(ex.dir, 'README.md')), 'a README');
    assert.ok(existsSync(join(ex.dir, 'CREDITS.md')), 'CREDITS.md (procedural or CC0 only)');
  });

  test(`example ${ex.name}: a 16:9 thumbnail with alt text`, () => {
    const t = thumbnailInfo(ex.dir, ex.manifest);
    assert.ok(t, 'the manifest declares a thumbnail');
    assert.ok(t.exists, `${t.src} is there`);
    assert.ok(t.alt && t.alt.length > 15, 'alt text that says what the picture shows');
    const img = imageInfo(t.file);
    assert.equal(img.format, 'jpeg');
    assert.equal(img.width, 1280); assert.equal(img.height, 720);
    assert.ok(t.bytes < 400e3, `${t.src} is ${(t.bytes / 1e3).toFixed(0)} kB: keep it under 400 kB`);
    assert.deepEqual(t.warnings, []);
  });
}

test('seeding: the examples registered as kind "example" once, and one removed stays removed', () => {
  process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache();
  const root = tempDir();
  for (const n of ['alpha', 'beta']) {
    mkdirSync(join(root, n), { recursive: true });
    writeFileSync(join(root, n, 'daedala.json'), JSON.stringify({ name: n, title: n.toUpperCase() }));
  }
  mkdirSync(join(root, 'plugins')); // a folder without a manifest is not an example
  const env = { DAEDALA_EXAMPLES: '1' };
  assert.deepEqual(seedExamples(addProject, { root, env }), ['alpha', 'beta']);
  assert.deepEqual(seedExamples(addProject, { root, env }), []);
  const l = listProjects();
  assert.deepEqual(l.map(p => [p.name, p.kind, p.via]), [['alpha', 'example', 'example'], ['beta', 'example', 'example']]);
  removeProject('alpha');
  assert.deepEqual(seedExamples(addProject, { root, env }), [], 'a removed example is not registered again');
  assert.deepEqual(JSON.parse(readFileSync(seedFile(), 'utf8')).seeded[root], ['alpha', 'beta']);
  // a new example in a later version is
  mkdirSync(join(root, 'gamma')); writeFileSync(join(root, 'gamma', 'daedala.json'), JSON.stringify({ name: 'gamma' }));
  assert.deepEqual(seedExamples(addProject, { root, env }), ['gamma']);
  // switched off
  mkdirSync(join(root, 'delta')); writeFileSync(join(root, 'delta', 'daedala.json'), JSON.stringify({ name: 'delta' }));
  assert.deepEqual(seedExamples(addProject, { root, env: { DAEDALA_EXAMPLES: '0' } }), []);
  assert.deepEqual(seedExamples(addProject, { root, env: { DAEDALA_EXAMPLES: '1', DAEDALA_NO_REGISTER: '1' } }), []);
});

test('seeding: a project registered by hand first becomes kind "example" too', () => {
  process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache();
  const root = tempDir();
  mkdirSync(join(root, 'alpha')); writeFileSync(join(root, 'alpha', 'daedala.json'), JSON.stringify({ name: 'alpha' }));
  addProject(join(root, 'alpha'));
  assert.deepEqual(seedExamples(addProject, { root, env: { DAEDALA_EXAMPLES: '1' } }), []);
  assert.equal(listProjects()[0].kind, 'example');
});

test('the real examples folder is where Daedala keeps them', () => {
  assert.ok(existsSync(EXAMPLES_DIR));
});
