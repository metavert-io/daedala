# Sand figure

![A figure of sand sitting with its knees drawn up on rippled dunes, its back streaming away downwind](thumbnail.jpg)

A person sitting on rippled sand, knees drawn up and arms round them, made of 67,786 simulated sand grains. A release front
sweeps through the body from the back forward: each grain is held in the figure's shape until the front reaches it, then
falls as dry sand under Daedala's MPM solver while a turbulent gust carries the lighter grains downwind. The sand settles
into a long, low pile, and then every grain flies home along a swirl and the figure builds itself again, on a loop. The
page draws each simulated grain as fifteen (about a million in all), lit by a low warm sun with a shadow map of the grains
themselves, and lets you knock grains loose by dragging through the figure or the pile.

## Run it

From the Daedala console: open the example (`/view/sand/`); the first view bakes it and builds the page.

From this folder:

```sh
daedala bake                 # or: node bake.mjs   (about 2.5 minutes from a cold cache; seconds after that)
npx vite build web           # the static page in web/dist
npx vite web                 # or a dev server on http://127.0.0.1:4444/
```

URL options: `?shot` (no text or controls), `?t=<s>` (the loop frozen at that time), `?cam=x,y,z,tx,ty,tz`, `?notour`,
`?az=<deg>&el=<deg>` (the sun), `?grains=<n>` (how many grains to draw, default a million), `?grain=<m>` (their radius),
`?dust=<0..0.03>`.

## How it's made

**Model** (`scenes/figure.ts`, shapes in `scenes/lib.ts`). The figure is blocked in from SDF-style shapes on a hand-placed
skeleton, all in one `generate` node: round cones from joint to joint (spheres at both ends joined by the cone tangent to
both: thighs, shins, arms, neck, a tapered trunk), ellipsoids for the seat, ribcage, belly, head, jaw, calves and shoulders,
and flattened cones for the feet and hands. Each shape is its own closed mesh. Two `remesh` nodes in voxel mode join them:
the first grows the union by 3 cm, the second shrinks it back by the same, which leaves rounded fillets where limbs and
trunk meet (a morphological closing), as one closed surface of about 60,000 triangles. `normal` gives it point normals.

**Grains** (`scenes/grains.ts`). An `sdf` volume of the figure (7 mm cells) is the inside test: a `generate` node walks a
jittered lattice at the grain spacing (1.05 cm, eight grains to a solver cell, as `fill` does) and keeps the points inside
and above the floor, with each grain's depth below the surface and the surface normal over it (the gradient of the volume).
A `wrangle` then scores every grain for the release front (height up the figure, distance from the back toward the toes,
a little the far side before the near one, two scales of noise so whole limbs go at once and the edge is ragged, the skin
before the core), ranks the scores and eases the ranks into release times over the sweep (slow at both ends, fastest
midway). It also gives each grain its own drag toward the wind (fine dust carried far, coarse grains dropping) and the
material, sand.

**Simulation** (`scenes/collapse.ts`). Daedala's `mpm` solver: MLS-MPM on the GPU, dry sand (friction 0.62), a Coulomb floor
with friction 1, grains held as solid until their `release` time, and a gust along +x (3.8 m/s by default, 0.4 m/s
upward) with turbulence, none within 6 cm of the ground and full from 45 cm, fading in and out over 0.75 s and ending a
second after the last grain lets go. Cell 2.1 cm, 48 steps a second of 104 substeps (the solver's stability limit for
sand at that cell size), 5.5 s, recorded at 12 frames a second. A `generate` node (`pile`) measures the run for the checks.

**Page** (`web/src/main.js`).
One compute pass places every drawn grain each frame: from its simulated parent's track (Catmull-Rom between baked frames,
each drawn grain lagging its parent by a fraction of a frame so falling sand streaks), with a jitter of its own that keeps
surface grains inside the skin at rest and spreads them in the air; in the re-form phase it flies each grain home, from
the seat up, running in along the ground and then climbing in a tightening spiral round the figure's axis. Grains near the
pointer leave the track and run a small live simulation (gravity, a noisy wind, the floor), then ease back. Shading: a
hand-rolled shadow map rendered from the grains themselves with soft transmission through the first centimetres of sand;
grains in the figure take the sculpted surface's normal, landed grains the final pile's smoothed surface normal (from a
height map of the last frame), airborne grains are lit as tiny spheres and glow when back-lit; a few grains glint; the
airborne sand is drawn a second time as faint additive dust. The floor is procedural TSL: wind ripples across the gust,
grain speckle and glints, a pool of raking light falling to black. A slow orbit (the tour) runs until you take the camera.

