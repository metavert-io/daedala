# Changelog

All notable changes to Daedala are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [semantic versioning](https://semver.org/) with the 0.x rule: until 1.0, a minor version (0.2.0)
may change the stable interface described in the README, and a patch version (0.1.1) does not.

## [Unreleased]

### Added

- `character/skinmap`: coordinates on a hand's skin from a fitted skeleton (`handCoords`: along each finger from its
  knuckle to its tip, across it, its back or palm side; the back and palm of the hand), for shading nails and creases the
  mesh is too coarse for.
- `character/tailor`: the seams a garment really has (`lineAlong` a limb's side, `lineAround` the trunk, `lineThrough`
  points on the front, back or top, `smoothLine`) and the per-vertex field a material stitches from (`seamField`: signed
  distance, how far along, the edge distance, rows on one side or each).
- `character/headwear`: a band fitted round a head (`headBand`), a six-panel cap (`capMesh`: puffed panels, eyelets, a
  covered button, a curved bill with rows of stitching, the opening over its strap) and a wide-brimmed felt hat
  (`hatMesh`: crown creased, dented and pinched, a band, a bound brim curled at the sides, a sweatband, the stain line),
  each with its parts, seams and a function to push hair under the crown.
- `character/hair`: strand-edged hair cards (`strandAtlas`, `hairCards` grown from a scalp along a flow, `ponytail` with
  its tie), with tangents along the strands and how far along each point is; `turnCards` turns a ponytail's cards about
  its tie (positions, normals, tangents) for it to hang.
- `nodes/human`: `skinMaterial` options `subsurface` (light scattered by colour, transmission by thickness, an oily second
  lobe), `freckles`, `marks`, `beard`, `hands`, `debug`; `hairMaterial` options `tangents`, `along`, `soft` (lit along
  the strands with two shifted highlights, a blended edge pass); `HairNodeMaterial`;
  `eyeMaterial` option `sclera`; `clothMaterial` options `seamStyle: 'designed'` (stitches at designed seams only, per
  look `thread`, `threadWidth`, `stitch`, `rowGap`, `hem`, `edgeRows`), `stain`, `ao`, a `felt` look's `matted`, denim's
  whiskers and honeycombs from `body.hipX`/`crotchY`, `details` on any surface (`normal`) including `eyelet`s, and
  `shadowOffset` (shadows looked up out along the normal, for thin curved things like a brim) and `shadowLift` (light
  thin cloth lets into its shadows).

- `character/gait`: walking driven by the gait cycle's published joint-angle curves (`GAIT_NORMS`: hip, knee, ankle,
  pelvic tilt, obliquity and rotation, shoulder and elbow, after Perry, Winter and Kadaba; `norm`), steps and cadence by
  the walk ratio (`walkRatio`, `stepAt`), a short first step after an anticipatory shift of weight and a closing step
  (`planGait`), feet rolling over heel, ball and toes with the contact fixed, the swinging leg on the curves, the pelvis's
  height from the standing knee's curve, the thorax counter-rotating, the arms swinging (`gaitAt`); a walk measured as a
  laboratory would (`gaitAngles`, `compareGait`).
- `character/seat`: sitting down into a chair and standing up out of it in phases (Schenkman et al.), with or without
  armrests (`chairOf`, `prepareRise`, `sitState`, `riseState`, `hands`); backing in, each foot lifts only once the
  weight is over the other, and the hips follow a foot once it has landed.
- `character/idle`: breathing at 12-16 breaths a minute that varies, an aperiodic sway, and a seeded library of fidgets and
  shifts that never repeat back to back, all functions of time (`breathAt`, `swayAt`, `idlePlan`, `idleAt`, `FIDGETS`).
- `character/collide`: body capsules fitted to a clothed mesh (`bodyCapsules`, `posed`, `segSeg`), self-penetration in a
  pose (`penetrations`) and over a baked clip (`clipPenetration`, `worldFromLocal`), the centre of mass from Winter's
  segment fractions (`massCentre`, `SEGMENT_MASS`) and support polygons (`supportHull`, `insideHull`); thighs tapered
  to the knee as fitted (`radiusAt`); what is worn and hair (`extra`: a hat's brim and crown, a cap's bill, a ponytail
  hanging down and back from the face, or laid from its tie to a second bone with `b: { bone, at }`) on their bones,
  kept out of the arms.
- `character/hazard`: a hazard field from a baked grid (`hazardGrid`), the far-end grip (`farEndGrip`), a release outside
  a hot zone (`safeRelease`), exposure against peak and sustained limits with the thermal dose (`exposure`).
- `character/motion`: the performer walks with `character/gait`, sits and stands with `character/seat` (preparing in the
  last second seated; a turn to a chair finishes while backing into it), lives with `character/idle` in every wait over
  six seconds, keeps its balance over its feet (anticipating each lift), keeps its limbs out of its body when given
  `capsules` (hand targets moved onto the surface, elbows and knees swivelled smoothly from where they were a frame
  ago), places carefully into a `hazard` (far-end grip, low approach, release from outside the hot zone, a flinch back;
  `hazard.mode(piece)` may ask for `'drop'`, let go a few centimetres over its place where the heat allows, or
  `'none'`), moves a hand that a new action would start elsewhere over a third of a second instead of a jump, takes a
  leaning stick where its shaft is easiest to reach and slides the hand down to its handle, closes grips on an object's
  thickness where it is held (`profile`), and leads every look with the eyes (a gaze that the head follows, turning only
  as far as the head and what it wears stay clear of the hands, the arms as their own solve puts them and the legs; the
  limbs are kept out of the body after the head has turned, so the two never pull against each other, and the trunk
  straightens or turns off a hand or a working arm its bowed head would be on). Squatting, a bundle held in one hand
  rests past that hand's knee; a round stick lying on the ground is taken from above, palm down. Changing posture, the
  hands' rest and what they carry go from the one posture's place to the other's with the body, and a resting or
  carrying hand follows a jump in its place no faster than a hand moves; reaching low, the trunk may fold onto the thighs
  as far as the belly's soft fold. `ik.lookAt` takes an `eyePoint`.
