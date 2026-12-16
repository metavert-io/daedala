# Daedala: Nature, fire, weather, corals, creatures and the alpine

What is in here: corals, pattern, creatures, boids, moss, conifers, leaves, blades, desert plants, fire (wildland, campfire, town), lightning, succession, snow, cornices, rime, icicles, glaciers, rock faces, crag, routes, ropes, terrain. Read SKILL.md first; `daedala describe <op>` and `daedala catalog <name>` give the
settings and functions in full.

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
- **Moss:** `moss` models one clump (form 'clump', about 5 cm across, foot at y = 0, seen from the front) or a patch over
  0..width in x and z (form 'patch', with its dark floor: bake it with `bake` mode 'tile', view 'top'). Kinds haircap
  (`capsules`, `dry` [lo, hi], `tall`), cushion (`domes`), feather (`rise`, `length`). Points carry Cd (linear: write
  images with srgb), shade (0 deep .. 1 open) and part. For a strip of tuft cards, give each clump a prim attribute cell
  and bake an atlas from the front; for a tile, multiply Cd by the bake's occlusion.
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
- **Icicles:** `icicles` grows one from each drip point (on the underside of the edge, with a `rate` attribute): length
  `length * cold * x e^(1 - x)`, x = rate / `peak` (none dry, longest at the peak, short where water runs too fast);
  closed rippled spikes with `along` (0 top, 1 tip) and `root`, so a page can grow them with the season by scaling each
  vertex toward its root. `icicleLength(rate, {...})` gives the rule.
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
  Someone blowing on it: `blow: [[t0, t1, at, speed, mouth]]`; with the mouth (say, the lips' bone from the blower's baked
  motion) each span is a breath whose jet strikes the fuel and spreads over it; the fire's course is the breaths' average,
  so the gates a camper waits on hold, and each breath's quick response is recorded for the page: `dTb` (K, the char's
  heating at the out-breath's height, per segment) and `series().blow`/`blowDir` (the jet at the fire, for the flames' lean).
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
