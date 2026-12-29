// How bright it is inside hot glass: in its wall, where its own light runs to and fro between the two skins, and in its hollow, which its walls light.
// Plain JavaScript (Node, workers and pages). A piece of 128 by 10 quads takes about a millisecond, so a page can work it out for every frame.
//
// White glass is as bright as the light that falls on it, and in hot glass nearly all of that is the glass's own. A skin lets out only what meets it steeply. The rest, three
// quarters of all ways, is thrown back and runs on along the wall: it grows where the glass is hot, shrinks where a coat takes it in, and comes out where something white
// throws it another way. So how bright a white stripe is in hot glass is told by the wall for a hand's breadth round it, and not by the glass just there.
//
// createGlassLight({ glass: 'clear', coat: null, canes: null, ior: 1.52 }) -> light
//   glass, coat   what the wall is made of, and the thin coat in its outer skin: glasses as daedala/solvers/glassoptics has them, by name or one's own
//   canes         { count, rods, whiteness, keeps }: white canes close under the outer skin, as daedala/nodes/glass has them (whiteness: its U.whiteness, 1/m). Of a rod it takes how broad and how thick it is, and how much of its white its thin sides have (`lens`)
// thinnedAll(lens) -> how much of its white a rod has on the whole, 0 to 1, that is thinner toward its sides by that `lens` (0 to 4)
// light.of(shape, { coated, white, deeper, shallower }) -> { wall(s), hollow(s) }, linear sRGB, cd/m^2:
//   wall(s)       the light that runs in the wall, s along the skin (m), as it falls on a face there: the node's `inside`
//   hollow(s)     the light that falls on the inner skin out of the hollow, over pi: for the node's `light` where the normal looks inward. What comes in by the mouth from the room is
//                 not in it, nor is any other light of the room: beside glass that glows it is dark
//   shape         { N, M, r, y, s, celsius, turn }, as createHotGlass's shape() gives it (turn may be left out: the canes run straight)
//   coated        s => how thick the coat is there, in metres
//   white         s => how much of the canes there is there: 0 none, 1 all of them (if left out), more where they were pushed together and cover more of the way round (never more than all of it)
//   deeper        s => how many times as much white as in them lies in the way there, where they were pushed together (daedala/nodes/glass: gatheredBy tells both); 1 if left out
//   shallower     s => how deep they lie there, for so deep as their `thick` says (daedala/nodes/glass: its canes' `shallower`, in numbers); 1 if left out
//
// How it is worked out. The ways that a skin throws back are taken as four kinds, by how steeply they meet it: grazing light meets the coat less often, and stays the brighter for it. Each kind has a
// balance for every stretch of the wall: what the clear glass and the coat give it, what they take of it, what the white throws from one kind into another, out of the glass or into it from
// the hollow, and what flows on along the wall, by how far such light goes on the whole. The hollow's light is what each stretch of its wall shows, by how much of the view that fills. The two feed each other, and are gone through
// in turn until they agree. The wall is taken as flat between its skins, though light that grazes clings to the outer skin of one that curves.
import { glowing, transmitted } from './glassoptics.js';
import { refuse } from './options.js';

const HEATS = 63, WARM = 20, LEAST = 1e-6, BY = 1.3, STEPS = 48;   // (the tables: every 20 C from 0 on; by the thickness, from a thousandth of a millimetre, each step 1.3 times the last)
const KINDS = [[0.069432, 0.173927], [0.330009, 0.326073], [0.669991, 0.326073], [0.930568, 0.173927]];   // (Gauss's four places between 0 and 1, and their weights)
// (the mean over an ellipse of what the node's `thinned` says of each place in it)
export const thinnedAll = lens => { const over = k => { let q = 0; for (let i = 0; i < 400; i++) q += Math.cos((i + 0.5) / 400 * Math.PI / 2) ** (k + 1); return q; }; return lens <= 1 ? 1 + (over(2) / over(1) - 1) * lens : over(1 + lens) / over(1); };
const PATCHES = 32, ROUND = 8, TURNS = 4;   // (stretches of the hollow's wall, places half way round each, and round the edge of its mouth, and how often the wall and the hollow are gone through: with 12 nothing changes by more than a hundredth)

