# Changelog

All notable changes to Daedala are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [semantic versioning](https://semver.org/) with the 0.x rule: until 1.0, a minor version (0.2.0)
may change the stable interface described in the README, and a patch version (0.1.1) does not.

## [Unreleased]

## [0.1.2] - 2026-12-14

**Upgrading from 0.1.1:** `daedala init` and `init --manifest` show what they will write and run, then ask; scripts pass
`--yes` (with no terminal and no `--yes`, nothing is written), and the console's API wants `confirm: true` for them (409
`needs_confirm` otherwise). `daedala project add` only registers a project (`daedala project trust` trusts it), and
`daedala plugin trust` shows the plugin's review (its files, what it contributes, what changed) and asks before it
writes. An op whose settings ask for more work than its budget (`WORK_LIMITS`), or more memory than its node's account,
fails with `over_limit`; the budgets are at least ten times the largest real scenes, and the one raise is a script's
`cook(g, { limits: { work: N } })`, at most 64 (`WORK_CEILING`). `export` and `load` refuse a path outside the scene's
project (`outside_project`; through MCP, `outside_root`). Cache keys change (Daedala's code is part of every key), so
each scene cooks once more; `daedala cache --prune --stale` removes what 0.1.1 made. Projects stay at edition 1 unless
their `daedala.json` sets `"edition"`; `daedala init` writes the newest (2), and
`daedala project edition --set 2 --dry-run` lists what moving would change. A liquid takes at most 64 jets and 256
fills. MPM sand now settles to its packed density, and `fracture` cuts meshes that left slivers into fewer, cleaner
triangles, so scenes using them come out differently. SECURITY.md's "Upgrading from an earlier build" has the rest.

### Added

- `machine`: a chain-reaction machine run from start to end on Rapier. Bodies of simple shapes and named materials;
  hinges, sliders, ball joints, welds and springs with limits, motors and Coulomb friction; ropes over pulleys and onto
  drums; gears and racks; fuses a flame or a focused beam heats until they light and burn through; bellows that blow a jet;
  floating hulls; trigger boxes; rules that say what happens when; stages checked in order, with every hit, rule and event
  recorded. Cloth pinned to its bodies, liquid regions and sand regions are coupled frame by frame, both ways (`couple:
  false` runs stand-ins without a GPU). `out` writes the run for a page: tracks, machine.json and the regions' caches.
  `daedala/solvers/machine` runs a machine live in a page. Checked against a rope pendulum's period, an Atwood machine, a
  ball rolling down an incline and slowed by rolling resistance, gears in mesh, a weight unwinding a drum, a fuse's
  ignition time and the volume bellows expel (`test/physics/machine.ts` and the unit tests).
- `daedala/tracks`: where every part of a baked run was at every frame, for pages to play back and scrub: positions and
  rotations (20 bytes a frame, rotations kept on one side so playback never flips), point sets quantized to their box, only
  the frames a part moves in, gzipped. `loadTracks` with `pose`, `apply`, `matrix` and `pointsAt`; `writeTracks` in Node.
- `daedala/solvers/mpm-bodies`: moving solids in the material point method, both ways. Rounded boxes the material cannot
  enter, with Coulomb friction, that take the push of what they stop (a bucket of sand at rest is pushed down by its
  weight); a silo drains at a steady rate that follows Beverloo's law. The MPM solver's custom boundary now also gets the
  node's mass.
- Editions: `daedala.json`'s `"edition"` says which edition of Daedala's defaults a project's scenes are written against
  (1, Daedala 0.1's, when left out; `daedala init` writes the newest, and a loose file takes it). An op setting may default by
  edition (`editions: { 2: value }`); the resolved value is in the node's cache key, and a setting a scene gives always wins.
  `daedala project edition` shows a project's edition, `--set N --dry-run` lists the nodes whose defaults would change and
  what to check again, and `--set N` writes it. `daedala describe` shows each setting's default by edition. The built-in
  examples stay at edition 1, and every edition-1 output is as it was: every example and test scene's node outputs are the
  same as Daedala 0.1.1's, the machine's `out` files too (what edition 2 adds to the machine waits for edition 2 or the
  setting that asks: thin sand walls for `contain` or a region's `margin`, a fractured body's piece meshes and `draw` in
  machine.json for `collideAsDrawn`, a wall listed twice still given twice). Each graph's edition is its own, fixed when it
  is built (`graph.edition`): `graph(name, build, { edition })` and `loadGraph(file, { edition })` give it for that graph or
  that load only (never the whole process's), a scene loaded again after its project moves edition is built at the new one
  (in the MCP server and the console too), and a project nested in another is its own (its own `daedala.json`'s edition,
  else 1). A plugin's op settings may declare `editions` too.
- `machine` at edition 2: collisions and containment on. A body's `draw` (pieces in its frame: primitives, rings, tubes,
  lathes, extrusions, meshes; `daedala/solvers/machine-drawn`) is both what a page draws and what the machine collides with
  (`collideAsDrawn`): primitives exactly, rings and tubes as capsules, a lathe's outline cut into convex pieces turned into
  boxes sector by sector, meshes as hulls; a fractured body's pieces are drawn as their own meshes. Cloth collides with the
  bodies both ways (`clothContacts`); ropes hang as chains of beads that sag, wrap their pulleys, go round what lies in their
  way and dangle in two when cut (`ropeContacts`); liquid and sand are kept out of every body in their box (`contain`);
  small dynamic bodies get continuous collision (`ccd: 'auto'`); and every run is audited for anything passing through
  anything (`audit`: `detail.machine.penetration`, parts at every frame and halfway between, cloth, ropes and particles,
  failing the scene's checks past 3 mm unless declared `joined`, whether the run was cooked or read from the cache: an
  op's `reports(value, settings)` gives checks its result carries). Rapier's ball-against-hull contacts and point projections
  go wrong for some small flat hulls, so lathes collide as boxes and hulls are measured from their own planes
  (`daedala/solvers/hull`). `daedala/solvers/cloth` takes an opt-in `contact` hook.
- `machine`: the audit gives each finding (and `worst`) `point`, the world point of its deepest overlap, next to `pair`,
  `depth` and `at`. At edition 2 (`wakeOnRule`), a body a rule acts on (release, fix, wake, move, impulse, load, a cut, a
  motor or unlock on its joint), a fuse burning through a rope it hangs on, or a coupling starting with it wakes with
  everything attached to it through joints, gears, racks and ropes, so a part that moves only late needs no
  `canSleep: false`; edition 1 wakes only the body an action names, as before. A gear or rack that names a joint where a
  body goes says which bodies that joint joins. A hinge motor's `speed` is documented as degrees a second (as it always
  was), not radians.
- `machine`: a fractured body's pieces, once broken, are kept out of each other and of what they meet by their hulls' own
  planes as well as by Rapier's contacts (at edition 2, with `collideAsDrawn`): Rapier can report two small thin hulls
  apart while they overlap, and shards settled into each other. `trackFps` records the parts' poses between frames too (a
  multiple of `fps`; the cloth and ropes blended to it), so a small part spinning fast, which a page blends along a chord
  of its arc, follows its real path, and the audit checks it there. A piece caught between two moving bodies closing on it slips out sideways. With `contain`, a piece that has broken
  off is judged, and moves the liquid or sand, by its own body, not by what is left of the one it broke from.
- `daedala/director`: replays (`options.replays: [{ from, to, at, speed, shot, focus }]`). When the run reaches `at`, it
  waits while a stretch it has already shown plays again, slower, from another angle, between cuts, then goes on; `at(r)`
  gives the earlier sim time and `replay` (its index) there, and `realAt(s)` the first time a moment is shown. None by
  default.
- `daedala/solvers/liquid-surface`: `stretch` draws each particle drawn out behind it along its velocity as seen from the
  camera (a trail over where it has just been, never ahead of it into a vessel's floor; water going up, which has just
  bounced, stays round), so a pour's particles, strung out
  like beads at a liquid's cell size, read as one unbroken stream; `thin: [from, to, scale]`
  draws fast particles narrower; `colorAt({ W, thick, tint })` and `normal({ W, N })` let a page shade the surface (sand
  darker where it lies packed, grains on a heap). All off by default.
- `daedala/solvers/liquid`: `sided` puts each particle back out of a body on the side it came from (judged from where it
  was before the move), so walls and debris thinner than a cell hold water; off by default (the machine turns it on with
  `contain`).
- `daedala/solvers/mpm-bodies`: walls as thin as they are drawn. Given the grid's cell size (`dx`), a plate under two and a
  half cells thick holds the material at the nodes within half a cell of its faces, and `collide` (passed to `createMPM`)
  keeps every particle on the side of each body it came from, a `margin` off it (0.4 dx). The momentum it takes goes to the
  body as the grid's does. A bucket of plate half a cell thick holds every grain of the sand poured into it and is pushed
  down by its weight within 2 %; through the grid alone every grain fell through it. Pushes are rounded by a dither, so a
  body's many small pushes add up. `createMPM` takes `friction: { sand }` (a material's own Drucker-Prager coefficient), and
  the machine op's sand regions take `grainFriction` and `margin`. Sand poured onto a plate in 6 mm cells heaps at 32 degrees
  with friction 1.0 (10 to 14 degrees at the default 0.62, which still matches Lube's granular collapses at a metre's scale).
- `daedala/solvers/cloth`: `reactions`, the force the cloth pulls each pinned point with (its weight and the wind on it
  included), and `setPin` to move a pinned point, the sheet following. In `machine`, cloths pin to bodies and pull on them,
  and `pleats` make a sheet that hangs gathered.
- `machine` regions: `keep` (boxes, or round vessels, in a body's frame or the world's, where the water or sand belongs:
  its vessels and the way between them); the report's `regions.<name>.outsideMax` and `outsideFinal` are the share outside
  them all, and each region measure gives `fraction`, the share of all the material it holds. A check can say the tea ends
  in the cup and was never anywhere else.
- Expressions: `ordered(a, b, ...)`, true when no argument is negative and each is at least the one before (stage times in
  order).
- `daedala/sound`: impacts from contact events. `impactSound` strikes two bodies by material (every machine material) and
  shape (bar, block, plate, disc, shell, sphere): the Hertzian contact time (`hertzContact`) weights both bodies' modes
  (`strikeModes`: free-free beams with Timoshenko's correction, simply supported plates, Leissa's discs, Rayleigh's shells,
  Lamb's spheres), hard pairs click and soft ones thud, at an absolute level that grows with speed and mass.
  `createImpactBank` makes each bucket once for pages that play hundreds of hits. Checked against the hand-worked contact
  time of a steel ball and a steel bar's first mode.
- `daedala/director`: an event-driven camera director for pages. From a run's stages (when each started and finished, what
  to look at, how to shoot it) it plans an opening, one shot per stage with cuts or eases, slow motion eased in and out over
  the moments asked for, and a closing reveal; `at(r)` gives the camera and the run's time at any playback time, purely, so
  a page can scrub and replay. `frameShot` frames a set of points; `createTimeline` is the clock on its own.
