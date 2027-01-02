# Changelog

All notable changes to Daedala are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [semantic versioning](https://semver.org/) with the 0.x rule: until 1.0, a minor version (0.2.0)
may change the stable interface described in the README, and a patch version (0.1.1) does not.

## [Unreleased]

### Added

- `daedala/solvers/crackle`: the net of cracks in a glaze that shrinks more than its pot (crazing, raku), or in a varnish, paint or clay skin
  as it dries, plain JavaScript for a page or a bake. Cracks begin at weak spots, run where the energy pays for them (Beuth 1992; Xia and
  Hutchinson 2000), meet older ones at right angles and halve the gaps as it cools, on a flat piece or a turned one. `coolWall` gives the
  cooling, `crackleField` the distances for a texture. The same settings give the same bits in every browser.
- `daedala/solvers/weldedsteel`: pattern-welded (damascus) steel for a page's own WebGPU shader, or in plain JavaScript. Bars are stacked,
  folded, cut, drawn out, twisted, welded side by side and forged to a shape, and every point is followed back through all of it to its
  layer, each small piece of iron keeping its volume. Grind anywhere, and what lies there shows: stripes at a twisted bar's skin, nested
  curves in its middle.
- `daedala/solvers/softlight`: path-traced light smoothed as it comes in, for a page that traces a scene live in raw WebGPU. One bounced path for every
  four pixels each frame is gathered over the frames, followed as the camera and moving parts go, and spread over its own surface, never over an edge;
  at rest the picture goes on getting finer.
- `daedala/solvers/marbling`: colour floating on a bath, as in Turkish ebru and marbled paper, for a page's own WebGPU shader. Drops push each
  other about as a crowded film does in a closed tray, a needle and a comb draw them out, and paper lifts them off. Every point is followed
  back to the drop it came from, so edges stay sharp however long the piece is worked.

### Fixed

- `daedala/solvers/mpm-solid` has full gravity however short its substep. What gravity adds to a stiff solid in 0.3 us was
  rounded away on the grid, and so was the way a slow solid or ball goes in one; a resting block's push on what holds it was
  rounded too. A concrete block at rest filled without jitter gained 2 % of g over 2 ms, and a floor read 110 % of its weight.
  Each of these roundings now has an offset, a hash of the particle (or node, or collider) and the substep, so on average
  nothing is lost, and a block that nothing pushes keeps its momentum to a few parts in ten thousand. The same run still gives
  the same bits, but not those of 0.1.6: a break comes out a little different, as with another seed.

## [0.1.6] - 2026-12-30

**Upgrading from 0.1.5:** nearly all of this release is new modules and new settings, off until a page or a scene asks
for them. Four things change without asking:

- A wave gauge of the shallow op that stands beside a dry cell reads the water between wet cells. It could take the
  ground's height for water, so such a gauge's numbers change.
- Rain on cloth (`rain`, in the `cloth` op or `createCloth`): where several edges run downhill from one point they no
  longer take more water than it holds, and a wet cloth goes on draining after the rain. A rained-on awning comes out a
  little different.
- `daedala/solvers/liquid-surface` keeps only the channels its passes use: about half the memory at 1080p, for the same
  picture.
- A stored cache's player shows the frame asked for last. A slower request from before could replace it.

Cache keys change (Daedala's code is part of every key), so each scene cooks once more, and
`daedala cache --prune --stale` removes what 0.1.5 made.

### Added

- `daedala/solvers/lattice`: panels of thin wooden strips with small slips set in the openings (kumiko, and pierced screens like it), traced by rays in
  a shader of your own, so that a lamp inside throws the pattern on the walls with edges as sharp as the lamp is small. Six patterns; twenty panels
  hinged edge to edge that fold from flat into an icosahedron without running into each other; cubes, stars, folding screens, drums and vases.
- Glass, traced live in a page: `daedala/solvers/turned` (turned shapes as a field), `daedala/nodes/glass` (the tracer: walls,
  coats, canes, a white layer, metal flakes, a casing over a clear foot, seeds, a pipe's end, the sag of soft glass), `daedala/solvers/glassoptics` (colour and glow from measured
  spectra, cooling, viscosity) and `daedala/solvers/glasscaustics` (the coloured light a glass throws, turning with it). White
  canes are lit from both sides and from within, so they shine with the glow of a hot wall round them and a pattern melts into it.
  How bright they are, what gets past them and how they glow follow light paths counted one by one, for canes whole, cut by the skin, or
  wound so close that they are one layer, and a cane may turn clear in the heat (`canes.keeps`).
  `viewFactors` tells how much light a hot piece throws on what it stands on, and the other way round.
- `daedala/solvers/glasslight`: how bright it is inside hot glass, in its wall, where its own light runs to and fro between the skins, and in
  its hollow. That is what mostly lights white canes in glass that glows (the node's `inside`, and part of its `light`). Plain JavaScript, about a millisecond a piece.
- Glass while it is made: `daedala/solvers/hotglass` (hot glass on a turning pipe as the liquid it is: gathered, rolled, twisted, blown, broken off,
  opened and spun out, its stiffness following its heat over eight powers of ten; every point keeps its own place in the piece, so colour laid
  on it stays sharp however far it is drawn out) and `daedala/solvers/piecefield` (such a piece as textures made afresh every frame).
  `daedala/nodes/glass` draws it (`fit()` after each change), with canes that begin and stop (`ends`), blur for what turns while the shutter is open
  (`U.sweep`), its depth for solid things that stand on it (`deep`) and the pipe it hangs from (`core.meets`). Chips and lumps stand out of its
  skin (`raised`), each a solid piece of coloured glass where a coat says how deep it goes (`under`); what laps the pipe may sit aside of it and tipped (`askew`). Weak
  images of the glass in its own skin, the hot rim of an open bowl as a line thinner than a hair, can be left out (`U.itself`) or be as soft as handmade skin has them (`U.vague`). Bubbles
  may be few, drawn out and bright by where they lie (`seeds.share`, `drawn`, `shine`), and a solid that stands in the glass may have a soft edge (`core.stands`),
  as may the image of one outside it (`core.edged`). Metal lies in it as single flakes, as a crowd of plates wherever a map says (`flecks.within`), or as leaf that tears into islands as the glass under it is drawn out (`flecks.torn`); `glasscaustics` takes the shadow of the last two into the light on the ground. Light that is still in the wall when the bounces run out goes on through glass like what it has crossed so far (`U.leaves`): so in a heavy piece of hot
  glass six bounces come up to a third nearer to what forty show than if that light were let out at once, and what is hot keeps its own light in a dark room.
- `daedala/perf/shaderlets`: a page's big shaders on every browser. Safari refuses a shader whose variables take more than 8,192 bytes, and what wears it is not there; Chrome does not mind. `shaderLets(renderer)`
  writes what a shader sets once as a value instead of a variable (three.js makes a variable of every step of a node graph): a glass bowl with coats, canes and chips went from 25,000 bytes to 5,800, and compiles in three quarters of the time.
- `daedala/perf`: `createResolution`'s `reset(scale, most)` starts anew at a scale, for another view, and no step up goes past `most` until the next reset.
- `daedala/solvers/lightbake`: light for a still set, path-traced on the GPU beforehand, each source kept apart so a page can dim or
  flicker it on its own; a panel's beam can be narrowed (`focus`), as a grid over a lamp does. Jobs are kept to about 10 ms and leave room for whatever else the GPU is drawing.
- Two example plugins. `examples/plugins/rainworks` is a rain-driven instrument stepped at 120 Hz: weirs, a waterwheel, tipping scoops, hammers and bells, with every
  kilogram of water accounted for, and a search for the counterweights that give a rhythm. `examples/plugins/festival` directs a show from a piece of music: its beats and
  returning passages, lights, screens, a laser's scan, a rig that moves within its speed limits, and a camera lifted over what stands in the way.
- Glass that breaks as it is measured to, plain JavaScript for a bake or a page. `daedala/solvers/glass-cracks`:
  `annealedFracture` grows a struck pane's crack network in time (the Hertzian cone, radial cracks by the measured law, branching,
  concentric arcs; crack fronts capped at soda-lime's terminal 1,510 m/s) and gives its faces as shards; `temperedFracture`
  dices tempered glass at the size its stored stress gives; `en12150Count` and `z97Largest` count fragments as the standards do.
  `glass-shards` flies the pieces with the ball's momentum, `glass-rigid` as Rapier bodies that hit one another, `glass-laminate`
  holds both cracked plies on a PVB sheet that stretches, holds or tears, and `glass-bottle` bursts a bottle of water at its
  hoop stress. Each has a job form that spreads its work over frames.
- `daedala/nodes/broken-glass`: those pieces in a page, thousands in one draw: edges green by the light's path, fracture faces with
  rib marks and hackle, cracks drawn as far as the front has run, a laminate's whitened interlayer, a pane's prints and dust.
- `daedala/solvers/mpm-solid`: solids that crack, on WebGPU compute. MLS-MPM with phase-field damage that takes the material's
  measured fracture energy, wood with a grain of its own, plastic clay and ice, crushing and rate effects for concrete.
  It is for the milliseconds of a break: the rigid bodies after it have full gravity, but here a solid at rest filled without
  jitter hardly starts to fall. `mpm-solid-materials` has concrete, porcelain, ice, wet clay, granite, white oak and white
  pine, each constant with its source. `mpm-fragments` cuts what is left into pieces with a mesh, mass, velocity and spin for a rigid hand-off, and
  `daedala/nodes/fragments` draws them with the inside of their material on the broken faces.
- `daedala/solvers/bonds`: pieces held by bonds that carry stress and break in tension, compression or shear once their fracture energy is
  spent; steel bonds yield, and slip bonds let a bar pull out of concrete. `brickWall` and `rcBeam` build a brick wall and a
  reinforced beam. The rigid world runs them with `addBonds(specs)`.
- `daedala/solvers/rigid`, for pages and bakes: `addBonds`, `addSphere` (a projectile), `body(k)`, a piece's own `friction`,
  `restitution` and `groups`, `maxSpeed` (Rapier holds a body under 400 of the world's `size` a second, 20 m/s for 5 cm pieces;
  given, none is held below it) and `contactHz`. A world that uses none of them moves exactly as before.
- `daedala/solvers/shell`: thin metal that dents, folds, crumples and tears: membranes and hinges that yield and harden, plates
  that press and report their load, balls, folds that pile up. `SHELL_MATERIALS`, `shellCan`, `shellSheet`, `recordShell`.
- Sheets that tear: `createCloth({ ..., tear })` and the `cloth` op's `tear` setting take `'paper'`, `'cardboard'`, `'fabric'` or a
  material's own strength, strain at break and tear energy; the sheet parts where it is strained most, a weave along its
  threads. The op's output then has more points than its input, and `detail.cloth.torn` and `.cuts` count them. Paper and
  board need less force to tear here than measured (a third and a fifth of it in a trouser test). A cloth without `tear`
  moves exactly as before.
- `daedala/nodes/wear`: chipped paint, worn edges, grime, dust, smudges and scuffs in a material's own shader, with no texture,
  pass or attribute, from the curvature of its normals and a seed.
- `daedala/sound/fracture`: `fractureSound` makes a break's sound from a solver's event (material, energy, mass, size, count) for glass,
  wood, ceramic, ice, concrete, brick and sheet metal; `createFractureBank` reuses them.
- `daedala/solvers/smoke`: `inject({ at, radius, mass, temperature, velocity, t })` puts a burst in at a point, now or at a time,
  and `reset()` returns the fields and the clock to their start, so a page can replay a run.
- `daedala/solvers/liquid-surface`: `floor` and `edge` draw water spilled on a floor as a flat puddle with a smooth outline, and
  `refractionDepth` caps the water the refraction counts. Its passes keep only the channels they use, about
  half the memory at 1080p, for every page that draws water this way.
- Water you can look at closely: a sea, a surf zone and a breaking wave, as page modules and as settings of the solvers. All of it is off until asked for, and a project that sets none of it
  gets the results it had. How to put them together is in the skill (fluids-water.md, "A sea and a breaking wave in a page").
  - `daedala/nodes/sea`: how an ocean's surface looks from the physics of each part: what it mirrors, by the slopes one sees at that look (`lobe`), the sun's glitter down to single glints,
    the water's own colour from its measured optics, light through a thin crest, the surface from below. Waves too small for a pixel go into the shading (`chopSlope`, `slopeAccount`),
    so a sea is as bright far off as near. The mirrored sky is within 6 % (rms) of a count over the slopes at looks of 1 to 30 degrees; one read about the drawn facet was up to three times too bright.
  - `daedala/nodes/sdfwater`: water that folds over itself, a lip, a tube, drawn by marching rays through a distance field: the way through the water, what stands behind and under it, bubbles, foam,
    two recorded frames carried along their velocity for slow motion, a join to the page's own sea without a step (`host`), a camera in the water (`below`), something that lies on it (`press`).
    A page calls `shaderLets` for it, or Safari does not draw it: its largest shaders go from 31,052 bytes of variables to 4,092, of the 8,192 allowed.
  - `daedala/nodes/foam`: lace that the flow carries and tears, with holes of the sizes measured on surf foam (`FRESH_HOLES`; the smallest are chosen); thick foam as a sheet with a height and a slope (`foamSheet`).
    `daedala/nodes/spray`: drops and mist with a sphere's drag in the wind, drawn as the light they scatter. `daedala/nodes/palms`: coconut palms from a seed, moving in the wind.
  - The shallow op's `dispersion` (Madsen and Sørensen): a swell keeps its speed and shape in deeper water and breaks at 0.71 of the depth on a 1:30 slope, where without it it broke at 0.32, and its bores run at the
    jump relation's speed (within 2 %). Without a `sea` it is measured from the starting water's own level, or from `dispersion.level`. `limiter: 'mc'` keeps a swell's height on its way in (within 1.5 % of Green's law, 5 % short without); `surf.scale` takes the surf zone
    from a beach to a reef. A run's history can be saved with its water (`readHistory`, `setHistory`).
  - `daedala/solvers/liquid-surf`: a 3D liquid set into the shallow run where the wave breaks (`coupleSurf`), the air under the lip measured (the liquid op's `sea.overturn`), and closed air that
    pushes back as it is squeezed (`trappedAir`, the op's `air`; tested against two air springs in a closed tank). `coupleOcean` takes the `shape` of its band.
  - `daedala/cache/barrel`: such a wave's water stored frame by frame, distance, velocity, air and the bubbles' size, 672 bytes for a brick of 512 cells, and read back in a page or a bake.
  - `daedala/solvers/run-state`: a long solve saved between two steps and gone on with; the liquid, its coupling, its trapped air and particles say what they hold besides their buffers.
  - `daedala/solvers/windwaves`: `slopes: 'measured-tail'`, short waves as steep as measured (Elfouhaily et al. 1997) with the sea's height kept, and `confused`, waves that run every way, as off a rocky shore.
    `daedala/solvers/windlift`: that sea's height, rate and slope on the CPU, within 0.02 mm (rms) of the textures.
  - `daedala/solvers/surfboard` and `daedala/solvers/surfline`: a board that planes on any wave by Savitsky's equations, its trim within 0.05 % of a published table; floats, paddles, dives and throws its spray; and a line
    planned through take-off, pocket and tube. Boards and rides only, no figure. Known: on a face as steep as 45 degrees and 3 m wide the take-off still jerks, and a ride may come to the tube late (their tests say how much).
  - Smaller: `daedala/nodes/human` draws wet skin and hair, neoprene, lycra and boardshorts; `character/hand` has a loose and a flat open hand; `character/ik` takes `least` where a limb cannot reach
    inside its limits; `character/hair`'s atlas gathers and curls hairs; `caustics` can be moved with a camera; the bubbles' law of rise is exported; `DAEDALA_GPU_LIMITS` lets the headless GPU hold a liquid of over 2.8 million particles.

### Fixed

- The shallow op's gauges: beside a dry cell a reading at the water's edge is taken between cells that are wet (or dry) as the gauge's own is. It took the ground's height for water. Such a gauge's numbers change.
- The surf zone's passes did not compile at cells coarser than 0.44 m.
- Rain on cloth: where several edges run downhill from one point they no longer take more water than it holds, and a wet cloth goes on draining when the rain has stopped. The `cloth` op is version 3.
- The cache player (`createCachePlayer` in `daedala/cache`): the frame asked for last is the one on display. A slower, earlier request could finish after it and replace it ([#33](https://github.com/metavert-io/daedala/issues/33)).

## [0.1.5] - 2026-12-21

**Upgrading from 0.1.4:** what changes without asking is how things collide. Colliders now match their drawings at every
edition, not only at edition 3: the collider fixes under Changed are bug fixes, so they apply to every project whatever
its `"edition"`, and a machine whose run is chaotic (a chain reaction, a part balanced on an edge) can come out
differently when it upgrades. Measured on a 26-stage chain-reaction machine (32 checks): a jug struck by flying shards
teetered on its cradle for 2.9 s before it poured, so the pour came 2.6 s later (15.49 s against 12.89 s) and every
later stage 2.61 to 2.66 s later with it, each still inside its window (all 32 checks pass on 0.1.4 and now). After
upgrading, look at such a machine's stage times. A machine's breakable body now keeps its set mass and its gravity scale
through its breaks (see Changed). Edition 3's new defaults (`scale` 100, `air`, `checks` and the rigid op's
`strictColliders`) apply only to a project that sets `"edition": 3`: `daedala init` now writes 3, and
`daedala project edition --set 3 --dry-run` lists what moving would change. With `strictColliders` a rigid piece the
collider builder refuses fails the cook; at editions 1 and 2 it collides as Rapier's own hull of it, as before, and
`detail.rigid.colliderFallback` lists it (a survey of dense Voronoi fractures at edition 1, 69,000 pieces, found none).
The surf solvers are new settings that change nothing unless a scene sets them: the shallow op's `surf`, `sea.swell`,
`gauges` and `sand`, the rigid op's water `forces: 'hull'`, its third input with `water.shallow`, ocean's `cutoff` and
the `windwaves` op. A project keeps its old results until it moves the Daedala version it pins; cache keys change
(Daedala's code is part of every key), so each scene cooks once more, and `daedala cache --prune --stale` removes what
0.1.4 made.

### Added

Collisions and rigid bodies (the machine and the rigid op):

- `daedala/solvers/colliders`: one collider builder for every convex piece the machine and the rigid op hand Rapier.
  A face of more than 4 corners is cut until none is (Rapier's contact takes 4 corners of a face: a cube resting on a
  6- to 24-sided post sank 19-41 % of its size into it; cut, 0.06-0.10 %), a piece longer than 100 times its thickness
  is cut across (contacts were exact to 200, wrong from 300-500), a prism that is not convex is cut into its convex
  pieces, and each piece goes to Rapier as its own faces, checked outward and closed, Rapier's volume of it checked
  (Rapier's own hull of a slender box lost a third of its volume, or all of it). Every cut's pieces must hold the volume
  cut, to within a layer 2 um thick over them, the builder's own corner tolerance (`keepsVolume`): a 4-corner cut that
  does not is refused and counted (`refused`), a cut across a length that does not is an error. A slice round a face's
  middle that would span 180 degrees is two: corners crowded to one side of a face lost volume from 391 of 20,000 random
  prisms, up to 32 %. Slivers less than 2 um high lying in a face (three corners in a row) join it, so a float32 hull
  closes. A machine's hull the builder refuses fails the run, naming the body and shape (only a hull flatter than it
  takes goes to Rapier's own hull). What cutting makes counts against the ops' limits, once for each shape (a piece
  broken off is made from its parts again, nothing counted twice): a machine's hull parts against
  `MACHINE_LIMITS.colliders` and its memory, the work on `WORK_LIMITS.machineShapes` and, for the rigid op, the new
  `WORK_LIMITS.rigidShapes`. What a machine refuses as it runs (a rule naming a body it does not have) is its own error,
  not a crash.
- `daedala check colliders <scene> [node...] [--json]`: a cube dropped on every face of a machine's fixed colliders as
  its run makes them (its scale, prediction distance and `faceCut`), at its own settings and a coarser step (how deep,
  held off the drawn surface at rest; down a drawn bore too, sensors left out), its colliders against what it draws (the
  surface of their union, faces they share facing the same way on it; a body's own shapes when it does not collide as
  drawn, a primitive exact only at the drawn one's size and place, turned the same way as far as its symmetry shows),
  bodies that start inside each other; the settings it ran with in its result, `--prediction` to run at another
  prediction distance, `--places` (1 to 5) for drops towards a face's corners.
- `machine` `surroundings`: the room a machine stands in, given once as draw pieces; it collides as drawn at every
  edition and machine.json gives it to the page once (`surroundings`; the body of its colliders, `__surroundings`, gives
  no draw). `detail.machine.fell`: a part that falls past every fixed body, or is still falling at the end, with when,
  read from its recorded motion: it falls where nothing holds it, its vertical acceleration within a quarter of g of
  free fall (times its gravity scale, with its own drag when the air is on) for 50 ms or more (chosen); a joint, rope,
  motor, slider's friction, kinematic body or ramp that holds it shows in its motion, and one too weak to (friction
  holding a tenth of a weight) does not.
- Bodies held up only by contacts Rapier predicted ahead (at rest, a gap to everything they rest on: the least of what
  its contacts read and a contact query's now, as a contact's distance is the one it was found at while Rapier keeps
  it, and a cube that had settled onto a box from 0.5 mm read 0.52 mm off it): listed in
  `detail.machine.hovering` and `detail.rigid.hovering` with the gap and the run's `prediction`, and shown by
  `daedala check colliders`, which also drops a cube down every hole of a fixed body's drawn extrusion: a 2.55 mm cube was
  held 7.4 mm into a 4.85 mm bore at a prediction of 20 mm (the rigid op's for metre-sized pieces), and fell at 0.2 mm.
- The rigid op's and `createRigidWorld`'s `faceCut` (off): a rigid piece's faces of more than 4 corners cut so none is.
- The rigid op's `strictColliders` (edition 3: true): a piece the collider builder refuses fails the cook; left out, it
  collides as Rapier's own hull of it and `detail.rigid.colliderFallback` lists it (`{ count, pieces, why }`).
- Options for the rigid op's and the machine's Rapier worlds, each off unless a node (or, from edition 3, its project's
  edition: `scale` 100, `air` and `checks`) asks for it, so a scene that gives none cooks as
  it did and keeps its cache key:
  - `scale`: Rapier's units a metre. Its contacts between hulls under about 0.02 of its units across go wrong: a 1 cm
    cube dropped on a 2 cm hull block fell through it in 7 of 20 placements at 1 unit a metre, none at 3 or more.
    Positions, speeds, forces and masses read the same at any scale.
  - `predictionDistance` (m): how far apart two shapes may be and still get a contact. Rapier's own is 0.02 of the length
    unit (20 mm in a world sized in metres), and something narrow between two walls closer than that hovered on contacts
    it never reached; under 0.3 mm a thin piece went through a thin wall face first, and at 0.5 mm a 1 m block dropped at
    6.3 m/s at 240 steps a second sank 23 mm into the ground in a step (0.07 mm at Rapier's own 21 mm). Left to Rapier at every edition.
  - `positionPass`: after each step, every body lying in another (or in a closed convex part of the static colliders) is
    moved back out (but for pairs the world's contacts leave out, the machine's `joined`), positions only but for, with
    `stopInto`, its speed into a fixed body it is pushed out of
    (`daedala/solvers/position-pass`: Gauss-Seidel position correction with shock
    propagation, Guendelman, Bridson and Fedkiw 2003; a corner deeper than `deepDepth`, 0.5 mm, comes back at once). Balls,
    capsules, cylinders and cones are parts too. In the worlds a body moved out of something fixed also loses its speed
    into it (`stopInto`) and one resting within 1 mm of something fixed stands on it (`groundMargin`): without them a
    pane's shards on a floor, one pressed down by a neighbour crossing it edge to edge, sank 30 mm.
  - `fresh`: a pair's contacts are found again once they move 1e-3 of Rapier's units, not kept while they move under 5 %
    of the length unit.
  - `keepMotion`: single precision's rounding of each substep's move no longer adds up (`daedala/solvers/rigid-motion`);
    the rigid op's `origin: 'pieces'` keeps Rapier's world about the pieces.
  - `air`: quadratic drag from each body's shadow along its motion (`daedala/solvers/air-drag`: rho 1.204 kg/m^3, cd 0.47
    for a ball and 1.05 for any other body, Hoerner 1965).
  - `checks`: the run checks itself (`daedala/solvers/bake-checks`): its steps never make energy (a body's height energy
    m g h times its gravity scale), momentum is conserved in every group of bodies that touch only each other (along the
    axes none of them is locked on), masses and inertias are ones a body can have and its shape and density give, and no
    frame loses motion to rounding. Reported in `detail.rigid.options` / `detail.machine.options` and
    as one of the scene's checks.

Water, the surf and the sea:

- Surf solvers ported from Swash (https://github.com/Zicore/swash, MIT, Copyright (c) 2026 Zicore; each ported file names
  what it took in its `Origin:` header, the licence is in THIRD_PARTY_NOTICES.md), all of it off unless asked for, so a
  scene that gives none cooks as it did and keeps its cache key:
  - The shallow op's `surf` (`daedala/solvers/surf`): where the water breaks (the surface rising fast for the local wave
    speed and steep), the bores' fronts with a roller each, carried at the speed the shallow-water jump relation gives from
    the water behind and the depth ahead, and the foam, bubbles and stirred sand they make: foam filled under a roller in
    50 ms and shed into the current behind it, made where water breaks and at the advancing wet edge, gathering where the
    flow converges, thick foam collapsing in a second or two and its lace lasting, sooner on sand. Layers `surfFoam`,
    `bubbles`, `stirredSand`, `breaking`, `roller`, `rollerSpeed`; `detail.shallow.surf` lists the fronts. None is made
    in the sea's band. A dam break onto 0.1 m of water sends its bore out at 6.175 m in 2 s against Stoker's 6.210 m, and
    the roller on it runs at 3.22 m/s against the jump relation's 3.105 (Swash takes 1.5 cm off the jump: +2 % here).
  - The shallow op's `sea.swell` (`daedala/solvers/swell`): Swash's swell forcing the band, a groundswell and a younger
    swell crossing it, summed into one wave with the cnoidal profile its Ursell number asks for, forced only where the
    bed lies below the sea's level and ramped in from calm (two periods). The same sea shoaled to deeper water beyond the
    rim (`open()`, CPU and TSL) draws the open sea so it meets the band at the seam. A regular swell's height just inside
    the band measured 0.415 m against the 0.424 m set; its run-up on 1:20 and 1:30 beaches 0.308 and 0.332 m against
    Hunt's 0.301 and 0.276 m; a solitary wave's on a 1:19.85 beach 0.0844 m against Synolakis' 0.0861 m.
  - The shallow op's `gauges` (`{ at: [[x, z], ...], from }`): the water's surface at points each frame, as statistics
    in `detail.shallow.gauges` (mean, sd, Hs, the waves between zero up-crossings: Hmean, Hmax, Tmean).
  - The rigid op's `water.forces: 'hull'` (`daedala/solvers/water-forces`; `addWaterBody` on `createRigidWorld`): each
    piece's hull cut by the water's surface, buoyancy through the centroid of the part below, the sloping water's push,
    pressure drag on its wet faces against a current slowed toward the bed, added mass, the bobbing it loses to the waves
    it makes and the blow of going in. A box, a driftwood log and a float come to rest with 0.5854, 0.5073 and 0.1171 of
    them under, their densities over the water's.
  - The rigid op's third input, a height field, with `water.shallow` (the shallow op's settings): the shallow op runs on
    it in step with the pieces, each piece's patch of water read on the GPU each frame (`daedala/solvers/surf-bodies`:
    `coupleSurf`, `createProbes`, `heightfieldMesh` for the bed as a static collider); one way, the pieces do not push the
    water. A log on the sand floats off on the rising tide 1.90 mm below the water's level (Archimedes: 1.95 mm); a float
    in the surf is carried up the beach and left there.
  - `daedala/solvers/windwaves` and the `windwaves` op: the wind sea shorter than a cutoff (8 m) as an inverse FFT over three
    or four turned periodic tiles (Swash's cascades, 61.7, 10.13 and 1.637 m at 256 texels, waves down to 2 cm), each frame on
    the GPU: displacement, fold, slope at the displaced point and whitecaps (Monahan and O'Muircheartaigh's cover, the crest
    threshold from the band's statistics). Drawn from ocean's own JONSWAP spectrum (cos^2 spreading, scaled to the growth
    law), every mode on the dispersion relation of gravity-capillary waves at the depth. `ocean`'s and `createOcean`'s new
    `cutoff` keeps the Gerstner waves longer than it, carrying the spectrum's share below its frequency, so the two make one
    sea (left out, ocean is as it was). Its waves are all longer than the cutoff (the tile grows to 16 cutoffs where it is
    smaller), and a cutoff longer than about 27 m in deep water (its frequency under 1.5 rad/s) starts them from half its
    frequency: for a 15 m/s wind over 200 km, their energy's mean frequency came out 4.9 % over JONSWAP's below the cutoff
    at 40 m and within 0.4 % at 60 and 100 m (eight seeds' mean), against 19, 16 and 11 % over from 0.75 rad/s. Every cascade is cut to waves shorter than the cutoff,
    one it leaves nothing of carrying nothing; the one carrying the most of the wind waves makes the whitecaps, the share
    of them breaking at once carried over from the largest tile's by their period (a crest dwells over a point about that
    long): under 0.6 and 0.97 m cutoffs, 8 % under and 1 % over Monahan's cover at 14 m/s. Measured: the two together carry the growth law's Hs within 1 % (winds 6 to 12
    m/s, deep and 5 m water), each cascade its band's share of the spectrum within 3.3 %, whitecaps 4 % and 10 % over
    Monahan's cover at 10 and 14 m/s; the GPU's transform is the direct sum over its modes to 1e-6 of a band's spread.
  - `shallow`'s `sand` and `daedala/solvers/wetsand`: wet sand under the water (off unless asked: `{}` is off, so no
    project's results change). The bed moves by the Exner equation with Meyer-Peter and Mueller's bed load over Shields'
    threshold for the grain (Soulsby and Whitehouse 1997; the grains' own roughness by Strickler), never below a floor
    (a layer, and every obstacle), slumping past the angle of repose (half of it where ground water seeps out of a face),
    the slope's whole magnitude taken at each face from sand cells only, so a wall or a rock, which gives no sand, digs no
    trench beside it, and a ridge slumps alike along the grid or across it;
    water soaks into the sand and seeps out of it to and from a ground water table, a Boussinesq aquifer, conserved; the
    surface's moisture follows the water and then the capillary band over the table (Hallin et al. 2023's retention curve,
    dry above 0.9 m as Schmutz and Namikas measured), a glassy film fades after the water leaves, and swash marks are laid
    where the up-rush stops, from the foam it carries. Writes `height` (moved), `moisture`, `film`, `marks`, `table`,
    `dryFor`, `erosion`; `detail.shallow.sand`. Measured: a tide's range and lag in a beach's water table within 0.2 % and
    0.003 rad of Nielsen's (1990) solution, a step in the table within 1e-4 m of erfc, bed load at Meyer-Peter and Mueller's
    rate (to 0.1 %), none under the threshold, a lake at rest leaving its sand untouched to the last bit. The bed and the
    ground water each step in substeps short enough for their explicit diffusion, counted in shallow's work before it
    runs (a field of tenth-millimetre cells is refused, not queued); the ground water reads the water from a snapshot and
    its new depths are written after, so the exchange keeps every drop (to 1e-8) and comes out the same on every run.
  - Limits: the water moves the bodies but the bodies do not push the water; the drag coefficients on hulls are Swash's
    (1.1 on faces into the current, 0.35 on faces away: about 0.73 for a ball, where 0.47 is measured), not tested against
    drag data; shallow water is hydrostatic, without dispersion, so waves steepen and break sooner than real ones (a
    regular swell's run-up on a 1:30 beach came out 20 % over Hunt's); the grid's edges are walls, so an oblique swell
    reflects off the sides unless the sea's band runs along them too.

### Changed

- A machine's fixed bodies' hull shapes are cut where a face has more than 4 corners (`faceCut`: 'fixed'; 'all' cuts a
  moving body's too: a pot's shards so cut, at 1 unit a metre, struck a bench 11.8 mm deep, against 3.7 mm uncut), and
  any hull longer than 100 times its thickness is cut across, one compound collider each; a drawn `roundBox` collides as its drawn hull (Rapier's round cuboid stood outside the drawn facets);
  a drawn `extrude` that is not convex collides as its convex pieces (its hull filled its notches). The rigid op's pieces
  go to Rapier as their own faces. These are collider fixes, at every edition; the built-in examples' checks all pass.
- A breakable machine body's pieces are judged by the contact force events (Rapier reads back no impulses for a compound
  of several parts).
- A machine's breakable body keeps the mass it is given (`mass`, `massGroups` or a shape's own `mass`) through its
  breaks: a 5 kg tile of three boxes ended as 0.864 kg of pieces once all three broke off; now 5 kg. A set mass is spread
  over the body's colliders by their exact volumes, not Rapier's (a 3 mm plate folded 0.012 rad beside a box of the same
  volume held 0.4545 kg of a 1 kg body). A piece broken off keeps its body's gravity scale (it fell at 1 from a body at
  0), damping, allowed motions, whether it may sleep and its dominance group (a damped tile turning only about y lost its
  damping, fell 4 m and tumbled). Bug fixes, at every edition.
- A machine's `roundBox` shape weighs its own volume, the inner box grown by its rounding (Rapier's round cuboid took
  its mass from the inner box: an oak cube 4 cm inside rounded by 1 cm weighed 0.046 kg instead of 0.145), and a sensor
  on a body with solid shapes weighs nothing (a 3 cm sensor ball added 0.081 kg to a 4 cm oak box); a body that is all
  sensors carries its mass on them, a mass given it spread over them, and so do the sensors left on a breakable body
  once its solid pieces are all off (the checks count the energy they bring in as going in). A rounded box with a
  half-extent of 0 (a rounded plate, rod or ball) turns with its own inertia, not none (one with a radius of 0 as well
  has no volume, and no mass, as before); with density 0 its volume shares a mass given its body; a sensor's own mass is
  not given it on a body with solid shapes. The mass check agrees, and flags a body with a mass and no inertia. Bug
  fixes, at every edition.
- The liquid op's floating bodies the collider builder refuses take Rapier's own hull at every edition, listed in
  `detail.liquid.colliderFallback` (a 40 mm floating piece 0.42 mm thick stopped an edition-1 cook as op_crashed).
- The checks (`checks`): a piece broken off a body that is not dynamic brings its energy in; two pieces the pieces'
  contacts push apart are weighed as one group for momentum; and an excess of energy is a share of `scaleJ`, the most
  energy the bodies had with a body pulled up by its gravity counted by its size (two slabs, one with gravity scale -1,
  read Rapier's own 25 uJ as 2.5e25 times the energy).

## [0.1.4] - 2026-12-19

**Upgrading from 0.1.3:** nothing to do. Scenes, projects and what is trusted carry over as they are (the `campfire`
op's `blow` entries may now take a mouth; without one a blow is what it was). Cache keys change (Daedala's code is part
of every key), so each scene cooks once more; `daedala cache --prune --stale` removes what 0.1.3 made. In a page,
`daedala/nodes/human`'s close-up skin is drawn differently (see Changed) and `skinMaterial`'s `subsurface.wrap` is gone
(it is ignored; `subsurface.radius` scales the diffusion profile).

### Added

- `daedala/character/motion`: a walk's `carryAside` (m, to the walker's right) holds a piece carried in both hands that
  far to the side, eased in and out over `CARRY_ASIDE_EASE` s at the walk's ends: walking past someone, it is held away
  from them, as one does.
- `daedala/character/motion`: a performer returns `faceOf(world)` (the mouth, the face's forward, up and left as a world
  pose has them), so a page can say where a breath goes; `TWO_HAND_DIAMETER`, `SQUAT_HAND_FROM`, `BLOW_DIST`,
  `BLOW_SIDE` and `BLOW_UP` are exported.
- `daedala/solvers/campfire`: blowing on the fire, breath by breath. `blow` entries take a mouth after the speed:
  `[t0, t1, at, speed, mouth]`. With a mouth each span is a breath, an in-breath and then an out-breath that rises at
  once and tails off, its jet striking the fuel at `at` and spreading over it some 15 cm round, more on the side it runs
  toward. The fire's own course follows the breaths' average (the steady stream of `speed` it has always had), so when
  things catch does not move with which half-second a breath falls in; each breath's quick response is worked out on top
  and recorded: the char it reaches heats as its oxidation, diffusion-limited, speeds with the square root of the air's
  speed (`dTb`, K, a new field in `runCampfire`'s record, at the out-breath's height), its momentum leans the flames
  away from the mouth (`series().blow`, its speed at the fire, and `blowDir`), and each out-breath lifts sparks from
  what glows there. Without a mouth a blow is what it was.
- `daedala/nodes/human`: skin's optics as functions and constants: `skinScatter(theta, k)` (the light scattered under
  skin of curvature k (1/mm), pre-integrated from skin's diffusion profile round a ring of that radius),
  `preintegratedSkin()` (its table by N.L and curvature), `skinCurvature(positions, normals, index)` (a mesh's curvature
  per vertex, 1/m), `SKIN_PROFILE` (the six Gaussians, by colour), `SKIN_SPECULAR` (the face's measured roughness and
  strength by region), `SKIN_IOR` (1.4: Fresnel 0.028), `SKIN_SIGMA_TR` (the measured transport by colour, 1/mm).
  `skinMaterial` options `curvature` (a per-vertex node, 1/m; else estimated from the pixel's derivatives), `skinType`
  (1..6: melanin fades the blood's flush, `skinFlush(skinType, blood)`; none given keeps the flush as drawn), `blood`,
  `vellus` (the fine hairs' sheen at grazing angles, by region).

### Changed

- `daedala/character/dog`: the head no longer reads small on its body. Its bones were already a shepherd's (the head 43%
  of the withers, the skull about as broad as it is long, the skull and the muzzle 1:1), but the neck behind the skull
  was wider than the head across its cheekbones (1.13 times) and as deep, and its ruff ran up to the ears while the
  head's hair lay flat. The neck now narrows toward the head as a dog's does at the atlas (behind the skull about 0.95
  of the head's width and 0.8 of its depth), the crown stands a little higher, the cheeks' hair is longer and stands off
  them out and back toward the ruff (no step in it where the cheek meets the back of the head), and behind the ears the
  coat lies closer and shorter than the ruff lower down. With their coats the head is now broader and deeper than the
  neck behind it.
- `daedala/nodes/human`: close-up skin (`subsurface: true` or `hands`) is drawn from measurements. Its diffuse is
  pre-integrated over the surface's curvature (Lambert's energy, moved past the terminator by colour, red furthest, more
  round a tighter curve) instead of a wrap by colour, which returned 1.75 times Lambert's light in red on a lit sphere
  and drew the same wide orange band at every terminator. Its specular has Fresnel 0.028 at normal incidence, the
  roughness and strength measured by face region, two lobes (1.3 and 0.75 times the measured roughness, the sharper
  one's share of the reflectance 0.15, more where oily or wet; its f90 that share, not 1), dimmed in pores, lines and
  creases and widened where they are finer than a pixel. Light comes through thin parts by the measured transport, from
  behind only, and not round the mouth or the eyes. `subsurface.wrap` is gone: `subsurface.radius` scales the profile.
  Far skin (neither option) is unchanged.

### Fixed

- `daedala/character/motion`: a piece too big for one hand (`hold: 'two-hands'`: a log, a split; over 7.6 cm across, the
  widest a power grip takes, Edgren, Radwin & Irwin 2004) is lifted and carried in both hands. Each hand takes its own
  end (taken end for end, still at its own end); as the piece comes up, each grip goes over to the one it is carried by,
  out along the piece first and then turning under it; it is carried level across close in front of the belly, the hands
  no more than `TWO_SPREAD` from its middle so the elbows stay in (lower and past the knees squatting or kneeling, and
  never further below the shoulders than the arms reach as the body gets up), both hands under its ends, palms up, its
  turn about its length and each grip chosen once for the piece by trying both arms as the solver takes them, so it is
  carried level and the hands at one height (chosen for ease alone, a hand asked past what its forearm takes left the
  piece 30-45 degrees on end). It hung from one hand at the side, the other hand let go of it, and a grip taken a little
  off held it on end.
- `daedala/character/motion`: a hand at rest no longer shivers. A resting hand's place inside the body was pushed out,
  eased back into it the next frame and pushed out again, several millimetres back and forth six times a second. Seated,
  a hand at rest (idle or relaxed, its place still or moving slowly) is now eased back slowly and only as far as it
  stays `CLEAR_GAP` clear of the body, and an elbow's turn back into contact costs `CLEAR_BACK` a radian, so it settles
  where it touches. A hand at work, or on its way, goes on to its mark as before. Seated and leaning in with the elbows
  on the thighs, the hands are `LEAN_UP` 0.216 m over the knees (0.176): as the lean began, the upper arm came down into
  the thigh; scratching a knee, the wrist is `SCRATCH_KNEE` 9.5 cm over the knee joint (7.5), not down in the thigh.
- `daedala/character/motion`: going down into a squat or onto a knee at an adult's pace (`SQUAT_HAND_FROM` s or more),
  or getting up again, a free hand goes to the front of the thigh by the knee and takes some of the weight on the way;
  getting up it pushes there without the trunk bending further to reach it, the elbow out to the side, and first the
  weight goes forward over the feet (`RISE_SHIFT` of the time, the hips `RISE_FWD` forward) before the hips rise.
- `daedala/character/motion`: blowing on a fire, the head is kept `BLOW_DIST` back from the point it blows at, low and
  over to the side of the knee that is down (`BLOW_SIDE`, `BLOW_UP`), not bowed over the fire with a hat's brim over the
  flames; the hands are braced further out for it, or on top of the raised knee and the front of the thigh that is down
  where the ground is out of the arm's reach from there.

## [0.1.3] - 2026-12-16

**Upgrading from 0.1.2:** a project trusted here whose `daedala.json` gives `page.preview` or `page.url` shows as
changed once and runs nothing until it is trusted again (`daedala project trust <dir>` shows the addresses): a page shot
and a thumbnail from the page open those addresses, so they are now part of what is trusted. `daedala init --manifest`
writes `page.preview` from a project's preview script, so projects made that way are among them; a project with neither
keeps its trust as it is. A `daedala.json` whose `page.dist` or `page.entry` names a dot folder or file
(`.output/public`), `node_modules`, `.git` or `.daedala` is refused (`bad_manifest`): point it at the build's output in
a plain folder (the console and a page shot never serve from those, through a link either). A machine has at most
`MACHINE_LIMITS.bodies` (16,384) bodies, whatever they collide as (a body only drawn, `collide: false`, counts too): one
with more fails when its graph is built (`setting_range`), and things that never move apart can be one body of several
pieces. A render (`daedala render`, its MCP tools, `render()`) is held to `RENDER_LIMITS`: at most 8192 x 8192 pixels,
16 frames and 8 nodes, and 2^26 pixels in all (width x height x frames x nodes), refused past them with `over_limit`
before the GPU is asked for anything; `--size` takes whole pixels. Through MCP, `daedala_run`'s values are checked for
their type, range and length before anything runs, as the command line checks them (`usage`). The page module
`daedala/character/dog` is made again, with other functions and bones (see Changed). Cache keys change (Daedala's code
is part of every key), so each scene cooks once more; `daedala cache --prune --stale` removes what 0.1.2 made.

### Added

- `daedala render`: `--cam x,y,z,tx,ty,tz` and `--fov` (a camera of your own), `--clip 'y<2.5'` (every triangle, line
  and cell cut at an axis plane, the side named kept and framed), `--frames 0,15,30,45` (a filmstrip of up to 16
  recorded frames, framed alike), `--wireframe`, `--normals` (faces coloured by their world normal), `--axes` (the
  world's axes and a 1 m grid), several nodes drawn together (`a,b`, each tinted; false colour on one scale where a node
  has the attribute) and `--audit-hit` (a machine's deepest interpenetration, close up at the point the audit measured
  it and at the frame of its time where a node drawn records frames; `auditHit` says which pair, how deep, when, and
  what the picture shows). `render()` takes a list of geometries and the same options.
- `RENDER_LIMITS` (`src/geo/limits.js`): a render is at most 8192 x 8192 pixels, 16 frames and 8 nodes, and draws at most
  2^26 pixels in all (width x height x frames x nodes); past it, `over_limit` before the GPU is asked for anything.
- `daedala inspect --by <prim attribute>`: each group's prims, corners and box (`part` by the parts' names from `load`).
- `daedala shot [project]`: a picture of a trusted project's page in a headless browser, once the page says it is ready
  (`window.__daedalaReady`, or `--ready <selector>`), with its console errors and warnings; its built page served on
  127.0.0.1 for the shot alone through the console's page-file code, or a running one (`--url`, page.preview, page.dev,
  page.url); what it reports (results, errors, hints, details) never names the served address or its secret. `--size`,
  `--wait`, `--timeout`, `--query`, `--out`, `--fail-on-error`. Playwright when it is installed, else Chrome or Chromium
  over the DevTools protocol; never a browser download. The built-in examples' pages say when they are ready, or that
  they could not start.
- MCP: typed tools `daedala_catalog`, `daedala_inspect` (`by`), `daedala_render` (every render option; the picture comes
  back) and `daedala_test`, each argument checked for its type, range and length before anything runs, from the limits
  the command line holds to; `daedala_run` takes the render options and `by` too, checked the same way. A tool and an
  argument are looked up by their own names only (`constructor`, `toString` or `__proto__` is no tool and no argument).
- `daedala catalog`: a page module's entry lists its exports with each function's parameters (`details.signatures`).
- Types for every page module: `types/modules.d.ts` (generated by `scripts/gen-types.mjs` from the modules' own exports,
  every name each exports, its functions' parameters), every subpath export's `types` condition, so a page that imports
  only `daedala/solvers/cloth` type-checks; `render`'s types take a list of geometries and the new options.
- The agent skill in parts: a short `SKILL.md` and topic references (`references/`: fluids and water, machines and
  physics, hard surface and glTF, nature, fire and the alpine, cities and characters, pages, projects and plugins),
  every pattern of the old one kept. `daedala skill --target claude|agy|gemini|cursor` says where each agent keeps its
  skills; `--out <dir>` writes the folder there.
- The skill's page reference (`references/page-webgpu.md`): never switch a light's `castShadow` or `visible` at runtime
  (every lit material's shader is rebuilt at once, a stall of seconds on a small GPU; change `intensity`, and stop a
  shadow with `shadow.autoUpdate`), and warm the materials under the loading bar by drawing the page's main shots once
  with the picture hidden.
- `daedala doctor`: no GPU adapter on an Apple Silicon Mac says that a sandbox (an agent's sandboxed terminal, a
  container) or a virtual machine most likely keeps the process from Metal.
- `load`: each triangle's material by name (prim attribute `mat`, the names in `detail.load.materials`), the model's
  empty nodes (`detail.load.empties`: name, position, quaternion, scale and their custom properties, `extras`), and with
  `weld` a corner's own uv and normal where they differ from its welded point's (vertex attributes `uv`, `N`).
- `machine`: a body's `drawFrom` takes its draw pieces from one of the machine's inputs, a model from `g.load` or any
  cooked node (inputs 2 onward; a machine takes up to 16), a piece a group of its prims (`by`: mat, else part, else one;
  `only`), placed by a glTF empty (`pivot`); with collideAsDrawn it collides as drawn. Counted on the node's account and
  the colliders' work budget, each piece held to `MACHINE_LIMITS`.
- `daedala/pieces` (and `daedala`): `geoToDrawPieces(geo, { by, only, frame, ... })`, a geometry's polygons as machine
  draw pieces, and `emptiesOf(geo)`, a loaded model's empties by name (an object with no prototype: a name is only ever
  its own entry).
- `daedala/solvers/hull` is exported, as 0.1.2's notes said it was: `convexHullFaces`, `hullPlanes`, `hullDistance` and
  `HULL_LIMITS`, the hull of a set of points measured from its own planes.
- `daedala/nodes/surface`: shading helpers for any surface. `surfaceBump(height, { scale, space, normal, faces })` turns a
  height in metres (noise, a texture read, anything) into a normal with no UVs or tangents, by Mikkelsen's surface
  gradient from the screen derivatives of the position and the height: metric (a ramp's slope tilts the normal by its
  angle from any distance), in view or world space, the same on a mirrored mesh, with a back face showing the front's
  relief (`faces: 'front'`) or its own (`'both'`), and never a NaN where the derivatives degenerate.
  `surfaceGradient` gives the gradient itself (gradients add; with `dh` and `dp` given it takes no derivatives, for
  branches and loops), `perturbNormal` tilts a normal by one (any control flow, a 3-D gradient projected onto the
  surface). `triplanarSample(tex, { scale, sharpness, space, position, normal, level, grad })` reads a texture along three
  world or object axes blended by the normal (weights that sum to one, every face the right way round, an explicit
  `level` for loops and compute or `grad` for branches), `triplanarWeights` the weights, and `triplanarGradient` a
  triplanar height's surface gradient, each plane's own blended so the blend adds no false slope.
- `daedala/nodes/sunshadow`: cascaded shadows for the sun. `sunShadows(light, { camera, splits, mapSize })` is a shadow
  node (`light.shadow.shadowNode = node`) that keeps the light's own map for the far scene and adds small, sharp maps
  near the camera, one per slice of the view by depth: each the bounding sphere of its slice (the same size however the
  camera turns), placed on its own texel grid across the light (no crawling as the camera moves), its depth bias and
  normal offset in its own texels with the depth bias scaled by the slope, handed over to the next map over the end of
  its slice (`blend`, 0 to 0.5; at 0 a hard hand-over, the shader's starting a float32 step short of the slice's end, as
  WGSL's smoothstep may not have its edges meet) and to the light's own map after the last, which is snapped to its grid
  too and fades out at its edges. `base` gives the light's own map the same slope-scaled bias; `active` skips a map that
  could shadow nothing. Each map is a three.js ShadowNode, so a material's received shadow position and shadow work as
  before. Plain-JavaScript helpers (`sliceSphere`, `cascadeLayout`, `lightFrame`, `snapToTexels`, `cascadeBias`) are
  checked against brute force: every corner of a slice in its sphere and no smaller sphere on the axis, each hand-over
  inside the next sphere, the light's frame equal to its shadow camera's, and the maps moving only by whole texels
  across the light as the camera moves.
- `vat`: `normals: 'oct16'` stores a soft animation's normals at 16 + 16 bits (octahedral) in a second texel per point,
  within a hundredth of a degree of the source's, where the 8 + 8 bits in the offset's texel miss by tenths and band on
  smooth cloth; `daedala/nodes/vat` and `decodeRaw` read either. `detail.vat.normalError` reports the normals' error in
  degrees, and `stride` the texels a point.
- `daedala/nodes/ground`: `pavedGround`, ground with real relief close up: a tile of packed stones, sand grain, wind
  ripples and the marks left on the ground, found by marching the view ray through that height field (parallax occlusion
  in world space, refined between its last two steps, more steps near the eye) and shadowed by marching toward the key
  light (the sun, or a fire's point after dark); normals from the same field, the marks' by central differences so their
  outlines are curves; the stones kept by a density the caller gives (`stoneDensity`: noises at several scales, masks
  that thin it), pressed in where the ground is trodden, faded to their mean colour at the cover kept where they are
  smaller than a pixel; the tile's occlusion when it has one (fading with the stones that cast it); `stone(colour, S)`
  to change the stones by place, each by its own `S.stoneHash` (stones turned over on a path); `tintChroma` for the
  repeats' tints; `shadow.bias` against self-shadow acne at the stones' edges; the matrix's colour, ash and soot, and
  anything over it from the caller. With `stoneTextures`, `mapTexture` and `sampleMap`. Opt-in: nothing in nodes/ground
  that was there before changes.
- `daedala/nodes/ground`: `pavedGround`'s `distant`, the relief past the march as shading, so nothing changes where the
  march fades out: the wind ripples carried on with their exact slope (faded where a ripple is narrower than about two
  pixels, the sand's ripple shade going to its mean there, so they never shimmer), an undulation of hummocks and scours
  too small for the mesh (`undulate` says where; two octaves of 0.77 and 0.32 m at a few millimetres by default), and the
  shadows toward the light by the march's own test on the stones as their mip level has them and on the ripples, as the
  ripples' mean where they are too fine to draw (checked: the same mean as drawn). Off by default: without it nothing
  changes.
- `daedala/ground/stones` (plain JavaScript, for a worker): `stoneTile`, a wrapping tile of packed stones: rounded convex
  slabs of `sides` worn round by `wear`, power-law sizes laid largest first to a `cover`, standing `proud` of a fine silt
  matrix, coloured from a `palette` of kinds (varnish darkening their tops, granite speckled), ranked so a density thins
  the small ones first; its cover at each density (`coverTable`) and its stones' mean colour. Its look, each control off
  unless given: `profile: 'dome'` (rounded stones with thickness, `round` from subrounded to subangular, `facets`),
  `rounded` (a water-worn share, the rest angular), `bury` (sunk part of their thickness), `lip` (sand banked against the
  bigger ones, thinned with them), `coat` (desert varnish on a share's exposed tops, brown to dark brown), `occlusion`
  (dark at their feet, for `pavedGround`'s `stones.occlusion`), `grit` (the fine fraction in the matrix, partly showing,
  following its stones' ranks), `cluster` (gathered at several scales, the clusters thinned last), `jitter` (each stone's
  own value and saturation), `rim` (how far in a stone's foot is rounded, so the march meets no cliff); and
  `paletteFrom`, stones drawn from a ground's own colour (its `value`, its greys' saturation). A drawn `[least, spread]`
  is held to its control's range as a whole, least + spread (`bury` at most 0.95); one radius for every stone
  (`radius: [r, r]`) ranks them by their draw alone.
- `daedala/ground/marks` (plain JavaScript): `createMarks`, a map of the marks people, animals and things leave: boot
  prints along each walk (heel and forefoot pressed in, lugs, the sand kicked back from the toe), alternating feet at a
  stride that grows with speed, each along its heading; crouches and kneels, paw prints, where an animal lay, feet's
  dents and scrapes, a box's footprint, a floor pressed flat, stakes in their heaps of sand, drag furrows, scuffs, a fire
  pit's ash blown downwind and the scorch round it. A print's depth is given, or comes from a weight on its area by
  Bekker's pressure-sinkage relation (`sinkage`, with Wong's soils in `SOILS`); `bakeMarks` makes one from data. Checked
  against a value worked by hand (dry sand, a 10 cm plate at 10 kPa: 10.27 mm). Every mark, a fire pit's too, is held to
  `MARKS_LIMITS.stampTexels` cells, and the cells all of a map's marks look at to `MARKS_LIMITS.work` (2^31, or a
  caller's `work` count), counted before each is drawn; a mark's sizes are above zero (a drag's `wobble` under its
  `width`, a fire's `streak` width and fade too).
- `daedala/ground/marks`: `time`, each cell's story time when it was first marked (`when(t)` for the marks that follow,
  `walk(path, { t0, t1 })` timing each print by its distance along the path); `bake().time`. `daedala/nodes/ground`:
  `timeTexture`, and `pavedGround`'s `marks.time` and `marks.now`, so only the marks made by now show: prints appear as
  they are made and go when the story is wound back. Off by default, and the map's bytes are the same with it on.
- `daedala/ground/relief` (plain JavaScript) and the `microrelief` op: the small relief of ground people use: swells calm
  at a centre and growing outward, coppice mounds trailing downwind, hollows, rills down the ground's fall, placed clear
  of the sites and routes; on the sites the ground is the settled ground exactly. `reliefMaps` makes the windblown sand,
  rill floor, crust, trampled and leaf-litter maps a material reads; `braidedBed` a dry wash's bed of bars and low-water
  threads; `gradientNoise`; an `exposure` map of crests and hollows for a density. `test/physics/microrelief.ts` holds the
  sites flat and the mounds' sand in their lee. The op's routes, swells, mounds, hollows and rills are held to their
  shapes (the keys each takes and their ranges), as every op's object settings are; a size that divides is drawn from a
  least above zero (a mound's radius at size 0 at least 1 mm and its tail's least 0.01, size's least 0 or more, a
  hollow's radii 1 mm, a rill's length 1 cm, its width and wave 1 mm). Its output, and with `maps` the feature map
  `reliefMaps` makes (a value a cell, at most `RELIEF_LIMITS.texels`), are held to the node's limits before the field is
  copied; its work (the placement's tries, the cells against the features and sites, the tails, the maps' passes) is
  counted before it is done against `WORK_LIMITS.microrelief`. `microRelief` and `reliefMaps` count their own on a
  caller's `work` (a `workCounter`), else against `RELIEF_LIMITS.work` (2^32); `reliefMaps` checks its own settings and
  takes `size` and `n` as one number or two each.
- `daedala/nodes/litter`: `scatterLitter`, what lies loose near the camera as instanced meshes: pebbles (sunk by their
  size, coloured from a stone palette), twigs and bark chips, placed by a function, a density (`keep`), exclusions and
  sources (`aroundSources`: under shrubs, blown downwind; `annulus`), from one seeded draw; pebbles' `jitter` of
  saturation; `pebbleGeometry`'s `cuts` (planes through it: an angular clast).
- `daedala/solvers/campfire`: `solids: (x, z) => y`, fixed things the wood can fall against but not into (a fire ring's
  stones, a rock), as the height of their top surface. A piece that falls rests on them: a ball of its radius along its
  axis and out to its ends clears their surface, and where it would have to rise or lie steeper than it can it slides back
  toward the fire's middle; a piece resting on one counts it as a support. Without solids, or with none under a falling
  piece, every fall is exactly as before. Checked by a stick dropped half over a block: without the solid it lies through
  the block, with it it rests on the block's edge, clear by its own radius, its other end on the ground. The line it
  lies along is read from its samples' upper hull (`restLine`): the same pair of samples as trying every pair against
  every sample, in about the square of the samples rather than the cube (a 5 m stick 6 mm across has some 1,700 over a
  solid); an op's `work` count is told the samples squared.
- `cloth`: `tension`, pre-tension: the rest lengths shortened by a share, so a sheet pinned where it was laid out pulls
  taut between its holds (a tent's fly over its poles, a sail) instead of only sagging. Checked against a catenary: a
  strip 5 % longer than its span hangs to the catenary's sag, and 6 % of tension pulls it nearly straight.
- `daedala/character/motion`: the performer walks with `character/gait`, sits and stands with `character/seat`
  (preparing in the last second seated; a turn to a chair finishes while backing into it), lives with `character/idle`
  in every wait over six seconds, keeps its balance over its feet (anticipating each lift), keeps its limbs out of its
  body when given `capsules` (hand targets moved onto the surface, elbows and knees swivelled smoothly from where they
  were a frame ago), places carefully into a `hazard` (far-end grip, low approach, release from outside the hot zone, a
  flinch back; `hazard.mode(piece)` may ask for `'drop'`, let go a few centimetres over its place where the heat allows,
  or `'none'`), moves a hand that a new action would start elsewhere over a third of a second instead of a jump, takes a
  leaning stick where its shaft is easiest to reach and slides the hand down to its handle, closes grips on an object's
  thickness where it is held (`profile`), and leads every look with the eyes (a gaze that the head follows, turning only
  as far as the head and what it wears stay clear of the hands, the arms as their own solve puts them and the legs; the
  limbs are kept out of the body after the head has turned, so the two never pull against each other, and the trunk
  straightens or turns off a hand or a working arm its bowed head would be on). Squatting, a bundle held in one hand
  rests past that hand's knee; a round stick lying on the ground is taken from above, palm down. Changing posture, the
  hands' rest and what they carry go from the one posture's place to the other's with the body, and a resting or
  carrying hand follows a jump in its place no faster than a hand moves; reaching low, the trunk may fold onto the
  thighs as far as the belly's soft fold. `ik.lookAt` takes an `eyePoint`.
- `daedala/character/motion`: roasting with a fork longer than `ROAST_LONG`, the hand turns its handle diagonally across
  the palm (`ROAST_OBLIQUE`, 40 degrees: from the index finger's knuckle to the heel of the hand) over `ROAST_REGRIP`
  (0.1 to 0.9 s into the roasting), and back to the grip it was carried by as the roasting ends. Held along the
  knuckles, a fork pointing on from the forearm at the fire bends the wrist 60 degrees toward the little finger.
- `daedala/character/motion`: `run`'s `extraAt` may return `easeBack` (rad/s): how fast the trunk comes back from a
  reach when nothing is reached for (1 by default, the body's own pace), for an action that eases out of a lean slowly;
  `trunk: { pitch, flex }` (a lean from outside: back from a fire's heat, say); `face` cues for `character/face`; and
  `fire` for the idle life's warming hands.
- `daedala/character/motion`, keeping limbs out of the body (`capsules`): each candidate turn of an elbow or knee pays
  for its overlap at the frame and halfway from the last frame, as playback blends two frames (less what the last frame
  had itself), and for what the elbow or knee travels in the frame; an overlap under 3 mm is let be. A precise hand's
  elbow turn goes on from the last frame's, a change paying for the elbow's travel. The kept turn is bounded
  (`SWIVEL_LIMIT`: 1.6 rad for an arm, 0.6 for a leg), and a turn past the bound comes back at `SWIVEL_UNWIND` (0.02
  rad) a frame from the last turn chosen (`swivelTurns(prev, kind, last)`), so an elbow kept clear of small contacts
  through minutes of crouching never winds round to come up beside the neck.
- `daedala/character/motion`, tosses: a piece let go short of its place goes on a free flight under gravity (`seg.rel`:
  `{ pose, T, tRel, v0, arc }`, at most 4.5 m/s) whose whole flight is clear of what `hazard.clear` says is there, down
  to within its own thickness of its place; the hand winds up back along the throw's way over the ground, swings through
  the release with the piece's own speed across it, follows through and is snatched back. A drop from rest straight over
  its place falls for its own time. Release points on the line to the thrower, to either side of it (`TOSS_AZIMUTHS`,
  within reach) and, kneeling or squatting, higher over the place (`TOSS_LIFTS`, as far out as the low one) are tried,
  so a stick that must come down over others in the fire goes on an easy lob from the chest rather than nearly straight
  up from the knee (a teepee's finger sticks: 71 to 40 degrees). The flight taken is the cheapest by a cost that counts
  most the points where it would meet something, then how far its launch is over 40 degrees (an easy underarm lob), then
  its speed, then its place among the candidates. A stick from a bundle is held by its other end when only that end can
  be dropped onto its place or thrown clear; a split or log tossed in both hands is held wider (`BOTH_SPREAD`: closer,
  the upper arms came in against the waist).
- `daedala/character/motion`: `stow: [{ item, t }]` puts a held thing away (a matchbox into a pocket) instead of setting
  it down. Over `STOW_IN` (0.65 s) before t the hand goes, bowed out over the pocket's front, to the pocket's mouth on
  the thigh's front a fifth of the way down from the hip joint (`POCKET_AT`; further down the thigh where the trunk
  covers the hip's crease, as when the thigh is raised), its fingers pointing the way the body faces, laid along the
  thigh and tipped into it (`POCKET_TILT`), and slides in (`POCKET_IN`) as the thing goes; the hold ends at t, and the
  hand comes back over `STOW_OUT` (0.4 s). The pocket rides on the thigh, so kneeling with the knee up it faces up and
  out. Before, a thing taken into a hand stayed there for the rest of the run, and a bundle later gathered into that
  hand was carried and turned as the box. A hand braced on the ground while holding something stays closed on it.
- `daedala/character/motion`, setting a hat right (a fidget): the hand takes the brim, or a cap's bill, between finger
  and thumb at its edge on the hand's side (`HAT_SIDE`), the fingers in over the top of it and the thumb under it, the
  elbow out. It rises in front of the shoulder to beside the face at the brim's height (`HAT_FWD`, `HAT_LOW`, its way
  level whatever the head's pitch), bowed out round the side of the head, the palm toward the head and the fingers
  loosely curled, turning palm down over the edge as the reach comes up, while the head comes level (`HAT_LEVEL`: a face
  turned up to the sky comes level for it); `HAT_WAIT` after the reach is up it goes in to the edge from beside the
  temple (`HAT_IN`) without stopping, the finger and thumb closing as they come onto it (`HAT_CLOSE`; its target carries
  `pinch`, 0..1).
- `daedala/character/motion`, rests and fidgets: a hand at rest, or held somewhere by a fidget, is no further from its
  shoulder than a relaxed arm reaches (`REST_REACH`: the elbow bent about 20 degrees), wherever it rests (beside the
  thigh that is down, kneeling; toward the fire, seated). Hands clasped in the lap rest side by side on the thighs'
  tops; with hair hanging down the back the head is scratched at the side, not the nape through the hair.
- `daedala/character/motion`: seated, `makeWay` (0..1, a frame's extras) draws the feet back toward the chair
  (`MAKE_WAY`, 20 cm) while someone passes in front.
- `daedala/character/gait`: walking driven by the gait cycle's published joint-angle curves (`GAIT_NORMS`: hip, knee,
  ankle, pelvic tilt, obliquity and rotation, shoulder and elbow, after Perry, Winter and Kadaba; `norm`), steps and
  cadence by the walk ratio (`walkRatio`, `stepAt`), a short first step after an anticipatory shift of weight and a
  closing step (`planGait`), feet rolling over heel, ball and toes with the contact fixed, the swinging leg on the
  curves, the pelvis's height from the standing knee's curve, the thorax counter-rotating, the arms swinging (`gaitAt`);
  a walk measured as a laboratory would (`gaitAngles`, `compareGait`).
- `daedala/character/gait`: no planned step is longer than 0.82 of the leg (`STEP_MAX`): a slow walk over a long window
  takes more steps instead. A walk takes as many steps as it needs, up to `GAIT_STEPS` (16,384, some ten kilometres);
  one longer is refused by name. Round a corner each foot lands on its own side of the last by at least `FOOT_GAP` (7
  cm) across the heading the walker now has. The hips come down into each landing: each swinging leg's reach from where
  the hips will be at its landing limits their height over the last 60% of the swing, from 8 cm above it to none.
- `daedala/character/seat`: sitting down into a chair and standing up out of it in phases (Schenkman et al.), with or
  without armrests (`chairOf`, `prepareRise`, `sitState`, `riseState`, `hands`); backing in, each foot lifts only once
  the weight is over the other, and the hips follow a foot once it has landed.
- `daedala/character/seat`: sitting down at a person's pace (`sitTiming(d, tail)`). Given a seated action after it, the
  seat is taken at the end of the sit's own window (`SEAT_ON_LATE`) and the settling back runs on into what follows
  (`SIT_SETTLE`, 1.1 s): about 2.4 s from the first step back to settled for a 1.5 s window (2 to 3 s in Kralj et al.
  1990 and Ashford and De Souza 2000), the hips going down over about a second, easing in and slowing to the seat
  (Mourey et al. 1998), the trunk leaning from as the second step back ends, about as far as it does rising
  (`SIT_PITCH`, `SIT_FLEX`: 41 degrees from upright, pelvis to neck), and the head held nearly level, still in space as
  Mourey et al. found it (`SIT_HEAD`: the neck takes back 70% of the lean). The two steps back have a moment on both
  feet between them, the weight crossing from one foot to the other, and the body turns round with the feet as they step
  (a little with the first, the rest with the second), staying over the foot it stands on; when one foot has only a
  little way to go (`PIVOT_MAX`, 9 cm), it turns on its ball where it stands while the other steps back, the weight over
  it the while, and the body turns over the step and a little after at a turn's pace. Standing up, the trunk leans to
  about 40 degrees from upright at its most (`RISE_PITCH`, `RISE_FLEX`). `sitState`, `hands` and `phasesOf` take the
  timing; with no seated action after it, a sit keeps to its own window, quicker and leaning further.
- `daedala/character/seat`: into and out of a chair the free hands' way to and from the armrests bows out round the
  thighs, 10 cm and a little up (`HAND_ROUND`); they reach the armrests by the time the hips are some 60% of the way
  down and, sitting down into a chair with arms, stay on them to the end, the hand's root a little over the strap
  (`GRIP_LIFT`). On and off a thigh, a hand lifts first, then goes over (`liftedWay`, `OFF_LIFT`, 8 cm). `sitState` and
  `riseState` give `carryBlend` (`{ from, to, w }`): what a hand carries goes from where it is carried standing to where
  it is carried seated over the second half of the way down (and back as the hips rise), and `character/motion` blends
  the carry by it. Getting up out of a chair (or sitting down), `character/motion` turns a hand from as it was when the
  action began onto the chair's way over `SEAT_TURN_FROM` (0.3 s), not at once.
- `daedala/character/idle`: breathing at about 12 to 16 breaths a minute that varies, an aperiodic sway, and a seeded
  library of fidgets that never repeat back to back, all functions of time (`breathAt`, `swayAt`, `idlePlan`, `idleAt`,
  `FIDGETS`); standing, the weight goes from one foot to the other again and again, onto the other foot each time
  (`idlePlan`'s weight track may repeat).
- `daedala/character/collide`: body capsules fitted to a clothed mesh (`bodyCapsules`, `posed`, `segSeg`),
  self-penetration in a pose (`penetrations`) and over a baked clip (`clipPenetration`, `worldFromLocal`), the centre of
  mass from Winter's segment fractions (`massCentre`, `SEGMENT_MASS`) and support polygons (`supportHull`,
  `insideHull`); thighs tapered to the knee as fitted (`radiusAt`); what is worn and hair (`extra`: a hat's brim and
  crown, a cap's bill, a ponytail hanging down and back from the face, or laid from its tie to a second bone with `b: {
  bone, at }`) on their bones, kept out of the arms and legs.
- `daedala/character/collide`: `sections` (with `fit`): the limbs ('hand', 'forearm', 'upperarm', 'thigh', 'shin', or
  `true`) measured by direction round their axis, the outer layer's distance in 12 sectors in three bands along each,
  turning with the limb; `radiusToward(c, u, n)` and `pairDepth(A, B)`, which measures a pair where an arm meets a leg
  by their sections (and the rest by their radii). A thigh's bone runs well behind its middle, so a round capsule about
  it falls 2 to 5 cm short of a clothed thigh's front, where a seated hand rests, and passes hands sunk into the
  trousers. Checked on a thigh whose flesh lies in front of its bone: 11 cm in front, 3 behind, turning up as the hip
  bends; a hand laid on the round capsule's top is found 3 cm into it.
- `daedala/character/hazard`: a hazard field from a baked grid (`hazardGrid`), the far-end grip (`farEndGrip`), a
  release outside a hot zone (`safeRelease`), exposure against peak and sustained limits with the thermal dose
  (`exposure`).
- `daedala/character/hazard`: `tossArc(from, to, T)`, a piece's free flight under gravity alone from where it is let go
  to where it lands T seconds later (its release velocity, speed, launch angle, the arc's height g T^2 / 8 over the
  straight line, a steady turn, and its pose at any moment), and `tossTime` (a drop from rest falls for sqrt(2 h / g)).
  Checked: the acceleration g straight down, the landing exact, the turn steady.
- `daedala/character/face`: a face that lives, as seeded functions of time: blinks (about fifteen a minute, a fast close
  and a slower open, some double, some half), speech in syllables (open, wide, round and closed shapes at about four and
  a half a second, in phrases), smiles and brow raises while talking or listening, squints against light, smoke or heat,
  yawns, chewing and blowing (`faceAt`, `blinkAt`, `visemeAt`); the jaw and the lids as bones (`applyFace`); weights for
  MakeHuman's CC0 expression-unit targets as morphs (`FACE_UNITS`, `unitWeights`); the controls read back from a played
  clip (`faceFromBones`); a face's landmarks from its bones and mesh (`faceLandmarks`).
- `daedala/character/face`: a `part` control (the lips parted alone, no jaw: what goes with a jaw that is a bone);
  `faceAt`'s cues take `jaw` (rad: the jaw at least this open, a bite say); a yawn narrows the eyes (the upper lids more
  than half down at its height, with the squint). `faceFromBones` takes a jaw that is a bone as the mouth's opening: the
  lips part with it (`part`) and `open` stays 0, so the mouth opens as far as the bone and not again in the mesh
  (MakeHuman's mouth-open unit drops the jaw itself); a jaw held past speech's range (a yawn, a bite) keeps one shape
  instead of syllables coming and going on it.
- `daedala/character/hand`: a handle held diagonally across the palm: `gripOffset`'s `oblique` (radians) turns a power
  grip's axis about the palm's normal, its index end toward the fingers; `gripAxis` (that axis), `turnInPalm` (a hold
  turned so in the palm, about the point of it the palm holds), `palmPoint`.
- `daedala/character/skinmap`: coordinates on a hand's skin from a fitted skeleton (`handCoords`: along each finger from
  its knuckle to its tip, across it, its back or palm side; the back and palm of the hand), for shading nails and
  creases the mesh is too coarse for.
- `daedala/character/tailor`: the seams a garment really has (`lineAlong` a limb's side, `lineAround` the trunk,
  `lineThrough` points on the front, back or top, `smoothLine`) and the per-vertex field a material stitches from
  (`seamField`: signed distance, how far along, the edge distance, rows on one side or each).
- `daedala/character/tailor`: `seamMap`, a garment's seams and open edges drawn into a texture over its uv layout
  (signed and unsigned distance to the nearest seam, distance to its own island's open edges), so a material draws seams
  at the pixel instead of from values at the vertices: designed lines measured across the surface and only on faces
  turned the same way, the uv islands' borders stitched on one side (an island meeting itself too), a mesh split where
  its uvs are not no seam, each island's field carried on outward so a filtered lookup at its edge is exact.
  `lineAlong`, `lineAround` and `lineThrough` take `index` (the triangles): each point exactly where the surface is met,
  not the nearest vertices. (A per-vertex seam field interpolated over a coarse mesh's triangles changes sign inside
  them wherever neighbouring vertices have different nearest seams, drawing seams that are not there: on a coarse
  garment use `seamMap`.)
- `daedala/character/headwear`: a band fitted round a head (`headBand`), a six-panel cap (`capMesh`: puffed panels,
  eyelets, a covered button, a curved bill with rows of stitching, the opening over its strap) and a wide-brimmed felt
  hat (`hatMesh`: crown creased, dented and pinched, a band, a bound brim with its thickness (the underside apart from
  the top) curled at the sides, a sweatband, the stain line), each with its parts, seams and a function to push hair
  under the crown.
- `daedala/character/hair`: strand-edged hair cards (`strandAtlas`, `hairCards` grown from a scalp along a flow,
  `ponytail` with its tie), with tangents along the strands and how far along each point is; `turnCards` turns a
  ponytail's cards about its tie (positions, normals, tangents) for it to hang.
- `daedala/nodes/human`: `clothMaterial` option `seamMap` (from `character/tailor`'s `seamMap`): with `seamStyle:
  'designed'`, the seams' and the open edges' distances read at the pixel; where the signed distance crosses zero
  between two seams' sides, far from both, no seam is drawn.
- `daedala/nodes/human`: `skinMaterial` options `subsurface` (light scattered by colour, transmission by thickness, an
  oily second lobe), `freckles`, `marks`, `beard`, `hands`, `debug`; `hairMaterial` options `tangents`, `along`, `soft`
  (lit along the strands with two shifted highlights, a blended edge pass); `HairNodeMaterial`; `eyeMaterial` option
  `sclera`; `clothMaterial` options `seamStyle: 'designed'` (stitches at designed seams only, per look `thread`,
  `threadWidth`, `stitch`, `rowGap`, `hem`, `edgeRows`), `stain`, `ao`, a `felt` look's `matted`, denim's whiskers and
  honeycombs from `body.hipX`/`crotchY`, `details` on any surface (`normal`) including `eyelet`s, and `shadowOffset`
  (shadows looked up out along the normal, for thin curved things like a brim) and `shadowLift` (light thin cloth lets
  into its shadows).
- `daedala/nodes/human`: faces close up (`skinMaterial`'s `face`, `age`, `male`: pores, age-scaled lines, colour by
  region, lips, the mouth's inside, wet lid rims and tear ducts, a clear-coat lobe on the T-zone), eyes with a limbal
  ring and iris fibres (`eyeMaterial`'s `irises`) under a clear cornea (`corneaMaterial`), blended brow and lash cards,
  hair cards with strand edges, a tongue (`tongueMaterial`); cloth detail as options of `clothMaterial`: seams with rows
  of stitches, folded hems and cut edges (`seams`), folds driven by the joints' bends (`wrinkles`), wear and dust by
  body region (`body`, `wear`, `dust`, `knees`), procedural indigo twill (`look: 'denim', procedural: true`), pockets,
  flaps, buttons, snaps, rivets, belt loops, plackets and flies (`details`), the inside drawn (`inside`); `bumpNormal`.
- `daedala/nodes/human`: `clothMaterial`'s folds (`wrinkles`) read each vertex's folding region in the vertex stage
  only: its bend (its region's, by its weight), how loosely its region folds and the hips' and elbows' weights for
  denim's whiskers and canvas's worn elbows go to the pixel as values, blended smoothly, so no dark dashes show where a
  garment's folding regions meet (a region's index read at the pixel passes through every region's number between two
  corners). The folds and whiskers fade where their phase runs over 1.5 to 3 times faster across the surface than one
  wave a wavelength (from the pixel's derivatives in the rest space), so regions measuring `along` from their own joints
  draw no fine stripes where they meet in a triangle.
- `daedala/character/quadruped`: a four-legged animal's motion as a function of time and a seed, so a page can show any
  moment: a plan made once from activities (sit, stand or lie at a place facing a way; go somewhere; visit a point held
  out and come back; lie down after turning round on the spot and doze) and any moment's pose from it. Gaits as each
  leg's phase and duty with the stride's rate by speed (a lateral-sequence walk, a trot in diagonal pairs), the cycle
  advancing with the distance covered and on until the last feet land; every foot planted under its hip at mid-stance
  and fixed until it lifts, rolling onto its toes as it pushes off; routes that never turn tighter than a radius
  (Dubins), slower round tight turns and stepping more often while turning. Postures from the trunk's pitches and where
  the feet go, and the changes between them in the animal's own order (lying down front first, the back sloping down to
  the front for a moment; up from a sit hind end first, the forepaws staying where they are). Habits by mood: breathing
  (a sigh now and then asleep), panting in bouts with the jaw open and the tongue out, licking the lips, blinking, eyes
  shut asleep, the head tilting and turning to what it is offered and to sounds, the ears perking and turning, the
  tail's sweep and a sleeper's thump, a paw lifted and set down, a dozing animal's twitches. `createQuadruped`,
  `dubins`, `poseFromFrames`, `frameXY`, `LEGS`.
- `daedala/character/quadruped`: habits `glanceEvery` may give seconds by mood (`{ eager: 4, content: 12 }`),
  `glanceMin` (the least hold between glances, 0.6 s by default) and `glanceStay` (how likely a glance keeps to what it
  watches); an event's `point` may be a function of the time (a sound that moves: the head follows the one who got up);
  `pose` returns `gaze` (`{ yaw, pitch, tilt, focus, near }`, the head's own angles from the body); `spec.lookKernel`
  (the look's timing, below).
- `daedala/character/quadruped`: `pose(plan, t, { rate })`, the story's rate as a page plays it (story seconds a real
  second, default 1). Faster than life (a time-lapse) the animal's habits (glances, blinks, the ears' flicks and perks,
  tilts, licks, panting in bouts, the tail's wag and its bouts, the breath, a lifted forepaw, a dozing animal's
  twitches) run at the time the viewer sees (`t / rate`), its look's kernel and samples and the eases of its moods and
  of sleep are `rate` times as long in story time, and its actions keep to the story (played at 18x with a rate of 1, a
  turn of 0.3 s of the story lands in one frame and the tail wags at 36 Hz). At a given rate a pose is a function of the
  time alone.
- `daedala/character/quadruped`: the head follows its look as a dog's does. The raw look (what it takes, what it heard,
  what it glances at, its rest) is read every 1/30 s over the last 0.75 s and averaged under a kernel (a 0.32 s bell and
  a 0.75 s one, 65/35), in angles from the body as it is now: a change of what it looks at is a quick turn whose speed
  rises and falls in a bell, most of it in about a quarter of a second; a moving thing is followed a little behind, not
  held to its every jiggle; the pose stays a function of the time (seeking and playing agree). `attention(t)` is asked
  for those past moments, so it must give the points as they were then. A look beyond the neck's reach eases onto
  `look.yaw` and, further round, fades toward rest (judged from the body as it was at that moment), so a thing passing
  behind the dog never throws the head from one side to the other, and a sound or a glance never switches it in a frame.
- `daedala/character/quadruped`: dropping off to sleep eases over two seconds (the lids, the ears laid back, the head
  laid down, the breath slowing with its phase carried on, the relaxed carriage and the small movements fading), and
  waking in what follows over half a second; the ears ease from one mood's set to the next; a tilt keeps going if the
  mood changes and one begun before the last has ended adds to it, with quintic ramps; the ears' perk is the last two's;
  the tail's bouts ease from one strength to the next, and it lifts with how far the animal is moving. The head's small
  movements drift more slowly (0.13 and 0.17 Hz).
- `daedala/character/quadruped`: the tail's wag rate, sweep, bouts and carriage, how hard it pants and the lids' set
  ease over a second from one mood to the next (the wag's phase carried on); lying down the tail goes over to its lying
  shape as the hindquarters go down; licks, panting bouts and the tail's bouts that overlap take over from each other
  without a jump; the base of the tail hangs from the croup at most to straight down; a lifted forepaw, a lick and
  chewing start and end at rest.
- `daedala/character/quadruped`: nothing jumps in a frame on the move or between postures. The path is carried on past
  its ends, so the heading is never read along a chord shortened to nothing; the heading eases from the one it starts
  with and onto the one it ends with and is read along a long chord, so the turning rate eases where an arc meets a
  straight; the speed along the path is carried smoothly between its centimetre samples; the spine's bend eases onto its
  limit. A sit after a walk starts from where the walk left the body; a resting animal's weight shifting fades out and
  in round a move; lying, the slope under the body and the rest a look returns change with how far down it is; the
  trunk's bow lying down starts and ends at rest. Getting up from a sit the tail keeps to its own side; a tail kept
  above the ground comes off it and down onto it without a jolt, its heading never read off a direction pointing nearly
  straight down; the panting after a move carries on as the next one starts, and the jaw eases into chewing.
- `daedala/character/quadruped`: `spec.carriage`, `spec.headIdle`, `spec.tailRest`, `spec.tongueLoll` (each tongue
  bone's bend fully out) and `habits.tongueSway`.
- `daedala/nodes/fur`: fur for any furred creature in a page. `furRoots` samples strands over any skinned mesh by area and
  density, with the grooming (the way the hair lies, its length, its lift, its density) and the colour from root to tip
  given as maps per vertex or as fields, a hair mask per triangle, strands placed by hand (whiskers), longer guard hairs
  and locks (each tip drawn toward its lock's centre, each lock a shade lighter or darker). `furStrands` draws them on the
  GPU in one draw: ribbons turned to the camera, tapering, skinned with the body's bones, drooping with their length,
  stirred by the wind, never thinner than a pixel (and that much fainter), so silhouettes break into hairs; a level of
  detail is a count, the strands widened as they thin out. `HairLightingModel` lights hair as Marschner's three paths (a
  white highlight toward the root, a coloured one toward the tip, and the light through the hair that makes a backlit coat
  and ears glow) over a soft diffuse, dimmed deep in the coat; `furBaseMaterial` lights the skin under the fur the same
  way along its grooming.
- `daedala/nodes/fur`: `furBaseMaterial({ streaks })` and `hairStreaks`: the coat's grain drawn on the skin under the
  strands (streaks along the grooming, in its colour and its sheen, faded out where narrower than about a pixel);
  `HairLightingModel` takes a sheen from the sky's light (a black coat has no colour of its own to show it by).
- `daedala/nodes/fur`: `furStrands` takes `shadows` (default off: the strands' own shading carries their self-shadowing)
  and `shading` ('fast', in sine space, the default; or 'full'); `hairSpec` scales a hair material's highlights (the
  skin under the fur hardly shines); a hair seen end on does not glow.
- `daedala/character/dog`: the muzzle furred to the nose leather (hair from 7 mm at the stop to 2.4 mm at the leather,
  dense enough to cover the skin); where the head's throat and the neck's top slide past each other, both grow hair.
- `daedala/character/dog`: the flews (`flewsL`, `flewsR`, `FLEWS`): a thin flap from the corner of the mouth round under
  the nose, hanging over the lower lip, haired outside with a black lining; the slit's corner closes in a fold.
- `daedala/character/dog`: the lower jaw in section a U (the jaw's two bodies meeting at a small chin), its edge rising
  toward the front, so the muzzle's depth falls from the stop to the nose; the throat under the jaw leaner.
- `daedala/character/dog`: the tongue a flat blade (`TONGUE_SHAPE`): a lens in section, grooved down its top, narrow in
  the jaw and between the canines, a rounded tip; lolling (`spec.tongueLoll`) it slopes onto the lower lip, drapes over
  it and curls its end forward, swinging with each pant (`habits.tongueSway`).
- `daedala/character/dog`: each piece's `thin` (0..1: how thin the tissue is, for light through it): the tongue's edges
  and tip, the ears' leather toward the rim and the tip.
- `daedala/character/dog`: the `muzzle` proportion draws the muzzle out or in ahead of the stop only, the skull and the
  eyes in it unmoved.
- `daedala/character/dog`: whisker pads, the whiskers' roots found on the skin; slimmer forearms; compact paws with arched
  toes, clefts, short nails and a larger carpal pad; short hair down the front of the forelegs, feathering behind; ears
  relaxed back asleep, keeping their shape; the lids' hair lying back; irregular lip papillae.
- `daedala/character/dog`: breeds. `DOG_BREEDS` (`german-shepherd`, `labrador`, `border-collie`, `husky`): each its
  proportions, its coat (length, pattern, colours), its ears and tail, and what it should measure (the FCI standard's
  ratios where it gives them, anatomy's elsewhere); `dogBreed(name | { mix: { name: weight } }, overrides)` blends
  breeds by weight (numbers, colours, the ears' fold, the tail's carriage) and takes any proportion, `hair` or `coat`
  key over them. `dogMeasure(body)` measures a built dog from its side silhouettes, its vertices and its joints
  (withers, trunk, chest, head length, skull to muzzle, skull breadth, stop, muzzle depths, the eye's place and angle,
  the neck's carriage, length and depth, the ears, the tail); `dogSilhouette(body, { view })` gives the outline. As
  measured (at `detail: 0`):

  | breed | withers | trunk | chest | head | skull : muzzle | ears | tail |
  |---|---|---|---|---|---|---|---|
  | german-shepherd | 0.59 m | 1.14 | 0.48 | 0.43 | 0.99 | erect | hanging |
  | labrador | 0.56 m | 1.09 | 0.46 | 0.44 | 1.1 | dropped | otter, held out |
  | border-collie | 0.52 m | 1.15 | 0.47 | 0.43 | 1.03 | semi-erect | low, swirling up |
  | husky | 0.56 m | 1.13 | 0.51 | 0.42 | 1.0 | erect | curled over the back |

  (trunk, chest and head as shares of the withers.) Further proportions, each the reference's own by default: `chest`
  (depth), `skull` (breadth behind the stop: the eyes and ears set apart with it), `muzzleWidth`, `muzzleDepth`, `stop`,
  `neck { length, carriage (degrees), girth }`, `eyes { angle }`, `ears { width, fold (0 erect, 0.5 the tip folded
  forward, 1 dropped beside the head) }`, `tail { length, girth (thick at the root), carriage, curl }`;
  `dogProportions()` fills them in. `dogCoatPattern(spec)` (`COAT_DEFAULTS`): a base colour, a saddle, sable over the
  nape, a mask fading from the nose up the bridge and round the eyes (no line), a cap with goggles, tan points, white
  (blaze, collar, chest, belly, socks, the tail's tip, a pale face), paler undersides, all with soft edges; its
  `earEdge` colours the ears' edges. `dogCoatTip(spec)`. `dogMotionSpec` moves a dropped ear only a little of what it
  moves an erect one.
- `daedala/character/dog`: the face from the front a wedge: the muzzle narrower over the bridge and wider at the lips,
  the upper lips flaring beside a smaller nose leather, fuller cheeks, the neck's top no wider than them; the mask by
  value (`mask.brown`, `mask.vary`: near-black at the nose and lips, browner over the bridge's top and round the eyes,
  lighter on the cheeks), with lighter hairs through it (`tips.grizzle`); a short coat short all over and lying closer,
  over a smoother body; dropped ears with a thick rolled edge and a heavy fold. `dogMotionSpec`: `carriage` (the nose a
  little lower than the gaze, the eyes making up the rest), `headIdle` (small movements of the head while it holds
  still), both fading as the muzzle reaches something near; `tailRest` (a tail curled or carried at rest keeps that
  shape as it moves); a lower neck standing and sitting.
- `daedala/character/dog`: the head's stop at the inner corners of the eyes (the forehead a ramp to it, not a bulge over
  them), a deep muzzle and chin tapering moderately, the throat and the neck behind the jaw filled, the ears set well
  back; ears are built along a bent centreline (folded at the tip, or dropped and lying beside the head, the leather
  flattening as it drops).
- `daedala/solvers/body`: `cuts`, shapes carved out of the skin after the blend (a mouth's slit, an eye's socket,
  nostrils), their walls tagged with each cut's own `tag` or `cutTag`.
- `daedala/solvers/body`: a cut's `soft` (metres) rounds the edge it leaves over about that width (a smooth maximum), as a
  lip's edge is round, instead of a sharp edge that the grid shows as steps where the cut is not square to it.

### Changed

- `daedala/character/dog` is made again: a dog built from proportions (`DOG_PROPORTIONS`, `dogJointsFor`: height,
  length, legs, girth, bone, head, muzzle, ears erect, half-folded or dropped, tail) on a reference dog of 0.58 m at the
  withers, with a fuller skeleton (two neck bones, a jaw and a four-bone tongue, ears of two bones, eyes, upper and
  lower lids, shoulder blades, pasterns and paws, six tail bones). `dogBody` builds the trunk and legs from shapes on
  the bones, the head finer with its mouth cut between the lips and sockets for the eyes, paws with toes, pads, nails
  and dewclaws, cupped ears, eyes with a cornea, lids that close, a tongue and teeth; each vertex with its tag, the
  coat's colour from the caller's pattern (`coat(p, n, tag)` on the reference dog, so a pattern means the same on any
  proportions; `dogCoatPlain`, `dogSkinColor`, `coatNoise`), the fur's grooming (back along the spine, down the legs,
  whorls at the elbows and flanks; short on the face, longer in the ruff, the britches and the tail) and how much it
  moves with the breath. `dogFur` samples its fur and whiskers with `nodes/fur`. `dogMotionSpec` and `createDogMotion`
  give `character/quadruped` a dog's roles, gaits, postures and habits. `dogJoints`, `poseFromJoints`, `dogParts`,
  `dogTongueParts` and `dogCoat` are gone, and `dogSkeleton` takes proportions (or joints) with joints and bones of its
  own (the joint `muzzle` is `snout`, the bone `tail` is `tail0`). The face: a nose leather of its own (its plate, the
  wings round the nostrils, the nostrils and the groove down its middle cut in, dark inside), a muzzle that is a wedge
  in section with flat cheek planes, the mouth's corners on bones of their own (`face.smile` says how far a panting dog
  draws them back), gums with the teeth set in them, almond eyes whose lids meet when shut (`LID_OPEN`, `LID_TRAVEL`,
  `LID_CORNER`), cupped ears with an occluded bowl (a per-vertex `ao`). A lying dog rolls onto a hip, one hind leg out
  to the side and one folded under (postures' feet may differ by side: `feet.hind.L`, `feet.hind.R`), its tail down
  along the ground and curled round (`tailCurl`); its ears give and twitch awake (habits `earGive`, `earTwitchEvery`).
  Where pieces overlap, the coat's pattern and grooming go by the body's own surface, so no seam shows. The head is
  modelled again from a dog's anatomy: a wedge from above (the skull across the cheekbones about 1.6 times the muzzle's
  width at the stop and 2.3 times near the nose), a clear stop under the forehead, brows over the eyes, cheekbones and a
  cheek that runs forward into the corner of the mouth, a muzzle tapering in width and depth to the nose; the eyes set
  deeper, the lids' outer surface no higher than the face round them, the hair round the eyes parting (short, pointing
  away). The ears have a rounded tip (`EAR_SHAPE`: width, tip, wrap, fold), a thick base standing in a muscular cushion,
  the inner edge rolled in low down, ridges low in the bowl, fur fringing their edges, and pale hair growing out of the
  lower half of the bowl (inner-ear triangles grow hair now, with a finer down higher up). The mouth's slit follows a
  lips' line that dips under the flews and rises into the corners (`lipLineY`), its edges round; the upper canine is
  long and curved back with the lower in front of it, small incisors sit behind the lips, spaced premolars and the
  carnassial under the flews, gums show only at the mouth's walls, the lower lip has its papillae (piece `lipEdge`), a
  dark wall that stretches as the jaw drops closes the back of the mouth (piece `mouthBack`), and the tongue is narrow
  where it passes between the lower canines and broad beyond them.
- `daedala/character/motion`: a long thing carried by its handle (a roasting fork, `hold: 'stick'` and longer than
  `STICK_LONG`) points ahead and up (`STICK_UP`, about 30 degrees) from the hand at the hip, from over the thigh seated
  and from past the knee squatting or kneeling: hung from a relaxed hand, it pointed at the ground, the tines and the
  hot dog on them dragging there through a walk. Seated, it is held further along the thigh as the trunk leans forward
  over it (`STICK_LEAN`), and getting into or out of a chair its standing carry is taken from where the shoulder is over
  the hips with the trunk upright.
- `daedala/character/rig`: the hip's extension limit is 30 degrees (was 25): a trailing leg at a sharp turn reaches its
  foot.
- `daedala/character/motion`, eating: each bite brings the food's end to the lips (its tip just in front of the mouth,
  its line under the upper lip), the hand holding it out along a line from the mouth that the arm reaches with the wrist
  well inside its bend and the forearm's twist, the hand and the food clear of the face's front and of a hat's brim or a
  cap's bill (`biteHold`, once a bite, from the face as the bite begins); the hand rises to it from its rest (the first
  bite from where it drew the food off the tines), stays from 0.4 to 0.48 of the bite and draws away along the food's
  line. Off a fork the food is reached for as the fork comes up and taken nearer its end deeper on the tines
  (`EAT_HOLD_AT`), so the end out at the tines' tip is held out from the fingers to be bitten (taken by its middle, the
  fist came up over the mouth and hid it). The mouth is the lips' bones' middle carried with the head (or
  `MOUTH_FROM_EYES` from the eyes' middle on a face without lip bones), and `frame.face` its forward, up and left, both
  as the head was at the end of the last frame (the head turns after the arms); `extra.mouthAt(world, rig)` is now given
  that world. Held at the chin with a fixed turn, the food came up to the forehead under a hat's brim with the mouth
  open at nothing. The fork the food came off is carried on as a long thing is carried by 0.36 of the meal (laid on the
  ground, it was swung up in a frame as the next action took it), and while eating both hands are held where the body
  has them, so the trunk no longer reaches for them (it bent and straightened by steps, the shoulders jumping several
  centimetres a frame and a fork's tines with them).
- `daedala/character/motion`, `stretch`: the arms go up and out by the sides of the head, the elbows bent out to the sides
  (`STRETCH_UP`, `STRETCH_OUT` of the arm's length over and out from the shoulder, bowed out `STRETCH_BOW` on the way),
  fisted, the palms in toward the head and back, the trunk not bending for them. Straight up from the lap with the palms
  in, the hands passed open across the face and met over it in a triangle, the palms to the front: a gesture.
- `daedala/character/ik`: `solveDLS` holds a variable that its step would take past a bound at that bound and solves the
  step again for the rest. Clamping the whole step afterwards left it no longer downhill: every step was refused and a
  reach stalled at the first bound it met (a standing toss 0.4 m short).
- `daedala/character/motion`, reaching and setting down: the belly folding onto a thigh is measured against the thigh
  beyond the hip (from 40% of the way to the knee): the hip's own flesh counted as the trunk in the thigh and held every
  kneeling or squatting reach 15-20 cm short. A piece's grip is chosen with the shoulder where the reach will bring it,
  a stick not yet in the placing hand may be taken end for end, and the last of the way in the piece pivots in the
  fingers about where they hold it (at most 35 degrees; the hand's target carries `settle: { id, pose, w, u0, u1 }`)
  while the wrist is brought to where the fingers then hold that point at its place: it is let go exactly where it goes,
  nothing left to slide. A thing carried in a hand no longer drives the trunk's reach (its place follows the body, so
  the bend fed itself). A toss from standing is let go from a standing reach at about hip height; one from further than
  0.45 m is held pointing at the fire, the end it is held by toward oneself, and turns to how it lies in its flight.
  `hazard.mode` `'drop'` sets the piece down on its place by hand (it was let go 5 cm over it, through the pieces it
  leans on).
- `daedala/character/motion`: up from a squat or a knee hips first, on an even rise (a cubic ease: its peak speed half
  again the mean, not nearly twice), the trunk over the feet until the legs finish. A hand's target may say where its
  elbow goes (`pole`); scratching the nape or the temple the wrist is a hand's length off it, the elbow up and out for
  the nape and out and a little down for the temple (the forearm crossed the chest). Eating off a fork longer than 0.8
  m, the hand slides up its shaft while the hot dog is taken off and back down to the handle as the fork goes to where a
  long thing is carried; `frame.gripAlong(id)` says where along a held thing the hand is, and every change of hold
  (`regrip`, `settle`) carries its window (`u0`, `u1`) for a page to replay in turn.
- `daedala/character/motion`, bundles and tosses: kneeling, a bundle in one hand is held lying forward with its loose
  ends out in front; a stick taken from it for a toss is taken by the end that sticks out, away from the body; blowing
  on a fire from one knee, the hand on the raised knee's side is braced inside it. `hazard.clear(piece, pose, t)`, when
  given, says whether a piece let go there would be in what is already in the fire: a toss is then held pointing at the
  fire and tipped up until it is clear, and a `'drop'` piece too hot to set down by hand is let go straight over its
  place, as little above it as clears what is there. Resting and fidgeting hands sit on the thighs and knees, not in
  them (the lean rests the elbows on the thighs' outer sides; rubbed hands touch, not overlap).
- `daedala/character/motion`, blowing on a fire: after the last of several blows the braced hands come up off the ground
  over the last 38% of it (`BLOW_OFF`; they came up at 3 m/s).
- `daedala/character/motion`, gathering and tossing: sticks taken in one grab are drawn together in the closing hand as
  it lifts (side by side along the one taken by its middle: none left hanging where it lay; a target's `regrips` carries
  each one's window (`u0`, `u1`) for a page). With both hands each takes the end on its own side, nearer the middle when
  squatting, so the arms come down between the knees. A short toss is let go lying as it will lie, drawn back along its
  own line toward its outer end until the hand is out of the heat, when that end points back at the thrower; a `'drop'`
  piece may be let go straight over its place where the hand takes no more than `hazard.peak` for that moment. Hands
  resting on the thighs sitting down or rising sit on top of them (`seat.hands`' `above`), the elbows out; squatting,
  the forearms rest over the knees with the elbows out beside them.
- `daedala/character/motion`, taking one stick from a bundle in the other hand: that hand holds the bundle out toward the
  middle, a little up, at least a third of a metre in front of the shoulders, and pushes the stick out along itself
  until the two hands' grips are `TAKE_GAP` (14 cm) apart; a hand's way from one side of the body to the other bows
  forward (`HAND_ROUND`). Before, the taking hand crossed close in front of the belly to the bundle at the far knee, the
  forearm through the chest, and could close on the stick where the other hand already held it. A stick taken to be
  tossed starts its swing from where it was taken (it jumped part way to the wind-up the frame it changed hands).
  Kneeling, a thing in the hand on the side of the knee that is down rests on its own side in front of the knees. A
  lying tinder bundle is taken from above like a round stick.
- `daedala/character/motion`, the hands' pace: a hand an action moves goes no faster than a quick reach (`WORK_SPEED`
  2.4 m/s, `WORK_TURN` 20 rad/s, about the posture's own pelvis, the place and the turn each to its own pace), held so
  both before the trunk's reach and again after its target is moved out of the body and off the legs; a toss's swing and
  follow-through, a piece being set down and a hand braced on the ground or an armrest go as they must. Before, a phase
  that began somewhere new jumped the hand there (up to 36 cm in a frame), and a target moved off a thigh flicked to its
  other side. A hand that has set a piece down goes back to rest over the last 22% of the place (it went in the last
  tenth, 6 m/s). The bow forward of a hand's way across the body is judged about the posture's pelvis and grows with how
  far the two ends lie to either side; judged about the chest, which the reach moves, it switched on and off every
  frame, the hand flicking 30 cm and back.
- `daedala/character/motion`, picks: a lying tinder bundle is drawn into the palm as the hand closes on it; squatting or
  kneeling, a split or log in both hands is held past the knees (`TWO_LOW_FWD`, `TWO_LOW_UP`; a log lifted straight
  there, a split by way of the chest) and an armful further out (`ARMFUL_LOW_FWD`), clear of the thighs and the bowed
  face; the knee on the side of a hand reaching down in front of its own foot opens further (`CROUCH_SPLAY_OWN`); sticks
  gathered into a hand that already holds some are brought to it where it rests (`GATHER_BESIDE`); taking from a bundle,
  the hands' grips are 14 cm apart along the stick (`TAKE_GAP`); a hand going out to a hand-over rises over the thigh it
  rested on (`HANDOVER_RISE`); squatting, a prop put back comes down onto where it rests from higher and from its own
  side (`PROP_ABOVE`: the forearm came down over the thigh); setting off with wood in front, or sitting down into a
  chair, is for the caller to keep the head with the body (a hat's brim swung into the arms).
- `daedala/character/motion`: `skewer { prop, food }` loads a roasting fork crouched: the fork's hand slides up the
  shaft and holds the tines out in front, the other hand takes the food from where it lies, lines it up with the tines
  and pushes it on (its middle 7 cm from the tip), lets go, and the hand slides back down to the handle (before, the
  food appeared on the fork). The fork is swung out to where it is held and back about the hand that holds it, and held
  out turned about its shaft, once, by the least turn that keeps the twist the forearm holding it needs within
  `FORK_TWIST` (60 degrees; `rollWithin(asked, limit)`). The performer's `objNow(id)` gives where a held thing is now.
- `daedala/character/motion`, resting on the legs: a hand resting on a thigh (seated, a bundle on a knee, the lap) is
  placed on the thigh's own surface by its section; a hand's target, with its forearm's wrist half, is kept off the legs
  with the hand turned as it really was a frame ago (its knuckles dipped into the thigh while its wrist was clear); a
  hand back from a hand-over swings out round its own knee. Squatting to reach down in front, the knees open a little
  (at a body's pace), so the chest goes down between the thighs. Kneeling, the hand beside the thigh that is down rests
  off its outer surface, and (away from a fire's heat) a bundle on the raised knee's side rests with the forearm along
  that thigh. At each release point a toss's last candidate is the piece already lying as it will lie (its flight sweeps
  nothing).
- `daedala/character/motion`: a piece taken in both hands is taken from above with each wrist out on its own side, so
  the hands never cross as they lift it, however it lies (checked every 30 degrees round); a hand going up to the head
  for a fidget (the nape, the temple, the hat's brim) bows out round the side on its way, not past the face, the neck or
  a ponytail.
- `daedala/character/motion`: sitting down, the settling back runs on into a seated action after it (a wait, a fork held
  to the fire, a meal); a hand holding something (a roasting fork) goes on carrying it, sitting down or getting up, and
  only the free hands' armrests count as support (on the armrest, the fork swung round behind the chair); food eaten
  leaves the hand 1.5 s before the meal ends (`EAT_DONE`; carried on, it was a thing in each hand for the rest of the
  evening, and getting up it went to the knee instead of the armrest); seated with the ankles crossed, the legs go out
  only as far as they reach from the hips (`ANKLES_SPARE`: further, the hips came down through the seat to the feet, 22
  cm on a shorter figure); a thing taken in a hand-over is held in the fingers as the hand means to hold it (`take`:
  held where it happened to be against a hand whose wrist fell short of the hand-over's turn, a matchbox sat 14 cm off
  the hand all evening); a split or a log in both hands moves at a heavier pace (`WORK_SPEED_HEAVY`); getting ready to
  stand, a hand going from an armrest to a thigh lifts over it, and seated, the hands going to lean on the knees or to
  the lap go up over the thighs (`lifted`), the leaning hands 8 cm apart and a little higher over the knees (`LEAN_UP`).
- `daedala/character/motion`, squatting to reach low: the trunk keeps to how far from upright people hold it in a squat
  lift (`squatTrunk(h)`: 42 degrees with the hands 29 cm over the ground, 61 at 5 cm, after Kingma, Faber, Bakker and
  van Dieen 2006, Phys Ther 86:1091, fig. 4) while setting a thing down under 35 cm, the hips dropping up to 14 cm lower
  instead; and the head bows no more than 45 degrees below the level, the eyes looking the rest of the way
  (`SQUAT_HEAD_DOWN`). A hand at a fork leaning on a cooler put the trunk 70 degrees over with the face turned straight
  down and the hat at the knees.
- `daedala/character/motion`, a hand-over: each hand comes to the thing from its own body, turned the way it reaches
  (not the way the body faces), and holds the end nearer it (`HANDOVER_END`): reaching back over a shoulder for a
  matchbox held out from behind, the taker's hand came at it from the giver's side, into the giver's hand.
- `daedala/character/motion`, the gaze: the eyes and the head's spring move by angle about the eyes, the way round the
  front of the body, and by distance (`GAZE_NEAR`), not as a point in a straight line: a look that swapped from behind
  to in front went through the body and under the head, the head bowing toward the feet half way (a turn into a chair, a
  walk setting off the other way). Looking steeply up or down (`GAZE_STEEP`), where a bearing means little, it moves as
  a point.
- `daedala render`'s default file says how it was drawn (`-cam` or `-audit` in the view's place, then `-strip`, `-clip`,
  `-wire`, `-normals`, `-axes`), so a picture drawn one way never writes over one drawn another; `--size` takes whole
  pixels, `--checker` 1 to 1024 squares, `--frame` a negative number from the end, `--color` an attribute's name.
- package.json's subpath exports are `{ types, default }` (the file as before, and `types/modules.d.ts`).
- `daedala project thumbnail --from-page` takes the first of page.preview, page.dev and page.url that is not empty.
- Project trust: `page.preview` and `page.url` are part of a project's fingerprint and its trust review, beside
  `page.dev` (the addresses a page shot and a thumbnail from the page open).

### Fixed

- `daedala/character/motion`: a forearm no longer rolls over to the other side of its twist in a frame. A hand's target
  turned past the forearm's 85 degrees asked a twist that wrapped round at half a turn, and the forearm went from one
  limit to the other between two frames (the hand turning over: taking sticks from a bundle, a hand at rest, a
  hand-over). The twist asked is now followed round from frame to frame (`twistOnSide`, `TWIST_SIDE`): held at the limit
  on its side until it asks `hold` past half a turn, then taken over to the other side over `T` s and more, its speed
  bell-shaped; the re-solves that keep the arm clear of the body keep that side. Where keeping it so would turn the hand
  further into the body, where the hand works by the other (gathering an armful) and where it holds a prop or loads a
  fork (beside someone whose hands it cannot see), it goes over at once as before: turned over slowly there, it swept
  through the other hand and the cap's bill, and a fork's tines through a quarter of a metre. Warming the hands at a
  fire, the palms are turned `WARM_TURN` of the way out to their sides: square to the fire, the forearm was asked for
  half a turn, and as the hand turned now and then it rolled over and back. `character/ik`: `solveLimb` returns
  `twistAsked` (the twist the turn asked of the forearm or shin, before its limit); `setTwist(rig, pose, side, kind,
  twist, rot)` sets that twist and turns the hand as near `rot` as its limits let it.
- `daedala/nodes/vat`: drawn as a mesh, `vatNodes`' normal is decoded in the vertex stage and passed on as a varying.
  Read in a material's `normalNode` (as `createVatInstances` and the docs do), a soft animation's normal was decoded at
  each fragment's interpolated point index, a different texel every few pixels: striped shading.
- `daedala inspect` and `daedala render` cook with `--force` when it is given (they cooked from the cache regardless).
- A render gives back what it made on the GPU (its geometries, materials and textures) once its pixels are read: the MCP
  server, which renders again and again in one process, no longer grows with every picture.
- The repository's file-system inventory test sees a call after a spread (`[...readdirSync(d)]`); one such listing (the
  console's benchmark budgets) was not counted.
- `load`: a part's name (its node's, else its mesh's) is a string of at most 256 characters, as material and empty names
  are, and a name that is not a string is none (`mesh <n>`); the names the result keeps in its detail (parts, empties and
  their extras, materials) are counted against the node's limits (`GEO_LIMITS.chars`), so a small file that places one
  long-named mesh many times cannot make the result's detail large; its `parts` filter matches a name's first 256
  characters. Node and mesh indices must be whole numbers.
- The console's page address (and `daedala shot`) never serves a page whose dist is, or leads through a link into, a dot
  folder, `node_modules`, `.git` or `.daedala`; such a `page.dist` or `page.entry` is refused in `daedala.json`.
- `machine`: at most `MACHINE_LIMITS.bodies` (16,384) bodies, whatever they collide as; a body drawn only was not counted.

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

[Unreleased]: https://github.com/metavert-io/daedala/compare/v0.1.6...HEAD
[0.1.6]: https://github.com/metavert-io/daedala/releases/tag/v0.1.6
[0.1.5]: https://github.com/metavert-io/daedala/releases/tag/v0.1.5
[0.1.4]: https://github.com/metavert-io/daedala/releases/tag/v0.1.4
[0.1.3]: https://github.com/metavert-io/daedala/releases/tag/v0.1.3
[0.1.2]: https://github.com/metavert-io/daedala/releases/tag/v0.1.2
[0.1.1]: https://github.com/metavert-io/daedala/releases/tag/v0.1.1
[0.1.0]: https://github.com/metavert-io/daedala/releases/tag/v0.1.0
