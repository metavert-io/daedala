# Wind tunnel

![Smoke streaks flowing past a glossy black twisted sculpture and breaking into a gold turbulent wake](thumbnail.jpg)

A wind tunnel round a sculpture. Air comes in at 2 m/s past a lacquered band twisted into a figure of eight on a stone
plinth, and leaves a turbulent wake behind it. Daedala's smoke solver computes the air once, at bake time, and stores it as a
loop of 3D velocity slices. The smoke is not stored: about 1.5 million particles are released upstream in threads and
carried through the stored air by a WebGPU compute pass every frame. They slide along the sculpture, kept out of it by its
distance field, and are drawn as streaks: cool blue in the free stream, gold where the air has been turning. The floor is
polished and mirrors the scene.

## Run it

From the Daedala console, open the example: the first view bakes it and builds the page. Or, in this folder:

```sh
daedala bake            # node bake.mjs: writes web/public/data/ (one to two minutes, 8.5 MB)
npx vite build web      # the page, into web/dist/ (static; the console serves it at /view/wind/)
npx vite web            # or a dev server on http://127.0.0.1:4441/
```

`node bake.mjs model` rewrites only the sculpture's files, which is quick while you reshape it. The tunnel's slices then no
longer match the sculpture until the next full bake.

The page's URL options: `?shot` (no text or controls), `?t=<s>` (the clock frozen at that time), `?cam=x,y,z,tx,ty,tz`,
`?notour`, `?tour=<s>` (start the tour there), `?slices=1` (show the baked field), `?n=<millions>` (particles).

## How it's made

**Model** (`scenes/sculpture.ts`). The sculpture is a band of soft-cornered section (a superellipse) drawn along a figure
of eight: a small loop it stands on, and a big loop above that turns 50 degrees about the vertical as it rises. The two
strands pass just in front of and behind each other where they cross. `generate` builds it from the modelling kit as two
capped halves, so neither half crosses itself. A voxel `remesh` grown by 3 cm joins them into one closed surface, and a
second one shrunk by 3 cm brings it back with smooth fillets at the crossing. An isotropic `remesh` evens the triangles
out. The plinth is a drum lathed with a rounded rim (`generate`, `kit.lathe`). `occlusion` measures the sky each point
sees, against the floor and each other. `sdf` makes their signed-distance volume (2.5 cm cells).

**Simulation** (`scenes/tunnel.ts`, `plugins/windtunnel.js`). Daedala's smoke solver (`daedala/solvers/smoke`: stable
fluids on a staggered grid, MacCormack advection, Jacobi pressure iterations) runs as a wind tunnel. Air comes in through
the x-min face at the wind speed and leaves through the x-max face and the open top. The box is 9.5 x 5 x 5 m in 4 cm
cells (3.7 million). The sculpture's `sdf` makes the solid cells. The box sits a fifth of a cell off centre across the
stream, or the wake would never start to swing.

The core `smoke` op returns the air only as it is at the end of a run, and the page needs a loop of it in motion. So this
example has its own op, `windslices`, in a project plugin (Daedala loads a project's `plugins/` folder along with its
scenes). It runs the same solver and lets the wake form over 20 m of air travel (10 s at 2 m/s). Then it records the
velocity 25 times, 0.4 m of travel apart. Each slice is resampled onto a 68 x 36 x 36 grid of 10 cm cells, with the
vorticity (the length of the curl). The op also measures the flow in and out of the box, the divergence left after the
pressure solve, statistics of the wake, and the velocity at a probe in the wake over the run.

**Bake** (`bake.mjs`). The bake cooks both scenes and writes the page's data:

- `velocity.bin`: 20 slices as rgba8. Velocity is stored as its difference from the free stream, under a signed square
  root (fine steps near the free stream), and vorticity under a square root. The last five slices cross-fade into the five
  recorded just before the loop starts, so the loop has no jump at its seam. The bake checks that the seam differs no more
  than neighbouring slices do.
- `sdf.bin`: the distance as r8.
- `sculpture.glb`: written by `export`, with sky visibility in `_AO` and `_STONE` marking the plinth.
- `meta.json`: grids, ranges, timings and the byte count.

**Page** (`web/src/main.js`). The page uses three.js WebGPU. Each frame, a compute pass moves every particle through the
velocity. It blends two neighbouring slices, each shifted along the stream by how far the wake drifts between them, so
they do not ghost. It pushes particles that come within 1.2 cm of the sculpture back out along the distance field's
gradient (six taps of the r8 volume), and recycles particles at the inlet onto new threads. Streaks are quads expanded in
clip space. A quarter of the particles are drawn again mirrored under the floor. The sculpture and plinth share one
physical material, told apart by `_STONE`: clear-coated black lacquer and matte stone, with ambient occlusion from `_AO`.
Bloom is on. The tour is a camera path through seven viewpoints (`daedala/solvers/path`: `makePath`, `playPath`) that
loops until you take the camera. The about card's simulation numbers come from `meta.json`.

Controls:

- **wind speed**: plays the same flow faster or slower. For this solver the flow keeps its shape at any speed, so this is
  the same as changing the wind.
- **smoke sheets · spacing**: spreads the threads from one sheet into five, side by side.
- **smoke sheets · shift**: moves the sheets across the wake.
- **streak length**: how long each streak is drawn.
- **show the baked field**: the vorticity on the sheets' plane and a level plane, with the smoke dimmed.
- **tour**: starts or stops the camera path.
- **pause the smoke**: freezes the particles while the camera keeps moving.