- `character/face`: a face that lives, as seeded functions of time: blinks (about fifteen a minute, a fast close and a
  slower open, some double, some half), speech in syllables (open, wide, round and closed shapes at about four and a half
  a second, in phrases), smiles and brow raises while talking or listening, squints against light, smoke or heat, yawns,
  chewing and blowing (`faceAt`, `blinkAt`, `visemeAt`); the jaw and the lids as bones (`applyFace`); weights for
  MakeHuman's CC0 expression-unit targets as morphs (`FACE_UNITS`, `unitWeights`); the controls read back from a played
  clip (`faceFromBones`); a face's landmarks from its bones and mesh (`faceLandmarks`).
- `nodes/human`: faces close up (`skinMaterial`'s `face`, `age`, `male`: pores, age-scaled lines, colour by region, lips,
  the mouth's inside, wet lid rims and tear ducts, a clear-coat lobe on the T-zone), eyes with a limbal ring and iris
  fibres (`eyeMaterial`'s `irises`) under a clear cornea (`corneaMaterial`), blended brow and lash cards, hair cards
  with strand edges, a tongue (`tongueMaterial`); cloth detail as options of `clothMaterial`: seams with rows of stitches,
  folded hems and cut edges (`seams`), folds driven by the joints' bends (`wrinkles`), wear and dust by body region
  (`body`, `wear`, `dust`, `knees`), procedural indigo twill (`look: 'denim', procedural: true`), pockets, flaps,
  buttons, snaps, rivets, belt loops, plackets and flies (`details`), the inside drawn (`inside`); `bumpNormal`.
- `daedala/nodes/sunshadow`: cascaded shadows for the sun. `sunShadows(light, { camera, splits, mapSize })` is a shadow
  node (`light.shadow.shadowNode = node`) that keeps the light's own map for the far scene and adds small, sharp maps near
  the camera, one per slice of the view by depth: each the bounding sphere of its slice (the same size however the camera
  turns), placed on its own texel grid across the light (no crawling as the camera moves), its depth bias and normal offset
  in its own texels with the depth bias scaled by the slope, handed over to the next map over the end of its slice and to
  the light's own map after the last, which is snapped to its grid too and fades out at its edges. `base` gives the light's
  own map the same slope-scaled bias; `active` skips a map that could shadow nothing. Each map is a three.js ShadowNode, so
  a material's received shadow position and shadow work as before. Plain-JavaScript helpers (`sliceSphere`,
  `cascadeLayout`, `lightFrame`, `snapToTexels`, `cascadeBias`) are checked against brute force: every corner of a slice in
  its sphere and no smaller sphere on the axis, each hand-over inside the next sphere, the light's frame equal to its shadow
  camera's, and the maps moving only by whole texels across the light as the camera moves.
- `daedala/ground/marks`: `time`, each cell's story time when it was first marked (`when(t)` for the marks that follow,
  `walk(path, { t0, t1 })` timing each print by its distance along the path); `bake().time`. `daedala/nodes/ground`:
  `timeTexture`, and `pavedGround`'s `marks.time` and `marks.now`, so only the marks made by now show: prints appear as
  they are made and go when the story is wound back. Off by default, and the map's bytes are the same with it on.
- `daedala/solvers/campfire`: `solids: (x, z) => y`, fixed things the wood can fall against but not into (a fire ring's
  stones, a rock), as the height of their top surface. A piece that falls rests on them: a ball of its radius along its
  axis and out to its ends clears their surface, and where it would have to rise or lie steeper than it can it slides back
  toward the fire's middle; a piece resting on one counts it as a support. Without solids, or with none under a falling
  piece, every fall is exactly as before. Checked by a stick dropped half over a block: without the solid it lies through
  the block, with it it rests on the block's edge, clear by its own radius, its other end on the ground.
