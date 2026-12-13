# Scrubbable destruction

![A Doric porch collapsing in a desert: the right half of the front row shatters and roof slabs tumble off in a cloud of dust](thumbnail.jpg)

A Doric porch, six columns by three on a stepped platform, built stone by stone with Daedala's hard-surface ops. Each of its
178 stones is cut into Voronoi pieces, and a 10-tonne boulder is thrown into the front row at 31 m/s. The rigid solver
runs the collapse: a stone's pieces are glued into one body and break off when pushed hard enough, and the stones rest on
each other unglued, as dry masonry does. The bake keeps every piece's motion, 15 frames a second for 8 seconds. The page
places each piece in the vertex shader from those frames, so time is a slider that runs both ways, from reverse through
slow motion. Dust rises where glue breaks and where pieces hit hard.

## Run it

- **From the Daedala console:** open the example. Its first view bakes the data, then builds and serves the page.
- **By hand**, from this folder:

  ```sh
  daedala bake                  # node bake.mjs: writes web/public/data/ (about 30 s from an empty cache)
  npx vite build web            # the static page in web/dist/
  npx vite web                  # or a dev server on http://127.0.0.1:4443/
  ```

  `daedala test scenes` runs the checks (about 30 s from an empty cache).

The page needs WebGPU (current Chrome or Edge, Safari 26). URL options: `?t=1.4` freezes time there,
`?cam=x,y,z,tx,ty,tz[,fov]` places the camera (and stops the tour), `?shot` hides the text and controls, `?dust=0`,
`?mb=0` (no motion blur), `?ao=0` (no screen-space ambient occlusion), `?el=` and `?az=` move the sun.

## How it is made

**Model** (`scenes/temple.ts`, the shapes in `scenes/lib.ts`). Every stone is a closed solid of its own, and convex
apart from what is cut into its faces, because the solver collides each piece as its convex hull:

- Blocks are prisms from their profiles (`generate`), with every edge rounded by `bevel` (2 cm, three faces across).
  These are the platform's three courses, the abaci, the architrave (mitred at the corners), the cornice (with an
  inclined soffit, its joints halfway between the architrave's), the pediment walls, the raking cornices and the roof
  slabs.
- The frieze is a course of blocks. `boolean` cuts the triglyphs' V grooves (two full and two half) and the metopes'
  recess into them, then `bevel` rounds the grooves too. The blocks go to the booleans in two sets that never touch:
  a boolean would fuse blocks that share a face.
- The column drums are lofted from a twenty-flute outline: each flute is an arc meeting its neighbours at a sharp arris.
  The shaft tapers with a slight swelling (entasis), and every drum is chamfered at its joints. Each echinus is a lathe
  of the classic profile, with its necking rings.
- No uv unwrap: the page textures the marble in 3D, from where each point sat in the intact temple, so the pattern runs
  on unbroken through the cut faces. An unwrap would not survive the cuts (fracture keeps no attributes) and would leave
  seams there.
- The roof slabs lie on ledges inside the raking cornices. The pediment walls are deep enough that the raking cornices'
  weight sits over them. With a thinner wall the raking cornice topples off when the temple settles.

**Simulation** (`scenes/collapse.ts`):

- `fracture` (node `cut`) cuts each stone into Voronoi pieces from seeds of our own (`seeds`). The seeds are spaced out, so there are
  no slivers. A drum-sized stone gets `piecesPerStone` of them, bigger stones more, and up to three times as many near
  the boulder's line of flight: 1,806 pieces in all.
- The `pieces` node (generate, `tidyCode`) merges each piece's coplanar triangles and re-triangulates each flat region from its corners.
  Each later Voronoi plane re-cuts the caps the earlier ones made, so `fracture` alone gives 1.58 M triangles; after
  `tidy` there are 227 k, and every piece is still closed.
- The solver gets only each piece's extreme points in 42 directions (`hull_points`). Its hull is the piece's own to
  within a centimetre, and the run's frames stay small.
- `rigid` (Rapier), with friction 0.85, restitution 0.12, a 2 mm gap,
  marble at 2,700 kg/m³, the boulder (from `stone`) at 7,800 kg/m³. The platform and the ground are static. 30 steps a
  second with ten substeps each; 15 frames a second are kept.
- The temple first settles for a second, with glue that never breaks. The gap shrinks every collision shape, so each
  stone first drops a millimetre or two onto the one below. In the real run, that drop would knock glue loose
  everywhere at once.
- Then two runs start from the settled temple: it left alone for 4 s (the check that it stands), and the throw, for 8 s.
- `glueStrength` (default 1 MN) is the force at which a piece breaks off its stone. The heaviest static contacts are
  about 450 kN: at 400 kN the loaded columns crack under the temple's own weight, and from 500 kN it stands. A falling
  block or the boulder pushes far harder than either.

**Weathering** (`scenes/weather.ts`): `occlusion` measures, on the pieces' outer faces, ambient occlusion within 2.5 m
and shelter (how much of the sky straight above is hidden), against the intact temple and the ground. The bake turns
these into the grime the marble shader uses. Grime gathers where rain does not reach, near the ground and in blotches.

**Field stones** (`scenes/field.ts`): eight loose stones from `stone` (pebbles, boulders, flat and blocky stones),
thinned by `reduce` to about 240 triangles each. The page scatters 700 of them round the temple.

**Bake** (`bake.mjs`) cooks the scenes and writes `web/public/data/` in the formats the page reads:

