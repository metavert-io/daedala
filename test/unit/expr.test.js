// The expression language used by assert, blast and the CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseExpression as parse, evaluateExpression as evaluate } from '../../src/index.js';
import { rejectsWith } from './helpers.js';

const ev = (src, scope = {}) => evaluate(parse(src), scope);

test('arithmetic, precedence, comparisons and logic', () => {
  assert.equal(ev('1 + 2 * 3'), 7);
  assert.equal(ev('(1 + 2) * 3'), 9);
  assert.equal(ev('2 ^ 3 ^ 2'), 512, '^ is right-associative');
  assert.equal(ev('-2 ^ 2'), -4);
  assert.equal(!!ev('1 < 2 && 3 >= 3'), true);
  assert.equal(!!ev('1 > 2 or not false'), true);
  assert.equal(ev('7 % 4'), 3);
});

test('dotted names and swizzles read the scope', () => {
  const scope = { bbox: { size: [1, 2, 3] }, point: { v: { mean: [0, -2.9, 0] } } };
  assert.equal(ev('bbox.size.y', scope), 2);
  assert.equal(ev('bbox.size[2]', scope), 3);
  assert.equal(ev('point.v.mean.y', scope), -2.9);
});

test('ordered: times in order, none of them never (-1)', () => {
  assert.equal(!!ev('ordered(1, 2, 2, 5)'), true);
  assert.equal(!!ev('ordered(1, 3, 2)'), false);
  assert.equal(!!ev('ordered(1, -1, 2)'), false);
  assert.equal(!!ev('ordered(0)'), true);
});

test('approx and within', () => {
  assert.equal(!!ev('approx(103, 100, 0.05)'), true);
  assert.equal(!!ev('approx(106, 100, 0.05)'), false);
  assert.equal(!!ev('within(0.94, 1, 0.1)'), true);
  assert.equal(!!ev('within(0.85, 1, 0.1)'), false);
  assert.equal(ev('clamp(5, 0, 1)'), 1);
  assert.equal(ev('len(v)', { v: [3, 4, 0] }), 5);
});

test('unknown names suggest what exists', async () => {
  const e = await rejectsWith('unknown_name', () => ev('bbox.sise.y', { bbox: { size: [1, 2, 3] } }));
  assert.match(e.hint ?? e.message, /size/);
});

test('syntax errors point at the position', async () => {
  const e = await rejectsWith('bad_expression', () => parse('points > '));
  assert.ok(e.details.pointer.includes('^'));
  await rejectsWith('bad_expression', () => parse(''));
  await rejectsWith('bad_expression', () => parse('(1 + 2'));
  await rejectsWith('bad_expression', () => parse('1 $ 2'));
});

test('a single & or | says to double it', async () => {
  const a = await rejectsWith('bad_expression', () => parse('a & b'));
  assert.match(a.message, /use '&&'/);
  const o = await rejectsWith('bad_expression', () => parse('a | b'));
  assert.match(o.message, /use '\|\|'/);
});

test('chained comparisons are refused rather than guessed', async () => {
  const e = await rejectsWith('bad_expression', () => parse('0 < x < 1'));
  assert.match(e.message, /chained/);
});