- `daedala/nodes/ground`: `pavedGround`'s `distant`, the relief past the march as shading, so nothing changes where the
  march fades out: the wind ripples carried on with their exact slope (faded where a ripple is narrower than about two
  pixels, the sand's ripple shade going to its mean there, so they never shimmer), an undulation of hummocks and scours
  too small for the mesh (`undulate` says where; two octaves of 0.77 and 0.32 m at a few millimetres by default), and the
  shadows toward the light by the march's own test on the stones as their mip level has them and on the ripples, as the
  ripples' mean where they are too fine to draw (checked: the same mean as drawn). Off by default: without it nothing
  changes.
- `cloth`: `tension`, pre-tension: the rest lengths shortened by a share, so a sheet pinned where it was laid out pulls
  taut between its holds (a tent's fly over its poles, a sail) instead of only sagging. Checked against a catenary: a strip
  5 % longer than its span hangs to the catenary's sag, and 6 % of tension pulls it nearly straight.
- `vat`: `normals: 'oct16'` stores a soft animation's normals at 16 + 16 bits (octahedral) in a second texel per point,
  within a hundredth of a degree of the source's, where the 8 + 8 bits in the offset's texel miss by tenths and band on
  smooth cloth; `daedala/nodes/vat` and `decodeRaw` read either. `detail.vat.normalError` reports the normals' error in
  degrees, and `stride` the texels a point.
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
- `daedala/nodes/ground`: `pavedGround`, ground with real relief close up: a tile of packed stones, sand grain, wind
  ripples and the marks left on the ground, found by marching the view ray through that height field (parallax occlusion
  in world space, refined between its last two steps, more steps near the eye) and shadowed by marching toward the key
  light (the sun, or a fire's point after dark); normals from the same field, the marks' by central differences so their
  outlines are curves; the stones kept by a density the caller gives (`stoneDensity`: noises at several scales, masks
  that thin it), pressed in where the ground is trodden, faded to their mean colour at the cover kept where they are
  smaller than a pixel; the tile's occlusion when it has one (fading with the stones that cast it); `stone(colour, S)`
  to change the stones by place, each by its own `S.stoneHash` (stones turned over on a path); `tintChroma` for the
  repeats' tints; `shadow.bias` against self-shadow acne at the stones' edges; the matrix's colour, ash and soot, and anything over it from the caller. With `stoneTextures`,
  `mapTexture` and `sampleMap`. Opt-in: nothing in nodes/ground that was there before changes.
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
  `paletteFrom`, stones drawn from a ground's own colour (its `value`, its greys' saturation).
- `daedala/ground/marks` (plain JavaScript): `createMarks`, a map of the marks people, animals and things leave: boot
  prints along each walk (heel and forefoot pressed in, lugs, the sand kicked back from the toe), alternating feet at a
  stride that grows with speed, each along its heading; crouches and kneels, paw prints, where an animal lay, feet's
  dents and scrapes, a box's footprint, a floor pressed flat, stakes in their heaps of sand, drag furrows, scuffs, a fire
  pit's ash blown downwind and the scorch round it. A print's depth is given, or comes from a weight on its area by
  Bekker's pressure-sinkage relation (`sinkage`, with Wong's soils in `SOILS`); `bakeMarks` makes one from data. Checked
  against a value worked by hand (dry sand, a 10 cm plate at 10 kPa: 10.27 mm).
- `daedala/ground/relief` (plain JavaScript) and the `microrelief` op: the small relief of ground people use: swells calm
  at a centre and growing outward, coppice mounds trailing downwind, hollows, rills down the ground's fall, placed clear
  of the sites and routes; on the sites the ground is the settled ground exactly. `reliefMaps` makes the windblown sand,
  rill floor, crust, trampled and leaf-litter maps a material reads; `braidedBed` a dry wash's bed of bars and low-water
  threads; `gradientNoise`; an `exposure` map of crests and hollows for a density. `test/physics/microrelief.ts` holds the
  sites flat and the mounds' sand in their lee.
- `daedala/nodes/litter`: `scatterLitter`, what lies loose near the camera as instanced meshes: pebbles (sunk by their
  size, coloured from a stone palette), twigs and bark chips, placed by a function, a density (`keep`), exclusions and
  sources (`aroundSources`: under shrubs, blown downwind; `annulus`), from one seeded draw; pebbles' `jitter` of
  saturation; `pebbleGeometry`'s `cuts` (planes through it: an angular clast).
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
- `daedala/character/quadruped`: a four-legged animal's motion as a function of time and a seed, so a page can show any
  moment: a plan made once from activities (sit, stand or lie at a place facing a way; go somewhere; visit a point held
  out and come back; lie down after turning round on the spot and doze) and any moment's pose from it. Gaits as each leg's
  phase and duty with the stride's rate by speed (a lateral-sequence walk, a trot in diagonal pairs), the cycle advancing
  with the distance covered and on until the last feet land; every foot planted under its hip at mid-stance and fixed
  until it lifts, rolling onto its toes as it pushes off; routes that never turn tighter than a radius (Dubins), slower
  round tight turns and stepping more often while turning. Postures from the trunk's pitches and where the feet go, and
  the changes between them in the animal's own order (lying down front first, the back sloping down to the front for a
  moment; up from a sit hind end first, the forepaws staying where they are). Habits by mood: breathing (a sigh now and
  then asleep), panting in bouts with the jaw open and the tongue out, licking the lips, blinking, eyes shut asleep, the
  head tilting and turning to what it is offered and to sounds, the ears perking and turning, the tail's sweep and a
  sleeper's thump, a paw lifted and set down, a dozing animal's twitches. `dubins`, `poseFromFrames`, `frameXY`.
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
  eyes in it unmoved (it used to stretch the whole head along itself).
- `daedala/character/dog`: whisker pads, the whiskers' roots found on the skin; slimmer forearms; compact paws with arched
  toes, clefts, short nails and a larger carpal pad; short hair down the front of the forelegs, feathering behind; ears
  relaxed back asleep, keeping their shape; the lids' hair lying back; irregular lip papillae.
