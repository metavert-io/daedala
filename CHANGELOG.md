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
- `character/motion`, keeping limbs out of the body: a turn of the elbow or knee costs what it travels in the frame and
  an overlap under 3 mm is let be (a millimetre bought a 0.2 rad flick of the elbow, chasing a pinned hand's contact
  with the head from frame to frame); a precise hand's elbow turn goes on from the last frame's, a change paying for the
  elbow's travel (chosen afresh each frame it flipped between two near-equal turns, several centimetres at the elbow).

- MPM sand packs: below its contact density (the gathered density over the nodes it is at, 0.62 of packed) a grain carries no
  pressure, and from there it stiffens as it packs (fully at packed). A loose cloud dropped into a box settles to its packed
  density (within 8 %, `test/physics/sand-packing.ts`); before, the pressure each grain's arrival built was kept although
  its neighbours were apart, and it stood as a foam at about 15 % of it (a stream poured into a bucket filled the bucket).
  The column collapse still meets Lube et al.'s runout (2.75 m against 2.86).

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
