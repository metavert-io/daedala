// Enough of semver ranges for a manifest's "daedala" field: '*', '1.2.3', '>=0.1', '<2', '^0.1.0', '~1.2', '1.x',
// 'a b' (both), 'a || b' (either). A prerelease of the running version counts as its release (0.1.0-dev satisfies ^0.1.0),
// since Daedala's own development builds carry a -dev tag.
const parse = v => {
  const m = String(v).trim().replace(/^v/, '').match(/^(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  const n = s => (s === undefined || /^[xX*]$/.test(s) ? null : Number(s));
  return [n(m[1]), n(m[2]), n(m[3])];
};
const cmp = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
const fill = p => p.map(x => x ?? 0);

function comparator(c) {
  const m = c.match(/^(>=|<=|>|<|=|\^|~)?\s*(.+)$/);
  if (!m) return null;
  const op = m[1] ?? '', p = parse(m[2]);
  if (!p) return null;
  const lo = fill(p);
  // the first version past a partial or a caret/tilde range
  const bump = k => { const h = lo.slice(); h[k]++; for (let j = k + 1; j < 3; j++) h[j] = 0; return h; };
  const partialEnd = p[0] === null ? null : p[1] === null ? bump(0) : p[2] === null ? bump(1) : null;
  switch (op) {
    case '>=': return v => cmp(v, lo) >= 0;
    case '>': return v => (partialEnd ? cmp(v, partialEnd) >= 0 : cmp(v, lo) > 0);
    case '<=': return v => (partialEnd ? cmp(v, partialEnd) < 0 : cmp(v, lo) <= 0);
    case '<': return v => cmp(v, lo) < 0;
    case '^': { const hi = lo[0] > 0 || p[1] === null ? bump(0) : lo[1] > 0 || p[2] === null ? bump(1) : bump(2); return v => cmp(v, lo) >= 0 && cmp(v, hi) < 0; }
    case '~': { const hi = p[1] === null ? bump(0) : bump(1); return v => cmp(v, lo) >= 0 && cmp(v, hi) < 0; }
    default:
      if (p[0] === null) return () => true;
      return partialEnd ? v => cmp(v, lo) >= 0 && cmp(v, partialEnd) < 0 : v => cmp(v, lo) === 0;
  }
}

// null when the range cannot be read
export function parseRange(range) {
  const alts = String(range).split('||').map(s => s.trim());
  const sets = [];
  for (const a of alts) {
    if (a === '' || a === '*' || a === 'x') { sets.push([() => true]); continue; }
    const parts = a.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/);
    const cs = parts.map(comparator);
    if (cs.some(c => !c)) return null;
    sets.push(cs);
  }
  return sets;
}

export function satisfies(version, range) {
  const v = parse(version), sets = parseRange(range);
  if (!v || v.includes(null) || !sets) return false;
  return sets.some(cs => cs.every(c => c(v)));
}
