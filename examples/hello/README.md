# First scenes (hello)

![Green hills at golden hour round a rippling pond, boulders in the grass and a leafy vine creeping toward the water](thumbnail.jpg)

The starter: four small Daedala scenes, each shown live in three.js WebGPU next to the code that made it and the checks
it passed. **hello** is hills with a pond dug into them, boulders scattered over the slopes and a vine laid over whatever is
under it, with a ripple computed on the GPU; **city block** is a street of buildings made from footprints by the `facade`
op; **impostors** draws a few hundred copies of one tower as camera-facing quads baked by the `impostor` op; **baked
animation** plays cloth and a breaking stone block back from vertex animation textures baked by the `vat` op. Pick a scene
with the buttons at the top; `</>` opens its source and checks.

## Make your own project

```sh
npx daedala init my-scene && cd my-scene && npm install   # daedala.json, scenes/start.ts with two checks, AGENTS.md
npx daedala test scenes                                   # run the checks
npx daedala render scenes/start.ts hills --view persp     # look at a node: a PNG in scenes/out/
npx daedala inspect scenes/start.ts rocks                 # its numbers: counts, bounds, attributes
```

`init` shows what the new project will run and asks before it makes and trusts it; in a script, `--yes` answers.
From a clone of Daedala, `node bin/daedala.js init ../my-scene` does the same (the new project depends on the clone). To
give it a page like this one, copy this folder's `bake.mjs` and `web/`, list the bake and the page in `daedala.json` as
this one does, then `npx daedala bake` and `npx vite web`. Write scenes the way these are: one stage per exported
function, checks (`g.assert`) next to what they check, params (`g.param`) for what someone may want to turn.

## Run it

- **From the console** (`daedala console`): open *First scenes*; the first view bakes it, builds the page and shows it.
- **By hand**, in this folder (`daedala` is `node ../../bin/daedala.js` from here, or on your PATH after `npm link` in the
  clone):

  ```sh
  daedala test scenes                                 # the four scenes' 13 checks: about 10 s from a cold cache
  daedala render scenes/hello.ts scene --view persp   # a picture of a scene's node
  daedala bake                                        # or: node bake.mjs   (writes web/public/data/)
  npx vite build web                                  # web/dist, a static site
  npx vite web                                        # or a dev server on http://127.0.0.1:4440/
  ```

URL options: `?scene=hello|city|impostor|vat` (open one directly), `?shot` (no text or controls), `?t=<s>` (the clock
frozen there), `?cam=x,y,z,tx,ty,tz`, `?sun=<elevation>,<azimuth>` (degrees), `?notour`.

## How it's made

| scene | model | simulation | page |
|---|---|---|---|
| `scenes/hello.ts` | `grid` + `noise` hills, eased flat at the border; a `wrangle` digs a round pond with a bank and colours the ground (`Cd`); boulders: a `sphere` copied by `copytopoints` to points from `scatter` (weighted by a `rocky` attribute), each sized, squashed and turned, then made lumpy and worn flat on top by a `wrangle`; the vine: a `line` `resample`d smooth, laid over the ground and rocks by a `wrangle` that casts rays down (`input(1).intersect`), `sweep`, leaves by `copytopoints` | the ripple: a `kernel` (TSL, on the GPU) | the `export` op's glTF files with their colours; the kernel's formula with the time in it, so the rings travel; rings where you click the water; grass blades on the scene's ground (its heights and colours, none in the pond or under the boulders) bent by the wind in TSL |
| `scenes/city-block.ts` | `generate` lays out the lots; a `wrangle` over prims gives each a height, a front and settings of its own (balconies, bay windows, ribbon windows, fins, a cornice); `facade` builds them | | one glTF with the material id, building and pane on every point (`_mat`, `_bld`, `_wid`); the material picks colour, roughness and glow by them; lit windows by the sun's height; the city round it is the impostor scene's tower, 360 times, as impostors |
| `scenes/impostor.ts` | one tower by `facade`, painted by material (`wrangle`) | `impostor`: 12 x 12 views over the upper hemisphere, frames as wide as the tower (`across: 'tall'`), written by `writeImpostor` | `loadImpostorAtlas` + `createImpostors` (`daedala/nodes/impostor`): one instanced quad per tower, each turned, scaled and tinted |
| `scenes/vat.ts` | a `grid` stood up and pinned along its top; a `box` cut by `fracture` into 24 glued pieces | `cloth` in a gusty wind; `rigid` (Rapier) throws the block down and the glue breaks where it lands; `vat` bakes each (soft: offsets and normals per point; rigid: pivot and rotation per piece), written by `writeVat` | `loadVat` + `createVatInstances` (`daedala/nodes/vat`): one draw for all the banners and one for the blocks, each instance at its own time |

