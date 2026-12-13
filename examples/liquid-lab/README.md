# Liquid Lab

![A dam-break surge in a glass test tank](thumbnail.jpg)

Daedala's water in 3D, solved live in the page on the GPU. Five scenes: a dam break in a glass test tank (a column of water
released by a gate surges round a concrete block and up the far wall), two jets arcing into a shallow pool, three wooden crates
floating at the draft Archimedes gives them, a notch cut into a sea cliff with the open sea's swell running into it, and a
pier's seaward pile in swell. Each can be drawn as a smooth surface (refraction, depth tint, spray and foam), as a mesh the GPU
builds every frame, or as the particles themselves. The dam break, the notch and the pier can also play a short baked run, for
machines that cannot run the solver live.

## Run it

- **From the Daedala console:** open Liquid Lab. The first view bakes it (about a minute and a half) and builds the page.
- **By hand, from this folder:**
  ```sh
  daedala bake                 # or: node bake.mjs
  npx vite build web           # the static page in web/dist (or: npx vite web, live reload on 127.0.0.1:4447)
  ```

The page needs WebGPU (current Chrome and Edge, Safari 26). The live scenes want a recent GPU; the baked runs play anywhere the
page opens. URL options: `?scene=dam|jet|float|notch|pier`, `?view=surface|mesh|particles`, `?mode=baked`, `?dx=` (the cell, m),
`?jet=`, `?swell=`, `?period=`, `?shot` (no text or controls), `?t=` (run to that time and hold), `?cam=x,y,z,tx,ty,tz`,
`?notour`.

## How it's made

**Models** (`scenes/lib.ts`, `scenes/tank.ts`, `scenes/notch.ts`, `scenes/pier.ts`): all Daedala ops, no files from elsewhere.

- The tank (floor, concrete walls with coping, glass, steel frame, the dam's gate and its guides, the jets' standpipes, the
  crates): `generate` with the modelling kit (rounded boxes, tubes along a Bézier bend).
- The dam's concrete block: `box`, then `bevel`; its signed-distance volume (`sdf`) is the solver's obstacle.
- The sea cliff: a rock face from `generate` (beds set back in ledges, vertical joints, a cove curving out to headlands, noise
  at three scales, the crest worn back), the slot cut out of it by `boolean` with a rough cutter of its own; boulders at its
  foot from the `stone` op. Their union as an `sdf` is the notch's obstacle.
- The pier: piles turned on the kit's lathe, caps, stringers, planks, kerbs, rail and bracing as planed timbers; the seaward
  pile's `sdf` is the pier's obstacle.

**Simulation:** Daedala's `liquid` op headless for the checks and the bake, and the same solvers live in the page:

- `daedala/solvers/liquid`: particles on a staggered grid (APIC), a multigrid-preconditioned pressure solve, a sub-cell free
  surface, the volume kept; jets, obstacles from signed-distance volumes.
- `daedala/solvers/liquid-whitewater`: spray, foam and bubbles where it churns and breaks.
- `daedala/solvers/liquid-rigid`: the crates as Rapier bodies pushed by the water's own pressure.
- `daedala/solvers/liquid-ocean` and `daedala/solvers/ocean`: the notch's and the pier's boxes set into the open sea (a JONSWAP
  wind sea and a swell), their sides taking the waves in and letting them out, a relaxation zone holding their level.
- `daedala/cache`: the baked runs, written by the liquid op's `cache` setting and played by `createCachePlayer`.

