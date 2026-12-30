---
name: daedala
description: Build procedural 3D geometry and physics simulations with Daedala (terrain and erosion, curves, scattering, trees, routes over surfaces, water on terrain, liquids and the sea, particles of water/sand/snow, smoke, steam, fire and wind tunnels, cables, cloth, rigid bodies, fracture and breakable glue, chain-reaction machines, hard surface, characters and cities, glTF in and out), checked by assertions and rendered headless. Use when the user wants a scene, terrain, simulation or baked 3D data made from code, or works in a project that has a scenes/ folder of Daedala graphs.
---

# Daedala

Daedala is procedural 3D and physics simulation for agents: a scene is a TypeScript/JavaScript file whose default export is
`graph('name', g => { ... })`. Nodes are ops (`g.<op>(name, inputs?, settings)`); results are cached by content; mistakes come
back as structured errors with a hint. The GPU runs headless in Node (WebGPU), and the solvers also run live in a web page.

The full walkthrough, for people and agents, is the guide: `daedala guide` (docs/guide.md in the package; section by section
with `daedala guide 5`). This skill is the short version; where they differ, the guide is current.

## Work this way

1. **Find and read ops before using them.** `daedala find <words>` lists ops; `daedala describe <op>` gives settings, inputs,
   an example and pitfalls. Do not guess setting names: unknown ones are errors (with a "did you mean").
2. **Write the scene**, one stage per function (`export function buildX(g) { return g.once('x', () => ...) }`) so later
   stages can build on it without making it twice.
3. **Put checks in the scene**: `g.assert(name, node, { expect: [...], values: [...] })` over what `daedala inspect` shows
   (`points`, `bbox.size.y`, `point.v.maxLength`, `fields.terrain.layers.water.mean`, `detail.shallow.drainRate`...). Prefer
   known answers (physics formulas, conservation, published measurements). Mark understood failures `known: 'date: why'`.
4. **Run**: `daedala test <scene|folder>`, `daedala inspect <scene> <node>`, `daedala render <scene> <node> --view top`.
   Add `--json` for one machine-readable object. Look at renders before saying something looks right.