- `mesh_pos`, `mesh_nrm`, `mesh_col`, `mesh_piece`, `mesh_idx`: each vertex in its piece's frame. Its normal carries
  flags: a cut face, the boulder, the platform. Its colour holds ambient occlusion, grime and its stone's tint.
- `pivot`.
- `xf_disp`, `xf_quat`: each piece's displacement and rotation per frame, as half floats. They are fitted exactly from
  three of its hull points.
- `dust`: emitters with position, start time, velocity and size.
  - A piece breaks off when it stops moving with every other piece of its stone. Its cut faces then shed emitters by
    area, puffing out along their normals.
  - A hit is a jump of more than 2.5 m/s in a piece's velocity between frames, beyond what gravity adds. It throws a
    ring of emitters out along the ground, more for harder hits and bigger pieces.

Normals are per corner. A wide flat region is shaded flat. Narrow facets (bevel strips, flutes, the echinus's bands)
take the mean of the distinct planes round each point, each plane counted once.

**Page** (`web/src/main.js`, with the shared shell `web/src/shell.js`): three.js WebGPU. A vertex shader reads each
piece's frame pair from the transform textures and blends them, so any time is one texture read.

- Marble: veined, honey-weathered, streaked where grime runs down. Cut faces are clean, sugary stone; the boulder is
  basalt.
- A procedural sky with clouds and hazy hills, a desert ground strewn with the field stones, sun shadows (4096 px,
  filtered).
- Puffs of dust and ballistic grit, both closed-form in time so they scrub too.
- GTAO, per-piece motion blur from the baked velocities, bloom and a vignette.

**Controls:**

- **Play/Pause** (or the space bar) and **Replay**.
- **Time**: drag it anywhere in the 8 s.
- **Speed**: from full speed in reverse through stopped to full speed forward. Slow motion also shortens the motion
  blur's shutter.
- **Dust** on or off.
- **Tour**: a slow orbit round the porch. Dragging the view stops it; a double-click starts it again.


## Change it

- **Params** (`daedala params`; the console's params view, or `daedala params set name=value`, then `daedala bake`):
  - `boulderSpeed` (m/s, default 31): at 20 m/s, 218 pieces break off instead of 333.
  - `glueStrength` (N, default 1,000,000): lower glue brings more down. At 500 kN the temple still stands, and the throw
    breaks 726 pieces free and brings down 51 % (333 and 39 % at 1 MN). At 400 kN or less the temple falls by itself,
    and the standing check fails.
  - `piecesPerStone` (default 8): more pieces, finer rubble, more data.
- **The temple's plan** (column spacing, drum count, flutes, heights, overhangs) is at the top of `scenes/lib.ts`. Keep
  stones convex, and keep each stone's centre of mass over what it stands on.
- **The throw** (start, direction, size) is `BOULDER` in `scenes/lib.ts`. The solver settings are `SIM` in
  `scenes/collapse.ts`.
- **The dust rules** (break-off density, hit threshold) are in `bake.mjs`. The look is in `web/src/main.js`.

## Checks

`daedala test scenes`, 14 checks:

- **temple.ts**: every stone and the platform closed and manifold, 178 stones, the porch's width and apex height.
- **collapse.ts**:
  - the cut keeps every stone's volume (to 1e-3), with one part per stone and no empty cells;
  - the tidied pieces are still closed and manifold, with at most a quarter of the triangles;
  - the seeds lie inside their stones;
  - the hull points stay small, and the boulder is its size;
  - **the temple stands when left alone**: in 4 s nothing breaks off, every body is asleep at the end, and nothing
    moves 2 cm;
  - **the throw brings the front down**: more than 200 pieces break off, more than a quarter move half a metre and
    more than 15 % fall 2 m. The boulder is stopped, and nothing goes through the ground.
- **weather.ts**: occlusion and shelter in range.
- **field.ts**: the field stones stay light (under 300 triangles each) and the right size.
- **fracture-ball.ts**: the small second scene, a stone ball cut into 28 Voronoi pieces and pulled apart so the cuts
  show. It checks that the pieces are closed and keep the ball's volume.

## Bake time and data

- The bake takes about 30 s from an empty cache on an M-series Mac mini, and about 4 s when only the bake script
  changed.
- It writes 13.2 MB:
  - 1,808 pieces (the platform, 1,806 temple pieces, the boulder);
  - 293 k vertices and 250 k triangles;
  - 121 frames of transforms (3.5 MB);
  - 14 k dust emitters;
  - eight field stones.
- The project's cache (`.daedala/`, git-ignored) holds about 270 MB after a bake and the tests. Most of it is the
  fracture's raw output and the run's frames.

## Files

| | |
|---|---|
| `daedala.json` | the manifest: scenes, the bake, outputs, params, the page, the thumbnail |
| `scenes/lib.ts` | the plan and dimensions, the stones' outlines, and the code of the generate nodes (prisms, drums, echinus, seeds, tidy, hull points) |
| `scenes/temple.ts` | the model and its checks |
| `scenes/collapse.ts` | the pieces, the boulder, the settle, the standing and collapse runs, their checks and params |
| `scenes/weather.ts` | ambient occlusion and shelter |
| `scenes/field.ts` | the desert's loose stones |
| `scenes/fracture-ball.ts` | a small second scene: a stone ball cut into Voronoi pieces |
| `bake.mjs` | cooks the scenes and writes `web/public/data/` |
| `web/index.html`, `web/vite.config.js` | the page (port 4443) |
| `web/src/shell.js` | the shared example shell: renderer, camera, about card, loading, controls, tour |
| `web/src/main.js` | this page |
| `thumbnail.jpg`, `README.md`, `CREDITS.md` | |
