# Eroded world

![A mountain island at golden hour: snow on the summit ridges, forested valleys with glowing rivers and a lake below](thumbnail.jpg)

An 8 km island made entirely by Daedala graphs. Colliding plates raise it, rivers cut into it for three million years
against that uplift, rain and slumping wear it finer, and a few of its valleys hold lakes. From what those simulations
leave, the bake works out where water runs, where scree, silt and snow lie, how the low sun and the sky light every
slope, and where a hundred thousand conifers and 26,000 boulders stand. In the page, half a million raindrops run down
the flow field on the GPU and gather into glowing rivers that end in the lakes and the sea. The camera flies round the
island until you drag.

## Run it

- **From the console:** open the example; the first view bakes it, builds the page and shows it.
- **By hand**, in this folder:

  ```sh
  daedala bake              # or: node bake.mjs   (writes web/public/data/)
  npx vite build web        # web/dist, a static site
  npx vite web              # or a dev server on http://127.0.0.1:4445/
  ```

URL options: `?shot` (no text or controls), `?t=<s>` (the flight frozen at that moment), `?cam=x,y,z,tx,ty,tz` (a fixed
camera, scene units of 100 m), `?notour`, `?rain=0..1`, `?flow=0..1`, `?haze=0..2.5`, `?n=<drops>`.

## How it's made

**Model** (`scenes/world.ts`), on one 1024 x 1024 grid of 8 m cells:

1. `heightfield`, a `fieldwrangle` and two `fieldnoise`: a low island under a ragged coast, the sea floor 700 m down.
2. `uplift`: nine tectonic plates plus three ranges drawn as spines; a `fieldwrangle` softens the plates' edges, varies
   the rate along the belts, keeps it under the island and lays out hard and soft rock.
3. `streampower`: landscape evolution for three million years in 5,000-year steps: the stream-power law against the
   uplift (half the erodibility in the hard rock), sediment laid down in the valleys and on the shelf, hillslope creep,
   slopes slumping to 37 degrees.
4. A `fieldwrangle` weathers the hard beds of the high, steep ground back into ledges and adds a grain finer than the
   rivers resolve; another digs basins in a few big valleys (as a glacier would, with a moraine across the mouth) and
   sets the shelf a few metres under the sea.
5. `erode` (hydraulic, the pipe model, and thermal): a light finishing pass that also gives the scree and silt maps.

**Water, ground and light** (`scenes/maps.ts`):

- `hydrology` fills the lakes to their spill points (priority flood) and routes discharge to the sea.
- A `fieldwrangle` makes the flow field the raindrops follow (steepest descent on the filled surface, flats resolved so
  nothing pools, plain downhill where little water gathers and a pull toward the nearest channel), and the masks: slope,
  flow accumulation, scree, silt, snow above the snowline, fresh cuts, lakes.
- The light at golden hour (sun 17 degrees up in the west): sun visibility by marching the height field toward the sun
  (a soft penumbra from how closely the ray passes the ground); sky visibility by `occlusion` (40 rays a cell, 900 m);
  light bounced off nearby sunlit slopes. Both are measured on the water's surface over the sea.

**Forest and boulders** (`scenes/forest.ts`, `scenes/models.ts`):

- `ecoscatter` plants conifers by a vegetation layer (gentle, low, settled ground; none on scree, fresh silt, river beds,
  lakes or snow; a ragged treeline; groves and clearings). Boulders: `grid` + `wrangle` + `scatter` weighted by scree.
- The models: `conifer` (a Douglas fir and a subalpine fir) + `treeskeleton` + `needles`, the crown wrapped in a shell that
  follows the sprays tier by tier (`generate`), the bole from `sweep`, both thinned by `reduce` (about 240 triangles near,
  60 far); boulders from `stone`, thinned to 140 and 36. `export` writes them to `assets.glb`.

**Page** (`web/src/main.js`): three.js WebGPU and TSL. The terrain is shaded from the masks (meadow, forest floor, rock
banded by height, scree, silt, gravel beds, beaches, snow) and lit by the baked sun and sky. Haze to the horizon and mist
in the valleys take the sky's colour toward the sun. The sea and the lakes reflect the mountains by marching the height
field. Trees and boulders are instanced per tile of the island (tiles behind the camera are culled; far tiles draw the
thinned models). The rain is a WebGPU compute pass over 520,000 drops.

**Controls:** *rainfall* (how many of the drops fall), *flow only* (dims everything but the water, to see the drainage
network), *haze* (thins or thickens the air), *fly* (the flight on or off; drag stops it, double-click resumes it).

## Change it

Params (`daedala params set name=value`, then bake again; the console's params view does the same):

| param | default | what |
|---|---|---|
| `seed` | 7 | the plates, the coast, the rock and the noise |
| `uplift` | 0.85 | uplift where plates collide head-on, mm/yr (higher: steeper, higher peaks) |
| `years` | 3 | million years of landscape evolution |
| `erosion` | 1 | how much the finishing `erode` pass wears (0: almost none) |
| `sea` | 0 | sea level, m |
| `snowline` | 760 | height above which snow lies on gentle ground, m |
| `forest` | 1 | forest density |

To go further: the drawn ranges (`spines` in `buildTectonics`, `scenes/world.ts`), the sun (`SUN` in `scenes/maps.ts`),
the tree species and shells (`scenes/models.ts`), the flight (`keys` in `web/src/main.js`).

## Checks

`daedala test scenes` (about 30 s from a cold cache):

- `world.ts`: uplift on the island; the stream-power run keeps mass exactly (volume change = uplifted - exported - in
  transit); a mountain island of sensible height with a real drainage network; `erode` keeps ground plus sediment; the
  lake basins were dug.
- `maps.ts`: rivers reach the sea and at least two lakes are filled; the flow field and masks are in range; snow lies on
  the heights but not on a quarter of the island; sky visibility and the share of ground in shadow are sensible.
- `forest.ts`: a forest of 60,000 to 260,000 trees, all above the sea; 26,000 boulders of 3 to 12 m; a canopy over the
  forest floor.
- `models.ts`: each crown shell is closed and manifold, each tree a unit tall, the far copies thinner; each boulder
  closed and about a metre across.
- `island.ts`: a second, small scene (a 64 m island of fractal hills eroded by `erode`): mass kept, material moved,
  slopes under 70 degrees.

## Bake time and size

About 25 s from a cold cache on an M-series Mac (the landscape evolution about 7 s, the sky visibility and the light a
few seconds each), a few seconds after. It writes 11 files, about 20.5 MB; the
cache it leaves in `.daedala/cache` is about 0.5 GB (`daedala cache --prune` trims it).

## Files

| | |
|---|---|
| `daedala.json` | the manifest: scenes, the bake, its outputs, params, the page, the thumbnail |
| `scenes/world.ts` | the terrain: island, plates, landscape evolution, ledges, lake basins, erosion (with checks) |
| `scenes/maps.ts` | hydrology, flow field, masks, sky visibility, sun and ambient light (with checks) |
| `scenes/forest.ts` | where trees and boulders stand, and the canopy (with checks) |
| `scenes/models.ts` | the conifer and boulder models and their far copies (with checks) |
| `scenes/island.ts` | a small second scene: an island worn by `erode` |
| `bake.mjs` | cooks the stages and writes `web/public/data/` in the page's formats (`meta.json` lists them) |
| `web/index.html`, `web/vite.config.js` | the page and its build (port 4445) |
| `web/src/shell.js` | the examples' shared page shell (renderer, about card, loading, controls, clock) |
| `web/src/main.js` | the page |
| `thumbnail.jpg`, `CREDITS.md` | |

