// A small, strict expression language for assertions (over `stats`) and selections (per point or prim).
//   numbers, strings, names with dots (bbox.size.y, point.v.mean.y, P.x), indexing (bbox.min[1])
//   + - * / % ^, comparisons < <= > >= == !=, && || ! (also: and, or, not), parentheses
//   functions: abs min max sqrt floor ceil round sin cos exp log atan2 clamp smoothstep len approx(a, b, relTol) within(a, b, absTol)
//   ordered(a, b, ...) (none negative, each at least the one before: stage times in order)
// It is parsed here, never handed to eval, and anything it does not understand is an error with a position.
import { fail, suggest } from './errors.js';

// (tables without a prototype, and lookups of own properties only: 'constructor', '__proto__' or 'toString' name nothing)
const FUNCS = Object.assign(Object.create(null), {
  abs: Math.abs, min: Math.min, max: Math.max, sqrt: Math.sqrt, floor: Math.floor, ceil: Math.ceil, round: Math.round,
  sin: Math.sin, cos: Math.cos, exp: Math.exp, log: Math.log, atan2: Math.atan2, clamp: (x, a, b) => Math.min(Math.max(x, a), b),
  smoothstep: (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); },
  len: v => (Array.isArray(v) ? Math.hypot(...v) : Math.abs(v)),
  approx: (a, b, rel = 0.05) => Math.abs(a - b) <= rel * Math.max(Math.abs(a), Math.abs(b), 1e-12),
  within: (a, b, tol) => Math.abs(a - b) <= tol,
  // a sequence: true when no argument is negative (a time of -1 is "never") and each is at least the one before
  ordered: (...v) => v.every((x, i) => x >= 0 && (i === 0 || x >= v[i - 1])),
});
const SWIZZLE = Object.assign(Object.create(null), { x: 0, y: 1, z: 2, w: 3 });
const own = (o, k) => o !== null && typeof o === 'object' && Object.hasOwn(o, k);

function tokenize(src) {
  const toks = [], re = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_@][A-Za-z0-9_]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(<=|>=|==|!=|&&|\|\||\*\*|[-+*/%^<>!()[\],.&|]))/y;
  let m;
  re.lastIndex = 0;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex;
    if (/^\s*$/.test(src.slice(at))) break;
    if (!(m = re.exec(src))) bad(src, at, `unexpected character '${src[at]}'`);
    const pos = m.index + m[0].length - (m[1] || m[2] || m[3] || m[4]).length;
    if (m[1]) toks.push({ t: 'num', v: parseFloat(m[1]), pos });
    else if (m[2]) toks.push(['and', 'or', 'not', 'true', 'false'].includes(m[2]) ? { t: 'op', v: { and: '&&', or: '||', not: '!', true: 'true', false: 'false' }[m[2]], pos } : { t: 'id', v: m[2], pos });
    else if (m[3]) toks.push({ t: 'str', v: m[3].slice(1, -1).replace(/\\(.)/g, '$1'), pos });
    else if (m[4] === '&' || m[4] === '|') bad(src, pos, `'${m[4]}' alone is not an operator; use '${m[4]}${m[4]}'`);
    else toks.push({ t: 'op', v: m[4] === '**' ? '^' : m[4], pos });
  }
  toks.push({ t: 'end', pos: src.length });
  return toks;
}

function bad(src, pos, msg) {
  fail('bad_expression', `${msg} at position ${pos} in: ${src}`, { hint: 'Expressions use && || ! (or and/or/not), comparisons, + - * / ^, and dotted names such as bbox.size.y or point.v.mean.y.', details: { expression: src, position: pos, pointer: `${src}\n${' '.repeat(pos)}^` } });
}

