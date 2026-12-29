// Glass, traced: a turned shape (daedala/solvers/turned) drawn by following each pixel's light through it, in a page or
// headless (three.js TSL, WebGPU). Both skins refract and reflect, light bounces inside the wall, colour is taken from what
// the light crosses and glow is added on the way. Nothing is a screen-space trick, so the back wall shows through the front
// one, a thick foot is a lens, and a lip draws its own bright line. No light is dropped or added: clear glass in even light
// cannot be seen.
//
// createGlass({ field, optics, surroundings, light, temperature, coats, canes, veil, flecks, seeds, core, warp, sag, askew, raised, cased, ior, bounces,
//   samples, inside }) -> { mesh, U, material }
// The mesh is a hull round the glass; place and turn it like any mesh (move and rotate only). Its material writes light times
// coverage, and the coverage: draw it over the scene with premultiplied alpha.
//
// What the glass is in:
//   optics: { pass(glass, metres, celsius) -> vec3, glow(glass, metres, celsius) -> vec3 } (daedala/solvers/glassoptics)
//   surroundings({ origin, dir, width, spread }) -> vec3: the light arriving along a ray that has left the glass (world space;
//     width (m) and spread (radians) say how blurred that ray has become, for choosing a mip level)
//   light({ point, normal, s, of }) -> vec3: the light falling on a white surface there, over pi (what white canes and chips show; s: where along the wall, m; of: what asks for it, 'white' (canes or a veil) or 'flecks')
//   inside({ s, point }) -> vec3: the light that runs about in the hot glass there, thrown to and fro by its skins, as it falls on a face in it: what mostly lights white in glass that
//     glows. daedala/solvers/glasslight works it out for a whole piece. None given: it is told from the heat of the glass just there, too dark where a cold part of the wall lies beside a hot one, and too bright the other way round
//   temperature({ s, w, thickness, turn, point, celsius }) -> degrees C (celsius: a piece being made has a heat of its own: this is it, to be added to)
//
// A piece that is being made (daedala/solvers/piecefield) is drawn the same way: its field also holds where every bit of the glass was at the start, how
// far it has been turned since, and its heat, so nothing needs a twist or a temperature. After field.set(...).bake() call fit(), and the hull follows.
//
// What is in the glass is given in the glass's own coordinates (the turn round the axis, s along the wall, w through it: 0 at the
// outer skin, 1 at the inner), so it is as sharp close up as far off and never blurs however the glass is stretched or twisted:
//   coats:  layers of coloured glass, [{ glass, from, to (w), strength, vary, under, other }]; vary: ({ turn, s, blur }) => how much stronger the coat is there (none: 1), as
//           where it has gathered at a lip or in a heavy base (blur: how wide an angle one sample covers, radians, for a map with mip levels). A coat has the
//           heat of its own depth: a cool dark skin over a glowing heart; and in a piece being made the blur counts how tightly the glass is wound there
//           under: ({ turn, s, blur, on }) => w: for a coat that is not a layer but pieces of coloured glass lying in the skin (`raised`), as long as U.raised is over 0: how deep the piece that lies there reaches, from the skin as it
//           stands out, with nothing between; where there is none, no deeper than that skin. It is solid colour, so `vary` has no say then, and `to` is the deepest that any of them reaches. Seen aslant, a chip and its colour are one thing.
//           on: how much of what stands out there is met as a shape, 0 to 1: what is not has to be told as depth, so that no colour is lost where the skin is smooth to a ray that has gone wide
//           other: ({ turn, s, blur }) => 0 to 1: for a coat of two glasses, one here and the other there (`glass` is a place that is `mixed`: daedala/solvers/glassoptics): how much of what lies there is the second. It is asked of the pieces that lie in the skin (`under`);
//           `vary` then says it itself, as vec2(how much stronger, how much of it is the second), for both are read from one map
//   canes:  white rods laid along the wall and twisted with it, solved exactly as ellipses in (turn, depth): { count, rods:
//           [{ at, width, depth, thick, uneven, stray, lens, missing, wander, thins }], twist: s => radians (none: straight),
//           ends: [from, to] (m along the wall: where they begin and stop; U.ends), ragged (m: how unevenly they stop at the far end; none: 0),
//           gathered: [from, times, deeper] (as where a ring of rods was pinched together over the middle of a closed end: from so far along the wall in to its middle they keep the width that they have there, though the way round
//           gets shorter: so they come to touch, and lie over one another; but none gets more than so many times its share of a repeat. By where they would cover all of the way round, however uneven they are, they leave no gap
//           between them; and what is pressed together gets deeper: so many times as much white lies in the way of a look there (deeper; 1 if left out). U.gathered),
//           keeps: celsius => how much of its white (U.whiteness) a cane has at that heat, 0 to 1 (none: all of it, however hot): many a white glass melts clear, and turns white again as it cools }. `at` and `width` are in shares of one repeat; `lens` (0..4) thins a rod toward its edges, as one drawn out wide is: how much less white is there than its round shape makes it (0: as white as in its middle; 1: by as much as it is shallower there; more: that many times over); `missing`: the share left out;
//           shallower: s => how deep they lie there, for so deep as `depth` and `thick` say, over 0 to 1 (a node; none: just so deep), counted from the outer skin. Rods rolled into a heavy piece are as deep as they are thick, wherever they lie: at its solid end that is far less of its wall than near the pipe, and it goes on being that however thin the wall is blown.
//           `wander`: [how far, over how many metres] each strays to and fro along the wall, as a hand's do; `thins`: [by how much of its width at the most, over how many metres, and by what share of that the one takes longer or shorter over it than the next (none: 0)] each gets wider and narrower along the wall; its white is only pressed flatter there, or less flat, and none is lost: where it is wide, a look goes through as much less of it, and more light comes through
//           U.lot: other rods, all of whose own chances are drawn anew (which lot of them, a whole number from 0 to 6700 / count: the same one lays the same rods)
//           rhythm: (lot, repeat, rod) => { at, times } or null: where in its repeat that rod lies instead, and how many times as wide as its `width` it is; so that another lot is not only uneven in another way, but has other stripes. Uneven and aside of its place it is by its own chance as before: every rod needs some `stray` and
//           `uneven` for it, and with all of its width it stays within half a repeat of its `at`. (What is told of all rods together goes by `rods` as they are: how white they are from afar, and how much light they catch. So a rhythm should cover about as much of the way round)
//           A coat at the rods' own depth lies between them, as when white and coloured canes are picked up side by side.
//           A rod may reach out of the glass, as one rolled flush into a hot skin does (its `depth` less than half its `thick`, or as near the inner skin): the skin cuts it, and only what lies
//           in the glass is there. Canes or a veil, not both in one glass. (A known limit: wound so tight that they are one layer, in a strong colour, they are off by up to 0.17 of the light, 0.05 on the whole. Another: what the thin sides of one with a high `lens` send back and let by is told by laws that were fitted to rods as white at their
//           sides as in their middle: against light paths counted one by one it is off by 0.02 of the light on the whole at 0 and 1, by 0.027 at 3 and 0.029 at 4, and at the worst by 0.06, 0.07 and 0.07)
//   veil:   a white layer all the way round, { from, to, strength (S, 1/m) }: what glassmakers lay under a colour to make it
//           brilliant, since light then comes back out through the colour
//   flecks: flakes of metal in layers, each at its own tilt, that flash as the piece turns: [{ depth (w), around (places round
//           the axis), along (m between rows), size: [least, most] (m, radius), share (0..1 of places filled, or ({ turn, s }) => that), tilt (radians),
//           colour, shine, twist: s => radians, soft (radians: 0.02 a clean flake; more for a chip full of them), body:
//           [r, g, b] (what a chip shows of the light on it), grain (m: a chip is a crowd of plates this wide, each at
//           its own tilt, as crushed goldstone is; without it, one flake) }]
//           Or metal that lies wherever `within` says: ({ turn, s }) => 0 to 1. Not single chips but a crowd of plates, as in grains of goldstone that were melted in and drawn out with the glass, or in leaf that has torn: a lattice as fine
//           as they are, one plate to a place (`share`: or to that share of the places). They keep their size (`size`, across) while the glass between them is stretched, so the more it is, the more of it is clear. Seen from so far that many share a pixel
//           they are drawn in twos, fours ... (`around`: a number that can be halved a few times), and as so many plates look together: their light is spread by what they are tilted, and one of them still flashes. No `grain`
//           (`sparks`: small bright lights that they flash with, plate by plate: [{ at: [x, y, z], r (m, in the world) } or { way: vec3 (toward it), half (radians) }, radiance: ({ point }) => vec3 (cd/m2) }]. The few ways that are followed off the metal miss such a light or smear it over all plates alike, so for these it is
//           worked out how many plates of a group lean so that they throw it to the eye. What else is seen of such a light, in the glass's own skin, say, is for `surroundings` to know; what stands between it and the metal is not asked. `burns`: how many times white a flash may be drawn, 5 unless told: the higher, the paler)
//           (`layers`: as many such plates lie one behind the other as one looks into it: the more, the smoother its sheen, and the more of its flashes are small)
//           Or leaf, laid on as one sheet, that tears as the glass under it is drawn out, for metal doesn't stretch: `within` says where it was laid, and `torn`: ({ turn, s }) => vec3(how many times as wide, round the axis, as when it was laid on, how many
//           times as long, up the wall, and how many metres of wall lie in a metre of s now). It cracks as drying mud does, into uneven pieces with corners: so many go round the axis
//           (`around`), one in every `along`, m of s, up the wall. They stay as large as they were, however far apart they are drawn: so of the place where it was laid it covers one part in times as wide x times as long. No `size`, `share` or `grain`; each lies at a tilt of its own, and is wrinkled by about as much
//           (`larger`, 0 to 1: a few of them are larger than the rest, at the cost of those round about; 0: all about alike. `lost`, 0 to 1: so many of them never stuck to the glass, in patches: up to twice as many in one place, none in another; none, unless told. `sparks`, `burns`: as above; its wrinkles catch them, spread as far as it is `soft`)
//           (`under`: metal within some places was on the glass before the canes were laid over it: where one of them lies it is not seen)
//   cased:  (m) coats, canes, veil and flecks lie in this much of the wall, measured from its inner skin, however thick the wall is there: what lies
//           outside them, a heavy base or a foot, is the body glass (none: they are spread through the whole wall; U.cased)
//   seeds:  tiny bubbles all through it, as every real melt has: { size: [least, most] (m, radius), every (m: at most one to a cube so wide, and no place in it likelier than another), swell: point =>
//           a factor on their size (where one gather laps another they lie in a ring, and larger); and, each by what the glass is like there, ({ s, w, thickness, turn }) => number: share: how many of those cubes hold
//           one, 0 to 1 (1); drawn: how many times as long as it is thick the largest has been drawn out (1; the smaller, the less; and none longer than its cube is wide), the way the glass was wound: round the axis, and along it by `rise` for each metre round (0); shine: by how much the
//           glass whose light its edge throws to the eye is hotter than the glass it lies in, C (15); sparks: small bright lights, as `flecks` have them, but one or two: the skin of a bubble is a round mirror, and there is a point of light in it for each }; U.seeded 0 leaves them out and saves the work
//   core:   { holds: point => bool, shade: ({ point, dir, normal }) -> vec3, meets: ({ origin, dir }) -> m }: something solid the glass is gathered on (a
//           pipe's end); where the glass's skin is against it, light stops there. meets: how far along a ray outside the glass it is (1e9: it is not met):
//           with it, the pipe also hides the glass behind it, and is seen through the glass where it stands clear of it. With `edged: true` it is given the ray's `wide` and `spread` too, as `stands` is, and
//           says vec2(how far, how much of the ray is stopped there): cut off dead, a tool's image in a curved skin breaks into steps
//           stands: ({ origin, dir, wide, spread }) -> vec3, instead of `holds`: the same solid as a ray in the glass meets it (half its width where it sets out, m, and how much that grows by the metre): how far along it is (1e9: it is not met), how much
//           of the ray it stops there (1; less at its edge, where some of so wide a ray goes past), and how much farther on the ray has it behind it: what was not stopped goes on in the glass from there. A solid that is cut off dead
//           is torn wherever a ray just skims it: the least ripple of the skin throws the edge of its image aside by far more than its own width
//   warp:   [{ turns, wide, lift, phase, from, to, up: [y, y] }]: slow departures from round (a share of the radius; metres of height), coming in
//           between two radii and, with `up`, between two heights
//   sag:    { by: [x, z], from, to }: the axis bends, from height `from` on to `to`, where it is `by` (m) aside: soft glass hanging
//           from a pipe (U.sag is `by`)
//   askew:  { by: [x, z], tip: [x, z], from, to }: what stands above height `from` is not true to the axis: from `to` on it sits `by` (m) aside of it and is
//           tipped by `tip` (metres of height a metre across), as the glass that was laid round a pipe by hand is. For what is close round the axis: its hull and
//           its slope are worked out from how wide the glass is up there. (U.askew.by and U.askew.tip turn with the piece: set them, as long as they were given;
//           U.askew.from moves with it)
//   U:      another glass's U: this one is set by the same numbers, whatever they are set to. For a second look of the same piece, with something in it that the first does without (flecks, say), drawn in its place: only what is seen has to be compiled. It needs as many
//           coats and warps as that
//   dense:  how strongly the body glass itself takes in light, against the measured glass of its name: 1; 2 or 3 for a melt with more iron
//           in it, which also glows the more (U.dense); or, where it varies, ({ s, w, thickness, turn, point }) => that (U.dense times it)
//   haze:   how far light is spread by threads in the glass too fine to draw (radians a metre of glass crossed): a melt is full of them,
//           so what is seen through a gather is soft (U.haze)
//   raised: { most (m), wide (m), at: ({ turn, s, blur }) => vec3 }: what stands out from the outer skin of a piece being made: chips of glass that lie on it and
//           melt in. `at`: how far out it stands there (m, never below 0), and how steeply that rises along the turn (m a radian) and, the turn held, along
//           the wall (m a m). It moves the skin itself, so light bends through every lump and an outline shows them. most: none stands out farther (up to
//           3 mm); wide: how broad the smallest are, for how far they spread light. Its glass has a w below 0: a coat from there (w = -most over the
//           metres a unit of w is) is its colour. U.raised: how much of it, 1; 0 saves the work; U.most: how far any stands out now, less than `most` as
//           they melt (the less, the quicker). What such a skin mirrors, and what has left it, is looked up at once: its lumps are not seen in one another
//   deep:   true: the glass writes how far off it is (its first skin) into the depth buffer, so that solid things drawn after it in the same pass, chips on it
//           or a tool, stand before it or behind it (the pass needs a depth buffer)
//   relief: ({ turn, s, w, thickness, point, wind }) -> vec2: how steeply the skin rises there along the turn and along the wall (m a m; wind():
//           how much further a piece being made has been turned there for every metre along the wall, radians; 0 for one that is not): the
//           soft ribs and ripples of hand-made glass. It tilts the skin without moving it, so keep it to what tenths of a millimetre
//           do; it breaks up reflections, and gathers the light the glass throws into lines.
//
// Worth knowing:
//   U.bright: the brightest light the picture shows (cd/m^2). Set it from the exposure, for clean edges round highlights: a sample is never let
//     be more than three times it to the eye, or a thread of mirrored fire along an outline would break into beads.
//   U.bounces: how many skins a pixel's light may meet. What the outer skin itself mirrors, where a pixel first meets the glass, is followed first, on one bounce more of its own:
//     so a window mirrored in a globe is whole with 5 or 6, though a heavy or a crowded piece needs 10 for what is seen through it. And where that image is one of the glass itself, it has three more if the
//     others have used them all: so a pixel may take up to four more than are asked for here, though few do.
//   U.leaves: what becomes of light that is still in the wall when the bounces run out: the glass goes on as it has been, by the mean of the ways crossed so far (each counted by how much came through it), and at the end of each further one this much of it goes out into the
//     room. x: light that has been thrown back in there, 0.06: once caught it goes round and round (fitted on a glassblower's piece at a dozen moments of its making, 6 to 10 bounces against 40); y: light that has only just come in, 0.95: in a
//     wall whose skins lie side by side it is out at the next. Where much lies on the skin, as chips of colour do, x fits both. In even light and in an oven at the glass's own heat it is right whatever is set. With fewer bounces than it takes to get through (5 for a vessel, seen through both its walls) nothing is. (Taken to be out at once, as it was,
//     such light put pieces of the room's black in hot glass, or of a fire's glare in dark)
//   U.itself: how strongly the outer skin must mirror the glass's own far side for that to be followed: a share of its light, 0: all of it; what is up to twice as strong fades in. The hot rim of an open bowl is mirrored in the bowl's
//     own wall as a closed line thinner than a hair, which looks drawn: 0.05 lets go of that (skin seen squarely mirrors 0.043), and keeps the room's own image, a window's, and what is mirrored aslant.
//   U.vague: how much wider the light spreads that shows the glass its own image, radians, half of it: 0. Skin made by hand is not a flat mirror: what it mirrors has a softer edge the farther off it is. (Only with `raised`)
//   U.edge: over how many pixels a cane's edge is softened: 1. With only a sample or two a pixel, 1.5 or 2 keep edges from showing steps that
//     crawl as the piece turns.
//   U.lens: how wide the camera's lens is, seen from the glass (radians, half of it: the aperture over twice the distance): 0, a pinhole, to which everything
//     in the glass is sharp. A camera that blurs what is out of focus keeps the skin nearest to it sharp, and what lies behind that, the far wall and its
//     colour, is the softer the farther back it is; without this only what stands beside the glass would be blurred, and never what is seen through it.
//   U.mirrors: how much of that softness what the first skin mirrors gets, 0 to 1: 1, all of it. The image of a far window in a round wall stands close behind the skin, no farther than half the wall's own radius: where the whole
//     of a piece is shown sharp, front and back, that is to be sharp too.
//   U.hot: 1 while anything glows; 0 saves the work. U.celsius: the temperature when no `temperature` is given.
//   U.turn (radians) turns the glass through its shape: soft glass on a turning pipe sags toward the floor, not with the pipe, so
//     the mesh stands still and what is in the glass goes round. A hard piece turns whole: turn the mesh.
//   U.sweep: how far the piece turns while the shutter is open (radians): what is in the glass is blurred round the axis by that much, its shape not.
//   U.whiteness: how strongly cane white scatters, Kubelka and Munk's S in 1/m: of light that comes from all sides a layer d thick lets 1 / (1 + S d) through. Cane
//     white is about 20 per mm, opal sheet 4 to 8.
//   U.stops: how often the white of canes stops what goes straight on, a look or light, on 1 / U.whiteness of it. White that throws light any way alike stops it 4 / 3 times (so it is unless it is told), and white that throws more of it on than back, by a mean cosine g of the turn that it takes, 4 / 3 / (1 - g) times.
//     How much comes back from deep white, and how much goes through it, is the same for all, for U.whiteness tells that: it tells on a thin cane, and on the thin sides of one. (A look was stopped 2 times and the light behind 4 / 3 times: two kinds of white in one cane. A third of the light that such a thin one stops of what is behind
//     it was lost, and lines against the light were grey that light paths counted one by one have white; in front of it, less was seen through them than there is to be seen)
//   White in glass that glows, against light counted path by path, with `inside` from daedala/solvers/glasslight and `light` from the piece's own hollow: about a tenth off on the whole, and by up to a quarter, or by four tenths where a
//     thread keeps but a tenth of its white in the heat, or where one looks from the hollow (a glassblower's piece at eight moments of its making, its wall between 1090 and 720 C, its colour in the skin). Told nothing of that light, a white stripe that lies beside a hotter part of the wall comes out up to three times too dark.
import * as THREE from 'three/webgpu';
import { refuse } from '../solvers/options.js';
import { thinnedAll } from '../solvers/glasslight.js';
import { Fn, If, Loop, Break, Continue, array, float, int, uint, bool, vec2, vec3, vec4, uvec3, uniform, uniformArray, texture, positionLocal, cameraPosition, modelWorldMatrix, modelWorldMatrixInverse,
  cameraProjectionMatrix, cameraViewMatrix, depth, dFdx, dFdy, normalize, dot, cross, length, reflect, refract, mix, smoothstep, clamp, min, max, abs, sqrt, floor, ceil, fract, exp, sin, cos, asin, atan, select, hash, step, pow, log, log2 } from 'three/tsl';

const TAU = Math.PI * 2, CUBES = 64;   // (CUBES: of the seeds' lattice, the most that one piece of a way is walked through: a hand's breadth of glass passes 30 of them)
const top = v => max(v.x, max(v.y, v.z));
// a place in a cube, 0 to 1 each way, from one whole number: ten bits of its hash for each (the same as three's `hash`, which gives one number; three of those a cube took most of the time the seeds take)
const placeOf = n => { const s = n.mul(uint(747796405)).add(uint(2891336453)).toVar(), w = s.shiftRight(s.shiftRight(uint(28)).add(uint(4))).bitXor(s).mul(uint(277803737)).toVar(), r = w.shiftRight(uint(22)).bitXor(w).toVar(); return vec3(uvec3(r.bitAnd(uint(1023)), r.shiftRight(uint(10)).bitAnd(uint(1023)), r.shiftRight(uint(22)))).add(0.5).div(1024); };

// The share of light a smooth surface reflects (unpolarised), for the cosine on the side the light comes from and n1 / n2
export const fresnel = (c, eta) => {
  const s2 = eta.mul(eta).mul(float(1).sub(c.mul(c))), ct = sqrt(max(float(1).sub(s2), 0));
  const rs = eta.mul(c).sub(ct).div(eta.mul(c).add(ct)), rp = c.sub(eta.mul(ct)).div(c.add(eta.mul(ct)));
  return select(s2.greaterThanEqual(1), float(1), rs.mul(rs).add(rp.mul(rp)).mul(0.5));
};

// a hull to draw the glass in: the widest circle at each height, a little proud of the glass; of a dozen flat sides, and as much wider as a round thing is than those
// (no more of them: along every edge between two triangles the graphics card works a pixel out twice, and with 48 sides that was a tenth of all that a bowl took. What is seen is the same, for each light is followed from the eye, wherever it meets the hull)
const SIDES = 12;
// (askew: how far what is tipped stands higher on one side than it would, from the widest there is of it)
const tipped = (profile, askew) => { let wide = 0; const S = profile.surface; if (askew) for (let i = 0; i < S.length; i += 12) for (const k of [0, 4]) if (S[i + k + 1] > askew.from) wide = Math.max(wide, S[i + k]); return askew ? Math.hypot(...askew.tip) * (wide + Math.hypot(...askew.by)) : 0; };
const outline = (profile, warp, sag, askew, pad = 0.004) => {
  const { r, y0, y1 } = profile.bounds, grow = 1 + warp.reduce((a, w) => a + Math.abs(w.wide ?? 0), 0), lift = warp.reduce((a, w) => a + Math.abs(w.lift ?? 0), 0) + pad, aside = sag ? Math.hypot(...sag.by) : 0, off = askew ? Math.hypot(...askew.by) : 0, rise = tipped(profile, askew);
  const N = 20, wide = new Float64Array(N + 1), S = profile.surface;
  for (let i = 0; i < S.length; i += 12) for (const k of [0, 4]) { const j = (S[i + k + 1] - y0) / (y1 - y0) * N, a = Math.max(0, Math.floor(j)), b = Math.min(N, Math.ceil(j)); wide[a] = Math.max(wide[a], S[i + k]); wide[b] = Math.max(wide[b], S[i + k]); }
  // the convex outline round those, so no flat between two rings cuts into the glass
  if (askew) { const h = Array.from(wide), tall = (y1 - y0) / N; for (let i = 0; i <= N; i++) if (y0 + tall * (i + 1) > askew.from) for (let k = Math.max(0, Math.floor(i - rise / tall)); k <= Math.min(N, Math.ceil(i + rise / tall)); k++) wide[i] = Math.max(wide[i], h[k] + off); }   // (tipped, what was lower stands as high as this on one side, and what was higher as low on the other)
  const sunk = askew && askew.from < y0 ? rise : 0;   // (and its foot, where that is tipped too, as much lower)
  const pts = [[0, y0 - lift - sunk], ...(sunk ? [[wide[0] * grow + pad + aside, y0 - lift - sunk]] : []), ...Array.from(wide, (w, i) => [w * grow + pad + aside, y0 - lift + (y1 - y0 + 2 * lift) * i / N]), ...(rise ? [[wide[N] * grow + pad + aside, y1 + lift + rise]] : []), [0, y1 + lift + rise]], out = [];
  for (const p of pts) { while (out.length > 1) { const a = out[out.length - 2], b = out[out.length - 1]; if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break; out.pop(); } out.push(p); }
  return out.map(p => [Math.max(p[0] / Math.cos(Math.PI / SIDES), 0), p[1]]);
};
function hull(profile, warp, sag, askew) {
  const g = new THREE.LatheGeometry(outline(profile, warp, sag, askew).map(p => new THREE.Vector2(...p)), SIDES);
  for (const k of ['uv', 'normal']) g.deleteAttribute(k);
  return g;
}
// the same for a piece that changes shape: always as many rings, laid along the outline as it is now
const RINGS = 24;
function movingHull() {
  const g = new THREE.BufferGeometry(), at = new THREE.BufferAttribute(new Float32Array((RINGS + 1) * (SIDES + 1) * 3), 3).setUsage(THREE.DynamicDrawUsage), index = [];
  for (let i = 0; i < SIDES; i++) for (let j = 0; j < RINGS; j++) { const a = i * (RINGS + 1) + j, b = a + RINGS + 1; index.push(a, b, a + 1, b, b + 1, a + 1); }
  g.setAttribute('position', at); g.setIndex(index); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e3);
  const fit = (profile, warp, sag, askew) => {
    const P = outline(profile, warp, sag, askew), L = [0]; for (let k = 1; k < P.length; k++) L.push(L[k - 1] + Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]));
    // (every corner of the outline is one of the rings, or the hull would cut it; the rest are spare, at the end)
    for (let j = 0; j <= RINGS; j++) { const p = P[Math.min(j, P.length - 1)]; for (let i = 0; i <= SIDES; i++) { const a = i / SIDES * TAU, o = 3 * (i * (RINGS + 1) + j); at.array[o] = p[0] * Math.sin(a); at.array[o + 1] = p[1]; at.array[o + 2] = p[0] * Math.cos(a); } }
    if (P.length > RINGS + 1) throw new Error('createGlass: the hull has more corners than rings'); at.needsUpdate = true;
  };
  return { g, fit };
}

