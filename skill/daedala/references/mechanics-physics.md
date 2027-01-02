# Daedala: Machines, rigid bodies, cloth, sand, the director and sound

What is in here: machine (and drawFrom), tracks, mpm and mpm-bodies, rigid, floating, fracture, bonds, broken glass, solids that crack, shells, cloth, the director, sound, impacts and fracture sounds. Read SKILL.md first; `daedala describe <op>` and `daedala catalog <name>` give the
settings and functions in full.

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
- **Crackled glaze, cracked varnish, paint or drying clay:** `daedala/solvers/crackle` (plain JS): `crackle({ width, height, thickness, coat:
  { expansion }, body: { expansion }, course, seed })` gives `cracks` (polylines `points: [u, v, ...]` from 0 to 1, with `times`), oldest
  first; for a bowl give `radius: v => metres` and its profile's length as `height` instead of a width. `course: coolWall({ thickness, from,
  stages: [{ seconds, air }, { seconds, air: 20, h: 1800, emissivity: 0 }] })` cools it in air, then in water; `course: [{ t: 0, strain: 0 },
  { t: 1, strain: 0.001 }]` is a skin that dries. Wider nets: a thicker coat, or expansions closer together (no cracks when the glaze's is the smaller).
  `crackleField(result, { nx, ny })` gives the distances for a texture; real cracks are microns open (`open`), so draw the stain, some 0.1 mm wide.
  Ten centimetres square takes about a second, a whole bowl 5 to 10: in a page use `crackleJob(o)`, which yields after every crack, and a
  coarser `cell` (m) while it is being tried out.
- **Glass that breaks:** pages import `daedala/solvers/glass-cracks` (plain JS): `annealedFracture({ width, height, thickness, impact: [u, v],
  speed, ball })` gives a struck pane's `cracks` (polylines `[u, v, t, ...]`, times from first contact), `shards` and the
  cone's `plug` (polygons on each face, per-corner crack times); `annealedFractureJob` yields every few hundred events
  (work it out over frames while the ball flies in); `temperedFracture({ width, height, thickness, impact, surface })`
  gives `cells` (the dicing is kept for the next pane of the same size: only the front's times are new). Then
  `daedala/solvers/glass-shards`: `launchAnnealed` / `launchTempered(fracture, { frame, ball, clamps })` -> each piece's
  release time, velocity and spin and the ball's velocity after; `createShards({ pieces, frame, thickness, record })`,
  `step(dt)`, `pose(i, p, q)`; a recorded run's `segments` play back with `shardPlayer`. `daedala/solvers/glass-laminate`'s
  `createLaminate({ width, height, frame, impact, ball })` runs a laminate on the cloth solver (`torn`, `through`,
  `held`, `pose(i, p, q)` for its fragments). Draw with `daedala/nodes/broken-glass`: `pieceGeometry` + `pieceTransforms` +
  `glassPieceMaterial({ transforms, thickness, time, env: studioEnvironment(THREE) })`, `crackFaces(THREE, lines,
  { frame, thickness, time })` (a `time` uniform reveals them as the front runs), `glassDust`. The pane's frame is
  `{ origin, U, V, N }`: u, v in the plane, N the way the ball travels. Checks: `en12150Count`, `z97Largest`,
  `radialCrackCount`, `coneAngle`, `crackSpeed`. For shards that collide (piles, stands, the next target), use
  `daedala/solvers/glass-rigid`'s `createShardWorld(R, ...)` (Rapier; its length unit 0.25: Rapier caps speed at 400 x
  lengthUnit); a bake keeps `shardTracks`. `createLaminateJob` and `shardsFromNetworkJob` spread the work over frames.
  `daedala/solvers/glass-bottle` bursts a bottle of water at its hoop stress. For the look: give the materials
  `surface: { map: glassSurfaceMap(THREE), offset }` (prints, smudges and dust, seen in the highlights) and `origin` (the
  break's start, for the fracture faces' rib marks and hackle); a laminate's whitening interlayer is
  `interlayerBridges(THREE, lines, pieces, { transforms })`, its cut edge `interlayerEdge`. Look values (the edge's green,
  the film, the whitening) are chosen from photographs; the physics' are measured.
- **Rigid bodies live:** `daedala/solvers/rigid` is the rigid op's world (convex-hull pieces, glue that breaks past
  `glueStrength`, static triangle meshes). A page loads Rapier (`@dimforge/rapier3d-simd-compat`, `await R.init()`), makes
  `createRigidWorld(R, {...})`, `addStatic(V, I)`, `addPieces(pieces, { cluster, velocity })`, then `step()` and
  `transform(k)` each frame; `events` lists the pieces that broke free on the last step.
- **The rigid worlds' options** (the `rigid` and `machine` ops' settings, `createRigidWorld`'s and the machine spec's; off
  unless given): `scale` (Rapier's units a metre: centimetre hulls want 100, as its contacts between hulls under 0.02 of its
  units go wrong), `predictionDistance` (m: 0.5 mm suits small parts; Rapier's own 0.02 x the size can hold a small piece
  hovering in a narrow hole), `positionPass` (moves what lies in something back out after each step, positions only: a light
  piece pressed into the ground by a heavy one; `detail.<op>.options.positionPass` counts what it did), `fresh` (contacts
  found anew each step: a long piece spinning past another), `keepMotion` and the rigid op's `origin: 'pieces'` (slow
  bodies far from the origin keep moving), `air` (quadratic drag by each body's shadow) and `checks` (the run checks its
  own energy, momentum, masses and lost motion, and fails `daedala test` when they are wrong). Edge against edge (two thin
  plates crossed in an X) is Rapier's alone: the pass only moves corners out of what they lie in.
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
- **Solids that crack (concrete, porcelain, ice, clay, wood):** `daedala/solvers/mpm-solid`' `createSolidMPM(renderer,
  { particles, grid, dx, origin, materials: ['concrete'] })`; fill with `fillSolid({ min, max, spacing: dx / 2, inside })`
  (its `lattice` is what `mpm-fragments` needs), wood's grain with `grainField(pos, { axis, slope, tilt, knots })`, strength
  scatter with `weibullField(pos, m, grain)`; `setColliders([{ kind: 'capsule', p0, radius, velocity, mass }, { kind: 'box',
  centre, halfExtents, sticky }])`; step at `dtMax(0.3, ballSpeed)` (stiff: ~0.2 us at 2.5 mm), `read()` for the particles
  (`ROW` vec4 each: position + material, velocity + damage, ...) and `readColliders()` for the ball and the impulses. Keep a
  domain three cells past every collider, or what leaves its edge is lost. It has full gravity on any
  filling (a solid at rest falls, and a floor under it reads its weight as `impulse`), and the same run gives the same bits. Then
  `mpm-fragments`' `fragments({ rest, lattice, damage, current, sdf })` for the pieces and their mesh, `pieceMotion` to hand them to `rigid`, and
  `nodes/fragments` to draw them. Each material's constants and sources: `mpm-solid-materials`' `SOLIDS`.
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
- **Floating and mooring:** `rigid` with `water: { level, current, waves }` floats every piece (Archimedes on a grid of slabs,
  drag toward the water) and `moorings: [{ at, anchor, length }]` ties them with lines that only pull. Pages use the rigid
  world: `addFloater(k, { points, volumes, heights, water(x, z, t), flow(x, y, z, t) })`, `addRope(k, at, to, length)` (to a
  world point or `{ piece, at }`), `addKinematic([...])` + `moveKinematic(k, position)` for a float riding the tide.
- **Water forces on hulls, and bodies in the surf (ported from Swash):** `rigid` with `water: { level, current, waves,
  forces: 'hull' }` floats each piece by its hull cut by the surface (exact draft for a convex hull), with the slope's push,
  pressure drag on its wet faces, added mass and the bobbing it loses. With a height field as the third input and
  `water: { shallow: { sea, surf, manning } }` the shallow op runs on it in step with the pieces (the field's ground is a
  static collider; the result carries the field), for driftwood lifted by the tide or carried up a beach. Pages:
  `world.addWaterBody(k, { water })` on `createRigidWorld`, or `coupleSurf(renderer, sim, world, [{ piece }])` from
  `daedala/solvers/surf-bodies` (`sync()`, `sim.step`, `await read(t)`, then the world's steps). Single pieces, one way.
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
- **The room a machine stands in, and checking its colliders:** give the floor, walls, bench and legs as the machine's
  `surroundings` (draw pieces in the world's frame), and draw the page's room from machine.json's `surroundings`, never as
  page-only geometry: what the page draws by itself is not there for the machine, and what falls off the bench falls
  through it (`detail.machine.fell` lists parts that fell past every fixed body or were still falling at the end, with
  when). `daedala check colliders <scene> --json` drops a cube on every face of the fixed colliders at the machine's own
  settings and a coarser step, and reports how deep it went, whether it came to rest on the face or held off it
  (`--prediction <m>` to try another contact prediction distance), colliders off their drawing, and bodies born inside
  each other. Colliders come from `daedala/solvers/colliders` (faces of more than 4 corners cut, long thin pieces cut
  across, prisms with notches cut into convex pieces). Rapier's hull contacts go wrong for parts under about 0.02 units
  across (half-extent): centimetre parts at one unit a metre are in that range. Never measure a surface with Rapier's ray
  casts (out by about 1e-3 of the coordinates' scale): use the pieces' own planes. Contacts are predicted 0.02 of the length
  unit ahead (a machine: 1 mm; the rigid op: 0.02 of the pieces' size, 20 mm for metre pieces): a body resting in a gap
  narrower than that can be held off on predicted contacts (`detail.machine.hovering` / `detail.rigid.hovering`); set
  `predictionDistance` under the gap.
- **A replay of a quick moment:** `createDirector({ ..., options: { replays: [{ from, to, at, speed: 0.2, shot, focus }] } })`
  plays `from`..`to` again from another angle once the run reaches `at` (`at(r).replay` is its index there).
- **A camera that follows a run:** `daedala/director`'s `createDirector({ stages: [{ name, t, done, focus: [x, y, z] |
  { part, offset } | { points }, shot: { kind: 'static' | 'track' | 'orbit' | 'push' | 'crane' | 'wide', eye, eyeOffset,
  distance, azimuth, elevation, fov, lead, hold, slow, slowAround: [t0, t1], cut, follow, ease } }], duration, poseOf(part, t)
  -> { p }, overview: { centre, radius, eye, look }, options: { intro, reveal, minShot, smooth, ... } })` plans an opening on
  the overview, a shot per stage that fired (t >= 0) from its t - lead until the next one's, slow motion eased in and out
  (sim time against playback time: `timeline.simAt(r)`, `realAt(s)`, exact inverses), and a closing arc back to the
  overview. `at(r)` -> { eye, look, fov, simTime, speed, shot, stage, active, cut } is pure in the playback time r (scrub,
  replay, run backwards: the same picture), following moving parts by a window average of `poseOf` (no lag on steady
  motion). Pass daedala/tracks' pose as `poseOf`. `frameShot({ points, fov, aspect, direction })` frames a set of points.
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
- **Fracture sounds:** `daedala/sound/fracture`'s `fractureSound({ material, kind, speed, energy, mass, size, count, seed })`
  makes a break's sound from a fracture solver's event. Materials: 'annealed glass' (or 'glass'), 'tempered glass',
  'laminated glass', 'wood', 'ceramic', 'ice', 'concrete', 'clay brick', 'brick wall', 'sheet metal', 'steel' (FRACTURE_MATERIALS;
  'brick', 'stoneware', 'pine', 'aluminium' map to them). Kinds: 'break', 'shatter', 'crack', 'split', 'crumble', 'creak',
  'snap', 'tear', 'dent', 'hit', 'land' (a fragment of the material on a concrete floor: give its mass, size and speed). Give
  `energy` (J) when the solver reports it, else the level comes from 1/2 m v^2; samples are at an absolute level (up to
  3.5) like impacts'. `result.parts` says what it is made of. For a run's hundreds of events, `createFractureBank()` and
  `get(event)` -> `{ samples, gain }` to `play(samples, { gain })`; make a page's few big breaks under the loading bar (a
  few ms each), the landings lazily through the bank.
- **Bonds that carry stress:** `daedala/solvers/bonds` (`brickWall`, `voronoiCells`, `faceSection`, `MASONRY`, `BRICK`,
  `CONCRETE`, `REBAR`) with the rigid world's `addBonds(specs)`: every piece its own body (no `cluster`), a `gap` of a
  millimetre, a substep under `stableDt()` (about 5-10 us for brick masonry: bake it), restitution 0 between pieces. A
  bond breaks by tension, compression or Mohr-Coulomb shear after softening through its fracture energy (without one,
  brittle). Live: `soften` (stiffness / soften, strengths / sqrt(soften)) to step at a page's rate. `net.events` gives the
  breaks (kind, mode, where) for dust and sound; `state(i)` a bond's force and stresses. `rcBeam` gives reinforced concrete
  (pass its `groupOf` to `addBonds` so the bars do not collide with their concrete; about 2 us substeps). Give the
  rigid world `maxSpeed` (m/s) for a fast ball: Rapier otherwise holds bodies under 400 x the piece size a second.
  Build bonded assemblies about the origin and move their poses out: Rapier's float32 positions are a micrometre coarse 10 m
  out, as large as a bond's stretch at its strength.
- **Metal that bends:** `daedala/solvers/shell` (`createShell`, `shellCan`, `shellSheet`, `SHELL_MATERIALS`,
  `recordShell`). Explicit: the stable step is about the smallest triangle height / 5,000 m/s (`stableDt()`), so live
  impacts need slow motion (1/1000 to 1/2000) and coarse meshes (a few hundred points); a press is quasi-static: give the
  points `massScale` 100 and push at a few cm/s (`velocity` as a function: ramp it up smoothly; a sudden start rings with
  the wave impedance). A can's wall needs about 96 segments round to buckle at the right load (fewer is too stiff: 48
  give 1.5 kN against 1.03 measured); give it `imperfection` = its thickness. A dent under a ball wants triangles a few
  times smaller than the dent (`grade` draws a sheet's triangles in toward its centre). Tearing (`tear: true`) splits the
  mesh: `tris()` and `count()` change; allocate a page's buffers at `maxPoints` and set the draw range, or bake with
  `recordShell`.
- **Tearing:** `cloth` with `tear: { material: 'paper' | 'cardboard' | 'fabric' }` (or `strength`, `strain`, `energy`,
  `grain`, `weave`, `cut`) tears. An edge opens at the strain at break across it, or at a tip when the out-of-plane pull
  reaches the tear energy (J/m, twice a trouser or Elmendorf tear force). Points are copied where it parts, and the output
  has more points than the input. Pages: `createCloth({ tear })`, re-read `tris` on `version`, uv by `root[i]`, and
  `tornFrames` for baked playback. Fine sheets need small substeps: about 4 us for 80 g/m^2 paper at 4 mm, so 250 a frame at
  1,000 fps for a bake. Live: 15-20 mm spacing, 10 substeps at 60 fps, `every: 4`, `perCheck: 1`.
- **Breaking things:** `fracture` cuts a closed mesh into Voronoi pieces (cut faces marked `inside`); `rigid` simulates them.
  Give fitted pieces a `gap` of a millimetre or two, or rounding makes them overlap and fly apart. `glue` (an attribute) makes
  pieces start as one body; `glueStrength` (N) lets pieces break off on impact, but it must exceed the static loads (weight).
- **Particles:** `mpm` particles can be held until a `release` time and blown by `wind`; `floorFriction` sets the ground.
- **Bodies drawn from a model or a node (drawFrom):** a body's `drawFrom` takes its draw pieces from one of the machine's
  inputs (2 onward: models from `g.load`, or any cooked node; 0 and 1 too) where they are: a piece a group of its prims, by
  `by` (`mat`, else `part`, else one piece), `only` the groups it takes, `pivot` a glTF empty (Blender's) that places the
  body when it gives no `at`, `rotate` or `quat`, and `collide` ('decompose' unless said; 'trimesh' for a fixed body's
  detailed mesh). With collideAsDrawn the body collides as the model is drawn:
  `g.machine('run', [none, none, g.load('m', { file: 'models/anvil.glb', weld: true })], { bodies: [{ name: 'anvil', kind:
  'fixed', drawFrom: { input: 2, by: 'part', only: 'anvil' } }, { name: 'hammer', drawFrom: { input: 2, by: 'part', only:
  'hammer', pivot: 'head_pivot' } }] })` (`none`: an empty `g.points('none', { positions: [] })`). In a page or a script,
  `geoToDrawPieces(geo, { by, only, frame })` and `emptiesOf(geo)` (from `daedala` or `daedala/pieces`) do the same.
- **Looking at a machine's worst contact:** `daedala render <scene> <machine> --audit-hit` aims the camera at the
  deepest interpenetration the audit found (its own point, at its time), writes `<node>-audit.png` beside the others, and
  says which pair, how deep and when; draw it with a node that records the parts' frames (`run,parts`) to see them at the
  hit (`shown: 'at the hit'`), else the machine's own result shows where each part ended.
