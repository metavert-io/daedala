// Checks for an op's object and array settings: which keys they take and what each holds, so a value nested in one (a
// spacing that sets how many joints a face gets, a count of flows, a list a step works through) is held to a range as a
// top-level setting is (graph.js checkValue), and a misspelt key is an error rather than silently ignored.
//
//   const check = shaped(obj({ spacing: num(0.05, 1e4), gap: vec(2, 0, 10), kind: int(0, 7) }));
//   settings: { joints: { type: 'array', default: [], check: shaped(listOf(obj({ ... }), 16)) } }
//
// A failed check is a DaedalaError 'setting_value' naming the setting and the path inside it. What passes is returned as a
// copy (structuredClone), so a caller's object is never shared with the op.
import { fail } from '../errors.js';

export const num = (lo = -Infinity, hi = Infinity) => ({ kind: 'num', lo, hi });
export const int = (lo = -(2 ** 31), hi = 2 ** 31) => ({ kind: 'int', lo, hi });
export const vec = (n, lo = -Infinity, hi = Infinity) => ({ kind: 'vec', n, lo, hi });
export const bool = { kind: 'bool' };
export const str = (max = 256) => ({ kind: 'str', max });
export const oneOf = (...values) => ({ kind: 'enum', values });
export const listOf = (item, max, min = 0) => ({ kind: 'list', item, max, min });
export const obj = (keys, { required = [] } = {}) => ({ kind: 'obj', keys, required });
export const record = (value, max) => ({ kind: 'record', value, max });
export const either = (...alts) => ({ kind: 'either', alts });
// numbers, words, true or false and lists of them a few deep, at most `max` values in all (a preset's overrides)
export const plain = ({ lo = -1e6, hi = 1e6, max = 256, depth = 4, word = 64 } = {}) => ({ kind: 'plain', lo, hi, max, depth, word });

const show = x => JSON.stringify(x)?.slice(0, 60) ?? String(x);
function test(x, sh, path, bad) {
  switch (sh.kind) {
    case 'num': if (typeof x !== 'number' || !Number.isFinite(x) || x < sh.lo || x > sh.hi) bad(path, `a number from ${sh.lo} to ${sh.hi}`, x); return;
    case 'int': if (!Number.isInteger(x) || x < sh.lo || x > sh.hi) bad(path, `a whole number from ${sh.lo} to ${sh.hi}`, x); return;
    case 'vec': if (!Array.isArray(x) || x.length !== sh.n || !x.every(v => typeof v === 'number' && Number.isFinite(v) && v >= sh.lo && v <= sh.hi)) bad(path, `${sh.n} numbers${sh.lo > -Infinity || sh.hi < Infinity ? ` from ${sh.lo} to ${sh.hi}` : ''}`, x); return;
    case 'bool': if (typeof x !== 'boolean') bad(path, 'true or false', x); return;
    case 'str': if (typeof x !== 'string' || x.length > sh.max) bad(path, `a string of at most ${sh.max} characters`, x); return;
    case 'enum': if (!sh.values.includes(x)) bad(path, `one of ${sh.values.map(show).join(', ')}`, x); return;
    case 'list':
      if (!Array.isArray(x) || x.length > sh.max || x.length < sh.min) bad(path, `a list of ${sh.min ? `${sh.min} to ` : 'at most '}${sh.max}`, x);
      x.forEach((y, i) => test(y, sh.item, `${path}[${i}]`, bad)); return;
    case 'obj':
      if (x === null || typeof x !== 'object' || Array.isArray(x)) bad(path, `an object with ${Object.keys(sh.keys).join(', ')}`, x);
      for (const k of Object.keys(x)) { if (!Object.hasOwn(sh.keys, k)) bad(`${path}.${k}`, `one of ${Object.keys(sh.keys).join(', ')} (no '${k}')`, x[k]); if (x[k] !== undefined) test(x[k], sh.keys[k], `${path}.${k}`, bad); }
      for (const k of sh.required) if (x[k] === undefined) bad(`${path}.${k}`, 'given', undefined);
      return;
    case 'record': {
      if (x === null || typeof x !== 'object' || Array.isArray(x)) bad(path, 'an object of { name: value }', x);
      const ks = Object.keys(x);
      if (ks.length > sh.max) bad(path, `at most ${sh.max} names`, ks.length);
      for (const k of ks) { if (k.length > 128) bad(path, 'names of at most 128 characters', k); test(x[k], sh.value, `${path}.${k}`, bad); }
      return;
    }
    case 'either': {
      for (const a of sh.alts) { try { test(x, a, path, (p, want, v) => { throw Object.assign(new Error(want), { p, want, v }); }); return; } catch (e) { if (!e.want) throw e; } }
      bad(path, sh.alts.map(a => a.kind).join(' or '), x); return;
    }
    case 'plain': {
      let count = 0;
      const walk = (y, p, d) => {
        if (++count > sh.max) bad(path, `at most ${sh.max} values`, count);
        if (typeof y === 'number') { if (!Number.isFinite(y) || y < sh.lo || y > sh.hi) bad(p, `a number from ${sh.lo} to ${sh.hi}`, y); return; }
        if (typeof y === 'boolean') return;
        if (typeof y === 'string') { if (y.length > sh.word) bad(p, `a word of at most ${sh.word} characters`, y); return; }
        if (Array.isArray(y) && d < sh.depth) { y.forEach((z, i) => walk(z, `${p}[${i}]`, d + 1)); return; }
        if (y && typeof y === 'object' && !Array.isArray(y) && Object.getPrototypeOf(y) === Object.prototype && d < sh.depth) { for (const [k, z] of Object.entries(y)) walk(z, `${p}.${k}`, d + 1); return; }
        bad(p, 'a number, a word, true or false, or a list of them', y);
      };
      walk(x, path, 0); return;
    }
    default: throw new Error(`shapes: unknown kind ${sh.kind}`);
  }
}

/** A setting's check (graph.js validateSettings) from a shape: refuses what does not fit it, returns a copy of what does. */
export function shaped(shape) {
  return (v, key, op, node) => {
    test(v, shape, key, (path, want, got) => fail('setting_value', `${op.name} setting ${path} (node '${node}') must be ${want}, got ${show(got)}.`, { node, op: op.name, hint: op.settings?.[key]?.doc }));
    return structuredClone(v);
  };
}
