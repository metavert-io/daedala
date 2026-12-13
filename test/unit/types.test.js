// The TypeScript types: types/ops.d.ts is generated from the ops' schemas and must be up to date; types/index.d.ts declares
// everything src/index.js exports; package.json points 'daedala' at them; and a scene that uses them type-checks, with the
// mistakes they catch still caught (test/types/scene.ts, through tsc when TypeScript is installed: the console's devDependency).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { generate, OUT } from '../../scripts/gen-types.mjs';
import * as daedala from '../../src/index.js';

const root = fileURLToPath(new URL('../..', import.meta.url));

test('types/ops.d.ts is up to date with the ops (else: node scripts/gen-types.mjs)', async () => {
  const want = await generate(), have = readFileSync(OUT, 'utf8');
  assert.ok(have === want, 'types/ops.d.ts is out of date: run `node scripts/gen-types.mjs` and commit it');
});

test('types/index.d.ts declares every export of src/index.js; package.json points at it', () => {
  const dts = readFileSync(join(root, 'types', 'index.d.ts'), 'utf8');
  const declared = new Set([...dts.matchAll(/^export declare (?:function|class|const) ([A-Za-z_$][\w$]*)/gm)].map(m => m[1]));
  const missing = Object.keys(daedala).filter(k => !declared.has(k));
  assert.deepEqual(missing, [], `declare these in types/index.d.ts: ${missing.join(', ')}`);
  const extra = [...declared].filter(k => !(k in daedala));
  assert.deepEqual(extra, [], `types/index.d.ts declares what src/index.js does not export: ${extra.join(', ')}`);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.types, './types/index.d.ts');
  assert.deepEqual(pkg.exports['.'], { types: './types/index.d.ts', default: './src/index.js' });
  assert.ok(pkg.files.includes('types'), 'the types ship in the package');
});

const tsc = ['node_modules/typescript/bin/tsc', 'console/node_modules/typescript/bin/tsc'].map(p => join(root, p)).find(p => existsSync(p));
test('a scene type-checks against the types, and the mistakes they catch are caught (tsc -p test/types)', { skip: tsc ? false : 'TypeScript is not installed (npm ci in console/ installs it)' }, () => {
  const r = spawnSync(process.execPath, [tsc, '-p', join(root, 'test', 'types')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `tsc found problems:\n${r.stdout}${r.stderr}`);
});