- `daedala/nodes/twilight`: the sky from afternoon through twilight to night for a page. `createTwilight({ units })`
  gives a TSL function of a direction (`skyAt`) and uniforms that `update(sunDir)` sets: by day daedala/nodes/sky's
  Preetham model measured against its own zenith and scaled to the zenith's real light (its aureole eased with a low
  sun); below the sun the zenith's light after measured twilight values (`zenithLuminance`), the glow over the set sun,
  the Earth's shadow rising about as fast as the sun sinks (`earthShadowTop`) with the belt of Venus over it until civil
  dusk, and the airglow of a moonless night. `twilightState` and `twilightJS` are its CPU twins.
- `daedala/nodes/stars`: the night sky for a page. `createStarSky({ lat, lst, magLimit, faint })` draws the Yale Bright
  Star Catalogue's stars where they stand for a latitude and a sidereal time (brightness from the V magnitude, colour
  from B-V through Ballesteros' temperature and a blackbody, extinction and reddening by air mass, twinkling stronger
  toward the horizon, nothing below it), a field of fainter stars to magnitude 9 crowding toward the galactic plane, and
  the Milky Way in galactic coordinates (the bulge, the star clouds, the Great Rift and the Ophiuchus dark clouds, the
  dust's reddening, the brightest nebulae), all in cd/m^2 for one exposure with a twilight sky; optional constellation
  figures. CPU helpers: `altAz`, `galactic`, `equatorialToWorld`, `airmass`, `bvToKelvin`, `kelvinToRgb`, `findStar`.
- `desertplant`: the plants of an upland desert of the American Southwest, modelled whole by species, at three levels of
  detail from one structure per seed: saguaro (pleated ribs, an areole every 2.5 cm along each crest with its spines, arms
  by age, a corky foot, woodpecker cavities with their callused rims), teddy-bear and chain-fruit cholla (joints of
  tubercles; dense straw-gold spines, or a soft shell of them further off; fallen joints; hanging chains of fruit), prickly
  pear (pads on pads, areoles on a lattice, purple fruit), ocotillo (canes, spines, leaves after rain), barrel cactus
  (deep ribs, hooked red-tan spines, leaning south-south-west, yellow fruit), palo verde, mesquite (with bean pods),
  creosote bush and brittlebush (branching axes, pipe-model radii, leaves as cards). Points carry part, mat, along,
  crest, tone, uv, kind and sway for a page's shading and wind. The builder itself is `daedala/desert` (browser-safe), so a
  page builds the same plants in workers.
- `desertscatter` and `daedala/solvers/desertscatter`: desert plants placed the way they grow: dart throwing with
  variable radii, species by species, kept by habitat (water, rock, a wash's bed, slope) and by competition between their
  roots (creosote bush's regular spacing), young saguaros under nurse trees, teddy-bear cholla in patches. Each species
  gets its number (its density, plants per square metre where its habitat is perfect, times the area times its mean
  habitat there; `densities` scales species one by one); `nearestNeighbour` gives Clark and Evans' ratio.
- `twig` presets `creosote`, `paloverde`, `mesquite`, `brittlebush`, `ocotillo`: the desert sprays, one 20 cm cell each,
  drawn at the scale their cards show them (the desertplant op's atlas).
- `campfire` and `daedala/solvers/campfire`: a campfire at the scale of its pieces, from tinder to logs laid by hand over
  time. Each piece is cut into segments that heat by radiation (view factors between cylinders, the flames, the bed of
  coals) and convection, dry at the boil, char inward behind a char front (0.5 to 1 mm/min in burning wood, no faster
  than a few times the crib burning rate for its thickness), give off gas that flames above the critical mass flux with a
  pilot, and glow where their char meets air (oxidation limited by kinetics and diffusion, slowed by ash). The flames are
  McCaffrey's plume from each flaming segment and the fire's merged flame zone from Heskestad's virtual origin, leaning
  with the wind (the AGA tilt); the draft limits what burns inside; pieces break where they have burned through, fall
  onto what is under them and crumble into a bed of coals and ash. Smoke rate and colour, sparks (pops and showers), the
  fire's light (lumens and colour temperature) and `heatAt(point)`; `roastHotdog` browns a hot dog along a path (Maillard
  kinetics). `runCampfire` records a run frame by frame for a page; `lay()` adds fuel while it burns.
  `blackbody`/`blackbodyTable` give the colour of glowing things from Planck's law and the CIE 1931 observer.
- Characters, for people and animals that do things with their hands:
  - `daedala/character/rig`: a rig from any skeleton of bones (head, tail, rotation-plane normal): rest frames, poses
    as each bone's turn from its rest, forward kinematics, skinning matrices, the local quaternions a three.js skeleton
    holds, and anatomical joint limits (`LIMITS`) whose signs are measured on the rest pose (a knee bends the foot back,
    an elbow brings the wrist to the shoulder, a finger curls toward the palm; hinges measured from straight).
    `ROLES_MAKEHUMAN` names MakeHuman's default skeleton's bones by role; `humanoidSkeleton({ height })` is a plain
    figure with those names.
  - `daedala/character/ik`: exact two-bone limbs with a pole (the turn about the line to the target chosen to keep the
    upper bone inside its limits), the hand or foot turned to a target with the twist a wrist cannot take given to the
    forearm; `lookAt` over the neck, the head and the eyes; `setChain` (a bend spread over a spine within each bone's
    limits); `solveDLS` (damped least squares).
  - `daedala/character/hand`: where a thing sits in a hand (`gripOffset`: power, pinch, cradle) and the fingers closed
    round a cylinder until each phalanx touches it (`gripPose`), cupped, relaxed (fingers drawn together, curled more
    toward the little finger) or open (together and all but straight, laid flat).
  - `daedala/character/motion`: `createPerformer(rig, { actions, objects, ground, start })`: a timeline of actions
    (walk a path with planted feet, turn on the spot in stages, crouch, kneel on one knee, sit in a chair, stand; pick
    a thing up and gather sticks from one hand into the other; carry in one hand, an armful or both hands against the
    body; hand over (to a dog: held out low where its muzzle comes, `extra.meet`); place at an exact pose, the piece
    taken into the grip whose turn about it the arm can reach, or turned in the fingers to it on the way when it was
    carried in that hand, the elbow's swing about the line to the hand chosen so the hand turns as the piece needs;
    strike a match and shield it; blow; stretch; look) performed as poses: the spine and the pelvis bend and shift so the hands
    reach (each try solving the limbs too, so planted feet do not slide), what each hand holds tracked as it goes,
    breathing and blinking on top.
  - `daedala/character/clip`: baked animation as keyframes kept where interpolation would miss by more than a tolerance,
    16-bit, packed; `createSampler` plays any time, in any order.
  - `daedala/character/makehuman`: readers for MakeHuman's CC0 assets (its base mesh, targets, skeleton, weights and
    proxies: clothes, hair, eyes, brows, teeth) and the fitting: `macroTargets` (gender, age, muscle, weight, height,
    proportions, ethnicity), `fitSkeleton`, `fitProxy`, `proxyWeights`, `renderMesh`.
  - `daedala/character/dog`: a dog's skeleton, its body as shapes for `buildBody`, its coat's colours, its postures
    (standing, sitting, lying, trotting) as joints, the head turned to look, the jaw and tongue panting, the ears and
    the tail wagging; `poseFromJoints` poses a rig from them.
  - `daedala/nodes/human`: skin (a wrapped, red-shifted diffuse: light scattered under the skin; translucency of thin
    parts lit from behind; pores), cloth by its weave (canvas, flannel checks, denim, leather, felt, twill) over a
    garment's own folds, hair cards, eyes, brows and lashes, teeth.
- `decodePng` and `resizeImage` (with `encodePNG`) from 'daedala': PNG in and out for bakes that read textures.

### Changed

- MPM sand packs: below its contact density (the gathered density over the nodes it is at, 0.62 of packed) a grain carries no
  pressure, and from there it stiffens as it packs (fully at packed). A loose cloud dropped into a box settles to its packed
  density (within 8 %, `test/physics/sand-packing.ts`); before, the pressure each grain's arrival built was kept although
  its neighbours were apart, and it stood as a foam at about 15 % of it (a stream poured into a bucket filled the bucket).
  The column collapse still meets Lube et al.'s runout (2.75 m against 2.86).

### Fixed

- `fracture`: pieces no longer come out with triangles of no area, two points in one place, or holes. Where a plane passed
  through a point of the mesh, the cut added a second point a hair from it (the branch meant to use the point itself never
  ran); the cap's ear clipping could not cut past such a pair, nor past the end of a long edge with many points along it,
  and fell back to a fan of slivers, which every later plane cut into more. A 1 m box cut by 20 seeds came out with 162
  triangles of no area and 80 pairs; a mesh with a face of no area (as a bevel can leave) came out open. Now a point on
  the plane is its own crossing, a cap that the first ear from its start would leave a sliver in is cut by the best-shaped
  ear instead, and a part with points in one place or faces of no area is mended before it is cut (`detail.fracture.mended`
  counts them; a part that cannot be mended is cut as it came). This is what left the destruction example's pieces with
  edges shared by four triangles once the bevel op's stones had points in one place. For existing projects: pieces cut
  without any such sliver are unchanged; the rest have the same shapes and volumes in fewer, cleaner triangles (the
  destruction example's cut, 971 k triangles where it was 1.59 M), so a rigid run of them comes out differently.
- `fracture` keeps thin parts and parts far from the origin. The tolerance for a point on a plane (four float32 steps at
  the part's distance from the origin) was more than the thickness of a part only a few such steps thick: a 2 mm pane
  at 10 km was welded flat and every piece of it lost, a 4 mm cube there gained a third of its volume. The tolerance is
  now also at most a thousandth of the part's own thickness (its volume over its area), and a mended part is used only if
  it still holds something and keeps its volume within a thousandth (else it is cut as it came). Where the cap's loops
  touch at a point and the turn rule could not chain them, the fallback could drop every cap of that plane (open pieces);
  it now closes each loop on its own first segment, and only a path that cannot close (a mesh not closed itself) is left
  out. A part of more than about 125 000 points no longer overflows the stack. For existing projects: parts thicker than
  that tolerance are cut exactly as before (the destruction example's cut, point for point).
- The liquid at sea keeps its free list true when the sea's inflow runs it out: the particles the zone then removed were
  written outside the list and their slots lost for good (175 of 100 000 in a short run at capacity), and the count of
  particles alive went on counting them. A coupling's passes that take slots are now followed by `passes.fixTop` before
  any that remove particles (the helpers say so).
- The liquid at sea reports its volumes in and out from the particles' counts (`fluxBetween`), with `flux.imbalance`: net
  less gained in particles, 0 when every particle is accounted for. Summed as differences of volumes, net and gained of a
  run that kept every particle could differ in their last bits and round, to four places, either side of a value on the
  rounding's edge (80 particles of 0.15 m cells are 0.03375 m^3: 0.0338 against 0.0337), and the checks comparing them
  (the sea physics test's slab, liquid-lab's notch and pier) failed by chance; they now ask for `imbalance == 0`. A run that
  ends before it settles takes its start from when the box was filled (it took no particles, an imbalance of all of them).
- `fracture`: seed points in one place are one seed (they had no plane between them, and both cells were lost: two seeds at a
  cube's centre left nothing of it). Volumes are worked out about each part's first point, not the origin, and a part still
  open after mending is cut with the winding it came with (a box 10 km out without its far face was turned inside out).
- The liquid op: its automatic capacity at sea is the water the box is filled with and room to spare, held to the GPU and
  the node's values (it checked the room to spare against a fixed 2.7 M and refused boxes the sea fills with 1.8 M
  particles); a mesh to fill is filled only inside the box (its lattice laid as before, so a mesh inside the box fills as
  it did); a run of 0 seconds with particles to start no longer crashes reading buffers the GPU did not have yet.
- The wind example's finest `cell` is 0.035 m: below about 0.031 m the smoke solver's sources were more than one buffer of
  a GPU's default limits holds, and the run was refused.
- The liquid at sea (`sea` in the liquid op, `coupleOcean`) comes out the same every time it runs. Two passes depended on
  the order the GPU ran their work in: the relaxation zone's side faces above the sea read the face next to them while
  that face was being written in the same pass, and the cells over the sea's level drew which particles to remove by the
  particle's slot, and slots come off the free list in whatever order the passes that freed and took them ran. The
  liquid-lab example's `notch` came out differently on every run (the slot's water 0.52 to 0.78 over ten runs, which its
  check needs above 0.5); now the faces above the sea are drawn in a pass of their own, after the faces they read, and
  each particle carries an id from where it was made (`tsl.particleId`), which the draw uses as it used the slot. Either
  change alone still leaves runs that differ. For existing projects: a sea run is one of the runs it could have been
  before, the same from then on; its statistics are as before (the draw is the same kind of draw).
- The wind example's shedding check measured the wrong thing: one probe's dominant frequency over 9 s that began
  during the spin-up. Behind its twisted sculpture the wake is turbulent at every frequency and now and then sheds at
  twice its rate, so the number was chance: the remesh op's fix for folds (0.1.0) moved the sculpture's mesh by three
  points and the probe's frequency from 0.34 Hz to 1.09 Hz (a Strouhal number of 0.46, about twice the wake's). Its
  `windslices` op (version 2) records the probes for `measure` seconds after the spin-up and reports
  `detail.windslices.shedding`: the peak of the spectrum of the velocity across the stream, averaged over the probes
  and over three half-overlapping stretches of the record (Welch's method). With 42 probes in the far wake over 30 s it
  gives 0.19 (0.24 on the mesh before that fix). The tunnel runs 40 s where it ran 15; its slices are as before.
- Scenes loaded at the same time no longer borrow each other's project. `loadGraph` said which scene it was loading in a
  variable of the process and made the scene's project's plugins the process's, so two loads in flight together
  (`Promise.all`, a load never awaited) built one scene with the other's params file and plugins (an op or a
  `daedala:<plugin>/...` module of the other project, or none of its own), and a graph built in code while a load was
  running, or after two finished out of order, took that scene's project's edition and params for good. A scene that
  another scene imports (for its builder functions) was also kept as that load built it, at that load's edition and with its
  params, and a later load of the scene itself returned it: a sibling of a scene loaded with `{ edition }`, or a scene first
  imported before its project moved to another edition, came back at the wrong one. Each load's file, edition, plugins and
  `--set` values are now held for that load only, in an async-local store the scene's modules and the module loader's hooks
  see and nothing else does, and the scene is always imported under a URL of its own. A graph keeps them, and `cook` runs
  in them, as do its keys (an op's `keyExtra`, wherever `daedala graph`, the console or another graph's cook asks for
  them): an op that imports or resolves a `daedala:<plugin>/...` module, or builds a graph, as it cooks gets its own
  graph's project, edition, params and `--set` values, whatever plugins the script chose meanwhile, and a graph a scene
  cooks before exporting it, or an op builds and cooks, reads its scene's params file, not the working folder's. A load
  started inside another load or a cook (a scene that loads a scene, an op that loads one) belongs to the same run and
  takes that load's `--set` values. A project's plugins load in a sealed load of the core alone: their entry modules see
  the core's plugins and page modules, the newest edition and no params file or `--set` values, never those of the scene
  that asked for them, of the plugins the script chose or of the project the working folder is in.
  `loadGraph` no longer changes the plugins of graphs built in code: those are the working folder's project's, or the ones
  `usePlugins()` chose, as documented (and such a graph cooks against the plugins it was built against).
- `loadGraph` takes the scene at its real path: one reached through a link is trusted, built and named (`graph.file`) as
  the file it is, with its own project's plugins, edition and params, not those of the folder holding the link. A scene is
  built again in a long-lived process when its project's plugins change (one added, removed or namespaced, or its code
  hash or integrity), not only its file, params or edition; `--set` values given in another order are the same load. A scene whose import failed is
  imported afresh the next time it is loaded the same way, even after a load of it another way in between (it was given
  back the old failure). `loadGraph` is now in `src/project/load-graph.js` (`daedala` still exports it), which the
  engine's code hash skips, so a change to how scenes are loaded no longer changes every cache key.
  For existing projects: a scene loaded on its own is built and cooked as before.

### Security

- **Code in an MCP process could widen or clear the process's root (not in 0.1.1: the shared root holder is new in this
  release).** The holder every copy of Daedala in a process reads its MCP root from took any value by its
  text: a link inside the root that leads to `/` widened it once resolved, and an empty or relative path cleared it or tied
  it to the working folder. It now resolves what it is given by the native realpath, keeps only a folder as the file
  system names it (or a root nothing is inside, which nothing changes after), and refuses anything but an absolute path.
  The checks take the run's root as it was resolved, never resolving it again (a folder it was narrowed to, swapped for a
  link to `/` afterwards, led them out); a run's root that is not there yet is a root nothing is inside; and a child
  process is given the root only while it is still the folder the file system names.