// The shape as rays see it: a turned field with its departures from round. warpU: the uniforms of each warp term.
// -> { skin(p) -> { d (m, negative inside), n (outward), bend (1/m) }, inGlass(p) -> vec4(turn, s, w, thickness),
//      face(p) -> skin(p) with the relief in its normal, for where a ray meets it,
//      leans(skin(p), dir, c) -> how sharply it is bent the way that ray leans (1/m),
//      span(o, d) -> vec2: where a ray enters and leaves the cylinder round the glass (y < x: it misses) }
export function glassShape(field, warp, warpU, spin = null, sag = null, relief = null, cased = null, raised = null, askew = null) {
  const B = field.U;
  // the axis, bent as a square: how far aside it is at a height, and how steeply it leans there. And what sits askew on it: how much of that has come in at a height (e), how fast it does (k), and how much higher or lower the glass is
  // there for it. -> the point as it would lie on a straight axis, and what brings a normal back from there (lean, tip, squeeze)
  const bent = p => {
    if (!sag && !askew) return { p, lean: null }; let { x, y, z } = p, lean = null, tip = null, squeeze = null;
    if (sag) { const k = 1 / (sag.to - sag.from), h = max(p.y.sub(sag.from).mul(k), 0).toVar(), a = sag.by.mul(h.mul(h)).toVar(); x = x.sub(a.x); z = z.sub(a.y); lean = sag.by.mul(h.mul(2 * k)); }
    if (askew) { const h = clamp(p.y.sub(askew.from).div(askew.over), 0, 1).toVar(), e = h.mul(h).mul(float(3).sub(h.mul(2))).toVar(), k = h.mul(float(1).sub(h)).mul(6 / askew.over).toVar(), across = dot(p.xz, askew.tip).toVar(), a = askew.by.mul(e).toVar(); x = x.sub(a.x); y = y.sub(across.mul(e)); z = z.sub(a.y); lean = lean ? lean.add(askew.by.mul(k)) : askew.by.mul(k); tip = askew.tip.mul(e); squeeze = across.mul(k); }
    return { p: vec3(x, y, z).toVar(), lean, tip, squeeze };
  };
  // a point -> the turned profile's (r, y), and that map's slopes, to bring a normal back to space
  const turned = p => {
    const r = length(p.xz).max(1e-5).toVar(), c = p.x.div(r).toVar(), s = p.z.div(r).toVar();
    if (!warp.length) return { r, c, s, q: vec2(r, p.y), g: float(1), gt: float(0), ht: float(0) };
    const g = float(1).toVar(), gt = float(0).toVar(), h = float(0).toVar(), ht = float(0).toVar();
    warp.forEach((w, i) => {
      // cos and sin of the term's turns, by repeated angle addition (no arctangent)
      let ca = c, sa = s; for (let k = 1; k < w.turns; k++) { const nc = ca.mul(c).sub(sa.mul(s)), ns = sa.mul(c).add(ca.mul(s)); ca = nc; sa = ns; }
      const cp = cos(warpU[i].phase), sp = sin(warpU[i].phase), C = ca.mul(cp).sub(sa.mul(sp)).toVar(), S = sa.mul(cp).add(ca.mul(sp)).toVar();
      const k = smoothstep(w.from ?? 0, w.to ?? field.profile.bounds.r, r).mul(w.up ? smoothstep(w.up[0], w.up[1], p.y) : 1).toVar();
      g.subAssign(warpU[i].wide.mul(k).mul(C)); gt.addAssign(warpU[i].wide.mul(k).mul(S).mul(w.turns));
      h.addAssign(warpU[i].lift.mul(k).mul(C)); ht.subAssign(warpU[i].lift.mul(k).mul(S).mul(w.turns));
    });
    return { r, c, s, q: vec2(r.mul(g), p.y.sub(h)), g, gt, ht: ht.div(r) };
  };
  const at = q => q.sub(B.box.xy).div(B.box.zw);
  // seen: how much of what stands out such a ray still meets as a shape: all of it, till it is as wide as the smallest lumps are broad, and none when it is more than twice that. It is out of focus by then: the skin is
  // smooth to it, and is found as quickly as a smooth one, but it goes through as much colour as before (`under`). (plain: a coat without `under` colours what stands out, and that colour would go with the lumps: they stay)
  const seen = width => (width && !raised.plain ? smoothstep(raised.wide * 1.2, raised.wide * 0.5, width) : float(1));
  // signed distance (m), outward normal, curvature (1/m). (width: half of what the ray has spread to by there, m: what stands out is evened out over that much of the skin, or a ray that has gone wide would end in one lump, or just beside it)
  const skin = (p0, width = null) => {
    const { p, lean, tip, squeeze } = bent(p0), t = turned(p), q = at(t.q), f = texture(field.distance, q).level(0).toVar();
    const nr = f.y.mul(t.g), nt = f.y.mul(t.gt).sub(f.z.mul(t.ht));
    const m = vec3(t.c.mul(nr).sub(t.s.mul(nt)), f.z, t.s.mul(nr).add(t.c.mul(nt))).toVar();
    if (tip) m.assign(vec3(m.x.sub(tip.x.mul(m.y)), m.y.mul(float(1).sub(squeeze)).sub(dot(m.xz, lean)), m.z.sub(tip.y.mul(m.y)))); else if (lean) m.y.subAssign(m.x.mul(lean.x).add(m.z.mul(lean.y)));
    const flush = { d: lean ? f.x.div(100).div(max(length(m), 1)) : f.x.div(100), n: normalize(m), bend: f.w.mul(100).add(abs(f.y).div(t.r)), ring: abs(f.y).div(t.r).toVar(), round: vec3(t.s.negate(), 0, t.c).toVar() }; if (!raised) return flush;   // (ring: how much of that is its roundness about the axis; round: which way that runs)
    // what stands out is looked up only close by: farther off it is enough to know what is certainly clear, and deep inside nothing is nearer for it
    const d = flush.d.toVar(), flat = flush.n.toVar(), n = flat.toVar(), bend = flush.bend.toVar(), rough = float(0).toVar(), up = vec3(0).toVar(), where = vec2(0).toVar();
    const lumpy = float(0).toVar();   // (rough: this is the outer skin, while anything stands out of it; lumpy: and this ray meets it as lumps)
    If(raised.on.greaterThan(0).and(d.greaterThan(-3e-4)), () => {
      const on = raised.on.mul(seen(width)).toVar(), now = raised.now.mul(on).toVar();
      If(on.lessThan(0.01), () => { If(d.lessThan(1e-4).and(texture(field.body, q).level(0).x.lessThan(0.5)), () => { rough.assign(1); }); }).ElseIf(d.greaterThan(now), () => { d.assign(max(d.sub(now), 2.5e-4)); }).ElseIf(texture(field.body, q).level(0).x.lessThan(0.5), () => {
        const g = texture(field.place, q).level(0).toVar(), turn = atan(t.s, t.c).sub(g.z).sub(g.w); where.assign(vec2(spin ? turn.sub(spin) : turn, g.x.add(g.y))); up.assign(raised.at({ turn: where.x, s: where.y, ...(width && { blur: width.mul(2).div(max(t.r, 5e-4)) }) }).mul(on));
        const round = vec3(t.s.negate(), 0, t.c).toVar(), a = up.y.div(max(t.r, 5e-4)).toVar(), k = sqrt(a.mul(a).add(up.z.mul(up.z)).add(1)).toVar();
        d.assign(d.sub(up.x).div(k)); bend.addAssign(sqrt(k.mul(k).sub(1)).div(raised.wide)); n.assign(normalize(n.sub(round.mul(a)).sub(cross(round, n).mul(up.z)))); rough.assign(1); lumpy.assign(1);
      });
    });
    return { d, n, bend, rough, lumpy, flat, up, where, even: flush.bend, ring: flush.ring, round: flush.round };
  };
  // where in the glass: the turn (radians), s, w, thickness
  // (in a cased wall, w and the thickness are the casing's: 1 at the inner skin, 0 where the casing ends, below 0 in the glass outside it)
  // (celsius, wound: variables that take the heat there, and how much further it has been turned for every metre along the wall, from a field that holds them)
  const inGlass = (p, celsius = null, wound = null) => {
    if (field.place) {
      const t = turned(bent(p).p), q = at(t.q).toVar(), m = texture(field.place, q).level(0).toVar(), b = texture(field.body, q).level(0).toVar(), round = atan(t.s, t.c).sub(m.z).sub(m.w); if (celsius) celsius.assign(b.z); if (wound) wound.assign(b.w);
      return vec4(spin ? round.sub(spin) : round, m.x.add(m.y), b.x, b.y);
    }
    const t = turned(bent(p).p), m = texture(field.coords, at(t.q)).level(0).toVar(), turn = spin ? atan(t.s, t.c).sub(spin) : atan(t.s, t.c), along = m.x.add(m.w); if (!cased) return vec4(turn, along, m.y, m.z);
    const h = min(m.z, cased).toVar(); return vec4(turn, along, float(1).sub(float(1).sub(m.y).mul(m.z).div(h)), h);
  };
  // how deep in the glass a point lies: how far it is to the nearest skin, m (what stands out of it not counted)
  const room = p => texture(field.distance, at(turned(bent(p).p).q)).level(0).x.div(-100);
  // how much of a straight way through the wall, from skin to skin, lies in the casing
  const deep = p => { const g = inGlass(p).toVar(); return float(1).sub(g.z).mul(g.w); }, casing = (a, b) => (cased ? min(float(cased).div(max(max(deep(a), deep(b)), 1e-6)), 1) : float(1));

  // in a piece being made: its heat at a point; and how much further it has been turned for every metre along the wall there
  const celsius = p => texture(field.body, at(turned(bent(p).p).q)).level(0).z;
  const wind = p => texture(field.body, at(turned(bent(p).p).q)).level(0).w;

  // which way along the wall a way that goes along dir takes it at p: 1 toward its far end, -1 back from it. sinks: over nought where it goes deeper, from the outer skin to the inner one (which of the two is the nearer, and so whose way of facing is read there, does not matter then)
  const heads = (p, dir, sinks) => { const t = turned(bent(p).p), n = texture(field.distance, at(t.q)).level(0).yz.toVar(), out = dir.x.mul(t.c).add(dir.z.mul(t.s)).toVar(); return select(dir.y.mul(n.x).sub(out.mul(n.y)).mul(out.mul(n.x).add(dir.y.mul(n.y))).mul(sinks).lessThan(0), float(1), float(-1)); };

  // going straight from p to q, the angle round the axis jumps by a whole turn where it passes behind the axis (x < 0, z = 0): what to add at q, so that it goes on evenly
  const seam = (p, q) => { const a = bent(p).p, b = bent(q).p, side = a.x.mul(b.z).sub(b.x.mul(a.z)).toVar(), low = a.z.lessThan(0).toVar(), end = b.z.lessThan(0).toVar(); return select(low.equal(end), float(0), select(low, select(side.lessThan(0), float(-TAU), float(0)), select(side.greaterThan(0), float(TAU), float(0)))); };

  // how far round the axis a straight way from p to q goes (rad), counted the way the turn is
  const about = (p, q) => { const a = bent(p).p, b = bent(q).p; return atan(a.x.mul(b.z).sub(a.z.mul(b.x)), a.x.mul(b.x).add(a.z.mul(b.z))); };

  // how sharply it is bent the way a ray leans that meets it aslant, c the cosine there: as Euler has it, of its two bends, along the wall and round the axis, each counts by how far the ray leans that way. Seen along a lip, the glass
  // hardly bends, sharply as it does across. (How far within the glass's outline it is met there, m: the cosine squared over twice this)
  const leans = (k, dir, c) => mix(max(k.bend.sub(k.ring), 0), k.ring, min(dot(dir, k.round).pow2().div(max(float(1).sub(c.mul(c)), 1e-4)), 1));

  const face = (p, wide = null) => {   // (wide: half of what the ray has spread to by there, m)
    const k = skin(p, wide);
    // (glass that has been wound carries its lumps aslant: along the wall, the turn changes too)
    if (raised) If(k.lumpy.greaterThan(0.5), () => { const q = bent(p).p, r = max(length(q.xz), 5e-4).toVar(), round = vec3(q.z.negate(), 0, q.x).div(r).toVar(); if (wide) {
        // how sharply it is bent there, seen as wide as the ray is: how much its slope changes a little farther round, and a little farther along. (Not by the slope alone: a lump is bent most at its foot, where it is still flat, and
        // whatever is seen through that is spread out over half the piece. Without it each pixel showed one point of all that, and every lump had a rim of loose dots)
        const e = raised.wide * 0.2, blur = wide.mul(2).div(r).toVar(), on = raised.on.mul(seen(wide)).toVar(), see = (a, b) => raised.at({ turn: k.where.x.add(a), s: k.where.y.add(b), blur }).mul(on).toVar();
        const A = see(float(e).div(r), 0).sub(k.up).toVar(), B = see(0, e).sub(k.up).toVar(); k.bend.assign(k.even.add(length(vec4(A.y.div(r), A.z, B.y.div(r), B.z)).div(e)));
      } k.n.assign(normalize(k.flat.sub(round.mul(k.up.y.div(r))).sub(cross(round, k.flat).mul(k.up.z.sub(k.up.y.mul(wind(p))))))); });
    if (!relief) return k;
    // along the turn, and along the wall toward its far end (the normal looks out of either skin, so on the inner one it is turned round)
    const g = inGlass(p).toVar(), q = bent(p).p, n = k.n.toVar(), round = normalize(vec3(q.z.negate(), 0, q.x).add(vec3(1e-9, 0, 0))).toVar(), along = cross(round, n).mul(select(g.y.greaterThanEqual(0).and(g.z.greaterThan(0.5)).and(field.profile.kind !== 'solid'), float(-1), float(1)));
    const up = relief({ turn: g.x, s: g.y, w: g.z, thickness: g.w, point: p, wind: () => (field.place ? wind(p) : float(0)) }).toVar();
    return { ...k, n: normalize(n.sub(round.mul(up.x)).sub(along.mul(up.y))) };
  };

  // where a ray enters and leaves the cylinder round the glass
  const span = (o, d) => {
    const pad = raised ? raised.on.mul(raised.now).add(0.002) : 0.002, R = B.bounds.x.mul(1 + warp.reduce((a, w) => a + Math.abs(w.wide ?? 0), 0)).add(sag ? length(sag.by).add(pad) : pad).add(askew ? askew.off : 0), lift = float(pad).add(warp.reduce((a, w) => a + Math.abs(w.lift ?? 0), 0));
    const a = max(dot(d.xz, d.xz), 1e-9), b = dot(o.xz, d.xz), c = dot(o.xz, o.xz).sub(R.mul(R)), h = b.mul(b).sub(a.mul(c)), q = sqrt(max(h, 0));
    const iy = float(1).div(select(abs(d.y).lessThan(1e-6), float(1e-6), d.y)), ya = B.bounds.y.sub(askew ? lift.add(select(askew.from.lessThan(B.bounds.y), askew.rise, 0)) : lift).sub(o.y).mul(iy), yb = B.bounds.z.add(askew ? lift.add(askew.rise) : lift).sub(o.y).mul(iy);
    const t0 = max(max(b.negate().sub(q).div(a), min(ya, yb)), 0), t1 = min(b.negate().add(q).div(a), max(ya, yb));
    return vec2(t0, select(h.lessThan(0), float(-1), t1));
  };

  return { skin, face, leans, inGlass, room, celsius, wind, heads, seam, about, casing, span, at, raised, seen, stride: B.thin.mul(0.3) };
}

// What rod `ri` of repeat `id` draws by chance, 0 to 1, each thing by its name. (hash() cuts what it is given to a whole number. Half a hundredth more than these numbers make, that is never whole but for rounding, up to repeat 6700: so whoever reckons the same with other numbers draws the same: off the card, chanceOf)
const CHANCE = { place: [3.77, 17.3, 11], broad: [7.13, 31.7, 3], strays: [5.77, 13.7, 23], pace: [4.57, 29.3, 17], wave: [6.19, 11.3, 31], ripple: [8.83, 7.9, 43], there: [5.31, 23.9, 7], stops: [9.71, 41.3, 5] }, NAMES = Object.keys(CHANCE);
const drawn = (ri, id) => name => { const [a, b, c] = CHANCE[name]; return hash(id.mul(a).add(ri * b + c + 0.005)); };
export const chanceOf = (name, ri, id) => { const [a, b, c] = CHANCE[name], s = Math.trunc(id * a + (ri * b + c + 0.005)) >>> 0, u = (Math.imul(s, 747796405) + 2891336453) >>> 0, w = Math.imul(((u >>> ((u >>> 28) + 4)) ^ u) >>> 0, 277803737) >>> 0; return Math.fround(((w >>> 22) ^ w) >>> 0) / 2 ** 32; };
// And all that the rods of one lot draw, reckoned off the card and handed over, eight numbers to a rod: drawn there for every rod that a look comes near, they took a fiftieth of the time of a whole picture. More than HANDED rods draw theirs there. (lot: a uniform; count: how many repeats; -> as `drawn`, but `id` counts within the lot)
// (rhythm: the canes' own, `rhythm` above: where a rod lies in its repeat and how wide it is are two of the eight, and are told so that `rodOf` comes to what the rhythm says. -> then also span: a uniform, how far the rods of the lot reach from the start of their repeats, to the one side and to the other, and half the width of the widest; and near(rod, ri, id, grown) -> { at, wing }: where that very rod
// lies, and how far it reaches from there: a rod is looked for by those, and not by where `rods` has it)
const HANDED = 512; export const handed = (count, rods, lot, rhythm = null) => {
  if (count * rods.length > HANDED) { if (rhythm) throw new Error(`createGlass: \`rhythm\` is for up to ${HANDED} rods in all, not ${count * rods.length}`); return (ri, id) => drawn(ri, id.add(lot.mul(count))); } const span = rhythm && uniform(new THREE.Vector3()), most = r => 1 + (r.thins?.[0] ?? 0), strays = r => r.wander?.[0] ?? 0;
  const beats = (all, id, ri, v) => { const r = rods[ri], told = rhythm(lot.value, id, ri) ?? { at: r.at, times: 1 }, { at, times } = told; if (!(Number.isFinite(at) && times > 0) || Object.keys(told).length !== 2) throw new Error('createGlass: `rhythm` gives { at, times } for a rod, or null'); if (Math.abs(at - r.at) + r.stray / 2 + strays(r) + r.width / 2 * times * (1 + r.uneven) * most(r) >= 0.5) throw new Error(`createGlass: \`rhythm\`: rod ${ri} at ${at}, ${times} times as wide, reaches half a repeat from its own \`at\`, ${r.at}`); const half = r.width / 2 * times * (1 + r.uneven * (2 * v.broad - 1)), place = at + r.stray * (v.place - 0.5), wing = half * most(r) + strays(r);
    all.low = Math.min(all.low, place - wing); all.high = Math.max(all.high, place + wing); all.half = Math.max(all.half, half * most(r)); return { ...v, place: (place - r.at) / r.stray + 0.5, broad: ((2 * half / r.width - 1) / r.uneven + 1) / 2 }; };
  let laid = null; const all = Array.from({ length: count * rods.length * 2 }, () => new THREE.Vector4()), fill = () => { if (laid === lot.value) return; laid = lot.value; const reach = { low: Infinity, high: -Infinity, half: 0 }; for (let id = 0; id < count; id++) for (let ri = 0; ri < rods.length; ri++) { let v = Object.fromEntries(NAMES.map(name => [name, chanceOf(name, ri, id + laid * count)])); if (rhythm) v = beats(reach, id, ri, v); NAMES.forEach((name, i) => { all[(id * rods.length + ri) * 2 + (i >> 2)].setComponent(i & 3, v[name]); }); } span?.value.set(reach.low, reach.high, reach.half); }; fill(); const table = uniformArray(all, 'vec4').onRenderUpdate(fill);
  const draws = (ri, id) => { const at = int(id.add(0.5)).mul(rods.length).add(ri).mul(2).toVar(), held = []; return name => { const i = NAMES.indexOf(name); return (held[i >> 2] ??= table.element(at.add(i >> 2)).toVar())['xyzw'[i & 3]]; }; };
  if (!rhythm) return draws; span.onRenderUpdate(fill); return Object.assign(draws, { span, near: (rod, ri, id, grown = null) => { const h = draws(ri, id), half = h('broad').mul(2).sub(1).mul(rod.uneven).add(1).mul(rod.width / 2 * most(rod)); return { at: h('place').sub(0.5).mul(rod.stray).add(rod.at), wing: (grown ? half.mul(grown.times).add(pressed(rod, grown)) : half).add(strays(rod)) }; } });
};
// How white a rod is where it is `flat` as deep as in its middle (0 to 1), by its `lens`: as white as there (0), less by as much as it is shallower (1), or by so many times that (up to LENS). lens: a number, or a node; flat: a node, over 0
const LENS = 4;
export const thinned = (flat, lens) => (typeof lens !== 'number' ? mix(1, flat, min(lens, 1)).mul(pow(flat, max(float(lens).sub(1), 0))) : lens <= 1 ? mix(1, flat, lens) : pow(flat, lens));
// Where rod `ri` of repeat `id` lies at s along the wall, in shares of a repeat: { at, half (its half width), much (how much of its white lies one behind the other there: less where it is wider, by `thins`; null: as much everywhere) }: no two alike, the same every time. draws: whose chances they are
export function rodOf(rod, ri, id, s, draws = drawn) {
  const h = draws(ri, id); let much = null, at = h('place').sub(0.5).mul(rod.stray ?? 0).add(rod.at), half = float(rod.width / 2).mul(h('broad').mul(2).sub(1).mul(rod.uneven ?? 0).add(1));
  if (rod.wander) at = at.add(sin(float(s).mul(TAU / rod.wander[1]).add(h('strays').mul(TAU))).mul(rod.wander[0]));
  if (rod.thins) { const [most, over, apart = 0] = rod.thins, fast = apart ? h('pace').mul(2).sub(1).mul(apart).add(1).reciprocal().mul(TAU / over) : float(TAU / over), wave = (times, name) => sin(float(s).mul(fast).mul(times).add(h(name).mul(TAU))); const wider = wave(1, 'wave').mul(0.65).add(wave(2.3, 'ripple').mul(0.35)).mul(most).add(1).toVar(); half = half.mul(wider); much = wider.reciprocal(); }
  if (rod.missing) half = half.mul(step(rod.missing, h('there')).max(1e-3));
  return { at, half, much };
}
// how much of a repeat the rods cover, on the whole
export const coverOf = rods => rods.reduce((q, r) => q + r.width * (1 - (r.missing ?? 0)), 0);
// Where they were pinched together (`gathered`: U.gathered), at s: { times (its own share of a repeat, that each takes), closed (0 to 1: how near they are to covering all of the way round) }
const closes = rods => 1 / Math.max(1 / Math.max(coverOf(rods), 1e-3) - 1, 1e-3), short = r => [r.width / 2 * (1 - (1 - (r.uneven ?? 0)) * (1 - (r.thins?.[0] ?? 0))), (r.stray ?? 0) / 2 + (r.wander?.[0] ?? 0)];
export const gatheredAt = (gathered, rods, s) => { const times = clamp(gathered.x.div(max(s, 1e-4)), 1, max(gathered.y, 1)).toVar(); return { times, closed: clamp(times.sub(1).mul(closes(rods)), 0, 1).toVar() }; };
// how much farther than that a rod reaches there, to either side: by as much as it may fall short of the next one, uneven as they are and each a little aside of its place. What is pressed together leaves no gap
export const pressed = (rod, { times, closed }, [a, b] = short(rod)) => closed.mul(closed).mul(times.mul(a).add(b));
// how many times as much white lies in the way there
export const deeperAt = (gathered, { closed }) => mix(1, max(gathered.z, 1), closed);
// and all of it in numbers, as createGlassLight wants it: s => { times, deeper }
export const gatheredBy = ([from, most, deeper = 1], rods) => s => { const times = Math.min(Math.max(from / Math.max(s, 1e-4), 1), Math.max(most, 1)), closed = Math.min((times - 1) * closes(rods), 1); return { times: times + closed ** 2 * rods.reduce((q, r) => { const [a, b] = short(r); return q + 2 * (times * a + b) * (1 - (r.missing ?? 0)); }, 0) / Math.max(coverOf(rods), 1e-3), deeper: 1 + (Math.max(deeper, 1) - 1) * closed }; };
// How far a rod reaches from its place (`at`) at the most, to either side, in shares of a repeat; grown: where they were pinched together, as gatheredAt has it
const halfOf = r => r.width / 2 * (1 + (r.uneven ?? 0)) * (1 + (r.thins?.[0] ?? 0)), asideOf = r => (r.stray ?? 0) / 2 + (r.wander?.[0] ?? 0);
export const reachOf = (r, grown = null) => (grown ? grown.times.mul(halfOf(r)).add(pressed(r, grown)).add(asideOf(r)) : halfOf(r) + asideOf(r));
// How much of rod `ri` in repeat `id` is still there s metres along the wall, 0 to 1, when they stop unevenly round `stop` (ragged: from the shortest to the longest, m)
export const rodStops = (ragged, ri, id, s, stop, draws = drawn) => { const cut = float(stop).add(ragged / 2).sub(draws(ri, id)('stops').mul(ragged)).toVar(); return smoothstep(cut, cut.sub(0.004), s); };

// Follow a straight ray to the next skin. side: 1 in air, -1 in glass; t starts at `from`. -> { t, found } (found is false
// when the ray leaves the glass's cylinder, or never when inside). ray: { wide, spread }: half its width where it sets out, and how much that grows by the metre
export const MARCHES = 84;   // (only a ray that runs the length of a wall, 7 cm of glass in a bowl, needs so many)
export function toSkin(shape, o, d, side, from, far, marches = MARCHES, ray = null) {
  const t = float(from).toVar(), before = t.toVar(), was = float(1).toVar(), found = bool(false).toVar(), air = side.greaterThan(0);
  // the least step along a skin: a ray that skims one must not crawl. In the glass, a share of the wall's own thickness; in air less.
  // (Stepping through the skin is no harm: the crossing is found again between the two points)
  const skim = select(air, float(4e-4), shape.stride).toVar(), skinAt = () => shape.skin(o.add(d.mul(t)), ray && ray.wide.add(ray.spread.mul(t)));
  Loop({ start: int(0), end: int(marches), type: 'int', condition: '<' }, ({ i }) => {
    If(t.greaterThan(far), () => { Break(); });
    const s = skinAt(), x = s.d.mul(side).toVar(), nearing = dot(s.n, d).mul(side).negate().toVar();
    If(x.lessThan(1.5e-6), () => {
      If(i.equal(int(0)).and(air.or(nearing.lessThan(0))), () => { t.addAssign(1.2e-4); Continue(); });
      // stepped through: close in on the crossing between the last point outside and this one (one straight guess can miss by a
      // tenth of a millimetre where the skin curves away, and a ray that starts off the skin skips the wall)
      If(x.lessThan(0).and(i.greaterThan(int(0))), () => {
        const past = t.toVar(), deep = x.toVar();
        Loop({ start: int(0), end: shape.raised ? select(shape.raised.on.greaterThan(0), int(3), int(4)) : int(4), type: 'int', condition: '<' }, () => { t.assign(mix(before, past, was.div(max(was.sub(deep), 1e-9)))); const y = skinAt().d.mul(side).toVar(); If(y.greaterThan(0), () => { before.assign(t); was.assign(y); }).Else(() => { past.assign(t); deep.assign(y); }); });
        t.assign(mix(before, past, was.div(max(was.sub(deep), 1e-9))));
      });
      found.assign(true); Break();
    });
    before.assign(t); was.assign(x);
    // straight at the skin's tangent plane when close and closing, but never far past what is certainly clear (three times it,
    // eight when within half a millimetre: a longer leap at a shallow angle can leave the wall and land in another part of it)
    const leap = select(nearing.greaterThan(0.05).and(x.lessThan(0.004)), x.div(max(nearing, select(x.lessThan(5e-4), float(0.12), float(0.34)))).add(1e-6), max(x.mul(0.96), skim));
    // (among lumps no tangent plane holds for long: a ray that skims them feels its way)
    t.addAssign(shape.raised ? select(s.lumpy.greaterThan(0.5), max(x.mul(0.6).div(max(nearing, 0.8)), 1.2e-4), leap) : leap);
  });
  If(air.not().and(found.not()), () => { found.assign(true); });
  return { t, found };
}

