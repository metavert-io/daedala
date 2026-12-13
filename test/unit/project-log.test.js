// The run log: what cooks, CLI and MCP runs and bakes write to <project>/.daedala/log.jsonl; source tags; rotation; reading
// and filtering; a logging failure never breaks a cook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { tempDir, trusted } from './helpers.js';
import { loadGraph, cook, graph } from '../../src/index.js';
import { capture } from '../../src/cli/main.js';
import { readLog, logEvent, flushLogs, parseSince, formatEvent } from '../../src/project/log.js';
import { listProjects } from '../../src/project/registry.js';
import { withRunContext, runContext, detectAgent } from '../../src/project/context.js';

const SRC = new URL('../../src/index.js', import.meta.url).href;
const scene = (name, body) => `import { graph } from 'daedala';\nexport default graph('${name}', g => {\n${body}\n});\n`;
function project(files = {}) {
  const dir = tempDir();
  const all = { 'daedala.json': JSON.stringify({ name: 'logtest', bakes: [{ name: 'bake', run: 'node bake.mjs', outputs: ['data/**'] }], outputs: ['data/**'] }),
    'scenes/a.ts': scene('a', "  const b = g.box('b', { size: [1, 2, 3] });\n  const t = g.transform('t', b, { translate: [0, 1, 0] });\n  g.assert('tall', t, { expect: 'bbox.size.y > 1.5' });\n  g.output(t);"), ...files };
  for (const [f, text] of Object.entries(all)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
  return trusted(dir);
}
const events = dir => { flushLogs(); return readLog(join(dir, '.daedala')); };

test('a library cook in a project logs cook.start, every node and cook.end as source script, and registers the project', async () => {
  const dir = project();
  const g = await loadGraph(join(dir, 'scenes', 'a.ts'));
  await cook(g, { targets: ['t'] });
  const ev = events(dir);
  assert.deepEqual(ev.map(e => e.type), ['cook.start', 'node', 'node', 'cook.end']);
  for (const e of ev) { assert.equal(e.source, 'script'); assert.equal(e.graph, 'a'); assert.equal(e.run, ev[0].run); assert.equal(e.pid, process.pid); assert.ok(Date.parse(e.ts)); }
  const [b, t] = ev.filter(e => e.type === 'node');
  assert.equal(b.node, 'b'); assert.equal(b.op, 'box'); assert.equal(b.cached, false); assert.equal(b.key.length, 16); assert.ok(b.bytes > 0); assert.ok(b.rss > 0); assert.ok(b.peak > 0); assert.equal(b.points, 8);
  assert.equal(ev[3].ok, true); assert.equal(ev[3].cooked, 2); assert.equal(ev[3].cached, 0);
  assert.ok(existsSync(join(dir, '.daedala', 'cache')), 'the project cache sits at the project root');
  assert.ok(listProjects().some(p => p.dir === dir && p.via === 'cook'));
  await cook(g, { targets: ['t'] });
  assert.deepEqual(events(dir).slice(-3, -1).map(e => e.cached), ['memory', 'memory']);
});

test('CLI runs are tagged cli with their command and one run id each; DAEDALA_SOURCE overrides; failures carry the typed error', async () => {
  const dir = project({ 'scenes/bad.ts': scene('bad', "  const b = g.box('b', {});\n  g.wrangle('w', b, { code: ({ P }) => { throw new Error('boom'); } });") });
  await capture(['cook', join(dir, 'scenes', 'a.ts')]);
  await capture(['test', join(dir, 'scenes', 'a.ts')]);
  let ev = events(dir);
  const cli = ev.filter(e => e.source === 'cli');
  assert.ok(cli.length >= 6);
  assert.deepEqual([...new Set(cli.map(e => e.command))].sort(), ['cook', 'test']);
  assert.equal(new Set(cli.filter(e => e.command === 'cook').map(e => e.run)).size, 1);
  assert.notEqual(cli.find(e => e.command === 'cook').run, cli.find(e => e.command === 'test').run);
  const a = ev.find(e => e.type === 'assert');
  assert.equal(a.node, 'tall'); assert.equal(a.ok, true); assert.equal(a.checks[0].expect, 'bbox.size.y > 1.5');
  process.env.DAEDALA_SOURCE = 'console';
  try { await capture(['cook', join(dir, 'scenes', 'a.ts')]); } finally { delete process.env.DAEDALA_SOURCE; }
  assert.equal(events(dir).at(-1).source, 'console');
  const r = await capture(['cook', join(dir, 'scenes', 'bad.ts')]);
  assert.equal(r.code, 1);
  const end = events(dir).at(-1);
  assert.equal(end.type, 'cook.end'); assert.equal(end.ok, false); assert.equal(end.error.code, 'op_crashed'); assert.equal(end.error.node, 'w'); assert.ok(end.error.hint);
  const bad = await capture(['cook', join(dir, 'scenes', 'a.ts'), 'nope']);
  assert.equal(bad.result.error.code, 'unknown_node');
  assert.equal(events(dir).at(-1).error.code, 'unknown_node');
});

test('daedala log reads and filters: --type, --run, --since, --limit, --source; text lines for people', async () => {
  const dir = project();
  await capture(['cook', join(dir, 'scenes', 'a.ts'), '--force']);
  await capture(['test', join(dir, 'scenes', 'a.ts')]);
  const all = (await capture(['log', '--project', dir])).result.events;
  assert.ok(all.length >= 8);
  const ends = (await capture(['log', '--project', dir, '--type', 'cook'])).result.events;
  assert.ok(ends.every(e => e.type.startsWith('cook.')));
  const run = all[0].run;
  assert.ok((await capture(['log', '--project', dir, '--run', run])).result.events.every(e => e.run === run));
  assert.equal((await capture(['log', '--project', dir, '--limit', '2'])).result.events.length, 2);
  assert.equal((await capture(['log', '--project', dir, '--since', '1h'])).result.events.length, all.length);
  assert.equal((await capture(['log', '--project', dir, '--source', 'mcp'])).result.events.length, 0);
  assert.equal((await capture(['log', '--project', dir, '--since', 'yesterday-ish'])).code, 2);
  for (const e of all) assert.ok(formatEvent(e).includes(e.run.slice(-6)));
  assert.ok(Math.abs(parseSince('2h', 1e9) - (1e9 - 7.2e6)) < 1); assert.equal(parseSince('2026-12-12T00:00:00Z'), Date.parse('2026-12-12T00:00:00Z'));
});

test('the log rotates by size, and reading goes across the rotated files', () => {
  const dir = tempDir();
  process.env.DAEDALA_LOG_MAX = '2000';
  try {
    for (let i = 0; i < 60; i++) { logEvent(dir, { type: 'note', i, pad: 'x'.repeat(40) }); flushLogs(); }
  } finally { delete process.env.DAEDALA_LOG_MAX; }
  const files = readdirSync(dir).sort();
  assert.ok(files.includes('log.1.jsonl') && files.includes('log.jsonl'), files.join(', '));
  assert.ok(!files.includes('log.4.jsonl'));
  const ev = readLog(dir);
  assert.ok(ev.length > 20 && ev.length < 60, `${ev.length} events kept`);
  assert.deepEqual(ev.map(e => e.i), [...ev.map(e => e.i)].sort((a, b) => a - b), 'oldest first');
  assert.equal(ev.at(-1).i, 59);
});

test('a log that cannot be written never breaks a cook; DAEDALA_NO_LOG=1 writes nothing', async () => {
  const dir = project();
  mkdirSync(join(dir, '.daedala', 'log.jsonl'), { recursive: true });   // a folder where the file should be
  const g = await loadGraph(join(dir, 'scenes', 'a.ts'));
  const r = await cook(g, { targets: ['t'], force: true });
  assert.equal(r.nodes.length, 2);
  const quiet = project();
  process.env.DAEDALA_NO_LOG = '1';
  try { await cook(await loadGraph(join(quiet, 'scenes', 'a.ts')), { targets: ['t'], force: true }); flushLogs(); } finally { delete process.env.DAEDALA_NO_LOG; }
  assert.ok(!existsSync(join(quiet, '.daedala', 'log.jsonl')));
});

test('graphs cooked in code with a cache folder given log beside that cache', async () => {
  const dir = tempDir(), cacheDir = join(dir, '.daedala', 'cache');
  await cook(graph('code', g => { g.box('b', {}); }), { cacheDir });
  assert.deepEqual(events(dir).map(e => e.type), ['cook.start', 'node', 'cook.end']);
});

test('run context: nested runs get their own ids; agents are recognised from the environment', async () => {
  const outer = runContext().run;
  await withRunContext({ source: 'cli', command: 'x' }, async () => {
    const c = runContext();
    assert.equal(c.source, 'cli'); assert.equal(c.command, 'x'); assert.notEqual(c.run, outer);
  });
  assert.equal(runContext().run, outer);
  assert.equal(detectAgent({ CLAUDECODE: '1' }), 'claude-code'); assert.equal(detectAgent({ DAEDALA_AGENT: 'me' }), 'me'); assert.equal(detectAgent({}), null);
});

test("daedala bake runs the manifest bake in the project, and the bake script's own cooks join its run", async () => {
  const dir = project({ 'bake.mjs': `import { loadGraph, cook } from ${JSON.stringify(SRC)};\nimport { mkdirSync, writeFileSync } from 'node:fs';\nconst g = await loadGraph('scenes/a.ts');\nawait cook(g, { targets: ['t'] });\nmkdirSync('data', { recursive: true }); writeFileSync('data/out.bin', 'abc');\nconsole.log('baked');\n` });
  const r = await capture(['bake', '--project', dir]);
  assert.equal(r.code, 0, JSON.stringify(r.result));
  assert.equal(r.result.bake, 'bake'); assert.equal(r.result.outputs.count, 1); assert.equal(r.result.outputs.written, 1); assert.ok(r.result.tail.includes('baked'));
  const ev = events(dir).filter(e => e.run === r.result.run);
  assert.deepEqual(ev.map(e => e.type), ['bake.start', 'cook.start', 'node', 'node', 'cook.end', 'bake.end']);
  assert.ok(ev.every(e => e.source === 'cli'));
  assert.equal(ev[1].command, 'bake bake'); assert.notEqual(ev[1].pid, process.pid);
  writeFileSync(join(dir, 'bake.mjs'), 'process.exit(3);\n');
  const f = await capture(['bake', '--project', dir]);
  assert.equal(f.result.error.code, 'bake_failed'); assert.equal(f.result.error.details.exit, 3);
  assert.equal(events(dir).at(-1).ok, false);
  assert.equal((await capture(['bake', 'nope', '--project', dir])).result.error.code, 'unknown_bake');
});

test('MCP runs are tagged mcp, with the client that said who it is as the agent', async () => {
  const dir = project();
  // the MCP server works inside its root (--root): the project
  const child = spawn(process.execPath, [new URL('../../bin/daedala.js', import.meta.url).pathname, 'mcp', '--root', dir], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDECODE: '' } });
  const replies = [];
  let buf = '';
  child.stdout.on('data', d => { buf += d; let k; while ((k = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, k))); buf = buf.slice(k + 1); } });
  const send = m => child.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'test-client', version: '1.0' } } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'daedala_run', arguments: { action: 'cook', scene: join(dir, 'scenes', 'a.ts') } } });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'daedala_run', arguments: { action: 'log', project: dir, args: ['--type', 'cook'] } } });
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'daedala_run', arguments: { action: 'cook' } } });
  for (let t = 0; t < 200 && replies.length < 4; t++) await new Promise(r => setTimeout(r, 50));
  child.kill();
  const by = Object.fromEntries(replies.map(r => [r.id, r]));
  assert.equal(by[2].result.isError, false);
  const logged = JSON.parse(by[3].result.content[0].text).events;
  assert.ok(logged.length >= 2);
  for (const e of logged) { assert.equal(e.source, 'mcp'); assert.equal(e.agent, 'test-client/1.0'); assert.equal(e.command, 'cook'); }
  assert.equal(by[4].result.isError, true);
});
