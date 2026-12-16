# Daedala: Cities, economies, airfields, traffic and characters

What is in here: daedala/city (buildings, economy, harbours, airfields, traffic, churches, plumes), aircraft, dmath, gait, body, crowd, daedala/character/* (rigs, hands, motion, faces, clothes, hair). Read SKILL.md first; `daedala describe <op>` and `daedala catalog <name>` give the
settings and functions in full.

- **Harbours:** `daedala/city`'s `shoreCost` (land impassable, dearer near the shore and in shallows), `seaField` (Dijkstra
  from goals) and `seaRoute` (down the field, shortened without losing clearance, rounded, checked against land) route ships;
  give the cost grid structures in the water (piers) with a margin of more than half a cell's diagonal, past their heads
  too, or routes between cell centres clip their corners. `createBerths(berths, { gap })` books the earliest free window
  and never two ships on one berth.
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
  `character/ik` (`solveLimb(rig, pose, 'L', 'arm', { pos, rot, pole })` is exact within the limits and reports the
  forearm's `twistAsked`; keep a twist on its side from frame to frame with `character/motion`'s `twistOnSide` and
  `setTwist`, or the forearm turns over in a frame where a target asks past half a turn; `lookAt`) and
  `character/hand` (`gripOffset` is where a thing sits in the hand: hand target = thing's pose x offset^-1;
  `gripPose` closes the fingers until they touch). For a whole performance, `character/motion`'s
  `createPerformer(rig, { actions: [{ t0, t1, kind, target }], objects, ground, start })` and `run({ t0, t1, fps,
  onFrame(t, pose, info) })` (info.holds: item, hand, offset: an item's pose is the hand bone's pose x offset). Kinds:
  walk { path }, turn { facing }, crouch, kneel { knee }, sit { at, facing }, stand, pick { pieces | prop, hand 'L' |
  'R' | 'both', hold 'one-hand' (gathered into the left hand) | 'armful' | 'two-hands' (a piece over `TWO_HAND_DIAMETER`
  across: taken by its ends, carried level across in front, palms up under it; a walk's `carryAside` holds it to one side
  while passing someone) }, place { piece, hand, pose }
  (released at 72% of the action; a piece carried in that hand is turned in the fingers to its setting grip on the
  way, and `info.holds`' offset changes with it, so record each hold's offset per frame or as a blend; the last of the
  way in it pivots in the fingers about the grip until it lies exactly as it is let go: `info.hands[h].target.settle`
  gives that stage's window (`u0`, `u1` of the action), a second blend for a page to replay; every change of hold, a
  place's turn, a pick's slide down a fork, an eat's slide up it and back, carries its `u0`, `u1`: record them as stages
  and blend them in turn), give | take
  { item } (to: 'dog': held out low at `extra.meet`), strike, shield { point }, blow { point }, eat { food, prop, bites }
  (the left hand takes the food off the fork `extra.forkPose` holds up (`extra.foodPose`), then four bites, each the
  food's end to the lips: the mouth is `extra.mouthAt(world, rig)` or the lips' bones' middle, as the head was a frame
  ago, `frame.face` its axes; the fork carried on once the food is off it; give the jaw's cues with the bite: open by
  0.4 of its cycle, held on the food to 0.48), stretch (both arms up and out by the sides of the head, the elbows out,
  fisted, the palms in and back: never across the face), look-at. `extraAt` may also return `trunk: { pitch, flex }`
  (a lean from outside) and `easeBack` (rad/s, the trunk's pace back from a reach). Bake with
  `character/clip` (`clipRecorder`, `finish({ tolerance })`, `packClip`; pages `unpackClip` + `createSampler`: any time,
  any order, so a page can jump). A planted foot whose target cannot be kept is the usual sign of a posture asking too
  much: kneel nearer, or give the reach a hip hinge. Dogs: `character/dog`: `dogSkeleton(proportions)` (`DOG_PROPORTIONS`:
  height, length, legs, girth, bone, chest, head, muzzle, skull, muzzleWidth, muzzleDepth, stop, neck `{ length, carriage, girth
  }`, eyes `{ angle }`, ears `{ length, width, type: 'erect' | 'semi' | 'drop', fold }`, tail `{ length, girth, carriage, curl }`;
  or a breed: `dogBreed('german-shepherd' | 'labrador' | 'border-collie' | 'husky' | { mix: { name: weight } }, overrides)` ->
  `{ proportions, hair, coat, tip, targets }`, and check a dog you change with `dogMeasure(body)` against `targets` (a head that reads small is usually its neck and coat, not its skull: keep the neck behind the skull narrower and shallower than the head, coats and all, before raising `head` past the breed's target); pass the
  breed's `tip` to `dogFur`, as it tips some of a mask's hairs lighter by where they grow), `dogBody(skeleton,
  { coat: (p, n, tag) => rgb })` (the pattern is the caller's, on the reference dog's points; `dogSkinColor(tag)` for the
  bare parts, `coatNoise` for ragged edges), `dogFur(body, { count, tip })`, `createDogMotion(rig)`. Animals that walk on
  four legs: `character/quadruped` `createQuadruped(rig, spec)` (roles, gaits `{ offsets, duty(v), freq(v), lift }`,
  postures, transitions and their order, habits; a dog's in `dogMotionSpec`): `plan([{ t, kind: 'sit' | 'stand' | 'lie',
  at, facing, mood }, { t, kind: 'visit', to, arrive, leave }, { t, kind: 'go', to }, { kind: 'lie', circle: 1, doze: true
  }], { ground, seed })` once, then `pose(plan, t, { attention: t => [{ point, weight }], events: [{ t, point, strength }]
  })` -> `{ pose, feet, face, breath, state, gaze }` at any time in any order; `footfalls` for checks. The head follows
  the look over the last moments (`spec.lookKernel`), so `attention` must give the points as they were at the time it is
  asked (a moving thing's point a function of that time, not of the frame's), and `events` the last few seconds' (an
  event's point may be a function of the time, for a sound that moves); habits `glanceEvery` (seconds, or by mood),
  `glanceMin`, `glanceStay`. Pass `rate` (story seconds a real second as the page plays it, e.g. a tour's time-lapse):
  the habits and the look keep to the viewer's time. Judge a head, a tail and a jaw by their jerks at 60 frames a second
  of real time (a change of velocity in a frame), not their speed. Measure planted feet on the rig's own fk (what is drawn), not on the targets. Fur on any skinned creature: `daedala/nodes/fur` `furRoots(pieces, { count,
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
  (coming down into each landing within the landing leg's reach, not dropping as the foot lands) and its tilt, drop and
  turn, the thorax against it, the arms with the opposite leg. Measure a walk as a gait lab does: `gaitAngles(rig,
  world, rootRot)` per frame, `compareGait(strides)` -> r, RMS, peaks per joint (expect r > 0.9).
  Chairs (`character/seat`): a `sit` with `{ at, facing, armrest: { out, up, fwd } }` and a `stand` out of it run
  Schenkman's phases (feet drawn back and bottom forward in the last second seated, nose over toes, seat-off at 34%,
  hips and knees extending together; sitting: two steps back, a reach for the armrests, the seat taken at 72%); seated
  hands rest along the chair's arms. Sitting down is slower than standing up (2-3 s to settled): followed by a seated
  action (a wait, `rotate-stick`, `eat`), the seat is taken at the end of the sit's window and the settling back runs
  1.1 s into that action (`sitTiming`), so give a sit 1.5 s and the action after it the rest. A hand holding something
  keeps it and stays off the armrests; a long one held by its handle (a roasting fork, `hold: 'stick'`) is carried pointing
  ahead and up, never trailing on the ground, and into or out of a chair goes from the standing carry to the seated one
  with the hips (`carryBlend`), held further along the thigh while the trunk leans over it. Roasting with a fork longer
  than `ROAST_LONG`, the hand turns the handle diagonally across its palm (`ROAST_OBLIQUE`, 40 degrees off the knuckles:
  index knuckle to the heel of the hand) as the roasting starts and back as it ends; plan the fork's hold
  for that grip (`turnInPalm(rig, side, offset, ROAST_OBLIQUE)` from `character/hand`). `gripOffset` takes `oblique`
  for a handle held so. Squatting to set a thing down low, the trunk leans no further than a squat lift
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
  its hand slides up the shaft as the fork swings out about it, the other takes the food from where it lies and pushes it
  onto the tines (give the food an object with a pose). A thing to be put away rather than set down (a matchbox after the match) goes in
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
  Expressions: `character/face` `faceAt(t, seed, cues)` (blinks, squints, smiles, brows, speech shapes, yawns with the
  eyes narrowed, chewing, a jaw held at least `cues.jaw` rad open, as seeded functions of time), `applyFace(rig, pose,
  controls)` (jaw, lids as bones), `unitWeights(controls)` (weights of MakeHuman's CC0 expression-unit targets as
  morphs), `faceFromBones(rig, quats, t, seed, cues)` (a played clip's jaw and lids, with the morph-only controls added: a
  page needs no extra track). A jaw that is a bone is the mouth's whole opening: the lips part with it (`part`); `open`
  (MakeHuman's mouth-open drops the jaw in the mesh, about 35 mm) is for a face without a jaw bone, and drawn over one
  opens the mouth twice over. Clothes: `clothMaterial` options `seams`
  (a [seam distance, along, hem distance] attribute: raised seams, rows of stitches in the look's thread, folded hems,
  dark cut edges), `wrinkles: { attr, act: uniformArray(9) }` (folds where elbows, knees, hips, shoulders and the waist
  bend, set each frame from the joints; the attribute's region (1-9, 0 none) is read per vertex only, so a triangle
  whose corners are in different regions blends their bends as values: an index read at the pixel would pass through
  the numbers of other regions; where the regions' `along` values disagree across a triangle the folds fade rather
  than run several waves across it), `body` + `wear` + `dust` + `knees` (denim fades and whiskers, sun-faded canvas,
  hem and boot dust), `details` (pockets, flaps with their shadow, buttons, snaps, rivets, belt loops, a placket, a
  fly, placed in rest space), `inside` (both faces, the inside darker). `bumpNormal(height, baseNormal)` turns any
  height in metres into a normal.
- **People at 0.3 to 0.5 m (skin, hands, hair, headwear, real seams):** `skinMaterial({ ..., subsurface: true })` switches
  to skin from measurements: its diffuse pre-integrated over the surface's curvature from skin's diffusion profile (pass
  `curvature: attribute('curv', 'float')` from `skinCurvature(positions, normals, index)` on the rest mesh, else it is
  estimated per pixel; interleave it with `thin` if the mesh is near WebGPU's eight vertex buffers), Lambert's energy with
  red reaching furthest past the terminator round the nose, ears and fingers; light through thin parts by their `thin`
  (from behind; not round the mouth or eyes); the face's specular measured by region (Fresnel 0.028, two lobes, the
  sharper one more where oily or wet) dimmed in pores, lines and creases; `skinType` (1..6), `blood`, `vellus`.
  A texture's colour matters as much: light skin measures near hue 51-52 degrees in CIELAB (Xiao et al. 2017), and many
  painted skin maps are yellower; correct the tint, not the shader. Judge skin in a neutral light first;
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
  `lineThrough` points on the front, back or top; pass `index`, the triangles, so each point is on the surface: on a
  coarse mesh the vertex lookup jumps) into `seamField(...)`, then `clothMaterial({ seams: attribute('seam', 'vec4'),
  seamStyle: 'designed' })`: stitches only where the garment has seams, per look `thread`, `rowGap`, `hem`, `edgeRows`.
  On a garment of triangles centimetres across, also bake `seamMap({ positions, normals, uvs, index }, { size, lines,
  borders })` (uvs as sampled, v down; `borders(vertex)` the rows for uv-island borders that are seams, null for none;
  pixels of 1.5 mm or less), write it lossless, load it without colour space and pass `seamMap: { map, seam, edge, below,
  texel }`: the per-vertex field alone crosses zero inside triangles and draws seams as patches; `body.hipX`/`crotchY` add denim's whiskers and honeycombs; `stain: { attr, amount }` for sweat at a band;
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
