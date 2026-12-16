// Every module the docs name as daedala/<subpath> (the README, the guide, the reference, the skill and its references, and the
// CHANGELOG: what is unreleased and every release's notes) is one package.json exports, and the file it points at is there:
// a page or a worker that imports what the docs say can. (daedala/character/quadruped was documented, and used through
// daedala/character/dog, but not exported; 0.1.2's notes named daedala/solvers/hull, which was not exported either.) A name
// is daedala/ followed by a path, not inside a URL or a file path (~/.daedala/...), nor a family (daedala/character/*).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = f => readFileSync(join(ROOT, f), 'utf8');
const NAMED = /(?<![\w.~/-])daedala\/([a-z][\w-]*(?:\/[a-z][\w-]*)*)(?![\w-]*\/\*)/g;

test('every daedala/<subpath> the docs name is exported, and its file is there', () => {
  const pkg = JSON.parse(read('package.json')), problems = [];
  const refs = readdirSync(join(ROOT, 'skill', 'daedala', 'references')).filter(f => f.endsWith('.md')).map(f => `skill/daedala/references/${f}`);
  for (const [doc, text] of [['README.md', read('README.md')], ['docs/guide.md', read('docs/guide.md')], ['docs/reference.md', read('docs/reference.md')], ['skill/daedala/SKILL.md', read('skill/daedala/SKILL.md')], ...refs.map(f => [f, read(f)]), ['CHANGELOG.md', read('CHANGELOG.md')]]) {
    const names = new Set([...text.matchAll(NAMED)].map(m => m[1]));
    assert.ok(names.size > 0 || doc === 'docs/guide.md' || doc === 'skill/daedala/SKILL.md', `${doc}: names no module (the pattern is wrong)`);
    for (const n of names) {
      const target = pkg.exports[`./${n}`], file = typeof target === 'string' ? target : target?.default;
      if (!file) problems.push(`${doc} names daedala/${n}, which package.json does not export`);
      else if (!existsSync(join(ROOT, file))) problems.push(`daedala/${n} points at ${file}, which is not there`);
    }
  }
  assert.deepEqual(problems, [], `\n${problems.join('\n')}`);
});

test('the pattern finds a module, and leaves URLs, file paths and families alone', () => {
  const found = t => [...t.matchAll(NAMED)].map(m => m[1]);
  assert.deepEqual(found("`daedala/character/quadruped`'s spec, (`daedala/nodes/fur`) and daedala/ground/relief."), ['character/quadruped', 'nodes/fur', 'ground/relief']);
  assert.deepEqual(found('github.com/metavert-io/daedala/compare/v0.1.1 ~/.daedala/registry.json `daedala/character/*` ./bin/daedala'), []);
});

test('daedala/solvers/hull is importable as 0.1.2\'s notes say, and measures a hull from its planes', async () => {
  const H = await import('daedala/solvers/hull');
  for (const k of ['convexHullFaces', 'hullPlanes', 'hullDistance', 'HULL_LIMITS']) assert.ok(k in H, k);
  const cube = [];
  for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) cube.push([x, y, z]);
  const planes = H.hullPlanes(cube);
  assert.equal(planes.length, 6, 'a cube is six planes (its twelve triangles merged by face)');
  assert.ok(Math.abs(H.hullDistance(planes, [0.5, 0.5, 0.2]).d + 0.2) < 1e-12, 'inside: the distance to the nearest face');
  assert.ok(Math.abs(H.hullDistance(planes, [0.5, 0.5, 1.5]).d - 0.5) < 1e-12, 'outside, over a face: the distance to it');
});

test('character/quadruped is importable as the docs say', async () => {
  const pkg = JSON.parse(read('package.json'));
  const target = pkg.exports['./character/quadruped'], Q = await import(join(ROOT, typeof target === 'string' ? target : target.default));
  for (const k of ['createQuadruped', 'dubins', 'poseFromFrames', 'frameXY', 'LEGS']) assert.ok(k in Q, k);
});
