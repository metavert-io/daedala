// Every op's settings are bounded (security round 8). A setting reaches an op from the scene's own text, a param from --set
// or the params file, or an agent's `set` through MCP; whatever drives a loop or an allocation must be held to a range
// before the op sees it:
//
//   - every value: SETTING_LIMITS (graph.js) bounds a list's entries, a string's characters, and how deep and how large an
//     object, array or any setting may be;
//   - an object, array or any setting has a check of its own (often src/ops/shapes.js: its keys and what each holds);
//   - a whole-number setting (a count) has a max, unless it is a seed;
//   - a number whose name says it is a duration, a count or a resolution has a max.
//
// A setting that has none of these is listed below with why it needs none. A new one fails this test until someone has
// looked at it. Each test here failed before round 8.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../../src/ops/index.js';
import * as G from '../../src/graph/graph.js';

const { validateSettings } = G;
// (the values round 8 set, should the module not say: this test then shows they were not enforced before)
const SETTING_LIMITS = G.SETTING_LIMITS ?? { items: 1 << 24, string: 1 << 20, depth: 32, entries: 1 << 24 };

const CODE = "values the scene's own code reads as params.name (the code is the scene's, and decides what they mean); SETTING_LIMITS bounds how large and deep they are";
const REASONS = {
  'wrangle.params': CODE,
  'fieldwrangle.params': CODE,
  'generate.params': CODE,
  'weather.res': 'a texel size (at least 1 cm), not a count: the texels it makes are held to the node\'s limits before they are made (plannedFits)',
  'ocean.time': 'the moment the sea is evaluated at: no loop or allocation grows with it',
  'caustics.time': 'the moment the sea is evaluated at: no loop or allocation grows with it',
};
const COUNTISH = /^(seconds|hours|years|days|time|duration|steps|substeps|iterations|cycles|count|frames|fps|bakeFps|res|resolution|segments|samples|particles|rows|cols|divisions|levels|sides|rings|passes|rays|dirs|shoots|drops|pieces|budget|variants|cars|walkers|storeys|triangles|seeds)$/i;

test('every op setting has a bound or a reason: object, array and any settings a check, counts and durations a max', () => {
  const unbounded = [], used = new Set();
  for (const op of registry.values()) for (const [k, s] of Object.entries(op.settings ?? {})) {
    const id = `${op.name}.${k}`;
    const why = ['object', 'array', 'any'].includes(s.type) ? (s.check ? null : 'an object, array or any setting with no check')
      : s.type === 'int' && k !== 'seed' ? (s.max !== undefined ? null : 'a count with no max')
        : s.type === 'number' && COUNTISH.test(k) ? (s.max !== undefined ? null : 'a duration, count or resolution with no max') : null;
    if (!why) continue;
    if (REASONS[id]) { used.add(id); continue; }
    unbounded.push(`${id}: ${why}`);
  }
  assert.deepEqual(unbounded, [], `\nGive these a bound (a check, a max), or a reason in REASONS:\n${unbounded.join('\n')}`);
  for (const id of Object.keys(REASONS)) assert.ok(used.has(id), `${id} is bounded now (or gone): take it off REASONS`);
});

test('SETTING_LIMITS: list entries, string characters, and the depth and size of object, array and any settings', () => {
  const op = { name: 'x', settings: { list: { type: 'numbers', default: [] }, words: { type: 'strings', default: [] }, s: { type: 'string', default: '' }, o: { type: 'object', default: {} }, a: { type: 'array', default: [] }, any: { type: 'any', default: null } } };
  const refused = given => assert.throws(() => validateSettings(op, given, 'n'), e => e.code === 'setting_range', JSON.stringify(given).slice(0, 80));
  refused({ list: new Array(SETTING_LIMITS.items + 1).fill(0) });
  refused({ words: ['x'.repeat(SETTING_LIMITS.string + 1)] });
  refused({ s: 'x'.repeat(SETTING_LIMITS.string + 1) });
  let deep = 0; for (let i = 0; i < SETTING_LIMITS.depth + 2; i++) deep = [deep];
  refused({ a: deep });
  let nest = {}; for (let i = 0; i < SETTING_LIMITS.depth + 2; i++) nest = { n: nest };
  refused({ o: nest });
  refused({ any: { x: 'y'.repeat(SETTING_LIMITS.string + 1) } });
  refused({ a: new Array(SETTING_LIMITS.entries + 1).fill(0) });
  refused({ o: { big: new Float32Array(SETTING_LIMITS.entries + 1) } });
  // within them, as before
  validateSettings(op, { list: [1, 2, 3], words: ['a'], s: 'abc', o: { a: [1, { b: 'c' }] }, a: [[1, 2], [3]], any: { f: () => 1 } }, 'n');
});

test('a nested setting is held to its shape: keys it knows, values within range (rockface, crag, glacier, campfire, export)', () => {
  const build = (op, given) => () => validateSettings(registry.get(op), given, 'n');
  const refused = (op, given) => assert.throws(build(op, given), e => e.code === 'setting_value', `${op} ${JSON.stringify(given).slice(0, 80)}`);
  const box = [[0, 0, 0], [10, 10, 10]];
  refused('rockface', { box, joints: [{ strike: 0, dip: 80, spacing: 1e-9 }] });
  refused('rockface', { box, strata: { spacing: 0 } });
  refused('rockface', { box: [[0, 0, 0]] });
  refused('crag', { flows: { count: 1e9 } });
  refused('crag', { beds: { spacing: 1e-6 } });
  refused('glacier', { schrund: { plugEvery: 0 } });
  refused('glacier', { crevasses: { step: 1e-9 } });
  refused('campfire', { blow: Array.from({ length: 1000 }, () => [0, 1, [0, 0, 0]]) });
  refused('campfire', { wind: [[0, 1, 2, 3]] });
  refused('export', { file: 'a.glb', skin: { skeleton: Array.from({ length: 2000 }, (_, i) => ({ name: `b${i}`, head: [0, 0, 0] })) } });
  refused('export', { file: 'a.glb', nodes: { a: { nonsense: 1 } } });
  refused('rigid', { moorings: [{ at: [0, 0, 0] }] });
  refused('creature', { shape: { arms: 1e9 } });
  // what the docs and examples give passes as before
  build('rockface', { box, joints: [{ strike: 0, dip: 85, spacing: 14, width: 0.8, depth: 2, open: 0.5 }] })();
  build('glacier', { crevasses: { threshold: 120e3, spacing: 0 }, schrund: { off: true } })();
  build('campfire', { wind: [[0, 1, 0], [10, 2, 0]], blow: [[1, 2, [0, 0.1, 0], 2]] })();
});
