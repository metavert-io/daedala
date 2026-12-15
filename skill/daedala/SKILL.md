---
name: daedala
description: Build procedural 3D geometry and physics simulations with Daedala (terrain and erosion, curves, scattering, trees, routes over surfaces, water on terrain, particles of water/sand/snow, smoke, steam and wind tunnels, cables, rigid bodies, fracture and breakable glue, glTF in and out), checked by assertions and rendered headless. Use when the user wants a scene, terrain, simulation or baked 3D data made from code, or works in a project that has a scenes/ folder of Daedala graphs.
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

## Rules that matter

- Code ops (`wrangle`, `fieldwrangle`, `generate`): constants go in `params`. The cache key holds the code's source text and
  the settings; values or helper functions the code captures from outside are NOT in it, so changing them would serve stale
  results. Use the helpers the code receives (noise, randf, curl, spline, quat, smooth, lerp, input(k).nearest/inside/
  intersect/sample).
- Wrangles declare `reads` and `writes`; changing a read-only attribute or writing NaN is an error naming the element.
- Simulations refuse unstable time steps and say how many substeps they need; GPU validation errors fail the op.
- Units are metres, seconds, kilograms; y is up.
- **Editions.** A project's `daedala.json` says which edition of Daedala's defaults its scenes use (`"edition"`; none means 1).
  New projects (`daedala init`) are edition 2, which turns collisions and containment on in the machine op. Never raise an
  existing project's edition without asking its person: it changes what the project makes. To show them what would change:
  `daedala project edition --set 2 --dry-run`.

## Patterns worth knowing

- **Buildings:** `facade` turns closed footprints (prim attributes `height`, `floor`, `seed`, `front`, `lod`) into finished
  buildings. Points carry `mat` (0 wall, 1 frame, 2 glass, 3 trim, 4 shop glass, 5 shutter, 6 fascia, 7 roof, 8 parapet,
  9 roof stuff, 10 door, 11 unit, 12 beacon), `uv` in metres, and per pane `wuv`, `wsize` and `wid` for interior mapping.
  Split by `mat` to give each part its own material; give distant buildings `lod: 1`. For variety, give each building its own
  settings as prim attributes (window_width, bay_min, ledge_every, balconies, balconyStyle, bayWindows, grilles, ribbon, fins,
  cornice, ...); mat 13 is grille bars.
- **Particles:** `particles` takes emitters (`rate` per second or a `burst`), gravity, `drag` toward `wind`, and an optional
  ground (a height field input) where they `die`, `bounce` or `slide`. Pages import `daedala/solvers/particles` and call
  `emit()` per event (splashes, sparks) with any TSL `groundNode` or `windNode`.
- **A mason's stone (a waterfall's water-falling stone):** `stone` with `dress: [{ seed, dir: [x, z], origin: [x, z], face,
  lean, channels: [[t, halfWidth, depth]], rough, ledge, steps, wear, chips }]` splits that stone's front to a rough plane
  leaning back (bedding ledges, chipped arrises), cuts its top level and the channels as worn dishes (full depth across their
  width, rising gently beyond it: the sheet spreads), and wears the lip round; in the world's frame, whatever the stone's
  yaw. `head: 0` keeps a tall stone's head from breaking on a slant (a blunt, mossable top).
- **A waterfall:** `shallow` with `spill: { drop }` adds points where the water pours over an edge (dir, speed, depth, q per
  metre: q * dx adds up to the flow; `drop` picks the big brink from a cascade's steps); a live solver's `sim.spill()` does
  it on the GPU (`update()`, `read()`, `at(i)` for emitters). `brink: 'critical'` gives the free overfall's brink (0.715 of
  critical depth, Rouse) instead of the solved cell's speed: a shallow solve over a worn lip throws the water too far. Throw particles from them with `particles.emitter(fn)` and keep
  them out of the stonework with `sdf: createSdf(...).tsl` (or any `{ distance(p), normal(p) }`), `skin`, `burst` (spray off
  hard strikes), `cling` (water running down the stone: `kind`, `adhesion`, `drag`) and `onSurface` (wet it:
  `wet.touch(p, amount)`); `landing: { level, onLand: (p) => ripples.hit(p, 1), splash }` ends them in the pool and rings it.
  `extra: true` carries a vec4 of your own per particle (which strand, where it left the lip); `readStats()` counts what
  became of them. The op: `g.particles(name, [ground, sdfVolume], { skin, burst, cling, ... })`.
- **Bubbles and marine snow:** `particles` with `mode: 'bubble'` (emitters' `size` [min, max] radius at the surface; `level`,
  `flow`, `merge`) or `mode: 'tracer'` (`flow`, `sink`, `jitter`). Pages: `createParticles(renderer, { mode, flowNode, level })`,
  `buffers.size` for drawing, `readPops()` for where bubbles burst (rings on the surface, sounds).
- **Cloth:** `cloth` takes a polygon sheet (`pin` > 0 holds points), `ties` to anchors with a `strength` (N) that break,
  `wind` with `gust`, a ground, and `rain` (mm/h) that pools where the cloth faces up and pours off a free edge once that edge
  drops below the pool (detail.cloth.spilled). Pages import `daedala/solvers/cloth` (plain JS) and read `spills` each step.
  Keep sheets coarse (a few hundred points); long-range tethers keep wet cloth from stretching. `tension` (0.01 to 0.04)
  shortens the rest lengths so a sheet pinned where it was laid out pulls taut (a pitched fly, a sail): without it a pinned
  sheet only sags. `obstacles` (boxes) keep it out
  of signs, poles and crates.
  `createCloth({ ..., reactions: true })` gives `reactions`, the force the cloth pulls each pinned point with (its weight and
  the wind on it included), and `setPin(i, [x, y, z])` moves a pinned point (a sail's mast, a curtain's ring); the sheet
  follows. In `machine`, cloths pin to bodies and pull on them, and `pleats: { depth, width }` makes a sheet folded so it
  hangs gathered (each pleat several cells wide).
- **One solver's air driving another:** a page's `createSmoke(renderer, { ..., origin })` gives `velocityNode(p)` (a TSL node
  of a world position: pass it as `particles`' `windNode` or use it in any compute pass) and `readVelocity()` +
  `velocityAt(snapshot, x, y, z)` on the CPU (for cables and cloth; refresh the snapshot every few frames).
- **Rigid bodies live:** `daedala/solvers/rigid` is the rigid op's world (convex-hull pieces, glue that breaks past
  `glueStrength`, static triangle meshes). A page loads Rapier (`@dimforge/rapier3d-simd-compat`, `await R.init()`), makes
  `createRigidWorld(R, {...})`, `addStatic(V, I)`, `addPieces(pieces, { cluster, velocity })`, then `step()` and
  `transform(k)` each frame; `events` lists the pieces that broke free on the last step.