export function parse(src) {
  if (typeof src !== 'string' || !src.trim()) fail('bad_expression', 'Expression is empty.');
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i], next = () => toks[i++];
  const expect = v => { const t = next(); if (t.t !== 'op' || t.v !== v) bad(src, t.pos, `expected '${v}'`); };
  const BIN = [['||'], ['&&'], ['==', '!=', '<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%']];
  const level = k => {
    if (k === BIN.length) return unary();
    let left = level(k + 1);
    for (;;) {
      const t = peek();
      if (t.t !== 'op' || !BIN[k].includes(t.v)) return left;
      next();
      const right = level(k + 1);
      if (k === 2 && peek().t === 'op' && BIN[2].includes(peek().v)) bad(src, peek().pos, 'chained comparisons are ambiguous; join them with &&');
      left = { k: 'bin', op: t.v, a: left, b: right, pos: t.pos };
    }
  };
  const unary = () => {
    const t = peek();
    if (t.t === 'op' && (t.v === '-' || t.v === '!')) { next(); return { k: 'un', op: t.v, a: unary(), pos: t.pos }; }
    return power();
  };
  const power = () => {
    const base = postfix(primary());
    if (peek().t === 'op' && peek().v === '^') { const t = next(); return { k: 'bin', op: '^', a: base, b: unary(), pos: t.pos }; }
    return base;
  };
  const primary = () => {
    const t = next();
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'str') return { k: 'str', v: t.v };
    if (t.t === 'op' && (t.v === 'true' || t.v === 'false')) return { k: 'num', v: t.v === 'true' ? 1 : 0 };
    if (t.t === 'op' && t.v === '(') { const e = level(0); expect(')'); return e; }
    if (t.t === 'id') {
      if (peek().t === 'op' && peek().v === '(') {
        if (!Object.hasOwn(FUNCS, t.v)) bad(src, t.pos, `unknown function '${t.v}' (functions: ${Object.keys(FUNCS).join(', ')})`);
        next();
        const args = [];
        if (!(peek().t === 'op' && peek().v === ')')) { args.push(level(0)); while (peek().t === 'op' && peek().v === ',') { next(); args.push(level(0)); } }
        expect(')');
        return { k: 'call', f: t.v, args, pos: t.pos };
      }
      return { k: 'name', path: [t.v], pos: t.pos };
    }
    bad(src, t.pos, t.t === 'end' ? 'the expression ends too early' : `unexpected '${t.v}'`);
  };
  const postfix = node => {
    for (;;) {
      const t = peek();
      if (t.t === 'op' && t.v === '.') {
        next(); const id = next();
        if (id.t !== 'id') bad(src, id.pos, 'expected a name after .');
        node = node.k === 'name' ? { ...node, path: [...node.path, id.v] } : { k: 'member', a: node, key: id.v, pos: id.pos };
      } else if (t.t === 'op' && t.v === '[') { next(); const ix = level(0); expect(']'); node = { k: 'index', a: node, i: ix, pos: t.pos }; }
      else return node;
    }
  };
  const ast = level(0);
  if (peek().t !== 'end') bad(src, peek().pos, `unexpected '${peek().v}' after a complete expression`);
  ast.src = src;
  return ast;
}

// Names available in a scope object, flattened to dotted paths (for error hints).
export function namesOf(o, prefix = '', out = [], depth = 0) {
  if (o === null || typeof o !== 'object' || depth > 5) return out;
  for (const k of Object.keys(o)) {
    const p = prefix ? `${prefix}.${k}` : k, v = o[k];
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) namesOf(v, p, out, depth + 1);
    else out.push(p);
  }
  return out;
}

function member(v, key) {
  if (Array.isArray(v) && Object.hasOwn(SWIZZLE, key)) return v[SWIZZLE[key]];
  if (own(v, key)) return v[key];
  return undefined;
}