**Page** (`web/src`): `main.js` (scenes, views, the panel), `tank.js` (the tank's three scenes), `sea.js` (the notch and the
pier, the drawn sea round the region), `water.js` (the three views), `look.js` (sky, sun, materials, the picture), `shell.js`
(the shared example shell). The surface is `daedala/solvers/liquid-surface` (made in screen space from the particles), the
mesh `daedala/solvers/liquid-mesh`; reflections in screen space and temporal anti-aliasing over it. The sea is Daedala's ocean
drawn on a wide displaced grid, the region drawn over it where its water stands clear (cut away in the notch's slot). Tiles,
concrete, glass, rock and timber are TSL materials, no textures.

## Change it

The params (`daedala params`, `daedala params set name=value`, then `daedala bake`; the page's sliders set the same values for
the live run):

| param | default | what |
|---|---|---|
| `tankDx` | 0.04 m | the tank's cell (dam break, jets, crates); halving it is eight times the work |
| `jetSpeed` | 3 m/s | both jets |
| `notchSwell`, `notchPeriod` | 1.0 m, 8 s | the swell at the notch (on a fresh 10 m/s wind sea) |
| `notchDx` | 0.1 m | the notch's cell |
| `pierSwell`, `pierPeriod` | 1.4 m, 9 s | the swell at the pier |
| `pierDx` | 0.09 m | the pier's cell |

The layout (tank size, the column, the block, the nozzles, the crates, the cliff and slot, the boulders, the pier's bents) is
`scenes/lib.ts`; the bake writes it into `data/meta.json` and the page reads it from there. The baked runs' length, frame rate
and what of the water they keep are `BAKED` in `bake.mjs`.

Page controls: the five scenes; surface, mesh or particles; live or baked; slow motion (live); jet speed (live, the jets);
"release again" (the dam), "toss the crates" (the crates); swell height and period and the cell (they restart the run); the
tour (a slow orbit; dragging stops it, a double-click starts it again).

## Checks

`daedala test scenes` (about two minutes from an empty cache, seconds after):

- **Dam break** (`scenes/dam.ts`): no particle is lost but the 1.5 % that spill over the far wall's rim (the run-up reaches
  the open top); the volume the water fills stays within 1 % of the start, less what spilled; the front runs between a
  still-water wave's speed and Ritter's, 1.41 c0 (c0 = sqrt(g h0)); it reaches the far wall within 0.8 s and runs up it higher
  than the column stood.
- **Jets** (`scenes/jets.ts`): the near jet's stream falls on its parabola (mean 1 cm off, spread 3 cm over a stream 12 cm
  across); every particle the jets add is there at the end.
- **Crates** (`scenes/float.ts`): each settles at its Archimedes draft in water raised by what the three displace (within
  6 mm), flat.
- **Notch** (`scenes/notch.ts`): the cliff and boulders are closed and the slot goes through; the sea reaches the back of the
  slot; in front of the cliff the region's mean level holds to the sea's (wave gauges 1.7 m off the face: 11 mm and 9 mm
  over, Hs 1.34 m; the bound is 3 % of Hs); what came in, what the zone added and took away and what went out add up to what
  the box gained, and its volume over the last period is within 5 % of the first's (0.4 %); the seaward side meets the sea
  (28 % of its rms off it: the cliff's reflection runs back out through it). In the slot the water stands 9 cm over the sea
  on average, pumped in by the swell.
- **Pier** (`scenes/pier.ts`): the pile is closed; the mean level holds to the sea's (5 mm, Hs 1.66 m); the volumes in and out
  balance to 0.3 % of what passed through; every side meets the sea (5 % of its rms).
- **Tank** (`scenes/tank.ts`): the parts stand round the liquid's box; the block is closed and its sdf has an inside.

At sea the op's own mean level (over the box's columns clear of the zone) is checked at the pier, where nothing stands in the
way, but not at the notch: there those columns run up the cliff face, and the top of a sheet of water on the rock is not the
water's level. The op's flux balance compares the box's volume at two instants, so in seas of Hs 1.3 m over a box 4 m across
it is mostly the waves' phase; the notch is checked on the period averages instead.

## Bake time and data

`node bake.mjs` from an empty cache: about 95 s on this machine (the models and volumes 10 s, the three baked runs 85 s);
seconds after. It writes 38 MB to `web/public/data`: the models 4.4 MB (glTF), the solver's volumes 2.5 MB, the baked runs
32 MB (the dam break 20 MB, the notch 7 MB, the pier 5 MB). A scene loads its models first (0.2 to 4.3 MB); a baked run streams
as it plays.

The baked dam break is coarser than the live one (a 5.5 cm cell, 15 frames a second, the water within 0.4 m of the top of its
column): a cache stores about 8 bytes a particle and the live 4 cm run has 150,000, 1.2 MB a frame. So for its first few
tenths of a second the baked column's foot is missing (its top 0.4 m is kept).

## Files

```
daedala.json        the manifest
bake.mjs            cooks the scenes, writes web/public/data/ (models, volumes, baked runs, meta.json)
scenes/lib.ts       the layout and the models' code (tank, cliff, slot, pier)
scenes/tank.ts      the tank, the block and its sdf
scenes/dam.ts       the dam break and its checks
scenes/jets.ts      the jets and their checks
scenes/float.ts     the floating crates and their checks
scenes/notch.ts     the cliff, slot, boulders and the notch at sea, with checks
scenes/pier.ts      the pier and the pile in swell, with checks
web/index.html, web/vite.config.js, web/src/*.js   the page
thumbnail.jpg       1280 x 720, from the built page
CREDITS.md
```