Every page shares `web/src/world.js`: Daedala's sky (`daedala/nodes/sky`, the Preetham model as TSL) with clouds, haze in
the sky's colour, the sky as the environment light, and a sun with shadows; hello and the baked animation stand in a
meadow of rolling hills (`web/src/scenes/meadow.js`, TSL).

**Controls.** hello: *ripple height*, *ring spacing*, *sun height*, *wind in the grass*, the page's grass on or off; click
the pond to drop a stone. City block: *lit windows*, *sun height* (lower it and the windows come on). Impostors: *towers*
(20 to 1600), *show the atlas*. Baked animation: *wind* (how fast the banners play), *slow motion*, *break them again*.
Every scene: *tour* (a slow orbit; drag stops it, double-click resumes it).

## Change it

Params (`daedala params set name=value`, then bake again; the console's params view does the same):

| param | default | what |
|---|---|---|
| `seed` | 3 | the hills' noise and the boulders' places and shapes |
| `hills` | 1.6 | how high the hills roll, m |
| `rocks` | 70 | how many boulders |
| `block_seed` | 7 | the city block's lots, heights and styles |
| `wind` | 2.2 | wind on the banner, m/s |
| `gust` | 0.9 | how gusty it is (0 steady) |
| `glue` | 40000 | how hard a contact must push to break a glued piece free, N |

The pond (place, size, depth, level) and the ripple are `POND` and `RIPPLE` at the top of `scenes/hello.ts`; the page reads
them from `meta.json`, so a bake carries a change through. Each page module is `web/src/scenes/<scene>.js`.

## Checks

`daedala test scenes` runs 13, and the bake writes their results into `meta.json` for the code panel:

- **hello:** the hills stay under 4 m; the pond holds its water (its bank stands above the level all round) and holds as
  much as a paraboloid that deep (pi r0^2 D / 2, within 3 %); the boulders are closed meshes; the vine lies low; the
  ripple stays within its amplitude.
- **city block:** at least 8 buildings, 500 windows and 3 shopfronts; standing on the ground; every material id known.
- **impostor:** the atlas's size, frames taller than wide, coverage, the bounding radius.
- **vat:** the cloth hardly stretches; the wind blew it downwind and never upwind (over every frame); fracture keeps the
  block's volume; the block breaks (more than 8 pieces) and the pieces come to rest on the ground; both textures play back
  within 0.1 mm (cloth) and 2 mm (stone) of the simulation.

## Bake time and data

`node bake.mjs`: about 10 s from a cold cache on an M-series Mac, 3 s after; it writes 13 MB to `web/public/data/` (glTF
5.2 MB for hello, 5.1 MB for the city block, 2.3 MB of impostor atlases, 0.6 MB of vertex animation textures). The city
block also loads the impostor atlases (its skyline). The cache (`.daedala/cache`) is about 190 MB, most of it the
impostor's float atlas; `daedala cache --prune --unused` trims it.

## Files

```
daedala.json             the manifest: scenes, the bake, its outputs, the page
bake.mjs                 cooks the scenes and writes web/public/data/ (and meta.json: bytes, numbers, check results)
scenes/hello.ts          hills, pond, boulders, vine, ripple
scenes/city-block.ts     a street of buildings from footprints
scenes/impostor.ts       a tower baked into impostor atlases
scenes/vat.ts            a banner and a breaking block baked into vertex animation textures
web/index.html           the page
web/vite.config.js       its build (port 4440)
web/src/main.js          the gallery: tabs, the about card, the code panel, switching scenes
web/src/shell.js         the shared page shell (renderer, camera, tour, loading, controls)
web/src/world.js         sky, haze, sun and environment light
web/src/code.js          the code panel (the scene files are imported as text with Vite's ?raw)
web/src/scenes/*.js      one module per scene; grass.js is hello's grass, meadow.js the hills round hello and the yard
CREDITS.md
thumbnail.jpg
```