- `daedala/character/dog`: breeds. `DOG_BREEDS` (`german-shepherd`, `labrador`, `border-collie`, `husky`): each its
  proportions, its coat (length, pattern, colours), its ears and tail, and what it should measure (the FCI standard's
  ratios where it gives them, anatomy's elsewhere); `dogBreed(name | { mix: { name: weight } }, overrides)` blends breeds by
  weight (numbers, colours, the ears' fold, the tail's carriage) and takes any proportion, `hair` or `coat` key over them.
  `dogMeasure(body)` measures a built dog from its side, front and top silhouettes and its joints (withers, trunk, chest,
  head length, skull to muzzle, skull breadth, stop, muzzle depths, the eye's place and angle, the neck's carriage, length
  and depth, the ears, the tail); `dogSilhouette(body, { view })` gives the outline. As measured:

  | breed | withers | trunk | chest | head | skull : muzzle | ears | tail |
  |---|---|---|---|---|---|---|---|
  | german-shepherd | 0.59 m | 1.14 | 0.48 | 0.43 | 0.99 | erect | hanging |
  | labrador | 0.56 m | 1.09 | 0.46 | 0.44 | 1.1 | dropped | otter, held out |
  | border-collie | 0.52 m | 1.15 | 0.47 | 0.43 | 1.03 | semi-erect | low, swirling up |
  | husky | 0.56 m | 1.13 | 0.51 | 0.42 | 1.0 | erect | curled over the back |

  (trunk, chest and head as shares of the withers.) New proportions, each the reference's own by default: `chest` (depth),
  `skull` (breadth behind the stop: the eyes and ears set apart with it), `muzzleWidth`, `muzzleDepth`, `stop`, `neck {
  length, carriage (degrees), girth }`, `eyes { angle }`, `ears { width, fold (0 erect, 0.5 the tip folded forward, 1 dropped
  beside the head) }`, `tail { length, girth (thick at the root), carriage, curl }`; `dogProportions()` fills them in.
  `dogCoatPattern(spec)` (`COAT_DEFAULTS`): a base colour, a saddle, sable over the nape, a mask fading from the nose up the
  bridge and round the eyes (no line), a cap with goggles, tan points, white (blaze, collar, chest, belly, socks, the tail's
  tip, a pale face), paler undersides, all with soft edges; its `earEdge` colours the ears' edges. `dogCoatTip(spec)`. `dogMotionSpec`
  moves a dropped ear only a little of what it moves an erect one.
- `daedala/character/dog`: the face from the front a wedge: the muzzle narrower over the bridge and wider at the lips, the
  upper lips flaring beside a smaller nose leather, fuller cheeks, the neck's top no wider than them; the mask by value
  (`mask.brown`, `mask.vary`: near-black at the nose and lips, browner over the bridge's top and round the eyes, lighter on
  the cheeks), with lighter hairs through it (`tips.grizzle`); a short coat short all over and lying closer, over a
  smoother body; dropped ears with a thick rolled edge and a heavy fold. `dogMotionSpec`: `carriage` (the nose a little
  lower than the gaze, the eyes making up the rest), `headIdle` (small movements of the head while it holds still), both
  fading as the muzzle reaches something near; `tailRest` (a tail curled or carried at rest keeps that shape as it moves);
  a lower neck standing and sitting.
- `daedala/character/quadruped`: `spec.carriage`, `spec.headIdle` and `spec.tailRest`.
- `daedala/character/dog`: the head's stop moved back to the inner corners of the eyes (the forehead a ramp, not a bulge
  over them), a deeper muzzle and chin tapering moderately, the throat and the neck behind the jaw filled, the ears set
  further back; ears are built along a bent centreline (folded at the tip, or dropped and lying beside the head, the
  leather flattening as it drops).
- `daedala/character/quadruped`: `spec.tongueLoll` (each tongue bone's bend fully out) and `habits.tongueSway`.
- `daedala/nodes/fur`: `furBaseMaterial({ streaks })` and `hairStreaks`: the coat's grain drawn on the skin under the
  strands (streaks along the grooming, in its colour and its sheen, faded where finer than a couple of pixels);
  `HairLightingModel` takes a sheen from the sky's light (a black coat has no colour of its own to show it by).
- `daedala/solvers/body`: `cuts`, shapes carved out of the skin after the blend (a mouth's slit, an eye's socket,
  nostrils), their walls tagged with each cut's own `tag` or `cutTag`.
- `daedala/solvers/body`: a cut's `soft` (metres) rounds the edge it leaves over about that width (a smooth maximum), as a
  lip's edge is round, instead of a sharp edge that the grid shows as steps where the cut is not square to it.

### Fixed

- `daedala/nodes/vat`: drawn as a mesh, `vatNodes`' normal is decoded in the vertex stage and passed on as a varying. Read in
  a material's `normalNode` (as `createVatInstances` and the docs do), a soft animation's normal was decoded at each
  fragment's interpolated point index, a different texel every few pixels: striped shading.

### Changed

- `character/rig`: the hip's extension limit is 30 degrees (was 25): a trailing leg at a sharp turn reaches its foot.
- `character/motion`: `run`'s `extraAt` may return `trunk: { pitch, flex }` (a lean from outside: back from a fire's
  heat, say), `face` cues for `character/face`, and `fire` for the idle life's warming hands.
- `character/ik`: `solveDLS` holds a variable that its step would take past a bound at that bound and solves the step
  again for the rest. Clamping the whole step afterwards left it no longer downhill: every step was refused and a reach
  stalled at the first bound it met (a standing toss 0.4 m short).
- `character/motion`, reaching and setting down: the belly folding onto a thigh is measured against the thigh beyond the
  hip (from 40% of the way to the knee): the hip's own flesh counted as the trunk in the thigh and held every kneeling or
  squatting reach 15-20 cm short. A piece's grip is chosen with the shoulder where the reach will bring it, a stick not yet
  in the placing hand may be taken end for end, and the last of the way in the piece pivots in the fingers about where
  they hold it (at most 35 degrees; the hand's target carries `settle: { id, pose, w, u0, u1 }`) while the wrist is
  brought to where the fingers then hold that point at its place: it is let go exactly where it goes, nothing left to
  slide. A thing carried in a hand no longer drives the trunk's reach (its place follows the body, so the bend fed
  itself). A toss from standing is let go from a standing reach at about hip height; one from further than 0.45 m is held
  pointing at the fire, the end it is held by toward oneself, and turns to how it lies in its flight. `hazard.mode`
  `'drop'` sets the piece down on its place by hand (it was let go 5 cm over it, through the pieces it leans on).
- `character/seat`: standing up, the trunk leans to about 45 degrees from upright at its most (`RISE_PITCH`, `RISE_FLEX`;
  it folded to 60 and more, the chest onto the thighs); sitting down, the lean starts once the feet have stepped back and
  the body turns round with them as they step (on one foot, turned out the old way, a lean along the new facing went off
  its edge).
- `character/motion`: up from a squat or a knee hips first, on an even rise (a cubic ease: its peak speed half again the
  mean, not nearly twice), the trunk over the feet until the legs finish. A hand's target may say where its elbow goes
  (`pole`); scratching the nape or the temple the wrist is a hand's length off it and the elbow goes up and out (the
  forearm crossed the chest). Eating off a fork longer than 0.8 m, the hand slides up its shaft while the hot dog is
  taken off and back down to the handle once the fork is laid to rest; `frame.gripAlong(id)` says where along a held
  thing the hand is, and every change of hold (`regrip`, `settle`) carries its window (`u0`, `u1`) for a page to replay
  in turn.
