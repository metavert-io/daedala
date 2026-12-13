// Node strips TypeScript's types from scene files itself, but refuses files under node_modules: Daedala's own scenes (its
// examples, the demo) are there once Daedala is installed, and so are an npm plugin's. loadGraph strips those itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { loadGraph, cook } from '../../src/index.js';

test('a TypeScript scene inside node_modules loads and cooks', async () => {
  const dir = join(tempDir(), 'node_modules', 'some-package', 'scenes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'typed.ts'), [
    "import { graph } from 'daedala';",
    'interface Size { w: number; h: number }',
    'const size: Size = { w: 2, h: 0.5 };',
    "export default graph('typed', (g: any) => { const b = g.box('b', { size: [size.w, size.h, 1] as [number, number, number] }); g.output(b); });",
  ].join('\n'));
  const g = await loadGraph(join(dir, 'typed.ts'));
  assert.equal(g.name, 'typed');
  const r = await cook(g, { cacheDir: join(dir, '..', '.cache') });
  assert.equal(r.values.get('b').pointCount, 8);
});

test('a bake script under node_modules that imports .ts modules itself runs (daedala bake starts it with the hooks)', async () => {
  const { runBake } = await import('../../src/project/bake.js');
  const dir = join(tempDir(), 'node_modules', 'daedala', 'examples', 'tiny');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'tiny', bakes: [{ name: 'bake', run: 'node bake.mjs', outputs: ['out.txt'] }] }));
  writeFileSync(join(dir, 'lib.ts'), 'export const answer: number = 42;\n');
  writeFileSync(join(dir, 'bake.mjs'), "import { answer } from './lib.ts';\nimport { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', String(answer));\n");
  const r = await runBake(dir, 'bake', { quiet: true });
  assert.equal(r.ok, true, JSON.stringify(r.tail));
  assert.equal(readFileSync(join(dir, 'out.txt'), 'utf8'), '42');
});
