// Editions: daedala.json's "edition" says which edition of Daedala's defaults a project's scenes are written against. A
// missing field reads as 1; a loose file in no project takes the newest; an op setting that defaults by edition resolves
// through the scene's project, the resolved value is part of the node's cache key (edition 1 and 2 never share an entry),
// and a setting the scene gives wins at any edition. `daedala init` writes the newest; `project edition` shows and, asked,
// moves a project, listing what would change first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadGraph, describeOp, registry, validateManifest } from '../../src/index.js';
import { editionAt, editionDefault, LATEST_EDITION } from '../../src/project/edition.js';
import { capture } from '../../src/cli/main.js';
import { tempDir, trusted } from './helpers.js';

// a project with this daedala.json (edition left out when undefined) and one scene with a machine and a plain op
function project(edition, machineSettings = {}) {
  const dir = tempDir();
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'p', ...(edition !== undefined ? { edition } : {}), scenes: ['scenes/*.ts'] }));
  mkdirSync(join(dir, 'scenes'));
  writeFileSync(join(dir, 'scenes', 'm.ts'), `import { graph } from 'daedala';
export default graph('m', g => {
  g.machine('run', [], { seconds: 0.1, bodies: [{ name: 'b', kind: 'fixed', shapes: [{ box: [0.1, 0.1, 0.1] }] }], ...${JSON.stringify(machineSettings)} });
  g.box('cube', { size: [1, 1, 1] });
});\n`);
  trusted(dir);
  return dir;
}
const settingsOf = async dir => { const g = await loadGraph(join(dir, 'scenes', 'm.ts')); return { g, run: g.nodes.get('run').settings, keys: g.keys() }; };

test('a project without an edition is edition 1; a loose folder takes the newest; the manifest checks it', () => {
  const none = project(undefined), two = project(2), loose = tempDir();
  assert.deepEqual([editionAt(none).edition, editionAt(none).from], [1, 'missing']);
  assert.deepEqual([editionAt(two).edition, editionAt(two).from], [2, 'manifest']);
  assert.deepEqual([editionAt(join(two, 'scenes', 'm.ts')).edition], [2]);
  assert.deepEqual([editionAt(loose).edition, editionAt(loose).from], [LATEST_EDITION, 'loose']);
  assert.equal(validateManifest({ name: 'p', edition: 2 }).length, 0);
  assert.equal(validateManifest({ name: 'p', edition: 3 }).length, 0);
  for (const bad of [0, LATEST_EDITION + 1, 1.5, '2']) assert.ok(validateManifest({ name: 'p', edition: bad }).some(p => p.path === 'edition'), `edition ${JSON.stringify(bad)}`);
});

test('op defaults resolve through the edition; explicit settings win; the resolved value is in the cache key', async () => {
  const e1 = await settingsOf(project(undefined)), e2 = await settingsOf(project(2));
  assert.equal(e1.g.edition, 1); assert.equal(e2.g.edition, 2);
  // edition 1: the new settings are left out entirely, so its nodes' keys are what they were before editions
  for (const k of ['collideAsDrawn', 'clothContacts', 'ropeContacts', 'contain', 'ccd', 'audit', 'wakeOnRule']) assert.equal(e1.run[k], undefined, k);
  assert.deepEqual([e2.run.collideAsDrawn, e2.run.clothContacts, e2.run.ropeContacts, e2.run.contain, e2.run.ccd, e2.run.wakeOnRule], [true, true, true, true, 'auto', true]);
  assert.deepEqual(e2.run.audit, { limit: 0.003 });
  assert.notEqual(e1.keys.get('run'), e2.keys.get('run'), 'a machine at edition 1 and 2 never shares a cache entry');
  assert.equal(e1.keys.get('cube'), e2.keys.get('cube'), 'an op with no edition defaults is the same node at either');
  // a setting the scene gives wins, at both editions
  const o2 = await settingsOf(project(2, { clothContacts: false, ccd: 'listed' })), o1 = await settingsOf(project(1, { contain: true }));
  assert.deepEqual([o2.run.clothContacts, o2.run.ccd, o2.run.collideAsDrawn], [false, 'listed', true]);
  assert.deepEqual([o1.run.contain, o1.run.clothContacts], [true, undefined]);
});

