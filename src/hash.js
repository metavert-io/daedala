// Canonical JSON and content hashes. A node's cache key is the hash of its op, the op's version, its settings and its
// inputs' keys, so the same graph always produces the same keys on any machine.
import { createHash } from 'node:crypto';

// Canonical form: object keys sorted, functions by their source text, typed arrays by a hash of their bytes,
// -0 as 0, and non-finite numbers spelled out (JSON would turn them into null and hide the difference).
export function canonical(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return { $num: 'NaN' };
    if (!Number.isFinite(v)) return { $num: v > 0 ? 'Infinity' : '-Infinity' };
    return Object.is(v, -0) ? 0 : v;
  }
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'function') return { $fn: v.toString() };
  if (ArrayBuffer.isView(v)) return { $bytes: v.constructor.name, sha256: sha256(Buffer.from(v.buffer, v.byteOffset, v.byteLength)) };
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === 'object') {
    if (typeof v.toCanonical === 'function') return v.toCanonical();
    const o = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = canonical(v[k]);
    return o;
  }
  return String(v);
}

export const canonicalJSON = v => JSON.stringify(canonical(v));
export const sha256 = data => createHash('sha256').update(data).digest('hex');
export const hashOf = (...parts) => sha256(parts.map(p => (typeof p === 'string' ? p : canonicalJSON(p))).join('\u0000'));
