// Deterministic transcendental functions: the same bits in every JavaScript engine. Engines' own Math.sin, exp, log, pow,
// atan2... are not specified to the last bit, and V8 has changed them between versions (Chromium 160's and Node 22's give
// different last bits for nearly all of them). A procedural plan run in a page and in Node then drifts apart: a street
// traced through a tensor field, say, ends a little elsewhere, a spacing test flips, and everything after differs.
// These use only +, -, *, / and sqrt (exact in IEEE 754 doubles), with fdlibm's argument reductions and polynomials, so
// they agree everywhere (within a couple of units in the last place of the true value).
//   dmath.sin(x) ... the functions; installDeterministicMath(target = Math) -> restore(): put them on Math (in a worker,
//   or a Node process planning a world), so code calling Math.sin gets them.
const F = new Float64Array(1), U = new Uint32Array(F.buffer);   // (little-endian: U[1] the high word)
const hiWord = x => { F[0] = x; return U[1] | 0; };
const fromWords = (hi, lo) => { U[1] = hi >>> 0; U[0] = lo >>> 0; return F[0]; };
const scalbn = (x, n) => { while (n > 1023) { x *= 8.98846567431158e307; n -= 1023; } while (n < -1022) { x *= 2.2250738585072014e-308; n += 1022; } return x * fromWords((n + 1023) << 20, 0); };

// ---- sin, cos, tan: reduce by pi/2 in three parts (good to about 2^28 * pi/2), kernels on [-pi/4, pi/4]
const PIO2_1 = 1.57079632673412561417e+00, PIO2_1T = 6.07710050650619224932e-11, PIO2_2 = 6.07710050630396597660e-11, PIO2_2T = 2.02226624879595063154e-21, PIO2_3 = 2.02226624871116645580e-21, PIO2_3T = 8.47842766036889956997e-32, INVPIO2 = 6.36619772367581382433e-01;
const S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03, S3 = -1.98412698298579493134e-04, S4 = 2.75573137070700676789e-06, S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10;
const C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03, C3 = 2.48015872894767294178e-05, C4 = -2.75573143513906633035e-07, C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11;
function kSin(x, y) { const z = x * x, v = z * x, r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6))); return x - ((z * (0.5 * y - v * r) - y) - v * S1); }
function kCos(x, y) { const z = x * x, r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6))))), hz = 0.5 * z, w = 1 - hz; return w + (((1 - w) - hz) + (z * r - x * y)); }
// x = n * pi/2 + (y0 + y1), |y0 + y1| <= pi/4
function reduce(x) {
  const n = Math.round(x * INVPIO2);
  let r = x - n * PIO2_1, w = n * PIO2_1T, y0 = r - w;
  // (a second and third step when cancellation ate the first's precision)
  const j = (hiWord(x) >> 20) & 0x7ff, i = j - ((hiWord(y0) >> 20) & 0x7ff);
  if (i > 16) { let t = r; w = n * PIO2_2; r = t - w; w = n * PIO2_2T - ((t - r) - w); y0 = r - w; const i2 = j - ((hiWord(y0) >> 20) & 0x7ff); if (i2 > 49) { t = r; w = n * PIO2_3; r = t - w; w = n * PIO2_3T - ((t - r) - w); y0 = r - w; } }
  return [n, y0, (r - y0) - w];
}
function sin(x) {
  if (!Number.isFinite(x)) return NaN; if (Math.abs(x) <= 0.7853981633974483) return Math.abs(x) < 1e-9 ? x : kSin(x, 0);
  const [n, a, b] = reduce(x), q = ((n % 4) + 4) % 4; return q === 0 ? kSin(a, b) : q === 1 ? kCos(a, b) : q === 2 ? -kSin(a, b) : -kCos(a, b);
}
function cos(x) {
  if (!Number.isFinite(x)) return NaN; if (Math.abs(x) <= 0.7853981633974483) return kCos(x, 0);
  const [n, a, b] = reduce(x), q = ((n % 4) + 4) % 4; return q === 0 ? kCos(a, b) : q === 1 ? -kSin(a, b) : q === 2 ? -kCos(a, b) : kSin(a, b);
}
const tan = x => sin(x) / cos(x);

// ---- atan, atan2, asin, acos
const ATANHI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00], ATANLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01, 9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02, 4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02];
function atan(x) {
  if (Number.isNaN(x)) return NaN; const neg = x < 0; let a = Math.abs(x), id;
  if (a >= 3.6893488147419103e19) return neg ? -1.5707963267948966 : 1.5707963267948966;
  if (a < 0.4375) { if (a < 1e-9) return x; id = -1; }
  else if (a < 1.1875) { if (a < 0.6875) { id = 0; a = (2 * a - 1) / (2 + a); } else { id = 1; a = (a - 1) / (a + 1); } }
  else if (a < 2.4375) { id = 2; a = (a - 1.5) / (1 + 1.5 * a); } else { id = 3; a = -1 / a; }
  const z = a * a, w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10]))))), s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  const r = id < 0 ? a - a * (s1 + s2) : ATANHI[id] - ((a * (s1 + s2) - ATANLO[id]) - a);
  return neg ? -r : r;
}
const PI = 3.141592653589793, PI_LO = 1.2246467991473532e-16;
function atan2(y, x) {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (y === 0) return x > 0 || Object.is(x, 0) ? y : (Object.is(y, -0) ? -PI : PI);
  if (x === 0) return y > 0 ? PI / 2 : -PI / 2;
  if (!Number.isFinite(x)) { if (!Number.isFinite(y)) return (x > 0 ? PI / 4 : 3 * PI / 4) * Math.sign(y); return x > 0 ? 0 * Math.sign(y) : Math.sign(y) * PI; }
  if (!Number.isFinite(y)) return Math.sign(y) * PI / 2;
  const z = atan(Math.abs(y / x));
  if (x > 0) return y < 0 ? -z : z;
  const r = PI - (z - PI_LO); return y < 0 ? -r : r;
}
const asin = x => (Math.abs(x) > 1 ? NaN : atan2(x, Math.sqrt((1 - x) * (1 + x))));
const acos = x => (Math.abs(x) > 1 ? NaN : atan2(Math.sqrt((1 - x) * (1 + x)), x));