## Controls

- **time**: scrub the whole loop (stand, collapse, pile, re-form); moving it pauses, **play** resumes.
- **speed**: playback rate, 0.1x to 2x.
- **sun**: the key light's direction round the figure (its shadows and the back-lit glow move with it).
- **dust**: how much lit haze the airborne sand carries.
- **again**: back to the start of the loop. **tour**: the slow orbit on or off (double-click also resumes it).
- **drag** through the figure or the pile to knock grains loose.

## Change it

Params (`daedala params set name=value`, or the console's params view; then bake again):

| param | default | what it does |
|---|---|---|
| `gust` | 3.8 | mean speed of the gust along +x (m/s) |
| `turbulence` | 2.6 | strength of the gust's eddies (m/s) |
| `sweep` | 3.6 | seconds the release front takes to cross the figure; the run lasts 0.3 s + sweep + 1.6 s |
| `spacing` | 0.0105 | distance between simulated grains (m); the solver cell is twice this. 0.008 gives about 150,000 grains, a longer bake and about 2.3 times the data |

To change the figure's pose or proportions, edit `FIGURE_SHAPES` in `scenes/lib.ts` (joint positions in metres, the figure
facing -x; `both()` mirrors a limb with small differences). The release front's weights are in the `timed` wrangle in
`scenes/grains.ts`; the container, frame rates and timing in `scenes/lib.ts`. The page's light, timeline and re-form
choreography are at the top of `web/src/main.js`.

## Checks

`daedala test scenes` (about 2.5 minutes cold, a second or two when cached; it shares the bake's cache):

- `figure_closed`: the joined surface is closed (no open or non-manifold edges).
- `figure_size`: it sits on the ground and is a seated person's height (1.0 m).
- `figure_volume`: the `sdf` op's inside volume is a person's (0.079 m³).
- `fill_keeps_volume`: the lattice holds as much sand as the volume counts inside the figure (within 3% at its own cells,
  2% after the floor cut), every depth is positive.
- `release_in_sweep`: every release time is inside the sweep, and the head goes more than a second after the seat.
- `mass_kept`: every MPM particle (equal mass) is alive at the end, and every frame was recorded.
- `held_until_released`: across all frames, grains whose release time has not come have not moved at all (over 1.6
  million checks).
- `figure_gone`: by the end more than 90% of the grains have moved more than 5 cm (the rest are the bottom of the seat),
  fewer than 2% stand above 30 cm, and the pile's top is below 45 cm.
- `at_rest`: the sand's mean speed over the last frame is under 5 cm/s.
- `pile_at_repose`: the pile's surface slopes (95th percentile over 4 cm cells) stay under 0.9: sand cannot stand much
  steeper than its friction (the solver's sand is tan 32 degrees = 0.62; the run measures about 0.65).
- `blown_downwind`: the sand's mean drift is downwind (+x), and no grain reaches the container's walls.

## Bake and data

About 2.5 minutes from a cold cache on an Apple-silicon Mac mini (154 s: the MPM run 84 s, the figure's two voxel
remeshes 65 s, the sdf 4 s), seconds after that. The data is 18.5 MB:

- `positions.bin` 18.2 MB: uint32 per grain per frame, x 11 bits, y 10 bits, z 11 bits over the run's box (under 1 mm of
  rounding), 67 frames;
- `normal.bin` 0.27 MB: the surface normal over each grain (int8 x 3) and its depth (uint8, 12 cm full scale);
- `release.bin` 68 kB: release order (uint8);
- `meta.json`: counts, timing, the boxes, the run's settings and the total byte count for the loading bar.

## Files

- `daedala.json`: the manifest (scenes, the bake, outputs, params, page, thumbnail).
- `scenes/lib.ts`: the figure's shapes, the container and the timing.
- `scenes/figure.ts`: the figure (generate, remesh, normal) and its checks.
- `scenes/grains.ts`: the grains and their release times (sdf, generate, wrangle) and their checks; the `spacing` and
  `sweep` params.
- `scenes/collapse.ts`: the MPM run and the pile's measurements (mpm, generate) and their checks; the `gust` and
  `turbulence` params.
- `bake.mjs`: cooks the scenes and writes `web/public/data/`.
- `web/index.html`, `web/vite.config.js` (port 4444), `web/src/shell.js` (the examples' shared page shell),
  `web/src/main.js` (this page).
- `thumbnail.jpg`, `CREDITS.md`.
