# Daedala: Fluids, water, air and particles

What is in here: shallow water, 3D liquid, the sea, caustics, under water, ripples, wet surfaces, waterfalls, foam and spray, strands, smoke, wind, particles. Read SKILL.md first; `daedala describe <op>` and `daedala catalog <name>` give the
settings and functions in full.

- **Particles:** `particles` takes emitters (`rate` per second or a `burst`), gravity, `drag` toward `wind`, and an optional
  ground (a height field input) where they `die`, `bounce` or `slide`. Pages import `daedala/solvers/particles` and call
  `emit()` per event (splashes, sparks) with any TSL `groundNode` or `windNode`.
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
- **One solver's air driving another:** a page's `createSmoke(renderer, { ..., origin })` gives `velocityNode(p)` (a TSL node
  of a world position: pass it as `particles`' `windNode` or use it in any compute pass) and `readVelocity()` +
  `velocityAt(snapshot, x, y, z)` on the CPU (for cables and cloth; refresh the snapshot every few frames).
- **Bursts and replays:** `inject({ at, radius, mass, temperature, velocity, t })` puts a puff in at a point (dust where
  something breaks, a valve's blast), at once or held until the clock reaches `t`; each burst is a uniforms-only pass compiled
  with the solver, so it costs no shader compile. `reset()` returns the fields to how they were made and the clock to 0: to
  scrub a run back, reset and step it forward again to the time wanted.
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
- **Tides, surf and tide pools:** `shallow` with `sea: { layer, level, tide: [range, period], waves: {...} }` draws the cells
  a layer weights (a band along the open edges, 1 at the edge fading inward) toward the sea's level and, with waves, their flow:
  the tide floods and drains the shore, waves break and run up, pools fill and keep their water. A page passes
  `sea: { weight, level: (xz, t) => TSL, velocity }` and `origin` to `createSWE` and sets `U.seaLevel` for the tide.
- **Surf: foam and spray:** `shallow` with `foam: { make, life }` writes a `foam` layer (0..1): made where the water breaks
  (Froude number, steep fronts), carried with the flow (it gathers in lines along currents) and fading by e every `life` s.
  Pages pass `foam` to `createSWE` and read the fourth channel of `watA` (depth times foam). `sim.impact(i)` (TSL) is how hard
  the water in cell i runs into rock rising above it (m/s, and its direction); feed it to `particles.emitter(fn, { tries })`,
  whose tries each return `{ chance, at, velocity }` and take pool slots on the GPU only when they come up: spray off ledges.
- **The surf zone (ported from Swash):** `shallow` with `sea: { layer, level, rate: 14, swell: { height, period, heading,
  regular } }` forces the band with a cnoidal swell (Hs at the rim; `regular: 1` is one long-crested wave, height / sqrt 2
  from crest to trough; ramped in over two periods), only where the bed is below the sea; give the band 6 m or more, weight
  `((edge - x) / 6) ** 2`. `surf: {}` adds `surfFoam` (0..2), `bubbles`, `stirredSand`, `breaking`, `roller` and
  `rollerSpeed` layers: bores found with rollers at the jump relation's speed, foam filled under them and shed behind.
  `gauges: { at: [[x, z]], from }` measures the waves (`detail.shallow.gauges`: Hs, Hmean, Tmean). Pages: `createSWE(...,
  { sea: { weight, level: swell.tsl.level, velocity: swell.tsl.velocity, seaOnly: true }, surf: {} })` with
  `createSwell` from `daedala/solvers/swell` (`swell.setGain` ramps it; `swell.tsl.open(xz, t, footprint)` draws the same
  sea beyond the rim, given `rim` and `normal`); `sim.surf.buffer` (vec4 a cell: foam, bubbles, sand, breaking) and
  `sim.surf.rollerAt(i)`. A shallow solve has no dispersion: waves steepen and break sooner than real ones.
- **The sea:** `ocean` gives a displaced grid at a time (wind, heading in degrees, fetch, swell [height, period, heading]); Hs
  follows JONSWAP growth. Pages import `daedala/solvers/ocean`: `createOcean({...})` has `heightAt`, `velocityAt`,
  `displacement`, `jacobian` on the CPU, `tsl.height(xz, t)` / `tsl.displacement(xz, t)` in shaders and compute passes, and
  `bake(renderer, res)` for displacement and normal textures over its tile; `setWind` changes the sea smoothly.
- **Wind chop as FFT:** `windwaves` is the wind sea shorter than `cutoff` (8 m) as FFT cascades on the GPU (ported from Swash),
  from ocean's JONSWAP spectrum; `long: true` adds ocean's Gerstner waves above the cutoff and the swell (one sea);
  `detail.windwaves` has each part's Hs, measured against the spectrum and the growth law. Pages: `createWindWaves(renderer,
  { wind, heading, fetch, depth, cutoff })` from `daedala/solvers/windwaves`, `step(t)` each frame, `tsl.displacement(xz)`,
  `tsl.slope(xz)` and `tsl.foam(xz)`; with `createOcean({ cutoff: 8 })` for the long waves. Without a GPU: `createWindLift` (the same
  options) from `daedala/solvers/windlift`, `at(x, z, t)` → `{ h, rate, sx, sz }`, what the textures hold and as they are read.
- **Wet sand under the swash:** `shallow` with `sand: { grain, table, floor }` ({} is off) moves the bed with the water (bed
  load over Shields' threshold, slumping past repose; never below the `floor` layer, nor under obstacles), soaks water into
  the sand and seeps it out to and from a ground water table, and writes `height` (moved), `moisture`, `film`, `marks` (swash
  marks where the up-rush stops), `table`, `dryFor` and `erosion`. Pages: `createWetSand(renderer, { sim, table, floor })`
  from `daedala/solvers/wetsand` on a `createSWE` solver, `step(dt)` after the water's own; `texture` is (moisture, film,
  marks, table depth) for a sand material.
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
- **Floating things:** `floatPose(heightAt, x, z, yaw, { length, beam, samples })` (`daedala/solvers/ocean`, or
  `ocean.floatPose(x, z, yaw, t)`) gives heave, pitch and roll as the plane through the surface over the waterplane:
  waves shorter than the hull average out. Feed it the surface the page draws (faded in shallows if the page fades it).
- **Surfing:** `daedala/solvers/surfboard`'s `createRide(board('stepup'), wave, { p, v, heading, mode })` planes a board on any
  wave that has `sample(t, x, y, z, out)` -> `{ d, n, u }` (`planeWave`, `solitaryWave`, `sweFrames` over a shallow run's
  frames, `fieldFrames` over a barrel bake's 3D fields, `blendWaves` of the two); `ride.step(dt, { curvature, lcg, stall,
  mode })`, `ride.pose()` for the board's frame, `ride.spray()` for the rail's jets (p, v, kg/s). With `fins: FIN_SHARE` the
  fins take that share of a turn and the board leans less. `savitsky({ load, speed, beam, lcg, deadrise })` alone gives a
  planing hull's trim and drag. `daedala/solvers/surfline`'s `planRide({ board, wave, pocket, start, phases })` plans the line
  (phases paddle, popup, drop, turn, pocket, tube, exit, kickout; a pocket from a bake's tube record with `tubePocket`);
  `duckDive(ride)` dives a board under a wave; `peelingWave()` is a stand-in for checks only. They give the board's motion and
  where the rider's weight is, not a figure.
- **Wind over terrain:** `wind` solves a steady 3D wind over a height field (and closed meshes or an sdf volume) on the
  GPU: mass-consistent flow (multigrid) that speeds up over crests (about H / a at a low hill's top), goes along valleys
  and through cols in stable air (`stability` 2 to 5; 1 is potential flow) and turns over in a lee bubble behind crests
  steeper than `separate` (reattaching about 1 / tan(`descent`) crest heights on, back-flow `reverse` of the wind above).
  Layers windX/Y/Z at `probe` m, speedup, shelter (Winstral's Sx), sep; a volume 'wind' (u, v, w, flag). Pages:
  `createWind(renderer, { nx, ny, nz, dx, dy, origin, ground, stability })` from `daedala/solvers/wind`, `solve({ toward })`
  when the wind turns, `U.speed`/`U.gust` live, `windNode(p)` (TSL, gusts in) for particles, cloth, ropes, fire;
  `readback()` + `setSnapshot` and `windAt(x, y, z, t)` on the CPU (the same gusts). Keep dims even (multigrid halves
  them); dy about dx / 2 resolves the ground better for little cost.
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
- **A pour drawn as one stream:** `createLiquidSurface(renderer, player, { stretch: 0.016, thin: [0.25, 1.1, 0.4] })` (the
  source needs `buffers.vel`; cache players have it).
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
  foam and bubbles. Water spilled on a floor (a puddle a particle or two deep): `sink: 'auto'` (drawn at its own height),
  `floor: { y, depth }` (within `depth` of the floor it is a film, flat as the floor) and `edge: { width, lip }` (its outline
  a smooth curve where it covers half of a disc `width` across, the normal rounding down over that width).
  `createLiquidMesh(renderer, liquid)` (`liquid-mesh`): a GPU mesh, `update()` each frame (its shader
  takes a while to compile the first time).
  Caches: `cache: { dir, fps, whitewater }` on the liquid op, or `g.cache(name, node, { dir })` (rigid `bakeFps` frames,
  points, or a volume `field`); pages: `createCachePlayer(renderer, { url })` from `daedala/cache`, `await player.ready`,
  `player.update(t)` each frame; pass the player to `createLiquidSurface` as if it were the liquid.
- **Air:** `smoke` with `inflow` is a wind tunnel (in at x-min, out at x-max); `probes` record velocity and give a frequency.
  A perfectly symmetric setup never sheds vortices: offset something by a fraction of a cell.

## A sea and a breaking wave in a page

Three pieces, each usable alone: the open sea (wind waves as textures, shaded by `nodes/sea`), the surf zone (a shallow run),
and a wave that overturns (3D water, drawn by `nodes/sdfwater`). Options are off unless set, so no page changes by itself; the
ones named here are the ones to turn on in new work.

**The open sea** (imports: `Fn` and the rest from `three/tsl`; `daedala/solvers/windwaves`, `daedala/solvers/medium`,
`daedala/nodes/sea`, `daedala/nodes/foam`, `daedala/nodes/spray`, `daedala/perf/shaderlets`; `sunDir`, `sunColor`, `ambient`
uniforms; `sky(dir)` a TSL function giving radiance):

```js
shaderLets(renderer);                                     // once, after renderer.init(): Safari's limit (below)
const wind = 7, heading = 0.4, time = uniform(0), dir = vec2(Math.cos(heading), Math.sin(heading));
const chop = createWindWaves(renderer, { wind, heading, fetch: 30000, cutoff: 60, cascades: 4, slopes: 'measured-tail' });
const pixelAngle = uniform(camera.fov * Math.PI / 180 / height);           // radians a pixel; height: the picture's, in pixels
const account = slopeAccount({}, chop), medium = createMedium({ type: 'ocean' }), sea = new THREE.MeshBasicNodeMaterial();
sea.positionNode = positionLocal.add(chop.tsl.displacement(positionGeometry.xz));
sea.colorNode = Fn(() => {                                                 // (the foam and the sea branch: they need a Fn)
  const eye = cameraPosition.sub(positionWorld), far = length(eye), xz = positionGeometry.xz;   // (where a point was before the waves moved it)
  const footprint = far.mul(far).mul(pixelAngle).div(max(eye.y, 0.1));     // m of level sea a pixel covers
  const c = chopSlope(chop, xz, footprint), normal = normalize(vec3(c.slope.x.negate(), 1, c.slope.y.negate()));
  const foam = laceFoam({ p: xz, time, amount: chop.tsl.foam(xz), footprint, holes: FRESH_HOLES });
  return seaSurface({
    normal, sunDir, sunColor, sky, ambient, medium, wind: dir,
    variance: undrawnSlopes(account, c.variance), thickness: float(1e3),   // m of water behind the surface: deep
    sparkle: { footprint, time }, lobe: true, sunEnters: true, bodyView: true,
    foam: { cover: foam.cover, color: foamLight({ normal, sunDir, sunColor, ambient, view: normalize(eye), thickness: foam.cover }) },
  });
})();
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(120, 120, 400, 400).rotateX(-Math.PI / 2), sea));
// each frame: time.value = t; chop.step(t); then draw
const drops = createSpray(renderer, { count: 20000, wind: () => vec3(4, 0, 1), level: () => float(0) });
const tear = drops.emitter((k, rand) => ({ chance: float(0.2), at: vec3(rand(1).mul(6).add(20), 1.5, rand(2).mul(6)), velocity: vec3(3, rand(3).mul(2), 0), radius: rand(4).mul(4e-4).add(1e-4) }), { count: 2000 });
scene.add(sprayMesh(drops, { env: { sunDir, sunColor, ambient }, look: 'drops' }));
// each frame: tear(); drops.step(dt)
```

`undrawnSlopes` hands the slopes a pixel cannot show to the shading, so the sea is as bright and as rough far off as near.
With `slopes: 'measured-tail'` drawn and undrawn slopes add up to Cox and Munk's; without it the growth law's short waves are
steeper than measured under a short fetch. `confused` (0 to 1) runs that share of the waves every way, as off a rocky shore.
Mesh cells of about a quarter of the shortest wave you want as shape are enough: the finer slopes are in the normal.

**The surf zone:** the shallow op, or `createSWE` in a page, with `order: 2`, `limiter: 'mc'` (a swell keeps its height on the
way in), `surf: { scale }` (1 a beach, 10 a reef under 4 m waves) and `dispersion: {}` (in a page `true`). Without `dispersion` waves break far too early
(at 0.32 of the depth, not 0.71). A run without a `sea` that starts dry must say its still level (`dispersion: { level: 12 }`). Lay `laceFoam` on the run's foam
with its velocity as `flow`. A height field never overturns: this gives spilling waves, bores and run-up, not a tube.

**A wave that overturns** is a recording: a 3D liquid solved offline in a box set into the shallow run, stored as frames.
1. Bake: `createLiquid` with `'flow'` sides, `coupleSurf(renderer, liquid, swe, { frame: { yaw, pivot }, sides, band })`, `.seed()`
   once, then step both. For a tube that closes and spits, `airPressure: true` and `trappedAir(liquid)` updated each step (the
   liquid op: `air: {}`). `sea.overturn` measures the pocket under the lip: check it before you store anything. Long solves
   can stop and go on: `daedala/solvers/run-state`.
2. Store: `buildBarrelFrame(P, V, n, { origin, size, voxel, band, spacing, occupancy })`, `encodeBarrelFrame(frame, { version: 5 })`
   (672 bytes a brick of 8 x 8 x 8 voxels), read with `decodeBarrelFrame` and `barrelField(frame).sample(x, y, z)`.
3. Draw: unpack two frames into `Data3DTexture` pairs and give them to `createSdfWater({ box, fields: { sdf: [A, B], velocity, aeration },
   band, voxel, env, medium, coarse, ... })`; each picture `setFrames({ blend, tauA, tauB })` carries both along their velocities, so frames
   1/30 s apart play in slow motion without showing twice.

For `createSdfWater` in new work:
- `host: { height }` joins it to the sea round it; give both the same `chop` and `medium`. `bedHeight` lets the water see the bed.
- `coarse` with `coarseTop` for speed: without them a low look along the box runs out of steps.
- `sunEnters`, `bodyView`, `leaveDrop`, `exitSpread` with `entrySpread`, `thinNormal`, `foamOwnLoss`: light in, through and out of the water as counted paths have it.
- `lobe` and, before the wave, `skyline`, with `beyond` on the sea's side. For a rippled breaking face add `facetMirror`: without it pale flecks.
- `foam`: a hook returning `laceFoam` with `FRESH_HOLES` and `foamLight`; `foamTop` with `foamSheet` for thick white water.
- `below` is a second mesh for a camera in the water. `press` lays a board's hollow into the surface.
- `shaderLets(renderer)` from `daedala/perf/shaderlets`, after `renderer.init()`: without it Safari does not draw this water at
  all. With everything on it reads some 20 textures, over WebGPU's promised 16: ask for the device with `requiredLimits: { maxSampledTexturesPerShaderStage }` up to what the adapter has.

**White water in the air:** lace is flat. Give a breaker height with `createSpray` (drops of 0.1 to 1 mm fall back, 30 to 150
micron mist drifts, `look: 'mist'`) from emitters along the lip and where it lands, and with the frames' own spray points
(`buildBarrelFrame`'s `spray`). Shade it by the water that stands before the sun (`sunLight: p => water.lightThrough(p, sunDir)`).

**Check it:** compare with photographs at the same sun height and look; look along the surface at 2 to 10 degrees, where errors in the mirrored sky show
first, and into the sun; run a page in Safari as well.
