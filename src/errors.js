// Every failure is a DaedalaError: a stable code, the node it happened in, what went wrong, and a hint for fixing it.
// Agents read these as JSON (`toJSON`), so codes are part of the interface: add new ones, never rename old ones.

export class DaedalaError extends Error {
  constructor(code, message, { node, op, hint, details } = {}) {
    super(message);
    this.name = 'DaedalaError';
    this.code = code;
    if (node !== undefined) this.node = node;
    if (op !== undefined) this.op = op;
    if (hint !== undefined) this.hint = hint;
    if (details !== undefined) this.details = details;
  }
  toJSON() {
    const o = { code: this.code, message: this.message };
    for (const k of ['node', 'op', 'hint', 'details']) if (this[k] !== undefined) o[k] = this[k];
    return o;
  }
}

export const fail = (code, message, extra) => { throw new DaedalaError(code, message, extra); };

// Wrap anything thrown inside an op so the caller always gets a DaedalaError that names the node.
export function asDaedalaError(e, node, op) {
  if (e instanceof DaedalaError) {
    if (e.node === undefined && node !== undefined) e.node = node;
    if (e.op === undefined && op !== undefined) e.op = op;
    return e;
  }
  const err = new DaedalaError('op_crashed', `${e?.message ?? e}`, {
    node, op, hint: 'The op threw an unexpected error. If it comes from your own code (wrangle, kernel), check that code; otherwise this is a bug in Daedala.',
    details: { stack: String(e?.stack ?? '').split('\n').slice(0, 6).join('\n') },
  });
  return err;
}

// Closest names, for "did you mean" hints.
export function suggest(name, candidates, max = 3) {
  const d = (a, b) => {
    const m = a.length, n = b.length, row = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      let prev = row[0]; row[0] = i;
      for (let j = 1; j <= n; j++) {
        const t = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = t;
      }
    }
    return row[n];
  };
  const lower = name.toLowerCase();
  return candidates
    .map(c => ({ c, s: c.toLowerCase().includes(lower) || lower.includes(c.toLowerCase()) ? 0 : d(lower, c.toLowerCase()) }))
    .filter(x => x.s <= Math.max(2, Math.floor(name.length / 3)))
    .sort((a, b) => a.s - b.s)
    .slice(0, max)
    .map(x => x.c);
}
