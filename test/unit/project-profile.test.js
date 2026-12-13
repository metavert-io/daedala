// Profiling from the run log: time and memory by node and op; DAEDALA_PROFILE=1 samples each node's peak memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, trusted } from './helpers.js';
import { capture } from '../../src/cli/main.js';
import { profile } from '../../src/project/profile.js';

test('profile ranks cooked nodes and ops by time or memory and leaves cache hits out', () => {
  const ev = [
    { type: 'node', graph: 'g', node: 'a', op: 'box', cached: false, ms: 10, peakUp: 0, samplePeak: 5e8 },
    { type: 'node', graph: 'g', node: 'b', op: 'erode', cached: false, ms: 300, peakUp: 2e8, samplePeak: 9e8 },
    { type: 'node', graph: 'g', node: 'a', op: 'box', cached: false, ms: 30 },
    { type: 'node', graph: 'g', node: 'b', op: 'erode', cached: 'disk', ms: 2 },
    { type: 'node', graph: 'h', node: 'c', op: 'box', cached: false, ms: 50, samplePeak: 1e9 },
    { type: 'cook.end' }, { type: 'cook.end' },
  ];
  const r = profile(ev);
  assert.equal(r.cooks, 2); assert.deepEqual(r.total, { ms: 390, cooked: 4, cached: 1, cachedMs: 2 });
  assert.deepEqual(r.nodes.map(n => [n.node, n.ms, n.cooks, n.maxMs]), [['b', 300, 1, 300], ['c', 50, 1, 50], ['a', 40, 2, 30]]);
  assert.deepEqual(r.ops.map(o => [o.op, o.ms]), [['erode', 300], ['box', 90]]);
  assert.equal(r.ops[1].peak, 1e9); assert.equal(+r.nodes[0].share.toFixed(3), 0.769);
  assert.deepEqual(profile(ev, { by: 'peak' }).nodes.map(n => n.node), ['c', 'b', 'a']);
});

test('with DAEDALA_PROFILE=1 cooked nodes carry their sampled peak; daedala profile reads it back', async () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'));
  writeFileSync(join(dir, 'daedala.json'), '{"name": "proftest"}'); trusted(dir);
  writeFileSync(join(dir, 'scenes', 'p.ts'), "import { graph } from 'daedala';\nexport default graph('prof', g => { const a = g.grid('a', { size: [4, 4], rows: 300, cols: 301 }); g.subdivide('b', a, {}); });\n");
  process.env.DAEDALA_PROFILE = '1';
  try { assert.equal((await capture(['cook', join(dir, 'scenes', 'p.ts')])).code, 0); } finally { delete process.env.DAEDALA_PROFILE; }
  const r = (await capture(['profile', '--project', dir])).result;
  assert.equal(r.total.cooked, 2);
  for (const n of r.nodes) assert.ok(n.peak > 1e7, `${n.node}: ${n.peak}`);
  assert.equal((await capture(['profile', '--project', dir, '--by', 'size'])).code, 2);
});