// ---- exp, log, pow
const LN2HI = 6.93147180369123816490e-01, LN2LO = 1.90821492927058770002e-10, INVLN2 = 1.44269504088896338700e+00;
const P1 = 1.66666666666666019037e-01, P2 = -2.77777777770155933842e-03, P3 = 6.61375632143793436117e-05, P4 = -1.65339022054652515390e-06, P5 = 4.13813679705723846039e-08;
function exp(x) {
  if (Number.isNaN(x)) return NaN; if (x > 709.782712893384) return Infinity; if (x < -745.1332191019411) return 0;
  if (Math.abs(x) < 3.725290298461914e-9) return 1 + x;
  const k = Math.round(x * INVLN2), hi = x - k * LN2HI, lo = k * LN2LO, r = hi - lo;
  const t = r * r, c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  const y = 1 - ((lo - (r * c) / (2 - c)) - hi);
  return k === 0 ? y : scalbn(y, k);
}
const LG1 = 6.666666666666735130e-01, LG2 = 3.999999999940941908e-01, LG3 = 2.857142874366239149e-01, LG4 = 2.222219843214978396e-01, LG5 = 1.818357216161805012e-01, LG6 = 1.531383769920937332e-01, LG7 = 1.479819860511658591e-01;
function log(x) {
  if (Number.isNaN(x) || x < 0) return NaN; if (x === 0) return -Infinity; if (x === Infinity) return Infinity;
  let k = 0; if (x < 2.2250738585072014e-308) { k -= 54; x *= 18014398509481984; }
  let hx = hiWord(x); k += (hx >> 20) - 1023; hx &= 0x000fffff;
  const i = (hx + 0x95f64) & 0x100000; F[0] = x; U[1] = hx | (i ^ 0x3ff00000); x = F[0]; k += i >> 20;
  const f = x - 1, s = f / (2 + f), z = s * s, w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6)), t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7))), R = t2 + t1, hfsq = 0.5 * f * f;
  return k * LN2HI - ((hfsq - (s * (hfsq + R) + k * LN2LO)) - f);
}
function pow(x, y) {
  if (y === 0) return 1; if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (x === 1) return 1;
  const yi = Number.isInteger(y);
  if (yi && Math.abs(y) <= 64) { let r = 1, b = Math.abs(y) | 0, m = x; while (b) { if (b & 1) r *= m; m *= m; b >>= 1; } return y < 0 ? 1 / r : r; }
  if (x === 0) return y > 0 ? (yi && y % 2 !== 0 ? x : 0) : (yi && y % 2 !== 0 && Object.is(x, -0) ? -Infinity : Infinity);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return Math.pow(x, y);   // (infinities: exact by the rules, the same everywhere)
  if (x < 0) { if (!yi) return NaN; const r = exp(y * log(-x)); return y % 2 !== 0 ? -r : r; }
  return exp(y * log(x));
}
const cbrt = x => { if (x === 0 || !Number.isFinite(x)) return x; const a = Math.abs(x); let r = exp(log(a) / 3); r = r - (r * r * r - a) / (3 * r * r); r = r - (r * r * r - a) / (3 * r * r); return x < 0 ? -r : r; };
const expm1 = x => (Math.abs(x) < 1e-5 ? x + 0.5 * x * x + x * x * x / 6 : exp(x) - 1);
const log1p = x => { const u = 1 + x; return u === 1 ? x : log(u) * x / (u - 1); };
const sinh = x => { const e = exp(x); return (e - 1 / e) / 2; }, cosh = x => { const e = exp(x); return (e + 1 / e) / 2; }, tanh = x => { if (x > 20) return 1; if (x < -20) return -1; const e = exp(2 * x); return (e - 1) / (e + 1); };
const log2 = x => log(x) * 1.4426950408889634, log10 = x => log(x) * 0.4342944819032518;

export const dmath = { sin, cos, tan, atan, atan2, asin, acos, exp, log, pow, cbrt, expm1, log1p, sinh, cosh, tanh, log2, log10 };

// put them on Math (a worker's, or a Node process's): returns a function that puts the engine's own back
export function installDeterministicMath(target = Math) {
  const saved = {}; for (const k of Object.keys(dmath)) { saved[k] = target[k]; target[k] = dmath[k]; }
  return () => { for (const k of Object.keys(saved)) target[k] = saved[k]; };
}