## Change it

- Params (`daedala params set name=value`, then `daedala bake`):
  - `wind`: the tunnel's speed in m/s, default 2. The page scales its slider and colours from it.
  - `cell`: the tunnel's cell size in m, default 0.04. 0.05 takes about half the time and gives a smoother wake. 0.035,
    the finest (its solver's buffers within a GPU's default limits and the node's values), takes about 1.7 times as long.
- The sculpture's shape is `FORM` in `scenes/sculpture.ts`: the loops' sizes, the weave at the crossing, the twist, the
  turn from the wind and the lean. The plinth is `PLINTH`.
- The loop, its grid and where the wake is measured are `LOOP`, `GRID`, `WAKE` and `WAKE_PROBES` in `scenes/tunnel.ts`
  (`LOOP.measure`: the metres of air the probes record after the spin-up). The op bounds what one run may ask for when the
  graph is built (`WIND_LIMITS` in `plugins/windtunnel.js`: 100,000 steps in all, 256 probes, 16 million cells in the
  tunnel and in the grid, and what the run holds in all, worked out from its buffers, within the node's values), and each
  of the solver's buffers within what the GPU holds in one; a record too short for a spectrum (fewer than 24 steps after the spin-up) gives a shedding of
  null.
  `GRID.dx` is the slices' cell size: 8 cm keeps a little more of the finest eddies and makes `velocity.bin` 14 MB; 12 cm
  makes it 4 MB and the wake starts to look thin.

## Checks

`daedala test scenes` runs them:

- **sculpture.ts**
  - The sculpture is one closed surface with two openings: no open or non-manifold edges, and V - E + F = -2 (genus 2).
  - It stands on the plinth: its foot is just below the plinth's top, it is about 2.8 m tall, and it stays within the
    plinth's round.
  - The plinth is closed (V - E + F = 2).
  - Sky visibility is in range on everything above the plinth.
  - The distance field holds the model.
- **tunnel.ts**
  - The air is kept: what comes in leaves through the outlet and the open top, within 2%. The mean divergence after the
    pressure solve is under 1% of the wind speed per cell.
  - A wake forms: the air behind the sculpture is slower (mean deficit 0.15 to 0.75 of the wind), some of it is reversed,
    and it swings sideways and up and down by more than 5% of the wind.
  - It sheds: the wake swings across the stream at a Strouhal number (frequency x width across the stream / wind) of
    0.1 to 0.3, the range of bluff bodies. The frequency is the peak of the spectrum of the velocity across the stream at
    42 probes in the far wake (`WAKE_PROBES`), averaged over them and over three half-overlapping stretches of the 30 s
    after the spin-up (Welch's method). The width is measured from the solid cells above the plinth. It comes out about
    0.19 (0.19 to 0.24 over every 30 s stretch of a minute-long run). One probe is no measure of it: the wake of this
    twisted sculpture is turbulent at every frequency and now and then sheds at twice its rate for a while, and a probe
    near the middle of a wake swings at twice the shedding frequency along the stream. Measured at one probe over 9 s
    that began in the spin-up, a change of three points in the sculpture's mesh took it from 0.14 to 0.46.
- **vortex.ts**
  - A second, small scene: a von Karman vortex street behind a cylinder in a two-cell-deep tunnel (the core `smoke` op
    with `inflow` and `probes`). It checks that the cylinder sheds, at a Strouhal number near a cylinder's 0.2.

With the bake's cache, the checks take seconds. From a cold cache they take two to three minutes, most of it the tunnel
(they cook the same nodes as the bake, so either one fills the cache for the other).

## Bake time and data

On this machine (an M-series Mac), a full bake from a cold cache takes two to three minutes. The sculpture takes about 20
s. The tunnel runs 1,200 steps (40 s of air: the probes record 30 s after the spin-up to measure the shedding; it ran 445
steps before), about 90 s with the GPU to itself (2.7 times the 34 s the 445 steps took) and 3 to 6 minutes while other
work shared it. A bake whose scenes have
not changed takes 2 s (the cache is `.daedala/cache`, 100 to 200 MB). The page loads 8.5 MB (the demo it started from
loaded 55 MB):

| File | Size |
|---|---|
| `velocity.bin` | 7.05 MB |
| `sculpture.glb` | 0.93 MB |
| `sdf.bin` | 0.48 MB |
| `meta.json` | 1 kB |

## Files

```
daedala.json            the manifest: scenes, the bake, the page, the thumbnail
bake.mjs                cooks the scenes and writes web/public/data/
scenes/sculpture.ts     the sculpture, the plinth, their sky visibility and distance field; checks
scenes/tunnel.ts        the wind tunnel and its slices; params wind and cell; checks
scenes/vortex.ts        a von Karman vortex street behind a cylinder (a second, small scene)
plugins/windtunnel.js   the windslices op: the smoke solver as a wind tunnel, recorded in time slices
web/index.html          the page
web/vite.config.js      its build (port 4441)
web/src/shell.js        the shell every Daedala example shares: renderer, loading, about card, controls, ?shot
web/src/main.js         the wind tunnel page
thumbnail.jpg           1280 x 720, shot from the built page
CREDITS.md              where everything comes from
```

The sculpture and every data file are made by Daedala.
