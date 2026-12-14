// assert: checks that live in the graph. Each expression is evaluated over the input's stats (what `daedala inspect`
// prints); a false one fails the cook, or is recorded and the cook goes on under `daedala test`.
import { parse, evaluate } from '../expr.js';
import { stats } from '../geo/stats.js';
import { DaedalaError } from '../errors.js';

const assert = {
  name: 'assert', version: 1, category: 'check', sideEffect: true,
  summary: "Checks on the input's stats; passes the input through unchanged. A false check fails the cook (or is reported by `daedala test`).",
  inputs: { min: 1, max: 1 },
  settings: {
    expect: { type: 'exprs', required: true, doc: "One expression or a list, over the names `daedala inspect` shows: points, prims, bbox.size.y, point.v.mean[1], point.P.max.y, mesh.openEdges, detail.x, frames.count, fields.terrain.layers.height.max... Functions include approx(a, b, relTol), within(a, b, absTol) and ordered(a, b, ...) (none negative, each at least the one before: a machine's stage times in order)." },
    known: { type: 'string', default: '', doc: 'Marks a known failure: the reason, with a date. It is reported, but does not fail the cook or the test run.' },
    values: { type: 'strings', default: [], doc: 'Extra expressions whose values are reported with the result (to see the numbers behind a check).' },
  },
  example: "g.assert('watertight', mesh, { expect: ['mesh.openEdges == 0', 'points > 100'] })",
  cook(ctx, [src], s) {
    const st = stats(src), results = [];
    for (const e of s.expect) results.push({ expect: e, ok: !!evaluate(parse(e), st) });
    const values = {};
    for (const v of s.values) values[v] = evaluate(parse(v), st);
    const failed = results.filter(r => !r.ok);
    const report = { ok: failed.length === 0, checks: results, ...(s.values.length ? { values } : {}), ...(s.known ? { known: s.known } : {}) };
    ctx.report(report);
    if (failed.length && !s.known && !ctx.keepGoing) {
      throw new DaedalaError('assert_failed', `Check failed in '${ctx.node}': ${failed.map(f => f.expect).join('; ')}`, { node: ctx.node, op: 'assert', hint: 'Run `daedala inspect` on the input to see the actual values.', details: report });
    }
    return src;
  },
};

export default [assert];