export function createGlass({ field, optics, surroundings, light, temperature = null, body = 'clear', coats = [], canes = null, veil = null, flecks = [], seeds = null, core = null, warp = [], sag = null, askew = null, relief = null, raised = null, cased = 0, haze = 0, dense = 1, ior = 1.52, bounces = 14, samples = 2, marches = MARCHES, pieces = 10, deep = false, inside = null, U: given = null, ...rest }) {
  refuse('createGlass', rest);
  const each = (what, list, known) => (Array.isArray(list) ? list : list ? [list] : []).forEach(o => refuse(`createGlass: ${what}`, o, known));
  each('a coat', coats, ['glass', 'from', 'to', 'strength', 'vary', 'under', 'other']); if (coats.some(c => c.other && !(typeof c.other === 'function' && c.vary && optics.mixes?.(c.glass)))) throw new Error('createGlass: `other` is for a coat of two glasses: it is a function, its `glass` is a place that is `mixed`, and its `vary` gives vec2(how much stronger, how much of it is the second)'); if (coats.some(c => c.under) && !raised) throw new Error('createGlass: a coat has `under` only where something is `raised` from the skin'); each('canes', canes, ['count', 'rods', 'twist', 'ends', 'ragged', 'gathered', 'keeps', 'shallower', 'rhythm']); if (canes?.shallower && (typeof canes.shallower !== 'function' || canes.rods.some(r => r.depth + r.thick / 2 > 1))) throw new Error('createGlass: `shallower` is s => how deep the canes lie there for so deep as they are told, counted from the outer skin: a function, and no rod may reach out by the inner one'); if (canes?.rhythm && (typeof canes.rhythm !== 'function' || canes.rods.some(r => !(r.stray > 0 && r.uneven > 0)))) throw new Error('createGlass: `rhythm` is a function, (lot, repeat, rod) => { at, times } or null, and every rod needs some `stray` and `uneven` for it'); if (canes?.gathered && !(canes.gathered[0] > 0 && canes.gathered[1] >= 1 && (canes.gathered[2] ?? 1) >= 1 && canes.gathered.length <= 3)) throw new Error('createGlass: `gathered` is [from (m along the wall), how many times their share of a repeat they take at the most, and how many times as deep they get (1 or more each)]'); each('a rod', canes?.rods, ['at', 'width', 'depth', 'thick', 'uneven', 'stray', 'lens', 'missing', 'wander', 'thins']); each('the veil', veil, ['from', 'to', 'strength']); if (canes && veil) throw new Error('createGlass: canes, or a veil: not both in one glass'); canes?.rods.forEach(r => { if (!(r.depth + r.thick / 2 > 0 && r.depth - r.thick / 2 < 1)) throw new Error(`createGlass: a rod at a depth of ${r.depth}, ${r.thick} thick, lies outside the glass`); }); if (canes?.ragged && !canes.ends) throw new Error('createGlass: `ragged` is how unevenly the rods end: say where, with `ends`');
  each('flecks', flecks, ['depth', 'around', 'along', 'size', 'share', 'tilt', 'colour', 'shine', 'twist', 'soft', 'body', 'grain', 'within', 'torn', 'larger', 'lost', 'sparks', 'burns', 'layers', 'under']); if (flecks.some(f => (f.burns !== undefined && !(f.sparks && f.burns > 0)) || (f.layers !== undefined && !(f.within && !f.torn && f.layers >= 1)) || (f.under && !(f.within && canes)))) throw new Error('createGlass: flecks: `burns` (over 0) is for metal with `sparks`, `layers` (1 or more) for a crowd of plates, `under` for metal `within` some places in glass that has canes'); if (flecks.some(f => f.sparks && (!f.within || f.sparks.some(l => !l.at === !l.way || !(l.at ? l.r : l.half) || typeof l.radiance !== 'function' || Object.keys(l).some(k => !['at', 'r', 'way', 'half', 'radiance'].includes(k)))))) throw new Error('createGlass: flecks: `sparks` are for a crowd of plates or for leaf (`within`), each { at, r } or { way, half }, and radiance: ({ point }) => cd/m2'); if (flecks.some(f => (f.larger !== undefined || f.lost !== undefined) && !(f.torn && (f.larger ?? 0) >= 0 && (f.larger ?? 0) <= 1 && (f.lost ?? 0) >= 0 && (f.lost ?? 0) < 1))) throw new Error('createGlass: flecks: `larger` (0 to 1) and `lost` (0 to under 1) are for leaf that is `torn`'); if (flecks.some(f => f.within && (typeof f.within !== 'function' || f.grain))) throw new Error('createGlass: flecks: `within` is a function, ({ turn, s }) => how much metal there is, and has no `grain`'); if (flecks.some(f => f.torn && (typeof f.torn !== 'function' || !f.within || f.size || f.share !== undefined))) throw new Error('createGlass: flecks: `torn` is a function, ({ turn, s }) => vec3, of leaf that lies `within` some places: its pieces are as large as their places were, so it has no `size` or `share`'); each('seeds', seeds, ['size', 'every', 'swell', 'share', 'drawn', 'rise', 'shine', 'sparks']); if (seeds?.sparks?.some(l => !l.at === !l.way || !(l.at ? l.r : l.half) || typeof l.radiance !== 'function' || Object.keys(l).some(k => !['at', 'r', 'way', 'half', 'radiance'].includes(k)))) throw new Error('createGlass: seeds: each of `sparks` is { at, r } or { way, half }, and radiance: ({ point }) => cd/m2'); if (seeds?.rise !== undefined && !seeds.drawn) throw new Error('createGlass: `rise` says how seeds are drawn out: give them `drawn` too'); each('the core', core, ['holds', 'shade', 'meets', 'edged', 'stands']); if (core && !core.holds === !core.stands) throw new Error('createGlass: a core says where the glass is against it by `holds` or by `stands`, one of them');
  if (inside && typeof inside !== 'function') throw new Error('createGlass: inside is a function: ({ s, point }) => vec3');
  if (relief && typeof relief !== 'function') throw new Error('createGlass: relief is a function: ({ turn, s, w, thickness, point }) => vec2');
  canes?.rods?.forEach(r => { if (!((r.lens ?? 0) >= 0 && (r.lens ?? 0) <= LENS)) throw new Error(`createGlass: a rod's \`lens\` is 0 to ${LENS}, not ${r.lens}`); if (r.thins && !(r.thins[1] > 0 && (r.thins[2] ?? 0) >= 0 && (r.thins[2] ?? 0) < 1 && r.thins.length <= 3)) throw new Error('createGlass: `thins` is [by how much of its width (at the most), over how many metres, and by what share of that (below 1) each takes longer or shorter over it than the next]'); });
  each('what is raised', raised, ['most', 'wide', 'at']); if (raised && !(typeof raised.at === 'function' && raised.most > 0 && raised.most <= 0.003)) throw new Error('createGlass: raised is { most: up to 0.003 m, wide, at: ({ turn, s }) => vec3 }');
  each('a warp', warp, ['turns', 'wide', 'lift', 'phase', 'from', 'to', 'up']); each('the sag', sag, ['by', 'from', 'to']); each('what is askew', askew, ['by', 'tip', 'from', 'to']); if (askew && !(askew.to > askew.from && askew.by?.length === 2 && askew.tip?.length === 2)) throw new Error('createGlass: askew is { by: [x, z], tip: [x, z], from, to }, and `to` is the higher');
  if (!field?.profile) throw new Error('createGlass: give it a field with a profile set (createTurnedField(...).set(profile).bake())');
  const solid = field.profile.kind === 'solid', made = field.profile.kind === 'piece'; if (cased && solid) throw new Error('createGlass: cased is for a wall; this shape is a solid');
  if (raised && !made) throw new Error('createGlass: raised is for a piece being made (daedala/solvers/piecefield)');
  if (made && cased) throw new Error('createGlass: a piece being made has its colours where they were laid: no cased');
  if (made && [canes, ...flecks].some(o => o?.twist)) throw new Error('createGlass: a piece being made winds what is in it itself: no twist');
  const twisted = o => o && { ...o, twist: s => float(o.twist?.(s) ?? 0) }; canes = twisted(canes); flecks = flecks.map(twisted);   // (a plain number does, or none)
  if (given && (given.coats?.length !== coats.length || given.warp?.length !== warp.length)) throw new Error(`createGlass: U is another glass's, of ${given.coats?.length} coats and ${given.warp?.length} warps; this one has ${coats.length} and ${warp.length}`);
  const U = given ?? {
    ior: uniform(ior), bounces: uniform(bounces, 'int'), pieces: uniform(pieces, 'int'), samples: uniform(samples, 'int'), jitter: uniform(new THREE.Vector2()),
    celsius: uniform(20), hot: uniform(0), turn: uniform(0), faint: uniform(0.012), itself: uniform(0), vague: uniform(0), mirrors: uniform(1), bright: uniform(1e9), edge: uniform(1), trapped: uniform(6, 'int'), leaves: uniform(new THREE.Vector2(0.06, 0.95)), haze: uniform(haze), dense: uniform(typeof dense === 'function' ? 1 : dense), cased: uniform(cased),
    coats: coats.map(c => ({ from: uniform(c.from), to: uniform(c.to), strength: uniform(c.strength ?? 1) })),
    warp: warp.map(w => ({ wide: uniform(w.wide ?? 0), lift: uniform(w.lift ?? 0), phase: uniform(w.phase ?? 0) })),
    sag: uniform(new THREE.Vector2(...(sag?.by ?? [0, 0]))),
    askew: { by: uniform(new THREE.Vector2(...(askew?.by ?? [0, 0]))), tip: uniform(new THREE.Vector2(...(askew?.tip ?? [0, 0]))), from: uniform(askew?.from ?? 0) },
    white: uniform(new THREE.Vector3(0.93, 0.92, 0.89)), whiteness: uniform(20000), stops: uniform(4 / 3), veil: uniform(veil?.strength ?? 4000), twist: uniform(1), lot: uniform(0), sweep: uniform(0), lens: uniform(0), ends: uniform(new THREE.Vector2(...(canes?.ends ?? [-1e3, 1e3]))), gathered: uniform(new THREE.Vector3(...(canes?.gathered ?? [0, 1]), ...(canes?.gathered?.length > 2 ? [] : [1]))), raised: uniform(raised ? 1 : 0), most: uniform(raised?.most ?? 0), seeded: uniform(seeds ? 1 : 0),
  };
  const heat = temperature ?? (made ? null : () => U.celsius), draws = canes && handed(canes.count, canes.rods, U.lot, canes.rhythm);

  const rise = uniform(0), shape = glassShape(field, warp, U.warp, U.turn, sag && { by: U.sag, from: sag.from, to: sag.to }, relief, cased ? U.cased : null, raised && { wide: 0.001, ...raised, on: U.raised, now: U.most, plain: coats.some(c => c.from < 0 && !c.under) }, askew && { ...U.askew, over: askew.to - askew.from, off: Math.hypot(...askew.by), rise }), { skin, face, inGlass, span } = shape;   // (heat null: read from the field)

  // (what so much of a coat lets through and gives out; share: how much of it is the other of its two glasses. And what `vary` says, as those two)
  const passOf = (c, l, T, share) => (c.other ? optics.pass(c.glass, l, T, share) : optics.pass(c.glass, l, T)), glowOf = (c, l, T, share) => (c.other ? optics.glow(c.glass, l, T, share) : optics.glow(c.glass, l, T)), saysOf = (c, at) => { if (!c.other) return [c.vary(at), null]; const v = vec2(c.vary(at)).toVar(); return [v.x, v.y]; };

  // ---- white in the wall, lit from both sides and from within
  // Of the light white sends at a skin, the skin turns back most (`inward`). That lands on the white again, or comes down past its
  // edge into the colour beside it, which keeps it. So a cane is brightest along its middle, a thread is dimmer than a broad cane,
  // and in a hot wall both shine with the glow of the colour round them, until the pattern all but melts into it (as photographs
  // of hot patterned glass show). test/unit/glass.test.js counts light paths one by one through such walls: this is within 0.04 of them
  // for white canes that lie whole in the wall, and within 0.065, 0.023 on the whole, for those that a coloured skin cuts. (Known limits: thin canes in
  // a colour so weak that light goes some way beside them glow too strongly toward their edges when hot, by up to 0.18. A cane half out of clear glass sends back too much
  // seen from the hollow, by up to 0.19. And canes that are mostly clear, a tenth as white, are off by about 0.1)
  const inward = 0.668 + 0.0636 * ior + 0.710 / ior - 1.440 / ior ** 2;   // (Egan and Hilgeman's fit)
  const kept = Math.sqrt(1 - 1 / ior ** 2);   // (the cosine of the steepest way that a skin throws back whole: of all ways, that share; of the light on a skin, the square of it)
  const past = m => float(0.5).div(m.mul(m).mul(1.1).add(1));   // the share that comes down more than `m` clear-depths aside
  // faces: what its near face, the one toward the eye, sends back of the light that comes to it, and how level that face is (the cosine
  // of its slope), and the same of its far face; by: how much passes from the one to the other. What is left goes out by its flanks into
  // the wall beside it, and as much of what the face shows has come in there. next: how much of the wall its likes cover for
  // light that a skin throws back past its edge, and how far apart they lie, just here. near, far: the clear glass between the white and each skin
  // (m); lands: far => how much of the wall they cover, and how far apart they lie, where light comes down that a skin has thrown so far aside, and how many times as far from the axis that is as here; lit, back: the light on each side. (Light from the room comes in within 41 degrees of straight, so a steep side catches less of
  // it, and sees the wall's inside instead)
  // (over: from where to where across it one sample sees it, -1 to 1, when it moves or is out of focus: then the share that is lost past its edges is the mean over that)
  // glass: the clear glass round it: how much light it takes in a metre and what it gives out, as a radiance (`takes`, `gives`); how far light runs in it from white to white (`long`, m); and the light that runs about there, thrown to and fro by the skins, as it falls on a face (`runs`; hot glass only).
  // room: how wide the gap is from one white to the next, and how deep in the wall they reach (m; none: nothing stands beside it)
  const whiteInside = ({ faces, by, next, lands, aside, over, half, near, far, straight, lit, back, colour, own: heat_, crowd, glass, room, reach }) => {
    const summed = m => atan(m.mul(Math.sqrt(1.1))).mul(0.5 / Math.sqrt(1.1)), beside = clear => {
      const k = half.div(max(clear, 2e-6).mul(2)).toVar(), g = past(k.mul(float(1).sub(aside))).add(past(k.mul(aside.add(1)))).toVar(), wide = over.y.sub(over.x).toVar();
      If(wide.greaterThan(0.02), () => { g.assign(summed(k.mul(over.y.add(1))).sub(summed(k.mul(over.x.add(1)))).add(summed(k.mul(float(1).sub(over.x)))).sub(summed(k.mul(float(1).sub(over.y)))).div(k.mul(wide))); }); const thrown = max(clear, 0).mul(3).toVar(), there = lands(thrown); g.mulAssign(exp(there.covers.mul(thrown).div(thrown.add(there.every)).negate())); if (crowd) g.mulAssign(float(1).sub(float(1).div(float(1).div(max(crowd, 1e-4)).sub(1).mul(there.out).mul(there.out).add(1)))); return g; }, g1 = beside(near), g2 = beside(far);   // (crowded, it lands on white again wherever they lie as close as here)
    // what the coats on each side let through and give out, for light crossing them once and for light turned back by a skin (two
    // slanting passes); and all of them, for light that has gone into the wall beside the white
    const through = (kind, slant) => { const k = vec3(1).toVar(), e = vec3(0).toVar(); coats.forEach((c, j) => { const l = colour[j][kind].mul(slant).toVar(); If(l.greaterThan(0), () => { const kj = passOf(c, l, colour[j].heat, kind === 'round' ? colour[j].others : colour[j].other).toVar(); e.assign(e.mul(kj).add(colour[j].gives.mul(kj.oneMinus()))); k.mulAssign(kj); }); }); return { k, e }; };
    // (and the clear glass between, which light crosses next to the white, so what it gives out comes unhindered)
    const clearly = (q, l) => { const k = exp(glass.takes.mul(l).negate()).toVar(); return { k: q.k.mul(k).toVar(), e: q.e.mul(k).add(glass.gives.mul(k.oneMinus())).toVar() }; }, deep = room ? room.y : float(0), hot = U.hot.greaterThan(0);
    // of what the white sends to its near and far skins: what comes back on each side of it. (open: what of its view is the room; lost: what is the wall beside it)
    const view = level => level.mul(0.56).add(0.44).mul(1 - inward), open1 = view(faces.y).toVar(), open2 = view(faces.w).toVar(), lost1 = g1.mul(inward).add(1 - inward + 1e-4).sub(open1).toVar(), lost2 = g2.mul(inward).add(1 - inward + 1e-4).sub(open2).toVar();
    // The light that runs about in the hot wall, J: where nobody says how much there is (`inside`), as much as the glass just there gives out into the ways that its skins throw back, by what it takes in again of it, both with the colour that light crosses at a skin. It comes from both skins, and less
    // from one with the colour on it: from there comes what went up to it, less what the colour keeps, and what that gives out; and on its way through the wall it gains the clear glass's own light. (toNear, toFar: what goes toward either skin at a depth x, 0 the near skin, 1 the far one)
    // A cane's flanks see the next white beside them, and the more of it the deeper they stand and the closer: that one shows them the light of the wall as they see it themselves. Past it, down to the far skin and up to the near one, comes that light. And in the near skin, where nothing lies between, they see the gap once more, through the colour there, which keeps
    // some and gives out its own. (gets: how much of the wall's light gets up the gap; deeper: how much of what a flank shows comes from below it. from1, from2: what comes up the gap, seen from beside, and what has come up to its top, by each half of the cane)
    const wall = vec3(0).toVar(), left_ = vec3(0).toVar(), from1 = vec3(0).toVar(), from2 = vec3(0).toVar(), top1 = vec3(0).toVar(), top2 = vec3(0).toVar(); {
      const near_ = canes ? through('here', 5.5) : { k: vec3(0), e: vec3(0) }, w = canes && varied ? (() => { const about = through('round', 5.5); return { k: mix(about.k, near_.k, 0.3).toVar(), e: mix(about.e, near_.e, 0.3).toVar() }; })() : near_; wall.assign(w.k.mul(exp(glass.takes.mul(glass.long).negate()))); left_.assign(wall.oneMinus());
      If(hot, () => {
        const J = vec3(glass.runs).toVar(); if (!inside) { const a = glass.takes.mul(glass.holds).mul(4 / kept).toVar(); J.assign(a.mul(glass.gives).add(w.e).div(a.add(w.k.oneMinus()).add(1e-6))); }
        const over1 = clearly(through('above', 4.4), near.mul(4.4)), over2 = clearly(through('below', 4.4), far.mul(4.4)), high = J.mul(2).mul(over1.k).add(over1.e).div(over1.k.add(1)).toVar(), low = J.mul(2).mul(over2.k).add(over2.e).div(over2.k.add(1)).toVar();
        const across = near.add(far).add(deep).max(1e-6).toVar(), toNear = x => max(mix(J.mul(2).sub(high), low, x), 0), toFar = x => max(mix(high, J.mul(2).sub(low), x), 0);
        const gets = room ? float(1).div(room.y.div(room.x).mul(0.43).add(1)).toVar() : float(1), deeper = room ? min(reach.div(max(room.y, 1e-6)), 0.5) : float(0.5), climbs = (from, over_, up, top_) => { const f = vec3(from).toVar(); top_.assign(f.mul(gets).add(over_.e.mul(gets.oneMinus())).div(vec3(1).sub(over_.k.mul(gets.oneMinus())))); up.assign(mix(top_, f, deeper)); };
        climbs(toNear(near.div(across)), over1, from1, top1); climbs(toFar(near.add(deep).div(across)), over2, from2, top2);
      });
    }
    // Of either side of it: what falls on that face but for the light that runs in the wall, from the room through the skin and from the hot colour (o); of what the face itself sends out, what the skin turns back on it (t); and the wall's own light, on that face (a) and on the flanks of that half (glow)
    const sideOf = (kind, clear, light_, open, g, beside_, starts, comes, back_) => {
      const once = clearly(through(kind, 1.17), clear.mul(1.17)), o = light_.mul(once.k).add(once.e).mul(open).toVar(), twice = clearly(through(kind, 4.4), clear.mul(4.4)), turned = float(1).sub(g).mul(inward).toVar(), a = vec3(0).toVar(), glow = vec3(0).toVar(); o.addAssign(twice.e.mul(turned));
      If(hot, () => {
        const goes_ = coats.map((c, j) => { const l = colour[j][beside_].mul(2.2).toVar(), k = vec3(1).toVar(); If(l.greaterThan(1e-9), () => { k.assign(passOf(c, l, colour[j].heat, colour[j].other)); back_.assign(mix(colour[j].gives, back_, k)); }); return k; });
        back_.assign(back_.mul(twice.k).add(twice.e)); a.assign(back_.mul(left_));
        coats.forEach((_, j) => { const k = goes_[j], shines = colour[j].gives; If(k.y.lessThan(1), () => {
          const a_ = log(max(k, 1e-9)).negate().toVar(), at_ = colour[j][starts].div(reach).toVar(), b_ = at_.y.max(1e-4).toVar(), z_ = exp(at_.x.negate()).toVar(), eb = exp(b_.negate()).toVar(), d_ = vec3(b_).sub(a_).toVar(), same = abs(d_).lessThan(1e-3);
          comes.assign(mix(shines, comes, mix(k, k.sub(eb).div(select(same, vec3(1e9), d_)).mul(b_).add(select(same, k.mul(b_), vec3(0))).add(eb), z_)));
          const both_ = k.mul(eb).toVar(); back_.assign(mix(shines, back_, mix(vec3(1), vec3(b_).div(a_.add(b_)).mul(both_.oneMinus()).add(both_), z_))); }); });
        glow.assign(comes.add(back_).mul(0.5).mul(left_));
      });
      return { o, t: twice.k.mul(turned).toVar(), a, glow }; };
    const A = sideOf('near', near, lit, open1, g1, 'up', 'upto', from1, top1), B = sideOf('far', far, back, open2, g2, 'dn', 'dnto', from2, top2);
    // (what goes into the wall beside it comes back to each face by as much as that face is open to it, and its flanks see the same: so in light that is even all round, white that takes nothing in shows that light, wherever in the wall it lies)
    // (straight: a flank sees some of the room on the other side, straight through the gap beside it)
    const f1_ = U.white.mul(faces.x.add(by).oneMinus()).toVar(), f2_ = U.white.mul(faces.z.add(by).oneMinus()).toVar(), s1 = f1_.mul(straight.x).toVar(), s2 = f2_.mul(straight.y).toVar(); f1_.subAssign(s1); f2_.subAssign(s2);
    { const down = clearly(through('below', 1.17), far.add(deep.mul(0.5)).mul(1.17)); s1.mulAssign(back.mul(down.k).add(down.e)); const up = clearly(through('above', 1.17), near.add(deep.mul(0.5)).mul(1.17)); s2.mulAssign(lit.mul(up.k).add(up.e)); }
    { const own = select(hot, optics.glow('black', 0.01, heat_), vec3(0)).mul(vec3(1).sub(U.white)).toVar(); s1.addAssign(A.glow.mul(f1_).add(own)); s2.addAssign(B.glow.mul(f2_).add(own)); }   // (own: what it takes in it gives out)
    // The light in the wall is all that the faces and the flanks send into it, spread over all that they are open to it, so that none is lost on the way but to the colour and to the glass, from whichever side it came (w0, with b1 and b2 of what the two faces show)
    const share = wall.div(f1_.add(f2_).add(lost1).add(lost2)).toVar(), again = vec3(1).sub(share.mul(f1_.mul(lost1).add(f2_.mul(lost2)))).toVar(); share.divAssign(again); const b1 = share.mul(f1_.mul(A.t).add(lost1)).toVar(), b2 = share.mul(f2_.mul(B.t).add(lost2)).toVar(), w0 = share.mul(f1_.mul(A.o).add(f2_.mul(B.o))).toVar();
    const e1 = A.o.add(w0.add(A.a).mul(lost1)).toVar(), e2 = B.o.add(w0.add(B.a).mul(lost2)).toVar(), r1 = U.white.mul(faces.x), r2 = U.white.mul(faces.z), t = U.white.mul(by); s1.addAssign(r1.mul(e1).add(t.mul(e2)).add(f1_.mul(w0))); s2.addAssign(r2.mul(e2).add(t.mul(e1)).add(f2_.mul(w0)));
    const a11 = A.t.add(b1.mul(lost1)).toVar(), a12 = b2.mul(lost1).toVar(), a21 = b1.mul(lost2).toVar(), a22 = B.t.add(b2.mul(lost2)).toVar();
    const m11 = vec3(1).sub(r1.mul(a11)).sub(t.mul(a21)).sub(f1_.mul(b1)).toVar(), m12 = r1.mul(a12).add(t.mul(a22)).add(f1_.mul(b2)).toVar(), m21 = r2.mul(a21).add(t.mul(a11)).add(f2_.mul(b1)).toVar(), m22 = vec3(1).sub(r2.mul(a22)).sub(t.mul(a12)).sub(f2_.mul(b2)).toVar();
    return m22.mul(s1).add(m12.mul(s2)).div(m11.mul(m22).sub(m12.mul(m21)));
  };

  const varied = coats.some(c => c.vary || c.under);
  const CROWDED = 7;   // (free lengths from one repeat of the canes to the next where light tells them apart by half: see `crowd`; sunk: how much of the coat's stretch lies over the places where the light comes from that one sees of them)
  // (a rod may reach out of the glass, and the skin cuts it: where the two skins cut across it, from its middle, in its half depths)
  const skinsOf = r => [Math.max(-2 * r.depth / r.thick, -1), Math.min(2 * (1 - r.depth) / r.thick, 1)];

  const COVER = coverOf(canes?.rods ?? []), GAP = Math.max(1 - COVER, 0.1) / Math.max((canes?.rods ?? []).reduce((q, r) => q + 1 - (r.missing ?? 0), 0), 1);   // (how much of the way round they cover, and how wide the gap from one to the next is on the whole: shares of a repeat)
  const STANDS = 1.1 * (canes?.rods ?? []).reduce((q, r) => q + r.thick * (skinsOf(r)[1] - skinsOf(r)[0]) / 2 * (1 - (r.missing ?? 0)), 0);   // (and how much more of it for light that comes aslant, by how deep they stand)
  // (pinched together, they cover more of it: so many times as much at s, and at the most all of it, from where on they lie over one another)
  const gathers = canes?.gathered ? s => gatheredAt(U.gathered, canes.rods, s) : null, fuller = grown => (grown ? min(grown.times, 1 / Math.max(COVER, 1e-3)).toVar() : null), scaled = (v, times) => (times ? float(v).mul(times) : v);
  // (rods that are alike, told once, and how many of them a repeat has on the whole)
  const kinds = (canes?.rods ?? []).reduce((all, r) => { const like = all.find(k => ['width', 'depth', 'thick', 'lens'].every(n => (k[n] ?? 0) === (r[n] ?? 0))), many = 1 - (r.missing ?? 0); if (like) { like.short = like.short.map((v, k) => (v * like.many + short(r)[k] * many) / Math.max(like.many + many, 1e-9)); like.many += many; } else all.push({ width: r.width, depth: r.depth, thick: r.thick, lens: r.lens ?? 0, many, short: short(r) }); return all; }, []);

  // How much white lies in the wall from the outer skin to a depth w, spread out evenly along it (in the units of w): each rod is an ellipse across, cut by the skins. sum: all of it; thin: how much less it stops where rods are thinner toward their sides (`lens`; the mean over an ellipse)
  const whites = canes && (() => {
    const area = z => z * Math.sqrt(1 - z * z) + Math.asin(z), each = kinds.map(r => { const [z0, z1] = skinsOf(r), by = r.width * r.thick / 4 * r.many; return { r, z0, z1, by, from: area(z0), holds: by * (area(z1) - area(z0)), lens: r.lens }; }), sum = Math.max(each.reduce((q, e) => q + e.holds, 0), 1e-9);
    return { sum, thin: each.reduce((q, e) => q + e.holds * thinnedAll(e.lens), 0) / sum, to: w => each.reduce((q, { r, z0, z1, by, from }) => { const z = clamp(w.sub(r.depth).mul(2 / r.thick), z0, z1).toVar(); const y = z.mul(z).toVar(); return q.add(y.mul(-0.21156).add(0.21092).mul(y).sub(0.43955).mul(y).add(2.01098).mul(z).sub(from).mul(by)); }, float(0)) };   // (z √(1 − z²) + asin z by a polynomial that is right at both ends, and nowhere off by more than 1/2000 of the ellipse)
  })();

  // ---- what the light crosses between two points inside the glass: takes from `thr`, adds to `col`
  // (wide: half of what the ray has spread to by the end, b0; fine: half a pixel, there, m. lately: how the last white shone that this pixel's light has met. White that adds less than a two-hundredth of a pixel's light, seen once more far down its way, is taken to shine like that: it spares half of all the asking. With a hundredth,
  // a line one can measure stood where one cane takes over from another)
  const fill = (a0, b0, dir, wide, fine, spread, thr, col, spawn, before, lately) => {
    // (straight across a wall one piece does; a ray that runs along inside it, as one does that enters at the lip, sees the wall curve away, and
    // what it meets would jump sideways wherever long pieces changed in number)
    // (a piece being made carries its colour in a skin that is thin beside the heavy glass under it: there the pieces are finer toward both ends;
    // and where its wall was stretched, places in it are not evenly spaced through it, so that even a thin wall is crossed in three)
    const L = length(b0.sub(a0)).toVar(), n = solid ? U.pieces.toVar() : select(L.lessThan(made ? 0.0012 : 0.009), int(1), clamp(int(ceil(L.div(0.005))), made ? 3 : 1, U.pieces)).toVar(), dl = L.div(float(n)).toVar();
    const wideAt = k => max(wide.sub(spread.mul(L).mul(float(1).sub(k))), 0);   // (and by a place on the way: a colour just under the skin that the ray came in by is sharp, though the far end of a heavy piece is not)
    // How far round the axis one sample reaches at q, radians, on what a twist has wound (tight, rad for every metre along the wall; none: 0): what it has drawn out into rings finer than a pixel is seen as their mean, not as every third of them. And a
    // skin that is looked at aslant is covered that much farther the way the ray goes, by the slant it was met at in the air: in the glass every way is steep. dips: the cosine there, by how fast the way goes deeper; level: the same in the air, or, for a way so slanting
    // that nothing gets out along it, in the glass again (both squared); goes: how much of the way along the wall goes across the pattern, not along its threads: round the axis and along the wall it may pass them the same way or the opposite one, and
    // threads that run aslant are crossed by the sum of both, or by what is left. laid: of the skin itself; or, square across the ray, of what lies in it
    // (steep_: the cosine at the skin it set out from, squared, where that is known: steadier than its own slant. What lies along that skin is covered as far as the skin is; and what the way crosses at a lower angle than that, as one does that comes in at a lip and runs along in
    // the wall, that much farther. Told by the lip's slant alone a look took in a third of what it should, and a bowl seen along its lip had a line of black and white dots for a rim)
    const covers = (half, q, tight, sinks, laid, steep_ = null) => {
      const r2 = max(dot(q.xz, q.xz), 1e-8).toVar(), t2 = tight.mul(tight).toVar(), dips = clamp(abs(sinks), 0, 1).pow2().toVar(), leaves_ = steep_ ? steep_ : dips, level = clamp(min(abs(float(1).sub(U.ior.mul(U.ior).mul(float(1).sub(leaves_)))), leaves_).mul(steep_ ? min(dips.div(max(leaves_, 1e-4)), 1) : 1), 0.0064, 1).toVar();
      const round = dot(dir, vec3(q.z.negate(), 0, q.x)).toVar(), all = float(1).div(r2).add(t2).toVar(), along = sqrt(max(float(1).sub(dips).sub(round.mul(round).div(r2)), 0)).mul(shape.heads(q, dir, sinks)), goes = round.div(r2).sub(along.mul(tight)).pow2().div(all.mul(max(float(1).sub(dips), 1e-3))).min(1);
      return half.mul(2).mul(sqrt(all.mul(goes.mul(float(1).div(level).sub(1).max(0)).add(1)).mul(laid ? 1 : dips)));
    };
    const part = i => { const x = float(i).div(float(n)); return made ? x.sub(sin(x.mul(TAU)).mul(0.125)) : x; };
    const Ta = made ? float(0).toVar() : null, Tb = Ta && float(0).toVar(), a = inGlass(a0, Ta).toVar();
    // which way the wall faces, outward, for what is white in it: from the skin the ray set out from. (White lies near the middle of the wall,
    // where the nearest skin changes from one side to the other, and a normal read there flips with it)
    const outer = canes || veil ? skin(a0).n.toVar() : null, first_ = outer ? a.z.toVar() : null, ends__ = outer ? inGlass(b0).toVar() : null, last__ = outer ? ends__.z : null;   // (first_, last__: how deep the way sets out, and ends)
    if (outer && !solid) outer.assign(select(a.z.greaterThan(0.5), outer.negate(), outer));
    // (What white this way has met so far, for its own light, which is worked out at the end of the way: that seen from the wall's outer side, and that seen from the inner one, for a way that goes into a solid comes out through the far side of it. light: how much of the pixel's light it stops, less what the
    // coats before it keep; by: the same as one number, and the rest are sums weighed by that: `how` and `what` as the pieces have them, but what.w: how far along the way; like: how white it is, how hot, how crowded, and how fast the way goes deeper there, w by the metre; wall: metres for every w, and how far the glass is wound by the metre; over: how much of each coat lies before it, where it is crowded)
    const asks = made || varied || temperature, real = coats.map((_, j) => { const C = U.coats[j], from = (raised ? select(U.raised.greaterThan(0), C.from, max(C.from, 0)) : max(C.from, 0)).toVar(); return { from, deep_: max(min(C.to, 1).sub(from), 1e-6).toVar() }; });
    const met_ = canes || veil ? [0, 1].map(() => ({ light: vec3(0).toVar(), by: float(0).toVar(), how: vec4(0).toVar(), what: vec4(0).toVar(), like: vec4(0).toVar(), wall: vec2(0).toVar(), over: coats.map(() => float(0).toVar()) })) : null;
    const wound = made && canes ? float(0).toVar() : null, deep_ = wound && float(0).toVar(), flats = canes?.shallower ? [a, ends__].map(g => float(canes.shallower(g.y)).toVar()) : null;   // (how steeply the canes run round where they are met, rad a metre of wall; metres for every w there; and how deep they lie, for so deep as they are told, where the way sets out and where it ends)
    // How much of the pixel the canes met so far on this way through the wall have covered: they lie side by side, so each covers some of what is left. And before: the same for the way before this one, if the ray was thrown back by a skin, and where
    // it met them (in repeats). A ray that came in through a gap goes back through the same gap, unless it has moved on: of the canes it meets now, as much is new as that move is of what one sample sees, and at the least as much as they cover more than those did
    const aims = canes ? vec3(0).toVar() : null, by_them = canes ? float(1).toVar() : null, lap = canes ? float(0).toVar() : null, passed = canes ? float(0).toVar() : null, used = canes ? float(0).toVar() : null, place = canes ? float(0).toVar() : null, spent = canes ? float(0).toVar() : null, owed = canes ? float(0).toVar() : null, across_ = canes ? vec4(0).toVar() : null, newly = (cover, move) => min(cover, max(cover.sub(before.x), move)).div(max(float(1).sub(before.x), 1e-3)).min(1);
    // (the seeds' lattice turns with the glass, and the way is walked through it from cube to cube, through whichever of its sides it leaves each by. entry: how far along the way the next one to be asked begins, m)
    const walk = seeds ? (() => { const E = seeds.every, ct = cos(U.turn), st = sin(U.turn), into = v => vec3(v.x.mul(ct).add(v.z.mul(st)), v.y, v.z.mul(ct).sub(v.x.mul(st))), outOf = v => vec3(v.x.mul(ct).sub(v.z.mul(st)), v.y, v.z.mul(ct).add(v.x.mul(st))), from = into(a0).toVar(), dd = into(dir).toVar(), goes = select(dd.greaterThan(0), vec3(1), vec3(-1)).toVar(), slow = float(1).div(max(abs(dd), 1e-6)).toVar(), cell = floor(from.div(E)).toVar(); return { into, outOf, from, dd, goes, slow, cell, next: cell.add(goes.mul(0.5).add(0.5)).mul(E).sub(from).mul(goes).mul(slow).toVar(), entry: float(0).toVar() }; })() : null;
    Loop({ start: int(1), end: int(n), type: 'int', condition: '<=' }, ({ i }) => {
      const k0 = part(i.sub(1)).toVar(), k1 = part(i).toVar(), p1 = mix(a0, b0, k1).toVar(), b = inGlass(p1, Tb).toVar(); if (made) dl.assign(L.mul(k1.sub(k0)));
      // (the far end told so that the turn goes on evenly from the near one: glass that has been wound may turn by more than once on the way)
      const far = b.toVar(); far.x.addAssign(shape.seam(mix(a0, b0, k0), p1)); const mid = mix(a, far, 0.5).toVar();
      // (across a wall the heat runs in a hump: hottest in the middle, which shows as Simpson's rule sees it)
      const own = made ? Ta.add(Tb).add(shape.celsius(mix(a0, b0, k0.add(k1).mul(0.5))).mul(4)).div(6).toVar() : null, from_ = made && canes ? Ta.toVar() : null; if (made) Ta.assign(Tb);
      const T = (heat ? float(heat({ s: mid.y, w: mid.z, thickness: mid.w, turn: mid.x, point: p1, celsius: own })) : own).toVar();
      const iron = typeof dense === 'function' ? U.dense.mul(dense({ s: mid.y, w: mid.z, thickness: mid.w, turn: mid.x, point: p1 })).toVar() : U.dense;
      const dw = b.z.sub(a.z).toVar(), idw = float(1).div(select(abs(dw).lessThan(1e-5), float(1e-5), dw)).toVar();
      // the clear glass itself. (Where there is white in it, only so much of it lies before that: `first`, in shares of the piece; the rest hides behind it. All of it laid before, as it was, a cane in a heavy hot wall wore the glow of the glass behind it)
      const lets = optics.pass(body, dl.mul(iron), T).toVar(), shines = vec3(0).toVar(); If(U.hot.greaterThan(0), () => { shines.assign(optics.glow(body, dl.mul(iron), T)); });
      const clearGlass = by => { if (by === null) { col.addAssign(thr.mul(shines)); thr.mulAssign(lets); return; } const k = exp(log(max(lets, 1e-9)).mul(by)).toVar(); col.addAssign(thr.mul(shines).mul(k.oneMinus()).div(max(lets.oneMinus(), 1e-7))); thr.mulAssign(k); };
      if (!canes && !veil) clearGlass(null);
      // each coat's stretch of this piece, as shares of it
      const spans = coats.map((c, j) => { const x = U.coats[j].from.sub(a.z).mul(idw), y = U.coats[j].to.sub(a.z).mul(idw); return vec2(clamp(min(x, y), 0, 1), clamp(max(x, y), 0, 1)).toVar(); });
      // (a coat is thin beside the piece of the way that crosses it: where it lies and how hot it is are asked at its own middle, in glass being made looked up there)
      const more = coats.map(() => float(1).toVar()), other_ = coats.map(c => (c.other ? float(0).toVar() : null)), heatOf = coats.map(() => (made || temperature ? T.toVar() : T));
      coats.forEach((c, j) => { if (c.vary || made || temperature) If(spans[j].y.greaterThan(spans[j].x), () => {
        const layer = () => {
          const x = spans[j].x.add(spans[j].y).mul(0.5).toVar(), k = mix(k0, k1, x).toVar(), q = mix(a0, b0, k).toVar(), tight = made ? float(0).toVar() : float(0), own = made ? float(0).toVar() : null, g = (made ? inGlass(q, own, tight) : mix(a, far, x)).toVar(); if (made || temperature) heatOf[j].assign(heat ? float(heat({ s: g.y, w: g.z, thickness: g.w, turn: g.x, point: q, celsius: own })) : own);
          if (c.vary) { const [much, second] = saysOf(c, { turn: g.x, s: g.y, blur: covers(wideAt(k), q, tight, dw.mul(g.w).div(dl), true), sweep: U.sweep }); more[j].assign(much); if (second) other_[j].assign(second); }   // (blur: what one sample covers of it, in radians round the axis)
        };
        if (!c.under) { layer(); return; }
        // solid pieces: how much of this stretch lies in one, and where the middle of that is. The way runs straight between its two ends, in the glass's own coordinates too (it is a few millimetres long); at PLACES along it one looks
        // whether the piece there reaches deeper than the way does, and where that changes from one place to the next, one looks closer: a piece has sides, and a way that comes in beside it goes some of it in clear glass
        If(U.raised.greaterThan(0), () => {
          const PLACES = 4, CLOSER = 2, k2 = mix(k0, k1, spans[j].x).toVar(), k3 = mix(k0, k1, spans[j].y).toVar(), qa = mix(a0, b0, k2).toVar(), qb = mix(a0, b0, k3).toVar(), ca = float(0).toVar(), cb = float(0).toVar(), ga = inGlass(qa, ca).toVar(), gb = inGlass(qb, cb).toVar(); gb.x.addAssign(shape.seam(qa, qb));
          const there = wideAt(k2.add(k3).mul(0.5)).toVar(), blur = there.mul(2).div(max(length(qa.xz), 1e-4)).toVar(), on = U.raised.mul(shape.seen(there)).toVar(), deeper = x => { const g = mix(ga, gb, x).toVar(); return c.under({ turn: g.x, s: g.y, blur, on }).sub(g.z).sub(3e-4); };   // (the last: on clear glass both are nought, and that is not in a piece)
          const share = float(0).toVar(), middle = float(0).toVar(), was = deeper(float(0)).toVar();
          Loop({ start: int(1), end: int(PLACES), type: 'int', condition: '<=', name: 'look' }, ({ look }) => {
            const to = float(look).div(PLACES).toVar(), from = to.sub(1 / PLACES).toVar(), now = deeper(to).toVar(), started = was.greaterThan(0).toVar(), ends = now.greaterThan(0).toVar();
            If(started.notEqual(ends), () => {
              const lo = from.toVar(), hi = to.toVar(), low = was.toVar(), high = now.toVar();
              Loop({ start: int(0), end: int(CLOSER), type: 'int', condition: '<', name: 'closer' }, () => { const m = lo.add(hi).mul(0.5).toVar(), v = deeper(m).toVar(); If(v.greaterThan(0).equal(started), () => { lo.assign(m); low.assign(v); }).Else(() => { hi.assign(m); high.assign(v); }); });
              const cross_ = lo.add(hi.sub(lo).mul(low.div(low.sub(high)))).toVar(); If(started, () => { to.assign(cross_); }).Else(() => { from.assign(cross_); });
            });
            If(started.or(ends), () => { const part = to.sub(from).toVar(); share.addAssign(part); middle.addAssign(part.mul(to.add(from)).mul(0.5)); }); was.assign(now);
          });
          more[j].assign(share); middle.divAssign(max(share, 1e-4)); const g = mix(ga, gb, middle).toVar(), own = mix(ca, cb, middle).toVar(); if (c.other) other_[j].assign(c.other({ turn: g.x, s: g.y, blur }));
          heatOf[j].assign(heat ? float(heat({ s: g.y, w: g.z, thickness: g.w, turn: g.x, point: mix(qa, qb, middle), celsius: own })) : own);
        }).Else(layer);
      }); });
      // (from, to: only what lies between these shares of the piece; by: how much of the light goes through it, where the rest has something white in its place)
      const coat = (j, from = float(0), to = float(1), by = null) => { const l = min(spans[j].y, to).sub(max(spans[j].x, from)).mul(dl).mul(U.coats[j].strength).mul(more[j]).toVar(); If(l.greaterThan(0), () => {
        If(U.hot.greaterThan(0), () => { const own = glowOf(coats[j], l, heatOf[j], other_[j]); col.addAssign(thr.mul(by ? own.mul(by) : own)); }); const k = passOf(coats[j], l, heatOf[j], other_[j]); thr.mulAssign(by ? mix(vec3(1), k, by) : k); }); };
      // (in light that has come down to less than a tenth they are left out: what the skin mirrors back into the glass shows them so faintly that nobody can tell)
      if (seeds) If(U.seeded.greaterThan(0).and(top(thr).greaterThan(0.1)), () => {
        // bubbles, at most one to a cube of `every`, anywhere in it, in a lattice that turns with the glass; the ray passes each at some distance from its middle. Within,
        // light goes nearly straight; near the edge it is thrown aside, so a bubble is a small dark ring with a bright rim
        // (the cubes are numbered in whole numbers, all of them above nought. As a sum of fractions, which three's hash turns to a whole number that has no sign, every cube below the origin had the number 0: their bubbles all sat in the same corner, and stood in straight rows)
        const E = seeds.every, room = Math.min(seeds.size[1] * 1.4 / E, 0.4), { into, outOf, from, dd, goes, slow, cell, next, entry } = walk, hazy = wideAt(k1).mul(0.7).toVar(), begins = k0.mul(L), stop = k1.mul(L).toVar();
        // (a bubble's skin, met more aslant than 41 degrees, throws back all light: a round mirror R wide. Of a small light it shows a point, where its skin stands halfway between the way to the eye and that to the light: x_, square across the ray, in its radii. So small a mirror sends E R^2 / 4 every way, of the light E
        // that falls on it: laid out over as much as one look can tell, and not much less than an eighth of it. GLINTS: how many times white it is drawn at the most; chosen. A known limit: the bend of the light where it comes in through the skin is left out, so the point may stand a little aside of its place)
        const GLINTS = 5, glints = ({ v, ray, past, x, soft, R }) => If(x.lessThan(1.3).and(past.greaterThan(0)).and(past.lessThan(L)), () => seeds.sparks.forEach(l => {
          const point = modelWorldMatrix.mul(vec4(a0.add(dir.mul(past)), 1)).xyz.toVar(), to = (l.at ? vec3(...l.at).sub(point) : vec3(l.way)).toVar(), falls = vec3(l.radiance({ point })).mul(l.at ? float(Math.PI * l.r * l.r).div(dot(to, to)) : Math.PI * l.half * l.half).toVar();
          If(max(falls.x, max(falls.y, falls.z)).greaterThan(0), () => {
            const n = normalize(into(normalize(modelWorldMatrixInverse.mul(vec4(to, 0)).xyz)).sub(dd)).toVar(), x_ = n.sub(dd.mul(dot(n, dd))).toVar(), far_ = ray.mul(past).sub(v).div(R).sub(x_).toVar(), wide_ = soft.mul(soft).mul(0.5).add(0.012).toVar();
            const seen = falls.mul(exp(dot(far_, far_).div(wide_).negate())).div(wide_.mul(4 * Math.PI)).mul(smoothstep(0.60, 0.70, length(x_)).mul(0.95).add(0.05)).toVar(); col.addAssign(thr.mul(seen).mul(min(U.bright.mul(GLINTS).div(max(max(seen.x, max(seen.y, seen.z)), 1e-6)), 1)));
          });
        }));
        // (each is asked once, in the piece of the way that it begins in, wherever in it the bubble is)
        Loop({ start: int(0), end: int(CUBES), type: 'int', condition: '<', name: 'cube' }, () => {
          If(entry.greaterThanEqual(stop), () => { Break(); });
          const at = uvec3(cell.add(512)).toVar(), id = at.x.add(at.y.shiftLeft(uint(10))).add(at.z.shiftLeft(uint(20))).toVar();
          const off = placeOf(id.add(uint(2 ** 30))).sub(0.5).mul((1 - 2 * room) * E).toVar(), c = cell.add(0.5).mul(E).add(off).toVar(), v = c.sub(from).toVar(), swell = seeds.swell ? float(seeds.swell(c)).toVar() : float(1), most = swell.mul(seeds.size[1] * 1.04).add(hazy).toVar();
          // how far from the ray it can be and still be seen, drawn out along `way` or not: few are nearer, and of the rest no more is asked. (That far square across both of them; or, round, square across the ray)
          const way = seeds.drawn ? vec3(c.z.negate(), length(c.xz).mul(seeds.rise ?? 0), c.x).toVar() : null, across = cross(dd, way ?? v).toVar();
          If(way ? dot(v, across).pow2().lessThan(most.mul(most).mul(dot(across, across))) : dot(across, across).lessThan(most.mul(most)), () => {
            if (way) way.assign(normalize(way)); const near = dot(v, dd), g = mix(a, far, clamp(near.sub(begins).div(dl), 0, 1)).toVar(), how = { s: g.y, w: g.z, thickness: g.w, turn: g.x }, share = float(seeds.share ? seeds.share(how) : 1).toVar(), lot = hash(id).toVar();   // (how: what the glass is like where the ray is nearest to it)
            If(lot.lessThan(share), () => {
              // (size: from the smallest to the largest, 0 to 1. The larger, the longer drawn: their skin's tension keeps the smallest round; and none longer than its cube is, the way it lies. Where the share changes, the smallest are the first to go)
              const size = float(1).sub(lot.div(share)).toVar(), sits = shape.room(outOf(c)), R = min(mix(seeds.size[0], seeds.size[1], pow(size, 4)).mul(swell), sits.mul(0.9)).max(1e-6).toVar(), ray = dd.toVar();   // (sits: how deep in the glass its middle lies, m, the end of the wall counted too. None is larger than there is room for up to the nearest skin: drawn all the same, it was cut off there, straight as with a knife)
              // (free: from where to where in its cube the middle of a round one may be, along `way`, m: so far each end of a long one may reach. It is moved along it until both ends lie within. Only as long as the cube is wide, whichever way it lay, one or two in a hundred stood out of theirs with an end, square across it, and that was not seen)
              const long = way ? (() => { const on = select(abs(way).lessThan(1e-4), vec3(1e-4), way).toVar(), in_ = max(float(E / 2).sub(R), 0), p = in_.negate().sub(off).div(on).toVar(), q = in_.sub(off).div(on).toVar(), lo = max(max(min(p.x, q.x), min(p.y, q.y)), min(p.z, q.z)).min(0).toVar(), hi = min(min(max(p.x, q.x), max(p.y, q.y)), max(p.z, q.z)).max(0).toVar(), half = hi.sub(lo).mul(0.5).toVar();
                const times = max(min(mix(1, float(seeds.drawn(how)), size), pow(half.div(R).add(0.9), 1.5)), 1).toVar(), less = float(1).sub(float(1).div(times)); R.divAssign(pow(times, 1 / 3)); const rest = max(half.sub(R.mul(times).sub(R)), 0).toVar(), mid = lo.add(hi).mul(0.5);   // (drawn out, it holds as much air as before)
                // (what is drawn out is round again when it is measured along its length in so much longer a measure)
                v.addAssign(way.mul(clamp(0, mid.sub(rest), mid.add(rest)))); v.subAssign(way.mul(dot(v, way).mul(less))); ray.subAssign(way.mul(dot(ray, way).mul(less))); return times; })() : null;
              const past = dot(v, ray).div(dot(ray, ray)).toVar(), x = length(v.sub(ray.mul(past))).div(R).toVar(), soft = wideAt(clamp(past.div(L), 0, 1)).mul(0.7).div(R).add(0.04).toVar();
              const ring = smoothstep(float(0.55).sub(soft), 0.8, x).mul(smoothstep(float(1).add(soft), float(1).sub(soft.mul(0.5)), x)).div(soft.mul(soft).mul(0.35).add(1)).toVar();
              If(ring.greaterThan(0.004).and(past.greaterThan(0)).and(past.lessThan(L)), () => { const lost = ring.mul(0.75); col.addAssign(thr.mul(ring).mul(U.hot.greaterThan(0).select(optics.glow(body, 0.02, T.add(seeds.shine ? seeds.shine(how) : 15)), vec3(0)))); thr.mulAssign(float(1).sub(lost)); });
              if (seeds.sparks) glints({ v, ray, past, x, soft, R });
            });
          });
          entry.assign(min(next.x, min(next.y, next.z))); const side = select(next.x.lessThanEqual(entry), vec3(1, 0, 0), select(next.y.lessThanEqual(entry), vec3(0, 1, 0), vec3(0, 0, 1))).toVar(); cell.addAssign(goes.mul(side)); next.addAssign(slow.mul(E).mul(side));
        });
      });
      // the coats and what is white in them, in the order the light meets them
      const colours = () => {
        if (!canes && !veil) { coats.forEach((_, j) => coat(j)); return; }
        // what each coat lets through on the whole of its stretch here, and what it gives out
        const crossed = coats.map((c, j) => { const l = spans[j].y.sub(spans[j].x).mul(dl).mul(U.coats[j].strength).mul(more[j]).toVar(), k = vec3(1).toVar(), e = vec3(0).toVar(); If(l.greaterThan(0), () => { k.assign(passOf(c, l, heatOf[j], other_[j])); If(U.hot.greaterThan(0), () => { e.assign(glowOf(c, l, heatOf[j], other_[j])); }); }); return { k, e }; });
        // The white of this piece. A look may meet several rods in it: each adds its share, and the nearer hides the farther. (Of them all only the one in front was drawn, as it was: where one fine rod took over from the next, a hard thin line ran between two soft ones)
        // cover: how much of the look they cover here; stopped: how much of its light they stop; front: where the foremost begins. seen, goes: the sums of what the shares are counted by: what is seen of each; and the light that goes on from here through it, or to where more of it lies
        // how: how far from its middle it is met (0..1), from where to where across it, half its width; what: how thick it is, how deep it lies, `lens`, and where it begins, in shares of the piece; dense_: how much of its white there is, where it is wider or narrower than elsewhere
        // and for each coat: how much of what is seen has nothing of it in front, how much of it is in front on the whole; and how much of it that light crosses that goes on. (A rod takes the room of a coat it lies in: some of the coat lies before it, some after, and none where it is. A known limit: of two milky rods one behind the other in one piece of the way each counts what of the coat lies outside itself, also where the other is: in 8 mm of wall with a coat from skin to skin 0.18 of the light comes through them for 0.34. In two pieces it is right, but where the one ends in that piece in which the other begins: there too much comes through)
        const cover = float(0).toVar(), stopped = float(0).toVar(), front = float(1e6).toVar(), seen = float(0).toVar(), goes = float(0).toVar(), how = vec4(0).toVar(), what = vec4(0).toVar(), dense_ = canes?.rods.some(r => r.thins) ? float(0).toVar() : null, before_ = coats.map(() => vec3(0).toVar());
        const room = spans.map(s => float(1).div(max(s.y.sub(s.x), 1e-5)).toVar()), upTo = (j, k) => (bent ? k.add(bent) : k).sub(spans[j].x).mul(room[j]);   // (how much of a coat's stretch lies before a place on the piece: from 0 to 1 within it. bent: see below)
        let bent = null;
        const milk = canes?.keeps || gathers ? U.whiteness.toVar() : U.whiteness, theirs = canes ? float(T).toVar() : T;   // (how white the canes are here: as hot as they are; and how hot that is)
        const sets = k0.negate().div(k1.sub(k0)).toVar(), ends_ = k0.oneMinus().div(k1.sub(k0)).toVar();   // (where the whole way begins and ends, in shares of this piece)
        const had = float(0).toVar(), has = float(1).toVar(), again = float(0).toVar(), beside = float(0).toVar(), crowd = canes ? float(0).toVar() : null, sunk = canes ? coats.map(() => float(0).toVar()) : null;   // (of canes: how much of the pixel they had covered before, and have now; how much light came through one, thin or milky, and meets another now; and how much of the pixel goes by beside those that this piece meets, be it only the first of them)
        if (veil) {
          const x = float(veil.from).sub(a.z).mul(idw), y = float(veil.to).sub(a.z).mul(idw), x0 = clamp(min(x, y), 0, 1).toVar(), y0 = clamp(max(x, y), 0, 1).toVar();
          If(y0.greaterThan(x0), () => {
            cover.assign(1); stopped.assign(float(1).sub(exp(y0.sub(x0).mul(dl).mul(U.veil).mul(-2)))); seen.assign(1); goes.assign(1); how.assign(vec4(0, 0, 0, 1e3)); what.assign(vec4(veil.to - veil.from, (veil.from + veil.to) / 2, 0, x0));
            coats.forEach((_, j) => { const c = clamp(upTo(j, x0), 0, 1).toVar(); before_[j].assign(vec3(0, c, c.add(clamp(upTo(j, y0), 0, 1).oneMinus()))); });
          });
        }
        if (canes) {
          // (Where they lie shallower than they are told, all that follows is told in depths of their own, so many times as fine, w by `flat_`: za, zb, dz and idz are this piece's a.z, b.z, dw and idw in those, from_z and till_z the whole way's first_ and last__. It is one number for all of the way, as it is at the skin nearest to them,
          // or for each half of one that goes in and comes out by the same skin: told by the place that each piece has come to, the pieces would not add up to it)
          const flat_ = flats && select(abs(last__.sub(first_)).greaterThan(0.05), select(last__.greaterThan(first_), flats[0], flats[1]), select(k0.add(k1).lessThan(1), flats[0], flats[1])).toVar(), fine_ = w => (flat_ ? w.div(flat_).toVar() : w), za = fine_(a.z), zb = fine_(b.z), dz = fine_(dw), idz = flat_ ? idw.mul(flat_).toVar() : idw, from_z = fine_(first_), till_z = fine_(last__), thickOf = r => (flat_ ? flat_.mul(r.thick) : r.thick), deepOf = r => (flat_ ? flat_.mul(r.depth) : r.depth);
          const CELLS = 5;   // (how many repeats one piece of the way is looked for in: at that depth it passes few. A known limit: of canes so fine, in so heavy a wall, that a piece passes more than five repeats where they lie, those beyond are not met in it, and milky ones let the more light by the fewer the pieces: of 720
                             // in 40 mm, seen aslant, 0.21 in four pieces and 0.03 in twenty, where it is 0.024. Where canes so close are milky, they are taken as one layer: `crowd`)
          const N = canes.count, tw = s => canes.twist(s).mul(U.twist), there_ = canes.rods.reduce(([p, q], r) => [Math.min(p, Math.max(r.depth - r.thick / 2, 0)), Math.max(q, Math.min(r.depth + r.thick / 2, 1))], [1, 0]), theirs_ = () => { const [x, y] = there_.map(w => clamp(float(w).sub(za).mul(idz), 0, 1).toVar()); return x.add(y).mul(0.5).toVar(); };   // (there_: from how deep to how deep there is any of them in the glass; theirs_: the middle of what this piece has of that)
          const u0 = a.x.sub(tw(a.y)).mul(N / TAU).toVar(), du = far.x.sub(tw(b.y)).mul(N / TAU).sub(u0).toVar(), w0 = float(za).toVar(), at_ = mid.y.toVar(), bends = made ? float(0).toVar() : null;
          // the stretch of it that is as deep as they lie (and half as much again): only there are they looked for
          const top = float(Math.min(...canes.rods.map(r => r.depth - r.thick))).sub(za).mul(idz), low_ = float(Math.max(...canes.rods.map(r => r.depth + r.thick))).sub(za).mul(idz), k2 = clamp(min(top, low_), 0, 1).toVar(), k3 = clamp(max(top, low_), 0, 1).toVar();
          If(k3.greaterThan(k2), () => {
          // (glass being made is not wound evenly through its thickness: how far, and how fast on, is read where they lie, and followed from there)
          if (made) {
            const x = k2.add(k3).mul(0.5).clamp(0.02, 0.98).toVar(), p = mix(a0, b0, mix(k0, k1, x)).toVar(), warm = float(0).toVar(), g = inGlass(p, warm, wound).toVar(); deep_.assign(g.w);
            // (how hot they are: at the middle of what there is of them here, by the curve through the heats at both ends of this piece and at that place)
            const z = theirs_(), hot_ = from_.mul(z.sub(x).mul(z.sub(1))).div(x).add(warm.mul(z.mul(z.sub(1))).div(x.mul(x.sub(1)))).add(Tb.mul(z.mul(z.sub(x))).div(x.oneMinus())).toVar(); theirs.assign(heat ? heat({ s: g.y, w: a.z.add(dw.mul(z)), thickness: g.w, turn: g.x, point: p, celsius: hot_ }) : hot_);
            const um = g.x.add(shape.seam(mix(a0, b0, k0), p)).mul(N / TAU).toVar(), y = x.oneMinus(); bends.assign(u0.add(du).sub(um).div(y).sub(um.sub(u0).div(x))); du.assign(um.sub(u0).mul(y.div(x)).add(u0.add(du).sub(um).mul(x.div(y)))); u0.assign(um.sub(du.mul(x))); w0.assign((flat_ ? g.z.div(flat_) : g.z).sub(dz.mul(x))); at_.assign(g.y);
            // (The depth of the canes is read where they lie, and the coat's was told by the straight line between the ends of the piece. On a long one that bends, through the closed end of a bowl into the glass of the rod that holds it, blue came before the white that it lies behind. So it lies on the canes' line too: bent: by how much of the piece that is farther on)
            // (That is only told where the piece goes some way into the wall: one that runs along it is all at one depth, and the share of it that lies between two depths near by is any number at all. Not held back, it put blue where there was none left to see it by, and single places of the picture came out magenta. From 2 to 6 hundredths of the wall: chosen)
            bent = clamp(w0.sub(za).mul(idz), -1, 1).mul(smoothstep(0.02, 0.06, abs(dw))).toVar();
          } else if (heat) { const x = theirs_(), g = mix(a, far, x).toVar(); theirs.assign(heat({ s: g.y, w: g.z, thickness: g.w, turn: g.x, point: mix(a0, b0, mix(k0, k1, x)), celsius: null })); }
          // what one pixel covers, in repeats, square across the rods however they wind: rods finer than that melt into their average
          // instead of flickering
          const met = mix(k0, k1, k2.add(k3).mul(0.5)).toVar(), wind = made ? wound : tw(a.y.add(5e-4)).sub(tw(a.y.sub(5e-4))).mul(1e3), down = dw.greaterThan(0);
          const dips = dw.mul(made ? deep_ : a.w).div(dl).toVar(), still = covers(max(wideAt(met).add(U.edge.sub(1).mul(fine)), 0), mix(a0, b0, met), wind, dips, false, clamp(abs(dot(dir, outer)), 0, 1).pow2().toVar()).mul(N / TAU).toVar(), swept = U.sweep.mul(N / TAU).toVar(), blur = still.add(swept).toVar(), meets = float(0).toVar(), ending = float(0).toVar();   // (a ray's half width, and by how much more of a pixel an edge is to be softened. meets: how much of the pixel those cover that this piece meets, be it with a part of their depth)
          // whether the whole way begins and ends at a skin, or within the wall: at a lip, or where something stands in the glass
          const atSkin = w => abs(w.sub(0.5)).greaterThan(0.47), comes = atSkin(first_).toVar(), leaves = atSkin(last__).toVar();
          // how much of a rod, from w = top to w = low, lies in this piece of the way, of all that the way meets of it between p and q (in shares of the piece, on past its ends, but not out of the glass: a cane may reach past the skin, or the wall end within
          // one, and what is not there is in no piece); and where it only passes the rod by: whether it comes nearest in this piece. (A look is broad, and may still see a cane beside the place where its own middle has gone out by the skin: that cane is in the last piece, or in the first, where it has come in)
          // (Told by how deep in the wall each piece begins and ends, where the way goes from the one end of its depths to the other. By this piece's own slope, as elsewhere, the shares of a cane in several pieces do not make up a whole one where the glass was stretched more at one depth than at another)
          const steady = select(down, first_.lessThanEqual(a.z.add(1e-4)).and(last__.greaterThanEqual(b.z.sub(1e-4))), first_.greaterThanEqual(a.z.sub(1e-4)).and(last__.lessThanEqual(b.z.add(1e-4)))).and(abs(last__.sub(first_)).greaterThan(0.05)).toVar(), opens = i.equal(int(1)).and(comes).toVar(), closes = i.equal(int(n)).and(leaves).toVar(), leaving = float(0).toVar();   // (told here: `i` is another loop's inside the next one)
          const shareOf = (top, low, p, q) => {
            const share = vec3(0).toVar(); If(steady, () => {
              const z0 = w0.add(dz.mul(p)).toVar(), z1 = w0.add(dz.mul(q)).toVar(), from = max(min(z0, z1), top).toVar(), till = min(max(z0, z1), low).toVar(), near_ = clamp(from.add(till).mul(0.5), min(z0, z1), max(z0, z1)).toVar(), on = min(till, max(from_z, till_z)).sub(max(from, min(from_z, till_z))).toVar(), over = (v, w) => select(down, v.greaterThanEqual(w), v.lessThanEqual(w));
              const past = select(closes.and(over(near_, till_z)).or(opens.and(over(from_z, near_))), float(1), float(0)), rest = max(select(down, min(till, till_z).sub(max(from, zb)), min(till, zb).sub(max(from, till_z))), 0).toVar();
              share.assign(select(till.sub(from).greaterThan(1e-5).and(on.greaterThan(1e-5)), vec3(max(min(till, max(za, zb)).sub(max(from, min(za, zb))), 0).div(max(on, 1e-5)), rest.lessThan(1e-5).select(float(1), float(0)), rest.div(max(on, 1e-5))), vec3(vec2(select(till.sub(from).lessThanEqual(1e-5).and(near_.greaterThanEqual(min(za, zb))).and(near_.lessThan(max(za, zb))), float(1), past)), 0)));
              // (by this piece's slope it ended just before it, and the piece before took it for longer than that: so this one has the end of it)
              If(owed.greaterThan(1e-3).and(share.x.lessThanEqual(0)).and(on.greaterThan(1e-5)), () => { const late = select(down, za.sub(min(till, till_z)), max(from, till_z).sub(za)).toVar(); If(late.greaterThan(-1e-5).and(late.lessThan((low - top) / 4)), () => { share.assign(vec3(1e-3, 1, 0)); }); });
            }).Else(() => {
              const s1 = float(top).sub(w0).mul(idz).toVar(), s2 = float(low).sub(w0).mul(idz).toVar(), from = max(min(s1, s2), p).toVar(), till = min(max(s1, s2), q).toVar(), near_ = clamp(from.add(till).mul(0.5), min(p, q), max(p, q)).toVar(), on = min(till, ends_).sub(max(from, sets)).toVar();
              const past = select(near_.greaterThanEqual(ends_).and(ends_.lessThan(1.001)).and(leaves).or(near_.lessThanEqual(sets).and(sets.greaterThan(-0.001)).and(comes)), float(1), float(0));
              share.assign(select(till.sub(from).greaterThan(1e-4).and(on.greaterThan(1e-4)), vec3(clamp(till, 0, 1).sub(clamp(from, 0, 1)).div(max(on, 1e-4)), select(min(till, ends_).lessThanEqual(1.0001), float(1), float(0)), 0), vec3(vec2(select(till.sub(from).lessThanEqual(1e-4).and(near_.greaterThanEqual(0)).and(near_.lessThan(1)), float(1), past)), 0)));
            }); return share;
          };
          // the repeats whose rods can reach this stretch: a broad rod lies on both sides of its own repeat's start
          const grown = gathers ? gathers(at_) : null, filled = fuller(grown), wing = r => reachOf(r, grown);
          const most_ = draws.span && grown ? draws.span.z.mul(grown.times.sub(1)).add(canes.rods.map(r => pressed(r, grown)).reduce((p, q) => max(p, q))).toVar() : null, low = draws.span ? (grown ? draws.span.x.sub(most_).toVar() : draws.span.x) : grown ? canes.rods.map(r => float(r.at).sub(wing(r))).reduce((p, q) => min(p, q)).toVar() : Math.min(...canes.rods.map(r => r.at - wing(r))), high = draws.span ? (grown ? draws.span.y.add(most_).toVar() : draws.span.y) : grown ? canes.rods.map(r => wing(r).add(r.at)).reduce((p, q) => max(p, q)).toVar() : Math.max(...canes.rods.map(r => r.at + wing(r)));
          const ragged = canes.ragged ?? 0, stop = U.ends.y.add(ragged / 2), within = canes.ends ? sqrt(smoothstep(U.ends.x, U.ends.x.add(0.004), at_).mul(smoothstep(stop, stop.sub(0.004), at_))).toVar() : null;
          if (canes.keeps) If(within ? within.greaterThan(0.02) : bool(true), () => { milk.mulAssign(clamp(canes.keeps(theirs), 0, 1)); });   // (none is there: none is asked for)
          // Where canes lie so close that light leaving the side of one is caught by the next, it does not tell them apart: they are one even milky layer, as deep as they are, which takes the room of some of the coat. crowd: how far that is so, 0 to 1, by how many free lengths, 1 / S, lie between one repeat and the next
          // (as light paths counted one by one have it, test/unit/glass.test.js: up to three it makes no difference how far apart they are, and from some thirty on each is by itself)
          { const r = length(mix(a0, b0, met).xz).toVar(), apart = r.mul(TAU / N).div(sqrt(wind.mul(r).pow2().add(1))).mul(milk).div(CROWDED); crowd.assign(float(1).div(apart.mul(apart).add(1))); If(crowd.lessThan(0.02), () => { crowd.assign(0); }); }
          if (grown) milk.mulAssign(deeperAt(U.gathered, grown));   // (only now: that so much more of it lies there, one behind the other, does not set them farther apart. Counted: rods of 1 mm, side by side, 5 mm deep in white of 7,000 /m, send back 0.72 and let 0.16 by; told here as so much milkier ones, half as deep, they were 0.08 too dark and let 0.09 too much by)
          const near = u0.add(du.mul(k2)).toVar(), last_ = u0.add(du.mul(k3)).toVar(), reaches = still.div(clamp(abs(dips), 0.25, 1)).add(swept).mul(0.5).toVar(), lo = ceil(min(near, last_).sub(high).sub(reaches)).toVar(), hi = floor(max(near, last_).sub(low).add(reaches)).toVar(), on = select(du.lessThan(0), float(-1), float(1)).toVar(), centre = near.add(last_).mul(0.5).toVar(), sees_ = abs(last_.sub(near)).mul(0.5).add(reaches).toVar();   // (reaches: how far aside of its middle a look sees, along the skin. on: which way they come: the nearest are asked first. centre, sees_: the stretch that is looked at, its middle and half its length)
          // (all of them, where a pixel, or three, take in a whole repeat: what is that fine can't be drawn line by line. No sooner: drawn four times as fine and evened out, they are still told apart there, by 0.14 and 0.23 of their light where, melted from 0.10 to 0.45 on, 0.10 and
          // 0.17 was left. And no later: with one sample a pixel some of them then break into bright specks. A way that runs aslant meets more of a rod than its width: its shadow, that way)
          // (a rod may reach out of the glass: then the skin cuts it, and only what lies within is there. widest: how far from its middle, square across a way, what lies of it between two depths reaches, to the side that looks `q` of its height deeper; for a way that goes along e
          // that is -widest(e.x) to widest(-e.x), and -1 to 1 for a whole one. left: how much of it is left)
          const cutOff = r => skinsOf(r)[0] > -1 || skinsOf(r)[1] < 1, level = q => sqrt(max(float(1).sub(q.mul(q)), 0)), widest = (q, from, to, flat = level(q)) => { const c = clamp(q, from, to).toVar(); return flat.mul(level(c)).add(q.mul(c)); }, left = r => { const [a, b] = skinsOf(r).map(z => z * Math.sqrt(1 - z * z) + Math.asin(z)); return (b - a) / Math.PI; };
          // (allOf: how far from its middle a rod is met on the whole, and from where to where, by a look that takes in all of it: its left side told as its right side's mirror image)
          const allOf = (t0, t1) => { const p = select(t0.add(t1).lessThan(0), vec2(t1.negate(), t0.negate()), vec2(t0, t1)).toVar(); return vec3(min(p.y.mul(p.y).sub(p.x.mul(abs(p.x))).div(max(p.y.sub(p.x), 1e-6)).mul(0.55), 0.98), p).toVar(); };
          // How far across them a way goes, for how much deeper it gets, is counted from where it came among them (or last turned back): across_: how far it is now, the least and the most it was on the way, and how much deeper. By each piece's own slope, as it was, the pieces did not add up to one way where the glass was wound tight and unevenly:
          // where a piece ran along between them it met next to none, though the ones before had crossed many, and a bright hair of a line, jagged by the recording's own cells, stood in what is even
          const ran = () => across_.z.sub(across_.y).div(max(abs(across_.w), 1e-6));
          If(across_.w.mul(dw).lessThan(0), () => { across_.assign(vec4(0)); }); const slant0 = ran().toVar(), begins_ = across_.w.equal(0).toVar(); { const k = k3.sub(k2), x = across_.x.add(du.mul(k)).toVar(), m = bends ? across_.x.add(du.mul(k).mul(0.5)).sub(bends.mul(k).mul(k).mul(0.25)).toVar() : x; across_.assign(vec4(x, min(across_.y, min(x, m)), max(across_.z, max(x, m)), across_.w.add(dz.mul(k)))); } const slant1 = ran().toVar(); If(begins_, () => { slant0.assign(slant1); });
          const broads = grown ? kinds.map(r => grown.times.mul(r.width).add(pressed(r, grown, r.short).mul(2)).toVar()) : kinds.map(r => r.width);
          const standing = slant => kinds.map((r, k) => { const wide = sqrt(slant.mul(r.thick).pow(2).add(grown ? broads[k].mul(broads[k]) : r.width ** 2)).toVar(); return { wide, x: slant.mul(r.thick).div(wide).toVar(), flat: float(broads[k]).div(wide).toVar(), there: r.many }; }), stands0 = standing(slant0), stands = standing(slant1);
          // (passes: how many repeats go by on this piece of the way because the rods are wound, and not because the way itself goes round the axis, close beside it)
          const passes = last_.sub(near).toVar(); If(abs(passes).greaterThan(3), () => { const at_k = k => mix(a0, b0, mix(k0, k1, k)); passes.subAssign(shape.about(at_k(k2), at_k(k3)).mul(N / TAU)); });
          const broad = kinds.reduce((q, r, i) => { const { wide, x, there } = stands[i]; return q.add(wide.mul(cutOff(r) ? widest(x, ...skinsOf(r)).add(widest(x.negate(), ...skinsOf(r))).mul(0.5) : 1).mul(there)); }, float(0)).toVar(), covered = min(broad, 1).toVar(),
            // (canes too fine for a pixel are seen as their mean: going over to that from two fifths of a repeat a pixel on, and all of it at nine tenths. Later than that, from a half on, those on both sides of a solid ball no longer let as much light through on the whole as they do close to)
            melt = smoothstep(0.40, 0.90, still).max(smoothstep(0.6, 1.0, swept)).max(smoothstep(3, 5, abs(last_.sub(near))).mul(smoothstep(0.15, 0.4, crowd))).max(smoothstep(3, 5, abs(passes)).mul(smoothstep(1, 1.5, broad))).toVar();   // (the last two: more of them in this one piece of the way than are looked for. Crowded, a look that crosses so many thin ones sees little of each. And wound so tight that they stand one behind the other without a gap, that way, it meets white, whichever it is:
            // looked for one by one, those that such a piece comes to first were still outside the rods' own depth, and it met none)
          // (and where that is all there is to see, none is looked for)
          If(melt.lessThan(1), () => { Loop({ start: int(0), end: int(CELLS), type: 'int', condition: '<' }, ({ i: jj }) => {
            const cell = select(du.lessThan(0), hi, lo).add(on.mul(float(jj))).toVar(), done = cell.greaterThan(hi).or(cell.lessThan(lo));
            If(within ? done.or(within.lessThan(0.02)) : done, () => { Break(); });
            const id = cell.sub(floor(cell.div(N)).mul(N)).toVar();
            canes.rods.forEach((rod, ri) => { const by = draws.near ? draws.near(rod, ri, id, grown) : { at: rod.at, wing: wing(rod) }; If(abs(cell.add(by.at).sub(centre)).lessThan(sees_.add(by.wing)), () => {
              const lies_ = rodOf(rod, ri, id, at_, draws); if (grown) lies_.half = lies_.half.mul(grown.times).add(pressed(rod, grown)); const own = (canes.ends ? lies_.half.mul(ragged ? within.mul(sqrt(rodStops(ragged, ri, id, at_, U.ends.y, draws))) : within).max(1e-4) : lies_.half).toVar(), half = vec2(own, rod.thick / 2).toVar(), milk_ = lies_.much ? milk.mul(lies_.much).toVar() : milk;
              const c0 = vec2(u0.sub(cell).sub(lies_.at), w0.sub(rod.depth)).div(half).toVar(), cd = vec2(du, dz).div(half).toVar();
              // (long: how long this piece is in the rod's half widths; off: how far from its middle the way passes it, to the one side or the other)
              const A = max(dot(cd, cd), 1e-9).toVar(), H = dot(c0, cd).toVar(), long = sqrt(A).toVar(), off = c0.x.mul(cd.y).sub(c0.y.mul(cd.x)).div(long).toVar();
              // one pixel's width across the rod, in its half-widths, for a ray at any slant (edge-on along a wall it is wide); and how far it moves across the ray while the shutter is open: it may be that much farther off, all of it, and still be seen. (Drawn out sideways by that much instead,
              // as it was, it came to nothing at its deepest: there its blurred edge began with a step)
              const px = still.mul(dl).div(half.x.mul(half.y).mul(flat_ ? flat_.mul(a.w) : a.w).mul(long).max(1e-9)).max(1e-4).toVar(), moves = swept.greaterThan(1e-4), far = select(moves, swept.div(own).mul(abs(cd.y)).div(long).max(1e-3), float(0)).toVar(), reach = px.add(far).mul(0.5).add(1).toVar();
              If(abs(off).lessThan(reach), () => {
                // (the way is taken in pieces, and a broad look at a rod reaches into more than one of them: each counts for as much of the rod's own depth as lies in it. Or the rod would count twice, and show an edge wherever the pieces change in number)
                const q = sqrt(max(reach.mul(reach).sub(off.mul(off)), 0).mul(A)), share_ = shareOf(rod.depth - rod.thick / 2, rod.depth + rod.thick / 2, H.negate().sub(q).div(A).toVar(), H.negate().add(q).div(A).toVar()), at = share_.x;
                If(at.greaterThan(0), () => {
                  // (which way it goes, in the rod's half widths; where it is nearest to its middle; and from where to where, square across the way, there is any of it)
                  const cut = cutOff(rod), skins = skinsOf(rod), e = cd.div(long).toVar(), mid_ = H.negate().div(A).toVar(), t0 = cut ? widest(e.x, ...skins).negate().toVar() : float(-1), t1 = cut ? widest(e.x.negate(), ...skins).toVar() : float(1);
                  // how much of the pixel it covers, all of a pixel no wider than the rod, and of a wider one as much as the rod is wide; and for how much of the time the shutter was open, where the ray crosses it
                  const part = max(min(off.add(px.mul(0.5)), t1).sub(max(off.sub(px.mul(0.5)), t0)), 0).div(px).toVar(), middle = float(0).toVar(), over = vec2(0).toVar();
                  // (from where to where across the rod itself the pixel sees it, in its half widths)
                  const l = off.sub(far.mul(0.5)).toVar(), r = off.add(far.mul(0.5)).toVar(), sees = vec2(l.sub(px.mul(0.5)), r.add(px.mul(0.5))).toVar();
                  // (in the rod's own half widths, square across the ray: it passes `off` one side of the rod's middle, a pixel is `px` wide, and the rod moves
                  // `far`. What it covers is the rod's width drawn out by both: the slope of a slope, summed at four places)
                  If(moves, () => {
                    const sum = v => { const q = clamp(v.add(px.mul(0.5)), 0, px); return q.mul(q).div(px.mul(2)).add(max(v.sub(px.mul(0.5)), 0)); }; part.assign(clamp(sum(r.sub(t0)).sub(sum(r.sub(t1))).sub(sum(l.sub(t0))).add(sum(l.sub(t1))).div(far), 0, 1));
                  });
                  // (how far from its middle it is met, on the whole, and from where to where. Its left side is its right side's mirror image: the near sides of two neighbours, told so, are not taken for the middle of one)
                  { const reach_ = sqrt(px.mul(px).add(far.mul(far))).mul(0.5).toVar(), from = clamp(off.sub(reach_), t0, t1).toVar(), till = clamp(off.add(reach_), t0, t1).toVar(); middle.assign(select(till.sub(from).greaterThan(1e-4), till.mul(abs(till)).sub(from.mul(abs(from))).div(till.sub(from).mul(2).max(1e-4)), abs(from))); over.assign(select(from.add(till).lessThan(0), vec2(till.negate(), from.negate()), vec2(from, till))); }
                  // (where the way goes into the rod and out of it: its own mean chord over what is seen of it, as Gauss has it from three places. All that is within the pixel's reach of it, as it was, made a rod finer than a pixel thicker than it is: a milky one stopped half as
                  // much light again, and one that lies in a colour was met before that, and was a third too white. Where a skin cuts the rod, what lies beyond that is no part of the chord)
                  const s0 = clamp(sees.x, t0, t1).toVar(), s1 = clamp(sees.y, t0, t1).toVar(), m_ = s0.add(s1).mul(0.5).toVar(), e_ = s1.sub(s0).mul(0.5 * Math.sqrt(0.6)).toVar(), deep_y = select(abs(e.y).lessThan(1e-3), float(1e-3), e.y).toVar();
                  const chord = v => { const c = sqrt(max(float(1).sub(v.mul(v)), 0)).toVar(); if (!cut) return vec2(c.negate(), c); const [y0, y1] = skins.map(z => (Math.abs(z) < 1 ? v.mul(e.x).add(z).div(deep_y) : select(deep_y.greaterThan(0), float(z * 1e6), float(-z * 1e6))).toVar()), from = max(c.negate(), min(y0, y1)).toVar(); return vec2(from, max(min(c, max(y0, y1)), from)); };
                  const cm = chord(m_).toVar(), cl = chord(m_.sub(e_)).toVar(), cr = chord(m_.add(e_)).toVar(), lies__ = cm.mul(8).add(cl.add(cr).mul(5)).div(18).toVar(), in_ = lies__.x.div(long).add(mid_).toVar(), out_ = lies__.y.div(long).add(mid_).toVar();
                  // (and told by how deep that is, for a broad look sees it beside its own middle, and what lies over it there is what its middle crosses at that depth)
                  const lean = e.x.div(select(abs(e.y).lessThan(0.1), select(e.y.lessThan(0), float(-0.1), float(0.1)), e.y)).toVar(), tell = (v, along) => along.sub(v.sub(off).mul(lean)).div(long).add(mid_), x = tell(m_, lies__.x).toVar(), y = tell(m_, lies__.y).toVar();
                  const aside = min(middle, 0.98).toVar();
                  // how much of the light that meets it it stops, at each of those three places by itself; how much of the look it covers in this piece; and how much of that is seen: of a farther one what the nearer leave, and of those that are there already what this one leaves, where it is nearer. (They lie side by side as long as there is room)
                  const inIt = max(min(out_, select(leaves, float(1e6), ends_)).sub(max(in_, select(comes, float(-1e6), sets))), 0), each_ = vec3(m_, m_.sub(e_), m_.add(e_)).toVar(), lengths = vec3(cm.y.sub(cm.x), cl.y.sub(cl.x), cr.y.sub(cr.x)).div(max(lies__.y.sub(lies__.x), 1e-4)).toVar(), s = float(1).sub(dot(exp((rod.lens ? lengths.mul(thinned(sqrt(max(vec3(1).sub(each_.mul(each_)), 1e-6)), rod.lens)) : lengths).mul(inIt.mul(dl).mul(milk_).mul(U.stops.negate()))), vec3(8 / 18, 5 / 18, 5 / 18))).toVar();
                  const pa = part.mul(at).toVar(), both = max(cover.add(pa).sub(1), 0).toVar(), first_ = x.lessThan(front), leaves_ = select(first_, float(1).sub(both.mul(s).div(max(cover, 1e-4))), float(1)).toVar(), shows = select(first_, pa.mul(s), s.mul(pa.sub(both.mul(stopped).div(max(cover, 1e-4))))).toVar(), ws = shows.add(pa.mul(1e-3)).toVar(), wg = part.mul(at.mul(s).oneMinus().add(1e-3)).toVar();
                  // where a coat lies before it. A rod that the skin cuts has nothing over it there: bare is how much of what is seen of it is that; along its flank it goes deeper the farther from there, evenly enough. (soft: the sum of what lies before, up to a place)
                  const soft = v => { const c = clamp(v, 0, 1); return c.mul(v.sub(c.mul(0.5))); }, mean = (p, q) => { const d = q.sub(p).toVar(); return select(abs(d).lessThan(1e-3), clamp(p, 0, 1), soft(q).sub(soft(p)).div(select(abs(d).lessThan(1e-3), float(1), d))); }, wide_ = max(s1.sub(s0), 1e-4).toVar();
                  let bare = float(0), over_; if (cut) {
                    const z = select(down, float(skins[0]), float(skins[1])).toVar(), X = select(down, float(Math.sqrt(1 - skins[0] ** 2)), float(Math.sqrt(1 - skins[1] ** 2))).mul(abs(e.y)).toVar(), f0 = z.mul(e.x).add(X).negate().toVar(), f1 = X.sub(z.mul(e.x)).toVar(), atIt = z.mul(rod.thick / 2).add(rod.depth).sub(w0).mul(idz).toVar();
                    const end0 = tell(s0, chord(s0).x).toVar(), end1 = tell(s1, chord(s1).x).toVar(), l0 = max(min(s1, f0).sub(s0), 0).toVar(), l1 = max(s1.sub(max(s0, f1)), 0).toVar(), n0 = select(s1.lessThan(f0), end1, atIt).toVar(), n1 = select(s0.greaterThan(f1), end0, atIt).toVar();
                    bare = clamp(float(1).sub(l0.add(l1).div(wide_)), 0, 1).toVar(); over_ = j => l0.mul(mean(upTo(j, n0).toVar(), upTo(j, end0).toVar())).add(l1.mul(mean(upTo(j, n1).toVar(), upTo(j, end1).toVar()))).div(wide_);
                  } else { const a1 = tell(m_, cm.x), a2 = tell(m_.sub(e_), cl.x), a3 = tell(m_.add(e_), cr.x), spreads = max(a1, max(a2, a3)).sub(min(a1, min(a2, a3))).mul(0.5).toVar(); over_ = j => mean(upTo(j, x.sub(spreads)).toVar(), upTo(j, x.add(spreads)).toVar()); }
                  // (met on its round side, where the skin has not cut it, it goes into a coat steeply, near its edge: there it is asked at the chord's three places, each by itself)
                  const faced = !cut || (skins[0] > -1 && skins[1] < 1) ? null : skins[0] > -1 ? down : down.not();
                  coats.forEach((_, j) => {
                    const held = vec2(bare, over_(j)).toVar(); if (faced) If(faced.not(), () => { held.assign([[m_, cm, 8], [m_.sub(e_), cl, 5], [m_.add(e_), cr, 5]].reduce((q, [v, c, by]) => { const k = clamp(upTo(j, tell(v, c.x)), 0, 1).toVar(); return q.add(vec2(select(k.lessThan(1e-3), float(1), float(0)), k).mul(by / 18)); }, vec2(0))); });
                    before_[j].assign(before_[j].mul(leaves_).add(vec3(held.x.mul(ws), held.y.mul(ws), held.y.add(clamp(upTo(j, y), 0, 1).oneMinus()).mul(wg)))); });
                  If(crowd.greaterThan(0), () => { const x_ = inIt.mul(dl).mul(milk_).mul(U.stops).max(1e-3).toVar(), on_ = float(1).div(x_).sub(float(1).div(exp(x_).sub(1))).mul(inIt).toVar(); coats.forEach((_, j) => { sunk[j].assign(sunk[j].mul(leaves_).add(clamp(upTo(j, x.add(on_)), 0, 1).mul(ws))); }); });   // (on_: how far into it that is, on the whole)
                  how.assign(how.mul(leaves_).add(vec4(aside, over, own).mul(ws))); what.assign(what.mul(leaves_).add(vec4(thickOf(rod), deepOf(rod), rod.lens ?? 0, clamp(x, 0, 1)).mul(ws))); if (dense_) dense_.assign(dense_.mul(leaves_).add(lies_.much ? lies_.much.mul(ws) : ws)); seen.assign(seen.mul(leaves_).add(ws)); goes.assign(goes.mul(leaves_).add(wg));
                  stopped.assign(stopped.mul(leaves_).add(shows)); cover.assign(min(cover.add(pa), 1)); meets.addAssign(part); ending.addAssign(part.mul(share_.y)); leaving.addAssign(part.mul(share_.z)); front.assign(min(front, x));
                });
              });
            }); });
          }); });
          meets.assign(min(meets, 1));
          // (met aslant, where the glass was stretched unevenly, a cane is a little bent on the way through it, and the shares its pieces give it, each by its own slope, may come to less than all of it. The piece in which it ends takes what is left, as far as the one before left any for it. ending: how much of the look those cover that end in this one; owed: how much of it was left)
          { const all = min(min(ending, 1).sub(used), cover.add(owed)).toVar(); If(cover.greaterThan(1e-5).and(all.greaterThan(cover)), () => { stopped.mulAssign(all.div(cover)); cover.assign(all); }); owed.assign(min(leaving, 1)); }
          // Where they melt: one white thing that covers and stops as much as they all do, as deep as they are on the whole, each by its width, and as wide as they are by their number: so it has as much flank for what it covers as they have. metBy: how much of the light has met one by the time it is so deep: as much as their shadows take up, cut off at that depth, and at the one where the way sets out, if it has not turned since. (By how much of their depth lies in a
          // piece, as it was, those that lie in the skin were met too late, behind more of their coat than there is)
          If(melt.greaterThan(0), () => {
            const w = float(0).toVar(), onward = select(down, from_z.lessThanEqual(w0.add(1e-4)), from_z.greaterThanEqual(w0.sub(1e-4))).toVar(), metBy = (k, stands_ = stands) => { w.assign(w0.add(dz.mul(k))); return min(kinds.reduce((q, r, i) => { const { wide, x, flat, there } = stands_[i], [z0, z1] = skinsOf(r), at = v => clamp(v.sub(r.depth).mul(2 / r.thick), z0, z1), z = at(w).toVar(), p = select(down, select(onward, at(from_z), float(z0)), z).toVar(), q_ = select(down, z, select(onward, at(from_z), float(z1))).toVar(); return q.add(wide.mul(widest(x, p, q_, flat).add(widest(x.negate(), p, q_, flat))).mul(there / 2)); }, float(0)), 1).toVar(); };
            const all = covered.mul(within ?? 1).toVar(), parts = kinds.map(r => r.width * r.many), whole_ = Math.max(parts.reduce((p, q) => p + q, 0), 1e-9), means = of => kinds.reduce((q, r, k) => q + of(r) * parts[k] / whole_, 0), rod = { width: whole_ / Math.max(kinds.reduce((q, r) => q + r.many, 0), 1e-9), depth: means(r => r.depth), thick: means(r => r.thick) }, lens = means(r => r.lens), there = kinds.reduce((q, r, k) => { const { x } = stands[k]; return q.add((cutOff(r) ? allOf(widest(x, ...skinsOf(r)).negate(), widest(x.negate(), ...skinsOf(r))) : vec3(0.55, -1, 1)).mul(parts[k] / whole_)); }, vec3(0)).toVar();
            const inIt = scaled(abs(idz).mul(canes.rods.reduce((q, r) => q + r.width * r.thick * (Math.PI / 4) * left(r) * (1 - (r.missing ?? 0)), 0)), filled).div(max(covered, 1e-6)), s = float(1).sub(dot(exp(vec3(...[0.5 - Math.sqrt(0.15), 0.5, 0.5 + Math.sqrt(0.15)].map(v => { const flat = Math.sqrt(1 - v * v); return flat * (lens <= 1 ? 1 - lens + lens * flat : flat ** lens); })).mul(inIt.mul(dl).mul(milk).mul(U.stops.mul(-4 / Math.PI)))), vec3(5 / 18, 8 / 18, 5 / 18))).toVar();
            // (s: what they stop is asked at three places across one, for its thin sides let by what its middle does not. By how deep they are on the whole it was too much: with `lens` 3 and six free lengths in the middle, 97 looks in a hundred where 82 are stopped)
            // (crowded and milky, they stop it all the way down, not where it meets the first of them. metAt: as much of what they cover as by there they have stopped of all that they stop)
            const starts = whites.to(select(onward, from_z, select(down, float(-1e3), float(1e3)))).toVar(), metAt = (k, stands_) => { const c = metBy(k, stands_).toVar(); If(crowd.greaterThan(0), () => { const x = scaled(abs(whites.to(w0.add(dz.mul(k))).sub(starts)), filled).mul(abs(idz)).mul(dl).mul(milk).mul(U.stops.mul(whites.thin)).div(max(c, 1e-3)); c.assign(mix(c, min(c.mul(float(1).sub(exp(x.negate()))).div(max(s, 1e-3)), covered), crowd)); }); return c; };
            const m0 = select(i.equal(int(1)), float(0), metAt(float(0), stands0)).toVar(), m1 = metAt(float(1)).toVar(), here = max(m1.sub(m0), 0).mul(within ?? 1).toVar(), ws = here.mul(s.add(1e-3)).toVar(), wg = select(here.greaterThan(0), all, float(0)).mul(float(1.001).sub(m1.mul(s))).toVar();
            const s1 = float(rod.depth - rod.thick * Math.PI / 8).sub(w0).mul(idz), s2 = float(rod.depth + rod.thick * Math.PI / 8).sub(w0).mul(idz), x = clamp(min(s1, s2), 0, 1).toVar(), y = clamp(max(s1, s2), 0, 1).toVar();
            coats.forEach((_, j) => {
              // (of the coat, light has behind it when it meets one, on the whole, what is left when from all that have met one the mean of those is taken that had by each depth of the coat: asked at six)
              const lies_ = k => (bent ? k.sub(bent) : k), bare = max(metAt(lies_(spans[j].x)).sub(m0), 0).toVar(), had_ = float(0).toVar(), whole = max(m1.sub(m0), 1e-6), inside_ = clamp(upTo(j, y), 0, 1).sub(clamp(upTo(j, x), 0, 1)).toVar(), room_ = float(1).toVar();
              If(crowd.greaterThan(0), () => { const taken = clamp(scaled(abs(whites.to(za.add(dz.mul(spans[j].y))).sub(whites.to(za.add(dz.mul(spans[j].x))))), filled).mul(room[j]).mul(abs(idz)).div(covered), 0, 1).toVar(); room_.assign(mix(1, taken.oneMinus(), crowd)); inside_.assign(mix(inside_, taken, crowd)); });   // (taken: how much of the coat's depth such a look goes through in white)
              Loop({ start: int(0), end: int(6), type: 'int', condition: '<', name: 'depth_' }, ({ depth_ }) => { had_.addAssign(max(metAt(lies_(mix(spans[j].x, spans[j].y, float(depth_).add(0.5).div(6)))), m0).div(6)); });
              sunk[j].assign(mix(sunk[j], max(m1.sub(had_), 0).div(whole).mul(ws), melt));
              before_[j].assign(mix(before_[j], vec3(bare.div(whole).mul(ws), max(m1.sub(had_), 0).div(whole).mul(room_).mul(ws), inside_.oneMinus().mul(wg)), melt));   // (what goes on through them crosses what of the coat is not white, and only that; what goes by beside them is kept apart: see `aims`)
            });
            how.assign(mix(how, vec4(there, scaled(rod.width / 2, filled)).mul(ws), melt)); what.assign(mix(what, vec4(thickOf(rod), deepOf(rod), lens, x).mul(ws), melt)); if (dense_) dense_.assign(mix(dense_, ws, melt)); seen.assign(mix(seen, ws, melt)); goes.assign(mix(goes, wg, melt)); stopped.assign(mix(stopped, here.mul(s), melt)); cover.assign(mix(cover, here, melt)); meets.assign(mix(meets, select(here.greaterThan(0), all, float(0)), melt));
          });
          // (a way that leaves the layer they lie in and comes back to it meets those of the far side of a solid, or of a heavy piece. What they cover is new, as it is for a ray thrown back; and where whole repeats melt into one pixel all of it is, since their
          // lines run the other way across it)
          const topmost = Math.min(...canes.rods.map(r => r.depth - r.thick / 2)), lowest = Math.max(...canes.rods.map(r => r.depth + r.thick / 2));
          If(used.greaterThan(0).and(select(down, za.lessThan(topmost), za.greaterThan(lowest))), () => { before.assign(vec2(used.mul(melt.oneMinus()), place)); used.assign(0); spent.assign(0); lap.assign(0); aims.assign(vec3(0)); by_them.assign(1); });
          const at__ = u0.add(du.mul(k2.add(k3)).mul(0.5)).toVar(), move = select(before.x.greaterThan(0), abs(fract(at__.sub(before.y).add(0.5)).sub(0.5)).div(max(mix(blur, 1, melt), 1e-4)), float(1)).toVar(); If(cover.greaterThan(1e-4), () => { place.assign(at__); });
          { const over = max(used.add(cover).sub(1), 0).toVar(); If(lap.lessThanEqual(0).or(lap.greaterThanEqual(0.9999)), () => { passed.assign(max(float(1).sub(spent.div(max(used, 1e-4))), 0)); lap.assign(0); }); again.assign(over.mul(passed)); lap.addAssign(over); } had.assign(newly(used, move)); used.assign(min(used.add(cover), 1)); has.assign(max(newly(used, move), had)); beside.assign(newly(max(used, meets), move).oneMinus());
          });
        }
        const first = select(cover.greaterThan(1e-4), clamp(what.w.div(max(seen, 1e-9)), 0, 1), float(1)).toVar(); clearGlass(first);
        If(cover.greaterThan(1e-4), () => {
          // (what a cane stops is worked out for all of it at once, and each piece it lies in takes its share of that, after what those before it took: piece by piece, a cane that is only milky let the more through the more of them there were. spent: how much of the light they
          // have stopped so far, all pieces together. And what came through the canes before those that cover the look a second time is kept, `passed`, till these have covered all of it, `lap`: they may lie in several pieces too)
          const stops = min(stopped.div(cover), 1), gone = canes ? min(spent.add(stops.mul(has.sub(had).add(again))), 1).toVar() : stops.toVar(), keep = canes ? null : gone.oneMinus().toVar(), now_ = canes ? max(gone.sub(spent), 0).toVar() : null, left_ = canes ? spent.oneMinus().toVar() : null; if (canes) spent.assign(gone);
          // what a coat lets through of its whole, `k`, where only `c` of it is crossed (and none by `none` of the light); and with it what it gives out, as much of that as it stops
          const some = (k, c, none) => { const b = min(none, 0.999); return mix(exp(log(max(k, 1e-9)).mul(c.div(b.oneMinus()).min(1))), vec3(1), b).toVar(); }, gives = (j, k, c) => crossed[j].e.mul(k.oneMinus().add(c.mul(1e-3))).div(crossed[j].k.oneMinus().add(1e-3));
          const k1_ = vec3(1).toVar(), e1_ = vec3(0).toVar(), held = vec3(0).toVar(); coats.forEach((_, j) => { const c = before_[j].y.div(seen).toVar(), k = some(crossed[j].k, c, before_[j].x.div(seen).toVar()); e1_.addAssign(k1_.mul(gives(j, k, c))); k1_.mulAssign(k); });   // (held: the light that is stopped here)
          if (!canes) { held.assign(thr.mul(keep.oneMinus())); thr.mulAssign(keep); coats.forEach((_, j) => { const c = before_[j].z.div(goes).min(1).toVar(), k = some(crossed[j].k, c, float(0)).toVar(); col.addAssign(thr.mul(gives(j, k, c))); thr.mulAssign(k); }); } else {
          // Some of the light that is left is bound for the rest of a cane that it has met, and crosses only as much of the coat as is not white; the rest goes by beside them, and crosses all of it. (Taken as one, too little of it was stopped where a cane lay in several pieces, and what came through was light that the coat had long taken.)
          // aims: the first of the two, as a share of the light, by colour; by_them: how much of the pixel the second is. What is stopped here is taken from the first as far as it goes
          const bound = max(left_.sub(by_them), 0).toVar(), x1 = min(now_.div(max(bound, 1e-4)), 1).toVar(), x2 = clamp(now_.sub(bound).div(max(by_them, 1e-4)), 0, 1).toVar(), first1 = thr.mul(aims).toVar(), other = thr.sub(first1).toVar();
          held.assign(first1.mul(x1).add(other.mul(x2))); first1.mulAssign(x1.oneMinus()); other.mulAssign(x2.oneMinus());
          const rest = by_them.mul(x2.oneMinus()).toVar(), after_ = min(beside, rest).toVar(), turns = clamp(rest.sub(after_).div(max(rest, 1e-4)), 0, 1).toVar(); first1.addAssign(other.mul(turns)); other.mulAssign(turns.oneMinus()); by_them.assign(after_);
          coats.forEach((_, j) => { const c = before_[j].z.div(goes).min(1).toVar(), k = some(crossed[j].k, c, float(0)).toVar(); col.addAssign(first1.mul(gives(j, k, c)).add(other.mul(crossed[j].e))); first1.mulAssign(k); other.mulAssign(crossed[j].k); });
          thr.assign(first1.add(other)); aims.assign(first1.div(max(thr, 1e-9))); }
          // what the coats before it give out, and what they leave of the light of the white itself
          col.addAssign(held.mul(e1_)); held.mulAssign(k1_); const by = top(held).toVar(); If(by.greaterThan(1e-6), () => {
            const each_ = by.div(seen).toVar(), how_ = how.mul(each_).toVar(), what_ = vec4(what.xyz.mul(each_), mix(k0, k1, what.w.div(seen)).mul(by)).toVar(), like_ = vec4(dense_ ? milk.mul(dense_.div(seen)) : canes ? milk : U.veil, theirs, crowd ?? 0, abs(dw).div(dl)).mul(by).toVar(), wall_ = vec2(canes && made ? deep_ : a.w, wound ?? 0).mul(by).toVar();
            const over_ = canes ? coats.map((_, j) => { const { from, deep_: d } = real[j], v = float(0).toVar(); If(crowd.greaterThan(0), () => { v.assign(min(clamp(select(dw.greaterThan(0), a.z.sub(from), from.add(d).sub(a.z)).div(d), 0, 1).add(sunk[j].div(seen).min(1).mul(spans[j].y.sub(spans[j].x)).mul(abs(dw)).div(d)), 1).mul(by).mul(crowd)); }); return v; }) : [];
            const add = m => { m.light.addAssign(held); m.by.addAssign(by); m.how.addAssign(how_); m.what.addAssign(what_); m.like.addAssign(like_); m.wall.addAssign(wall_); over_.forEach((v, j) => m.over[j].addAssign(v)); };
            If(dw.greaterThan(0), () => add(met_[0])).Else(() => add(met_[1]));
          });
        }).Else(() => { coats.forEach((_, j) => { col.addAssign(thr.mul(crossed[j].e)); thr.mulAssign(crossed[j].k); }); });
        If(first.lessThan(1), () => { clearGlass(first.oneMinus()); });
      };
      if (!flecks.length) colours();
      else {
        // flakes on the side the light comes from are met before the colours and the white, the others after: two legs, the
        // colours between them
        const inner = [...coats.map(c => (c.from + c.to) / 2), ...(veil ? [(veil.from + veil.to) / 2] : []), ...(canes ? canes.rods.map(r => r.depth) : [])], heart = inner.length ? inner.reduce((p, q) => p + q, 0) / inner.length : 0.5;
        const early = f => (f.depth < heart ? dw.greaterThan(0) : dw.lessThanEqual(0));
        // what metal shows besides what it throws back: the light on it, by its `body`, and, hot, what it glows; and it stops what comes from behind
        const stops = ({ q, g, nn, cover, metal, body }) => {
          const wn2 = normalize(modelWorldMatrix.mul(vec4(select(dot(dir, nn).lessThan(0), nn, nn.negate()), 0)).xyz); col.addAssign(thr.mul(cover).mul(body).mul(light({ point: modelWorldMatrix.mul(vec4(q, 1)).xyz, normal: wn2, s: g.y, of: 'flecks' })).mul(1 - inward));
          If(U.hot.greaterThan(0), () => { col.addAssign(thr.mul(cover).mul(optics.glow('black', 0.01, T)).mul(max(vec3(1).sub(metal).sub(body), 0).add(body.mul(inward)))); });
          thr.mulAssign(float(1).sub(cover));
        };
        // (how many of a group's plates throw a small light to the eye. All lie under the skin that one looks through, which bends both ways: `come` is the way to the light in the glass, `lean` what a plate has to be tilted by to throw it here, out of all they are tilted, evenly over a disc `tilt` wide. PLAIN, rad: how
        // far from flat such a plate is, for they are crystals; chosen. By chance, but the same for as long as they are seen by the same slant: so they go on and off as one walks past. No flash is drawn brighter than BURNS times white, or `burns`.
        // Of what is no crowd of plates but one sheet, wrinkled: sheen: { lean, rough }: which way it leans at this place, as the slope of it along e1 and e2, and how far the rest of its slopes, finer than what is told by that, lie from it (their mean square, one way). It throws the eye as much of the light as there is of it that leans so)
        const PLAIN = 0.006, BURNS = 5, flashes = (f, { q, nn, e1, e2, n = null, id = null, cover, metal, sheen = null }) => {
          const point = modelWorldMatrix.mul(vec4(q, 1)).xyz.toVar(), side = select(dot(dir, nn).lessThan(0), nn, nn.negate()).toVar(), where = array(f.sparks.map(l => l.at ? vec4(vec3(...l.at).sub(point), l.r) : vec4(l.way, float(l.half).negate()))).toVar(), gives = array(f.sparks.map(l => vec3(l.radiance({ point })))).toVar(), plates = sheen ? null : n.mul((f.share ?? 1) * (f.layers ?? 1)).toVar(), way = sheen ? sheen.lean.mul(select(dot(dir, nn).lessThan(0), float(1), float(-1))).toVar() : null;
          Loop({ start: int(0), end: int(f.sparks.length), type: 'int', condition: '<', name: 'lamp_' }, ({ lamp_ }) => {
            const to = where.element(lamp_).toVar(), L = normalize(modelWorldMatrixInverse.mul(vec4(to.xyz, 0)).xyz).toVar(), c = dot(L, side).toVar(), much = gives.element(lamp_).toVar();
            If(c.greaterThan(0.02).and(max(much.x, max(much.y, much.z)).greaterThan(0)), () => {
              const t = L.sub(side.mul(c)).div(U.ior).toVar(), come = t.add(side.mul(sqrt(max(float(1).sub(dot(t, t)), 0.1)))).toVar(), h = normalize(come.sub(dir)).toVar(), lean = h.div(max(dot(h, side), 0.05)).sub(side).toVar(), wide = select(to.w.lessThan(0), to.w.negate(), to.w.div(length(to.xyz))).div(U.ior).toVar(), w2 = wide.mul(wide).add(PLAIN * PLAIN).toVar();
              const shows = share => { const seen = much.mul(share).mul(fresnel(c, float(1 / 1.52)).oneMinus()).toVar(); col.addAssign(thr.mul(cover).mul(metal).mul(seen).mul(min(U.bright.mul(f.burns ?? BURNS).div(max(max(seen.x, max(seen.y, seen.z)), 1e-6)), 1))); };
              if (sheen) { const off = vec2(dot(lean, e1), dot(lean, e2)).sub(way).toVar(), w = wide.mul(wide).div(4).toVar(), v = sheen.rough.add(w.div(4)).add(PLAIN * PLAIN / 4).mul(2).toVar(); shows(w.div(v.mul(max(dot(h, come), 0.05))).mul(exp(dot(off, off).div(v).negate()))); return; }
              const many = plates.mul(w2).div(max(dot(h, come), 0.05).mul(4 * f.tilt ** 2)).mul(smoothstep(f.tilt * 1.2, f.tilt * 0.8, length(lean))).toVar(), cell = floor(vec2(dot(lean, e1), dot(lean, e2)).div(sqrt(w2))).add(4096);
              const lot = hash(uint(id).add(uint(cell.x).mul(73856093)).add(uint(cell.y).mul(19349663)).add(uint(lamp_).mul(83492791))).toVar(), flash = select(many.lessThan(2), floor(many.add(lot)), max(many.add(sqrt(many).mul(lot.sub(0.5)).mul(3.46)), 0));
              shows(wide.mul(wide).div(w2).mul(flash.div(plates)));
            });
          });
        };
        // (how much of a place no cane lies over: `there`: how wide the look is there, m)
        const bare = (g, r, there) => {
          const N = canes.count, grown = gathers ? gathers(g.y) : null, u = g.x.sub(canes.twist(g.y).mul(U.twist)).mul(N / TAU).toVar(), soft = there.mul(N).div(r.mul(TAU)).max(1e-3).toVar(), free = float(1).toVar();
          canes.rods.forEach((rod, ri) => { const cell = floor(u.sub(rod.at).add(0.5)).toVar(), lies = rodOf(rod, ri, cell.sub(floor(cell.div(N)).mul(N)).toVar(), g.y, draws), half = grown ? lies.half.mul(grown.times).add(pressed(rod, grown)) : lies.half; free.mulAssign(clamp(abs(u.sub(cell).sub(lies.at)).sub(half).div(soft).add(0.5), 0, 1)); });
          return canes.ends ? mix(1, free, smoothstep(U.ends.x, U.ends.x.add(0.004), g.y).mul(smoothstep(U.ends.y, U.ends.y.sub(0.004), g.y))) : free;
        };
        // (a crowd of plates: n of them share a group about as wide as a pixel. Together they throw the light as one that is tilted by what is left of their tilts in the mean, into a cone as wide as the rest of these; and one, 1 / n of them, by itself)
        const crowd = (f, fi, { q, g, r, x }) => { const here = clamp(f.within({ turn: g.x, s: g.y }), 0, 1).toVar(); If(here.greaterThan(0.004), () => {
          const there = wideAt(mix(k0, k1, x)).toVar(), cw = r.mul(TAU).div(f.around).toVar(), bys = pow(vec2(2), max(ceil(log2(vec2(there.mul(1.5)).div(vec2(cw, f.along)))), 0)).toVar(), n = bys.x.mul(bys.y).toVar(), around = float(f.around).div(bys.x).toVar(), u = g.x.div(TAU).mul(around).toVar(), v = g.y.div(f.along).div(bys.y).toVar(), cu = floor(u).toVar(), cv = floor(v).toVar();
          const id = cu.sub(floor(cu.div(around)).mul(around)).add(cv.mul(around)).add(bys.x.mul(31)).add(bys.y.mul(1009)).add(fi * 7919 + 29).toVar(), h = i => hash(id.mul(1.37).add(i * 113.1)), S = mix(f.size[0], f.size[1], h(1)).toVar(), place = cw.mul(f.along).toVar();
          // (how much of its places a group covers: what all of them do in the mean, and what one does by chance only so far as that is left of n of them. With one plate's for the whole group they were a coarse net)
          const edge = clamp(sqrt(place), f.size[0], f.size[1]).toVar(), usual = edge.mul(edge).mul(edge).sub(f.size[0] ** 3).div(place.mul(3)).add(f.size[1]).sub(edge).div(Math.max(f.size[1] - f.size[0], 1e-9)), fill = (f.size[1] > f.size[0] ? mix(usual, min(S.mul(S).div(place), 1), sqrt(n).reciprocal()) : min(S.mul(S).div(place), 1)).mul(f.share ?? 1).toVar();
          // (one by one, where a pixel is no wider than a place: a plate lies askew somewhere in its own)
          const one = Fn(() => { const e = vec2(u.sub(cu).sub(0.5).mul(cw).sub(h(2).sub(0.5).mul(max(cw.sub(S), 0))), v.sub(cv).sub(0.5).mul(f.along).sub(h(3).sub(0.5).mul(max(float(f.along).sub(S), 0)))).toVar(), an = h(4).sub(0.5).mul(1.2), y = abs(vec2(e.x.mul(cos(an)).sub(e.y.mul(sin(an))), e.x.mul(sin(an)).add(e.y.mul(cos(an))))), soft = there.mul(0.8).add(1e-6); return clamp(S.mul(0.5).sub(max(y.x, y.y)).div(soft).add(0.5), 0, 1).mul(select(h(0).lessThan(f.share ?? 1), float(1), float(0))); });
          const cover = here.mul(select(n.lessThan(1.5), one(), fill)).toVar(); if (f.under) If(cover.greaterThan(0.004), () => { cover.mulAssign(bare(g, r, there)); });
          If(cover.greaterThan(0.004), () => {
            const nn = skin(q).n.toVar(), e1 = normalize(cross(nn, vec3(0.31, 0.95, 0.04))).toVar(), e2 = cross(nn, e1), metal = vec3(...f.colour).mul(f.shine ?? 1).toVar(), body = vec3(...(f.body ?? [0, 0, 0])).toVar(), soft = float(f.soft ?? 0.02).toVar();
            const leaning = (salt, tilt) => { const a1 = hash(id.mul(1.91).add(salt)).mul(TAU).toVar(), a2 = sqrt(hash(id.mul(2.11).add(salt + 7.7))).mul(tilt).toVar(); return normalize(reflect(dir, normalize(nn.add(e1.mul(cos(a1).mul(a2))).add(e2.mul(sin(a1).mul(a2)))))).toVar(); };
            const deep_ = n.mul(f.layers ?? 1).toVar(), rest = float(1).sub(deep_.reciprocal()).toVar(), all = leaning(3.3, float(f.tilt).div(sqrt(deep_)));
            spawn(q.add(all.mul(2e-5)), all, thr.mul(cover).mul(metal).mul(max(rest, select(deep_.lessThan(1.5), float(1), float(0)))), spread.add(soft).add(float(f.tilt).mul(rest)));
            If(deep_.greaterThan(1.5), () => { const alone = leaning(57.1, float(f.tilt)); spawn(q.add(alone.mul(2e-5)), alone, thr.mul(cover).mul(metal).div(deep_), spread.add(soft)); });
            if (f.sparks) flashes(f, { q, nn, e1, e2, n, id, cover, metal });
            stops({ q, g, nn, cover, metal, body });
          });
        }); };
        // (a sheet of leaf that has torn. It cracks as mud does that dries: every place of the lattice holds one seed, somewhere in it (UNEVEN: how far off its middle), and all that lies nearer to that than to any other is one piece. The glass carries the seeds apart, and each piece stays as large
        // as it was when the leaf was laid on: so what is in the glass at p now is leaf if the place in its piece that this would be, had nothing been drawn out, is nearer to its own seed than to the others.
        // `larger`: a few seeds reach farther than the rest, by so much at the most, squares of the lattice, and take from those round about)
        // (creases: how it is wrinkled, as slopes: two sizes of wrinkles (CREASES, m), the finer half as steep, that run anyhow. What is finer than the look is wide goes into its sheen instead: -> { slope, lost: the mean square, one way, of what is left out })
        const CREASES = [0.00062, 0.00027], EVEN = 0.184, creases = (e, salt, there) => {
          const slope = vec2(0).toVar(), lost = float(0).toVar();
          CREASES.forEach((size, i) => { const near = smoothstep(1.3, 0.35, there.div(size)).toVar(), much = i ? 0.5 : 1; lost.addAssign(near.mul(near).oneMinus().mul(EVEN * much * much)); If(near.greaterThan(0), () => { const p = e.div(size).toVar(), c = floor(p).toVar(), t = p.sub(c).toVar(), k = t.mul(t).mul(t.mul(-2).add(3)).toVar(), of = (x, y) => { const h = hash(uint(salt).add(uint(c.x.add(x + 4096)).mul(73856093)).add(uint(c.y.add(y + 4096)).mul(19349663)).add(i * 977)).toVar(); return vec2(h, h.mul(4099).fract()).mul(2).sub(1).toVar(); }; slope.addAssign(mix(mix(of(0, 0), of(1, 0), k.x), mix(of(0, 1), of(1, 1), k.x), k.y).mul(near).mul(much)); }); });
          return { slope, lost };
        };
        const UNEVEN = 0.92, SKIN_DEEP = 0.02, PATCH = 7, leaf = (f, fi, { q, g, r, x }) => {
          const there = wideAt(mix(k0, k1, x)).toVar(), L = vec3(f.torn({ turn: g.x, s: g.y })).toVar(), cell = vec2(r.mul(TAU).div(f.around), L.z.mul(f.along)).toVar(), p = vec2(g.x.div(TAU).mul(f.around), g.y.div(f.along)).toVar(), at = floor(p).toVar();
          const idOf = c => c.x.sub(floor(c.x.div(f.around)).mul(f.around)).add(c.y.add(8).mul(f.around)).add(fi * 7919 + 43), seedOf = c => { const h = hash(idOf(c)).toVar(); return vec3(c.add(0.5).add(vec2(h, h.mul(4099).fract()).sub(0.5).mul(UNEVEN)), f.larger ? h.mul(263).fract().pow(4).mul(f.larger) : float(0)); };
          const home = vec4(0, 0, 0, 9).toVar(), own = vec2(0).toVar(); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const c = at.add(vec2(i, j)), o = seedOf(c).toVar(), off = o.xy.sub(p), far2 = dot(off, off).sub(o.z).toVar(); If(far2.lessThan(home.w), () => { home.assign(vec4(o, far2)); own.assign(c); }); }
          const lies = smoothstep(0.35, 0.65, f.within({ turn: g.x.add(home.x.sub(p.x).mul(TAU / f.around)), s: g.y.add(home.y.sub(p.y).mul(f.along)) })).toVar();
          If(lies.greaterThan(0.004), () => {
            // (laid: where in the sheet that was; e: where in its piece, m, as it is now; d: how far inside the edge of it, m; ragged: how its edges are torn; opens: how far two of them have come apart: until they have, there is no edge to see)
            const apart = max(L.xy, 1).toVar(), opens = far_ => clamp(far_.sub(1).mul(8), 0, 1), soft = there.mul(0.8).add(1e-6).toVar(), e_ = p.sub(home.xy).toVar(), laid = home.xy.add(e_.mul(apart)).toVar(), e = e_.mul(cell).toVar(), one = idOf(own).toVar(), phase = hash(one.add(5)).mul(TAU).toVar(), edge = float(9).toVar();
            for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (i || j) { const o = seedOf(own.add(vec2(i, j))).toVar(), long = length(o.xy.sub(home.xy)).toVar(), n = o.xy.sub(home.xy).div(long).toVar(); edge.assign(min(edge, dot(o.xy.add(home.xy).mul(0.5).sub(laid), n).add(home.z.sub(o.z).div(long).mul(0.5)).div(length(n.mul(apart).div(cell))).add(opens(length(n.mul(apart))).oneMinus().mul(soft)))); }
            const ragged = sin(e.y.mul(8700).add(phase)).add(sin(e.x.mul(9400).add(phase.mul(1.7)))).add(sin(e.x.mul(18100).sub(e.y.mul(15300)).add(phase.mul(2.3)))).mul(0.000035).mul(opens(max(apart.x, apart.y))), d = edge.sub(ragged).toVar();
            // (gone: how many of them are missing hereabouts. The patches are PATCH squares of the lattice wide, and go round the axis without a seam)
            const gone = f.lost ? (() => { const many = Math.max(Math.round(f.around / PATCH), 1), p_ = vec2(own.x.add(0.5).mul(many / f.around), own.y.add(0.5).mul(many / f.around)), c = floor(p_).toVar(), t = p_.sub(c).toVar(), k = t.mul(t).mul(t.mul(-2).add(3)).toVar(), of = (x, y) => { const u = c.x.add(x).toVar(); return hash(u.sub(floor(u.div(many)).mul(many)).add(c.y.add(y + 8).mul(many)).add(fi * 7919 + 91)); }; return mix(mix(of(0, 0), of(1, 0), k.x), mix(of(0, 1), of(1, 1), k.x), k.y).mul(2 * f.lost).min(1).toVar(); })() : null;
            const far = smoothstep(0.25, 0.9, there.div(min(cell.x, cell.y).mul(0.5))).toVar(), cover = lies.mul(mix(clamp(d.div(soft).add(0.5), 0, 1).mul(f.lost ? step(gone, hash(one.add(17))) : 1), apart.x.mul(apart.y).reciprocal().mul(f.lost ? gone.oneMinus() : 1), far)).toVar(); if (f.under) If(cover.greaterThan(0.004), () => { cover.mulAssign(bare(g, r, there)); });
            If(cover.greaterThan(0.004), () => {
              const nn = skin(q).n.toVar(), e1 = normalize(cross(nn, vec3(0.31, 0.95, 0.04))).toVar(), e2 = cross(nn, e1), metal = vec3(...f.colour).mul(f.shine ?? 1).toVar(), body = vec3(...(f.body ?? [0, 0, 0])).toVar(), a1 = hash(one.add(11)).mul(TAU), a2 = sqrt(hash(one.add(13))).mul(f.tilt).mul(far.oneMinus()), { slope, lost } = creases(e, one, there), rough = lost.mul(f.tilt ** 2).add(far.mul(f.tilt ** 2 / 4)).toVar();
              const lean = vec2(cos(a1), sin(a1)).mul(a2).add(slope.mul(f.tilt)).toVar(), thrown = normalize(reflect(dir, normalize(nn.add(e1.mul(lean.x)).add(e2.mul(lean.y))))).toVar();
              // (leaf that lies all but on the outer skin throws straight out again what comes to it from there: such a ray is sent off from outside, or each would cost as much as one more way through the glass. What the skin turns back of it meets the leaf again, and again: so all of it gets out that the metal
              // does not take in. A piece that leans so far that the skin would let nothing out throws as if it lay flat)
              const as = spread.add(f.soft ?? 0.02).add(sqrt(rough).mul(4)).toVar(), weight = thr.mul(cover).mul(metal).toVar(), away_ = vec3(thrown).toVar(), way = float(1).toVar();
              if (f.depth <= SKIN_DEEP) {
                const c = dot(thrown, nn).toVar(), a = refract(thrown, nn.negate(), U.ior).toVar(), leaves = select(dot(a, a).greaterThan(0.5), a, refract(reflect(dir, nn), nn.negate(), U.ior)).toVar(), F = fresnel(clamp(c, 0.05, 1), U.ior).min(0.9).toVar();
                If(c.greaterThan(0).and(dot(leaves, leaves).greaterThan(0.5)), () => { away_.assign(normalize(leaves)); weight.mulAssign(F.oneMinus().div(float(1).sub(metal.mul(F)))); as.mulAssign(U.ior); way.assign(raised ? 2 : 0); });
              }
              spawn(q.add(select(way.equal(1), away_, nn).mul(2e-5)), away_, weight, as, way);
              if (f.sparks) flashes(f, { q, nn, e1, e2, cover, metal, sheen: { lean, rough: rough.add((f.soft ?? 0.02) ** 2 / 16) } });
              stops({ q, g, nn, cover, metal, body });
            });
          });
        };
        Loop({ start: int(0), end: int(2), type: 'int', condition: '<', name: 'leg' }, ({ leg }) => {
          flecks.forEach((f, fi) => {
            const k = f.depth, x = float(k).sub(a.z).mul(idw).toVar();
            If(x.greaterThanEqual(0).and(x.lessThan(1)).and(early(f).equal(leg.equal(int(0)))), () => {
              const q = mix(a0, b0, mix(k0, k1, x)).toVar(), g = mix(a, far, x).toVar(), r = max(length(q.xz), 1e-4).toVar();
              if (f.within) { (f.torn ? leaf : crowd)(f, fi, { q, g, r, x }); return; }
              const u = g.x.sub(f.twist(g.y).mul(U.twist)).mul(f.around / TAU).toVar(), v = g.y.div(f.along).toVar();
              const cu = floor(u).toVar(), cv = floor(v).toVar(), id = cu.sub(floor(cu.div(f.around)).mul(f.around)).add(cv.mul(f.around)).add(fi * 7919 + 17).toVar();
              const h = i => hash(id.mul(1.37).add(i * 113.1)).toVar(), h0 = h(0), h1 = h(1), h2 = h(2), h3 = h(3), h4 = h(4), h5 = h(5);
              If(h0.lessThan(typeof f.share === 'function' ? f.share({ turn: cu.add(0.5).mul(TAU / f.around), s: cv.add(0.5).mul(f.along) }) : f.share), () => {
                const cw = r.mul(TAU / f.around), most = min(cw, f.along).mul(0.3), R = min(mix(f.size[0], f.size[1], h1.mul(h1)), most).toVar();
                const room = vec2(cw, f.along).sub(R.mul(2.1)).max(0).toVar(), e = vec2(u.sub(cu).sub(0.5).mul(cw).sub(h2.sub(0.5).mul(room.x)), v.sub(cv).sub(0.5).mul(f.along).sub(h3.sub(0.5).mul(room.y))), an = h4.mul(TAU), ca = cos(an), sa = sin(an);
                const y = abs(vec2(e.x.mul(ca).sub(e.y.mul(sa)), e.x.mul(sa).add(e.y.mul(ca)))).toVar(), away = max(y.x, y.x.mul(0.5).add(y.y.mul(0.866))), there = wideAt(mix(k0, k1, x)).toVar(), soft = there.mul(0.6).add(1e-6);
                const cover = clamp(R.sub(away).div(soft).add(0.5), 0, 1).mul(min(R.mul(R).mul(4).div(soft.mul(soft)), 1)).toVar();
                If(cover.greaterThan(0.01), () => {
                  const nn = skin(q).n.toVar(), e1 = normalize(cross(nn, vec3(0.31, 0.95, 0.04))).toVar(), e2 = cross(nn, e1), plate = f.grain ? (() => {
                    // which of the chip's plates this is; seen from so far that several share a pixel, they are drawn in twos, fours...
                    const g = float(f.grain).mul(pow(2, ceil(log2(max(there.div(f.grain), 1))))).toVar(), at = floor(e.div(g)); return id.mul(1.91).add(at.x.mul(37.7)).add(at.y.mul(91.3)).toVar();
                  })() : null, a1 = (plate ? hash(plate) : h5).mul(TAU), a2 = sqrt(hash(plate ? plate.add(7.7) : id.mul(2.11).add(77.7))).mul(f.tilt);
                  const nf = normalize(nn.add(e1.mul(cos(a1).mul(a2))).add(e2.mul(sin(a1).mul(a2)))).toVar(), away2 = normalize(reflect(dir, nf)).toVar();
                  spawn(q.add(away2.mul(2e-5)), away2, thr.mul(cover).mul(vec3(...f.colour)).mul(f.shine ?? 1), spread.add(f.soft ?? 0.02));
                  // a chip is thousands of flakes at every angle: besides its glint it shows the light that falls on it
                  if (f.body) { const wn2 = normalize(modelWorldMatrix.mul(vec4(select(dot(dir, nn).lessThan(0), nn, nn.negate()), 0)).xyz); col.addAssign(thr.mul(cover).mul(vec3(...f.body)).mul(light({ point: modelWorldMatrix.mul(vec4(q, 1)).xyz, normal: wn2, s: g.y, of: 'flecks' })).mul(1 - inward)); }
                  // hot, it gives out what it does not reflect, and shows the glow round it
                  If(U.hot.greaterThan(0), () => { const dark = vec3(1).sub(vec3(...f.colour).mul(f.shine ?? 1)).sub(vec3(...(f.body ?? [0, 0, 0]))); col.addAssign(thr.mul(cover).mul(optics.glow('black', 0.01, T)).mul(max(dark, 0).add(vec3(...(f.body ?? [0, 0, 0])).mul(inward)))); });
                  thr.mulAssign(float(1).sub(cover));
                });
              });
            });
          });
          If(leg.equal(int(0)), () => colours());
        });
      }
      // (behind white, or deep in a dark glass, there is nothing left to see)
      If(max(thr.x, max(thr.y, thr.z)).lessThan(1e-4), () => { Break(); });
      a.assign(b);
    });
    if (canes) before.assign(vec2(used, place));
    // ---- the light of the white that this way has met
    if (met_) Loop({ start: int(0), end: int(2), type: 'int', condition: '<', name: 'side_' }, ({ side_ }) => {
      const front_ = side_.equal(int(0)).toVar(), of = take => select(front_, take(met_[0]), take(met_[1])), by = of(m => m.by).toVar();   // (front_: seen from the wall's outer side)
      If(by.lessThan(0.005).and(lately.w.greaterThan(0)), () => { col.addAssign(of(m => m.light).mul(lately.xyz)); }).ElseIf(by.greaterThan(1e-5), () => {
        const how = of(m => m.how).div(by).toVar(), what = of(m => m.what).div(by).toVar(), like = of(m => m.like).div(by).toVar(), wall = of(m => m.wall).div(by).toVar(), crowd = canes ? like.z.toVar() : null, over_ = canes ? coats.map((_, j) => of(m => m.over[j]).div(by.mul(crowd).max(1e-9)).toVar()) : null;
        const aside = how.x, over = how.yz, wide2 = how.w.toVar(), thick = what.x, lies = what.y, lens = kinds.length && kinds.every(k => k.lens === kinds[0].lens) ? kinds[0].lens : what.z, milky = canes ? like.x : U.veil, theirs = like.y, falls = max(like.w, 1e-3), tall = wall.x;
        const gone = what.w.mul(L).toVar(), q = a0.add(dir.mul(gone)).toVar(), own = made ? float(0).toVar() : null, g = inGlass(q, own).toVar(), face = select(front_, float(1), float(-1)), r_ = length(q.xz).toVar(), filled = gathers ? fuller(gathers(g.y)) : null, flat_ = canes?.shallower ? float(canes.shallower(g.y)).toVar() : null, tall_ = flat_ ? tall.mul(flat_).toVar() : tall;   // (where on the way it is met; and metres for every w of the canes' own, where they lie shallower than they are told)
        const asksAt = (g, point, celsius) => ({ s: g.y, w: g.z, thickness: g.w, turn: g.x, point, celsius }), T = float(heat ? heat(asksAt(g, q, own)) : own).toVar(), iron = typeof dense === 'function' ? U.dense.mul(dense(asksAt(g, q, own))).toVar() : U.dense;
        const wn = normalize(modelWorldMatrix.mul(vec4(outer.mul(face), 0)).xyz).toVar(), next = vec2(0, 1).toVar(), across = max(length(outer.xz), 0.02).toVar(), wp = modelWorldMatrix.mul(vec4(q, 1)).xyz.toVar();
        // half its width square across, in metres: a twisted cane runs aslant
        if (canes) { const r = max(length(q.xz), 1e-6).toVar(), slope = (made ? wall.y : canes.twist(g.y.add(5e-4)).sub(canes.twist(g.y.sub(5e-4))).mul(1e3).mul(U.twist)).mul(r); const every = r.mul(TAU / canes.count).div(sqrt(slope.mul(slope).add(1))).toVar(); wide2.mulAssign(every);
          // (tall: metres for every w, read where they lie: elsewhere in the wall they may be stretched to a quarter of that.) (what a skin throws back past a cane's edge may land on the next one, if it is thrown that far: some three times as far aside as the clear glass there is deep, for it goes through that twice, and aslant. And aslant it sees them broader than they are, by about as much as they are deep.
          // next: how much of the wall they cover for it, and how far it is from one to the next)
          next.assign(vec2(tall_.div(every).mul(STANDS).add(scaled(COVER, filled)), every)); }
        // (Near the axis they lie farther apart with every millimetre outward, and where they were pinched together they are that only there: what a skin throws back from the closed end of a bowl comes down among lines with room between them. out: how many times as far from the axis: straight across the way the skin faces, but no farther than a round one of that slope
        // reaches. Counted: white all over, half a centimetre round the axis, behind 10 mm of clear glass, shows 0.42 to 0.46 of the light on it, by how much of the wall round it is white, where an even sheet shows 0.89. As if they lay as close all round, it blazed out of the bowl like a lamp)
        const lands = far => { if (!canes) return { covers: next.x, every: next.y, out: float(1) }; const out = min(sqrt(far.mul(outer.y).div(max(r_, 1e-4)).pow2().add(1)), float(1).div(across)).toVar(), every = next.y.mul(out), full = gathers ? clamp(U.gathered.x.div(max(g.y.mul(out), 1e-4)), 1, clamp(U.gathered.y, 1, 1 / Math.max(COVER, 1e-3))) : null; return { covers: tall_.div(every).mul(STANDS).add(scaled(COVER, full)), every, out }; };
        // Of the light sent straight at it, (1 + s / 4) / (1 + S d) passes to its other face, where s is how much of it the white stops (of light from all sides, 1 / (1 + S d)), and less the deeper it is for its breadth; the rest is scattered back. (Eddington's approximation, for light that comes straight: against light paths
        // counted one by one through an even sheet it is within 0.004 at every depth from 0.05 to 14 free lengths. Of what thin white stops, half goes on; with 1 / (1 + 0.8 S d), as it was, two fifths did, and in a crowd a quarter.) A rod's sides slope: the steeper, the more of what they scatter goes past the rod.
        // Where the skin has cut a rod, its face is the skin itself, level all the way across, and there light finds its way out by the rod's flanks, below that skin, the sooner the nearer they are: as if the rod were only as deep as that is far, which goes from its middle to its edge as a cosine does, for light
        // that is scattered over and over, and falls to nothing half a free length or so beyond the edge. (Fitted to light paths counted one by one, test/unit/glass.test.js, through rods from a fifth as deep as half their breadth to eight times, with 0.12 to 30 free lengths, 1 / S, to half their breadth, and their
        // middle from 0.8 of their half depth above the skin to 0.7 below it: of the light shown, within 0.015 on the whole)
        // x: how far from its middle -> what its near face sends back, how level that is, and the same of its far face; and what passes: all as the mean over as much of it as one sample sees, in four steps, evenly round it: its sides count for less than its middle, and a rod blurred by its turning was brighter than
        // it is when it stands still. (sky, bed: where the near skin and the far one are, from its middle, in its half depths: what would lie beyond them is not there)
        const sky = select(front_, lies, lies.oneMinus()).div(thick).mul(2).toVar(), bed = select(front_, lies.oneMinus(), lies).div(thick).mul(2).toVar(), deep = thick.mul(tall).mul(0.5).toVar(), lean = deep.div(wide2).toVar(), breadth = max(wide2.mul(milky), 1e-6).toVar(), bend = min(lean.mul(1.5).div(breadth), 1.3).pow2().toVar(), by_ = float(0).toVar();
        const finds = flat => (typeof lens !== 'number' ? mix(1, pow(flat, 0.54).mul(0.86), min(lens, 1)).mul(pow(pow(flat, 0.54).mul(0.86), max(lens.sub(1), 0))) : lens <= 1 ? mix(1, pow(flat, 0.54).mul(0.86), lens) : pow(flat, 0.54 * lens).mul(0.86 ** lens));
        const stopped_ = d => float(1).sub(exp(d.mul(U.stops.negate()))).max(1e-4), onward = (d, s) => s.mul(0.25).add(1).div(d.add(1));
        // (flanks: of what comes through it scattered, some leaves by its sides before it is through: within about its own depth of its edge, farther in where it is far thinner there; twice as much behind a face that the skin has cut as behind a round one. And through the middle of one that is not much broader than deep comes a little more than through an even
        // sheet. What leaves is lost in colour, and clear glass gives most of it back. Fitted to light paths counted one by one, at 636 places of canes of many shapes, from outside and from the hollow: the 408 set in blue were off by 0.018 of the light on the whole without it, and are by 0.011; broad lines far thinner toward their sides by 0.026, and are by 0.008. The sun behind it, such a line
        // in the wall of a bowl was drawn half as bright again at its sides as in its middle, like a tube, where it is so by a fifth. In clear glass, seen from outside, they are off by 0.035 for 0.033)
        const stout = max(deep.mul(min(sky, 1).add(min(bed, 1))).div(wide2), 1e-4).toVar(), flanks = x => stout.mul(stout).div(stout.mul(stout).add(0.25)).mul(0.3).add(1).sub(exp(max(float(1).sub(abs(x)), 0).div(stout.mul(float(lens).mul(0.33).add(0.55))).pow2().negate()).mul(clamp(sky, 0, 1).oneMinus().add(1)).mul(0.3));   // (stout: how deep it is in its middle, for half its breadth)
        const sideAt = x => {
          const flat = sqrt(max(float(1).sub(x.mul(x)), 1e-5)).toVar(), l = max(min(flat, sky).add(min(flat, bed)), 0).mul(deep).mul(milky).toVar(), most = l.mul(thinned(flat, lens)).toVar(), level = float(1).div(sqrt(lean.mul(x).div(flat).pow2().add(bend).add(1))).toVar();
          const stops = stopped_(most).toVar(), t = onward(max(exp(l.div(breadth.add(0.6)).mul(0.9).sub(0.2)), 1).mul(most), stops).toVar(), left_ = max(t.sub(stops.oneMinus()), 0).div(stops).mul(flanks(x)).toVar(), round = min(t.oneMinus().div(stops), left_.oneMinus()).mul(level.mul(exp(float(1).sub(abs(x)).mul(breadth).mul(-0.31)).mul(-0.4).add(1)).mul(0.5).add(0.5)).toVar();   // (and near its edge some finds its way round that to the other side. What it lets by, less what goes straight on and meets none of it, which light does for 0.75 / S on the whole: that is seen past it, and not on it. Counted among it, that gave the thin sides of a line lit from behind a bright seam)
          const face_ = skin_ => { const v = vec2(round, level).toVar(); If(skin_.add(1e-3).lessThan(flat), () => {
            const open_ = sqrt(max(float(1).sub(skin_.mul(skin_)), 1e-4)).toVar(), half_ = breadth.mul(open_).toVar(), out = half_.mul(skin_.mul(0.25).add(1)).mul(cos(min(abs(x).div(open_), 1).mul(half_).div(half_.add(0.6)).mul(Math.PI / 2))).mul(finds(flat)).toVar();
            const y = most.mul(out).div(sqrt(most.mul(most).add(out.mul(out)).max(1e-12))).toVar(); y.mulAssign(y.mul(0.95).add(1.5).div(y.add(2.4))); v.assign(mix(vec2(min(y.div(y.add(1)), min(t.oneMinus(), left_.oneMinus())), 1), v, select(skin_.greaterThan(0), mix(float(1).div(sqrt(lean.mul(open_).div(max(skin_, 1e-3)).pow2().add(1))), 1, smoothstep(0.9, 1, abs(x).div(open_))), float(0)))); }); return v; };
          return { four: vec4(face_(sky), face_(bed)), t: left_ }; };
        const side = vec4(0).toVar(); If(over.y.sub(over.x).greaterThan(0.02), () => { const p0 = asin(clamp(over.x, -1, 1)).toVar(), p1 = asin(clamp(over.y, -1, 1)).toVar(), sum = vec4(0).toVar(), sumBy = float(0).toVar(); for (let k = 0; k < 4; k++) { const g = sin(mix(p0, p1, (k + 1) / 4)).sub(sin(mix(p0, p1, k / 4))).toVar(), q = sideAt(sin(mix(p0, p1, (k + 0.5) / 4))); sum.addAssign(q.four.mul(g)); sumBy.addAssign(q.t.mul(g)); } const all = sin(p1).sub(sin(p0)).toVar(); side.assign(sum.div(all)); by_.assign(sumBy.div(all)); }).Else(() => { const one = sideAt(aside); side.assign(one.four); by_.assign(one.t); });
        // (crowded, they are one layer: see `crowd`. What it sends back of the light that comes to it, and what it passes on, is told as shares of the light that it scatters, for so much of a look as it stops)
        if (canes) If(crowd.greaterThan(0), () => { const d = scaled(milky.mul(tall_).mul(whites.sum * whites.thin), filled).max(1e-3).toVar(), s = stopped_(d).toVar(), r = onward(d, s).oneMinus().div(s).toVar(); side.assign(mix(side, vec4(r, 1, r, 1), crowd)); by_.assign(mix(by_, r.oneMinus(), crowd)); });
        const clear = skin_ => min(max(skin_.sub(0.6), 0).div(sqrt(lean.mul(sqrt(max(float(1).sub(skin_.mul(skin_)), 0))).div(max(skin_, 0.1)).pow2().add(1))).mul(deep), glass_.over);   // (how much clear glass there is between it and a skin: none where that has cut it, and going over from the one to the other as its face does)
        // straight: of what its flanks see, how much is the room on the other side, straight through the gap beside it: less toward its edges, and only what they see from below the colour that lies about its face. For light finds its way out within about a breadth of that. (above: whether a coat lies nearer to the
        // near skin than what there is of the rod does, on the whole)
        const top_ = max(lies.sub(thick.mul(0.5)), 0).toVar(), low_ = min(lies.add(thick.mul(0.5)), 1).toVar(), heart = top_.add(low_).mul(0.5).toVar(), away = tall.mul(milky).div(breadth.add(0.6)).negate().toVar();
        // (The clear glass round it. How thick the wall is, by the way itself, for metres for every w are only good for close by where a wall was stretched unevenly; no deeper than the axis. over: the same, with the axis as far off as it is the way that the skin faces: at a closed end it lies along that, and the glass there was told to be without depth. Its heat, half as deep as such light reaches, asked on the way, where there is glass for certain. And how far light runs in it from white to white: once across, by the mean slant of the ways that a skin throws back)
        const sun_ = [wn, wn.negate()].map(normal => light({ point: wp, normal, s: g.y, of: 'white' })).map(v => vec3(v).toVar()), steep = max(abs(dot(dir, outer)), 0.2).toVar(), warmth = float(T).toVar(), thick_ = L.mul(steep).div(clamp(abs(last__.sub(first_)), 0.1, 1)).toVar(), wall_ = min(thick_, r_).toVar(), long = clamp(wall_.mul(2 / kept), 1e-4, max(r_, 1e-4)).toVar();
        if (made || temperature) { const go = min(min(wall_, r_.mul(0.5)).mul(0.5).div(steep), L), p = select(gone.greaterThan(L.mul(0.5)), b0.sub(dir.mul(go)), a0.add(dir.mul(go))).toVar(), own_ = made ? float(0).toVar() : null, g_ = inGlass(p, own_).toVar(); warmth.assign(heat ? heat(asksAt(g_, p, own_)) : own_); }
        const l_ = long.mul(iron).toVar(), lets_ = optics.pass(body, l_, warmth).toVar(), glass_ = { takes: log(max(lets_, 1e-9)).negate().div(long).toVar(), gives: vec3(0).toVar(), runs: vec3(0).toVar(), long, over: min(thick_, r_.div(across)).toVar(), holds: wall_.mul(float(1).sub(wall_.div(max(r_, 1e-4)).mul(0.5))).toVar() };
        If(U.hot.greaterThan(0), () => { glass_.gives.assign(optics.glow(body, l_, warmth).div(max(lets_.oneMinus(), 1e-6))); if (inside) glass_.runs.assign(inside({ s: g.y, point: q })); });
        // Each coat as that light has it, in metres (at its whole strength): how much of it lies between the white and either skin, how much above and below the middle of what there is of a rod, and how much light crosses that runs in the wall round about; and how hot it is there, which may be in another piece of the way. A coat that reaches past the white
        // on both sides counts on each by what lies there (by where its middle is, as it was, all of it lay on one side, or none). And one that varies is asked for twice: just there, as wide as the white is and as far aside as it is deep, where light goes straight in and out; and for some way round, for what a skin throws back runs on in the wall for
        // several times the wall's thickness before it meets white again
        // (what a coat gives out for the light that it stops, `gives`, hardly changes with how much of it there is: it is asked for once)
        const colour = coats.map((c, j) => {
          const C = U.coats[j], { from, deep_ } = real[j], upTo_ = w => clamp(float(w).sub(from).div(deep_), 0, 1), heat_ = float(T).toVar(), per = float(g.w).toVar(), here = float(1).toVar(), round = float(1).toVar(), gives_ = vec3(0).toVar(), second = c.other ? float(0).toVar() : null, others = c.other ? float(0).toVar() : null;
          if (asks) { const middle = from.add(deep_.mul(0.5)).toVar(), p = a0.add(dir.mul(clamp(gone.add(middle.sub(g.z).mul(face).div(falls)), 0, L))).toVar(), own_ = made ? float(0).toVar() : null, g_ = inGlass(p, own_).toVar(); heat_.assign(heat ? heat(asksAt(g_, p, own_)) : own_); per.assign(g_.w);
            const r = max(length(p.xz), 1e-4).toVar(), blur = max((canes ? wide2.mul(2) : float(0)).add(abs(lies.sub(middle)).add(thick.mul(0.5)).mul(tall).mul(2)).div(r), U.sweep).toVar(), about = max(blur, tall.mul(18).div(r)).toVar();
            if (c.vary) { const [a_, b_] = saysOf(c, { turn: g_.x, s: g_.y, blur, sweep: float(0) }), [c_, d_] = saysOf(c, { turn: g_.x, s: g_.y, blur: about, sweep: float(0) }); here.assign(a_); round.assign(c_); if (c.other) { second.assign(b_); others.assign(d_); } }
            if (c.under) If(U.raised.greaterThan(0), () => { const reaches = b_ => clamp(c.under({ turn: g_.x, s: g_.y, blur: b_, on: 0 }).sub(from).div(deep_), 0, 1); here.assign(reaches(blur)); round.assign(reaches(about)); if (c.other) { second.assign(c.other({ turn: g_.x, s: g_.y, blur })); others.assign(c.other({ turn: g_.x, s: g_.y, blur: about })); } }); }
          const all = per.mul(deep_).mul(C.strength).toVar(), there = all.mul(here).toVar(), outer_ = upTo_(lies.sub(thick.mul(0.5))).toVar(), inner_ = upTo_(lies.add(thick.mul(0.5))).oneMinus().toVar(), top__ = upTo_(heart).toVar();
          If(U.hot.greaterThan(0), () => { const l = max(here, round).mul(all).mul(2.5).max(1e-6).toVar(); gives_.assign(glowOf(c, l, heat_, second).div(max(passOf(c, l, heat_, second).oneMinus(), 1e-6))); });
          // (crowded: of what of the coat the white has left room for, how much lies over the places the light comes from that one sees, and how much below)
          if (canes) If(crowd.greaterThan(0), () => { const left_ = scaled(flat_ ? whites.to(from.add(deep_).div(flat_)).sub(whites.to(from.div(flat_))).mul(flat_) : whites.to(from.add(deep_)).sub(whites.to(from)), filled).div(deep_).oneMinus().toVar(), out_ = select(front_, over_[j], over_[j].oneMinus()).toVar(); outer_.assign(mix(outer_, out_.mul(left_), crowd)); inner_.assign(mix(inner_, out_.oneMinus().mul(left_), crowd)); });
          const near_ = select(front_, outer_, inner_), far_ = select(front_, inner_, outer_), up_ = select(front_, top__, top__.oneMinus()), span_ = (a, b) => { const x = clamp(a, 0, 1e3).toVar(); return vec2(x, max(b.sub(x), 0)).mul(tall).toVar(); }, end_ = from.add(deep_);
          const upto = select(front_, span_(from.sub(top_), min(end_, heart).sub(top_)), span_(low_.sub(end_), low_.sub(max(from, heart)))).toVar(), dnto = select(front_, span_(low_.sub(end_), low_.sub(max(from, heart))), span_(from.sub(top_), min(end_, heart).sub(top_))).toVar();
          return { up: there.mul(max(up_.sub(near_), 0)), dn: there.mul(max(up_.oneMinus().sub(far_), 0)), upto, dnto, near: there.mul(near_), far: there.mul(far_), above: there.mul(up_), below: there.mul(up_.oneMinus()), here: there, round: all.mul(round).toVar(), heat: heat_, gives: gives_, other: second, others, top: top__, from, to: from.add(deep_) };
        });
        const outer_ = colour.reduce((q_, c) => max(q_, min(c.to, heart).sub(top_).mul(c.top)), float(0)), inner_ = colour.reduce((q_, c) => max(q_, low_.sub(max(c.from, heart)).mul(c.top.oneMinus())), float(0)), dims_ = exp(vec2(outer_, inner_).mul(away)).mul(sqrt(max(float(1).sub(aside.mul(aside)), 0)).mul(0.2)).toVar(), straight = select(front_, dims_, dims_.yx).toVar();
        const shown = whiteInside({ faces: side, by: by_, next, lands, aside, over, crowd, half: wide2, colour, own: theirs, near: clear(sky).toVar(), far: clear(bed).toVar(), glass: glass_, room: canes ? vec2(next.y.mul(filled ? max(filled.mul(COVER).oneMinus(), 0.1).mul(GAP / Math.max(1 - COVER, 0.1)) : GAP), low_.sub(top_).mul(tall)).toVar() : null, reach: breadth.add(0.6).mul(2 / Math.PI).div(milky).toVar(), straight, lit: sun_[0], back: sun_[1] }).toVar();
        col.addAssign(of(m => m.light).mul(shown)); lately.assign(vec4(shown, 1));
      });
    });
  };

  // ---- a ray's whole journey
  // (a ray that waits in the wall keeps in one number, from 1 to 1.49, how much the canes covered on its way there, and where between two repeats it met them)
  const keeps = b => floor(b.x.mul(63).add(0.5)).add(fract(b.y).mul(0.98)).div(64).mul(0.49).add(1), kept_ = w => { const x = w.sub(1).div(0.49).mul(64).toVar(); return vec2(floor(x).div(63), fract(x).div(0.98)); };
  let first = null;   // (how far off the first skin is that any of the pixel's rays meets)
  const journey = Fn(([eye, look, pixel]) => {
    const o = vec3(eye).toVar(), d = vec3(look).toVar(), thr = vec3(1).toVar(), col = vec3(0).toVar(), inside = bool(false).toVar(), hit = float(0).toVar();
    const wide = float(0).toVar(), spread = float(pixel).toVar(), before = canes ? vec2(0).toVar() : null, lately = canes || veil ? vec4(0).toVar() : null;
    const so = array('vec4', 4).toVar(), sd = array('vec4', 4).toVar(), st = array('vec4', 4).toVar(), waiting = int(0).toVar();
    // no light is dropped: a ray caught in the wall (totally reflected again and again) or out of bounces leaves with the
    // surroundings' average round its heading, and a reflection too faint to follow stays with the ray it came from
    const edge = float(1).toVar();   // (how far within the glass's outline the ray first met it: 0 along that, 1 well inside)
    const caught = int(0).toVar(), taken = bool(false).toVar(), gone = raised ? bool(false).toVar() : null;   // (taken: a waiting ray has been picked up and not yet followed)
    const lets = vec3(0).toVar(), gives = vec3(0).toVar(), ways = float(0).toVar(), fresh = bool(false).toVar();   // (of the ways in the wall so far: what each let through and what each gave out, added up by how much came through them, and all of that: one that ended in something black is none that light goes round in. fresh: it has just come in, and has not been thrown back yet)
    const mirror = bool(false).toVar(), last = U.bounces.sub(1).toVar(), owed = bool(false).toVar(), AGAIN = 3;   // (mirror: the ray just now is the outer skin's own mirror image, on its way out, which has a bounce of its own beyond those asked for. owed: it has met glass again, and waits its turn: then it has AGAIN bounces, even if the others have used them all up, or a hot knob that is seen in the foot has holes in it)
    Loop({ start: int(0), end: U.bounces.add(1 + AGAIN), type: 'int', condition: '<' }, ({ i: leg }) => {
      If(leg.greaterThan(last), () => { Break(); });
      taken.assign(false); const go = bool(true).toVar(), over = caught.greaterThan(U.trapped).or(leg.equal(last)).toVar(), out = raised ? over.or(gone).toVar() : over, side = select(inside, float(-1), float(1)).toVar();
      const solid_ = core?.stands ? vec3(1e9, 0, 0).toVar() : null; if (solid_) If(inside.and(out.not()), () => { solid_.assign(core.stands({ origin: o, dir: d, wide, spread })); });   // (what stands in the glass, before the skin is looked for: no farther than that)
      const range = span(o, d).toVar(), { t, found } = toSkin(shape, o, d, side, select(inside, float(1e-4), max(range.x, 5e-5)), select(out, float(-1), select(inside, solid_ ? min(solid_.x.add(5e-4), 2) : float(2), range.y)).toVar(), marches, raised && { wide, spread });
      const stops = solid_ ? inside.and(solid_.x.lessThan(t.add(4e-4))).toVar() : null; if (solid_) If(stops, () => { t.assign(solid_.x); });   // (where the glass lies against it, both are met at once)
      const stopped = bool(false).toVar(); if (core?.meets) If(inside.not().and(out.not()), () => {
        // (of a ray that has been in the glass or was thrown back by it, what goes past the solid's edge goes on; one that comes straight from the eye is hidden by it or is not: what stands before the glass is drawn elsewhere)
        const met_ = core.edged ? core.meets({ origin: o, dir: d, wide, spread }).toVar() : vec2(core.meets({ origin: o, dir: d }), 1).toVar(), share = select(hit.greaterThan(0.5), met_.y, step(0.5, met_.y)).toVar();
        If(met_.x.lessThan(select(found, t, float(1e8))).and(share.greaterThan(0.004)), () => {
          If(hit.greaterThan(0.5), () => { const q = o.add(d.mul(met_.x)).toVar(); col.addAssign(thr.mul(share).mul(core.shade({ point: q, dir: d, normal: d.negate() }))); });
          thr.mulAssign(share.oneMinus()); If(share.greaterThan(0.996), () => { stopped.assign(true); go.assign(false); });
        });
      });
      If(stopped, () => {}).ElseIf(found.not().or(out), () => {
        const wo = modelWorldMatrix.mul(vec4(o, 1)).xyz, wd = normalize(modelWorldMatrix.mul(vec4(d, 0)).xyz), caught_ = over.and(inside).toVar(), round = vec3(surroundings({ origin: wo, dir: wd, width: wide, spread: select(caught_, max(spread, 0.7), spread) })).toVar();
        // (still in the wall: the glass goes on as it has been. Each further way lets through as much as they did in the mean, and gives as much; and at the end of each, so much of the light goes out into the room (U.leaves), and the rest on. In glass and a room of one heat that is
        // that heat's own light, and in clear glass the room's)
        If(caught_.and(ways.greaterThan(1e-4)), () => { const on_ = lets.div(ways).toVar(), go_ = select(fresh, U.leaves.y, U.leaves.x).toVar(); round.assign(gives.div(ways).add(on_.mul(round).mul(go_)).div(max(float(1).sub(on_.mul(go_.oneMinus())), 0.001))); });
        col.addAssign(thr.mul(round));
        go.assign(false);
      }).ElseIf(mirror, () => {   // (it meets the glass again, as beside a neck or in a bowl: then it waits its turn with the others, unless it is weaker than asked for)
        thr.mulAssign(clamp(top(thr).sub(U.itself).div(max(U.itself, 1e-6)), 0, 1)); go.assign(false); const put = (w, way) => { so.element(waiting).assign(vec4(o, wide)); sd.element(waiting).assign(vec4(d, spread)); st.element(waiting).assign(vec4(w, way)); waiting.addAssign(1); };
        // (an image has an edge as wide as what it is seen by: that far within its outline, told by how aslant the glass is met there and how it bends, some of the ray goes by, straight out)
        if (gone) If(U.vague.greaterThan(0).and(top(thr).greaterThan(0)), () => {
          const k = skin(o.add(d.mul(t))), half = wide.add(spread.add(U.vague).mul(t)), by = smoothstep(half.mul(2), 0, dot(k.n, d).pow2().div(max(k.bend, 1))).toVar(); spread.addAssign(U.vague); If(top(thr).mul(by).greaterThan(U.faint), () => { put(thr.mul(by), 2); thr.mulAssign(by.oneMinus()); });
        });
        If(top(thr).greaterThan(0), () => { put(thr, -1); owed.assign(true); });   // (-1: outside the glass, as 0 is, and this one is owed. Light mirrored in the hollow waits outside it too, and would take what was promised)
      }).Else(() => {
        const met = bool(false).toVar();   // (this is where the pixel's ray first meets the glass)
        wide.addAssign(spread.mul(t));
        const p = o.add(d.mul(t)).toVar(), s = face(p, wide), n = s.n.toVar(), bend = s.bend.toVar();
        const spawn = (so_, sd_, sw_, ss_, way = 1) => If(waiting.lessThan(int(4)).and(top(sw_).greaterThan(U.faint)), () => { so.element(waiting).assign(vec4(so_, wide)); sd.element(waiting).assign(vec4(sd_, ss_)); st.element(waiting).assign(vec4(sw_, way)); waiting.addAssign(1); });   // (way: 1, in the glass; 0, outside it; 2, outside it and straight away from it)
        If(inside, () => { const thr0 = thr.toVar(), col0 = col.toVar(); fill(o, p, d, wide, pixel.mul(length(p.sub(eye))), spread, thr, col, spawn, before, lately); spread.addAssign(U.haze.mul(t)); const by = thr.div(max(thr0, 1e-9)).toVar(), w = top(by).toVar(); lets.addAssign(by.mul(w)); gives.addAssign(col.sub(col0).div(max(thr0, 1e-9)).mul(w)); ways.addAssign(w); }).Else(() => { If(hit.lessThan(0.5), () => { const c = abs(dot(n, d)).toVar(); edge.assign(smoothstep(0.05, 0.4, c).mul(smoothstep(0.3, 2, c.mul(c).div(max(shape.leans(s, d, c).mul(2), 1).mul(wide).mul(2))))); if (first) first.assign(min(first, t)); spread.addAssign(U.lens); met.assign(true); }); hit.assign(1); });
        if (core?.holds) If(core.holds(p), () => { col.addAssign(thr.mul(core.shade({ point: p, dir: d, normal: n.negate() }))); thr.assign(vec3(0)); });
        // (the solid takes its share, and the rest goes straight on, from behind it; but where there is no glass behind it, there is nothing for the rest to go on in, and the solid stops all of it. A look that grazed a pipe's end went on in the wall far up the pipe, where there is none, and saw whatever
        // is told of no place at all: a scrap of white hung in the bowl)
        const crosses = () => {
        const c = clamp(abs(dot(n, d)), 0.002, 1).toVar(), eta = select(inside, U.ior, float(1).div(U.ior)).toVar(), F = fresnel(c, eta).toVar();
        const back = normalize(reflect(d, n)).toVar(), bounceSpread = spread.add(wide.mul(bend).mul(2).div(max(c, 0.2))).toVar();
        If(F.greaterThanEqual(0.9999), () => { d.assign(back); spread.assign(bounceSpread); o.assign(p.sub(n.mul(1e-5))); caught.addAssign(1); fresh.assign(false); }).Else(() => {
          // (in the wall the limit fades in, over half its own height: cut off dead, faint light ended in thin closed lines drawn on the far wall. What isn't mirrored goes on through)
          const F_ = F.mul(select(inside, smoothstep(U.faint, U.faint.mul(1.5), top(thr).mul(F)), float(1))).toVar(), w = thr.mul(F_).toVar();
          const straight = raised ? inside.not().and(s.rough.greaterThan(0.5)).toVar() : null, kept = bool(false).toVar();   // (2: it goes straight out. rough: only the outer skin is, and only while something stands out of it)
          If(top(w).greaterThan(straight ? select(straight, U.faint.mul(0.25), U.faint) : U.faint).and(waiting.lessThan(int(4))), () => {
            so.element(waiting).assign(vec4(p.add(n.mul(side).mul(1e-5)), wide)); sd.element(waiting).assign(vec4(back, bounceSpread)); st.element(waiting).assign(vec4(w, select(inside, canes ? keeps(before) : float(1), straight ? select(straight, float(2), float(0)) : float(0)))); waiting.addAssign(1);
            thr.mulAssign(float(1).sub(F_)); kept.assign(met);
          });
          d.assign(normalize(refract(d, n.mul(side), eta)));
          spread.assign(spread.mul(eta).add(wide.mul(bend).mul(abs(eta.sub(1))).div(max(c, 0.2))));
          o.assign(p.sub(n.mul(side).mul(1e-5))); inside.assign(inside.not()); fresh.assign(inside); if (canes) before.assign(vec2(0)); caught.assign(0); if (gone) gone.assign(s.rough.greaterThan(0.5).and(inside.not()));   // (out by the outer skin. By the inner one it is in the hollow, with the other wall before it)
          // What the outer skin mirrors is followed before what goes in, on a bounce of its own. It is out again in that one, and is the one thing in the glass that everybody sees whole or torn: left to wait,
          // it was lost in patches wherever light that goes round in the wall had used the bounces up. So the two change places
          If(kept, () => {
            const k = waiting.sub(1).toVar(), a = so.element(k).toVar(), b = sd.element(k).toVar(), c = st.element(k).toVar(); so.element(k).assign(vec4(o, wide)); sd.element(k).assign(vec4(d, spread)); st.element(k).assign(vec4(thr, 1));
            o.assign(a.xyz); d.assign(b.xyz); spread.assign(b.w.sub(U.lens.mul(U.mirrors.oneMinus()))); thr.assign(c.xyz); inside.assign(false); if (gone) gone.assign(c.w.greaterThan(1.5)); mirror.assign(true); last.addAssign(1);
          });
        });
        };
        if (stops) If(stops, () => { const past_ = p.add(d.mul(solid_.z.add(2e-5))).toVar(), takes_ = select(solid_.y.lessThan(0.996).and(skin(past_).d.greaterThan(1e-4)), float(1), solid_.y).toVar(); col.addAssign(thr.mul(takes_).mul(core.shade({ point: p, dir: d, normal: n.negate() }))); thr.mulAssign(takes_.oneMinus()); o.assign(past_); }).Else(crosses); else crosses();
        If(top(thr).lessThan(0.004), () => { go.assign(false); });
      });
      If(go.not(), () => {
        If(waiting.equal(int(0)), () => { Break(); });
        // the brightest of those that wait: taken in turn, the outer skin's own reflection, the first to be put by, would come last, and be
        // lost in ragged patches wherever flakes and bounces in the wall had used up the legs. (And when the bounces are gone and one is still owed some, that one)
        const due = owed.and(leg.equal(last)).toVar(), worth = w => { const q = st.element(w); return select(due.and(q.w.lessThan(-0.5)), float(1e9), top(q)); };
        waiting.subAssign(1); const k = waiting.toVar(), most = worth(waiting).toVar();
        Loop({ start: int(0), end: waiting, type: 'int', condition: '<', name: 'w' }, ({ w }) => { const v = worth(w).toVar(); If(v.greaterThan(most), () => { most.assign(v); k.assign(w); }); });
        const a = so.element(k).toVar(), b = sd.element(k).toVar(), c = st.element(k).toVar(); so.element(k).assign(so.element(waiting)); sd.element(k).assign(sd.element(waiting)); st.element(k).assign(st.element(waiting));
        o.assign(a.xyz); wide.assign(a.w); d.assign(b.xyz); spread.assign(b.w); thr.assign(c.xyz); inside.assign(c.w.greaterThan(0.5).and(c.w.lessThan(1.5))); if (canes) before.assign(select(inside, kept_(c.w), vec2(0))); if (gone) gone.assign(c.w.greaterThan(1.5)); caught.assign(0); fresh.assign(false); taken.assign(true); mirror.assign(false); If(c.w.lessThan(-0.5), () => { owed.assign(false); last.assign(max(last, leg.add(AGAIN))); });
      });
    });
    // whatever still waits when the bounces run out, the ray just picked up among it, is let go with what this pixel's light did find:
    // dropped, it would leave black crumbs
    const left = select(taken, thr, vec3(0)).toVar(); Loop({ start: int(0), end: waiting, type: 'int', condition: '<' }, ({ i }) => { left.addAssign(st.element(i).xyz); });
    col.divAssign(max(float(1).sub(min(left, 0.92)), 0.08));
    // along an outline the skin mirrors whatever stands beyond it, a fire even, in a line thinner than a pixel: held to what the picture can show, or
    // it breaks into beads. (Told by how aslant the skin is met there; and where it bends as sharply as a lip does, and all of that lies within a pixel, by how many pixels within the outline it is, which its bend that way says: `leans`)
    const most = U.bright.mul(mix(0.35, 3, edge)); col.divAssign(dot(col, vec3(0.2126, 0.7152, 0.0722)).div(most).max(1));
    return vec4(col.mul(hit), hit);   // (a ray that met no glass leaves the scene as it is)
  });

  // (what is askew, where it stands now; tipped too far, one height would hold two places of the glass)
  const now = () => { if (!askew) return null; const a = { ...askew, from: U.askew.from.value }; rise.value = tipped(field.profile, a); if (rise.value * 1.5 >= askew.to - askew.from) throw new Error(`createGlass: askew folds the glass over itself: glass this wide can be tipped by ${(Math.hypot(...askew.tip) * (askew.to - askew.from) / rise.value / 1.5).toFixed(2)} over ${askew.to - askew.from} m, no more`); return a; };
  const moving = made ? movingHull() : null, fit = () => { if (!moving) throw new Error('createGlass: fit() is for a piece being made'); moving.fit(field.profile, warp, sag, now()); }; if (moving) fit();
  const mesh = new THREE.Mesh(moving ? moving.g : hull(field.profile, warp, sag, now()), null);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: deep, fog: false, toneMapped: false });
  material.blending = THREE.CustomBlending; material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor; material.blendSrcAlpha = THREE.OneFactor; material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  material.outputNode = Fn(() => {
    const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.toVar(), ray = positionLocal.sub(eye).toVar(), look = normalize(ray).toVar();
    const dx = dFdx(ray).div(length(ray)).toVar(), dy = dFdy(ray).div(length(ray)).toVar();
    const px = dx.sub(look.mul(dot(dx, look))).toVar(), py = dy.sub(look.mul(dot(dy, look))).toVar(), pixel = max(length(px), length(py)).mul(0.5).toVar();
    // (samples far brighter than the picture can show are weighed down, or one of them would decide a whole pixel's edge)
    const sum = vec4(0).toVar(), light_ = vec3(0).toVar(), weight = float(0).toVar(); if (deep) first = float(1e9).toVar();
    Loop({ start: int(0), end: U.samples, type: 'int', condition: '<' }, ({ i }) => {
      // the samples of a pixel: a low-discrepancy sequence, which `jitter` may shift every frame
      const j = fract(vec2(0.7548777, 0.5698403).mul(float(i)).add(U.jitter).add(0.5)).sub(0.5);
      const c = journey(eye, normalize(look.add(px.mul(j.x.mul(1.4))).add(py.mul(j.y.mul(1.4)))), pixel).toVar(),   // (a little past the pixel's own square, so a thread too fine to draw melts away instead of breaking into dashes)
        w = c.w.div(top(c.xyz).div(U.bright).add(1)).toVar();
      light_.addAssign(c.xyz.mul(w)); weight.addAssign(w); sum.addAssign(c);
    });
    const cover = sum.w.div(float(U.samples));
    if (deep) { const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(modelWorldMatrix.mul(vec4(eye.add(look.mul(min(first, 1e3))), 1)))); depth.assign(select(cover.greaterThan(0), clip.z.div(clip.w), float(1))).toStack(); }
    return vec4(light_.div(max(weight, 1e-6)).mul(cover), cover);
  })();
  mesh.material = material; mesh.frustumCulled = false;
  return { mesh, material, U, field, optics, fit, parts: { coats, canes, veil, flecks, relief, raised, askew, cased, draws, U } };   // (parts: for daedala/solvers/glasscaustics)
}