5. **Look closer when something is off:** `daedala inspect <scene> <node> --by part` (or `mat`) gives each group's prims and
   box; `daedala render` takes `--cam x,y,z,tx,ty,tz` (and `--fov`), `--clip 'y<2.5'` (cut at a plane, to see inside),
   `--frames 0,15,30` (a filmstrip), `--wireframe`, `--normals` (faces turned inside out show), `--axes`, several nodes at
   once (`a,b`, each tinted) and `--audit-hit` (a machine's worst contact); `--force` cooks again.
6. **Check a page in a browser:** `daedala shot [project]` takes the project's page once it says it is ready and lists its
   console errors (references/page-webgpu.md).

## Rules that matter

- Code ops (`wrangle`, `fieldwrangle`, `generate`): constants go in `params`. The cache key holds the code's source text and
  the settings; values or helper functions the code captures from outside are NOT in it, so changing them would serve stale
  results. Use the helpers the code receives (noise, randf, curl, spline, quat, smooth, lerp, input(k).nearest/inside/
  intersect/sample).
- Wrangles declare `reads` and `writes`; changing a read-only attribute or writing NaN is an error naming the element.
- Simulations refuse unstable time steps and say how many substeps they need; GPU validation errors fail the op.
- Units are metres, seconds, kilograms; y is up.
- Skin that looks plastic is usually energy added (a wrap that returns more light than Lambert), a highlight sharper
  than measured skin, or a map yellower than living skin: `nodes/human`'s close-up skin is pre-integrated and measured
  (references/city-characters.md); judge it in a neutral light before the scene's.
- Motion people watch is judged by its jerks at the rate a page draws (60 frames a second: a frame whose velocity jumps,
  a direction reversed, an angle snapped), not by its speed: a quick turn of a bell is natural. Keep a pose a function of
  the time; smooth it by averaging what it would be over the last moments (as `character/quadruped`'s look does), never
  by carrying state from frame to frame, or seeking breaks it. A page that time-lapses the story should pass its rate to
  what has a life of its own (`character/quadruped`'s `rate`), or every habit flickers.
- A character that reads wrong in its proportions (a head small on its body) is measured, not judged by eye: its silhouette
  with its hair or fur against published ratios (a breed's standard, anthropometry). The bones may be right and the neck
  or the coat round them wrong.
- **Editions.** A project's `daedala.json` says which edition of Daedala's defaults its scenes use (`"edition"`; none means 1).
  New projects (`daedala init`) are edition 2, which turns collisions and containment on in the machine op. Never raise an
  existing project's edition without asking its person: it changes what the project makes. To show them what would change:
  `daedala project edition --set 2 --dry-run`.

## Topic references

Read the file for the domain before building in it (in `references/` beside this file; each is the patterns that work there,
with the ops' and modules' names to look up):

- [references/fluids-water.md](references/fluids-water.md): shallow water, 3D `liquid` (and its page modules), `ocean`, `caustics`, `medium`, `ripples`, `wet`, waterfalls, bubbles, foam and spray, `strands`, `smoke`, `wind`, `particles`.
- [references/mechanics-physics.md](references/mechanics-physics.md): `machine` (bodies drawn from models with `drawFrom`, the audit, ropes, gears, fuses, couplings), `tracks`, `mpm` and `mpm-bodies`, `rigid`, floating, `fracture`, `cloth`, the director, sound and impacts.
- [references/geometry-hardsurface.md](references/geometry-hardsurface.md): `facade`, `boolean`, `bevel`, `remesh`, `uv`, `stone`, `streambed`, `occlusion`, `weather`, wood, `sdf`, `settle`, `bake`, `load` and `export` (materials, empties, skins, morphs), `generate`'s `kit`, hulls.
- [references/nature-fire-alpine.md](references/nature-fire-alpine.md): corals, `pattern`, `creature`, `boids`, moss, conifers, leaves, blades, desert plants, fire (wildland, campfire, town), `lightning`, `succession`, snow, cornices, rime, icicles, glaciers, rock faces, `crag`, routes, ropes, terrain.
- [references/city-characters.md](references/city-characters.md): `daedala/city` (buildings, economy, harbours, airfields, traffic, churches, plumes), aircraft, `dmath`, `gait`, `body`, `crowd`, `daedala/character/*` (rigs, hands, motion, faces, clothes, hair, four-legged animals and where they look).
- [references/page-webgpu.md](references/page-webgpu.md): three.js WebGPU performance (lights never switched at runtime, materials warmed under the loading bar), `nodes/surface` (bumps and triplanar), `nodes/ground`, `nodes/water`, `nodes/grass`, sky, twilight, stars, sun shadows, impostors, forests, VAT, `perf`, collide/walk/pick, the camera path, `daedala shot`.
- [references/projects-plugins.md](references/projects-plugins.md): plugins, projects (`project show`, `log`, `bake`, `history`, `outputs`, `cache`, `profile`, params, pages, thumbnails), trust, the console, and MCP in full.

- Examples: Daedala's built-in example projects in `examples/` (hello, wind, growth, destruction, sand, erosion, liquid-lab):
  each has scenes with checks, a bake, a page and a README (`examples/README.md` lists them; `daedala demo` renders a few).

## Agents with MCP

`daedala mcp` serves seven tools over stdio: `daedala_find` and `daedala_describe` (ops), `daedala_catalog` (everything
Daedala can do, page modules with their functions' signatures), `daedala_inspect` (`by` groups by a prim attribute),
`daedala_render` (the PNG comes back as an image: several nodes, `cam`, `fov`, `clip`, `frames`, `wireframe`, `normals`,
`axes`, `auditHit`), `daedala_test`, and `daedala_run` (graph | cook | inspect | render | test on a scene; plugin | project |
bake | log | cache | history | outputs | params with `args`, the rest of the command line, e.g. `{ action: 'log', args:
['--since', '1h'] }`; `set: { wind: 8 }` for params). The typed tools check every argument (type, range, length) before
anything runs. The server works inside its root (`daedala mcp --root <dir>`, else the project it starts in): paths outside
it are refused, and trusting, adding projects and plugins, `init` and `console` are the user's to do.
More: references/projects-plugins.md.