- `character/gait`: no planned step longer than four fifths of the leg (`STEP_MAX`); a slow walk over a long window takes
  more steps instead (a short walker's long step at a slow cadence left the trailing leg short of its pushing-off foot).
- `character/seat`: sitting down, the body turns round with the feet as they step back (a little with the first, the rest
  with the second), staying over the foot it stands on.
- `character/motion`, bundles and tosses: kneeling, a bundle in one hand is held lying forward with its loose ends out in
  front; a stick taken from it for a toss is taken by the end that sticks out, away from the body; blowing on a fire from
  one knee, the hand on the raised knee's side is braced inside it. `hazard.clear(piece, pose, t)`, when given, says
  whether a piece let go there would be in what is already in the fire: a toss is then held pointing at the fire and
  tipped up until it is clear, and a `'drop'` piece too hot to set down by hand is let go straight over its place, as
  little above it as clears what is there. Resting and fidgeting hands sit on the thighs and knees, not in them (the lean
  rests the elbows on the thighs' outer sides; rubbed hands touch, not overlap).
- `character/gait`: round a corner each foot lands on its own side of the last by at least `FOOT_GAP` (7 cm) across the
  heading the walker now has (offsets across each footfall's own heading alone could bring the feet in line).
- `character/motion`, gathering and tossing: sticks taken in one grab are drawn together in the closing hand as it lifts
  (side by side along the one taken by its middle: none left hanging where it lay; a target's `regrips` carries each
  one's stage for a page). With both hands each takes the end on its own side, nearer the middle when squatting, so the
  arms come down between the knees. A short toss is let go lying as it will lie, drawn back along its own line toward its
  outer end until the hand is out of the heat, when that end points back at the thrower (it slides in end first); a toss
  whose straight way in is clear (`hazard.clear` along it) is preferred; a `'drop'` piece may be let go straight over its
  place where the hand takes no more than `hazard.peak` for that moment. Hands resting on the thighs sitting down or
  rising sit on top of them (`seat.hands`' `above`), the elbows out; squatting, the forearms rest over the knees with the
  elbows out beside them.
- `character/collide`: `sections` (with `fit`): the limbs ('hand', 'forearm', 'upperarm', 'thigh', 'shin', or `true`)
  measured by direction round their axis, the outer layer's distance in 12 sectors in three bands along each, turning
  with the limb; `radiusToward(c, u, n)` and `pairDepth(A, B)`, which measures a pair where an arm meets a leg by their
  sections (and the rest by their radii, as before). A thigh's bone runs well behind its middle: a round capsule about it
  fell 2 to 5 cm short of a clothed thigh's front, where a seated hand rests, and the check passed hands sunk into
  the trousers. Checked on a thigh whose flesh lies in front of its bone: 11 cm in front, 3 behind, turning up as the
  hip bends; a hand laid on the round capsule's top is found 3 cm into it.
- `character/hazard`: `tossArc(from, to, T)`, a piece's free flight under gravity alone from where it is let go to where
  it lands T seconds later (its release velocity, speed, launch angle, the arc's height g T^2 / 8 over the straight line,
  a steady turn, and its pose at any moment), and `tossTime` (a drop from rest falls for sqrt(2 h / g)). Checked: the
  acceleration g straight down, the landing exact, the turn steady.
- `character/motion`, tosses: a piece let go short of its place goes on a free flight (`seg.rel`: `{ pose, T, tRel, v0,
  arc }`), the gentlest lob a hand gives (at most 4.5 m/s) whose whole flight is clear of what `hazard.clear` says is
  there, down to within its own thickness of its place; the hand winds up back along the throw's way over the ground
  and swings through the release with the piece's own speed across it, follows through and is snatched back. Before, the flight was whatever the
  caller drew (a line, or an arc up to 0.4 m high in 0.2 s, several times gravity). A drop from rest straight over its
  place falls for its own time.
- `character/motion`: `stow: [{ item, t }]` puts a held thing away (a matchbox into a pocket) instead of setting it
  down: the hand takes it to the trouser pocket over the half second before t (the pocket rides on the thigh, so kneeling
  with the knee up it faces up and out) and the hold ends at t. Before, a thing taken into a hand stayed there for the
  rest of the run, and a bundle later gathered into that hand was carried and turned as the box. A hand braced on the
  ground while holding something stays closed on it.
- `character/motion`, taking one stick from a bundle in the other hand: that hand holds the bundle out toward the middle,
  a little up, at least a third of a metre in front of the shoulders, and pushes the stick out along itself until the
  two hands' grips are a hand's width apart; a hand's way from one side of the body to the other bows forward
  (`HAND_ROUND`). Before, the taking hand crossed close in front of the belly to the bundle at the far knee, the forearm
  through the chest, and could close on the stick where the other hand already held it. A stick taken to be tossed
  starts its swing from where it was taken (it jumped part way to the wind-up the frame it changed hands). Kneeling, a
  thing in the hand on the side of the knee that is down rests on its own side in front of the knees. A lying tinder
  bundle is taken from above like a round stick.
- `character/motion`, tosses: release points to either side of the line to the thrower (`TOSS_AZIMUTHS`, within reach)
  are tried as well, and of the clear flights the one nearest an easy underarm lob is taken: launched at 40 degrees or
  less if any is, then the least speed, then the candidates' order. Before, the slowest clear flight from the line
  itself was taken, often a steep lob, and a toss whose way in from the thrower was blocked had none.
- `character/seat`: on their way between hanging at the sides and a chair's armrests the hands bow out round the thighs
  and a little up (`HAND_ROUND`, 6 cm); the straight way ran along the thighs as the hips bent.
- `character/motion`, the hands' pace: a hand an action moves goes no faster than a quick reach (`WORK_SPEED` 2.4 m/s,
  `WORK_TURN` 20 rad/s, about the posture's own pelvis, the place and the turn each to its own pace), held so both before the
  trunk's reach and again after its target is moved out of the body and off the legs; a toss's swing and follow-through,
  a piece being set down and a hand braced on the ground or an armrest go as they must. Before, a phase that began
  somewhere new jumped the hand there (up to 36 cm in a frame), and a target moved off a thigh flicked to its other side.
  A hand that has set a piece down goes back to rest over the last 22% of the place (it went in the last tenth, 6 m/s).
  The bow forward of a hand's way across the body is judged about the posture's pelvis and grows with how far the two
  ends lie to either side; judged about the chest, which the reach moves, it switched on and off every frame, the hand
  flicking 30 cm and back.
- `character/motion`, keeping limbs out of the body: each candidate turn of an elbow or knee also pays for its overlap
  halfway from the last frame, as playback blends two frames (less what the last frame had itself): a limb clear at both
  frames passed through the body between them.
- `character/motion`, tosses: kneeling or squatting, releases from higher over the place (`TOSS_LIFTS`, as far out as the
  low one) are tried too, so a stick that must come down over others in the fire goes on an easy lob from the chest
  rather than nearly straight up from the knee (a teepee's finger sticks: 71 to 40 degrees); a stick from a bundle is
  held by its other end when only that end can be dropped onto its place or thrown clear; a split or log tossed in both
  hands is held wider (`BOTH_SPREAD`: the upper arms came in against the waist).
- `character/motion`, `stow`: the hand goes to the pocket's mouth at the front of the hip, its fingers down along the
  thigh and tipped into it, and slides in as the thing goes (`POCKET_AT`, `POCKET_TILT`, `POCKET_IN`); it lay flat on
  top of the thigh near the knee. After the last of several blows the braced hands come up off the ground over the
  last 38% of it (`BLOW_OFF`; they came up at 3 m/s).
- `character/motion`, rests and fidgets: a hand at rest, or held somewhere by a fidget, is no further from its shoulder than a
  relaxed arm reaches (`REST_REACH`); out of reach (beside the thigh that is down, kneeling; to the fire seated) it was
  held straight and 6 to 15 cm short for minutes. Hands clasped in the lap rest side by side on the thighs' tops; with
  hair hanging down the back the head is scratched at the side, not the nape through the hair.
- `character/motion`, picks: a lying tinder bundle is drawn into the palm as the hand closes on it; squatting, a split or
  log in both hands is held past the knees (`TWO_LOW_FWD`, `TWO_LOW_UP`; a log lifted straight there, a split by way of
  the chest) and an armful further out (`ARMFUL_LOW_FWD`), clear of the thighs and the bowed face; the knee on the side of a hand reaching down in front of its own foot opens
  further (`CROUCH_SPLAY_OWN`); sticks gathered into a hand that already holds some are brought to it where it rests
  (`GATHER_BESIDE`); taking from a bundle, the hands' grips are 14 cm apart along the stick (`TAKE_GAP`); a hand going
  out to a hand-over rises over the thigh it rested on (`HANDOVER_RISE`); squatting, a prop put back comes down onto where
  it rests from higher and from its own side (`PROP_ABOVE`: the forearm came down over the thigh); setting off with wood in front, or sitting down
  into a chair, is for the caller to keep the head with the body (a hat's brim swung into the arms).
- `character/seat`: the hands' way to and from the armrests bows 10 cm out (`HAND_ROUND`; at 6 a hand still passed
  through the side of the thigh rising under it); sitting down into a chair with arms the hands stay on them to the end
  (they left them as the body settled back, over the thigh), the hand's root a little over the strap (`GRIP_LIFT`).
- `character/headwear`: a hat's brim has its thickness again: the underside lay on the top (its offset was side squared),
  so the vertex normals, shared by place, summed the two and pointed either way at random: a hard seam and ragged dark
  patches on the underside where the fire lit it.
- `character/motion`: `skewer { prop, food }` loads a roasting fork crouched: the fork's hand slides up the shaft and
  holds the tines out in front, the other hand takes the food from where it lies, lines it up with the tines and pushes
  it on (its middle 7 cm from the tip), lets go, and the hand slides back down to the handle (before, the food appeared
  on the fork). `objNow(id)` gives where a held thing is now.
- `character/motion`, resting on the legs: a hand resting on a thigh (seated, a bundle on a knee, the lap) is placed on
  the thigh's own surface by its section; a hand's target, with its forearm's wrist half, is kept off the legs with the
  hand turned as it really was a frame ago (its knuckles dipped into the thigh while its wrist was clear); a hand back
  from a hand-over swings out round its own knee. Squatting to reach down in front, the knees open a little (at a
  body's pace), so the chest goes down between the thighs. Kneeling, the hand beside the thigh that is down rests off
  its outer surface, and (away from a fire's heat) a bundle on the raised knee's side rests with the forearm along that
  thigh. A toss's last candidate release is the piece already lying as it will lie (its flight sweeps nothing).
- `character/motion`: a piece taken in both hands is taken from above with each wrist out on its own side, so the hands
  never cross as they lift it, however it lies (checked every 30 degrees round); a hand going up to the head for a
  fidget (the nape, the temple, the hat's brim) bows out round the side on its way, not past the face, the neck or a
  ponytail.
- `character/motion`, keeping limbs out of the body: a turn of the elbow or knee costs what it travels in the frame and
  an overlap under 3 mm is let be (a millimetre bought a 0.2 rad flick of the elbow, chasing a pinned hand's contact
  with the head from frame to frame); a precise hand's elbow turn goes on from the last frame's, a change paying for the
  elbow's travel (chosen afresh each frame it flipped between two near-equal turns, several centimetres at the elbow).
- `character/seat`: sitting down at a person's pace (`sitTiming(d, tail)`). Given time seated after it, the seat is taken
  at the end of the sit's own window (`SEAT_ON_LATE`) and the settling back runs on into what follows (`SIT_SETTLE`,
  1.1 s): about 2.4 s from the first step back to settled for a 1.5 s window (2 to 3 s in Kralj et al. 1990 and Ashford
  and De Souza 2000), the hips going down over about a second, easing in and slowing to the seat (Mourey et al. 1998),
  the trunk leaning about as far as it does rising (`SIT_PITCH`, `SIT_FLEX`: 41 degrees; it was 60 in 0.55 s, the head
  at the knees) and the head held nearly level, still in space as Mourey et al. found it (`SIT_HEAD`: the neck takes back
  70% of the lean). When one foot has only a little way to go (`PIVOT_MAX`, 9 cm), it turns on its ball where it stands
  while the other steps back, the weight over it the while, and the body turns over the step and a little after at a
  turn's pace; else the two steps back have a moment on both feet between
  them, the weight crossing from one foot to the other over it (straight from one step to the next, the weight was
  still over a foot as it lifted, and the hips swung 20 cm across in a tenth of a second). The hands reach the armrests
  by the time the hips are half way down; on and off a thigh, a hand lifts first, then goes over (`liftedWay`,
  `OFF_LIFT`). `sitState`, `hands` and `phasesOf` take the timing; without time after it, the sit is as it was.
- `character/motion`: sitting down, the settling back runs on into a seated action after it (a wait, a fork held to the
  fire, a meal); a hand holding something (a roasting fork) goes on carrying it, sitting down or getting up, and only the
  free hands' armrests count as support (on the armrest, the fork swung round behind the chair); food eaten leaves the
  hand with the last bite (`EAT_DONE`: carried on, it was a thing in each hand for the rest of the evening, and getting
  up it went to the knee instead of the armrest); seated with the ankles crossed, the legs go out only as far as they
  reach from the hips (`ANKLES_SPARE`: further, the hips came down through the seat to the feet, 22 cm on a shorter
  figure); the hat fidget takes the front edge of the brim or the cap's bill where the worn capsules have it, between
  finger and thumb (it aimed 10 cm over the head along the world's up); a pocket's mouth is on the thigh's front below
  the hip's crease, slid down the thigh past the trunk when the thigh is raised, the hand comes to it from in front and
  its fingers point the way the body faces, laid along the thigh and tipped into it (at the hip joint, pushed out of the
  pelvis, it was the side of the hip; down a raised thigh turned out to the side, the hand was turned back on its wrist
  and its fingers went 9 cm into the thigh); a thing taken in a hand-over is held in the fingers as the hand means to
  hold it (`take`: held where it happened to be against a hand whose wrist fell short of the hand-over's turn, a matchbox
  sat 14 cm off the hand all evening); a split or a log in both hands moves at a heavier pace (`WORK_SPEED_HEAVY`);
  getting ready to stand, a hand going from an armrest to a thigh lifts over it, and seated, the hands going to lean on
  the knees or to the lap go up over the thighs (`lifted`), the leaning hands 8 cm apart and a little higher over the
  knees (`LEAN_UP`).
- `character/motion`, keeping limbs out of the body: an elbow's (or a knee's) kept turn is bounded (`SWIVEL_LIMIT`) and
  a turn past the bound comes back at `SWIVEL_UNWIND` a frame from the last turn chosen (`swivelTurns(prev, kind,
  last)`). The bound used to grow with the turn the elbow had, measured from each frame's own solve: as a hand's target
  circled slowly through minutes of small contacts, the kept turn wound round 160 degrees and the upper arm came up
  beside the neck.
- `character/motion`, squatting to reach low: the trunk leans no further from upright than people hold it in a squat lift
  (`squatTrunk(h)`: 42 degrees with the hands 29 cm over the ground, 61 at 5 cm, after Kingma, Faber, Bakker and van
  Dieen 2006, Phys Ther 86:1091, fig. 4) while setting a thing down under 35 cm, the hips dropping up to 14 cm lower
  instead; and the head bows no more than 45 degrees below the level, the eyes looking the rest of the way (`SQUAT_HEAD_DOWN`). A
  hand at a fork leaning on a cooler put the trunk 70 degrees over with the face turned straight down and the hat at the
  knees.
- `character/motion`: a long thing carried by its handle (a roasting fork, `hold: 'stick'` and longer than `STICK_LONG`)
  points ahead and up (`STICK_UP`, about 30 degrees) from the hand at the hip, from over the thigh seated and from past
  the knee squatting; hung from a relaxed hand it pointed at the ground, the tines and the hot dog on them dragging there
  through a walk and a sit-down.
- `character/motion`: the hat fidget takes the brim or the cap's bill at its edge on the hand's side (`brimEdge(world,
  hf, side, toSide)`, `HAT_SIDE`), the hand coming up beside the head out to its side and back, waiting there until the
  head has come level (`HAT_LEVEL`: a face turned up to the sky comes level for it) and then in to the edge from beside the
  temple (`HAT_IN`), the fingers in over the top of it and the thumb under it, the elbow out. Taken from in front, the
  fingers pointing back at the head, the hand crossed before the eyes under the bill.
- `character/motion`, a hand-over: each hand comes to the thing from its own body, turned the way it reaches (not the way
  the body faces), and holds the end nearer it (`HANDOVER_END`): reaching back over a shoulder for a matchbox held out
  from behind, the taker's hand came at it from the giver's side, into the giver's hand.
- `character/motion`: the hat fidget's hand goes up beside the face at the brim's height (`HAT_FWD`, `HAT_LOW`, its way
  level whatever the head's pitch), the palm toward the head and the fingers loosely curled, turning palm down over the edge
  as the reach comes up, placed by where its pinch is: out to the side, up and back, and placed as if already palm down,
  it rose a hand's length over the head palm out, as a hand waves (22 cm over the bill under a face turned to the sky).
  Its target carries `pinch` (0..1), the finger and thumb closing.
- `character/motion`: the hat fidget's hand goes in to the brim's edge as soon as its reach is up (`HAT_WAIT`, then
  `HAT_CLOSE`), the finger and thumb closing as they come onto it: held out beside the brim a quarter second with the
  finger and thumb already shut, it hovered over the brim before it took it.
- `character/idle`: standing, the weight goes from one foot to the other again and again, onto the other foot each time
  (`idlePlan`'s weight track may repeat): it shifted once, and a figure waiting half a minute and more stood as still as a
  post after it.
- `character/motion`: seated, `makeWay` (0..1, a frame's extras) draws the feet back toward the chair (`MAKE_WAY`, 20 cm)
  while someone passes in front.
- `character/motion`, the gaze: the eyes and the head's spring move by angle about the eyes, the way round the front of
  the body, and by distance (`GAZE_NEAR`), not as a point in a straight line: a look that swapped from behind to in front
  went through the body and under the head, the head bowing toward the feet half way (a turn into a chair, a walk
  setting off the other way). Looking steeply up or down (`GAZE_STEEP`), where a bearing means little, it moves as a point.

- MPM sand packs: below its contact density (the gathered density over the nodes it is at, 0.62 of packed) a grain carries no
  pressure, and from there it stiffens as it packs (fully at packed). A loose cloud dropped into a box settles to its packed
  density (within 8 %, `test/physics/sand-packing.ts`); before, the pressure each grain's arrival built was kept although
  its neighbours were apart, and it stood as a foam at about 15 % of it (a stream poured into a bucket filled the bucket).
  The column collapse still meets Lube et al.'s runout (2.75 m against 2.86).
- `daedala/character/dog` is made again: a dog built from proportions (`DOG_PROPORTIONS`, `dogJointsFor`: height,
  length, legs, girth, bone, head, muzzle, ears erect, half-folded or dropped, tail) on a reference dog of 0.58 m at the
  withers, with a fuller skeleton (two neck bones, a jaw and a four-bone tongue, ears of two bones, eyes, upper and lower
  lids, shoulder blades, pasterns and paws, six tail bones). `dogBody` builds the trunk and legs from shapes on the bones,
  the head finer with its mouth cut between the lips and sockets for the eyes, paws with toes, pads, nails and dewclaws,
  cupped ears, eyes with a cornea, lids that close, a tongue and teeth; each vertex with its tag, the coat's colour from the
  caller's pattern (`coat(p, n, tag)` on the reference dog, so a pattern means the same on any proportions;
  `dogCoatPlain`, `dogSkinColor`, `coatNoise`), the fur's grooming (back along the spine, down the legs, whorls at the
  elbows and flanks; short on the face, longer in the ruff, the britches and the tail) and how much it moves with the
  breath. `dogFur` samples its fur and whiskers with `nodes/fur`. `dogMotionSpec` and `createDogMotion` give
  `character/quadruped` a dog's roles, gaits, postures and habits. `dogJoints`, `poseFromJoints`, `dogParts`,
  `dogTongueParts` and `dogCoat` are gone. The face: a nose leather of its own (its plate, the wings round the nostrils, the
  nostrils and the groove down its middle cut in, dark inside), a muzzle that is a wedge in section with flat cheek planes,
  the mouth's corners on bones of their own (`face.smile` says how far a panting dog draws them back), gums with the teeth
  set in them, almond eyes whose lids meet when shut (`LID_OPEN`, `LID_TRAVEL`, `LID_CORNER`), cupped ears with an occluded
  bowl (a per-vertex `ao`). A lying dog rolls onto a hip, one hind leg out to the side and one folded under (postures' feet
  may differ by side: `feet.hind.L`, `feet.hind.R`), its tail down along the ground and curled round (`tailCurl`); its ears
  give and twitch awake (habits `earGive`, `earTwitchEvery`). Where pieces overlap, the coat's pattern and grooming go by
  the body's own surface, so no seam shows. `nodes/fur`: `furStrands` takes `shadows` (default off: the strands' own
  shading carries their self-shadowing) and `shading` ('fast', in sine space, the default; or 'full'); `hairSpec` scales a
  hair material's highlights (the skin under the fur hardly shines); a hair seen end on does not glow. The head is
  modelled again from a dog's anatomy: a wedge from above (the skull across the cheekbones about twice the muzzle's width
  at the stop and three times at the nose), a clear stop under the forehead, brows over the eyes, cheekbones and a cheek
  that runs forward into the corner of the mouth, a muzzle tapering in width and depth to the nose; the eyes set deeper,
  the lids' outer surface no higher than the face round them, the hair round the eyes parting (short, pointing away). The
  ears have a rounded tip (`EAR_SHAPE`: width, tip, wrap, fold), a thick base standing in a muscular cushion, the inner
  edge rolled in low down, ridges low in the bowl, fur fringing their edges, and pale hair growing out of the lower half of
  the bowl (inner-ear triangles grow hair now, with a finer down higher up). The mouth's slit follows a lips' line that
  dips under the flews and rises into the corners (`lipLineY`), its edges round; the upper canine is long and curved back
  with the lower in front of it, small incisors sit behind the lips, spaced premolars and the carnassial under the flews,
  gums show only at the mouth's walls, the lower lip has its papillae (piece `lipEdge`), a dark wall that stretches as the
  jaw drops closes the back of the mouth (piece `mouthBack`), and the tongue is narrow where it passes between the lower
  canines and broad beyond them.

### Security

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

[Unreleased]: https://github.com/metavert-io/daedala/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/metavert-io/daedala/releases/tag/v0.1.1
[0.1.0]: https://github.com/metavert-io/daedala/releases/tag/v0.1.0
