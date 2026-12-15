// The TypeScript types: types/ops.d.ts is generated from the ops' schemas and types/modules.d.ts from the page modules'
// exports, and both must be up to date; types/index.d.ts declares everything src/index.js exports; package.json points
// 'daedala' at them and every subpath's "types" condition at modules.d.ts; a scene that uses them type-checks, with the
// mistakes they catch still caught (test/types/scene.ts), and so does a page that imports only subpaths
// (test/types/subpaths/page.ts), through tsc when TypeScript is installed: the console's devDependency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { generate, generateModules, untypedSubpaths, OUT, MODULES_OUT } from '../../scripts/gen-types.mjs';
import { extractSignatures, toTsParams } from '../../src/cli/signatures.js';
import * as daedala from '../../src/index.js';

const root = fileURLToPath(new URL('../..', import.meta.url));

test('types/ops.d.ts is up to date with the ops (else: node scripts/gen-types.mjs)', async () => {
  const want = await generate(), have = readFileSync(OUT, 'utf8');
  assert.ok(have === want, 'types/ops.d.ts is out of date: run `node scripts/gen-types.mjs` and commit it');
});

test('types/modules.d.ts is up to date with the page modules, and every subpath export is typed by it (else: node scripts/gen-types.mjs)', () => {
  const want = generateModules(), have = readFileSync(MODULES_OUT, 'utf8');
  assert.ok(have === want, 'types/modules.d.ts is out of date: run `node scripts/gen-types.mjs` and commit it');
  assert.deepEqual(untypedSubpaths(), [], 'every subpath export needs "types": "./types/modules.d.ts"');
});

test('module signatures: every name a declaration exports, re-exports followed, each parameter named once', () => {
  const sigs = extractSignatures("export const SOLID = 1, STEP = 2, RAY = 4, ALL = 7;\nexport const re = /[(]/, f = (a, b = 1) => a;\nexport const { x: renamed, y } = obj;\nexport async function g(options, { a } = {}, { b } = {}, ...rest) {}\nexport default 3;\n");
  assert.deepEqual(sigs.map(s => s.name), ['g', 'SOLID', 'STEP', 'RAY', 'ALL', 're', 'f', 'renamed', 'y', 'default']);
  const g = sigs.find(s => s.name === 'g'), params = toTsParams(g.params);
  assert.equal(params, 'options: any, options2?: { a?: any; [key: string]: any }, options3?: { b?: any; [key: string]: any }, ...rest: any[]');
  assert.equal(g.async, true);
  // the real modules: collide's flags, and a function of several destructured options
  const collide = readFileSync(join(root, 'src', 'collide', 'index.js'), 'utf8');
  assert.deepEqual(['SOLID', 'STEP', 'RAY', 'ALL'].filter(n => !extractSignatures(collide).some(s => s.name === n)), []);
  const dts = readFileSync(MODULES_OUT, 'utf8');
  for (const line of dts.split('\n').filter(l => /^\s*export function /.test(l))) {
    const names = [...line.replace(/\{[^{}]*\}/g, '{}').matchAll(/(?:^|[(,]\s*)(?:\.\.\.)?([A-Za-z_$][\w$]*)\??:/g)].map(m => m[1]);
    assert.equal(new Set(names).size, names.length, `a parameter named twice: ${line.trim().slice(0, 160)}`);
  }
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

test('a page that imports only subpaths type-checks, each through its types condition (tsc -p test/types/subpaths)', { skip: tsc ? false : 'TypeScript is not installed (npm ci in console/ installs it)' }, () => {
  const r = spawnSync(process.execPath, [tsc, '-p', join(root, 'test', 'types', 'subpaths')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `tsc found problems:\n${r.stdout}${r.stderr}`);
});
