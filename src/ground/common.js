// Small shared pieces of the ground generators (src/ground/*: plain JavaScript, browser-safe, worker-safe): the seeded
// generator they all draw from, a smoothstep, the distance to a segment, the drawn-value convention and the checks every
// setting passes before a generator loops on it.
//
// Drawn values: a setting that is drawn per feature is [least, spread] (least + spread x a uniform draw in 0..1), or
// [least, spread, power] (the draw raised to power first: above 1 most come out near least, a heavy tail toward the top).
// A ring is { inner, width, bias }: a distance inner + width x u^bias from a centre (bias 0.5 spreads them evenly over the
// ring's area, 1 crowds them toward its inner edge), in a direction drawn evenly round it.
import { fail } from '../errors.js';

/** mulberry32 from a 32-bit state: the same numbers on every machine. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// (edges that meet are a step: 0 below them, 1 from them on; (v - a) / 0 would be 0 / 0 there)
export const smooth = (a, b, v) => { if (a === b) return v < a ? 0 : 1; const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Distance from (x, z) to the segment a-b. */
export const segmentDistance = (x, z, [ax, az], [bx, bz]) => { const dx = bx - ax, dz = bz - az, u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(ax + dx * u - x, az + dz * u - z); };
/** A drawn value: [least, spread] or [least, spread, power]. */
export const draw = ([least, spread, power], R) => (power === undefined ? least + spread * R() : least + spread * R() ** power);
/** A distance on a ring { inner, width, bias }. */
export const ringDistance = ({ inner, width, bias = 0.5 }, u) => inner + (bias === 0.5 ? Math.sqrt(u) : bias === 1 ? u : u ** bias) * width;

// ---- checks (each throws a DaedalaError 'setting_range' or 'setting_type' naming the generator and the setting)
const where = (who, key) => `${who}: ${key}`;
export function finite(who, key, v, { min = -Infinity, max = Infinity, int = false } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail('setting_type', `${where(who, key)} must be a finite number, got ${JSON.stringify(v)}`);
  if (int && !Number.isInteger(v)) fail('setting_type', `${where(who, key)} must be a whole number, got ${v}`);
  if (v < min || v > max) fail('setting_range', `${where(who, key)} must be from ${min} to ${max}, got ${v}`);
  return v;
}
export function point(who, key, v, limit = 1e6) {
  if (!Array.isArray(v) || v.length < 2) fail('setting_type', `${where(who, key)} must be [x, z], got ${JSON.stringify(v)?.slice(0, 60)}`);
  finite(who, `${key}[0]`, v[0], { min: -limit, max: limit }); finite(who, `${key}[1]`, v[1], { min: -limit, max: limit });
  return v;
}
export function drawn(who, key, v, { min = -1e6, max = 1e6 } = {}) {
  if (!Array.isArray(v) || v.length < 2 || v.length > 3) fail('setting_type', `${where(who, key)} must be [least, spread] or [least, spread, power], got ${JSON.stringify(v)?.slice(0, 60)}`);
  finite(who, `${key}[0]`, v[0], { min, max }); finite(who, `${key}[1]`, v[1], { min: 0, max: max - min });
  if (v.length === 3) finite(who, `${key}[2]`, v[2], { min: 0.01, max: 100 });
  return v;
}
export function ring(who, key, v, limit) {
  if (!v || typeof v !== 'object') fail('setting_type', `${where(who, key)} must be { inner, width, bias }, got ${JSON.stringify(v)?.slice(0, 60)}`);
  finite(who, `${key}.inner`, v.inner, { min: 0, max: limit }); finite(who, `${key}.width`, v.width, { min: 0, max: limit });
  if (v.bias !== undefined) finite(who, `${key}.bias`, v.bias, { min: 0.05, max: 20 });
  return v;
}
export function list(who, key, v, max) {
  if (!Array.isArray(v)) fail('setting_type', `${where(who, key)} must be a list, got ${typeof v}`);
  if (v.length > max) fail('setting_range', `${where(who, key)}: at most ${max} entries, got ${v.length}`);
  return v;
}
