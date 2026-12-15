// The command line through capture() (what the MCP server uses), init, and the MCP server over stdio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capture } from '../../src/cli/main.js';
import { tempDir } from './helpers.js';

test('capture returns one JSON result per command, errors included', async () => {
  const f = await capture(['find', 'water']);
  assert.equal(f.code, 0); assert.ok(f.result.ops.some(o => o.name === 'shallow'));
  const d = await capture(['describe', 'shalow']);
  assert.equal(d.code, 1); assert.equal(d.result.error.code, 'unknown_op'); assert.match(d.result.error.hint, /shallow/);
  const u = await capture(['frobnicate']);
  assert.equal(u.code, 2);
});

test('init makes a project whose scene passes its checks', async () => {
  const dir = join(tempDir(), 'proj');
  const r = await capture(['init', dir, '--yes']);   // (it shows what it will trust and asks; no terminal here: --yes)
  assert.equal(r.code, 0);
  assert.deepEqual(readdirSync(dir).sort(), ['.gitignore', 'AGENTS.md', 'README.md', 'daedala.json', 'package.json', 'scenes']);
  assert.match(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies.daedala, /^(file:|\^)/);
  const t = await capture(['test', join(dir, 'scenes')]);
  assert.equal(t.code, 0); assert.equal(t.result.passed, 2);
  assert.equal((await capture(['init', dir])).result.error.code, 'not_empty');
});

test('the MCP server lists its tools and answers a call', async () => {
  const child = spawn(process.execPath, [new URL('../../bin/daedala.js', import.meta.url).pathname, 'mcp'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const replies = [];
  let buf = '';
  child.stdout.on('data', d => { buf += d; let k; while ((k = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, k))); buf = buf.slice(k + 1); } });
  const send = m => child.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'daedala_describe', arguments: { op: 'cables' } } });
  send({ jsonrpc: '2.0', id: 4, method: 'nope' });
  // (up to 15 s: with the whole suite running at once, the server can take a few seconds to start)
  for (let t = 0; t < 300 && replies.length < 4; t++) await new Promise(r => setTimeout(r, 50));
  child.kill();
  const by = Object.fromEntries(replies.map(r => [r.id, r]));
  assert.equal(by[1].result.serverInfo.name, 'daedala');
  assert.deepEqual(by[2].result.tools.map(t => t.name), ['daedala_find', 'daedala_describe', 'daedala_catalog', 'daedala_inspect', 'daedala_render', 'daedala_test', 'daedala_run']);
  assert.equal(by[3].result.isError, false); assert.match(by[3].result.content[0].text, /slack/);
  assert.equal(by[4].error.code, -32601);
});

test('daedala test on a folder never imports a module without a default export (a bake script would run)', async () => {
  const { writeFileSync, existsSync, mkdirSync } = await import('node:fs');
  const dir = join(tempDir(), 'scenes'), marker = join(dir, '..', 'ran.txt');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.ts'), "import { graph } from 'daedala';\nexport default graph('a', g => { const b = g.box('b', {}); g.assert('ok', b, { expect: 'points == 8' }); });\n");
  writeFileSync(join(dir, 'x.bake.ts'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n`);
  // (files in no project: run on the command line only when asked, --allow-loose)
  const r = await capture(['test', dir, '--allow-loose']);
  assert.equal(r.code, 0); assert.equal(r.result.passed, 1);
  assert.ok(r.result.results.some(x => x.skipped && x.file.endsWith('x.bake.ts')));
  assert.equal(existsSync(marker), false);
});