- **A setting could make a cook run for hours or days (affects 0.1.1).** Every loop a setting (or a setting times the
  input) can make long now counts its work from the settings and input, before it starts or as it goes, and is held to a
  budget in `WORK_LIMITS` (`src/geo/limits.js`; the table in docs/reference.md): the snow ops and drift (and snowcover on a
  mesh's rays and trees), the streets walk and worn paths, colonize, rope, cables, crag (its flows and its meshing),
  shallow and smoke (and their sources over cells, smoke's starting velocity and probes), strands, liquid, the obstacles'
  rays (liquid, smoke, wind), wind's lee and shelter, streampower, erode, pattern, combustion, particles, boids, the
  kernel op, cloth, rigid, sdf, sim's fill and mpm, occlusion, weather, lightning, stone, cornice, remesh, route and
  shortestpath over a field, glacier (its steps, crevasses and seracs' corridors), firespread's firebrands, coral,
  heightfield, blast and shortestpath expressions, smooth, treeskeleton, ocean, uplift, settle, bake, campfire,
  streambed's gravel, facade's roofs, succession, the city ops (traffic, centrality, the economy, parcels, streets'
  growth, the straight skeleton) and the machine (its shapes, cloth, ropes, contacts, pieces, sand and liquid regions,
  their boxes, its audit and its steps). Each is sized so the most it allows takes one to three minutes here and at least
  ten times the largest real scene, or, where ten times that takes longer by itself, the ten times. A run past it fails
  with `over_limit` and the product's numbers; a run of no length no longer skips the loops that ran anyway. The counts
  are the op's own, never a clock, so cache keys are unchanged. The one raise is a script's `cook(g, { limits: { work: N }
  })`, at most 64 (`WORK_CEILING`); no setting and no MCP `set` reaches it. The machine's own budgets (`MACHINE_WORK`, new in this release) are
  folded into `WORK_LIMITS`. `colonize` builds its child lists in one pass (its setup was quadratic) and stops at the
  first iteration that changes nothing; its geometry is unchanged and `detail.colonize.iterations` says how many ran
  (`asked`: how many were asked for).
- **liquid's budget counted every frame at the most substeps it may take.** It now counts the substeps a run takes: the
  fewest every frame takes before anything is made, then each one past those as it is taken, stopping the run as soon as
  the budget is spent (it depends on the settings and the simulation, never on a clock). `WORK_LIMITS.liquid` is 2.5 x
  10^11 cell passes, about eleven times the largest real run (liquid-lab's notch); before, a run ten times past that notch
  at the most substeps could run some 15 to 20 minutes, now some 4 to 11. A liquid's sea is held as the ocean op holds its
  own (`ocean.components` 4 to 512, `swellComponents` at most 64, known keys only), each sea side named once, and the search
  for the biggest sets is counted with the run. A jet's `start`, `stop` and `radius` and a fill's `radius` must be numbers
  (a jet that started at a word made the run's need NaN, which no capacity check refused, so a fill of any size or a jet
  of any flow ran on a capacity of 4,096), a need that is not a count fails closed, and the solver emits at most its
  capacity in one call and refuses a fill of more than eight times it. The mesh a liquid fills has its ray tree counted
  first. A liquid takes at most 64 jets and 256 fills. A jet is counted for the frames it is on, a whole frame each, as
  the run turns it on (it was counted for `stop - start`: ten thousand jets on for 1e-36 s needed some two thousand
  particles, then each emitted through every substep of its frame, some 62 million dispatches); what the jets emit
  together in a frame is held to the capacity; what they emit each substep (its dispatches and particles) is counted with
  the run's work, before it runs and with each substep a frame takes past the fewest, as are the fills' lattices and
  dispatches; and a fill of no lattice points dispatches nothing (it dispatched a million threads). The machine's liquid
  regions count their jets' emission, each frame before it is run, against their particles and their work budget, and a
  machine jet's radius must be above 0 and its dir not zero.
- **remesh counted a mesh with a point that is not a number, or long slivers, as a few triangles (affects 0.1.1).** A point
  that is not finite is refused (`bad_input`); the estimate is at least the triangles' sides over the edge length; one
  that is not a count fails closed; and the isotropic passes count their splits as they happen, against the work budget
  and the node's account. **rime** had no budget and no account: its rays (`WORK_LIMITS.rimeRays`), its trees and what it
  adds are counted first, and its height fields cut to where a ray can reach (the same results). A point whose normal or
  start is not a number (a mesh through `transform` with scale 0) casts no ray and takes no rime: its ray opened every box
  of the ray tree and tested every triangle, a million points against a million triangles some 10^12 tests within the
  budget, and its rime was NaN. The ray tree answers no hit at once for an origin or a direction that is not finite. The
  allocation scan finds `Array.from`, `Buffer.from` and `concat` and `createTexture`, and an op that calls an allocating
  helper (a ray tree, a field's triangles, a clone...) must count it.
- **Ops allocated what their settings or inputs asked before checking it (affects 0.1.1).** Every op and solver, the
  machine and its regions included, now counts what it will hold in its node's account before it is made:
  `ctx.alloc(Type, n, what)` makes a typed array once it fits, `ctx.reserve(n, what)` counts what a solver or the GPU is
  about to allocate (every GPU buffer twice: on the GPU and in the array three.js keeps of it), no one array past the
  node's output limit and all of them at most four times it; the outputs are held by `plannedFits` first. A test reads
  every allocation in `src/ops` and `src/solvers` (typed arrays, plain arrays of a length, buffers, GPU buffers and
  textures, fields' layers, attribute tables' copies) and holds each to a list with why: in an op, an array is made raw
  only at a fixed size or as part of the output, and working arrays sized by the input go through the account (before,
  occlusion held some 2 GB of copies of its input that nothing counted). Settings that had no maximum now have one where
  no real use comes near it: `snap` at most 1000 (network, blocks), succession's species overrides at most 4096, an
  L-system rule at most 64 choices, a machine rope at most 256 pulleys and 2^21 hull points in all. Outputs within the
  limits are unchanged, byte for byte.
- **Trusting a project or plugin from the command line wrote first and showed what runs after, or never asked (affects
  0.1.1).** One rule now holds for every command that trusts (`src/cli/consent.js`): it prints what will run (a project's
  commands and the npm scripts behind them, its scenes and plugins; a plugin's files, what it contributes and what changed
  since it was last trusted), then takes a yes: `[y/N]` in a terminal, or `--yes`; without one it writes nothing and says
  how. `init` and `init --manifest` show what they would write and run before writing; `project add` only registers
  (`project trust` trusts; `--no-trust` is still taken and does nothing); `plugin trust` shows before it writes; `plugin
  new`, `add` and `install` take the same answer (`--trust` still answers for `add` and `install`). A project or plugin
  that changed while its review was shown is refused (`project_changed`, `plugin_changed`). Reviews print control,
  escape, bidi and zero-width characters as escapes. The console's `confirm: true` reaches the command as `--yes`.
  Scripts and agents that ran `daedala init <dir>` need `--yes` now.
- **Six project and op folders were made with a plain recursive mkdir (affects 0.1.1).** The cook's cache folder, the
  cache index's, the run log's, the outputs record's `.daedala`, export's and the tracks folder are made through
  `makeFolder`, so a link put on their path after the check is refused (`bad_cache_file`, `bad_cache_index`, `bad_log`,
  `bad_outputs`, `bad_out`). The machine's out folder is made the same way.
- **Crashes and wrong cells found on the way (affects 0.1.1).** hydrology on a field of more than about 120,000 cells
  with no outlet, or with more than about 120,000 rivers, and the economy past about 125,000 decades overflowed the stack
  (`op_crashed`); they cook. The straight skeleton fails cleanly (`ok: false`, roofs fall back to flat) on a degenerate
  polygon instead of throwing. A liquid fill of more than 1,048,576 lattice points crashed the op; it is filled a block
  at a time. The obstacles' cells for liquid and smoke, and the wind op's, read as outside inside a mesh more than a
  kilometre tall (the ray up stopped there); they read as solid now: a wind or liquid scene with such an obstacle changes.
  remesh's voxel mode copied the whole input's points for every connected piece before seeing there were more than 32
  (some 90 GB for 50,000 loose triangles); it stops counting at 33 and copies each piece's own points.
- **liquid counted part of a run only after making it (affects 0.1.1).** Whitewater's pool was left out of what a run and
  one GPU buffer hold (a pool past 8.4 million allocated some 370 MB, then the GPU refused it); a mesh was filled on its
  whole bounds' lattice with rays that stopped at a kilometre; its obstacles were made before its grid was checked. The
  pool is counted and held to one buffer (`too_big`), the grid is checked first, only the lattice inside the box is
  filled (each site with the jitter it always had), rays pass the mesh's top, and a fill stops at what the node and the
  GPU hold.
- **fracture matched given seeds part by part, undercharged its rays and lost digits far from the origin (affects
  0.1.1).** The seeds are sorted into cells once, every ray is counted against its budget (which follows the cook's
  `limits.work`), and volumes and centres are worked out about a point near each piece (100 km out a centre was hundreds
  of metres off). The destruction example's cut is identical, point for point.
- **The console trusted a project it added without asking (affects 0.1.1).** Its API wanted `confirm: true` only for
  `project trust`, `plugin trust` and `plugin add`/`install --trust`, but `project add` and `init --manifest` trust what
  they name. One rule now says which command lines trust (`trusts` in `src/cli/argv.js`, also `init` and `plugin new`);
  the console asks for every one, and the MCP refusal refuses them. A test finds every caller of `trustProject` and
  `trustPlugin` and checks the command lines that reach it ask first.
- **`daedala demo` could write where a link on the way to its folder led, and `plugin new` outside its project (affects
  0.1.1).** With `out -> ~/somewhere`, `daedala demo out/daedala-demo` wrote there, and a trailing slash was followed
  through a link at the name; a `plugins/` that was a link out was written into and called the project's. No step below
  the working folder of a folder demo fills may now be a link, each folder is made one at a time in a folder still the
  one checked (`mkdirIn`), a file's folders must be plain names (no `\` or NUL), and `plugin new` keeps `plugins/` inside
  the project.
- **Daedala's home files were written through a fixed temporary name (affects 0.1.1).** The trust stores, registry,
  console config and sign-ins were written via `<file>.<pid>.tmp` without an exclusive open (a link left there was
  written through), and the console's runtime file straight through a link at its name. Each is now written by
  `writeFileExclusive`, 0600 from the start.
- A process an MCP call started keeps its root in one frozen holder every copy of Daedala in it reads (a script that
  removed `DAEDALA_BOX` and imported the project's own `node_modules/daedala` was no longer held); page builds and shots
  start with the run context preloaded, as bakes do; a run is held to the narrowest of its call's root and its process's.
  Inside a root, `project discover` searches the root and refuses a folder outside it, and `project show` and thumbnails
  look at nothing outside it.
- `writeFileExclusive` looks again just before the rename and, on POSIX, after it through its descriptor, emptying a file
  that ended up with another name or elsewhere; a temporary file that held data is never removed through a link. A graph's
  versions folder is made only in the graphs folder as checked.
- The scans of `src/` count folders made, mode changes, links and writes through a descriptor, and see `node:fs` reached
  by `process.getBuiltinModule`, a template import, destructuring, brackets, an inline require or a re-export; they read
  `.mjs` and accept a file named by `fileIn` only in the same function.
- **Through MCP, `plugin run` could hand a plugin's command a path outside the root (affects 0.1.1).** The server's check
  and the command read the command line two ways: the check passed over a value that started with `--`, and the command
  line the call ran had its `--json` taken out after the check, so `--out --json /elsewhere` was checked as `--out
  --json` and ran as `--out /elsewhere`; `--out=--/../../elsewhere` was not checked at all and resolves outside (the same
  for `--dir` and `--daedala`). Both now use one reading (`readCommandArgs` in `src/cli/argv.js`): Daedala's own options
  (`--json`, `--project`) come out first wherever they stand, then each of the command's options takes its value one
  way, and the call is checked as the very command line it runs (its `--json` already at the end). Every checked path is
  put back at the word it came from (`commandOf` gives each word's place), never looked for again by its text, so two
  options with the same text (`render --out pic.png --daedala pic.png`) can no longer swap their checked paths.
- **A plugin's command through MCP could write through a link inside the root (affects 0.1.1).** Its `--out` was followed
  all the way and handed on as where the link led, so a link at `out/pic.png` to `.git/config` (or to another project's
  file under the root) had the command overwrite that file. An `--out` that is a link is now refused (`bad_out`): a
  command may write with `node:fs` itself, which would write through it. Through MCP, `render`'s `--out` that ends in no
  file's name (`pic.png/`, `pic.png/.`, `..`) is refused (`bad_path`) instead of being followed through a link at the
  name, and an option's value that is itself an option (`--out --json`) is refused as no path.
- **`daedala demo` wrote through links (affects 0.1.1).** It wrote its pictures and `index.html` with a plain write into
  `daedala-demo/` (or the folder named), following a link a repository shipped there (`daedala-demo/index.html` to
  `~/.bashrc`), in a folder it never required to be trusted. Its files, and those `daedala init` and `plugin new` make, are
  now written by `writeFilesIn`: each at its own name in its real folder (a link there is replaced, never written
  through), every folder it makes a plain folder. Demo's folder may not be a link (`bad_out`, before anything cooks).
- **Graph snapshots could be written into the project itself through a link at `.daedala/graphs` (affects 0.1.1).** With
  `.daedala/graphs -> ..`, cooking a graph named `daedala` replaced the project's `daedala.json` and pruned the `.json`
  files of a project folder named like a graph. The graphs folder and each graph's versions folder must now be plain
  folders at their own names in the real `.daedala` (a trusted project's `.daedala` linked to another disk still works);
  a snapshot is skipped otherwise.
- **The console's page address sent a page's file by opening its path again after the check (affects 0.1.1).** A file (or
  a folder of it) swapped for a link between the check and the send was followed, and a pipe put there hung a thread.
  `/view` now opens the file it checked with `openPlainFile` (`real`: no link at its name, a plain file, and once open its
  path still the one checked) and streams from that descriptor; ranges, 304s and HEAD close it.
- **The run log's rotation followed a link at `log.jsonl` and moved or removed files without looking (affects 0.1.1).** A
  `log.jsonl` that is a link was measured through it (and rotated away), and the files were removed and renamed by name
  with no check between. The log is measured as the file at its own name; rotation looks at all its files first and
  rotates only plain files, each removed or renamed (`removePlainFile`, `renamePlainFile`) just after it and its folder
  are looked at again. Old cache entries, stale temporary files and old graph versions are removed the same way.
- **More ops count what they make before they allocate it (affects 0.1.1).** `wind` counts the volume it writes at `dx`
  up the column as well as its box (each at most 24 million cells; a fine `dx` under a coarse `dy` asked for some 400 GB),
  and its layers and the volume's against the node's limits before the GPU is asked for. `cables` counts every cable's
  nodes (and the frames it records, whatever `bakeFps` is) before it builds them, at most `GEO_LIMITS.builder`. `strands`
  checks roots x nodes, `sdf` its volume and `smoke` its grid and the probes' record against the node's limits before
  anything is made. `shallow` picks at most 100,000 substeps a frame (the most a person may give; the automatic choice had
  no cap and could ask for billions), checks its layers against the node's limits, and waits for the GPU once 2,048
  substeps are queued.
- `cache --prune --stale` reads a project's copy of Daedala only from the folder it resolved: each of its files is opened
  with `openPlainFile`'s check once open, so a folder of it swapped for a link while it is read is refused (affects 0.1.1,
  where it was read as listed).
- A process an MCP call started does only what the call may. Its command line (a bake script running `daedala`, or a
  plugin's command running another) refuses what MCP refuses: `--allow-loose`, `--trust`, `--yes`, trusting or adding a
  project or a plugin, `init`, `console` (`not_allowed`); `plugin show` there never looks at (runs) a plugin's code the
  person has not trusted. A bake script started by `daedala bake` takes the root before any of its own code runs (the
  preload loads the run context), so its code removing `DAEDALA_BOX` first changes nothing when it uses that copy of
  Daedala; the MCP server's own process holds its root too (`lockBox`), outside any call's context.
- The run's context is read as its own properties, in an object with no prototype: an own `__proto__` key given to
  `withRunContext`, or `Object.prototype.box` set by code in the process, no longer lifts or widens the MCP root.
- `writeFileExclusive` refuses a temporary file that has another name (a hard link made to it from elsewhere, which would
  keep the data after the rename): before a byte goes in, and again after (the file is emptied and the write refused). It
  removes its temporary file again only while that name still names the file it made, never a file of that name where a
  swapped-in link leads. `fileIn` takes `real: true` for a folder a check already resolved: held to that, never resolved
  again (one swapped for a link since is refused rather than followed).
- The scans of `src/` cover more: raw writes are found as the code makes them (names imported from `node:fs` or
  `node:fs/promises`, `fs.x` and `fs.promises.x`, a run-time import of `node:fs`; every call that writes, renames, removes,
  copies, links or truncates) and allowed only for Daedala's home, its plugin store and its private temporary files; a
  file read as a stream is read from the descriptor its check opened; every reader holds its path to its check (`real:
  true`), and every `fileIn` says whether its folder was already checked.
- `machine`: what a machine may ask for and the work its run may do are bounded (`daedala/solvers/machine-limits`). Its
  bodies' shapes and draw pieces are checked when the graph is built (`MACHINE_LIMITS`: a piece's segments, rings, radial
  and collider segments, a torus's arc, a lathe's profile of at most 512 points, a tube's points, an extrusion's outline
  and holes, `decompose.maxHulls`, a hull of at most 65,536 points, a mesh's triangles, 65,536 colliders in all, 1,024
  ropes), and what they make is counted as it is made (a lathe's boxes and a mesh's convex pieces stop at the room the
  machine has; a fractured input's pieces and triangles). A rope's beads (up to 400 a rope with `ropeContacts`) are counted
  before its recorded points are allocated; before, it counted two points a rope, and a long run could allocate a hundred
  times what `plannedFits` allowed. A liquid or sand region may be given at most 16,384 boxes and a sand region 4,096
  substeps a frame, checked before a GPU is asked for. The work found as the run goes is counted against the machine's budgets in `WORK_LIMITS`
  (cloth and rope contacts, broken pieces, the regions' boxes, a sand region's substeps, the ropes' beads, the audit and its
  particles), each budget at least ten times what the largest machine made with Daedala so far asks; a script raises them all
  with `cook(g, { limits: { work: N } })`, at most 64, and no scene setting can. A shape's surface points are made without
  making all of them first (a 100 m floor at 2 mm was some 10^10 points before thinning, out of memory at once), and a
  hull's planes are merged through a grid instead of against every plane kept (65,000 points: a second or two, not a minute and more); both
  give the points and planes they gave before. The audit tries only parts side by side along one axis (a sweep and prune),
  keeps each pair under its own key (past 4,096 parts two pairs shared one, and an overlap was read from another pair's
  result), keeps track of at most 2^20 pairs, and past its budget stops where it is (`penetration.stopped`, not ok) instead
  of running for hours. When a liquid or sand region stops, its push ends on every body it was given, those `contain` gave
  it included (they kept their last push for the rest of the run).
- No writer follows a link at its file's own name. The cache index (which `daedala cache --prune` writes for a project
  that is not trusted, through MCP too), the outputs record, graph snapshots, the run log, the cook's cache files,
  streamed caches, tracks, `machine.json`, render's picture (MCP's `--out` check included), export's file and the files
  a program writes through MCP are each named in their real folder at their own name (`fileIn`), so the rename that
  writes them replaces a link there and the run log refuses one; a link at a graph's versions folder is refused, so
  nothing is written or pruned where it leads. `export` writes through `opWriteFile` (`opFile` stays for `load`'s reads).
  A scan of `src/` holds every writer to it.
- The MCP root a run keeps is the one it was given, resolved once: `DAEDALA_BOX` where it leads when Daedala loads (one
  that cannot be resolved lets nothing out), and a run context's root read once, made a string once and resolved once.
  A relative root read again from another working folder, a link pointed elsewhere afterwards, or a getter or `toString`
  that answers differently later changes nothing.
- `daedala.json` and the plugin lockfile are written at their own names in the project's real folder, never through a
  link there (the rename that writes them replaces the link): written through `confine`, which follows the last step,
  `init --manifest` and `plugin add` could overwrite where a project's link led (its `.git/config`, a nested project's
  `daedala.json`). `fileIn` gives that path.
- A path's folders are walked as it is written: `inRealFolder` cut `..` out of the text before following links, so the
  params file could be named (`out/back/../p.json`, with `out` a link out of the project) to end up outside the project
  and the MCP root. It now walks the path the kernel's way and refuses `.` or `..` as its last step; `paramsFileIn`
  refuses any `..` and checks the path it returns is inside the project (and the root).
- The MCP root only narrows: inside one, a run context that gives an empty root keeps it and one that gives a root above
  it is refused (`outside_root`), and `daedala mcp` started inside a root refuses a `--root` outside it.
- **A process an MCP call started was held to the server's root in what it wrote, not in what it ran.** A bake script
  that loaded a scene (`loadGraph`) ran it with no check at all, as a program of its own: a scene of an untrusted project
  inside the root ran. Any process that carries the root (`DAEDALA_BOX`) is now held to everything a call through MCP is
  when it imports or runs anything: inside the root, a trusted project, no loose files. The root is read once, when
  Daedala loads in the process: code that deletes or changes `DAEDALA_BOX` afterwards changes nothing, for it or for the
  processes it starts. A cache folder a script names itself (`cook(g, { cacheDir })`) must be inside the root too. What a
  trusted script does with `node:fs` itself, not through Daedala, is the project's own code; no root holds it.
- A project's state goes through the same checked helpers as the files ops read and write. The params file (now a file
  strictly inside the project, used at its real path), `outputs.json`, graph snapshots, the cache index, the plugin
  lockfile and `daedala.json` are written by `writeFileExclusive` with its check once the temporary file is made; they
  and the run log, git's pointer files, thumbnails, scene listings and the picture MCP's `render` sends back are read
  with `openPlainFile`'s check once open; the run log is added to only once its file is checked open, and rotated only
  while its folder is still the one checked. A test holds `src/` to it: every reader says whether it holds its path to
  that check, and raw writes appear only where Daedala writes its own home, its plugin store or a private temporary
  file.
- More ops count what they make before they allocate it: `snowcover` and `drift` count the wind's box before the GPU is
  asked for (at most 24 million cells, the wind op's own cap; its layers within the node's values); the `streets` walk
  checks its ground grid against the node's limits and counts its trips (at most `GEO_LIMITS.builder` with the draws
  among them; `wornPaths` takes `limits`); `polyps` count the polyps round a branch without making them and stop as soon
  as there are too many; `rope` counts its nodes (`ropeNodes`) before it makes them; `colonize` checks each node as it
  grows (at most `GEO_LIMITS.builder`); `crag` looks at most 2^20 candidate chunks a level, checks its mesh as it is
  made and makes at most `GEO_LIMITS.builder` points.
- **On macOS and Windows, a path could spell a folder in another case and pass the checks that compare paths (affects
  0.1.1).** Their default volumes (APFS, NTFS) ignore case, so `NODE_MODULES` is `node_modules` and `OUT` is `out`, but
  the checks compared the path's text as the caller wrote it. A file under a package installed in a trusted project ran
  with that project's trust (and one under an example's `node_modules` as Daedala's own); a pinned plugin could import
  code from its `out/` folder, which its hash leaves out, name a page module there, or hold a link into it; and the
  console's page address served a `node_modules` folder in `dist`. Every path is now resolved to one form, each name as
  the file system holds it (the native realpath, which also settles Unicode forms), and the folder names Daedala refuses
  (`node_modules`, `out`, `.git`, `.daedala`, `.DS_Store`) are refused in any case on macOS and Windows; elsewhere names
  match exactly, as before. A project trusted under another spelling of its folder's name stays trusted.
- **A file Daedala writes is never the folder it must stay in (affects 0.1.1).** Through MCP, `render` with `--out .`
  passed the root check (the root is inside itself) and wrote its picture beside the root, outside it. A path through MCP
  that names a file (`--out`) must now be strictly inside the root; `export`'s file, `load`'s model and buffers, and the
  files `writeImage`, `writeVat` and `writeImpostor` write through MCP are never the project folder or the server's root
  itself. `render` refuses an `--out` that is a folder, and a picture whose rename fails leaves no temporary file.
- Readers open exactly the path their check returned: `load` resolved its model's path again before opening it, which
  followed a link put at the file's name after the check (and the check's `O_NOFOLLOW` was for nothing). Readers of a file
  a project or a caller chose (a model and its buffers, a cache file, a project's own files, an output being hashed)
  also make sure, once it is open, that no link came onto any folder of its path since the check (`openPlainFile`'s
  `real`), and writers make the same sure of the temporary file they write (`writeFileExclusive`'s `real`) before a byte
  goes in. A process changing the project's folders while Daedala works in them can at most leave an empty temporary file
  where a link it swapped in led, or make a rename fail.
- A process an MCP call starts is held to the server's root: a bake (and a page build or shot) gets it as `DAEDALA_BOX`,
  so what its script writes or reads through Daedala (`writeImage`, `cook`, `export`...) stays inside the root, as the
  call's own would. The values an agent passes to a bake are the script's to use; what the script does with them itself,
  not through Daedala, is the project's code, which only runs once the project is trusted.
- Cache files: the header is checked whole before the body is read (each blob of the type its attribute, topology or
  field needs and of the length its table says; the topology's arrays agreeing; counts not below zero; a field's dims
  positive, its cells within `GEO_CEILING.values`, its layers floats). Its JSON text is at most `DGEO_LIMITS.header`
  (now 32 MiB, from 256 MiB), with at most `DGEO_LIMITS.containers` (2^20) objects and arrays nested at most
  `DGEO_LIMITS.depth` (256) deep, counted before it is parsed. A cook no longer writes a file its reader would refuse
  (such a result stays in memory). A field with no layers counts its cells once in the node's limits.
- **The console's preview of a cached node could take gigabytes from an untrusted project's cache file (affects 0.1.1).**
  It read up to 512 MiB and decoded it with no limits, then listed every triangle (a polygon of 64 million corners: some
  1.6 GB). It now reads through the cook's reader (size and header first, held to `GEO_LIMITS` before the body is read,
  and again once decoded), and keeps only the triangles it shows as it counts them. A preview over the limits answers
  422 (`over_limit`).
- Settings: an op's own `check` runs on every setting that has one, whatever its type (`sdf`'s `sign` and `use`,
  `fieldwrangle`'s `reads` and `writes` were never checked); `SETTING_LIMITS` counts ArrayBuffers, Maps and Sets, and
  `SETTING_LIMITS.chars` (2^26) bounds the characters of all a setting's strings together.
- More settings bounded, and more ops check what they make before they allocate it:
  - `machine`'s `cloths`, `liquids` and `sands` take only the keys the op reads, each in a range: at most 64 cloths, cells
    at most 512 a side, at most 256 pins, `every` 1 to 512, `substeps` 1 to 1000, `settle` at most 60 s; at most 16 liquid
    and 16 sand regions, `dx` 1e-4 to 10, `seconds` at most an hour, `particles` at most 16 million, a grid of at most 16
    (liquid) or 24 (sand) million cells and a fill of at most 2^22 points; the cloths' work (points x substeps x frames)
    at most 2^34; the recorded frames are checked before they are made. `events.from` is taken again (the solver reads it).
  - `liquid`: `sea.spinup` at most an hour, `sea.search` at most a day, `sea.gauges` at most 256; `whitewaterOptions` is
    checked key by key (`count` and `tries` at most 2^24); filling from a mesh tests at most 128 million lattice sites.
  - `glacier` takes at most 2^22 time steps in a cook (refused before the first when its `years` would need more);
    `erode.relax` at most 10 million years; `seracs`' `rubble` at most 64.
  - `pattern`'s `seedSize` at most 256, and its seed spots visit at most 2^28 cells.
  - `facade`: `height` at most 1000 m, `groundFloor` 100, `fins` 10, `cornice` 100; `window`, `ledge`, `shop` and `roof`
    each key in a range; a footprint's prim attributes (`height`, `floor`, `window_width`...) are held to the same ranges
    as the settings they stand for (a height under 1 m or a floor under 2 m is now an error, not a degenerate building);
    the bays along all walls at most the node's points.
  - `particles`: at most 256 emitters and 2^32 particles added over a run; `moss`'s `capsules` at most 2^22;
    `polyps` at most 2^26 places along the branches; `snowbridge` at most 2^28 samples.
  - Checked against the node's limits before they allocate: `grid`, `sphere`, `box`, `line`, `fill`, `subdivide`,
    `polyps`, `rockface`, `snowbridge`, `cornice`, `machine`'s frames, the particle pool, `moss`'s surface and shoots,
    `boids`' column slices; `copytopoints` and `merge` count characters (and `merge` field layers) too.
- **`export` and `load` could reach outside the project, and an MCP server's root (affects 0.1.1).** `export` wrote its
  `file` where it pointed (an absolute path, a `..` that climbs out, a link) and made the folders on the way; `load` read
  its model the same way. A scene whose path came from a param could be pointed anywhere by an agent's `set` through
  `daedala mcp --root`, overwriting files outside the root or reading models from anywhere. Both are now confined like
  `machine`'s `out`: inside the scene's project (links followed at every step, the last one included) and, through MCP,
  inside the server's root, checked in `load`'s cache key and cook alike before a byte is read; `export` writes the real
  path by an exclusive temporary file and a rename, never through a link, a pipe or a device. A link inside the project
  to a file inside it still works. `writeImage`, `writeVat` and `writeImpostor` write by rename too and stay inside the
  server's root when called within an MCP call. A graph built in code (no scene file) reads and writes inside the working
  folder's project, as `machine`, `cache` and `liquid` already did.
- Disk cache files are checked before they are read: at most `DGEO_LIMITS.bytes` (1 GiB), a header of at most
  `DGEO_LIMITS.header` that lists only blobs inside the file, and what it says it holds within the node's limits, all
  before its body is read; once decoded it is held to the limits again before it is kept in memory, so an entry over
  them is never kept. A result larger than a cache file may be stays in memory only.
- Limits count everything a node holds: `checkGeometry` counts field layers and recorded frames as values and the
  characters of str attributes (`GEO_LIMITS.chars`), on a cooked result and on a cache file from its header. A cook's own
  `limits` are a ceiling: no op's settings raise past them (`op.limits` raises `GEO_LIMITS` at most to `GEO_CEILING`).
- Ops check what they are about to make before they allocate it (`ctx.limits`, `plannedFits`): `scatter`,
  `copytopoints`, `merge` (and every op that merges), `sweep` (whose `sides` are at most 256, as `divisions`), `resample`
  (`segments` at most 2^24), `sample`, `extrude`, `heightfield`'s layers, `bake`'s sheet, `impostor`'s atlas, `weather`'s
  walls, `cornice`'s and `snowbridge`'s volumes, the frames `rigid`, `cloth`, `cables` and `mpm` record (with
  `seconds` at most an hour and `bakeFps` at most 1000), and `conifer`'s trunk; `facade` and `conifer` stop as they grow
  past the node's points, `kit`'s `Mesh` and `moss` at `GEO_LIMITS.builder`. `liquid`'s `particles` is at most 16 million;
  `facade`'s roof clutter at most 64 of each; `moss`'s domes at most 64, each at most a metre, its width at most 10 m.
- Settings: every value is held to `SETTING_LIMITS` (a list's entries, a string's characters, how deep and how large an
  object, array or any setting is), and every object, array and any setting of the core ops has a check of its keys and
  what each holds (`src/ops/shapes.js`), except the params a scene's own code reads. Counts and durations have maximums
  (simulation `seconds` an hour, `shallow` a day; street, traffic, economy and pattern counts). A test lists any setting
  with neither a bound nor a reason.
- Loops a setting could make endless are bounded: a deterministic L-system rule counts against the length cap; `leaf`'s
  `shape` is checked like `twig`'s, its size and width are at most 10 m and a maple lobe of no length is refused;
  `conifer`'s `overrides` take only a preset's own values within range; `glacier`'s `erode` needs a positive step and at
  most 10,000 updates; `seracs`' `tier` must be in order; `traffic`, `firespread`, `snowcover`, `drift` and `rime` have
  maximum durations; `ecoscatter` visits at most 2^26 lattice sites; `bake`'s `occlusion` takes 1 to 256 directions and 1
  to 64 elevations; particle bursts, rates and pools are capped; `crag`'s levels of detail are checked.
- `machine`'s `out`, the liquid op's `cache.dir` and the cache op's `dir` are confined: inside the scene's project (links
  followed) and, through MCP, inside the server's root. A liquid's or sand's name must be one plain name (it names its
  cache folder). `createCacheWriter` needs a `root` to stay in and removes only a cache's own files from its folder (never
  the folder, never recursively); caches, tracks and machine.json are written by an exclusive temporary file and a rename,
  never through a link, a pipe or a device. `writeTracks` takes a `root` (default: its folder); `loadTracksIn` reads tracks
  in Node through the safe file layer.
- Tracks from elsewhere: `tracks.json` is checked before its binary is asked for (its `file` must be one plain name), the
  binary is unpacked to no more than the manifest needs (a gzip bomb is refused as it unpacks), tracks.json is capped, and
  `checkTracks` (now also run by `tracksFrom`) checks every entry's frames and box and caps what all entries decode to
  together and how many point sets there are.
- `createTimeline` and `createDirector` refuse a non-finite duration or step and sample within `TIMELINE_LIMITS` (a very
  long run is sampled more coarsely); segments and stages are capped.
- `decodePng` checks a PNG's size against `PNG_LIMITS` (16384 pixels a side, 2^26 in all) before anything is inflated or
  allocated, inflates no more than its rows take (a deflate bomb is refused as it inflates), and refuses a malformed file
  (a chunk past the end, a missing or second header, rows missing, an unknown filter, a pixel past its palette) instead of
  reading past it; it takes a Uint8Array as well as a Buffer. `resizeImage` makes nothing larger than `PNG_LIMITS` and
  refuses image data shorter than its size. `parseProxy` checks the vertices a proxy deletes against `MAKEHUMAN_LIMITS`
  before it makes the mask, so a malformed file cannot make it loop or allocate without bound.
- MakeHuman meshes, skeletons and baked clips are checked before they are allocated or walked: `parseObj` refuses face
  indices outside the vertices and texture coordinates before them (negative ones too) and more vertices, corners or
  groups than `MAKEHUMAN_LIMITS`, and finds groups by name in a map; `renderMesh` and `vertexNormals` check the indices
  they are given and never spread a mesh's indices onto the stack; `fitSkeleton` walks up each bone's ancestors instead of
  recursing, refuses a bone that is its own ancestor, a missing parent, a joint or plane that is not the skeleton's own,
  a joint at a vertex the mesh does not have and more than `MAKEHUMAN_LIMITS.bones` bones; `createRig` needs every bone's
  parent before it. `unpackClip` checks the header against `CLIP_LIMITS` and every bone's keys against the arrays.
- The campfire: `start` is from 0 to `CAMPFIRE_LIMITS.time` and the op runs a whole number of steps; the solver refuses a
  start, time step or `advance`/`runCampfire`/`roastHotdog` span it could not step through, and a step that would not
  move the time on. The fuel is at most 256 pieces (also with `lay()`), each at most 5 m long and 1 m across, of a type
  that is `WOOD_TYPES`' own; a tinder bundle is at most 16 segments.
- `desertplant`'s height, arms, ribs and holes have maximums (`DESERT_LIMITS`, also checked by `buildPlant`).
  `desertscatter`'s density, each of densities (own species only) and the spacing factors have maximums
  (`DESERT_SCATTER_LIMITS`), its area must be four numbers in order and is clipped to the field, and the darts thrown in
  all are capped; a dart looks through the plants themselves when there are fewer of them than grid cells in reach.
- The twig op's cell is at most 2 m a side; the desert sprays are built in a cell of at most 40 cm and `rich` within
  +-8, so their branching does not grow with the cell.
- A second round on the same: a desert plant's height is at least `DESERT_LIMITS.minHeight` (5 cm) and a stem's dome
  closes in at most 32 rings, lod is 0 to 2; `unpackClip` needs each array to be the type `packClip` makes; a proxy has
  at most `MAKEHUMAN_LIMITS.vertices` vertices, each naming base vertices that can be, and `fitProxy`/`proxyWeights`
  check them (and the scale's) against the base mesh; an `.obj` face has at least three corners; `resizeImage` holds the
  image it is given to `PNG_LIMITS` and needs its data as bytes; the twig op's `rich` is -8 to 8 and its `shape`
  overrides plain bounded data, cherry and cedar always step on; `roastHotdog` needs a positive `every` and caps its
  steps and samples; `desertScatter` refuses an area too large to measure and a species of its own out of bounds, caps
  the plants and neighbour checks (and takes `limits` of its own), and checks nothing when nothing is spaced.
- Limits for everything: no node's output may be larger than `GEO_LIMITS` (2^24 points and prims, 2^26 vertices, 2^28
  attribute values) unless its own settings ask for more (`op.limits(settings)`; scatter's count) or the cook sets other
  `limits`; the plant and twig builders stop at `GEO_LIMITS.builder` points as they grow; the campfire, the hot dog, the
  performer and the clip recorder count their steps and frames; and a declared min and max is now enforced on lists of
  numbers and scales too, as on every other numeric setting. Past any of these the error is `over_limit`.
- `createStarSky` bounds its options (`STAR_LIMITS`): `faint` up to magnitude 12 and a faint field of at most 2^20 stars
  (give `faintCount`, or a brighter `faint`, past that), the dome's segments 3 to 256 a side, a finite latitude, sidereal
  time and seed, a positive radius; `noiseVolume` takes a size up to 256 and a period up to 64, checked even once it is
  made; the faint field's sampling loop is counted.
- `fracture`'s inputs and work are bounded: a NaN or an infinity in the points or the seeds is refused (`bad_input`; it
  dropped the mesh without a word), at most 5000 seed points inside a part (`too_big`), the mending's splits, a polygon's
  fan search, one cap's ear clipping (`EAR_WORK`, then the rest of that cap is a fan, still closed and of the same volume)
  and the whole cut (`FRACTURE_WORK`, `over_limit`; the destruction example uses a thirtieth of it) have bounds, where a
  mesh made to be slow ran for minutes or hours or until memory ran out; where thousands of the cut's segments leave one
  point their order is found by a sort. The pieces are held to the node's limits as each is added. Each part's polygons
  are found in one counted pass (as many parts as polygons made 4e10 uncounted looks), and the search for seed points
  stops at the first past the limit, skipping points outside a part's bounds before a ray is cast.
- The liquid op's capacity is held to what the GPU holds before anything is allocated (`liquidCapacity`: one storage
  buffer, 48 bytes a particle and 16 a face; 2.8 million particles on WebGPU's default 128 MiB): a capacity given past it,
  or a grid of more faces than one buffer holds, is refused with `too_big` (16 million particles took 2.7 GB of memory
  before the GPU refused them, 100 million crashed the process), and the automatic capacity is held to it. `createLiquid`
  refuses them as well, and `biggestSets` more than `BIGGEST_SAMPLES` (4 M) samples of the sea's height. What the particles
  and the grid hold together (`liquidValues`: 21 numbers a particle, about 14 a face and 24 a cell) is held to the node's
  values (`over_limit`; `createLiquid`'s `maxValues`), as one buffer within the device's limit is not enough on a device that
  allows large ones (16 M particles and a 250^3 grid are some 9 GB). A mesh to fill is held to the most particles a liquid
  may have as it is filled, in a typed array (a 10 m mesh for a 0.6 m box pushed 375 M numbers into a list first).
- The wind example's `windslices` op bounds what one run may ask for when the graph is built (`WIND_LIMITS`): spinup,
  measure and every at most 3600 s, 100 000 steps, 256 probes and 8 M probe records, the spectra's work, and 16 M cells in
  the grid the slices are resampled onto. A record of fewer than four steps after the spin-up looped without end in its
  shedding spectrum until memory ran out; a record too short for a spectrum now gives a shedding (and a probe's frequency)
  of null. What a run holds in all is worked out from its buffers (`runValues`) and held to the node's values, and each of
  the solver's buffers to what the GPU holds in one (within the counts' bounds a run could still ask for some 7 GB).

## [0.1.1] - 2026-12-13

### Added

- `daedala/nodes/ground`: ground materials for a page's terrain: `untiled` (a texture whose tile never shows, array
  textures too), `flattenImage` (a photo's blotches out), `heightBlend`, antialiased `aaStep`/`aaBand`/`aaSquare`/`toMean`,
  `categoryWeights` and `smoothEdge` (categorical grids without stair-steps), `noiseTexture`/`noise4`, `valueNoise`.
- `daedala/nodes/water`: rivers and lakes: `rippleTexture`, `flowNormal` (ripples carried by the flow, two-phase, no
  pulsing; streaks along the current), `sceneViewZ` (any of three's depth buffers), `screenReflection`, `waterBody`.
- `daedala/nodes/grass`: blades round the camera on the GPU, rooted on the ground, by density and colour functions.
- `daedala/perf`: `createResolution`, dynamic resolution with a frame-time target.
- `daedala/solvers/medium`: a `river` water type (olive green and brown, a metre or so of visibility).
- `glacier`: shallow-ice flow over the bed (thickness, velocity, strain and principal stress), with crevasses where
  the stress passes a threshold, oriented across it, at Nye depth.
- `seracs`: an icefall of irregular blocks from a stepped slab, tilted, broken and capped with snow, with a corridor
  kept clear.
- `rockface`: rock-face meshes from an SDF of bedded strata (thick and thin beds, faults, ledges and roofs) and joints,
  with a mask that turns the relief off.
- `crag` and `daedala/solvers/crag`: jointed, bedded rock blocks near a route up a face, and the water ice that collects
  on them (flows down the fall line, verglas, icicles under roofs), with a fine and a coarse level.
- `snowcover` (and `daedala/solvers/snowpack`): seasons, melt by degree-days plus sunshine, and rain above freezing;
  snow sheds on steep rock and faces.
- `snowbridge`: bridges over tapered crevasses, a `bridged` attribute for a designed crossing, and `endBite` for
  arched, ragged ends.
- `route`: plans on the real crevasses, bergschrund plugs, serac footprints and face ledges; slings on rock edges for
  handlines; `descentCost`, a cost on climbing down steep ground; and the guided climb's moments (a snowbridge, a
  feature framed on the approach, a turn at the top).
- The snow node: relief in the normal, summer suncups and dust, and round glints, the costly parts only near the
  camera.

### Fixed

- `render` checks its arguments and the output folder before it cooks or renders, so bad input fails the same way
  with a GPU or without one.

### Security

A fifth audit found ways around the fourth's file layer; the pattern is closed, not only the instances:

- **One read path.** Every file Daedala reads because a project (or a caller) chose it goes through `confine.js`: where it
  really is, inside its project and an MCP root, opened as a plain file (never a link at the last step, a pipe or a
  device) up to a size cap. A test fails when code in `src/` reads, writes, lists or runs anything outside these checks
  (or `assertRunnable`) without saying why.
- **Graph snapshots** resolve each path once, from the `.daedala` folder they were named from: a path already resolved
  is never checked again as if a project had named it, so `history`, `project show`, `cache --prune --unused` and a
  cook's snapshot no longer reach a file outside an untrusted project through two links (the console's token among
  them). A state path with no `.daedala` in it has no boundary of its own and is refused.
- **`daedala.json` and `package.json`** are read only where they stay in their folder: one that is a link out of its
  project is a broken manifest, and nothing of the file it leads to (its fields, its first bytes in a parse error, a
  hash in the trust fingerprint) comes back; a pipe or a device there is refused at once instead of hanging the CLI, MCP
  or the console.
- **`plugin show`** works from the project the plugin loader uses (through MCP, never one above the root) and treats a
  project's own plugin as the loader does, where it really is: a folder in `plugins/` that is a link elsewhere is not
  hashed or looked at unless that place is trusted (and inside the root); looking at one runs only past
  `assertRunnable`. A `plugins/` folder that leads out of the project lends it nothing.
- **Git plugins.** A lock entry's `subdir` must be a real folder of the checkout in the store, through no link, every
  time it is used; `plugin add` removes a checkout it fetched when the person does not trust it.
- **The console's geometry preview** reads only the project's own cache (a cache folder linked out of an untrusted
  project is refused, links and pipes in it passed over), at most 512 MB a file.
- **Built in** no longer covers a package installed under Daedala's `examples/` or `test/`: it is its own project.

A sixth audit found six more, now closed:

- **Dangling links.** A link whose target is not there yet counts as where it leads, so it can no longer pass for a file
  inside the project: a project's `.daedala/log.jsonl` pointing at a file that did not exist used to have the run log
  create that file (through MCP, and when the console cancelled a job of a project not trusted). The log is added to with
  O_NOFOLLOW, as a plain file only.
- **Through MCP, the project decides only inside the root.** A scene runs only when its project (the folder with its
  `daedala.json` or `package.json`) is inside the server's root: a project above the root neither vouches for it nor has
  its manifest read. A `plugins/<name>` link that leads out of the root is not looked into, and a `.git` file pointing
  out of it is not followed to show a branch.
- **`cache --prune --stale`** reads a project's copy of Daedala only inside the project (or, for a project trusted here,
  where its person linked it), through MCP only inside the root and checked before anything is read, and only its plain
  `.js` files, within fixed limits.
- **Plugin hashing** counts each file against the size limit before reading it (a one-file plugin too) and streams it;
  `plugin show` reports a pinned plugin whose folder is a link without hashing what it leads to.
- **glTF:** at most 262,144 mesh primitives placed (empty ones count, and keep nothing); model files and buffers are read
  as plain files of at most 1 GB.
- **Worktrees** are listed (and opened by the console) only when git made them: the worktree's `.git` file and the
  repository's entry point at each other.

A seventh audit found five more, now closed:

- **Paths are followed the way the operating system follows them.** One name at a time from the left: a link's target
  from the folder really reached, and a `..` after the link before it, never by cutting the text (`sym/..` is the parent
  of where `sym` leads). A path that used to pass a check on its text while the system took it elsewhere (a plugin
  command's `--out` through MCP, `daedala test` on `link/../..`) is now checked where it really goes.
- **Commands use what was checked.** Through MCP, every path a call names is replaced by where it really is before the
  command runs; `daedala test`, `graph`, `cook`, `inspect`, `render` and `params` use the scene or folder as resolved and
  checked, and list only that folder; render and page shots write to the folder as resolved.
- **Through MCP, a file not there yet** under a link to a project outside the root belongs to that project: refused,
  and nothing of that project read. Every candidate for the project that decides is resolved the same way.
- **glTF:** at most 256 buffers; each buffer file read once; the model, its buffer files and its data: URIs share one
  budget of 1 GB, counted before each is read.
- **`cache --prune --stale`:** a project's copy of Daedala's `src` (and the folder holding it) is confined to the project
  as the copy is, and must be a folder.

## [0.1.0] - 2026-12-13

The first public release.

### Scenes, graphs and the command line

- Scenes are graphs written in TypeScript or JavaScript: `graph('name', g => { ... })`, one node per op call, checked as
  it is built (unknown ops and settings, wrong types and ranges fail with a typed error that names the node, the op and
  a hint).
- Commands: `find`, `describe`, `graph`, `cook`, `inspect`, `render`, `test`, `doctor`, `init`, `demo`, `catalog`,
  `guide`, `skill`, `mcp`, `console`, `plugin`, and for projects `project`, `bake`, `log`, `cache`, `history`,
  `outputs`, `params`, `profile`, `view`, `build-page`. Every command takes `--json` and prints one JSON object.
- A content-addressed cache: each node's result is stored under a hash of its op, settings, inputs and Daedala's own
  code, so a change re-cooks only what depends on it. The cache keeps an index, prunes what an older engine made, and
  stays under a cap (5 GB by default; `DAEDALA_CACHE_MAX` or `cache.maxSize` in `daedala.json`), least recently used
  first.
- Checks inside the graph (`assert`), run by `daedala test`; understood failures are marked `known` with a reason.
- Params (`g.param`), set from the command line, a params file or the console.
- Projects: a `daedala.json` manifest (schema in `schema/daedala.schema.json`) with scenes, bakes, outputs, params, a
  page and a thumbnail; a registry of your projects; a run log, graph snapshots and output provenance in `.daedala/`.

### Ops

95 ops, each with a JSON schema that `daedala describe --json` prints:

- **source:** grid, box, sphere, line, points, heightfield
- **make:** load (glTF), creature, stone, icicles
- **modify:** transform, noise, normal, merge, blast, smooth, subdivide, resample, extrude, fracture, reduce, remesh,
  bevel, boolean (through Manifold), uv
- **place:** scatter, copytopoints, sweep, settle, ecoscatter
- **build and city:** facade, weather; streets, network, blocks, parcels, buildings, roofs, skeleton, inset,
  centrality, traffic, economy
- **grow:** colonize, conifer, treeskeleton, needles, fuel, lsystem, leaf, twig, blades, moss, coral, polyps,
  shortestpath
- **fields:** sample, fieldnoise, occlusion, pattern, erode, medium, sdf, streambed, streampower, uplift, climate,
  hydrology
- **simulate:** fill and mpm (granular and fluid particles), shallow (shallow water), smoke, combustion, rigid (Rapier),
  cables, particles, cloth, ocean, caustics, strands, boids, firespread, lightning, succession, liquid (3D FLIP/APIC)
- **code:** wrangle, fieldwrangle, generate, kernel (three.js TSL on the GPU)
- **check:** assert
- **export and bake:** export (binary glTF), cache (streamed frames), bake (texture layers), vat (vertex animation
  textures), impostor (octahedral impostors)

### GPU solvers and page modules

- Solvers written in three.js TSL that run headless in Node through Dawn (the `webgpu` package) and live in browser
  pages from the same module: 41 under `daedala/solvers/*`, 12 drawing nodes under `daedala/nodes/*`, and page modules
  for collision, walking, picking, sound, cached playback and cities.
- Physics checks in `test/physics/` against known answers (dam breaks, normal depth, vortex shedding, buoyancy, fire
  spread against BehavePlus, and more), run by `npm test`.

### For agents

- An MCP server (`daedala mcp`) with three tools: `daedala_find`, `daedala_describe` and `daedala_run`.
- An agent skill (`daedala skill`), the guide (`daedala guide`) and the catalog (`daedala catalog`).
- TypeScript types for every op's settings, generated from the schemas (`types/ops.d.ts`).

### Console

- `daedala console`: a web app for your projects on this machine (127.0.0.1 by default): projects, scenes as graphs
  with an inspector and a 3D view, bakes, outputs, params, activity, checks, cache, profiling, plugins, the doctor, the
  catalog and the guide. Sign-in by pairing code or a one-time link; server mode behind HTTPS with `--listen` and
  `--public-url`.

### Plugins

- Plugins add ops, solvers, nodes, commands, presets and checks. A project's own `plugins/` folder loads with it when
  the project is trusted; plugins from GitHub, npm or a path are pinned, hashed, reviewed and trusted explicitly. `daedala plugin new` makes
  one; `examples/plugins/contours` is a complete example.

### Security

Hardened before the first release, after an outside audit (SECURITY.md describes the model):

- **Project trust.** A project's scenes, its own plugins and its manifest's commands run only in a project you trust on
  this machine. `daedala init` and `daedala project add` trust what they make or add; projects found by
  `project discover`, or cloned from elsewhere, run nothing (not even through `find`, `describe` or `doctor`) until
  `daedala project trust <dir>` (which shows what will run) or the console's dialog. A change to what a project runs
  asks for trust again.
- **MCP.** An allowlist of actions, every path inside the server's root (`daedala mcp --root <dir>`), and no way to
  trust a plugin or a project, start the console or make a project through it.
- **Plugins.** Links out of a pinned plugin's files, an entry or a page module outside its folder, and imports from its
  unhashed folders are refused; `plugin install` checks each lockfile entry before fetching; looking at a one-file
  plugin before trust reads only that file.
- **One command-line parser** for the CLI, plugins and the console: the command is the first word.
- **The console.** A session is a cookie and a key only the console's pages hold (other servers on `localhost` receive
  the cookie); the token is never in a URL or on a command line (`console url` prints one-time links with the code in
  the fragment); stricter Host and Origin checks; proxy headers believed only from a local proxy; no lockout of the
  console's own machine.
- **Project pages.** Opening a page never builds it (the console's View builds first); a one-time ticket per page;
  only trusted projects' pages; no framing, no project index on the page origin; files checked on real paths.
- **Shell commands** get the values Daedala adds as arguments or environment variables, never as shell text.
- **Parsers.** Bounds on `.dgeo` cache files, streamed caches, gzip sizes and glTF accessors; glTF buffers only from
  the model's folder; globs that never backtrack; a manifest's params file inside the project; safe graph names; no
  prototype lookups in expressions; private, randomly named temporary files; `~/.daedala` private (0700, files 0600).

A second audit of the fixed tree closed what was left: a project without a `daedala.json` needs trust like any other; a
worktree inherits trust only when git made it; built in means Daedala's `examples/` and `test/`; a pinned plugin imports
nothing outside its hashed files and may not be (or sit in) a link; reviewing an npm plugin leaves the project untouched;
MCP no longer adds or installs plugins, and keeps `project show`, `project list` and its working folder inside its root;
`render --frame` is a number; the page thumbnail needs a trusted project; a glTF file's node tree is checked for cycles
and size; the page ticket travels in the link's fragment and the page cookie is SameSite=Strict; behind a proxy the
client is the last `X-Forwarded-For` address and nothing sent through it locks out the console's machine; a known scheme
must match the Origin's; and a console run as a service no longer writes a pairing code to its log.

A third audit led to one check for everything that runs: before a scene, a project's own plugin, a bake, a page build or
a page shot runs, Daedala looks at where it really is (links followed) and requires a trusted project there. A file in
no project runs only from the command line with `--allow-loose`; through MCP nothing outside the server's root runs and
a project above the root lends it no plugins; pinned plugins load nothing from the folders their hash skips; a `.git`
that is a link is no checkout; the console checks every project a command names; a link from another site to `/open/`
builds and opens nothing until its button is pressed; glTF custom attributes count against the budget; outputs.json
names outside the project are never looked at; and render replaces a link at its file's name instead of writing
through it.

A fourth audit led to one safe file layer for what Daedala reads and writes on a project's behalf: the params file, the
plugin lockfile and everything in `.daedala` (cache, index, log, snapshots, outputs) are used only where they really are
inside the project (a trusted project may link its `.daedala` to another disk) and, through MCP, inside the server's
root, so a project's links cannot reach another file (no params file read through a link, no cache pruned or log read
elsewhere); through MCP a plugin named by a path or found in a `node_modules` folder outside the root is not looked at;
`plugin show` never looks inside a pinned plugin whose folder is a link. A project nested in another, and a package under
`node_modules`, is its own trust root. glTF accessors are bounded by the bytes behind them (one with no data by a small
cap), indices must name the primitive's points, and a model keeps its triangles in typed arrays (at most 16.7 million).

**Upgrading from a pre-release build:** projects already in your registry are recorded as trusted the first time this
version runs; browsers sign in once more (old sessions have no key, and `/login?token=` links no longer work).

### Platforms

- Tested on macOS on Apple Silicon. Linux and Windows run the CPU parts; the GPU solvers need a WebGPU adapter through
  Dawn and are untested there. `daedala doctor` explains what is missing and what to do.

[Unreleased]: https://github.com/metavert-io/daedala/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/metavert-io/daedala/releases/tag/v0.1.2
[0.1.1]: https://github.com/metavert-io/daedala/releases/tag/v0.1.1
[0.1.0]: https://github.com/metavert-io/daedala/releases/tag/v0.1.0