// Evaluate against a plain object (assertions over stats).
export function evaluate(ast, scope) {
  const src = ast.src;
  const ev = n => {
    switch (n.k) {
      case 'num': case 'str': return n.v;
      case 'name': {
        let v = scope;
        for (let j = 0; j < n.path.length; j++) {
          const nv = member(v, n.path[j]);
          if (nv === undefined) {
            const so = n.path.slice(0, j).join('.'), here = namesOf(v, so).filter(x => x.split('.').length <= j + 2);
            const close = suggest(n.path.join('.'), namesOf(scope));
            fail('unknown_name', `'${n.path.join('.')}' is not defined${so ? ` ('${so}' has no '${n.path[j]}')` : ''} in: ${src}`, {
              hint: close.length ? `Did you mean ${close.join(' or ')}?` : `Available here: ${here.slice(0, 30).join(', ')}${here.length > 30 ? ', ...' : ''}`,
            });
          }
          v = nv;
        }
        return v;
      }
      case 'member': return member(ev(n.a), n.key);
      case 'index': { const a = ev(n.a), i = ev(n.i); return Array.isArray(a) && Number.isInteger(i) ? a[i] : undefined; }
      case 'call': return FUNCS[n.f](...n.args.map(ev));
      case 'un': { const a = ev(n.a); return n.op === '-' ? -a : !truthy(a); }
      case 'bin': return binop(n.op, ev(n.a), n.op === '&&' || n.op === '||' ? null : ev(n.b), n, ev);
    }
  };
  return ev(ast);
}

const truthy = v => !!v && !(Array.isArray(v) && v.length === 0);
function binop(op, a, b, n, ev) {
  switch (op) {
    case '&&': return truthy(a) && truthy(ev(n.b));
    case '||': return truthy(a) || truthy(ev(n.b));
    case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return a / b; case '%': return a % b; case '^': return a ** b;
    case '<': return a < b; case '<=': return a <= b; case '>': return a > b; case '>=': return a >= b;
    case '==': return a === b; case '!=': return a !== b;
  }
}

// Compile against an attribute table for per-element use: names are attributes (with .x/.y/.z/.w for components),
// plus `index` (the element number) and `count`. Returns (i) => value.
export function compileElement(ast, table, extra = {}) {
  const src = ast.src;
  const cp = n => {
    switch (n.k) {
      case 'num': case 'str': { const v = n.v; return () => v; }
      case 'name': {
        const [head, ...rest] = n.path;
        if (head === 'index' || head === '@ptnum' || head === '@primnum') return i => i;
        if (head === 'count') { const c = table.count; return () => c; }
        if (Object.hasOwn(extra, head)) { const v = extra[head]; return () => v; }
        if (!table.has(head)) {
          const close = suggest(head, table.names());
          fail('unknown_name', `'${head}' is not a ${table.cls} attribute in: ${src}`, { hint: `${table.cls} attributes: ${table.names().join(', ') || 'none'}${close.length ? `. Did you mean ${close.join(' or ')}?` : ''}. Also available: index, count.` });
        }
        const a = table.get(head), d = a.data, s = a.size;
        if (rest.length === 0) return s === 1 ? i => d[i] : i => Array.from(d.subarray(i * s, i * s + s));
        if (rest.length > 1 || !Object.hasOwn(SWIZZLE, rest[0]) || SWIZZLE[rest[0]] >= s) fail('unknown_name', `'${n.path.join('.')}' is not a component of ${head} (size ${s}) in: ${src}`);
        const c = SWIZZLE[rest[0]];
        return i => d[i * s + c];
      }
      case 'member': { const a = cp(n.a), c = Object.hasOwn(SWIZZLE, n.key) ? SWIZZLE[n.key] : undefined; if (c === undefined) fail('unknown_name', `.${n.key} is not a component in: ${src}`); return i => a(i)[c]; }
      case 'index': { const a = cp(n.a), ix = cp(n.i); return i => { const v = a(i), k = ix(i); return Array.isArray(v) && Number.isInteger(k) ? v[k] : undefined; }; }
      case 'call': { const f = FUNCS[n.f], args = n.args.map(cp); return i => f(...args.map(g => g(i))); }
      case 'un': { const a = cp(n.a); return n.op === '-' ? i => -a(i) : i => !truthy(a(i)); }
      case 'bin': {
        const a = cp(n.a), b = cp(n.b), op = n.op;
        if (op === '&&') return i => truthy(a(i)) && truthy(b(i));
        if (op === '||') return i => truthy(a(i)) || truthy(b(i));
        return i => binop(op, a(i), b(i));
      }
    }
  };
  return cp(ast);
}
