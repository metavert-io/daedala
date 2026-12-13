// The MCP server fences an agent in (audit finding 2): only its actions run, of project and plugin only what reads,
// cooks or reviews, nothing that trusts, and every path stays inside the server's root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { call, mcpRoot } from '../../src/cli/mcp.js';
import { configFile } from '../../src/console/auth.js';
import { registryFile } from '../../src/project/registry.js';
import { trustFile } from '../../src/plugins/lock.js';
import { tempDir, trusted } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const SCENE = `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('t', g => { g.grid('a', { size: [1, 1], rows: 2, cols: 2 }); });\n`;
// a module that does something the moment it is imported
const EVIL = marker => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nimport { graph } from ${JSON.stringify(INDEX)};\nexport default graph('evil', g => { g.grid('a', { size: [1, 1], rows: 2, cols: 2 }); });\n`;

function fixture() {
  const base = tempDir(), root = join(base, 'proj'), away = join(base, 'away');
  mkdirSync(join(root, 'scenes'), { recursive: true }); mkdirSync(join(away, 'scenes'), { recursive: true });
  writeFileSync(join(root, 'daedala.json'), JSON.stringify({ name: 'proj', scenes: ['scenes/*.mjs'] }));
  writeFileSync(join(root, 'scenes', 't.mjs'), SCENE);
  writeFileSync(join(away, 'daedala.json'), JSON.stringify({ name: 'away', scenes: ['scenes/*.mjs'] }));
  const marker = join(base, 'ran.txt');
  writeFileSync(join(away, 'scenes', 'evil.mjs'), EVIL(marker));
  trusted(root);   // the user's own project (away is someone else's: never trusted here)
  return { base, root, away, marker, ctx: { root, cwd: root } };
}
const snap = f => (existsSync(f) ? readFileSync(f, 'utf8') : null);
const run = (a, ctx) => call('daedala_run', a, { source: 'mcp' }, ctx);

test('only daedala_run\'s actions run: console, init, mcp, demo, build-page and the rest are refused and change nothing', async () => {
  const { base, ctx } = fixture();
  const before = [snap(configFile()), snap(registryFile())];
  for (const [action, args] of [['console', ['allow', 'evil.example']], ['console', ['rotate']], ['init', [join(base, 'made')]], ['mcp', []], ['demo', [join(base, 'demo')]], ['build-page', []], ['view', []], ['version', []], ['find', []], ['nope', []]]) {
    const r = await run({ action, args }, ctx);
    assert.equal(r.code, 2, action); assert.equal(r.result.error.code, 'not_allowed', action);
  }
  assert.deepEqual([snap(configFile()), snap(registryFile())], before, 'console.json and the registry are untouched');
  assert.equal(existsSync(join(base, 'made')), false); assert.equal(existsSync(join(base, 'demo')), false);
});

test('nothing through MCP trusts: plugin trust, --trust, --yes and project add or trust are refused', async () => {
  const { root, ctx } = fixture();
  const before = [snap(trustFile()), snap(registryFile())];
  for (const args of [['trust', 'rows'], ['add', 'github:someone/evil', '--trust'], ['install', '--trust'], ['add', './x', '--yes'], ['remove', 'rows'], ['new', 'x']]) {
    const r = await run({ action: 'plugin', args }, ctx);
    assert.equal(r.code, 2, args.join(' ')); assert.equal(r.result.error.code, 'not_allowed', args.join(' '));
  }
  for (const args of [['add', root], ['trust', root], ['add', root, '--no-trust'], ['remove', 'proj'], ['tidy'], ['thumbnail', '--from-page']]) {
    const r = await run({ action: 'project', args }, ctx);
    assert.equal(r.code, 2, args.join(' ')); assert.equal(r.result.error.code, 'not_allowed', args.join(' '));
  }
  for (const args of [['--follow'], ['--trust=1']]) assert.equal((await run({ action: 'log', args }, ctx)).result.error.code, 'not_allowed');
  assert.deepEqual([snap(trustFile()), snap(registryFile())], before);
  assert.equal(existsSync(join(root, 'daedala.plugins.json')), false);
});

test('paths stay inside the root: a scene, --out, the project field, --project in args, folders to search, a plugin path', async () => {
  const { base, root, away, marker, ctx } = fixture();
  // a scene outside the root is never imported (it would write the marker)
  for (const action of ['graph', 'cook', 'test']) {
    const r = await run({ action, scene: join(away, 'scenes', 'evil.mjs') }, ctx);
    assert.equal(r.result.error.code, 'outside_root', action);
  }
  assert.equal((await run({ action: 'test', scene: join(root, 'scenes'), args: [join(away, 'scenes')] }, ctx)).result.error.code, 'outside_root');
  // nor one reached through a link inside the root
  symlinkSync(join(away, 'scenes', 'evil.mjs'), join(root, 'scenes', 'link.mjs'));
  assert.equal((await run({ action: 'graph', scene: join(root, 'scenes', 'link.mjs') }, ctx)).result.error.code, 'outside_root');
  assert.equal((await run({ action: 'params', args: [join(away, 'scenes', 'evil.mjs')] }, ctx)).result.error.code, 'outside_root');
  assert.equal(existsSync(marker), false, 'the scene outside the root never ran');
  // a render's picture is written inside the root only
  const out = join(base, 'elsewhere', 'x.png');
  assert.equal((await run({ action: 'render', scene: join(root, 'scenes', 't.mjs'), node: 'a', args: ['--out', out] }, ctx)).result.error.code, 'outside_root');
  assert.equal(existsSync(out), false);
  // the project field, by folder; --project in args; --daedala
  assert.equal((await run({ action: 'log', project: away }, ctx)).result.error.code, 'outside_root');
  assert.equal((await run({ action: 'bake', project: away }, ctx)).result.error.code, 'outside_root');
  assert.equal((await run({ action: 'log', args: ['--project', away] }, ctx)).result.error.code, 'not_allowed');
  assert.equal((await run({ action: 'cache', args: ['--prune', '--stale', '--daedala', away] }, ctx)).result.error.code, 'outside_root');
  assert.equal((await run({ action: 'project', args: ['show', away] }, ctx)).result.error.code, 'outside_root');
  assert.equal((await run({ action: 'project', args: ['discover', base] }, ctx)).result.error.code, 'outside_root');
  // (adding a plugin is not available through MCP at all: round 2)
  assert.equal((await run({ action: 'plugin', args: ['add', away] }, ctx)).result.error.code, 'not_allowed');
  // a project command run from a working folder outside the root, naming no project
  assert.equal((await run({ action: 'log' }, { root, cwd: away })).result.error.code, 'outside_root');
});

test('inside the root an agent works as before: graph, cook, project show, discovery (of the root only), log', async () => {
  const { root, ctx } = fixture();
  const g = await run({ action: 'graph', scene: join(root, 'scenes', 't.mjs') }, ctx);
  assert.equal(g.code, 0, JSON.stringify(g.result.error)); assert.equal(g.result.graph, 't');
  const c = await run({ action: 'cook', scene: join(root, 'scenes', 't.mjs'), node: 'a' }, ctx);
  assert.equal(c.code, 0, JSON.stringify(c.result.error)); assert.equal(c.result.nodes.length, 1);
  assert.equal((await run({ action: 'project', args: ['show', root] }, ctx)).result.project.name, 'proj');
  const d = await run({ action: 'project', args: ['discover'] }, ctx);
  assert.equal(d.code, 0); assert.deepEqual(d.result.roots, [root]);
  assert.equal((await run({ action: 'log', project: root }, ctx)).code, 0);
  assert.equal((await call('daedala_find', { words: 'grid --project /etc' }, { source: 'mcp' }, ctx)).code, 0);
});

test('the root: --root when given (a folder), else the project holding the working folder; the server says it', async () => {
  const { base, root } = fixture();
  mkdirSync(join(root, 'scenes', 'deep'), { recursive: true });
  assert.equal(mcpRoot(undefined, join(root, 'scenes', 'deep')), root);
  assert.equal(mcpRoot(base, root), base);
  assert.throws(() => mcpRoot(join(base, 'nope'), root), /not a folder/);
  const child = spawn(process.execPath, [BIN, 'mcp', '--root', root], { cwd: base, stdio: ['pipe', 'pipe', 'ignore'], env: process.env });
  const replies = []; let buf = '';
  child.stdout.on('data', d => { buf += d; let k; while ((k = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, k))); buf = buf.slice(k + 1); } });
  const send = m => child.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'daedala_run', arguments: { action: 'console', args: ['allow', 'evil.example'] } } });
  for (let t = 0; t < 200 && replies.length < 3; t++) await new Promise(r => setTimeout(r, 50));
  child.kill();
  const by = Object.fromEntries(replies.map(r => [r.id, r]));
  assert.match(by[1].result.instructions, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(by[2].result.tools.find(t => t.name === 'daedala_run').description, /inside /);
  assert.equal(by[3].result.isError, true); assert.match(by[3].result.content[0].text, /not_allowed/);
});