test('loadGraph(file, { edition }) (what --dry-run uses) builds a scene at another edition; editionDefault picks the highest at or below', async () => {
  const dir = project(undefined);
  const a = await loadGraph(join(dir, 'scenes', 'm.ts'), { edition: 2 });
  assert.equal(a.edition, 2); assert.equal(a.nodes.get('run').settings.contain, true);
  assert.equal((await loadGraph(join(dir, 'scenes', 'm.ts'))).edition, 1);
  const spec = { default: 'a', editions: { 2: 'b', 4: 'c' } };
  assert.deepEqual([1, 2, 3, 4, 5].map(e => editionDefault(spec, e)), ['a', 'b', 'b', 'c', 'c']);
});

test('describe shows each setting\'s default by edition', () => {
  const d = describeOp(registry.get('machine'));
  assert.deepEqual(d.settings.collideAsDrawn.editions, { 1: null, 2: true, 3: true });
  assert.deepEqual(d.settings.ccd.editions, { 1: null, 2: 'auto', 3: 'auto' });
  assert.deepEqual(d.settings.scale.editions, { 1: null, 2: null, 3: 100 });
  assert.equal(d.settings.seconds.editions, undefined);
});

test("the manifest schema says what edition 3 changes, and only that: the worlds' scale, air drag, self-checks and strict colliders", () => {
  const schema = JSON.parse(readFileSync(new URL('../../schema/daedala.schema.json', import.meta.url), 'utf8')), desc = schema.properties.edition.description;
  for (const op of ['rigid', 'machine']) {
    const s = describeOp(registry.get(op)).settings;
    const changed = Object.entries(s).filter(([, v]) => v.editions && JSON.stringify(v.editions[3]) !== JSON.stringify(v.editions[2])).map(([k]) => k).sort();
    assert.deepEqual(changed, op === 'rigid' ? ['air', 'checks', 'scale', 'strictColliders'] : ['air', 'checks', 'scale'], op);
    assert.equal(s.predictionDistance.editions, undefined, `${op}: the prediction distance has no edition default`);
  }
  assert.match(desc, /centimetre units/); assert.match(desc, /air drag/); assert.match(desc, /self-checks/); assert.match(desc, /collider builder refuses fails the cook/);
  assert.doesNotMatch(desc, /\d mm prediction distance/, 'no prediction distance set by edition 3');
});

test('init writes the newest edition; project edition shows it, lists what --set would change, and writes only when asked', async () => {
  const made = join(tempDir(), 'fresh');
  assert.equal((await capture(['init', made, '--yes'])).code, 0);   // (init trusts what it makes: --yes answers its question)
  assert.equal(JSON.parse(readFileSync(join(made, 'daedala.json'), 'utf8')).edition, LATEST_EDITION);
  const dir = project(undefined);
  const show = await capture(['project', 'edition', dir]);
  assert.equal(show.code, 0); assert.deepEqual([show.result.edition, show.result.from], [1, 'missing']);
  const dry = await capture(['project', 'edition', dir, '--set', '2', '--dry-run']);
  assert.equal(dry.code, 0, JSON.stringify(dry.result));
  assert.equal(dry.result.written, false);
  const c = dry.result.changes.find(x => x.node === 'run');
  assert.ok(c && c.settings.collideAsDrawn.to === true && c.settings.collideAsDrawn.from === null, JSON.stringify(dry.result.changes));
  assert.ok(!dry.result.changes.some(x => x.node === 'cube'));
  assert.ok(dry.result.check.some(x => /test/.test(x)) && dry.result.check.some(x => /audit/.test(x)));
  assert.equal(JSON.parse(readFileSync(join(dir, 'daedala.json'), 'utf8')).edition, undefined, 'a dry run writes nothing');
  const set = await capture(['project', 'edition', dir, '--set', '2']);
  assert.equal(set.result.written, true);
  const after = JSON.parse(readFileSync(join(dir, 'daedala.json'), 'utf8'));
  assert.deepEqual(Object.keys(after).slice(0, 2), ['name', 'edition']); assert.equal(after.edition, 2);
  assert.equal((await capture(['project', 'edition', dir, '--set', '9'])).code, 2);
});