export function createGlassLight({ glass = 'clear', coat = null, canes = null, ior = 1.52, ...rest } = {}) {
  refuse('createGlassLight', rest); if (canes) { const { count, rods, whiteness, keeps, ...more } = canes; refuse('createGlassLight: canes', more); if (!(count > 0) || !rods?.length || !(whiteness > 0)) throw new Error('createGlassLight: canes need a count, rods and a whiteness'); rods.forEach(({ at, width, depth, thick, lens, missing, ...other }) => { refuse('createGlassLight: a rod', other); if (!(width > 0) || !(thick > 0)) throw new Error('createGlassLight: a rod needs a width and is so thick'); if (!((lens ?? 0) >= 0 && (lens ?? 0) <= 4)) throw new Error(`createGlassLight: a rod's \`lens\` is 0 to 4, not ${lens}`); }); }
  const fades = canes?.rods.map(r => thinnedAll(r.lens ?? 0)), n2 = ior * ior, Q = Math.sqrt(1 - 1 / n2), steep = 2 / (1 + Q);   // (Q: the cosine of the steepest way that a skin throws back whole: of all ways, that share. steep: the mean slant of the ways that it lets through)
  // what a skin mirrors of light that comes to it evenly out of the air; and, by the same token, of what comes to it from within by the ways that it lets out
  let F = 0; for (let i = 0; i < 200; i++) { const c = (i + 0.5) / 200, t = Math.sqrt(1 - (1 - c * c) / n2), a = (c - ior * t) / (c + ior * t), b = (ior * c - t) / (ior * c + t); F += c * (a * a + b * b) / 200; }
  // (sides: how far a way goes across the canes for each metre that it goes in, on the mean round; along: the mean square of the cosine along the piece)
  const sides = c => 2 / Math.PI * Math.sqrt(1 - c * c) / c, kinds = KINDS.map(([x, w]) => ({ c: Q * x, w, slant: 1 / (Q * x), sides: sides(Q * x), along: (1 - (Q * x) ** 2) / 2 })), through = sides(1 / steep);
  // what a metre of the clear glass gives out and takes in, by its heat; and the coat, by how much of it light goes through
  const thin = new Float64Array(HEATS * 6), lit = coat && new Float64Array(STEPS * HEATS * 6), two = new Float64Array(6), c6 = new Float64Array(6);
  for (let j = 0; j < HEATS; j++) thin.set([...glowing(glass, 1e-3, WARM * j).map(v => v * 1e3), ...transmitted(glass, 1e-2, WARM * j).map(v => -100 * Math.log(Math.max(v, 1e-9)))], j * 6);
  if (coat) for (let q = 1; q < STEPS; q++) for (let j = 0; j < HEATS; j++) { const l = LEAST * BY ** q; lit.set([...glowing(coat, l, WARM * j), ...transmitted(coat, l, WARM * j)], (q * HEATS + j) * 6); } if (coat) for (let j = 0; j < HEATS; j++) lit.set([0, 0, 0, 1, 1, 1], j * 6);
  const clear = (celsius, out) => { const y = Math.min(Math.max(celsius / WARM, 0), HEATS - 1.001), j = Math.floor(y), k = y - j; for (let e = 0; e < 6; e++) out[e] = thin[j * 6 + e] * (1 - k) + thin[j * 6 + 6 + e] * k; return out; };
  const coloured = (metres, celsius, out) => { if (!coat) { out.fill(0, 0, 3); return out.fill(1, 3); } const x = metres > LEAST * BY ? Math.min(Math.log(metres / LEAST) / Math.log(BY), STEPS - 1.001) : Math.max(metres / (LEAST * BY), 0), y = Math.min(Math.max(celsius / WARM, 0), HEATS - 1.001), i = Math.floor(x), j = Math.floor(y), k = x - i, h = y - j, a = (i * HEATS + j) * 6, b = a + HEATS * 6; for (let e = 0; e < 6; e++) out[e] = (lit[a + e] * (1 - h) + lit[a + 6 + e] * h) * (1 - k) + (lit[b + e] * (1 - h) + lit[b + 6 + e] * h) * k; return out; };

  return { of(shape, { coated = () => 0, white = () => 1, deeper = () => 1, shallower = () => 1, ...more } = {}) {
    refuse('createGlassLight: of', more); const { N, M, r, y, s, celsius, turn } = shape ?? {}; if (!(N >= 4) || !(M > 0) || [r, y, s, celsius].some(v => !(v?.length >= (N + 1) * (M + 1)))) throw new Error('createGlassLight: a shape has N, M, r, y, s and celsius, as createHotGlass gives them');
    const J = M + 1, n = N + 1, P = Math.min(PATCHES, N >> 1), step = (a, b) => Math.hypot(r[a] - r[b], y[a] - y[b]), begins = k => Math.round(k * N / P), at = Array.from({ length: P }, (_, k) => Math.round((begins(k) + begins(k + 1)) / 2));   // (at: the middle of each stretch of the hollow's wall)
    // each stretch of the wall: how much glass, what that gives out and takes in, how much of the outer skin, and how freely light goes on to the next (by each layer of it: at the end of a thick lump the inner ones lie close together)
    const holds = new Float64Array(n), gives = new Float64Array(n * 3), takes = new Float64Array(n * 3), skin = new Float64Array(n), next = new Float64Array(n);
    for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) { const a = i * J + j, b = a + J, round = Math.PI / 2 * (r[a] + r[b] + r[a + 1] + r[b + 1]), area = Math.abs((r[b + 1] - r[a]) * (y[a + 1] - y[b]) - (y[b + 1] - y[a]) * (r[a + 1] - r[b])) / 2, long = (step(a, b) + step(a + 1, b + 1)) / 2, half = round * area / 2;
      if (!j) { const A = Math.PI * (r[a] + r[b]) * step(a, b) / 2; skin[i] += A; skin[i + 1] += A; } next[i] += 2 * half / Math.max(long * long, 1e-14); clear((celsius[a] + celsius[b] + celsius[a + 1] + celsius[b + 1]) / 4, c6);
      for (const q of [i, i + 1]) { holds[q] += half; for (let e = 0; e < 3; e++) { gives[q * 3 + e] += half * c6[e]; takes[q * 3 + e] += half * c6[3 + e]; } } }
    // how much of the wall the canes cover for light that goes `across` them so far for each metre in, how much of that light meets any white in them (hit), and how much of it they send back. The light's own free length in white is 0.75 of 1/whiteness
    const canesAt = (i, deep, across, slant) => { const none = { cover: 0, hit: 0, back: 0 }; if (!canes) return none; const a = i * J, b = Math.min(i + 1, N) * J, c = Math.max(i - 1, 0) * J, share = white(s[a]); if (!(share > 0) || r[a] < 1e-4) return none;
      const wide = 2 * Math.PI * r[a] / canes.count / Math.hypot(1, turn ? r[a] * (turn[b] - turn[c]) / Math.max(step(b, c), 1e-9) : 0), S = canes.whiteness * (canes.keeps?.(celsius[a + 1]) ?? 1) * deeper(s[a]), flat = shallower(s[a]), broader = Math.max(share, 1), o = { ...none };
      for (const [k, q] of canes.rods.entries()) { const w = q.width * broader * wide, d = q.thick * deep * flat, side = Math.hypot(w, across * d), m = side / wide * (1 - (q.missing ?? 0)), l = Math.PI / 4 * d * S * fades[k]; o.cover += m; o.hit += m * (1 - Math.exp(-l * w / side * slant / 0.75)); o.back += m * l / (1 + l); } const most = Math.max(o.cover, 1) / Math.min(share, 1); o.cover /= most; o.hit /= most; o.back /= most; return o; };
    // (the way straight through: from the outer skin to the nearest place in the hollow, and from there to the nearest on the outer skin)
    const near = (from, count, to) => { let d = Infinity, q = 0; for (let k = 0; k < count; k++) { const l = step(from, to(k)); if (l < d) { d = l; q = k; } } return [q, d]; };
    const G = kinds.length, flux = new Float64Array(n * G), met = new Float64Array(n * G), inCoat = new Float64Array(n * G * 6), all = new Float64Array(n), open = new Float64Array(n), pass = new Float64Array(n * 3), glow = new Float64Array(n * 3), once = new Float64Array(n * 6), faces = new Int32Array(n);
    for (let i = 0; i < n; i++) { const a = i * J, [k, deep] = near(a, P, q => at[q] * J + M), thick = coated(s[a]); faces[i] = k;
      for (let g = 0; g < G; g++) { const { c, w, slant, sides } = kinds[g], f = 2 * Q * w * c * Math.max(skin[i], 1e-12); flux[i * G + g] = f; met[i * G + g] = f * canesAt(i, deep, sides, slant).hit; all[i] += met[i * G + g]; coloured(thick * 2 * slant, celsius[a], two); inCoat.set(two, (i * G + g) * 6); }
      open[i] = skin[i] / n2 * canesAt(i, deep, through, steep).hit; all[i] += 2 * open[i]; coloured(thick * steep, celsius[a], two); once.set(two, i * 6);
      let row = 0; for (let j = 0; j < M; j++) row += step(a + j, a + j + 1); pass.fill(1, i * 3, i * 3 + 3); for (let j = M; j > 0; j--) { const l = step(a + j, a + j - 1) / Math.max(row, 1e-9) * deep * steep; clear((celsius[a + j] + celsius[a + j - 1]) / 2, c6); for (let e = 0; e < 3; e++) { const t = Math.exp(-c6[3 + e] * l); pass[i * 3 + e] *= t; glow[i * 3 + e] = glow[i * 3 + e] * t + (c6[3 + e] > 1e-9 ? c6[e] / c6[3 + e] * (1 - t) : c6[e] * l); } } }
    // the hollow's wall: where each stretch of it is, how it faces, how large it is, and how much of what each other one sees it fills; the mouth fills the rest
    const inner = at.map((i, k) => { const a = i * J + M, b = Math.min(i + 1, N) * J + M, c = Math.max(i - 1, 0) * J + M, l = step(b, c) || 1, [o, deep] = near(a, n, q => q * J); let A = 0; for (let q = begins(k); q < begins(k + 1); q++) { const p = q * J + M; A += Math.PI * (r[p] + r[p + J]) * step(p, p + J); } return { r: r[a], y: y[a], nr: -(y[b] - y[c]) / l, ny: (r[b] - r[c]) / l, A, o, ...canesAt(o, deep, through, steep) }; });
    const sees = new Float64Array(P * P), end = N * J + M; inner.forEach((p, k) => { let sum = 0;
      inner.forEach((q, l) => { let f = 0; if (q.A > 0) for (let v = 0; v < ROUND; v++) { const g = (v + 0.5) / ROUND * Math.PI, x = Math.cos(g), z = Math.sin(g), dx = q.r * x - p.r, dz = q.r * z, dy = q.y - p.y, d2 = dx * dx + dy * dy + dz * dz + 1e-12, c1 = dx * p.nr + dy * p.ny, c2 = -((dx * x + dz * z) * q.nr + dy * q.ny), dA = q.A / ROUND; if (c1 > 0 && c2 > 0) f += c1 * c2 / d2 * dA / (Math.PI * d2 + dA); } sees[k * P + l] = f; sum += f; });
      // (the mouth, by its edge, exactly (Lambert): each piece of it by the angle that it fills, and how that faces. What lies below this place's own horizon is taken along it)
      let out = 0, was = null; for (let v = 0; v <= 2 * ROUND; v++) { const g = v / ROUND / 2 * Math.PI, e = [r[end] * Math.cos(g) - p.r, y[end] - p.y, r[end] * Math.sin(g)], up = Math.min(e[0] * p.nr + e[1] * p.ny, 0); e[0] -= up * p.nr; e[1] -= up * p.ny; if (was) { const c = [was[1] * e[2] - was[2] * e[1], was[2] * e[0] - was[0] * e[2], was[0] * e[1] - was[1] * e[0]], l = Math.hypot(...c); if (l > 0) out += Math.atan2(l, was[0] * e[0] + was[1] * e[1] + was[2] * e[2]) * (c[0] * p.nr + c[1] * p.ny) / l; } was = e; }
      sum += Math.abs(out) / Math.PI; for (let l = 0; l < P; l++) sees[k * P + l] /= Math.max(sum, 1e-6); });

    const wall = new Float64Array(n * 3), hollow = new Float64Array(P * 3), thrown = new Float64Array(n), sent = new Float64Array(n), shows = new Float64Array(P), side = new Float64Array(n), up = new Float64Array(n), of_ = new Float64Array(n), free = new Float64Array(n);   // (thrown: the light that the white there throws about)
    for (let e = 0; e < 3; e++) { thrown.fill(0); for (let turn_ = 0; turn_ < TURNS; turn_++) { sent.fill(0); for (let i = 0; i < n; i++) wall[i * 3 + e] = 0;
      for (let g = 0; g < G; g++) { const { c, w, along } = kinds[g], volume = 4 * Q * w;
        for (let i = 0; i < n; i++) { const q = i * G + g, a = i * 3 + e; side[i] = volume * takes[a] + flux[q] * (1 - inCoat[q * 6 + 3 + e]) + met[q] + 1e-18; of_[i] = volume * gives[a] + flux[q] * inCoat[q * 6 + e] + met[q] * thrown[i]; free[i] = volume * holds[i] / side[i]; }
        for (let i = 0; i < N; i++) { const v = volume * along * next[i] * (free[i] + free[i + 1]) / 2; side[i] += v; side[i + 1] += v; up[i] = v; }
        for (let i = 1; i < n; i++) { const m = up[i - 1] / side[i - 1]; side[i] -= m * up[i - 1]; of_[i] += m * of_[i - 1]; }
        for (let i = N, x = 0; i >= 0; i--) { x = (of_[i] + (i < N ? up[i] * x : 0)) / side[i]; wall[i * 3 + e] += x * w * 2 * c / Q; sent[i] += x * met[i * G + g]; } }
      // (by the ways that a skin lets through: what comes to the white from the hollow and through the clear glass, and what from the coat on its other side)
      const below = (i, k) => ((1 - F) * hollow[k * 3 + e] * pass[i * 3 + e] + glow[i * 3 + e]) / (1 - F * pass[i * 3 + e]);
      for (let k = 0; k < P; k++) { const p = inner[k], i = p.o, t = pass[i * 3 + e], g = glow[i * 3 + e], J_ = wall[i * 3 + e] * Q * Q, from = p.back * (J_ + below(i, k) / n2) + (p.cover - p.back) * (J_ + once[i * 6 + e] / n2); shows[k] = (1 - F) * ((1 - p.cover) * (once[i * 6 + e] * t + g) + from * t + p.cover * g) + hollow[k * 3 + e] * (F + (1 - F) ** 2 * F * (t * once[i * 6 + 3 + e]) ** 2 * (1 - p.cover)); }
      for (let k = 0; k < P; k++) { let v = 0; for (let l = 0; l < P; l++) v += sees[k * P + l] * shows[l]; hollow[k * 3 + e] = v; }
      for (let i = 0; i < n; i++) if (all[i] > 0) thrown[i] = (sent[i] + open[i] * (below(i, faces[i]) + once[i * 6 + e])) / all[i]; } }
    const read = (A, count, place) => v => { let i = 0; while (i < count - 2 && place(i + 1) < v) i++; const k = Math.min(Math.max((v - place(i)) / Math.max(place(i + 1) - place(i), 1e-9), 0), 1); return [0, 1, 2].map(e => A[i * 3 + e] * (1 - k) + A[i * 3 + 3 + e] * k); };
    return { wall: read(wall, n, i => s[i * J]), hollow: read(hollow, P, k => s[at[k] * J]) };
  } };
}