- **Chain-reaction machines:** `machine` runs one on Rapier from start to end: bodies of simple shapes and named materials
  (steel, brass, oak, felt, glass, cork, rubber...; `materials` adds your own), hinges, sliders, ball joints, welds and
  springs (limits in degrees or metres from the starting pose, motors, Coulomb `friction` in the joint), ropes over fixed
  pulleys and onto drums (they only pull), gears and racks, fuses a flame or a focused beam burns through, bellows whose jet
  cloth feels, floating hulls, trigger boxes, and `rules` (`when` a condition, `do` actions: release, cut, start a motor,
  light a fuse, start a coupling). `stages` are checked in order: `detail.machine.stages.<name>.t`, `.done` and `.ok`, and
  `detail.machine.sequence` (`ordered`, `complete`, `firstFailed`); `measures` (height, x, z, moved, turned, speed, angle,
  turns, rope, tension) give min, max and final. Check stage times with `ordered(a, b, ...)` (a stage that never started
  has t -1). Cloth pinned to bodies, liquid regions and sand regions are coupled frame by frame, both ways (liquid and sand on
  the GPU; `couple: false` runs each region's `standin` actions instead, a load and a measure ramp, for quick runs). `out`
  writes tracks, machine.json and the regions' caches for a page. `daedala catalog solvers/machine` lists every condition
  and action. A page runs one live with `daedala/solvers/machine`: `createMachine(R, spec)` (plain JavaScript; pass the loaded
  Rapier module), then `step()`, `pose(name)`, `hits`, `events` and `report()`. Small fast bodies want `ccd: true` and a
  rate of 600 or more.
- **Playing a baked run back:** `daedala/tracks`' `loadTracks(url)` (or `{ load(file) }`) reads where every part of a run was
  at every frame: `pose(part, t)` (positions blended, rotations slerped), `apply(part, t, object3d)`, `matrix(part, t)` for an
  InstancedMesh, `pointsAt(name, t)` for cloth and ropes, `moving(part, t)`; scrub forwards or back. A part that stands still
  keeps one frame. `daedala/tracks/writer`'s `writeTracks(dir, { fps, frames, parts, points }, { root })` writes them in Node
  (inside `root`, default the folder itself; never through a link) and `loadTracksIn(dir)` reads them back there. A
  machine's `out` and a region's cache stay inside the scene's project; a liquid's or sand's `name` is one plain name.
- **Checking a machine's water and sand stayed put:** a region's `keep: [{ body, box } or { body, cyl: { r: [r0, r1], y: [y0, y1] } }]`
  says where it belongs; assert `detail.machine.regions.<name>.outsideMax <= 0.02` and a measure's
  `detail.machine.measures.<name>.fraction >= 0.97` (the share of it all that ends where it should).
- **Sand that pushes on what holds it:** `daedala/solvers/mpm-bodies`' `createMpmColliders({ maxBodies, particleMass, floor, dx })`
  gives the material point method rounded boxes that sand, snow or mud cannot enter (Coulomb friction on their faces) and that
  take the push of what they stop: pass `boundary: col.boundary, collide: col.collide, ghostWalls: true` to `createMPM`, then
  each frame `setBodies([...])`, `clear(renderer)`, `step`, and `await readForces(renderer, dt)` (a force and a torque per body:
  a bucket of sand at rest gives its weight). Given `dx`, walls may be as thin as they are drawn (half a cell: a 3 mm copper
  bucket at dx 6 mm): every grain is kept on its own side of every wall, `margin` (0.4 dx) off it. A hole drains at Beverloo's
  rate with an empty annulus two or three cells wide, so make holes several cells across.
- **Heaps of sand at their angle of repose:** a machine's sand region holds sand in walls as thin as they are drawn; for heaps
  only a few cells tall to stand at 30 to 35 degrees, give the region `grainFriction: 1.0` (the default 0.62 matches large
  granular collapses, but heaps come out flat at a bench's scale).
- **Where water has been:** `shallow` with `record: true` adds `wetTime` (s) and `runLength` (m) layers: long wet and slow
  is where silt and grime settle; long runs are clean, washed channels.
- **Seaweed and other strands:** `strands` grows a chain from each root point (attributes `dir`, `length`) that floats up
  (`buoyancy`) and streams with `flow` under the water `level`, and falls limp onto the ground (a height field input) above
  it. Pages use `daedala/solvers/strands` with `level(xz)`, `flow(p)`, `ground(xz)` as TSL functions (e.g. read from a live
  shallow-water simulation), and draw ribbons from `buffers.pos` (nodes per strand, `w` the segment length), or use
  `strandRibbons(strands, { ribbons, width })` for a template mesh and its position and normal nodes (mesh.count = strands).
  Seen close (a hand's breadth from the lens), draw `strandTubes(strands, { sides, rings, cap, width })` instead: round
  fingers, smooth along (a Catmull-Rom through the nodes), closed in rounded tips; `strandTubePoint(strands, strand, u,
  around, width)` is the same surface in any pass.
  Seagrass and soft corals: `restore` (springs back), `surge` ([x, y, z] m/s, period), `sdf` to keep out of rock; `flow(p, t)`
  can be a flow solver's `velocityNode`.
  At the surface they blend from floating to lying over `wetBand` (5 cm) with `surfaceDamping`, so a falling tide or a
  lapping film leaves them still, not bobbing; give `level` as a smooth surface (bed + depth, not a jump when a cell dries)
  and `ground` interpolated, or they step as they slide across cells. The op's `tide: { to, seconds, swell }` moves the water.
- **Floating and mooring:** `rigid` with `water: { level, current, waves }` floats every piece (Archimedes on a grid of slabs,
  drag toward the water) and `moorings: [{ at, anchor, length }]` ties them with lines that only pull. Pages use the rigid
  world: `addFloater(k, { points, volumes, heights, water(x, z, t), flow(x, y, z, t) })`, `addRope(k, at, to, length)` (to a
  world point or `{ piece, at }`), `addKinematic([...])` + `moveKinematic(k, position)` for a float riding the tide.
- **Tides, surf and tide pools:** `shallow` with `sea: { layer, level, tide: [range, period], waves: {...} }` draws the cells
  a layer weights (a band along the open edges, 1 at the edge fading inward) toward the sea's level and, with waves, their flow:
  the tide floods and drains the shore, waves break and run up, pools fill and keep their water. A page passes
  `sea: { weight, level: (xz, t) => TSL, velocity }` and `origin` to `createSWE` and sets `U.seaLevel` for the tide.
- **Surf: foam and spray:** `shallow` with `foam: { make, life }` writes a `foam` layer (0..1): made where the water breaks
  (Froude number, steep fronts), carried with the flow (it gathers in lines along currents) and fading by e every `life` s.
  Pages pass `foam` to `createSWE` and read the fourth channel of `watA` (depth times foam). `sim.impact(i)` (TSL) is how hard
  the water in cell i runs into rock rising above it (m/s, and its direction); feed it to `particles.emitter(fn, { tries })`,
  whose tries each return `{ chance, at, velocity }` and take pool slots on the GPU only when they come up: spray off ledges.
- **The sea:** `ocean` gives a displaced grid at a time (wind, heading in degrees, fetch, swell [height, period, heading]); Hs
  follows JONSWAP growth. Pages import `daedala/solvers/ocean`: `createOcean({...})` has `heightAt`, `velocityAt`,
  `displacement`, `jacobian` on the CPU, `tsl.height(xz, t)` / `tsl.displacement(xz, t)` in shaders and compute passes, and
  `bake(renderer, res)` for displacement and normal textures over its tile; `setWind` changes the sea smoothly.
- **A current in water:** `smoke` with `water: true` and `current: [ux, uz]` runs water through the box (in at the upstream
  faces, out at the downstream ones) round obstacles: closed meshes, a height field, or an `sdf` volume (the reef). It squeezes
  faster past corners and eddies behind heads; `wallDrag` slows it over the ground. Pages pass `current` to `createSmoke` and
  `setCurrent([ux, uz])` to change its speed live (the water in the box rescales at once); `velocityNode(p)` is the current
  for boids, strands and particles.
- **Caustics:** `caustics` counts refracted sunlight under a surface (its own ocean on a tile, or a height field's `surface`
  layer) at `depths`: layers c0.. (1 on average). Pages: `createCaustics(renderer, { height: xz => TSL, tile, res, depths,
  sun })` from `daedala/solvers/caustics`, `update()` each frame (or every other), and `node(positionWorld)` as a gain on the
  sun's light (e.g. a DirectionalLight's `colorNode`): even above the water, the net below it, evening out past the last depth.
  The default method ('jacobian') is noise-free at one ray a texel; give it ripples of 0.3 to 2 m (shorter ones focus within a
  metre and glitter) and a tile of 16 to 32 m so texels are a couple of centimetres. 'splat' counts every ray (exact, noisy).
- **Under water:** `daedala/solvers/medium`'s `createMedium({ type: 'reef' | 'ocean' | 'lagoon' | 'coastal' | 'turbid' })` gives
  TSL nodes from spectral lookups: `sunGain(p)`/`ambientGain(p)` (a light's `colorNode` times these tints it by depth),
  `fog(color, p, cam)` (for `scene.fogNode`: dimmed and tinted along the water part of the line of sight, the water's colour
  in its place), `surfaceFromBelow({ normal, view, sky, below })` (Snell's window and total reflection), `shafts({ depth })`
  (a screen pass: light scattered along each line of sight, `light(q)` e.g. caustics' `node`). `U.murk` scales visibility.
  The `medium` op gives the same numbers to check (visibility, beam, down, body).
- **Corals, fans, whips:** `coral` grows a colony by `form` ('branching' staghorn, 'bushy', 'tabular', 'fan' across `current`,
  'whip', 'encrusting' over an sdf input) and gives branch curves with pscale: `sweep` them (4 to 6 sides; fans have
  thousands of fine branches). For your own rules, `lsystem` (axiom, rules, stochastic by seed) or `colonize` with `plane`,
  `flatten` or a third sdf input (surface growth), then `treeskeleton`. Make a few variants and instance them in a page. A
  fan's `lattice` (0 to 1) fuses close branches into a net, `patchy` makes the net denser in patches. `polyps` puts a colony's
  polyps along its curves (`faces: 'plane'` for a fan's two faces, 'round' for whips, `tips` for a soft coral's twig ends;
  `spacing`, `size`, `maxRadius` to leave a bare trunk), shuffled: a page instances the first n of the colonies nearest the
  camera (eight tentacles each, opening with the current, folding in as the camera comes within a hand's breadth or two) and
  lets a calyx pattern on the branches stand for them further off. Where a page's material moves an instanced mesh's points
  (sway), it moves them after the instance transform, in world units: move anything that must stay on it the same way.
- **Patterns:** `pattern` runs Gray-Scott reaction and diffusion: presets maze, coral, spots, mitosis, worms, holes, waves (or
  feed and kill), `stretch` to line it up. No input: an atlas field (u, v) that repeats, for textures. A mesh input: u and v
  on its points (about ten edges across a stripe; use an evenly tessellated mesh, not a UV sphere's poles), e.g. displace by
  v for a brain coral's grooves. Pages can run `daedala/solvers/pattern` live.
- **Swimming animals:** `creature` makes a body from a preset (anthias, chromis, jack, clownfish, butterflyfish, parrotfish,
  napoleon, barracuda, grey-reef-shark, whitetip, manta, eagle-ray, hawksbill, green-turtle, moon-jelly, golden-jelly,
  giant-grouper, giant-trevally, bumphead, great-barracuda, moray (anguilliform: the whole body waves), comb-jelly, linckia and
  cushion-star (sea stars, mode crawl: arm tips lifting in turn)) or
  `shape` numbers, a unit long and scaled by `length`, with point attributes spine, side, fin, pivot, edge, ray, girth, gill
  (and around on a fish's body). `detail` 0 is a school's (cheap), 1 near, 2 a hero's: a rounded head (`blunt`), deeper above
  (`head`), an upturned `mouth` with lips, eyeballs in sockets (fin 9, their pivot the eye's centre), a gill cover, fins as
  grids of rays (rounded with `roundFins`, else curved with the lobes' points kept). Pages build it with `buildCreature` and
  move it with `swimNode(attributes, { phase, speed, turn, mode, gape, jaw })` from `daedala/solvers/creature` (`gape` drops
  the lower jaw ahead of `jaw`, the body's own `buildCreature(...).jaw`; pass `edge` and `ray` for the fins' flutter) (boids
  give phase and turn per agent). `daedala/nodes/fish` shades it: `fishScales`, `finRays`, `fishEye` (a gaze direction in the
  body's frame turns the pupil), `gillLines`, `softEdge` for patterns' edges. A mesh may have only eight vertex buffers: pack
  the attributes into vec4s. Fins drawn translucent are best a separate transparent mesh (a dither does not settle under
  temporal anti-aliasing where it uncovers what is behind).
- **Weathering:** `weather` runs rain down a facade mesh (rivulets from sill ends, ledges, units, around the openings) and
  writes an atlas field `weather` (kind 'atlas': wet, dirt, rust, moss, soot) that each point addresses through `wuv2`
  (-1 on roofs). For soot, give it a second input: `smoke` with `deposit: true` and the buildings as obstacles.

- **Hard surface (machined parts, props, architecture):** carve with `boolean` (`[part, cutter1, cutter2]`, operation
  `difference`, `union` or `intersection`; inputs must be closed and face outward; `weld` closes meshes whose points were
  split; `polygons: true` gives flat faces back as convex polygons, not fans of slivers: use it before bevel and uv; one
  input of several closed pieces, such as a set of cutters made together, is their union, so overlapping cutters cut
  cleanly: `detail.boolean.joined`). Faces keep their input's prim attributes (`mat`) and get `operand` (0 the part, 1.. the cutters: a different
  material inside the holes). Check `detail.boolean.volume`, `genus` (holes through) and `mesh.openEdges == 0`. Round the
  edges with `bevel` (`width` in metres into each face, `segments` (1: chamfer), `profile` 0.5 round, 0.25 flat, toward 1
  square, toward 0 cove; edges by `angle` or `edges: 'convex > 0 && angle > 30'`); `detail.bevel.narrowed` counts points
  held back where a short edge or a nearby feature left no room (`proximity`: by a feature closer than twice the width; the
  narrowing eases along the strip) (`clamp: 'global'` narrows all instead). Prim `bevel` tells strips (1) and
  corners (2) from the original faces (0); corner normals come as vertex N. `remesh` evens out triangles (booleans leave long
  slivers): `edgeLength`, `featureAngle` (sharper edges stay exact); `mode: 'voxel'` rebuilds anything as one closed
  surface at `voxel` cells (overlapping pieces merge, `offset` grows or shrinks; sharp edges round off). Check
  `detail.remesh.distance.hausdorff` against the input. Then texture coordinates last: `uv` unwraps any polygon mesh
  (seams at edges turning more than `angle`, where the surface curves more than `curvature` steradians per chart, and any
  edges you mark with `seams: 'seam > 0'` (a vertex attribute marks the polygon side that starts at that vertex) or by
  position, `'abs(P.y) < 0.01'`), flattens each chart conformally and packs them with `padding` texels at `resolution`, at
  one texel density (`texelDensity` fixes it; too large is an error naming what fits). No seam runs through a flat face: a
  flat face with holes, or one wide beside its bevels, is its own chart, laid flat exactly (a similarity of its plane: draw
  a dial's numerals or a label through it and they line up; `detail.uv.flatFaces` counts them). A bevel's rows and the
  wall between them round an edge become bands, strips laid out row by row (a wheel's teeth: a few hundred charts, not
  thousands), and small leftovers are joined to a neighbour; all within the stretch `curvature` allows. Its detail says how good it is:
  `detail.uv.distortion` (angle in degrees, conformal ratio, area ratio; 1 is perfect), `pack.efficiency`,
  `pack.overlapTexels` (must be 0). Look at it: `daedala render <scene> <node> --checker 16`. `output: 'point'` (default)
  splits points along seams for export and pages; `'vertex'` keeps the mesh closed.
- **Ships' hulls:** `generate`'s `kit.hull({ length, beam, depth, draft, cb, deadrise, bow: { run, curve }, stern: { kind:
  'transom' | 'round' | 'pointed', width, rise, run }, sheer: [aft, fore], tumblehome })` is a closed hull with its design
  waterline at y = 0 (bow at +x, starboard +z), its block coefficient solved to `cb`, the deck its own material; `.lines`
  has `deckAt(x)`, `keelAt(x)`, `halfBreadth(x, y)`, `volume`, `displacement`. `kit.hullDeck(lines, { inset, from, to })`
  is the deck's prism: `boolean` difference for bulwarks round a sunken deck, intersection with a box for a castle. Check
  hydrostatics with a boolean intersection against a box below y = 0 (its volume is the displacement's).
- **Floating things:** `floatPose(heightAt, x, z, yaw, { length, beam, samples })` (`daedala/solvers/ocean`, or
  `ocean.floatPose(x, z, yaw, t)`) gives heave, pitch and roll as the plane through the surface over the waterplane:
  waves shorter than the hull average out. Feed it the surface the page draws (faded in shallows if the page fades it).
- **Harbours:** `daedala/city`'s `shoreCost` (land impassable, dearer near the shore and in shallows), `seaField` (Dijkstra
  from goals) and `seaRoute` (down the field, shortened without losing clearance, rounded, checked against land) route ships;
  give the cost grid structures in the water (piers) with a margin of more than half a cell's diagonal, past their heads
  too, or routes between cell centres clip their corners. `createBerths(berths, { gap })` books the earliest free window
  and never two ships on one berth.
- **Stones:** `stone` makes one natural stone at every point (attributes kind: boulder 0, tall 1, flat 2, step 3, pebble 4,
  block 5; size in metres; squash; yaw; seed; thin; fine for stones seen close; breaks 0 for stones a solved flow already goes
  round). Each stands with its middle at its point: set it into the ground by moving it down (its points carry S, the blank's
  half extents: a tall stone is usually buried to S.y * 0.5 below its middle, a boulder 0.3, a slab 0.18). Points carry
  `edge` (0 crease, 0.5 flat, 1 sharp edge: worn pale rims, dirt in creases), `layer` (the way its bedding faces, for fine
  joints along it), `own` (a number per stone), `rockh` (-1..1 up the stone) and `stone` (which input point). `density`
  sets the triangle budget per square metre; points are split along sharp edges unless `split_points: false`. `reduce`
  thins any mesh the same way (quadric error).
- **A stream's bed:** `streambed` takes [cells (a height field at the bed's resolution, 1 to 2 cm; optional layers shore,
  cover), the `shallow` result, stones and pebbles as meshes, a centreline] and writes layers grain (0 silt, 1/3 sand,
  2/3 fine gravel, 1 coarse), dz (the shaping, m, within `limits` and under the water), moves (the largest grain the water
  moves), depth, speed, margin, covered, near (to the nearest stone) and density; with `gravel: N`, points for small stones
  (size, yaw, up, grain). A `shore` layer (signed distance to still water) turns on the shore's sorting, step and bank.
- **Moss:** `moss` models one clump (form 'clump', about 5 cm across, foot at y = 0, seen from the front) or a patch over
  0..width in x and z (form 'patch', with its dark floor: bake it with `bake` mode 'tile', view 'top'). Kinds haircap
  (`capsules`, `dry` [lo, hi], `tall`), cushion (`domes`), feather (`rise`, `length`). Points carry Cd (linear: write
  images with srgb), shade (0 deep .. 1 open) and part. For a strip of tuft cards, give each clump a prim attribute cell
  and bake an atlas from the front; for a tile, multiply Cd by the bake's occlusion.
- **Ambient occlusion (sky visibility):** `occlusion` (first input: a mesh's points, or a height field's cells; then the
  occluders) casts `rays` cosine-weighted rays per point within `distance` and writes `ao` (0..1). Big height fields: `step`
  2-4 (measured every few cells, filled between). Leaf cards and other thin things: give them as polygons with an `opacity`
  below 1. Pages multiply the ambient light by it (pack it as a byte per vertex or cell).

- **Wind over terrain:** `wind` solves a steady 3D wind over a height field (and closed meshes or an sdf volume) on the
  GPU: mass-consistent flow (multigrid) that speeds up over crests (about H / a at a low hill's top), goes along valleys
  and through cols in stable air (`stability` 2 to 5; 1 is potential flow) and turns over in a lee bubble behind crests
  steeper than `separate` (reattaching about 1 / tan(`descent`) crest heights on, back-flow `reverse` of the wind above).
  Layers windX/Y/Z at `probe` m, speedup, shelter (Winstral's Sx), sep; a volume 'wind' (u, v, w, flag). Pages:
  `createWind(renderer, { nx, ny, nz, dx, dy, origin, ground, stability })` from `daedala/solvers/wind`, `solve({ toward })`
  when the wind turns, `U.speed`/`U.gust` live, `windNode(p)` (TSL, gusts in) for particles, cloth, ropes, fire;
  `readback()` + `setSnapshot` and `windAt(x, y, z, t)` on the CPU (the same gusts). Keep dims even (multigrid halves
  them); dy about dx / 2 resolves the ground better for little cost.
- **Snow:** `snowcover` (snowfall by flake paths through the wind, shedding past repose, settling) and `drift` (wind
  transport: threshold by age and crust, scour, lee loading, wind slab and crust; exact mass with `edges: 'periodic'`)
  run `daedala/solvers/snowpack` on the GPU over a height field; `snowcover` also takes a mesh (per-point flake rays).
  Layers snow (m), swe, density, age, crust, slab, exposure, change, scour, deposit. Pages: `createSnowpack(renderer, {
  nx, nz, dx, origin, ground, wind })`, `step(dt)` (any dt: the moving snow goes at most a cell a step), `U.snowfall`
  (m w.e./s), `U.windSpeed`, `U.temperature`; `surfaceAt(xz)` (depth, crust, slab, moving snow) for materials and height
  offsets, `readDepth()` for the CPU. Fresh snow drifts at 5 m/s, month-old snow needs a gale: set `age`.
- **Cornices and snow bridges:** `cornice` grows overhanging cornices on lee crests (found on the field or given as
  polylines) storm by storm in sections, joined as a signed distance and meshed: points carry strata, crack, grow and root
  (a page grows them in a time-lapse by mixing root to P at `grow`). `snowbridge` spans crevasse polylines (width, depth):
  thick at the lips, thin and sagging mid-span, wide gaps bridged less, some holed; points carry thickness (thin snow glows
  blue), span, hole. Both are heavy at small voxels (0.15 to 0.3 m): decimate for distance. A designed crossing: give the
  crevasse polyline a `bridged` point attribute (1 over the bridge, 0 elsewhere) and only that stretch is bridged, the gap
  open either side of it, whatever `cover` and `span` say.
- **Rime and the snow's look:** `rime` grows rime thickness into the wind on meshes (Makkonen: E w V t / rho; thin things
  catch more); `daedala/nodes/snow`: `snowShading({ position, normal, color, roughness, cover, depth, crust, slab, wind })`
  (powder, crust with sastrugi, slab, glints as polished facets lit by the scene, subsurface blue) and `rimeShading` (white
  feathers into the wind, an `offset` to add to the position); `createSnowfall`, `createDrift` (blowing snow where a
  source says snow moves) and `createPuffs` (banner clouds, spindrift) take any wind node. Use `hashf` for float seeds
  in TSL: three's `hash()` truncates a float to an integer first.
- **Wet stone, wet ground:** `daedala/solvers/wet`: `createWet(renderer, { dims: [n0, n1, n2], dx, origin, axes, dry, reach, levels })`
  (a box; `dims: [nx, nz]` with `ground` for a height field). In your own compute pass call `wet.touch(p, amount)` where water
  strikes (atomic, so any number of particles may touch at once); `wet.step(dt)` each frame takes the touches up, creeps them
  `reach` metres, dries them by e every `dry` s and holds cells under `levels` (one per column) wet. Materials read
  `wet.wetAt(positionWorld)` (darken, gloss). `rime: {...}` plus `U.cold` freezes wet cells; `rimeAt(p)`. `U.rain` wets all.
  A box in a turned frame (a waterfall's own): `axes: [[dx, 0, dz], [-dz, 0, dx], [0, 1, 0]]`.
- **Ripples on a pond or a pool:** `daedala/solvers/ripples`: `createRipples(renderer, { nx, nz, dx, origin: [x, z], axes, mask,
  speed, life, foam: { life, make, flow: p => vec2 | velocity } })`. `poke(x, z, amount, radius)` from the page (a hand, a
  fish, a leaf: make radius at least four cells or the rings run slow), `hit(p, amount)` inside your own compute pass where
  drops land (a particles pool's landings), `U.rain` (drops per m^2 per s) and `U.rainDent`; `step(dt)` each frame. The volume
  is kept (dents push water aside) and non-water cells are reflecting shores. Draw the surface at level + `heightAt(p)` with
  `normalAt(p)`, `foamAt(p)`, `bubblesAt(p)`; `insideAt(p)` fades it into other water at the grid's edge. A grid in a turned
  frame: `axes: [[dx, dz], [-dz, dx]]`.
- **Icicles:** `icicles` grows one from each drip point (on the underside of the edge, with a `rate` attribute): length
  `length * cold * x e^(1 - x)`, x = rate / `peak` (none dry, longest at the peak, short where water runs too fast);
  closed rippled spikes with `along` (0 top, 1 tip) and `root`, so a page can grow them with the season by scaling each
  vertex toward its root. `icicleLength(rate, {...})` gives the rule.
- **Wood that never repeats:** `daedala/nodes/wood`'s `woodGrain({ along, across, depth, seed, ring, light, dark, knots,
  fibre, aa: true })` draws a board's grain in a page's material from its own log (rings round a pith of its own, the face
  dipping through them into cathedral arches, runout, a knot now and then, the board's own tone). Give every board a seed
  and its points their place across it and depth below its face (two attributes); `aa` fades rings finer than a pixel.

- **Shapes to keep out of:** `sdf` turns closed meshes and height fields (their union) into a signed-distance volume (field
  `sdf`, negative inside). Pages bake its layer and call `createSdf({ data, dims, origin, dx })` from `daedala/solvers/sdf`:
  `distanceAt`/`normalAt` on the CPU, `tsl.distance(p)`/`tsl.normal(p)` in compute passes and shaders. Give it a box that
  holds the surfaces nearest every cell (distances are carried only from triangles the box reaches). Inputs are measured
  one by one and joined by least distance; `sign` per input: 'parity' for closed meshes, 'normals' for an open face (a cliff
  hung in front of a height field), trusted within `normalsBand` of it.
- **A tour's camera path:** `daedala/solvers/path`: `makePath({ keys: [[t, eye, look], ...], clearance, relax })` makes a
  centripetal Catmull-Rom curve through the eyes, optimised off obstacles (`clearanceFromSamples({ surface, balls, want })`
  for surfaces sampled with normals and things as balls, or `clearanceFromSdf(sdf, want)`), timed by arc length (a
  monotone cubic: even speed, holds where two keys share a place), its gaze on a critically damped spring; `playPath(path)`
  gives `{ eye, look }` at any time for a page; `path.report` has the least clearance and the acceleration (`motion`).
- **A machine that collides as it is drawn (edition 2):** give each body `draw: [pieces]` instead of `shapes` (a piece is
  box, roundBox, sphere, cylinder, capsule, cone, torus, tube, lathe, extrude or mesh, at, rotate | quat, material, look,
  mass, collide), and draw the page from them with `daedala/solvers/machine-drawn`'s `drawnGeometry(piece)` and
  `pieceQuat(piece)` (machine.json keeps each body's `draw`): the colliders are made from the same pieces. Cloth and ropes
  collide with the bodies; `rope:<name>` points are a chain of beads (machine.json's `ropes[].beads`, `cutBead`). Read
  `detail.machine.penetration` after a run (the worst overlaps of parts, cloth, ropes and particles, each with `point`, the
  world point of its deepest overlap: frame a camera on it); declare parts made to touch in `joined: [{ a, b, why }]`. A
  body a rule acts on wakes with what is attached to it (`wakeOnRule`): leave out `canSleep: false` for parts that only
  move late. A small part that spins fast (a shard) wants `trackFps: 2 * fps`. A hinge motor's `speed` is in degrees a
  second, not radians. Its sizes and work are bounded (`MACHINE_LIMITS` in `daedala/solvers/machine-limits`, its `machine...` work budgets in `WORK_LIMITS`:
  a draw piece's segments up to 2,048, a lathe's profile 512 points, 65,536 colliders in all, 16,384 boxes a region): an
  `over_limit` names the one it hit; an audit past its budget says `penetration.stopped` and fails its check. Edition 1
  (no `"edition"` in daedala.json) is Daedala 0.1's machine exactly; a nested project has its own edition.
- **A replay of a quick moment:** `createDirector({ ..., options: { replays: [{ from, to, at, speed: 0.2, shot, focus }] } })`
  plays `from`..`to` again from another angle once the run reaches `at` (`at(r).replay` is its index there).
- **A pour drawn as one stream:** `createLiquidSurface(renderer, player, { stretch: 0.016, thin: [0.25, 1.1, 0.4] })` (the
  source needs `buffers.vel`; cache players have it).
- **A camera that follows a run:** `daedala/director`'s `createDirector({ stages: [{ name, t, done, focus: [x, y, z] |
  { part, offset } | { points }, shot: { kind: 'static' | 'track' | 'orbit' | 'push' | 'crane' | 'wide', eye, eyeOffset,
  distance, azimuth, elevation, fov, lead, hold, slow, slowAround: [t0, t1], cut, follow, ease } }], duration, poseOf(part, t)
  -> { p }, overview: { centre, radius, eye, look }, options: { intro, reveal, minShot, smooth, ... } })` plans an opening on
  the overview, a shot per stage that fired (t >= 0) from its t - lead until the next one's, slow motion eased in and out
  (sim time against playback time: `timeline.simAt(r)`, `realAt(s)`, exact inverses), and a closing arc back to the
  overview. `at(r)` -> { eye, look, fov, simTime, speed, shot, stage, active, cut } is pure in the playback time r (scrub,
  replay, run backwards: the same picture), following moving parts by a window average of `poseOf` (no lag on steady
  motion). Pass daedala/tracks' pose as `poseOf`. `frameShot({ points, fov, aspect, direction })` frames a set of points.
- **Placing things without overlaps:** `settle` takes candidate points (P, `orient` quaternion or N and yaw, `scale`, `tpl`
  naming the template, and optionally `priority`, `clearance`, `fixed`, `minScale`, `onGround`), a height field to stand
  on, and the templates; it keeps what fits (shrinking, then moving, then leaving out what does not) and writes `orient`,
  `scale`, `shrunk`, `moved`, `tilted`. Assert on `detail.settle.overlaps`, `floating` and `buried` to keep a scene clean.
  Pages and bakes can use `daedala/solvers/settle` (`fitShape`, `settle`, `measure`) directly.
- **Schools and flocks:** `boids` steers agents by their neighbours (apart, in line, together), per species a `goal` (with
  `goalRadius` to roam round it), a `vortex` to mill round (a tornado: `vortexHeight` either way along the axis, `vortexTaper`
  wider at the top, `vortexLean` [x, y, z] bending its top off the axis, `vortexFill` a ragged shell, `vortexSpread` through its
  height, `vortexLoose` a share drifting out and back; keep `cohere` low or it breaks into balls), `predators` to flee (they split round one that moves),
  an `sdf` input to keep `avoid` metres off, a ceiling and floor, and the `flow` that carries them. Pages use
  `daedala/solvers/boids`: `createBoids(renderer, { species, positions, sdf: createSdf(...).tsl, flow: (p, t) => TSL })`, then
  `step(dt)` each frame, `setSpecies(k, {...})` and `setPredator(k, at, radius, velocity)` live, and draw instances straight
  from `buffers.pos` (xyz, species), `buffers.vel` (xyz, tail-beat phase) and `buffers.aux` (turn rate, speed, panic).
  Levels of detail: `near([{ start, end, max, radius }])` lists, each frame (`update(cameraPosition)`), the agents of each
  range within the radius (up to max) and flags them: draw the finer body with `count = max` reading `lists[k].ids[offset +
  instance]` (-1: none), the plain one skipping the flagged. A fish holding a spot near its goal needs a short `goalRamp`
  (default 2 m: the pull grows to full over that far past `goalRadius`).
- **Walking animals:** `daedala/solvers/gait`: `createGait({ legs: [{ hip, lengths: [2 or 3], bend, fore, side }], ground: (x, z) => y,
  stride: v => m, lift, height })`, then `step(dt, { position, yaw, speed })` each frame: each leg's `foot`, `stance` and `joints`
  (hip, knee, (ankle), foot) to pose a skeleton, and `body` { lift, pitch, bob }. `setGait('walk' | 'trot' | 'bound' | 'biped')`.
  Planted feet never slide; drive the animal's position yourself and the legs keep up (turning on the spot steps them too). Waders: `gait: 'wade', swing: 'step'`
  (up out of the water, carried, set straight down) with `clear: (x, z) => waterY` and a `foothold(leg, p) => p | null` rule
  (asked once per step: keep feet off stones, in the depth they like). Speed 0 mid-step sets the lifted foot down first.
  `reset(feet)` stands the feet anywhere (after a landing). Birds' legs: `solveBirdLeg(hip, foot, [thigh, shank, tarsus],
  lateral, { phi0, ratio0 })` (the thigh follows the fold, the ankle bends back); `legs[i].swing`, `.landed`, `.yaw` for toes.
- **Bodies for walking animals:** `daedala/solvers/body`: `buildBody({ parts: [{ bone, kind: 'cone', a, b, r0, r1 } | { bone,
  kind: 'ellipsoid', c, radii, axes? }, tag? ], cell, blend, skinBlend })` blends shapes hung on a skeleton's bones into one
  closed skin (surface nets) with normals, `skinIndex`/`skinWeight` (four bones a vertex, from the nearest shapes) and a
  `tag` per vertex (the part it is nearest: colour hooves, nose and eyes by it). Build the rest pose with legs straight down,
  make a `THREE.SkinnedMesh` from it, and let the gait pose the leg bones. A cell of about a centimetre resolves a deer's
  cannon bones; `blend` (m) sets how far shapes run into each other.
- **Crowds of people:** `daedala/solvers/crowd`: `humanFigure({ height, build, clothing: 'trousers' | 'coat' | 'longdress' |
  'skirt', hat })` blocks a person in on a standard skeleton with tagged parts (TAGS: skin, hair, top, bottom, shoes, hat), and
  `bakeWalk(figure, { cell, frames, speed })` makes the body (body) and bakes one walk cycle from gait (feet planted, hips
  dipping at double support, arms swinging against the legs) into frames of skinned positions and normals, plus a standing
  pose; a page draws instances and plays frame = fract(distance / cycle) x frames.
- **People and animals that use their hands:** `daedala/character/*`. A body from MakeHuman's CC0 assets
  (`character/makehuman`: `parseObj`, `macroTargets({ gender, age, muscle, weight, height })` + `applyTargets`,
  `fitSkeleton`, `parseWeights`, `parseProxy` + `fitProxy` + `proxyWeights` for clothes, hair, eyes, brows, teeth;
  `renderMesh` for the GPU; check each asset's licence line) or `humanoidSkeleton({ height })`; then
  `createRig(skeleton, { roles: ROLES_MAKEHUMAN })` (`fk`, `localQuats` for three.js bones, `limitJoint`). Pose it with
  `character/ik` (`solveLimb(rig, pose, 'L', 'arm', { pos, rot, pole })` is exact within the limits; `lookAt`) and
  `character/hand` (`gripOffset` is where a thing sits in the hand: hand target = thing's pose x offset^-1;
  `gripPose` closes the fingers until they touch). For a whole performance, `character/motion`'s
  `createPerformer(rig, { actions: [{ t0, t1, kind, target }], objects, ground, start })` and `run({ t0, t1, fps,
  onFrame(t, pose, info) })` (info.holds: item, hand, offset: an item's pose is the hand bone's pose x offset). Kinds:
  walk { path }, turn { facing }, crouch, kneel { knee }, sit { at, facing }, stand, pick { pieces | prop, hand 'L' |
  'R' | 'both', hold 'one-hand' (gathered into the left hand) | 'armful' | 'two-hands' }, place { piece, hand, pose }
  (released at 72% of the action; a piece carried in that hand is turned in the fingers to its setting grip on the
  way, and `info.holds`' offset changes with it, so record each hold's offset per frame or as a blend; the last of the
  way in it pivots in the fingers about the grip until it lies exactly as it is let go: `info.hands[h].target.settle`
  gives that stage's window (`u0`, `u1` of the action), a second blend for a page to replay; every change of hold, a
  place's turn, a pick's slide down a fork, an eat's slide up it and back, carries its `u0`, `u1`: record them as stages
  and blend them in turn), give | take
  { item } (to: 'dog': held out low at `extra.meet`), strike, shield { point }, blow { point }, stretch (both arms up over the head and down), look-at. Bake with
  `character/clip` (`clipRecorder`, `finish({ tolerance })`, `packClip`; pages `unpackClip` + `createSampler`: any time,
  any order, so a page can jump). A planted foot whose target cannot be kept is the usual sign of a posture asking too
  much: kneel nearer, or give the reach a hip hinge. Dogs: `character/dog`: `dogSkeleton(proportions)` (`DOG_PROPORTIONS`:
  height, length, legs, girth, bone, chest, head, muzzle, skull, muzzleWidth, muzzleDepth, stop, neck `{ length, carriage, girth
  }`, eyes `{ angle }`, ears `{ length, width, type: 'erect' | 'semi' | 'drop', fold }`, tail `{ length, girth, carriage, curl }`;
  or a breed: `dogBreed('german-shepherd' | 'labrador' | 'border-collie' | 'husky' | { mix: { name: weight } }, overrides)` ->
  `{ proportions, hair, coat, tip, targets }`, and check a dog you change with `dogMeasure(body)` against `targets`; pass the
  breed's `tip` to `dogFur`, as it tips some of a mask's hairs lighter by where they grow), `dogBody(skeleton,
  { coat: (p, n, tag) => rgb })` (the pattern is the caller's, on the reference dog's points; `dogSkinColor(tag)` for the
  bare parts, `coatNoise` for ragged edges), `dogFur(body, { count, tip })`, `createDogMotion(rig)`. Animals that walk on
  four legs: `character/quadruped` `createQuadruped(rig, spec)` (roles, gaits `{ offsets, duty(v), freq(v), lift }`,
  postures, transitions and their order, habits; a dog's in `dogMotionSpec`): `plan([{ t, kind: 'sit' | 'stand' | 'lie',
  at, facing, mood }, { t, kind: 'visit', to, arrive, leave }, { t, kind: 'go', to }, { kind: 'lie', circle: 1, doze: true
  }], { ground, seed })` once, then `pose(plan, t, { attention: t => [{ point, weight }], events: [{ t, point }] })` -> `{
  pose, feet, face, breath, state }` at any time in any order; `footfalls` for checks. Measure planted feet on the rig's
  own fk (what is drawn), not on the targets. Fur on any skinned creature: `daedala/nodes/fur` `furRoots(pieces, { count,
  groom (maps per vertex or a field), color, tip, clump })` then `furStrands({ data, skeleton })` (one draw; `setCount`
  for the level of detail, `U.pixel` from the camera each frame); the skin under it `furBaseMaterial()` with the grooming
  in the geometry's `tangent`. Locks (clump) are what make a coat read as hair; strands as wide as a few real hairs.
  Strands take no shadow maps by default (`shadows: false`) and a fast hair model (`shading: 'fast'`): that keeps a coat
  near a millisecond close up; give `setCount` a count that goes with the square of the creature's size on screen. A dog's
  face: `face.smile` from `pose` draws the mouth's corners back (move the `lipL`/`lipR` bones back by it in the page), and
  slide the `tongue` bone out by `face.tongue`. Cuts in `buildBody` may each carry a `tag` (nostrils as nose) and a `soft` width that rounds the edge
  they leave (lips: a sharp cut not square to the grid shows as steps). A dog's head: its lips' line is `lipLineY(z)`, its
  ears' outline `EAR_SHAPE` (width, tip radius, wrap, fold); draw the `lipEdge` and `mouthBack` pieces with the other small
  parts, and spread the tongue's front bones across (scale x) as it lolls, more at the tip. Draw the `flewsL`/`flewsR`
  pieces (the upper lips over the lower; their outsides grow hair) with them too. The tongue is a flat blade
  (`TONGUE_SHAPE`), bent by `spec.tongueLoll` and swung by `habits.tongueSway`; slide its bone out along itself by about
  7 cm times `face.tongue` and thin its front bones (scale z by 1 / sqrt of the spread). Each piece's `thin` (0..1) is how
  thin the tissue is: give it to a translucency term (three's `MeshSSSNodeMaterial`'s `thicknessColorNode`) for the
  tongue's edges and the ears. Short hair needs many strands: a muzzle's 2-7 mm hair takes ~100 strands per cm2 to cover
  its skin (dogGroom gives it the density), and `furBaseMaterial({ streaks })` draws the coat's grain on the skin between
  them. The `muzzle` proportion changes the muzzle only, ahead of the stop. `buildBody`'s smooth union bulges where shapes
  overlap (about blend x ln of how many): measure the surface it makes rather than reading it off the shapes' radii. Shading: `daedala/nodes/human` (`skinMaterial`,
  `clothMaterial({ looks: [{ look: 'canvas' | 'flannel' | 'denim' | 'leather' | 'felt' | 'twill', tint, pattern }],
  garment, uvScale })`, `hairMaterial`, `eyeMaterial`, `cardMaterial`, `teethMaterial`).
- **Bodies that move like people (gait, chairs, idle life, self-collision, heat):** the performer does these itself;
  the parts are reusable. Walking (`character/gait`): `planGait(path, from, t0, t1, dims, { seed, ground })` lays steps by
  the walk ratio (a short first step after the weight shifts onto the standing foot, a closing step), `gaitAt(plan, t)`
  rolls each planted foot heel-flat-ball-toes without sliding, swings the other along the published hip/knee curves
  (`GAIT_NORMS`, `norm(name, phase)`: Perry, Winter, Kadaba), sets the pelvis's height from the standing knee's curve
  and its tilt, drop and turn, the thorax against it, the arms with the opposite leg. Measure a walk as a gait lab
  does: `gaitAngles(rig, world, rootRot)` per frame, `compareGait(strides)` -> r, RMS, peaks per joint (expect r > 0.9).
  Chairs (`character/seat`): a `sit` with `{ at, facing, armrest: { out, up, fwd } }` and a `stand` out of it run
  Schenkman's phases (feet drawn back and bottom forward in the last second seated, nose over toes, seat-off at 34%,
  hips and knees extending together; sitting: two steps back, a reach for the armrests, the seat taken at 72%); seated
  hands rest along the chair's arms. Sitting down is slower than standing up (2-3 s to settled): followed by a seated
  action (a wait, `rotate-stick`, `eat`), the seat is taken at the end of the sit's window and the settling back runs
  1.1 s into that action (`sitTiming`), so give a sit 1.5 s and the action after it the rest. A hand holding something
  keeps it and stays off the armrests; a long one held by its handle (a roasting fork, `hold: 'stick'`) is carried pointing
  ahead and up, never trailing on the ground. Squatting to set a thing down low, the trunk leans no further than a squat lift
  (`squatTrunk(h)`: 42 degrees for hands 29 cm up, 61 at 5 cm) and the hips drop instead; the head bows at most 45
  degrees, the eyes doing the rest. Looks turn by angle round the front of the body (a look swapped from behind to ahead
  no longer bows the head on the way); the hat fidget takes the brim's edge from beside the head, the head levelled, the
  hand up beside the face at the brim, palm in, the finger and thumb closing as it comes onto it. A
  hand-over (`give`/`take` with `extra.meet`) is held by its two near ends, each hand from its own side; seated, pass
  `extra.makeWay` (0..1) to draw the feet back while someone walks past in front.
  Balance: a state with `balanceW` keeps the centre of mass (`character/collide`
  `massCentre`, Winter's segments) 3 cm inside the support, anticipating a foot's lift, rate-limited. Idle life
  (`character/idle`, used for every wait over 6 s): `breathAt(t, seed)` (12-16 a minute, the chest and shoulders rise),
  `swayAt`, `idlePlan(t0, t1, seed, { posture, warmth })` + `idleAt` (shifts, leaning in with the elbows on the knees,
  hands to the fire, rubbed, clasped, the hat, a scratch, ankles crossed; standing, the weight from one foot to the other
  again and again), all functions of
  t; pass `idle: { warmthAt(t), fire }` to the performer. Self-collision: `bodyCapsules(rig, { fit: { positions,
  skinIndex, skinWeight } })` (a trunk of two side-by-side capsules for its oval section, limbs, head; fitted to the
  clothed mesh; `extra` for what is worn and hair: a brim's ring, a crown, a ponytail hanging (`hang`) or laid to
  another bone (`b: { bone, at }`)) passed as `capsules` keeps hand targets out of the body and turns elbows and knees
  clear, smoothly frame to frame; the head turns first and gives way to the hands, the arms (as their own solve puts
  them) and the legs, and the trunk straightens or turns off a hand or working arm its bowed head would be on, so the
  head and the elbows never pull against each other; changing posture, resting and carrying hands go from one
  posture's place to the other's with the body. Check a baked clip with `clipPenetration(rig, capsules,
  sampler.sample, { limit, allow })` (every frame and half frame; `allow` for soft folds like the belly on the thighs;
  `overLimit` counts pairs, one per pair per sample). Fit with `sections: true` so the limbs are measured by direction
  where an arm meets a leg (`radiusToward`, `pairDepth`): a thigh's bone runs well behind its middle, so a round capsule
  about it misses its front by several centimetres and a hand resting there sinks in; the performer then keeps resting
  hands and forearms on the legs' real surface. Heat (`character/hazard`): `hazardGrid` over a baked
  field (e.g. kW/m^2), passed as `hazard: { at, hot, limit, rest, centre, reach }`: pieces placed into the hot zone are
  held by the far end (`farEndGrip`), brought in low from outside, let go from where the hand is under the limit
  (`safeRelease`) before tPlace and tossed the rest of the way: a free flight (`tossArc(from, to, T)`: gravity alone, a
  steady turn), the gentlest lob that is clear, the hand swinging through the release with the piece's speed over the ground.
  The performer's `seg.rel` carries `{ pose, T, tRel, v0, arc }`; draw the flight with `tossArc` from where the piece
  left the hand to its place (the same function the performer chose it with), the hand snatched back; resting hands
  and bundles kept back from it. Standing, the toss is let go
  from a standing reach at about hip height; `mode(piece)` `'drop'` sets a piece down by hand where the heat allows;
  give `clear(piece, pose, t)` (is the piece clear of what is already in the fire there?) and tosses and drops are let go
  clear of it, a straight way in preferred, and `peak` (the brief heat a hand may take) for drops let go straight over
  their place. Several sticks taken in one grab are drawn together in the hand (`target.regrips`: a stage each); a piece
  taken in both hands is taken from above, each wrist out on its own side. `skewer { prop, food }` loads a roasting fork:
  its hand slides up the shaft, the other takes the food from where it lies and pushes it onto the tines (give the food
  an object with a pose). A thing to be put away rather than set down (a matchbox after the match) goes in
  `stow: [{ item, t }]`: the hand takes it to the front trouser pocket (on the thigh's front) and the hold ends at t (otherwise it stays in the hand
  for good and is carried as that hand's bundle). Sticks taken one by one from a bundle in the other hand are held out
  to the taking hand and pushed out of the bundle first; tosses also try release points beside the line to the thrower
  and prefer launches of 40 degrees or less; kneeling or squatting they are also let go from higher up (the chest), so a
  near-upright piece in a teepee comes down over the others on an easy lob instead of nearly straight up from the knee
  (if the heat allows, setting it down by hand, `mode` `'drop'`, is better still). The hands keep to a person's pace on
  their own (a reach no faster than 2.4 m/s about the pelvis), rests and fidgets stay within the arm's reach, a hand
  braced on the ground comes off it over a while, and `stow` puts a thing into the pocket's mouth on the thigh's front; food eaten leaves the hand with the last bite; a figure
  with a `group: 'hair'` capsule hanging down its back scratches the side of its head. Give the motion `capsules` and it
  also keeps the limbs clear halfway between frames, as a clip's playback blends them. Check exposure with
  `exposure(samples, { peak, peakFor, sustained, window })` (peak, longest over the peak, the windowed average, the
  thermal dose). Keep where a person kneels sensible yourself: close only while a fire is small.
- **Faces and clothes close up (0.5 to 1 m):** `skinMaterial({ map, face, age, male })` with `face` from
  `character/face`'s `faceLandmarks(skeleton.bones, restPositions, isBody)`: pores, age-scaled forehead lines, crow's
  feet and nasolabial folds as relief, warm nose/cheeks/ears, darker under the eyes, lips, a dark mouth inside, wet lid
  rims and tear ducts, an oily T-zone as a clear-coat lobe. `eyeMaterial({ map, irises: [{ c, r }] })` (limbal ring, iris
  fibres) plus `corneaMaterial()` on the eye mesh's cornea faces (additive: only the catchlight and reflections);
  `cardMaterial({ role: 'brows' | 'lashes' })` blends hair cards; `hairMaterial({ strands })`; `tongueMaterial`.
  Expressions: `character/face` `faceAt(t, seed, cues)` (blinks, squints, smiles, brows, speech shapes, yawns, chewing as
  seeded functions of time), `applyFace(rig, pose, controls)` (jaw, lids as bones), `unitWeights(controls)` (weights of
  MakeHuman's CC0 expression-unit targets as morphs), `faceFromBones(rig, quats, t, seed, cues)` (a played clip's jaw and
  lids, with the morph-only controls added: a page needs no extra track). Clothes: `clothMaterial` options `seams`
  (a [seam distance, along, hem distance] attribute: raised seams, rows of stitches in the look's thread, folded hems,
  dark cut edges), `wrinkles: { attr, act: uniformArray(9) }` (folds where elbows, knees, hips, shoulders and the waist
  bend, set each frame from the joints), `body` + `wear` + `dust` + `knees` (denim fades and whiskers, sun-faded canvas,
  hem and boot dust), `details` (pockets, flaps with their shadow, buttons, snaps, rivets, belt loops, a placket, a
  fly, placed in rest space), `inside` (both faces, the inside darker). `bumpNormal(height, baseNormal)` turns any
  height in metres into a normal.
- **People at 0.3 to 0.5 m (skin, hands, hair, headwear, real seams):** `skinMaterial({ ..., subsurface: true })` switches
  to light scattered by colour (red wraps furthest and ignores the pores, transmitted through thin parts by their `thin`),
  pores as pits that dull the highlight, and a second sharper specular lobe where oily (forehead, nose) or wet (lips);
  add `freckles` (0..1), `marks: [{ at, r, kind: 'mole' | 'spot' }]` (rest-space points on the skin), `beard: { amount,
  length, colour }` (with `face`: hairs and their shadow over the jaw, chin, upper lip, cheeks below their line, under the
  jaw, in front of the ears; the same every frame) and `hands: attribute('hand', 'vec4')` from `character/skinmap`'s
  `handCoords(skeleton.bones, restPositions, normals)` (nails with lunulae and free edges, knuckle and palm creases,
  tendons and veins on the backs, redder tips and palms). `debug: 'beard' | 'hands' | 'pores' | 'regions'` shows a mask.
  `eyeMaterial({ irises, sclera: true })`: a warm grey white darker toward its edges, with vessels. Hair: grow cards with
  `character/hair` (`strandAtlas()` for their texture, `hairCards(scalp, { where, flow, length, width })`, `ponytail({ path
  })` with its tie), give the mesh their `tangents` (as the 'tangent' attribute) and `along`, and draw them twice:
  `hairMaterial({ map, tangents: true, along, alphaTest: 0.72 })` then the same with `soft: true` (blended edges, no
  sorting); a ponytail hangs by turning its cards each frame on the CPU with `turnCards(rest, along, out, { pivot: tie,
  axis, angle, sway })` in the bind space (positions, then normals and tangents with no pivot), before skinning carries
  them with their bone; keep its spring seek-safe (reset on a jump in time). Headwear: `character/headwear` `headBand(positions, { eyeL, eyeR, front, back })` then `capMesh(band)`
  (six puffed panels, eyelets as `details`, a button, a stitched bill, the opening over its strap) or `hatMesh(band, {
  crease, dents, pinch, brim })` (felt crown, band, bound brim, sweatband, a `stain` line), all on the head bone; push hair
  under it with `mesh.inside(p)`. Seams: `character/tailor` lines (`lineAlong` a limb's side, `lineAround` the trunk,
  `lineThrough` points on the front, back or top) into `seamField(...)`, then `clothMaterial({ seams: attribute('seam',
  'vec4'), seamStyle: 'designed' })`: stitches only where the garment has seams, per look `thread`, `rowGap`, `hem`,
  `edgeRows`; `body.hipX`/`crotchY` add denim's whiskers and honeycombs; `stain: { attr, amount }` for sweat at a band;
  `{ look: 'felt', matted: true }` for fur felt; `shadowOffset: 0.006` on a hat or cap (no self-shadow blotches where
  the sun grazes a brim) and a little `shadowLift` for thin felt.
- **Buildings close up:** `daedala/city` `detailBuildings(mb)` after `buildBuildings(list, { mb: new MeshBuilder({ record: true,
  centredU: true, face: true }) })`: every wall with real openings (reveals, glass set back, frames and glazing bars by period,
  doors with steps, shopfronts with fascias, cornices, quoins, timber framing, balconies) and roofs with ridges, gutters,
  dormers and chimney pots. Its layout (PATTERNS, windowColumns) is what a far shader should use, so near and far agree.
- **An economy on a land:** `daedala/city` `resourceFields(grids)` maps a world's grids to timber, stone, ore (bodies placed by
  the geology, exposed in valleys), clay, fishing grounds, fertile land and water power; `runEconomy({ kinds, candidates,
  demand, imports, cost })` steps production chains decade by decade: each kind `make`s a good from what it `use`s, opens at
  the best candidates by its `weights` over their access values (and `resource`, `place` tag, `spacing`, `maxSites`) when
  the open sites cannot meet the need, closes when its era passes, its `reserve` is worked out or it stands idle, and
  `reuse(site, year)` says what it becomes. Its flows balance (`flowBalance(result, year).worst` ~ 0; shortfalls are
  recorded per site in `short`). `networkCost(net)` costs goods over streets (use a trunk network: it is a Dijkstra per
  source), `footfall(net, { attractors })` says where shops go. The `economy` op does the same over candidate points.
  Typologies for it: mill, warehouse, works, brickworks, gasholder, headframe, enginehouse, watermill, sawmill, shipyard,
  bigbox, mall, deptstore, covered, theatre, ropewalk, tannery, brewery; `buildBuildings` returns their `marks` (chimney
  tops, wheels, sheaves, hoists, slips) for a page's smoke and moving parts.
- **Airfields:** `daedala/city` `siteRunway({ ground, length, rose, box, allowed, cost, distance, obstacles, obstacleCost })`
  tries every centre and heading whose crosswind coverage (`windRose`, `crosswindCoverage`: ICAO's 95% at the code's
  limit) is good enough, grades each (`runwayProfile`: the straight fit through the mean plus the ground's swells within
  the code's local and effective limits, with its cut and fill), costs it and returns the cheapest whose approach and
  take-off climb surfaces are clear (`surfaceLimit(rw, x, z)` is the permitted height there; `surfaceClearance` names the
  worst penetration; `rw.precision` true, 'a' or 'b' for an instrument approach). `RUNWAY_CODES` hold Annex 14's strips,
  grades, crosswind limits and surfaces by code. Flight: `approachTrack(rw, perf, { land, final, lead, exits, taxi })`
  (lead-in through waypoints with coordinated turns, the glide slope as a straight line in space, the exponential flare
  to the touchdown sink rate, braking to the first exit it can make, the taxi to the stand), `departureTrack(rw, perf, {
  from, taxi, pushback, lineup, course })`, `pathTrack(waypoints, perf, { v, bank })`, `sampleTrack(track, t)`; tracks
  are sampled every dt (x, y, z, heading, pitch, roll, v, phase). Noise: `trackExposure` (SEL of one pass), `ldenOf`,
  `noiseGrid({ grid, movements })` (Lden; movements with day / evening / night counts). Frames: x east, z south, headings
  compass radians; the wind given the way it blows.
- **Aircraft models:** `kit.airframe(spec, { lod })` lofts a fuselage (or a flying boat's hull), airfoil wings and tails
  (sweep, taper, dihedral), jet nacelles or cowlings with blades tagged per engine (`part` prop + index: spin them about
  the hub in a vertex shader), retractable or fixed gear (a tailwheel's contact where asked: a level model sits nose-up),
  floats and struts; `arrays` are ready for an instanced mesh, `marks` give the lights' places. Far level a few hundred
  triangles. Typologies for airfields: hangar (timber, arched, portal), terminal (era '1930' | '1955' | '1972' | '2000'),
  pier, controltower, carpark.
- **The same plan in a page and in Node:** engines' `Math.sin`, `exp`, `log`, `pow`, `atan2`... differ in the last bits
  (Chromium's V8 and Node's do), and so does `**` above squares; a procedural plan (streamlines through a tensor field,
  above all) then drifts apart. `daedala/math/dmath`'s `installDeterministicMath()` on the planning worker's `Math` and on
  the Node process that checks it makes them agree bit for bit (write `x * x`, `Math.pow`, never `x ** 3`).
- **Traffic near a camera:** `createTraffic` cars obey junction controls (`control(node)`); `step(dt, { lod: { x, z, near,
  far } })` steps cars beyond `near` every second call and beyond `far` every fourth (emergency vehicles always), and
  `tr.stepped` says how many it stepped. A signal's grant is taken back in the dilemma zone (can still stop, would not
  reach the line before the red); a car still in a junction's box is not granted it again.
- **A church on any lot:** the `church` typology fits the largest nave the lot holds when the street-centred one will not,
  its tower toward the street, a chapel on a tiny lot: never a plain block.
- **Chimney smoke for a whole city:** `daedala/nodes/plumes` `createPlumes({ capacity, puffs })`: soft puffs that rise, slow,
  grow and drift downwind, all on the GPU (one draw); `set(k, { x, y, z, kind: coal|steam|wood|kiln|fire, born, died, shift
  })`, `commit()`; `U.time/year/tod/night/wind`. `puffAt` is its CPU twin for checks.
- **Conifers:** `conifer` (presets douglas, ponderosa, subalpine, lodgepole, sapling, snag) -> `treeskeleton` (`output: 'graph'`
  and `'curves'`) -> `sweep` the curves for wood, `needles` on the graph for foliage (`style` spray or tuft; `layers: 2` for full
  sprays, `tuftCards: 3`-`4` for pine brushes; each card has `depth` in the crown and the crown normal `Nc`: in the page darken
  cards by depth and bend their normals toward Nc, or the crown reads as scattered flat cards) -> `fuel`.
- **Wildland fire:** `firespread` burns a height field whose `fuel` layer indexes `models` (fuel model codes: FM1..FM13,
  GR/GS/SH/TU/TL/SB, NB9 for bare ground) with `moisture`, the 20-ft `wind` (`{ speed, toward }` in degrees) and optional
  canopy layers (base, density, cover, height) for torching and crowning; it writes arrival, intensity, flame, crown, severity,
  ros and state. Pages use `daedala/solvers/firespread`: `createSpread({...})`, then `ignite(x, z, t)`, `advance(t)` each frame
  (events: surface, torch, crown, spot, out), `firebrands()` to animate embers and `spot(x, z, t)` where they land,
  `setWind`, `setMoisture`, `removeFuel(polyline, width)`, `suppress(coverage, t)` (retardant in L/m^2 per cell: holds where
  it reaches `retardantCoverage(model)`, puts out the flames it covers). `rothermel(model, env)` gives one fire's rates and intensity.
- **A campfire:** `campfire` burns fuel laid by hand, piece by piece: `fuel: [{ id, type: tinder|kindling|stick|split|log,
  length, diameter, tPlace, pose: { pos, quat } }]` (the long axis is local +Y; a split is a quarter round of a log of
  `diameter`, its bark arc toward local +Z), `ignition: { t, point }`, `blow`, `wind`. Assert on `detail.campfire`
  (`peak`, `flameHeight`, `plumeFlameHeight`, `heatOfCombustion`, `accounting`, `massBalance`, `charRate` with
  `exposure: { flux }`, `bed`). Bakes and pages use `daedala/solvers/campfire`: `runCampfire(opts, { until, every,
  onFrame })` records every segment's surface temperature, char, mass, radius, flame height and ash per frame, the
  pieces' poses (falls, breaks), events (catch, break, fall, merge, sparks, pops) and the fire as a whole (heat release,
  flame height and lean, smoke rate and colour, lumens and colour temperature, the bed); `fire.heatAt(p)` for anything held
  near the fire, `roastHotdog` for food, `fire.lay(pieces)` for a fire tended as it burns. Lay sticks while the kindling
  blazes, splits once the sticks do, logs on a bed of coals: a big piece on a small fire smothers it. Give it the ring's
  stones as `solids: (x, z) => y` (the height of their top there, -Infinity off them: a heightfield sampled from the
  stones as drawn) so a broken piece that falls toward them rests against them and not inside them.
- **Fire in a town:** `daedala/solvers/urbanfire` spreads fire building to building over a graph of footprints (`poly`,
  `height`, `storeys`, `wall`: timber | board | brick | stone | metal | concrete | glass, `roof`: thatch | shingle | tile |
  slate | metal | flat, `use`, `sprinklers`): `createUrbanFire({ buildings, wind: { speed, toward: [x, z] }, seed })`, then
  `ignite(i, t)`, `advance(t)` (events: ignite with `how` radiation | contact | party | brand, full, roof, collapse, out,
  controlled, demolish, brand), `suppress(i, L/s)` (water: about 1 MW a litre a second), `protect(i, L/s)` (wet walls),
  `demolish(i)` (firebreaks), `setWind`. Per building: `stage`, `ignitedAt`, `fullAt`, `roofAt`, `collapseAt`, `outAt`,
  `hrr(i)`. Radiation by each wall's view factor (`wallViewFactor`), flames leaning with the wind (Heskestad, Thomas),
  party walls, firebrands onto roofs. Fires run downwind, masonry and wide streets hold, sprinklers keep it in a room.
- **Lightning:** `lightning` grows a cloud-to-ground bolt over a height field (dielectric breakdown: the leader branches where
  the field is strongest); points with `top` or `height` as a second input are grounded objects, struck when the leader comes
  within the striking distance (10 I^0.65 m, `current` in kA). On sloping ground the leader drifts to higher ground; `cloud.pull`
  (0..1, in `daedala/solvers/lightning`) keeps it under the cloud's centre so the tallest thing under the cell is struck. Polylines with `width` (1 on the main channel), `main`, `order`
  and `time` (when the leader got there); `count` bolts at once gives where they struck in `detail.lightning`. Pages use
  `daedala/solvers/lightning`: `createLightning({ cloud, groundAt, conductors, bounds, seed })`, `thunderDelay(m)`.
- **The sun's shadow close up:** one directional shadow map over a whole scene is centimetres a texel: brims, faces,
  hands and stones show its steps, and its depth bias lifts small things' shadows off the ground. `daedala/nodes/sunshadow`'s
  `sunShadows(sun, { camera, splits: [5], mapSize: 4096, base: { bias: 0.5, slopeBias: 1, normalBias: 1 } })` ->
  a node for `sun.shadow.shadowNode`: fine maps over the first metres of the view (one per split, in metres of depth) over
  the light's own map, which the page keeps placing and sizing as before. Each extra map is one more shadow pass, costed
  mostly by the draws that cast into it (objects with `frustumCulled = false` are drawn in every pass), so start with one;
  `active: c => ...` skips a map with nothing under it (a camera high above the ground); `debug: true` tints each map's
  share. Bias, slope bias and normal offset are in each map's own texels, so they need no retuning when the splits change.
- **Dusk and twilight:** `daedala/nodes/twilight`'s `createTwilight({ units })` -> `{ U, skyAt(dirNode), update(sunDir) }`
  carries daedala/nodes/sky's Preetham day on through twilight to night: the zenith's light after measured values (about
  400 cd/m^2 at sunset, 8 at civil dusk, 0.035 at nautical, 4e-4 at astronomical; `zenithLuminance(depression)`), the glow
  over the set sun, the Earth's shadow rising in the antisolar sky as fast as the sun sinks with the belt of Venus over it,
  and the moonless airglow. `skyAt` is radiance in cd/m^2 x `units`: use it for a dome's colour and, along a view lifted a
  little above the horizon, for the haze's. Mind the dynamic range: a page's exposure should not let the horizon sky
  burn out at dusk, and a night sky with stars needs its own gain (a photograph's) over the fire-lit ground.
- **The night sky:** `daedala/nodes/stars`' `createStarSky({ lat, lst, magLimit: 6.5, faint: 9, radius })` -> `object`
  (add it to the scene), `U` and `update(camera, dt)` each frame. Real stars from the Yale Bright Star Catalogue and a
  faint field, the Milky Way (glow, star clouds, the Great Rift and other dust) in galactic coordinates, figures (`U.lines`
  0..1). Set `U.lst` (local sidereal time, h) and `U.lat`; frame +x east, +y up, +z south. Radiance is cd/m^2 times
  `U.gain` (a V = 0 star 2.54e-6 lux; the Milky Way's core about 1.2e-3 cd/m^2): under the page's own exposure for a
  twilight sky, fade the stars in with `U.gain`; `U.mw` 1.5 to 3 gives a photograph's Milky Way. It draws additively
  after the opaque scene (the ground hides it) at `radius`, inside the camera's far plane. `starAt('Vega')` gives a
  star's altitude and azimuth now; `altAz(raH, decDeg, lat, lst)` the same for any place.
- **Desert plants:** `desertplant` (`preset`: saguaro, teddybear, chainfruit, pricklypear, ocotillo, barrel, paloverde,
  mesquite, creosote, brittlebush; `height`, `seed`, `lod` 0 close up with spines as needles, 1 the middle distance with
  a fuzz shell where spines make the look, 2 far; saguaro `arms`, `ribs`, `holes`; ocotillo `leafy` (the share of canes in leaf); barrel `flowers`).
  The same seed is the same plant at every lod. Points carry `mat` (0 body, 1 spine, 2 card, 3 fuzz: split by it and give
  each its material: spines double-sided, cards cut out of the twig op's desert sprays' atlas, 4 x 5 cells of 20 cm in
  SPRAYS order, cell = `kind`; fuzz soft and translucent, glowing against the sun), `part`, `along` (areoles every 2.5 cm
  on a saguaro's crests: shade dots by it), `crest` (1 on a rib's crest; a card's depth in the crown), `tone`, `uv`,
  `sway` (wind weight). Pages import the builder itself, `daedala/desert`'s `buildPlant(preset, { seed, height, lod })`,
  and build the meshes in a worker: no packs to download. Place them with `desertscatter` over a height field with
  layers water, rock, wash, exclude (0..1, or bytes): `variants: { saguaro: 6 }` picks a variant by size, `densities:
  { creosote: 0.5 }` scales a species (each gets density x area x its mean habitat, not more), and
  `detail.desertscatter.clarkEvans` says how evenly each species came out (creosote about 1.2 to 1.3).
- **Life after a fire:** `succession` takes a height field with a `severity` layer (0..1) and the stand before the fire
  (points: species, height, alive) and runs the years after it; `at` picks the year (t = 0 the fire, 0.75 the first spring),
  `output: 'snags'` gives the dead trees with their fall year and direction. A plant may stand for many (`stems` within
  `spread`): draw clumps. `detail.succession.history[region][species][year]` is cover by year. Pages use
  `daedala/solvers/succession`: `createSuccession({ nx, nz, dx, origin, severity, before })`, `run(years)`, then `at(t)` or
  `atArrays(t)` at any time (`vigor` and `bloom` follow the seasons), `plants` with `sizeAt(plant, t)` to animate without
  re-running, `snags`, `events`.
- **Water in 3D:** `liquid` fills a box with particles on a grid (eight per cell at rest; `fills`, `jets`, a first input of
  closed meshes or points), obstacles as its second input (closed meshes, a height field, an `sdf` volume), floating bodies
  as its third (each connected part, `density`). It takes more substeps when the water is fast (`cfl`); `track: true`
  records the volume, particles and extent per frame, `probes` the pressure and velocity at points. Use `dx` so that jets and
  sheets are at least four cells across. Pages use `daedala/solvers/liquid`: `createLiquid(renderer, { nx, ny, nz, dx,
  origin, particles, sdf, maxBodies })`, `fill`, `emit`, `addJet`, `step(dt, 'auto')`; `setBodies([...])` each frame from
  Rapier and `readBodyForces()` back (force and torque, N); draw from `buffers.pos` (xyz, alive in w); `velocityNode(p)` and
  `densityNode(p)` sample it in TSL. `pressure: 'multigrid'` is cheaper for pages; bakes keep `mgpcg`.
  With other water: `coupleShallow(renderer, liquid, swe, { origin, bed })` (`daedala/solvers/liquid-swe`; the box on whole
  shallow cells): `claim()`, then each frame `liquid.step`, `exchange(dt)`, `swe.step`; `retire()` hands it all back.
  `coupleOcean(renderer, liquid, sea, { level, sides, band, rate, time })` (`liquid-ocean`; sea sides `'flow'`, `'y0'` too
  when the box stands in deep water): the sea comes in by its own flux and leaves through the sides, a relaxation zone holds
  velocity and level (adding and removing water), and water standing above the sea at a side runs out through it (a box may
  cut through rock the sea washes over); `sea` is an ocean, `openSea(ocean, { depth, anchor })` (the open sea's
  waves shoaled to a cove's depth) or `regularWaves({ height, period, depth })`; `biggestSets(sea, x, z, { span, window })`
  finds when the sets run highest. Op: `sea: { waves | ocean, depth, sides, time: 'biggest', runup, gauges }` reports
  `detail.liquid.sea` (mean level, each side against the sea, volumes in and out, run-up, gauges, `start`: the first frame
  kept against the sea) and with `cache` bakes the run (after `sea.spinup`, 3 s by default with a cache, so its first frame
  has settled into the waves; the sea's clock at that frame in its manifest; `cache: { surface: 0.4 }` keeps only the water within 0.4 m of each column's top,
  the skin a surface drawing needs, of each layer of water in a column: a deep box's cache a fraction of the size; at sea `above: m`
  keeps only the water standing that far over the sea's surface, what a surface drawn `over` the sea shows; a whitewater cache plays as a
  whitewater pool). Draw it with `over: { margin, own }` and `sink: 'auto'` on the surface (the sea
  stays drawn; the region shows where it stands clear of it). Rapier bodies: `coupleBodies(liquid,
  [{ body, halfExtents }])` (`liquid-rigid`): `sync()` before the step, `await apply()` after.
  Whitewater: `whitewater: true` on the op, or `createWhitewater(renderer, liquid, { count })` (`liquid-whitewater`) and
  `step(dt)` after the liquid's; its `pool` is a particles pool (kind 0 spray, 1 foam, 2 bubbles), drawn like any other.
  Drawing: `createLiquidSurface(renderer, liquid, { foam: whitewater.pool })` (`liquid-surface`): add `.mesh` to the scene
  and call `update(camera)` each frame before rendering (it renders its own passes); `whitewaterMesh(pool)` draws the spray,
  foam and bubbles. `createLiquidMesh(renderer, liquid)` (`liquid-mesh`): a GPU mesh, `update()` each frame (its shader
  takes a while to compile the first time).
  Caches: `cache: { dir, fps, whitewater }` on the liquid op, or `g.cache(name, node, { dir })` (rigid `bakeFps` frames,
  points, or a volume `field`); pages: `createCachePlayer(renderer, { url })` from `daedala/cache`, `await player.ready`,
  `player.update(t)` each frame; pass the player to `createLiquidSurface` as if it were the liquid.
- **Textures from geometry:** `bake` photographs geometry straight on (view 'front' for things built in the xy plane, 'top' for
  things lying flat) into an atlas field: `layers` 'alpha', 'normal' (normal_x/_y/_z as seen: x right, y up the image),
  'height', 'thickness' (every surface crossed), 'occlusion' (sky visibility from the viewer's side) and any attribute of the
  nearest surface (ids, masks, Cd); `sums` adds attributes up through every layer. `mode: 'atlas'` with `cells` puts each
  piece in the cell its `cell` attribute names (0 top-left; build every piece in the same cell frame); `mode: 'tile'` wraps
  whatever crosses an edge, for seamless tiles. Then `writeImage(result, { r: 'shade', g: 'leafid', b: ['normal_x', -1, 1],
  a: 'alpha' }, file)` from 'daedala' (top row first; WebP with cwebp afterwards). Noise tiles: fieldwrangle with `tnoise`,
  `tfbm`, `tcellular` (periodic: they repeat every whole tile, also when warped by each other).
- **Walking about and clicking on things:** `daedala/collide`'s `createCollider()`: `add(name, positions, indices, { flags })`
  (SOLID: bodies and thrown things meet it, STEP: a walker may step onto it, RAY: clicks find it; a twig is RAY only, a stone
  all three) or `addObject(object3d, name)`, then `await build()` (a Web Worker in a page; give `worker: () => new Worker(...)`
  if the page owns the worker file, which is one line: `import 'daedala/collide/worker'`). Then `ray(ox, oy, oz, dx, dy, dz,
  maxT, mask, out)` (no allocation; unit dir), `raycast(o, d, maxT, mask)`, `down(x, y, z, maxDrop)`, `capsule([x, y0, z], r,
  height, { stepBelow, ignoreBelow })`, `sphere(p, r, { from })` (give the last centre so one that passed through a face goes
  back), `nearest(p, maxDist)`, `triangles({ mask, box })` (e.g. a Rapier static mesh of what is near). `daedala/walk`'s
  `createWalker(camera, el, { collider, floorAt, exactFloor, canStand, terrainAt })`: `update(dt)` each frame, `drive()` from
  code, `goTo`, `walkToward`, `pose`/`release` for a tour, `underfoot` for footsteps. `daedala/pick`'s `createPicker()` with
  `colliderSource`, `heightSource`, `planeSource`, `pointsSource`, `sphereSource`, `customSource`; `pick(o, d)` gives the
  nearest { kind, name, t, point, normal }. Pitfall: the ground itself is usually a height field (not in the collider): give it
  to the walker as `floorAt` and to the picker as a `heightSource`.
- **Sound from the simulation:** `daedala/sound` writes Float32Array samples (seeded, loops seamless): `fallingWater({ flow
  (m^3/s), drop (m), width })`, `babble({ speed, width, depth })`, `rain({ rate (mm/h), surface: 'leaves' | 'roof' | 'water' |
  'ground', area })`, `windInLeaves({ speed, gust, twig })`, `windBell({ pitch, kind: 'glass' | 'iron', strike })`,
  `bambooKnock({ length, radius })`, `footstep({ surface: 'gravel' | 'stone' | 'wood' | 'moss' | 'earth', weight })`,
  `crickets({ temperature })`, `birdSong({ kind })`, plus thunder, crackle, woodBreak, birdCall, noise; for fires
  `churchBell({ nominal, strikes })`, `handBell`, `engineGong`, `steamWhistle`, `siren({ kind: 'mechanical' | 'wail' |
  'yelp' | 'hilo' })` and `collapse({ size, material: 'timber' | 'masonry' })`. Clocks: `clockTick({ kind:
  'tick' | 'tock', strength, case: { size: [w, h, d], wood, thickness, opening }, wheel, plate })` (one beat: release, drop,
  lock; `events.lock` is when the click lands: play it there), `bellStrike({ diameter, thickness, material: 'bell-metal' |
  'bronze' | 'brass', hammer: { contact, strength }, seconds })` (partials from `bellModes`), `hourStrike(count, { interval })`. In a page:
  `createSoundscape(audioContext)`: `loop(name, samples)` once, then each frame `set(name, hear({ at, size, law: 'point' |
  'line', level }, { position, right }))` (gain by distance, pan by side, cutoff duller far off); `play(samples, { gain, pan })`
  for one-shots; `setOn(true)` after a user gesture. Make loops a few seconds long (a fall takes ~0.2 s to make at 44.1 kHz:
  make them when sound is switched on, not at load).
- **Impacts:** `daedala/sound`'s `impactSound({ a, b, speed, mass, shape, size, shapeB, sizeB, seed })` (materials as the
  machine's: steel, brass, oak, felt, glass, ...; shapes 'bar' | 'block' | 'plate' | 'disc' | 'shell' | 'sphere', size
  [l, w, t] m; b 'scenery' is an oak bench top) makes one strike from its physics: Hertz's contact time (`hertzContact`:
  tens of microseconds steel on steel, milliseconds felt on oak) shapes which of both bodies' modes (`strikeModes`: beam,
  plate, disc, Rayleigh shell, Lamb sphere) ring. Samples are at an absolute level (0.25 v sqrt(m / 0.02 kg), softened):
  louder hits are louder. For many hits (a machine's contact events), `createImpactBank()` makes each bucket once
  (material pair, shapes, size, mass, speed) and `get(hit)` returns `{ samples, gain }` to `play(samples, { gain })`.
- **Leaves and foliage atlases:** `leaf` makes one organ by `preset` (maple, cherry, blossom, petal, bamboo, azalea,
  azalea_flower, needles, cedar, frond, pinna; `shape` overrides) at the origin pointing +y, facing +z; `twig` makes a whole
  atlas cell (preset, `variant` 0-3) with the stem at the bottom-centre of a `size` cell (preset sizes in metres). Merge the
  cells and `bake` them with view 'front', mode 'atlas', frame [-w/2, 0, w/2, h], layers ['alpha', 'normal', 'shade',
  'leafid', 'wood', 'thickness', 'occlusion'], `thicknessAttrib: 'thick'`, `sums: ['woodx']`. Points carry shade (multiply
  the leaf colour by it), leafid (one random per leaf), wood (0 leaf, 0.5 petal, 1 wood), vein. A fern frond's
  `detail.twig.plan` places every pinna, for pages that build real fronds near the camera.
- **Grass and iris blades:** `blades` takes root points (one per blade; attributes dir, side, length, width, fold, arch,
  twist, kind, tint, dead set each blade, else drawn from the settings' [min, max]) and an optional ground: strips of `rows`
  x `cols` points (3: edge, keel, edge, folded `fold` half-widths into a V). Points come blade after blade, row by row: a
  page can rebuild the strips from P and one record per blade (rows, cols, kind, tint, length, rnd, dead, fold: the
  attributes on each blade's first point). Make tufts upstream (a generate that spreads roots round each tuft's centre).
- **Meshes in and out:** `load` reads glTF (.glb/.gltf; `weld: true` closes meshes split at seams); `export` writes any result as
  .glb for three.js or Blender. Custom attributes travel both ways (`foam` <-> `_FOAM`). WebGPU binds at most 8 vertex buffers a pipeline
  (three.js binds every attribute in every pass, shadows too): past that, export packs the custom float attributes into one
  interleaved buffer (`interleave: 'auto'`; `detail.export.vertexBuffers` says what each primitive needs). `merge` makes the
  normals an input lacks from its own faces (never zeros), and `transform` turns corner normals (vertex N) too. Vertex attributes (bevel's and remesh's
  corner normals, a vertex uv) go out per corner: points are split only where their corners differ (`detail.export.corners`).
- **Modelling made things in code:** `generate`'s code gets `kit`: `const m = kit.mesh()` then `m.vert`, `m.face(idx, mat, uv)`,
  `m.grid(rows, mat, { uv, wrap })`, `m.add(shape, matrix)`, `move`/`rot(axis, deg)`/`scale`, `push(fn(p, n))` along normals,
  `warp`, `flip`, `outward`, `twoSided`, `uvGrain(axis)` (wood), `tag(name, value, points)` (per-point values, e.g. forced
  occlusion), `part(name)`; shapes `kit.rbox`, `beam`, `lathe(profile, n)`, `tube(path, radii)`, `prism(n, profile)` (rounded
  polygons, a lantern's roof), `loft`, `ellipsoid`, `stone` (a rough natural stone), `culm` (bamboo with nodes and cut tops),
  `lashing`, `knot`; `kit.noise.fbm/vec`, `kit.curve`, `kit.bezier`, `kit.M4`, `kit.V`. Return the mesh: generate builds it (points
  split where corner uvs differ, smooth normals over shared points, box uvs in metres, `mat`/`part` str prim attributes).
  Shapes are made round z and turned to `axis` (default 'y'): code ported from a z-up tool can stay z-up and end with `m.zUp()`.
- **Made things, creatures, rigs as glTF scenes:** give each polygon a part name and a material name (str prim attributes from
  `generate`'s `primAttribs: { part: { type: 'str', data } }`) and export with `parts: 'part', material: 'mat'`: a node per part,
  a glTF material per name (factors in `materials`). `nodes: { lid: { parent: 'box', translation, rotation, extras } }` makes a
  pivot and a rest pose (geometry stays where it was built; the part is written in its node's frame). Named loose points become
  empties (`empties: 'name'`). Skins: a `skeleton` of `{ name, parent, head }` bones and `joints`/`weights` point attributes (4 each);
  morph targets: `morphs: { fold: 'foldOffset' }`. A graph can carry all of it in `detail.gltf` (nodes, skeleton, materials), and
  several inputs export into one file. Avoid an extras key named `pivot` (three.js's GLTFLoader takes it).
- **Climbing routes:** `route` plans a guidebook line over a height field with layers `surface` (0 rock, 1 ice, 2 firn,
  3 snow, 4 glacier ice, 5 moraine), `glacier`, `crevasse`, `bridge` (snowbridge strength), `schrund`, `serac`,
  `cornice` (to its fracture line), `snowDepth` (and optional `ledge`, `weakness`): `start`, `via` waypoints, `summit`.
  Sections (hike, glacier, icefall, bergschrund, pitch, snow, ridge, summit) with grades; pitches of at most `maxPitch`
  (55 m) with belays at ledges; anchors by rule (stations of two bolts, screws, pickets or a deadman on sound ground,
  protection before hard or exposed moves, fixed lines anchored every 15-30 m with slings at rock edges, a bergschrund
  handline, wands and cairns); `output: 'route' | 'anchors' | 'lines'`; `detail.route.report` holds the checks
  (`maxPitch`, `unprotectedMoves`, `unsound`, `rockEdgesUnprotected`, `onOpenCrevasse`, `inCornice`) and
  `detail.route.climb` a first-person climb's keys and cards. Pages: `daedala/solvers/route` (`makeGround`, `planRoute`,
  `climbKeys`).
- **Ropes in the weather:** `rope` hangs the route's lines (or any polylines with `pin`) as kernmantle models
  (`static-10.5`, `dynamic-9.8`, `fixed-8`, `handline-11`, ...): catenary sag with stretch (per-link EA), cross-flow wind
  drag with `gust`, snow caught on the rope (`snowfall`), rime growing into the wind (`lwc`, Makkonen), burial under a
  snow layer; `detail.rope.peakTension` against `limit`. Pages: `daedala/solvers/rope` (`createRope`, `step(dt, { wind,
  gust, snowfall, lwc, temperature, snowSurface, timeScale })`, asleep in calm air) and `daedala/nodes/rope` to draw them.
  Hardware to hang on them: `kit.gear(kind)` / `daedala/gear` (bolt, piton, screw, vthread, picket, deadman, wand, cairn,
  quickdraw, sling, carabiner, link, ring), each in its anchor's frame.
- **Breaking things:** `fracture` cuts a closed mesh into Voronoi pieces (cut faces marked `inside`); `rigid` simulates them.
  Give fitted pieces a `gap` of a millimetre or two, or rounding makes them overlap and fly apart. `glue` (an attribute) makes
  pieces start as one body; `glueStrength` (N) lets pieces break off on impact, but it must exceed the static loads (weight).
- **Air:** `smoke` with `inflow` is a wind tunnel (in at x-min, out at x-max); `probes` record velocity and give a frequency.
  A perfectly symmetric setup never sheds vortices: offset something by a fraction of a cell.
- **Glaciers:** `glacier` grows a valley glacier over a height field (the bed) by the shallow-ice approximation to steady
  state for a mass balance (`ela`, `beta`, caps; `shed` keeps snow off steep headwalls): layers ice, surface, ux/uz, slide,
  balance, e1/e2/eAngle (surface strain rates), sigma1 (kPa), nye (crevasse depth), crevasse (0..1 mask); polylines for the
  crevasses (prim kind 0 transverse, 1 marginal, 2 splaying, 3 icefall, 4 bergschrund; point width, depth, lipUp) opened where
  sigma1 passes `crevasses.threshold`, across its axis, to Nye's depth. Assert on `detail.glacier.budget.residual` (ice
  conserved), `accumulation + ablation` (steady flux) and `steady`. It is plain JS: keep grids to a few hundred thousand
  cells (16 m over a valley). `erode: { years, every, Kg }` carves the bed by sliding over deep time (cirques, U-troughs);
  the engine hash covers all of Daedala, so freeze a long run to a file if you will keep editing Daedala.
  `crevasses.minWidth` keeps gaps open enough to see into away from their tapering tips. `seracs` (v3) breaks the icefall
  (bed steeper than `slope`) with no lattice: Poisson-disk sites of varying `size` (closer along the flow by `aspect`), each
  block its power-diagram cell shrunk by its own crevasse (`gap`), the slab stepped into `tier`s (`terrace`), blocks built
  convex from half-spaces (walls tilted, fresh `cuts`, `broken` ones low, `towers`, big ones `split`), leaned down the
  step, rolled (`tilt`), a few `topple`d, rounded snow caps (`cap`), fallen pieces (`rubble`, `holes`). One mesh: prims
  fresh (0 old surface, 1 fresh fracture), snow (caps); point up, N (smooth on caps). `corridor` keeps every point of
  every block clear of a route's lane. It writes `icefallDrop` for the floor between them; no `fracture` pass is needed.
- **Rock faces a height field cannot hold:** `rockface` makes a box's steep ground into a mesh from a signed-distance field
  (bedding `strata` with ledges and roofs, thick and thin beds by `strata.vary`, `faults` that shift the beds block by block
  with crushed grooves, `joints` as cracks and gullies, roughness), surface nets, wound outward, meeting
  the ground at the box's sides; draw the ground sunk by its `faceSink` layer under it. Points carry ledge, overhang, crack,
  bed, steep (for lichen on ledges, ice in cracks, wet streaks).
- **Close-up rock and its ice along a route:** `crag` takes a face's coarse signed distance (an `sdf` volume), a path (the
  route up the face) and optionally a mask (a rockface's `faceSink`), and meshes craggy, jointed rock near the path in levels
  of detail (`lods: [{ dx, reach }]`): blocks cut by the beds and two joint sets (joints staggered bed to bed), each with a
  planar face set out or back (`relief`, `swell`), corners cut (`chamfer`), some fallen out (`missing`: niches, roofs),
  cracks floored `crackDepth` down; water ice in flows traced down the fall line (gathering in gullies and corners), wet
  rock round them. Points: N, ice (m), wet, crack, recess, proud, block, edge, gone; prims: lod, s (along the path), side.
  `detail.crag` holds the field's settings, path and flows: `daedala/solvers/crag`'s `cragField` over the same base gives
  the same surface anywhere (put anchors and ropes on it), and its drips feed `icicles`. Mesh only near the path (cells
  grow with reach x length / dx^2); draw one level per place.
- **Terrain:** `erode` (rain and slumping) keeps mass exactly; set `seaLevel` so rivers end somewhere. `shortestpath` routes
  rivers, veins or cracks over a mesh; `subdivide` first if the mesh is coarse or uneven.
- **Particles:** `mpm` particles can be held until a `release` time and blown by `wind`; `floorFriction` sets the ground.
- Examples: Daedala's built-in example projects in `examples/` (hello, wind, growth, destruction, sand, erosion, liquid-lab):
  each has scenes with checks, a bake, a page and a README (`examples/README.md` lists them; `daedala demo` renders a few).

## Plugins

Ops, solvers, nodes, commands and presets also come from plugins: a project's `plugins/` folder, npm or GitHub.
`daedala find` and `daedala describe` show each op's source (`[contours@0.1.0]`); use them the same way. A namespaced op is
called with `g.op('contours:terrace', 'steps', ground, { ... })`; a preset with `g.preset('node', 'paddies', inputs?, overrides?)`.

- **Make one:** `daedala plugin new <name>` (in a project: `plugins/<name>`, loaded with its scenes; the project stays trusted).
  It shows the project with the new plugin and asks first; when the user asked for the plugin, say so and add `--yes`.
  Ops are the same objects as `src/ops/*.js`; put checks in `checks/` and run `daedala plugin test <name>`. Bump an op's
  `version` when its output changes; the cache keys hold the plugin's version and code hash, so only its nodes re-cook.
- **Add one from elsewhere** only when the user asked for that plugin: `daedala plugin add <github-url|npm-name|path>` first,
  which pins and hashes it and shows what it contributes without trusting it; show the user that review. `--trust` (or
  `--yes`) only on the user's word: a plugin runs with full access to their files.
- A project that is refused (`project_untrusted`, `project_changed`): nothing of it runs until it is trusted on this machine.
  A project you did not make (found by discovery, cloned) is the user's to trust: show them what `daedala project trust <dir>`
  lists and let them run it. If the change it names is one you just made at the user's request (a bake, a page command, a
  plugin folder), say so and run `daedala project trust <dir> --yes`. Never through MCP (it refuses), never to get past a
  refusal you did not cause.
- A plugin that is refused (`plugin_untrusted`, `plugin_changed`, `plugin_missing`) is never worked around: report it, with
  `daedala plugin show <name>` (which files changed); `daedala plugin trust <name>` (which shows them and asks, or takes
  `--yes`) and `plugin install --trust` are the user's decisions too.
- Pages import a plugin's modules as `daedala:<plugin>/nodes/<name>` (and `/solvers/`), with `plugins: [daedala()]` from
  `daedala/vite` in the Vite config.

## Projects: what was cooked, by whom, and what it made

A project has a `daedala.json` (scenes, bakes and their outputs, params file, page); `daedala init --manifest .` writes one.
Like `daedala init`, it first shows what the project will run (for `--manifest`, the commands it takes from package.json's
scripts) and writes nothing without a yes: show the user that review, and add `--yes` only on their word.
`daedala project add` only registers a project; `daedala project trust` is what trusts it.
Use these instead of guessing what happened:

- `daedala project show --json`: scenes, bakes and the files they wrote, outputs, params, the last cook, bake and failure.
- `daedala log --since 1h --json`: every cook, node (ms, size, memory, cached or not), assert, bake and output, with its source
  (cli, mcp, script, console) and agent. `--type cook` for just the cooks; failures carry the typed error and its hint.
- `daedala bake [name]`: run a bake from the manifest so everything it cooks is logged as one run.
- `daedala history <graph> --json`: the graph's nodes and settings at each cook, and why keys changed (settings, inputs,
  version, engine). `daedala outputs <file> --json`: the nodes and keys that made a file; `--verify` re-hashes.
- `daedala cache --json` for sizes; `daedala cache --prune --stale --unused` drops what an older Daedala made and what edits
  superseded (nothing used in the last 30 minutes goes). The disk is shared: prune after big changes.
- `daedala profile --json`: where a project's cook time and memory go, by node and op (`DAEDALA_PROFILE=1` for peaks).
- In bake scripts, after writing a file: `recordOutput(file, { graph: G, nodes: ['towers', 'flood'] })` (or node references,
  a graph for its outputs, keys).
- A person may be watching in the console (`daedala console`): it shows the same log, graphs, checks and params, and its
  own runs are logged with source `console`. Never run `daedala console url` or `daedala console pair` for the user: their
  links and codes sign a browser in (with `--json` they are masked); tell them to run it in their own terminal.
- A project's page: `"page": { "build": "npx vite build web", "dist": "web/dist", "entry": "index.html" }` (relative asset
  paths: Vite's `base: './'`). `daedala build-page` builds it (baking first when its outputs are all missing); `daedala
  view` prints where the console serves it (`/view/<project>/`, on the console's page address) and whether the build is
  up to date. Give the person that link; do not open or sign in to it for them.
- A project's picture is its manifest's `"thumbnail": { "src": "thumbnail.jpg", "alt": "..." }` (JPEG, PNG or WebP inside
  the project, 1280 x 720). `project show` warns when it is missing; never invent one, ask, or take it from the running page
  with `daedala project thumbnail --from-page` when asked to.
- `daedala catalog <words>` (MCP: `daedala_run` with action `catalog`) finds what Daedala can do across ops, page solvers
  and nodes, commands, plugins and presets, with how to use each. `daedala guide` is the full walkthrough
  (docs/guide.md): read it once when you start on Daedala.
- Values a person may want to turn go in params: `const wind = g.param('wind', { type: 'number', default: 4, min: 0, max: 30,
  doc: 'm/s' })`; then `daedala cook scene.ts --set wind=8` or `daedala params set wind=8`. Feed the value into settings
  (or a code op's `params`), never only into a closure, so it is in the cache key.

## For a page

- **Instance buffers: never `DynamicDrawUsage`.** three r187's WebGPU renderer sends a buffer with that usage whole on
  every render call (the shadow pass and any mirror pass too), changed or not. Leave the usage alone, and when instances
  change set `needsUpdate` with `clearUpdateRanges(); addUpdateRange(0, count * itemSize)`. The same goes for TSL's
  `instancedDynamicBufferAttribute` (use `instancedBufferAttribute`). One demo sent 90 MB a frame this way and spent
  47 ms a frame in writeBuffer.
- **InstancedMesh and eight vertex buffers:** three r187 binds an InstancedMesh's matrices as a vertex buffer (sent when
  they change, with `addUpdateRange`) only while the geometry's attributes plus the instance buffers (matrices, colours,
  and last frame's matrices when a pass writes velocity, as TRAA needs) number eight or fewer. Past that, up to 1,024
  instances go into a uniform buffer it sends whole on every render call, shadow pass included: give an instanced
  geometry only the attributes its material reads. With velocity, three copies the matrices to last frame's every frame:
  keep each thing in the same instance slot while it stays drawn (free slots, do not repack), or its motion vectors
  point at whatever held the slot before.
- **Costly far things:** find them by requested triangles (geometry triangles x instances over visible meshes; three's
  renderer.info counts instanced meshes at capacity, and an InstancedMesh whose bounds span the scene is never culled).
  Scanned models often have no real LODs (uv seams stop simplification): draw them far off as impostors (above). Cull
  instance lists to the view yourself, with a margin for shadows cast into it.
- **Impostor hand-off:** a band of 6 to 12 m. Wider bands show a screen-door dither on many things at once (no TAA).
  Frames need about as many texels as the thing covers on screen at the hand-off distance.
- **Depth: reversed float, not logarithmic.** `new WebGPURenderer({ reversedDepthBuffer: true })` is as precise from
  half a metre to the horizon as `logarithmicDepthBuffer`, but no material writes its own depth: the GPU's early depth
  test (and an Apple GPU's hidden-surface removal) skip shading what is hidden again, which in a dense scene with a
  costly ground shader was most of the frame (one page's frame fell to a third at street level). Depth bias
  (`polygonOffset`) works again too, so check decals and remove it from transparent water over low banks. SkyMesh puts its
  dome at z = w (the near plane when reversed): set its `vertexNode` to `vec4(v.x, v.y, 0, v.w)`. A copy of the depth
  buffer (`viewportDepthTexture`) must have its format: `daedala/nodes/water`'s `sceneViewZ` does it.
- **Ground that does not tile, alias or stair-step:** `daedala/nodes/ground`. `untiled(tex, uv, { grad, layer })` hides a
  photo's repeat (pass gradients taken in uniform flow when you sample inside a branch); `flattenImage` takes a photo's
  blotches out first; `heightBlend` lets the higher material's grains show where two meet; `categoryWeights` +
  `smoothEdge` draw a land-cover or biome grid with clean edges instead of its cells; `aaStep`/`aaSquare` filter edges,
  rows and hedges over the pixel; `noise4` (one texture sample, four noises, mip-filtered with distance) instead of ALU
  noise for colour variation. Many materials in one shader: put them in array textures (`layer`), WebGPU allows 16
  textures and 16 samplers and 8 storage buffers a stage.
- **Ground close up, with real relief:** `daedala/nodes/ground`'s `pavedGround` over a mesh in world space: make the stone
  tile (`daedala/ground/stones`' `stoneTile`, about a second at 1024: in a worker) and the marks map
  (`daedala/ground/marks`: `createMarks`, then `walk` each path the people take, `crouch`/`kneel`/`paw`/`dent`/`drag`/
  `fire`...; depth by `weight` through Bekker's sinkage, or a `depth`; `time: true` with `when(t)` and timed walks
  (`t0`, `t1`) keeps when each cell was marked: pass `timeTexture(bake.time, ...)` and the story time as `marks.time` and
  `marks.now` and prints appear as they are made, seekably) off the main thread, then give `pavedGround` your
  `density` (`stoneDensity`: a base, noises at several scales, masks that thin it: sand, paths, ash), `sand` colour and
  `finish`. It costs about 1 to 1.5 ms at a close view (`uniforms.enabled` 0 turns it off); drive `uniforms.lightDir` (or
  `lightPoint` and `pointLight` 1 for a fire at night) each frame. A random mark turned by the map's own draws keeps the map
  the same every run. `daedala/ground/relief`'s `microRelief` (or the `microrelief` op) gives the ground its swells, coppice
  mounds, hollows and rills, flat on the sites where things stand, and `reliefMaps` the sand, rill, crust and trample maps
  the density and colour read; `daedala/nodes/litter`'s `scatterLitter` puts pebbles, twigs and chips near the camera as
  meshes (they cast shadows a texture cannot). Drawn settings in these are [least, spread] (least + spread x a draw).
  Stones that read as flat dark discs sprinkled evenly: give `stoneTile` `profile: 'dome'` (angular: a high `round`,
  `facets: 1`, high `wear`; `rounded` for the water-worn share) with `bury`, a thin `lip` only `from` 1.5 cm, `occlusion`
  (and `stones.occlusion` in `pavedGround`), `paletteFrom(the sand's colour)` with a `coat` of varnish on about a third
  rather than black stones, `jitter`, a wider `radius` range with `grit` below it (`follow: 0.85`, or a thinned stone
  leaves a ring of grit), a light `cluster`, a `rim` of 4 or more texels and `shadow.bias` (about 1 mm) in
  `pavedGround` (a stone's steep foot otherwise stipples under the march and its shadow); then thin by the ground in `density` (reliefMaps' `exposure`: more on
  crests, fewer in hollows) and keep a third on trodden ground, pressed flush, bare only in the lanes. Bigger clasts as
  `scatterLitter` meshes (`pebbleGeometry` with `cuts`). A band where the relief ends, a few metres out: give
  `pavedGround` `distant` (`ripples: true` carries the march's own ripples on, `undulate` a few millimetres of hummocks
  where the ground is sand; the ripples' and stones' shadows carry on too). Keep the undulation to millimetres: at a low
  sun a centimetre blotches the whole ground.
- **Rivers and lakes:** `daedala/nodes/water`: `flowNormal` carries a `rippleTexture` downstream (two-phase flow map,
  contrast kept through the cycle; a layer's `stretch` gives a river's streaks; fade fine layers with distance by giving a
  node weight), `sceneViewZ` gives the path through the water for `createMedium({ type: 'river' })`'s `beam`/`body`, and
  `screenReflection` marches the depth buffer (give it a direction kept above the water's plane). Read the scene behind
  with `viewportSharedTexture` for the bed seen through it; fade the surface out over its last few centimetres of depth
  for a shoreline. A ribbon's water cells often mark only a river's middle: keep trees and grass out of the whole bed.
- **Grass:** `daedala/nodes/grass`'s `createGrass` (lattices fixed in the world, three compute passes each with its own
  storage buffers, only when the camera moves): give it the ground as drawn, a density that is 0 on streets, water and
  ploughed land, and the ground's own colour rules so the blades melt into the texture where they end; draw it only near
  the ground.
- **Frame rate:** `daedala/perf`'s `createResolution({ apply: s => scenePass.setResolutionScale(s) })`, fed each frame's
  interval: down a step when frames run late, probing back up when they keep time. Turn it off for screenshot and
  measuring tools. A sun shadow map need not be drawn every frame from the air: with `shadow.autoUpdate = false`, three
  reads the last map with the matrices it was drawn with, so still things keep exact shadows between redraws.

The solvers are browser-safe subpaths: `daedala/solvers/swe` (shallow water), `daedala/solvers/smoke`,
`daedala/solvers/cables`, `daedala/solvers/mpm`. In Vite, set `resolve.dedupe: ['three']` so they share the page's three.

- **The sky's light:** `daedala/nodes/sky` is three's SkyMesh model (Preetham) as a TSL function and a JS twin:
  `skyRadiance(dir, skyUniforms(dome))`, `horizonRadiance(viewDir, U)` for haze that meets the dome with no band at the
  horizon (use it as `fog()`'s colour), and `createSkyEnvironment(renderer, U)` for `scene.environment` (the sky above, lit
  ground below; `update()` when the sun moves).
- **Trees to the horizon:** `daedala/nodes/impostor` bakes objects into a hemi-octahedral atlas (`bakeImpostors` with
  `captureMaterials` on each mesh's `userData.impostor`) and draws one as a camera-facing quad (`impostorNodes`).
- **Impostors (far things as one quad each):** `daedala/nodes/impostor`. Bake in the page from the meshes' own materials
  (colour, cut-out, normal map, roughness): `bakeImpostors(renderer, [{ object, center, radius }], { frames: 12, size: 128,
  hemi: true })` (or a mesh's `userData.impostor = captureMaterials({ colorNode, opacityNode, ... })` to say what it shows;
  `userData.translucency` 0..1, else 1 for double-sided cut-outs). Or headless: the `impostor` op (polygons with Cd, N,
  roughness, translucency; a bake atlas through uv for cards) then `writeImpostor(result, 'web/public/imp/x')`, and
  `loadImpostorAtlas('imp/x.json')` in the page. Draw: `createImpostors(atlas, { capacity })` (one draw for all;
  `set(k, x, y, z, scale, turn, slot, fade)`, `count`, `commit()`; things tilted any way: `hemi: false` in the bake,
  `{ rotate: true }` and `rotate(k, [qx, qy, qz, qw])`, or `rotation` (a quaternion node) in `impostorNodes`), or `impostorMaterial({ atlas, center, radius, slot, turn,
  fade, sun, depth })` on a quad, or `impostorNodes(...)` in your own material. Each fragment marches its line of sight
  through the nearest view's depth (`parallax`: 8 steps by default; 0 for the cheapest) and reads the four nearest views
  where they show that point, so silhouettes hold and views do not ghost; normals light it with the scene. Hand-off: the
  mesh's material keeps `ditherKeep(fade)`, the impostor `ditherKeep(fade, true)` (same fade, from `handoff(distance, { at,
  band })`): each pixel drawn once. Hand off at about ten radii or more; within five the flatness shows.
  `daedala/nodes/forest`'s `createForest` draws an ecoscatter's far trees as impostors entirely on the GPU, in rings round
  the camera that thin out with distance; `hash01Node` and `siteNode` are rand.js's hash and ecoscatter's site on the GPU,
  bit for bit, so the page's near trees (scattered on the CPU) and the far ones are the same trees.

- **Baked animation (VAT) instead of a live simulation:** the `vat` op takes any result with frames of a fixed mesh (cloth or
  rigid with `bakeFps`, code that returns frames) and bakes a vertex animation texture: `kind` 'soft' (each point's offset
  from rest and its normal per frame; `format` 'u16' over their box, 'half', 'u8' for small sway; `normals: 'oct16'` keeps
  the normals at 16 + 16 bits in a second texel: use it for cloth that moves a little under a light, where 8-bit normals band
  and a page would fall back to the rest pose's) or 'rigid' (each piece's
  pivot and rotation per frame, fitted to its points: debris, fractured pieces, falling limbs; 'auto' picks). `loop`:
  'loop' (bake whole cycles), 'clamp' (a crash), 'pingpong'. `detail.vat.error.max` is the playback's distance from the
  source: assert on it. `writeVat(result, 'web/public/vat/x')`; the page: `const vat = await loadVat('vat/x.json')`, then
  `vatNodes({ vat, time, offset })` -> { position, normal } for one mesh (positionNode = position, normalNode =
  transformNormalToView(normal)), or `createVatInstances(vat, material, { capacity })` (`set(k, x, y, z, scale, yaw,
  offset, speed)`, `count`, `commit()`: every copy in one draw, each at its own time). No CPU work per frame.

## Agents with MCP

`daedala mcp` serves three tools over stdio: `daedala_find`, `daedala_describe`, `daedala_run` (graph | cook | inspect |
render | test on a scene; plugin | project | bake | log | cache | history | outputs | params with `args`, the rest of the command
line, e.g. `{ action: 'log', args: ['--since', '1h'] }`; `set: { wind: 8 }` for params). Render results include the PNG. The
server works inside its root (`daedala mcp --root <dir>`, else the project it starts in): paths outside it are refused (also
through links: a project's `.daedala`, params file or a plugin path that leads out of the root gives `outside_root`), and
trusting, `plugin add` and `install`, `project add` (which only registers), `init` and `console` are not available
through it.
