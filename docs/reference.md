# Reference

Everything Daedala has, in one place: the ops, the commands, projects and their state, the page modules, plugins and the
physics checks. For a walk-through, read [the guide](guide.md) (`daedala guide`); for one op or module in full, ask
`daedala describe <op>` or `daedala catalog <name>`.

- [What it has](#what-it-has)
- [Commands](#commands)
- [Projects](#projects)
- [Environment variables](#environment-variables)
- [Catalog and guide](#catalog-and-guide)
- [In a page](#in-a-page)
- [Plugins](#plugins)
- [Tested physics](#tested-physics)

## What it has

| | ops |
|---|---|
| make | grid, box, sphere, line, points, heightfield, load (glTF files), icicles (tapered, rippled icicles from drip points as closed meshes: longest at a modest drip, none where nothing drips, shorter where the water runs too fast to freeze), creature (swimming bodies from presets or a few numbers: fish, sharks, mantas, turtles, jellyfish, morays, comb jellies, sea stars (a Linckia's arms, a cushion star; creeping), big fish such as a giant grouper, a giant trevally, a bumphead parrotfish, each point knowing where it lies on the body (on a fin, how near its margin and which of its rays: a clownfish's black edges, its rays; on the body, the way round from the back, for scales; fins rounded where asked); made at three levels of detail, a school's cheap and a hero's fine: a rounded head, an upturned mouth with lips, eyeballs in sockets, a gill cover, fins as grids of rays; a swim node moves them, an eel's whole body in waves, a mouth that opens, fins that flutter and pectorals that row), stone (natural garden stones from a kind and a seed: chipped and weathered, then split slabs and shoulders, bedding ledges and chips that stay sharp, straight sides where they are set in the ground; each point knows how sharp an edge it sits on, each stone the way its layers face) |
| change | transform, noise, normal, merge, blast, smooth, subdivide, resample, extrude, fracture (Voronoi pieces), reduce (fewer triangles, the same shape: flat stretches thinned first, sharp edges kept) |
| hard surface | remesh (even triangles over the same surface: isotropic, after Botsch and Kobbelt, splitting, collapsing and flipping toward an edge length and valence 6 and relaxing along the surface, sharp edges and corners kept exactly; or voxel, through a signed-distance volume and marching tetrahedra, which closes, merges overlapping pieces and grows or shrinks; edge lengths, valence, triangle quality and the two-way distance to the original in the detail), bevel (chosen edges, by angle or by an expression, rounded or chamfered: `width` into both faces, `segments`, a profile from concave cove through chamfer and round to square; clean corners where three meet (a rounded box's sphere-octant corners), ends that slide out along the neighbouring edges; works on the triangles booleans leave; clamped point by point where a short edge or another feature closer than twice the width would make faces overlap, each side stopping short of the middle and easing back to full width along its strip; smooth corner normals across the bevel), boolean (union, difference and intersection of closed meshes, exact and robust through Manifold (`manifold-3d`, Apache-2.0): coplanar faces, shared edges and solids that only touch still give a closed, manifold result; uv, normals and other attributes carried onto the new faces, materials copied, each face knowing which input it came from; with `polygons: true` flat faces come back whole as convex polygons instead of fans of slivers, which bevel and unwrap more cleanly), uv (unwrap into texture coordinates: seams where edges turn sharply, where the surface curves too much to lie flat and wherever you mark them, never through a flat face: a booleaned, bevelled part's flat faces stay whole, holes and all, each laid flat exactly as its own chart, with the bevels' strips, corners and the walls of holes charted round them: a bevel's rows and the wall between them as bands laid out row by row, long ones cut to fit, small leftovers joined to a neighbour, all within the stretch the curvature budget allows; each chart flattened conformally (least-squares conformal maps, solved directly), packed into the unit square by its own outline with padding, turned to fit, small charts dropped into the holes of big ones, at one texel density; angle and area distortion, overlaps and how full the square is in the detail) |
| build | facade (buildings from footprints: storeys, bays, set-back windows, shopfronts, roofs; uv, materials, interior-mapping coordinates), weather (years of rain on them: dirt streaks under sills and ledges, rust under units, wet and moss low down, soot where smoke touched; an atlas) |
| place | scatter, copytopoints, sweep (tubes round curves; more sides on thick wood), desertscatter (desert plants placed the way they grow: by water, rock and the wash's bed, each species kept apart from its neighbours by the reach of their roots, so creosote bush stands evenly spaced on the flats (Clark and Evans' ratio above 1) while the trees crowd the wash's banks; young saguaros under nurse trees, teddy-bear cholla in patches; also `daedala/solvers/desertscatter`), settle (things set on a substrate without passing through each other: corals, sponges, clams and fans on a reef, rocks on a slope; each a template's volume as fitted spheres, its foot neither floating nor buried, tilted to a slope; crowded ones made smaller, moved or left out; overlaps, floating and buried feet counted), camera paths for tours (daedala/solvers/path: a curve through keyed eye points kept clear of the scene, even in speed, holds where keys repeat, its gaze eased by a spring; checked for acceleration) |
| your own code | wrangle (JavaScript over attributes), fieldwrangle (over height-field layers), generate (new geometry, with a modelling kit: meshes with materials, parts and corner uvs built from rounded boxes, lathes, tubes along paths, lofted rounded polygons, rough stones, bamboo culms, cord lashings and knots), kernel (three.js TSL on the GPU) |
| fields | sample, fieldnoise, occlusion (how much of the sky each point or ground cell sees, by rays against the scene: ambient occlusion for creases, the ground under stones and trees, what is open to snow), pattern (Turing patterns by reaction and diffusion on a repeating texture or over a mesh: a brain coral's grooves, spots, stripes, a clam's mantle), erode (hydraulic and thermal), medium (what a kind of water does to light, by wavelength: the reds lost first, visibility, the water's own colour at a depth, Snell's window; for pages as TSL nodes and lookups: tinting by depth and distance, the surface seen from below, light shafts), sdf (signed distance from closed meshes and height fields: how far every point of a box is from the rock, negative inside; what boids, strands, particles and flowing water keep out of), streambed (the bed under a solved stream: sorted by the largest grain its water moves (Manning against Shields), scoured round stones with tails of sand in their lee, ripples, a step where still water laps the shore; small gravel scattered by grain and lying as the water leaves it), microrelief (the small relief of ground people use, added to a height field: swells calm at a centre and growing outward, coppice mounds round shrubs, lobed and lumpy, their tails trailing downwind, hollows, meandering rills down the ground's fall, each placed by a seeded draw clear of the paths; on the flat sites where things were set down the ground stays exactly as it was; the layers a material dresses it with: windblown sand, a rill's floor, a hollow's crust, trampled ground) |
| grow | moss (hair-cap, cushion and feather moss modelled shoot by shoot, leaf by leaf: clumps for the cards a page stands up near the camera, and patches meant to repeat for a ground's moss tile; capsules on red stalks, dried shoots folded up to straw), leaf (one leaf, flower, needle pair, branchlet or fern frond as geometry, by preset: palmate maple with 3 to 7 serrate lobes, ovate serrate cherry, cherry blossom with notched petals and stamens, lanceolate bamboo with parallel veins, elliptic azalea and its funnel flower, pine needles in pairs, cedar branchlets, fern fronds with the plan of every pinna; veins as relief and thickness), twig (a whole spray as it fills a cell of a foliage atlas: maple, cherry in blossom and leaf, pine tufts, bamboo, azalea, cedar, fern, bare winter twigs, single leaves and petals; coverage steered into a range), blades (grass, sedge and iris leaves from root points: rising, arching over, turning about their length, folded into a V along the keel; sword, grass and strap profiles; dead leaves lying on the ground; points in record order for pages), colonize (trees by space colonisation; held in a plane, flattening above a height, creeping over a surface), conifer (pines and firs that grow from the top: a leader, whorls of limbs, flattened sprays; presets douglas, ponderosa, subalpine, lodgepole, sapling, snag), treeskeleton (pipe-model radii, branch curves), needles (flat sprays along a fir's shoots, layered round them, tufts at a pine's tips as crosses or stars, as cards; each card's depth in the crown and the crown's own normal there, to shade the crown as one dark mass lit at its edges), fuel (what wood and needles would burn as: size class, surface-area-to-volume ratio, dry mass, moisture), lsystem (a string rewritten by rules and drawn by a turtle), coral (colonies by form: staghorn branching, bushy, tables, fans across the current (their branches fused into a net where they come close, the net denser in patches), whips, crusts over rock), polyps (a gorgonian's or a soft coral's polyps along its branches: a fan's on its two faces, a whip's all round, a soft coral's at its twigs' tips; shuffled, for drawing the first n near a camera), shortestpath (rivers, veins, cracks over a mesh), desertplant (the plants of an upland desert of the American Southwest, whole, by species, at three levels of detail from one structure per seed: saguaro with pleated ribs, areoles and their spines every 2.5 cm, arms by age, a corky foot and woodpecker cavities; teddy-bear cholla thick with straw-gold spines (needles close up, a soft glowing shell of them further off) and fallen joints; chain-fruit cholla with hanging chains of fruit; prickly pear pads on pads with purple fruit; ocotillo canes in leaf or bare; barrel cactus with hooked red-tan spines, leaning south-south-west; palo verde, mesquite with its pods, creosote bush and brittlebush as branching axes with leaves as cards cut from the twig op's desert sprays; the builder is also `daedala/desert` for pages) |
| simulate | wind (a steady 3D wind over terrain on the GPU: faster over crests, along valleys and through cols, turning over in the lee of steep crests; live in pages), snowcover and drift (snow building up by flake paths through the wind, shedding past repose, settling, moved by the wind: scour, lee loading, crust and slab, mass kept), cornice (overhanging cornices grown on lee crests, with strata and a fracture crack), snowbridge (bridges over crevasses, thin and sagging mid-span, some holed), rime (ice feathers grown into the wind), fill + mpm (water, sand, snow, mud, rubble, lava as particles), shallow (water on terrain: springs, rain, drains, held lakes, an open sea with tides and waves, foam where it breaks, where it spills over an edge: the brink of a fall as points with the flow over it; the surf zone, ported from Swash: swell forcing the sea's band, breaking, rollers on bores at the jump relation's speed and the foam they shed; wave gauges; with `sand`, wet sand under it, ported from Swash: the bed moved by the water's bed load over Shields' threshold and slumping past the angle of repose, water soaking into the sand and seeping out of it to and from a ground water table, the sand's moisture, its glassy film and swash marks where the up-rush stops), smoke (smoke, steam, moving air, wind tunnels; in water, a current through a reef: faster where squeezed past a corner, eddies behind heads, slower over the ground), combustion (fire: fuel gas from burning things burns where it is hot and meets air; soot glows while hot and then is smoke; flames that lick, rise and cool; a fine grid that follows the flames inside a coarse one for the smoke column), rigid (rigid bodies, via Rapier; floating in still water, a current, waves or a height field's shallow water run in step with them, with Swash's water forces on their hulls), machine (chain-reaction machines on Rapier: hinges, sliders and springs with limits, motors and friction, ropes over pulleys and onto drums, gears and racks, fuses a flame or a beam burns through, bellows, floating hulls, rules that say what happens when, and stages checked in order; cloth, water and sand coupled to its bodies both ways; the run written as tracks for a page), cables (ropes and cables, XPBD), particles (spray, splashes, drips, sparks on the GPU; emitters decided on the GPU, such as spray where water hits rock; kept out of solid rock (a signed-distance field) past a skin, bursting into spray or clinging and running down it; landing in water, counted where they land, splashing back up; bubbles rising by their size, swelling, wobbling, merging and popping at the surface; specks carried by a flow, settling: marine snow), cloth (awnings, tarps, banners, tent flies: wind, ties that break, rain that pools and spills, pre-`tension` that pulls a pinned sheet taut), ocean (wind waves from a JONSWAP spectrum and swell, Gerstner, on a periodic tile; with `cutoff`, only the waves longer than it), windwaves (the wind sea shorter than a cutoff as FFT cascades on the GPU from the same JONSWAP spectrum, ported from Swash, with ocean's Gerstner waves above it: one sea, its heights measured against the spectrum and JONSWAP's growth law, whitecaps at Monahan's cover), caustics (the bright net a moving surface throws on the floor, by the density of refracted rays, at any depth; live in a page as a TSL node), strands (seaweed, kelp, seagrass meadows, soft corals, streamers: float up and stream with the current and the surge under water, spring back, kept out of rock, part round things moving through them, lie limp in the air; ribbons to draw thousands, round tubes with rounded tips to draw them close), boids (flocks and schools on the GPU: tens of thousands of fish or birds keeping apart, lining up and closing ranks; lists of those near the camera each frame, for drawing them finer (levels of detail); a goal, a vortex to mill round (a jack tornado: one tall column, wider at the top, bent by the current, ragged at its edges, fish drifting out of it and back), predators to flee, solid shapes steered round, carried by the current), campfire (a campfire built piece by piece from tinder to logs laid over time: each piece heated by radiation and convection, drying, charring inward, gassing and flaming, glowing where its char meets air, breaking and falling into a bed of coals; the draft, flames by McCaffrey and Heskestad, smoke, sparks, light and the heat at a point; a hot dog's browning), firespread (wildland fire over terrain: Rothermel's surface fire on the standard fuel models, spreading with wind and slope, torching and crowning, embers that start spot fires; retardant from an air tanker holding the line where it lands thick enough for the fuel), urbanfire (fire in a town, building to building: each house burning in stages by how it is built, heat reaching its neighbours by each wall's view factor and by flames leaning with the wind across the street, through party walls and as brands onto thatch; running downwind, held by masonry, wide streets and firebreaks, brought under control by water in time, kept in its room by sprinklers), lightning (a cloud-to-ground bolt whose path the electric field chooses: a stepped leader that branches, tall snags and trees struck from the striking distance; a pull that keeps the leader under the cloud's charge, so the tallest thing under the cell takes it; brightness and timing along the channels), succession (life returning to burned ground over years: fireweed on the ash, grasses resprouting, lupine and snowbrush from the seed bank, morels the first spring, aspen suckers, lodgepole from serotinous cones, pines and firs seeding in and shading the rest out; snags falling), liquid (water in 3D on the GPU: particles on a grid, FLIP or APIC, a pressure solve that converges, a surface between cells, the volume kept; fills, jets, obstacles, floating bodies pushed by the water's own pressure; a box of it set into shallow water, handing water back and forth across its sides, or into the sea, its sides moving with the waves; spray, foam and bubbles where it churns and breaks) |
| routes and ropes | route (a climbing route over a height field the way a guidebook line goes: hiking sections, glacier crossings on sound snowbridges, the icefall between seracs, the bergschrund, pitches up a headwall along cracks and ledges, a ridge kept off its cornice; each section graded, anchors placed by rule: belays at most 55 m apart, protection before hard or exposed moves, fixed lines tied every 15 to 30 m), rope (fixed lines on the cables solver: kernmantle stretch and weight, catenary sag, wind drag, snow caught on top, rime growing into the wind, burial under drifts); `daedala/gear` models the hardware (bolts, pitons, ice screws, pickets, deadmen, wands, quickdraws, slings) |
| characters (page modules) | character/rig (a rig from any skeleton: rest frames, poses, forward kinematics, skinning, anatomical joint limits whose signs are measured on the rest pose; MakeHuman's default skeleton by role, or a plain humanoid), character/ik (exact two-bone limbs with a pole kept inside the limits, hands and feet turned to targets (the forearm's twist asked reported, `setTwist`), a look spread over the neck, the head and the eyes, a bend over the spine, damped least squares that holds a variable at its bound), character/hand (grips: where a thing sits in the hand and the fingers closed onto it until they touch; a handle held along the knuckles or diagonally across the palm (`oblique`, `turnInPalm`)), character/motion (a timeline of actions performed as poses (a forearm's twist kept on its side from frame to frame, `twistOnSide`; a thing held out turned about its own axis to suit the forearm, `rollWithin`): walking with planted feet, turning in stages, squatting, kneeling, sitting, picking up, gathering, carrying, handing over, placing at an exact pose (the last of the way the piece pivots in the fingers about the grip, so it is let go exactly where it goes; tosses from a standing reach as free flights, an easy clear lob (from beside the line to the thrower when that is blocked) swung through with its speed over the ground; a fork loaded, swung out about the hand that holds it, the food pushed onto its tines; a stick taken from a bundle held out by the other hand; a thing put away into the front pocket's mouth on the thigh; kneeling, a toss let go from higher up when that clears on an easier lob), a match struck and shielded, blowing, looking; the reach found by bending the spine and shifting the pelvis while the feet stay put; the hands at a person's pace, rests within the arm's reach, the limbs kept out of the body at each frame and halfway to the next, an elbow's kept turn bounded and unwinding (`swivelTurns`), a split or a log in both hands at a heavier pace, lifted by its ends and carried level across in front, palms up under its ends (`TWO_HAND_DIAMETER`), held to one side passing someone (a walk's `carryAside`), food eaten gone from the hand; a hand at rest eased back only as far as it stays clear of the body, so it never shivers; going down or getting up slowly, a hand to the thigh and the weight over the feet first (`SQUAT_HAND_FROM`); blowing on a fire with the head back from it, low and to the side (`BLOW_DIST`), the face's mouth and forward for a page (`faceOf`); squatting to reach low, the trunk no further over than a squat lift holds it (`squatTrunk`) and the head up; a long thing carried by its handle pointing ahead and up, into and out of a chair with the hips (`carryBlend`); a long roasting fork's handle turned diagonally across the palm while roasting (`ROAST_OBLIQUE`); a hat set right at its edge from beside the head; the gaze turning by angle round the front of the body; a hand-over held by the two near ends, each hand from its own side; seated feet drawn back for someone passing (`makeWay`); eating bite by bite, the food's end brought to the lips (the mouth from the lips' bones as the head was a frame ago) in a hold the arm reaches with the wrist inside its bend, clear of the face and a hat's brim, the fork carried on after; a stretch with the arms up and out by the sides of the head, the elbows out, fisted; the trunk easing back from a reach at an action's own pace (`easeBack`)), character/gait (walking from the gait cycle's published joint curves: walk-ratio steps, starts and stops, rolling feet that never slide, the pelvis and arms, the hips coming down into each landing within the landing leg's reach; `gaitAngles`, `compareGait` to measure a walk against the norms), character/seat (sitting down into and standing up out of a chair in phases, with or without armrests, sitting down at a person's pace with the settling back running on into what follows (`sitTiming`), the hands bowing round the thighs to and from them and lifting off them, the trunk leaning no more than a person's), character/idle (breathing, sway, a seeded library of fidgets, standing the weight from foot to foot again and again), character/collide (body capsules fitted to a mesh, thighs tapered to the knee, limbs measured by their sections where an arm meets a leg, hats, caps and hair on their bones, an end carried by a second bone, self-penetration in poses and whole clips, the centre of mass, support polygons), character/hazard (a hazard field from a grid, far-end grips, releases from outside a hot zone, a toss's free flight under gravity, exposure against limits), character/clip (baked keyframes within a tolerance, 16-bit, sampled at any time), character/makehuman (MakeHuman's CC0 base mesh, targets, skeleton, weights and proxies read and fitted), character/dog (a dog built from proportions: its skeleton; a head modelled on a dog's skull (a wedge from above, a stop, brows, cheekbones, a muzzle tapering to the nose), the neck behind it narrower and shallower than the head as a dog's is at the atlas, the cheeks' hair framing the face and the coat behind the ears lying closer than the ruff; a mouth along a lips' line that opens and whose corners draw back as it pants, with long curved canines, incisors behind the lips, the lower lip's papillae and the back of the mouth closed; a nose leather with nostrils; eyes set under the brows in lids that sit in the face and meet, the hair parting round them; paws with arched toes, pads, short nails and the forelegs' carpal pads; erect ears with a rounded tip, a muscular base and pale hair out of the bowl, that give and twitch, relaxed back asleep; the flews hanging over the lower lip from the corner of the mouth round under the nose; a lower jaw in section a U, its edge rising to a small chin; whisker pads with the whiskers rooted on the skin; a flat, grooved tongue that lolls draped over the lower lip, its end curling forward, swinging with each pant; gums and teeth; the muzzle's hair short and dense to the nose leather; each piece's thinness (`thin`, for light through the tongue's edges and the ears' leather); a `muzzle` proportion that draws the muzzle out or in ahead of the stop only; proportions for the chest's depth, the skull's breadth, the muzzle's breadth and depth, the stop, the neck's length, carriage and girth, the eyes' angle, the ears' breadth and fold (erect, the tip folded forward, or dropped beside the head) and the tail's girth, carriage and curl; breeds (`DOG_BREEDS`: german-shepherd, labrador, border-collie, husky, each its proportions, coat, ears and tail and what it should measure by its FCI standard) mixed by weight with overrides (`dogBreed`); a dog measured from its silhouettes (`dogMeasure`: withers, trunk, chest, head, skull to muzzle, skull breadth, stop, muzzle depths, eye, neck, ears, tail); coat patterns with soft edges (`dogCoatPattern`: saddle, nape, a mask fading up the bridge and round the eyes, cap and goggles, tan points, blaze, collar, white chest, belly and socks, the tail's tip); the coat's colours from a pattern, the fur's grooming, and its gaits, postures and habits for character/quadruped), character/quadruped (a four-legged animal's motion as a function of time: a walk and a trot with planted feet, Dubins routes, sitting, lying down front first after turning round, getting up, and the life in it at rest: breathing, panting, licking, blinking, eyes shut asleep, looking, ears, tail, twitches, sighs; the head following what it looks at over the last moments, its turns bells and a moving thing followed a little behind, a look beyond the neck's reach given up toward rest, never flipped over; glances by mood with a least hold; dropping off to sleep, changes of mood, setting off and stopping all eased, nothing jumping in a frame), character/face (blinks, speech shapes, smiles, brows, squints, yawns with the eyes narrowed, chewing, a jaw held open as seeded functions of time; the jaw and lids as bones; weights for MakeHuman's expression-unit morphs; controls read back from a clip, the mouth as open as its jaw bone and the lips parted with it; landmarks), nodes/human (skin with a face's own detail by landmarks and age, cloth by weave with seams, stitches, hems, joint-driven folds (each vertex's region read per vertex, its bend blended across a triangle as a value; faded where two regions' phases meet in a triangle), wear, dust, pockets, buttons and rivets, hair with strand edges, eyes with a limbal ring under a clear cornea, brows and lashes as blended cards, a tongue; close up: skin whose light is pre-integrated over its curvature from the measured diffusion profile (`skinScatter`, `preintegratedSkin`, `skinCurvature`), the measured specular by face region in two lobes (Fresnel 0.028), dimmed in pores, lines and creases and widened where they are finer than a pixel, light through ears and fingers by the measured transport, the fine hairs' sheen, the blood's flush by skin type, pores as pits, freckles, moles, a short beard, hands' nails, creases, tendons and veins; strand-lit hair cards; the eye's white with its vessels; stitches only at designed seams (read at the pixel from a seam map), denim's whiskers and honeycombs, matted felt, sweat stains, eyelets; a wetsuit's neoprene, lycra and boardshorts' polyester; skin, hair and any look wet), character/skinmap (coordinates on a hand's skin from a skeleton: each finger's joints, back and palm, across it; the hand itself), character/tailor (the seams a garment really has: lines along a limb's side, round the trunk, through points on the front, back or top, put exactly on its triangles; signed distances to them, how far along, their rows; a seam map: the seams' and the open edges' distances drawn into a texture over the uv layout, so they are drawn at the pixel on a coarse mesh, the uv islands' borders stitched on one side), character/headwear (a band fitted round a head; a six-panel cap with eyelets, a button, a stitched bill and its opening over the strap; a wide-brimmed felt hat creased, dented and pinched, with a band, a bound brim (with its thickness: an underside apart from its top) curled up at the sides and a sweatband; hair pushed under them), character/hair (a strand atlas, strand cards grown from a scalp along a flow, a ponytail with its tie, turnCards to turn a ponytail about its tie as it hangs), nodes/fur (fur for any furred creature: strands sampled by area and density with grooming by maps or fields, locks, colour from root to tip, drawn as camera-facing ribbons at least a pixel wide, a level of detail by count, lit as hair with Marschner's three paths and a sheen from the sky's light; the skin under them drawn with the coat's grain, so short hair reads as hair) |



| crackle (page module) | solvers/crackle (the net of cracks in a thin brittle coat that shrinks more than what it sits on, in plain JavaScript: a glaze on a cooling pot, a varnish or a skin of clay that dries: `crackle(o)` gives the cracks as polylines with their times, on a flat piece or a turned one, `crackleJob(o)` the same a crack at a time, `coolWall(o)` how a pot's wall cools in air and water, `crackleField(result, { nx, ny })` the distance to the nearest crack for a texture) |
| weldedsteel (page module) | solvers/weldedsteel (pattern-welded steel, now called damascus, for a raw WGSL shader: `createBar({ layers, width, height, length })` with `draw`, `fold`, `cut`, `twist` and `forge`, `weldBars(bars)` side by side, `packSteel(bars)` the storage buffer; `weldedSteelWGSL()` gives `steel_whence`, which follows a point of the finished piece back to its layer, and `steel_share`, the right tone for a pixel wider than a layer; `steelWhence` is the same in plain JavaScript) |
| lattice (page module) | solvers/lattice (panels of thin strips with slips set in their openings, in frames, as exact distances traced by rays in a raw WGSL shader: `latticeWGSL()` gives `lattice_nearest` for what a ray sees and `lattice_blocks` for shadows, `packLattice(things)` the three uniform buffers they read; six patterns; `foldingLantern().pose(closed, turn)` folds twenty hinged panels from flat to an icosahedron, and `icosahedronPanels`, `starPanels`, `cubePanels`, `screenPanels` and `roundPanels` make things that `placeLattice` sets where you want them) |
| marbling (page module) | solvers/marbling (colour floating on a bath, as in ebru and marbled paper, for a raw WGSL shader: `createMarbleFilm(device)` runs the crowded film each tap of the brush sets moving, in a closed tray, and keeps a map of it for each tap; `createMarbleList()` holds what was done, drops, strokes, a comb, the paper; `marblingWGSL()` gives `marble_whence`, which follows a point back through both to the drop it came from, so edges never blur; `marbleWhence` and `PlainFilm` are the same in plain JavaScript) |
| soft light (page module) | solvers/softlight (path-traced light smoothed as it comes in, for a shader of your own in raw WebGPU: `createSoftLight(device)` gives six buffers to fill each frame, straight light at full size and one bounced path for every four pixels at half, each with its distance, colour and normal; `run(encoder, { camera, before, parts, partsBefore, still })` gathers it over the frames, follows it with the camera and with parts that move by themselves, and spreads it over the plane it lies on; `picture` is the result, finer with every frame at rest) |
| glass (page modules) | solvers/turned (a turned shape, a vessel's wall, given by its middle or by its two skins, or a solid, as a distance field with coordinates that stay on the glass: made from a profile on the CPU, redrawn on the GPU when the profile changes; and its view factors, for the light between a piece and the surface it stands on), nodes/glass (that shape traced for every pixel: both walls bend and reflect, light bounces inside; coats of coloured glass, canes as real rods in the wall with a twist, begun and ended where you say, a white layer, metal flakes, leaf that tears into islands as the glass under it is drawn out, all in a casing of its own depth over a clear foot if wanted, seeds; the pipe it is gathered on; chips and lumps that stand out of the skin of a piece being made and melt into it (`raised`: they move the skin itself, so light bends through each and the outline shows them; a coat's `under` says how deep its colour goes below their tops, so that each is a solid piece of it); what laps the pipe set aside of it and tipped, as a hand leaves it (`askew`); weak images of the glass in its own skin, left out where a page asks for that (`U.itself`, 0 unless set); what turns while a shutter is open drawn out by as much; its depth, if solid things are to stand on it; it takes any surroundings and temperature, and never drops or adds light: hot glass in an oven at its own heat cannot be seen), solvers/glassoptics (clear, cobalt, two cadmium oranges whose edge slides as they heat, opal white, copper and gold from measured spectra: what each lets through and how it glows by Kirchhoff's law, how a wall cools, how soda-lime stiffens), solvers/glasscaustics (the coloured light a glass throws on the surface under it, canes and all, traced once and turned for the cost of a draw), solvers/glasslight (how bright it is inside hot glass, in its wall, where its own light runs to and fro between the skins, and in its hollow: what mostly lights white canes in glass that glows; plain JavaScript, about a millisecond a piece), solvers/hotglass (hot glass on a turning pipe as the liquid it is, gathered, rolled on steel, twisted, blown, broken off, opened and spun out: its flow, its winding and its heat on a section that keeps every point's own place in the piece; plain JavaScript, a few milliseconds a step, for a bake, a worker or a page), solvers/piecefield (such a piece as textures that can be made afresh every frame, so that nodes/glass draws it while it is being made), solvers/lightbake (light for a still set, path-traced on the GPU at any points you give it, each source kept apart, a lamp's beam narrowed if it has a grid over it) |
| touch (page modules) | collide (named sets of triangles in a bounding-volume tree, built in a worker: rays, what you would stand on, an upright body or a ball pushed out of what it meets), walk (a first-person walker: steps, slides, glides, tours), pick (a click answered by the nearest of the triangles, a height field, a pond, leaf sprays, anything) |
| live in pages | wear (`daedala/nodes/wear`: paint chipped to primer and bare metal on rounded convex edges, grime in concave corners, dust settled on faces looking up, smudges and fingerprints on polished metal, roughness broken up, scuffs at hand height and grime at the base by world height (`hands`, `floor`); edges from the normal's curvature along the screen steps (metric, 1/r on a round of radius r from any distance, no attribute, so merged meshes keep it), seeded and deterministic, in the material's own shader: no pass and no texture), surfaces (`daedala/nodes/surface`: relief from any height with no UVs or tangents by Mikkelsen's surface gradient, metric, in view or world space, right on mirrored meshes and back faces and never a NaN where the derivatives degenerate, gradients that add and a form that takes no derivatives; a texture read along three axes and blended by the normal, every face the right way round, with an explicit level for loops and compute and a triplanar height's own gradient), sun shadows (`daedala/nodes/sunshadow`: the sun's shadow sharp close up and wide far off: small maps fitted to slices of the view near the camera over the light's own map, each the same size however the camera turns and on its own texel grid so nothing swims, biased by its own texels and the slope, handed over without a seam), twilight (`daedala/nodes/twilight`: the sky from the day model on through twilight to a moonless night: the zenith's light falling through measured values, the glow over the set sun, the Earth's shadow rising with the belt of Venus over it, the airglow; one TSL function of a direction for a dome and the haze, with its CPU twin), stars (`daedala/nodes/stars`: the night sky from a real catalogue: the Bright Star Catalogue's stars at their places for a latitude and a sidereal time, their colours from B-V, extinction and twinkling by air mass, a faint field, the Milky Way's glow, star clouds and dust lanes in galactic coordinates, constellation figures), wet (`daedala/solvers/wet`: where water has touched, over a box or the ground, on the GPU: touched from any compute pass, creeping into the neighbouring cells, drying with a time constant, held wet under water levels, freezing into rime in the cold; `wetAt(p)` for materials), wet sand (`daedala/solvers/wetsand`: sand under a shallow-water solver's swash, ported from Swash: `createWetSand(renderer, { sim, table, floor, grain, conductivity, ... })` moves the solver's own bed by the bed load (Meyer-Peter and Mueller with the grains' Strickler roughness, Shields' threshold by Soulsby and Whitehouse, the Exner equation, never below a floor of rock) and its water through the sand (a Boussinesq aquifer, conserved), and keeps each cell's moisture, film, swash marks and time since water covered it in `texture` for a sand material), wind waves (`daedala/solvers/windwaves`: `createWindWaves(renderer, { wind, heading, fetch, depth, cutoff })`, the wind sea shorter than the cutoff as FFT cascades over three or four turned tiles, Swash's layout, each frame's `step(t)` into displacement and slope textures per cascade, `tsl.displacement(xz)` and `tsl.slope(xz)` summed over them, whitecaps in `tsl.foam(xz)`; beside `createOcean({ cutoff })`), ripples (`daedala/solvers/ripples`: rings on a pond or a pool, a damped wave equation on the GPU poked by hands, fish and leaves, dented by drops landing (counted from any compute pass) and rain, the volume kept and shores reflecting; foam made where things land, carried by the current and fading; height, normal and foam lookups for a water material), ground (`daedala/nodes/ground`'s `pavedGround`: ground with real relief close up, packed stones in a tile, sand grain, wind ripples and the marks left on it found by parallax occlusion in world space, shadowed toward the sun or a fire, the stones thinned by a density at every scale and faded to their mean colour where they are smaller than a pixel, and with `distant` the ripples, a fine undulation and their shadows carried on past the march as shading; plain JavaScript for a worker or a bake: `daedala/ground/stones` (the tile: angular, varnished stones of power-law sizes sunk in silt, ranked so a density thins the small ones first; by choice domed with thickness, buried, sand banked against them, occluded at their feet, grit below them, clustered, each its own colour from a palette drawn from the sand's), `daedala/ground/marks` (a map of the marks walks and things leave: boot prints along every walk oriented by heading and as deep as Bekker's sinkage for the weight, crouches, kneels, paws, where an animal lay, feet's dents, scrapes, a box's footprint, stakes, drag furrows, scuffs, a fire pit's ash blown downwind and its scorch; with `time`, each cell's first-marked story time, so a page shows only the marks made by now) and `daedala/ground/relief` (the microrelief op's generator, its maps, a dry wash's braided bed); `daedala/nodes/litter`: pebbles, twigs and bark chips as instanced meshes near the camera, placed by density, exclusion and sources) |
| check | assert (expressions over a result's numbers; functions include approx, within and ordered, for stage times in order) |
| bake for real time | vat (an animation of a fixed mesh as a vertex animation texture a page plays on the GPU instead of simulating: soft (each point's offset and normal per frame, 16-bit, half or 8-bit; the normal octahedral in 8 + 8 bits, or with `normals: 'oct16'` 16 + 16 in a second texel, so cloth shades by its own folds without banding; `detail.vat.normalError` in degrees) or rigid (each piece's pivot and rotation per frame, fitted to its points: debris keeps its shape exactly, a texel pair a piece); its error against the source reported), impostor (an object as octahedral impostor atlases, on the GPU: albedo and coverage, normal, depth, roughness and translucency from every direction; drawn by daedala/nodes/impostor as one quad each, marched through their depth so silhouettes hold, lit by the scene, dithered into the mesh) |
| export | export (binary glTF, custom attributes interleaved into one vertex buffer past WebGPU's eight: meshes, curves, points, height fields with their layers; per-corner attributes such as a bevel's sharp and smooth normals or a vertex uv written exactly, points split only where their corners differ; or a scene of named parts in a hierarchy with pivots and rest poses, materials by name, empties from named points, extras, skins on a skeleton of named bones and morph targets), cache (a run as streamed frames for pages: points whose count may change, or a volume), bake (geometry rasterised into texture layers on the CPU, supersampled: colour, coverage, normals as seen, height, thickness through every layer, sky visibility, any attribute; leaf atlases cell by cell, seamless tiles, any view from above or in front; `writeImage` packs layers into PNG channels) |

`daedala find <words>` lists them; `daedala describe <op>` gives an op's settings, inputs, example and pitfalls. Code ops can
query their other inputs: the nearest point on a curve, inside an outline, ray hits, field samples.

## Commands

`find`, `describe`, `graph`, `cook`, `inspect`, `render`, `test`, `doctor`, `init`, `demo`, `skill`, `plugin`, `mcp`, `console`,
`catalog`, `guide`, `view`, `build-page`, `shot`, and for projects `project`, `bake`, `log`, `cache`, `history`, `outputs`, `params`, `profile`. Every command takes `--json` and then prints one JSON object
(`{ "ok": true, ... }` or `{ "ok": false, "error": { ... } }`); `daedala --help` lists them with their options.

`render --checker 16` draws a checker texture through the uv attribute, to judge an unwrap by eye. The hard-surface ops'
benchmarks (`node test/bench/heavy/hardsurface.bench.js`) run on their own, outside `npm test`.

`render` takes one node or several (`a,b`: drawn together, each in a tint of its own; false colour by `--color` where a node
has the attribute, on one scale for all) and, besides `--view`, `--color`, `--frame`, `--checker` and `--size`: `--cam
x,y,z,tx,ty,tz` (a camera of its own, looking from the first point at the second) with `--fov` (5 to 150 degrees, 35);
`--clip 'y<2.5'` (an axis, `<`, `<=`, `>` or `>=`, a number: every triangle, line and cell cut at that plane and the side
named kept, the camera framing what is kept); `--frames 0,15,30,45` (up to 16 recorded frames tiled into one picture,
framed alike); `--wireframe` (the edges over the faces), `--normals` (faces coloured by their world normal: x red, y green,
z blue), `--axes` (the world's axes and a 1 m grid); `--audit-hit` (a machine's deepest interpenetration in
`detail.machine.penetration`, seen from close by at the point the audit measured it, at the frame of its time when a node
drawn records frames; its pair, depth, time and what the picture shows come back as `auditHit`); `--force` (cook again).
Every option is checked before anything cooks, and the picture is held to `RENDER_LIMITS` (`src/geo/limits.js`: at most
8192 x 8192 pixels, 16 frames, 8 nodes, and 2^26 pixels drawn in all, width x height x frames x nodes) before the GPU is
asked for anything (`over_limit`); a render gives back what it made on the GPU once its pixels are read. Its default file
says how it was drawn (`out/<nodes>-<view|cam|audit>[-<color>][-checker][-f<n>][-strip][-clip][-wire][-normals][-axes].png`),
so one kind of picture never writes over another. `inspect --by <prim attribute>` adds each group's prims, corners and
box (`part`: by the parts' names from `load`; at most 1,024 groups listed, `count` says how many); `--force` cooks again.

`daedala shot [project]` takes a picture of a trusted project's page in a headless browser: its built page (page.dist,
served for the shot alone on 127.0.0.1, at a port the system picks and under a path no one can guess, through the
console's own page-file code: dist's files and a bake's data, real paths inside the project, no dot files, no links out),
or a running one (`--url`, else page.preview, page.dev or page.url, the first that is not empty: http or https only, and it
must answer within 5 s, else `page_not_running`). It waits until the page says it is ready (`window.__daedalaReady = true`;
`false` before its load event to be waited on, `{ error }` when it cannot start: `page_failed`, the picture kept), or for
`--ready <css selector>`, or for its load event when it says neither; then `--wait <ms>` more (1000 for a page that says
nothing, 100 for one that does), the whole wait bounded by `--timeout <ms>` (30 s, `not_ready`). `--size 1280x720`,
`--query 'shot&t=4'` (added to the page's address), `--out out/page-shot.png` (a .png inside the project, never through a
link; an old picture there is removed first, so a failed shot leaves none), `--fail-on-error` (`page_errors`). The result
lists the page's errors (console.error and assert, uncaught exceptions, failed loads) and warnings, at most 50 of each. The
browser is Playwright's Chromium when Playwright is installed (playwright-core or playwright: Daedala depends on neither and
never downloads a browser), else Chrome or Chromium (`CHROME_PATH`, the usual places, Playwright's browser cache) driven
over the DevTools protocol through a pipe, in a profile made for the shot and removed after. The built-in examples' pages
say when they are ready. In the console it runs as a job, after the project's trust check; it is not available through MCP.

`daedala skill` says where the agent skill is (`skill/daedala`: a short `SKILL.md` and its topic references in
`references/`) and where each agent keeps its skills: `--target claude` (`~/.claude/skills/daedala`), `agy`
(`~/.gemini/antigravity-cli/skills/daedala`), `gemini` (`~/.gemini/skills/daedala`) or `cursor` (`~/.cursor/skills/daedala`),
with how to give it the MCP server; `--target <t> --out <dir>` writes the skill's folder there (never through a link).

`daedala mcp` serves `daedala_find`, `daedala_describe`, `daedala_catalog`, `daedala_inspect`, `daedala_render`,
`daedala_test` and `daedala_run`. The typed tools take named arguments, each checked for its type, range and length
before anything runs, against the limits the command line holds to (`RENDER_RANGES` in `src/render/render.js`,
`RENDER_LIMITS`, node and attribute names as the graph takes them, `set` at most 256 params of at most 65,536 characters
each as JSON); a wrong value is refused with `usage` (a render past `RENDER_LIMITS.pixels`, `over_limit`), and every path
is then held to the server's root as `daedala_run`'s are.

## Projects

A project is a folder with a `daedala.json` manifest (`daedala init` writes one; `daedala init --manifest <dir>` writes one
for an existing folder from its package.json). Both show what the project will run (for `--manifest`, the commands taken
from package.json's scripts and those scripts) and ask before they write and trust it; `--yes` answers, and with no
terminal and no `--yes` nothing is written. The schema is `schema/daedala.schema.json`:

```json
{
  "name": "rain-street",
  "title": "Rain Street",
  "scenes": ["scenes/**/*.ts"],
  "bakes": [{ "name": "bake", "run": "node bake.mjs", "outputs": ["web/public/data/**"] }],
  "outputs": ["web/public/data/**"],
  "params": "daedala.params.json",
  "page": { "build": "npx vite build web", "dist": "web/dist", "entry": "index.html", "dev": "http://127.0.0.1:4398/", "run": "npm run dev", "shot": "npm run shot" },
  "daedala": "^0.1.0",
  "plugins": [],
  "thumbnail": { "src": "thumbnail.jpg", "alt": "The street at night in the rain" },
  "cache": { "maxSize": "10G" }
}
```

`thumbnail` is the project's picture for the console and listings: a JPEG, PNG or WebP inside the project, 1280 x 720
(16:9) is the size to aim for, with alt text saying what it shows (a plain path works too). `project show` and `doctor`
warn when it is missing, not a picture or the wrong size. With the project's page running, `daedala project thumbnail
--from-page` takes one from the page and sets the field.

`cli` is for a project whose scenes need a loader of their own to find Daedala (an import map, a custom resolver): the
command that runs Daedala's command line there, such as `"cli": "node --import ./tools/register.mjs tools/daedala-cli.mjs"`.
The console and other tools run the project's scene commands through it.

Everything a project's cooks leave behind is in its `.daedala/` folder, which the console reads and the commands report:

| | what | command |
|---|---|---|
| `cache/` | each node's result, by the hash of its op, settings, inputs and Daedala's code; shared by the project's scenes and bake scripts; kept under a cap (5 GB by default) | `daedala cache --prune --stale \| --unused \| --max-size 2G \| --older-than 7d` |
| `index.json` | what each cache file is: graph, node, op, bytes, made, last used, cook time, the engine that made it | `daedala cache` |
| `log.jsonl` | the run log: every cook, node, assert, bake and output, tagged with its source (`cli`, `mcp`, `script`, `console`; `DAEDALA_SOURCE` overrides) and, for MCP, the client that drove it; rotated by size | `daedala log [--since 2h] [--type cook] [--follow]` |
| `graphs/` | a snapshot of each graph whenever its keys change, with what changed and why (settings, inputs, version, engine) | `daedala history [graph] [--key <key>]` |
| `outputs.json` | which nodes and keys made each file the bakes write, with its hash | `daedala outputs [file] [--verify]` |

- **Registry:** `daedala project add|remove|list|show` keeps the projects you work on in `~/.daedala/registry.json`
  (`$DAEDALA_HOME`, or `$XDG_DATA_HOME/daedala`). A cook or bake in a project registers it (`DAEDALA_NO_REGISTER=1` turns
  that off). Registering trusts nothing: `daedala project trust <dir>` shows what a project runs and asks (`--yes`).
  `daedala project discover [roots...] [--add]` finds projects under `~/Projects` and `~/github` (or the roots given): a
  `daedala.json`, a package.json that depends on daedala, or a scenes folder whose files export `graph(...)`.
- **Bakes:** `daedala bake [name]` runs one of the manifest's bakes in the project folder; its cooks join the bake's run in
  the log. A bake script records what it writes with `recordOutput(file, from)` (a node, nodes, a graph's outputs or keys);
  the export, cache and liquid ops record their own files.
- **Params:** `g.param('wind', { type: 'number', default: 4, min: 0, max: 30, step: 0.5, doc: 'm/s' })` returns the value
  from `--set wind=8`, the project's params file, or the default, checked against its type and range. It reaches the cache
  keys through the settings it feeds (a value a code op's function captures is not in its key: pass it through the op's
  `params`). `daedala params` lists the scenes' params; `daedala params set wind=8` writes the file.
- **Cost:** logging is buffered and written once per cook (and every quarter second during long ones), about 2 µs a node
  (`test/bench/log.bench.js`); an unchanged graph costs one hash; nothing here can fail a cook. `DAEDALA_NO_LOG=1` turns the
  log off.
- **Cache size:** the cache has a cap, 5 GB unless you say otherwise. After a cook that writes to it, the least recently
  used entries go until it fits; nothing used in the last half hour goes (another process may be cooking with it), so a
  single bigger working set can stay over the cap for a while. `DAEDALA_CACHE_MAX` (a size such as `20G` or `500M`, or
  `off`) wins over the project's `"cache": { "maxSize": "10G" }` in daedala.json; `daedala cache` shows the cap and how
  full it is. Every change to Daedala's own code makes new keys, so old entries can never be hit again: after the first
  good cook in a project, a process also removes the entries an older engine made (`DAEDALA_AUTO_PRUNE=0` turns that
  off). `daedala cache --prune` does the rest by hand.
- **Profiling:** `daedala profile` ranks the log's cooked nodes and ops by time (`--by peak`: memory); run with
  `DAEDALA_PROFILE=1` to sample each node's true peak memory.
- **Threads:** big occlusion and weather jobs run on worker threads with the same results as one thread; `DAEDALA_THREADS`
  sets how many (1: none).

### Editions

`daedala.json`'s `"edition"` (an integer; 1 when left out) picks the edition of Daedala's defaults a project's scenes are
written against (`src/project/edition.js`). An op setting may declare `editions: { 2: value }`: when a scene leaves it out,
it takes the value for the highest edition at or below its project's (else its `default`, or it is left out); the
resolved value is in the node's settings and so in its cache key. `describeOp` and `daedala describe --json` give each
such setting's `editions: { '1': value | null, '2': value }`; a plugin's op may declare them too. A scene's project is the
nearest one holding it, as trust draws the line: a project nested in another (its own `daedala.json`, `package.json`,
lockfile or registration) is never its enclosing project's edition, but its own `daedala.json`'s, else 1. Each graph's
edition is fixed when it is built (`graph.edition`): `graph(name, build, { edition })` and `loadGraph(file, { edition })`
say it for that graph or that load only (what `daedala project edition --set N --dry-run` uses to compare); otherwise a
scene takes its project's, a graph built in code the running script's project's, else the working folder's, and a loose
file the newest (`LATEST_EDITION`). A long-lived process (the MCP server, the console) loads a scene again when its
project's edition changes. `daedala init` writes the newest; `init --manifest` writes 1 for a folder that already holds a
project. Edition 1 is Daedala 0.1's `machine`, output for output: what edition 2 adds waits for edition 2 or for the
setting that asks for it (`contain` or a sand region's `margin` for thin sand walls; `collideAsDrawn` for a fractured
body's piece meshes and for `draw` in `machine.json`).

| Edition | What changes |
|---|---|
| 1 | Daedala 0.1's defaults |
| 2 | `machine`: `collideAsDrawn`, `clothContacts`, `ropeContacts`, `contain`, `wakeOnRule` true, `ccd: 'auto'`, `audit: { limit: 0.003 }` |
| 3 | `rigid`, `machine`: `scale: 100`, `air: true`, `checks: true`; `rigid`: `strictColliders: true` |

## Environment variables

| variable | what it does |
|---|---|
| `DAEDALA_HOME` | where Daedala keeps its own state (the registry, the console's token, plugin trust); default `~/.daedala`, or `$XDG_DATA_HOME/daedala` |
| `DAEDALA_CACHE_MAX` | the cache's cap: a size (`20G`, `500M`) or `off`; wins over daedala.json's `cache.maxSize`; default 5G |
| `DAEDALA_AUTO_PRUNE=0` | keep the entries an older Daedala made (they are removed after a project's first good cook otherwise) |
| `DAEDALA_NO_GPU=1` | behave as on a machine without a GPU: GPU ops fail with `gpu_unavailable`, `daedala test` skips the scenes that need it |
| `DAEDALA_GPU_LIMITS` | the headless GPU's buffer limits: `adapter` asks for the largest storage binding and buffer the GPU allows (one liquid past about 2.8 million particles), a number for that many MiB; unset keeps WebGPU's defaults (128 MiB a binding, 256 MiB a buffer) |
| `DAEDALA_REQUIRE_GPU=1` | make `daedala test` fail a scene that needs the GPU when there is none, instead of skipping it |
| `DAEDALA_NO_LOG=1` | write no run log |
| `DAEDALA_NO_REGISTER=1` | cooks and bakes do not register their project |
| `DAEDALA_SOURCE` | the source a run is logged under (`cli`, `mcp`, `script`, `console`) |
| `DAEDALA_AGENT` | the agent a run is logged under, when the MCP client does not say |
| `DAEDALA_LOG_MAX` | the run log's size before it is rotated (bytes; default 8 MB) |
| `DAEDALA_PROFILE=1` | sample each node's peak memory while it cooks |
| `DAEDALA_THREADS` | how many worker threads big occlusion and weather jobs use (1: none) |
| `DAEDALA_BENCH_SLACK` | a multiplier on the benchmarks' time budgets, for slower machines |

## Catalog and guide

`daedala catalog [words]` lists everything Daedala can do: ops, the solvers and nodes pages import, page modules,
commands, plugins and presets. Each comes with what it does and how to use it from a scene, a page, the command line and
MCP (`--kind`, `--category`; `daedala catalog <name>` for one in full). A page module's entry lists its exports with each
function's parameters (`details.signatures`), read from its text (`src/cli/signatures.js`), the same reading
`types/modules.d.ts` is generated from: every subpath's `types` condition in package.json, so a page that imports only
`daedala/solvers/cloth` is typed (its exports named exactly, typed loosely). `daedala guide` prints the guide
([guide.md](guide.md)), for people and agents alike.

## In a page

`g.export(name, node, { file: 'out/scene.glb' })` writes any result as binary glTF, which three.js's GLTFLoader, Blender and
game engines read: attributes such as foam travel along as custom attributes (`_FOAM`). The file (like `load`'s model) stays
inside the scene's project, links followed, and through MCP inside the server's root. The solvers are browser-safe subpaths: `daedala/solvers/swe` (shallow water; with `surf`, `daedala/solvers/surf`'s breaking, rollers and foam; with a sea, `daedala/solvers/swell`'s swell at its band, and `open()` to draw the same sea beyond it; `daedala/solvers/water-forces` and `daedala/solvers/surf-bodies` move a rigid world's pieces with its water; `daedala/solvers/surfboard` planes a surfboard on any wave (Savitsky) and throws its rail's spray, a heeled one lying as deep as a heeled plate has to, to carry its rider, `daedala/solvers/surfline` plans a surfer's line through the pocket and the tube; `daedala/solvers/windlift` reads a `createWindWaves` sea's height and slope on the CPU), `daedala/solvers/smoke`, `daedala/solvers/cables`
and `daedala/solvers/mpm`; `daedala/solvers/sdf` reads a baked signed-distance volume (distance and normal, on the CPU and in TSL); `daedala/solvers/body` makes a skinned animal's body from shapes hung on its bones (one smooth closed skin, weighted to the bones; cuts carved out of it sharply or, `soft`, with a rounded edge), for `daedala/solvers/gait` to walk; `daedala/character/*` rigs, poses and animates people and animals that use their hands: `rig` (limits measured on the rest pose), `ik` (two-bone limbs, look, spine, damped least squares), `hand` (grips closed until the fingers touch), `motion` (`createPerformer`: a timeline of actions as poses, the feet planted, the hands on what they hold), `clip` (keyframes within a tolerance, sampled at any time), `makehuman` (MakeHuman's CC0 assets read and fitted), `face` (blinks, speech shapes, smiles, brows, squints and yawns as seeded functions of time; the jaw and lids as bones, MakeHuman's expression units as morph weights, the controls read back from a played clip), `dog` (a dog from proportions: `dogSkeleton`, `dogBody` with the caller's coat pattern, `dogFur`, `createDogMotion`) and `quadruped` (`createQuadruped(rig, spec)`: `plan(activities, { ground, seed })` once, then `pose(plan, t, { attention, events })` at any time: gaits with planted feet and toe-off, Dubins routes, postures and the animal's own order of changing them, habits by mood; `attention(t)` asked for the last moments too, its points as they were then, the head following under `spec.lookKernel`; `rate`, the story's rate as the page plays it, keeping the habits and the look to the viewer's time); `daedala/nodes/fur` draws fur on any skinned creature (`furRoots` by area and density with grooming maps or fields and locks, `furStrands` as camera-facing ribbons in one draw with a level of detail by count, `HairLightingModel` and `furBaseMaterial`); `daedala/nodes/human` shades them (skin from measurements: light scattered under it pre-integrated over its curvature, the face's specular by region in two lobes, with a face's own pores, lines, colour, lips and wet rims by its landmarks and age; cloth by weave with seams, stitches, hems, folds driven by the joints, wear, dust, pockets, buttons and rivets; hair with strand edges; eyes with a limbal ring under a clear cornea; brows and lashes as blended cards; a tongue); `daedala/solvers/burnstate` burns a tree piece by piece (needles catch in seconds, twigs, then limbs; the bole chars its skin; char glows away; limbs break off where they have burned through, to hand to the rigid solver) and `daedala/nodes/char` draws it (black alligator char whose cracks glow while the wood is hot, thin wood burning through, greying over the years) and `daedala/solvers/embers` flies the embers a fire throws (lifted by its updraft, carried by its wind, glowing and cooling, the hot landings counted for spot fires); `daedala/sound` makes the sounds from the simulation (thunder from the bolt's own channel, late by its distance and duller further off; crackle, wood breaking, bird song, noise; falling water and a stream's babble from their bubbles (Minnaert's frequency) by flow and drop, rain at the Marshall-Palmer rate on leaves, a roof or water, wind in leaves with the twigs' Aeolian tone, a wind bell's partials, the deer scarer's knock as a closed pipe, footsteps on gravel, stone, wood or moss, crickets at Dolbear's rate for the temperature, garden birds' songs; a clock's tick and tock (an anchor escapement's release, drop and lock, ringing the pallet arm, the escape wheel, the plates and the case's panels and air) and its bell (a hemispherical shell's modes after Rayleigh, struck by a hammer, the hour as blows at the strike train's interval); impacts from contact events (`impactSound`: Hertz's contact time ringing both bodies' modes by material and shape, at an absolute level by speed and mass; `createImpactBank` reuses them by bucket for hundreds of hits); fracture by material (`daedala/sound/fracture`: `fractureSound` breaks glass of three kinds, wood, ceramic, ice, concrete, brick and sheet metal from a fracture solver's events, each from its physics: Hertz blows, the body's and the fragments' modes, the crack's acoustic emission, grains after PhISEM; `createFractureBank` reuses them); and a soundscape that plays them in a page, louder and duller by distance, panned by direction) and turns the solvers' events into what to play (crowns taking fire, limbs breaking, the roar from the heat the flames release); `daedala/solvers/combustion` runs fire live (its lights() say where the flames are for lighting the scene round them) and `daedala/nodes/fire` draws it (soot glowing at its temperature by Planck's law, black smoke lit by the flames); `daedala/solvers/lightning` grows a lightning bolt in plain JavaScript in tens of milliseconds, with the leader's and the strokes' timing and thunder's delay; `daedala/solvers/succession` runs the ecology after a fire in yearly steps and reads back any year's plants without re-running; `daedala/solvers/campfire` runs a campfire piece by piece in plain JavaScript and records it frame by frame for a page (`runCampfire`), with `heatAt`, `roastHotdog` and blackbody colours, someone blowing on it (`blow: [[t0, t1, at, speed, mouth]]`: with a mouth, breaths whose jet strikes the fuel and spreads over it, the fire's course their average, each breath's quick heating of the char it reaches recorded as `dTb` and its lean as `series().blow`/`blowDir`), and `solids: (x, z) => y`, the top of fixed things such as a ring's stones (-Infinity where there are none), for falling wood to rest against and not in; `daedala/solvers/urbanfire` runs a town's fire in plain JavaScript (light a building, advance it, pull houses down for a firebreak, put water on a fire or wet the walls next to it; each building's times: caught, fully involved, roof open, fallen in, out); `daedala/sound` also has the alarm by era (a tuned church bell's partials, a hand bell, an engine's gong, a steam whistle, mechanical and electronic sirens) and a building falling in; `daedala/solvers/firespread` runs a fire live in plain JavaScript (light it, advance it each frame and get the cells that caught, torched or burnt out; change the wind or moisture, dig a break, throw embers, lay retardant: where it lands as thick as the fuel needs it holds, and on the flames it puts them out); `daedala/solvers/gait` walks legged animals (quadrupeds and birds): gaits as cycles of the legs (a four-beat lateral walk, a trot, a bound) whose stride grows with speed and advances by distance, feet planted where they land and fixed until they lift, swinging in an arc to under the hip half a stride ahead (or, wading, lifted out, carried over the water and set straight down on a foothold a rule allows), stopping without a foot left in the air, two- and three-bone leg IK onto the ground and a bird's leg (the thigh following the fold, the ankle bending back), the body's rise and fall, pitch and head bob; `daedala/nodes/fish` shades fish from the creature's attributes (rows of overlapping scales, fin rays, eyes whose pupils turn toward the camera with a catchlight, the gill cover's edge or a shark's slits, each fading out where it would be finer than a pixel or two); `daedala/nodes/vat` plays the vat op's textures (`loadVat`, then `vatNodes` in a material or `createVatInstances` for many copies in one draw, each at its own time); `daedala/nodes/impostor` draws far things as impostors (`bakeImpostors` in the page from the meshes' own materials, or the `impostor` op's files with `loadImpostorAtlas`; `createImpostors` draws thousands in one call, each a quad facing the camera that finds the surface along its line of sight through the nearest view's depth and blends the views that see it, turned about y or, with `rotate: true` and a whole-sphere bake, by any rotation (corals tilted to the rock, fallen logs); `ditherKeep` hands off to the mesh pixel by pixel); `daedala/nodes/stars` draws the night sky (the Yale Bright Star Catalogue's stars where they stand for a latitude and a sidereal time, coloured by their B-V, dimmed and reddened by the air and twinkling toward the horizon; a faint field to magnitude 9; the Milky Way in galactic coordinates with its bulge, star clouds, Great Rift and dark clouds; optional constellation figures; all in cd/m^2 for one exposure with a twilight sky); `daedala/nodes/wood` draws wood grain board by board (each its own log: rings, cathedral figure, knots, tone), so no two boards repeat; `daedala/nodes/trees` moves trees in the wind in layers (the trunk leans and sways with the gusts, limbs bob, needles flutter). `daedala/nodes/palms` builds coconut palms from a seed (`palmGeometry(seed, options)`: a tapering trunk ringed with leaf scars on a curve leaning toward -z, a crown of arching fronds whose leaflets hang in a V, dead fronds, coconuts; heights, fronds and leaflets within ranges from Cocos nucifera) and draws them (`palmMaterial`: the crown swaying, the fronds bobbing and the leaflets fluttering in the wind, the low sun through the leaves); build a few and place them many times. A tree's levels of detail come from the same grown skeleton: fewer, larger sprays (needles' every and size) and wood without its twigs (blast by radius, fewer sides) for the middle distance. `daedala/solvers/glass-cracks` breaks soda-lime glass in plain JavaScript (`annealedFracture`: a struck pane's crack network in time, the Hertzian cone, radial cracks by the measured law, branching, concentric arcs, the fronts at the terminal 1,510 m/s, its faces as shards; `annealedFractureJob` the same over frames; `temperedFracture`: dicing by the stored stress, the front at 1,466 m/s, with `en12150Count` and `z97Largest`), `daedala/solvers/glass-shards` flies the pieces with the ball's momentum (exact between floor strikes, snapping when struck hard; recorded as segments, posed at any time by `shardPlayer`), `daedala/solvers/glass-rigid` flies them as Rapier bodies that collide with one another, the stands, the floor and the targets either side (whole until the ball crosses them, then a frame round the hole), recorded as tracks, `daedala/solvers/glass-laminate` holds a laminate's cracked plies on a PVB sheet (the cloth solver; PVB's measured modulus, failure strain and loss factor) that bulges round the ball, holds it or tears (its penetration energy checked against Kida et al. 1990), `daedala/solvers/glass-bottle` bursts a bottle of water at its hoop stress (water pumped in, or squeezed in a press), and `daedala/nodes/broken-glass` draws them (pieces in one draw from a float texture, transmission with float glass's absorption and the green of its edges by the light's path, fracture faces with rib marks and hackle, a lab pane's prints, smudges and dust seen in the highlights (`glassSurfaceMap`), cracks drawn as far as the front has run (their mirrors with the same relief, moved onto a page's reflection probe with `setEnvironment`), a laminate's interlayer whitening as it is drawn out across the cracks (`interlayerBridges`) and its cut edge, round dust or water drops, a studio of softboxes for the glass to reflect. `daedala/solvers/bonds` holds pieces together with bonds that carry stress (a beam across each shared face with tension, shear and compression strengths and a stiffness, softening by its fracture energy; steel that yields; bars that slip in concrete): `brickWall` lays a stretcher-bond wall whose mortar fails before its bricks, `createBondNetwork` runs any set, and the rigid world's `addBonds` steps it with Rapier. Stiff bonds need small substeps (`stableDt()`, about 10 us for brick masonry); live, `soften` divides their stiffness and their strengths by its square root so an impact still breaks the same bonds. `daedala/solvers/shell` runs thin metal in plain JavaScript (`createShell`): a can crushed in a press, a panel dented by a ball, a sheet torn. Membranes and hinges yield and harden, so dents and folds stay; past the failure strain the mesh splits and the tear runs. Plates (`platens`) press or pull with a load reported, spheres trade momentum with the triangles they hit, folds push on each other (`selfContact`). Its step is the explicit one metal allows (the narrowest triangle's height over about 5 km/s): live, film metal in slow motion (a 0.5 m panel of 35 mm triangles costs about 1 ms a frame at 1/1000) or press it with `massScale`; bake the fine meshes. `recordShell` records a run with tears for a page to play with one index buffer. `daedala/solvers/cloth` also tears sheets (`tear: 'paper' | 'cardboard' | 'fabric'` or a material's own strength, strain at break and tear energy). The sheet parts along the line of greatest strain (a weave only along its threads). The solver copies points where it parts, and a page re-reads `tris` when `version` changes. `tearSheet` and `edgesAlong` build sheets and starter cuts, and `tornFrames` plays a baked tear with its final triangles. `daedala/solvers/liquid` runs
water in 3D live (a box of a few metres at 60 fps), with jets, fills, and bodies from a rigid solver that the water pushes
(`daedala/solvers/liquid-rigid`); `daedala/solvers/liquid-swe` sets it into shallow water and `daedala/solvers/liquid-ocean`
into the sea (its open sides, and its floor in deep water, take the waves in and let them out in height and velocity, its
level held to the sea's; fed from the open sea even in a sheltered cove, its waves shoaled to the depth there; the liquid
op's `sea` setting measures it and bakes a stretch of big sets into a streamed cache for a page to play);
`daedala/solvers/liquid-whitewater` makes its spray, foam and bubbles in a particles pool.
`daedala/solvers/liquid-surface` draws it as a smooth surface made in screen space from the particles (a real surface in the
scene: lit, refracting what is behind it, tinted by its depth, white with foam, seen by reflections in screen space and
temporal anti-aliasing), and its whitewater; `daedala/solvers/liquid-mesh` meshes it on the GPU for close-ups.
The sea's and the surf's look: `daedala/nodes/sea` shades any ocean or surf surface from the physics of each part: Fresnel's
law for sea water (exact), the sun's glitter and the sky's reflection averaged over the slopes too small to draw (Cox and
Munk's for the wind, less the FFT cascades that are drawn, each cascade fading by the pixel's footprint and handing its
variance back: `chopSlope`; Bruneton, Neyret and Holzschuch 2010), glitter as separate glints where few facets fall in a
pixel (`glitterSparkle`), the sky mirrored by the slopes one sees at a low look, which lean to the eye and mirror less and higher than the drawn facet (`lobe`, `seenReads`), the water's own light from `daedala/solvers/medium`'s spectrum (`seaOpticsJS`: Lee et al.'s
remote-sensing reflectance, `rrsWith` adding what the surf carries), light through thin water by Beer-Lambert over the path
(`thicknessInHeightfield` marches a height field) and the sun scattered in it with a phase function fitted to Petzold's
(`waterPhase`). `daedala/nodes/foam`: lace from cellular borders carried by the flow, tearing as it thins and handing over
to its own mean cover far off (`laceFoam`), foam lit as a scattering slab (`foamLight`). `daedala/nodes/sdfwater`: a
breaking wave's water given as a narrow-band signed distance field in a (turned) box, raymarched: the real path through a
pitching lip (Beer-Lambert by wavelength, total internal reflection along a curling sheet), the reef and anything opaque
found by the depth buffer, reflections, the sun's shadow and the sky's light traced through the field, aeration whitening
it, a thing that lies on the water pressing it down and leaving its track of air (`press`, `moreAir`), the water before the wave mirroring the wave and the sky past it (`skyline`; `facetMirror` by the drawn facet's one ray alone), its white water lit by the way each facet faces under a low sun's sky (`skyOn`), two frames carried along their velocities and blended for slow motion, the surface from below when the camera is in
the water, and `lightThrough` for the sea floor's light under the wave. `daedala/nodes/spray`: droplets and mist on the
particles solver with the air's drag on a sphere (Stokes, Schiller and Naumann), drawn as light: parcels of droplets, a
droplet phase function, motion blur over the exposure. `daedala/nodes/palms`: coconut palms built from a seed (`palmGeometry`)
and moved by the wind (`palmMaterial`).

`daedala/solvers/mpm-solid` is the material point method for solids that crack (CD-MPM, Wolper et al. 2019; AnisoMPM,
Wolper et al. 2020): each particle carries its deformation gradient (as F - I), damage and, for wood, its grain; elasticity
is fixed-corotated (wood adds a fibre term along the grain), plasticity von Mises with `tau0 + (rate / A)^(1/n)` (clay, ice),
and damage AnisoMPM's phase field driven through a crack band so that a crack takes the material's fracture energy G_c (wood:
its matrix by Hashin's criterion in the grain's frame, its fibres by a damage of their own, so splits run along the grain); where
a cell is too coarse for that (porcelain at a few mm) the strength drops by Bazant's rule, sqrt(2 G_c E / dx). Broken
material that opens up leaves as dust. The materials and their sources are `daedala/solvers/mpm-solid-materials`. The
cells want at least three through a thin target's thickness (a 9 mm porcelain plate was only punched through at two, and broke
across at three). The
explicit step is stiff-limited (`dtMax(cfl, extraSpeed)`: 0.1 to 0.3 microseconds at mm cells), so a solid is run only
over its impact and handed to rigid bodies after. What gravity adds in so short a step, and the way a slow solid goes in it, are
smaller than the grid's fixed point and a 32-bit position can hold: every such rounding is offset by a hash of the particle
and the substep, so on average nothing is lost, a solid at rest falls by g t^2 / 2 and a floor carries its weight, and the same
run still gives the same bits (test/unit/mpm-solid-gravity.test.js). `daedala/solvers/mpm-fragments` cuts the pieces (`fragments(...)`; with
`apart` crushed grains that flew that far apart are grit, not pieces, and with
`erodedLayer` what eroded is kept out of the fragments' crack bands and grown into dust pieces one chunk each), meshes
them in the rest shape and gives each its mass, velocity and spin (`pieceMotion`); `daedala/nodes/fragments` draws them
(their broken faces as each material's inside: oak's end grain with its pores and rays, torn fibres in relief, concrete's
voids, porcelain's glaze band with `depth`, ice crushed white with `crush`, each vertex hidden from when its material eroded with a mesh's `gone` and
`front.gone`; `origin` lays the look by the object's place in the page when the solver has a frame of its own; `fragmentLook` samples a look in a compute
pass). A solid's sizes are held to `SOLID_LIMITS` before anything they size is made. Measured checks
(test/unit/mpm-solid.test.js): concrete's cylinder and Brazilian strengths against EN 1992-1-1, oak
splitting along a sloping grain and round a knot, ice brittle at a ball's rates (Glen's law against Petrovic's strengths),
clay denting where concrete breaks, and the ball's momentum against what the target and its supports take.
`daedala/solvers/mpm-bodies` gives the material point method moving solids (rounded boxes) that take the push of the sand
they stop; given the cell size (`createMpmColliders({ dx, margin })`, and `collide: col.collide` passed to `createMPM`),
walls may be as thin as they are drawn, each particle kept on its own side of every body. `createMPM({ friction: { sand } })`
sets a material's own internal friction; a machine's sand regions take `grainFriction` and `margin`. A machine region's `keep` boxes say where its material belongs; the report gives the share outside them
(`regions.<name>.outsideMax`), and each measure the share it holds (`fraction`). Sand packs where its grains meet (a contact
density, 0.62 of packed) instead of standing as a loose foam. Every folder these write (`out`, `cache.dir`, the cache op's `dir`) stays inside the scene's project and, through
MCP, the server's root; a region's name is one plain name. Tracks, caches and timelines from elsewhere are checked against
`TRACKS_LIMITS`, `CACHE_LIMITS` and `TIMELINE_LIMITS` before anything is fetched, unpacked or allocated.

A wave that overturns: `daedala/solvers/liquid-surf` sets a 3D liquid region into a shallow run (`coupleSurf`), measures the
air under the lip (the liquid op's `sea.overturn`) and gives closed air its own pressure (`trappedAir`, the op's `air`);
`daedala/cache/barrel` stores its water frame by frame as a narrow-band distance field with velocity, air and the bubbles'
size, and reads it back (`barrelField`). `daedala/solvers/run-state` saves a long solve between two steps and goes on from it.
Touching a scene: `daedala/collide` sorts named sets of triangles (flags: solid to bodies, can be stepped onto, rays only)
into a bounding-volume tree, inline or in a Web Worker (a million triangles in about half a second), and answers `raycast`
(about a microsecond a ray), `down` (what you would stand on), `capsule` (an upright body pushed out of walls but not out of a
step) and `sphere` (a thrown pebble); `daedala/walk` is a first-person walker on it (WASD, mouse look, stairs up to its step,
sliding round the rest, glides, and `pose`/`release` for a tour); `daedala/pick` answers a click with the nearest of many
sources (the collider's triangles, a height field, a plane inside an outline, balls in a grid such as leaf sprays, your own).
Big runs are baked and streamed: the liquid op's `cache` setting (or the `cache` op for any result with frames) writes compact
gzipped chunks of frames; `daedala/cache`'s `createCachePlayer` fetches them ahead as a page plays and moves each point on
by its velocity between stored frames; a player draws like a live liquid. With Vite, set `resolve.dedupe: ['three']` so they share the page's three.js.
A machine's run is baked the same way: the machine op's `out` writes `daedala/tracks` (every part's position and rotation a
frame, and the cloth's and ropes' points; `loadTracks(url)`, then `pose`, `apply`, `matrix` or `pointsAt` at any time,
scrubbed forwards or back), and `daedala/solvers/machine` runs a machine live on Rapier. `daedala/director` is a camera
director for a baked run: shots per stage (cut, track, orbit, push, crane, wide), slow motion as a playback-time map
(`timeline.simAt`/`realAt`), a closing reveal; `at(r)` is pure in playback time, and `frameShot` fits points in view.
A machine body's draw pieces may come from one of its inputs (`drawFrom`: an input, 2 onward for models and cooked nodes, or
`{ input, by, only, pivot, collide, look }`): the input's polygons where they are, put in the body's frame, a piece a group
of its prims (`by`: `mat`, else `part`, else one piece; `only` the groups taken), the body placed by a glTF empty of that
model (`pivot`, from `detail.load.empties`) when it gives no pose of its own. What making them holds is counted on the
node's account first, their work on `machineShapes`, and each piece is held to `MACHINE_LIMITS` as a written one is.
`daedala/pieces` gives pages and scripts the same: `geoToDrawPieces(geo, { by, only, frame, collide, ... })` and
`emptiesOf(geo)` (also exported from `daedala`). `load` keeps a glTF's material names (prim `mat`, `detail.load.materials`),
its empty nodes (`detail.load.empties`: name, position, quaternion, scale and extras, at most `GLTF_LIMITS.extras`
characters of extras in all) and, with `weld`, a corner's own uv and normal where they differ from its welded point's.
`daedala/solvers/machine-drawn` is one source of shape for a machine: a body's `draw` pieces (box, roundBox, sphere,
cylinder, capsule, cone, torus, tube, lathe, extrude, mesh) give the page its geometry (`drawnGeometry`) and the machine its
colliders (`drawnColliders`: primitives exactly, rings and tubes as capsules, lathes as boxes sector by sector, meshes as
hulls or, `collide: 'decompose'`, convex pieces), so what is seen is what collides; `collide: false` draws a piece only. At
edition 2 the machine op makes colliders from `draw`, lets cloth and ropes (chains of beads: `tracks` `rope:<name>`)
collide with the bodies both ways, keeps liquid and sand out of every body in their box, and audits the run
(`detail.machine.penetration`: parts, cloth, ropes and particles; pairs in `joined`, joined by a joint, or gears in mesh are
left out). The audit is one of the scene's checks however the run was got (cooked, or from the cache: an op's
`reports(value, settings)`). What a machine may ask for is bounded (`daedala/solvers/machine-limits`): `MACHINE_LIMITS`
(bodies, colliders in all, a hull's points, a mesh's triangles, a body's pieces, a draw piece's segments, rings, profile, tube
points and outline, ropes, a region's boxes and a sand region's substeps a frame), checked when the graph is built or
before anything is made, and its work budgets, the `machine...` keys of `WORK_LIMITS` (its shapes, steps, cloth, ropes'
beads, cloth and rope contacts, broken pieces, the sand and liquid regions and their boxes, the audit and its particles),
counted before or as the work is done; what it holds is in its node's account. Past a budget the cook fails
with `over_limit`, but the audit stops where it is instead (`penetration.stopped`, not ok) and the run is kept; a script
raises every budget with `cook(graph, { limits: { work: N } })` (at most 64). The audit tries only parts side by side
along one axis (a sweep), and makes a shape's surface points without making all of them first.
`daedala/solvers/colliders` is the one collider builder for every convex piece the machine and the rigid op hand Rapier
(measured on Rapier 0.21, `COLLIDER_RULES`): a hull's faces as Rapier merges them (`rapierFaces`: faces within 0.0263 rad
are one); a flat face of more than 4 corners cut until none is, by parallel planes, a fan of diagonals or slices round its
middle, whichever makes fewest pieces and no sliver, and whose pieces hold the volume cut (to within a layer 2 um thick, the builder's own corner tolerance,
over them, `keepsVolume`; a cut that does not is refused and counted, `report.refused`; a slice is two where it would span
180 degrees or more) (`cutCorners`: Rapier's contact takes 4 corners of a face, and a cube
resting on a 6- to 24-sided post sank 19-41 % of its size into it; the machine cuts its fixed bodies' hull shapes and
drawn pieces, a moving body's with `faceCut: 'all'`, and the rigid op its pieces only with `faceCut`); a piece longer than 100 times its thickness cut across (`cutAspect`, an error if its lengths do not hold its volume); a prism
that is not convex (an extrusion with notches or holes) cut into its convex pieces (`prismPieces`); and each piece given
as its own faces (a convex mesh), checked outward and closed, Rapier's volume of it checked against what it was given
(`colliderDescs`; a compound collider when a piece is several; a hull's slivers, three corners in a row, join the face
they lie in, so a float32 hull closes). `colliderPieces(input, opts)` is the entry point. A drawn
`roundBox` collides as its drawn hull, an `extrude` that is not convex as its convex pieces. A `roundBox` shape weighs
its whole rounded volume (Rapier's round cuboid would take the inner box's; one with a half-extent of 0, a rounded
plate, rod or ball, its own inertia too; one with a radius of 0 as well has no volume, so no mass), and a sensor shape
weighs nothing on a body with solid shapes (a body that is all sensors carries its mass on them, as do the sensors left
on a breakable body once its solid pieces are all off).
`daedala check colliders <scene> [node...] [--json]` checks a machine's colliders as its run makes them: a cube dropped on
every face of every fixed body's colliders, flat and tipped, at the machine's own settings and a coarser step (`--cells
600x8,150x4`): how deep it went and whether it came to rest on the face or held off it; every body's colliders against what
it draws (0.1 mm, by the surface of their union, a face two of them share facing the same way on it; a ball, capsule,
cone or plain cylinder is exact, its drawing faceted; without collideAsDrawn, a body's own shapes against its drawing, a
primitive exact only at the drawn one's size and place, turned the same way as far as its symmetry shows); and bodies
that start inside each
other. Its JSON says the settings it ran with; `--prediction <m>` and `--scale <units a metre>` run it at another contact
prediction distance or world scale (edition 3's: `--scale 100`; `--prediction 0.0005` for a machine of small parts in
narrow gaps).
A machine's `surroundings` (draw pieces in the world's frame: a floor, walls, a bench and its legs) are the room it stands
in, given once: they collide as drawn at every edition and machine.json gives them to the page once, as `surroundings`
(their colliders' body in `bodies`, `__surroundings`, is marked `surroundings: true` and gives no draw), and the page draws
the room from the same numbers. A room the page draws by itself is not there for the machine (give it as `surroundings`, `scenery` or
fixed bodies with `draw`). A part that falls past every fixed body, or is still falling at the end, is reported:
`detail.machine.fell` (`{ part, body, why: 'below' | 'falling', t, from, y }`) with `detail.machine.lowestFixed` (of the
bodies fixed for the whole run). It is read from each part's recorded motion: a part falls where nothing holds it, its
vertical acceleration within a quarter of g of free fall (times its body's gravity scale) for 50 ms or more (both
chosen); `from` is when that began. Anything that holds it (a joint, a rope, a motor a rule switched on, a slider's
friction, a kinematic body, a surface it rolls down) shows in it and is not a fall; with the air on (edition 3) free fall
is with the part's own drag, so a light part at its terminal speed still falls; a weight on a slider whose friction
holds a tenth of it falls.
Which prediction distance each world uses: Rapier's own, 0.02 of its length unit, at every edition (edition 3 changes the
scale, not this): the machine's length unit is 0.05 m, so 1 mm; the rigid op's is its pieces' typical size (`size`, or
their median), so 20 mm for metre-sized pieces and 0.2 mm for centimetre ones. Set `predictionDistance` (m) when something
narrow sits between surfaces closer than that: a body at rest held up only by contacts Rapier predicted ahead, a gap to
everything it rests on, is listed in `detail.machine.hovering` / `detail.rigid.hovering` (`{ body or piece, gap, on }`, with
`hoveringHint` and the run's `prediction`), and `daedala check colliders` drops a cube down every hole of a fixed body's
drawn extrusion and shows one held at its mouth (`predicted: true`; `--prediction <m>` to try a shorter one). Measured: a
2.55 mm cube held 7.4 mm into a 4.85 mm bore at 20 mm, falling freely at 0.2 mm; under 0.3 mm a fast thin tile went
through a thin wall at 240 to 960 steps a second, so 0.3-1 mm is the range for small parts in narrow gaps. Shorter is not
free: at a fixed 0.5 mm a 1 m block dropped 2 m at 240 steps a second sank
22.85 mm into the ground in a step (0.07 mm at Rapier's 20.6 mm), and a contact found at exactly that distance was kept
stale while the body fell 2.7 mm through it (`fresh` refreshes it).
Known limits of Rapier 0.21 these come from: its ray casts on hulls are converged to about 1e-3 of the coordinates' scale
(at one unit a metre, rays down a 30 mm post were out by up to a millimetre), so no check here asks Rapier where a surface
is (they use the pieces' own planes, or a world scaled up); its hull contacts go wrong for pieces under about 0.02 units
(half-extent) whatever `lengthUnit` says; and it predicts contacts 0.02 `lengthUnit` ahead, which held a cube at the mouth
of a bore narrower than that in a world whose `lengthUnit` was a metre. Rapier reads back no contact impulses for a
compound collider of several parts (its force events are right). And, measured with the options: Rapier's soft contacts
sink stacks (five 5 cm boxes, 5.78 mm: about g / (2 pi 30 Hz)^2 a contact, times the load); two thin plates crossing edge
to edge are invisible to the position pass, which moves corners only; the energy self-check leaves out steps driven from
outside (forces, motors, springs, kinematic moves), so a machine with a motor is not energy-checked; and at 2,000 steps a
second with 4 iterations a corner can go about 1.8 mm in for one step before the pass runs.
`daedala/solvers/hull` is how the machine measures a hull, since Rapier's own point projection goes wrong for some small
flat ones: `convexHullFaces(points, work)` (three's quickhull, its faces wound outward; at most `HULL_LIMITS.points`
points), `hullPlanes(points, work)` (the hull as outward planes, coplanar faces merged) and `hullDistance(planes, p)`
(`{ d, n }`: the signed distance, negative inside, exact inside and over a face, and the outward normal).
`daedala/solvers/mpm-bodies` gives the material point method moving solids (rounded boxes) that take the push of the sand
they stop; given the cell size (`createMpmColliders({ dx, margin })`, and `collide: col.collide` passed to `createMPM`),
walls may be as thin as they are drawn, each particle kept on its own side of every body. `createMPM({ friction: { sand } })`
sets a material's own internal friction; a machine's sand regions take `grainFriction` and `margin`. A machine region's `keep` boxes say where its material belongs; the report gives the share outside them
(`regions.<name>.outsideMax`), and each measure the share it holds (`fraction`). Sand packs where its grains meet (a contact
density, 0.62 of packed) instead of standing as a loose foam. Every folder these write (`out`, `cache.dir`, the cache op's `dir`) stays inside the scene's project and, through
MCP, the server's root; a region's name is one plain name. Tracks, caches and timelines from elsewhere are checked against
`TRACKS_LIMITS`, `CACHE_LIMITS` and `TIMELINE_LIMITS` before anything is fetched, unpacked or allocated.

The rigid op's and the machine's Rapier worlds take options that are off unless a node asks (or its edition gives them):
`scale` (Rapier's units a metre), `predictionDistance` (m), `positionPass`, `fresh`, `keepMotion`, `air` and `checks`, and
the rigid op's `origin: 'pieces'`; pages and bakes have them in `createRigidWorld(R, { ... })` and a machine's spec.
`daedala/solvers/position-pass` (`createPositionPass(R, world, { K, slop, iterations, beta, maxSpeed, deepDepth, shock,
trustDepth, skip })`: `add(body, parts?)`, `run(dt)`, `stats()`; `partsOfBody`, `meshParts`) moves bodies out of what they
lie in after each step, positions only (with `stopInto`, which the worlds turn on, also a body's speed into a fixed body it
is pushed out of), from their own convex parts (a corner's depth to the body's outer faces, pushed out
through the face it crossed, Gauss-Seidel with shock propagation); `daedala/solvers/air-drag` is the drag law
(`dragFactor`, `areaAlong`, `hullAreaVectors`, `prismFaces`, `terminalSpeed`, `AIR`, `DRAG_COEFFICIENTS`);
`daedala/solvers/rigid-motion` has `originFrame`, `freshHooks`/`markFresh`, `createMotionKeeper` (keepMotion, and the motion
lost to rounding measured frame by frame) and `createRigidOptions`, which puts them round any world's step (a body's info
in metres and kilograms at any scale; `skipPair(a, b)`: pairs the world's own contacts leave out, which the pass leaves
too, the machine's `joined`); `daedala/solvers/bake-checks` is `createBakeChecks` (energy, momentum, masses, motion: a
body's height energy is m g h times its gravity scale, momentum is checked along the axes no body of a group is locked
on, and a machine's breakable body with every piece broken off leaves them). What they found is `options` in
`detail.rigid` and `detail.machine` (and `options()` / `report().options` live); with `checks` it is one of the scene's
checks.

No node's output may be larger than `GEO_LIMITS` (`src/geo/limits.js`: 2^24 points and prims, 2^26 vertices, 2^28
values, counting attribute values, field layers and recorded frames, and 2^28 characters of str attributes), unless its own
settings ask for more (an op's `limits(settings)`: scatter's `count`, never past `GEO_CEILING`); `cook(graph, { limits })`
sets other limits for every node of a cook, and no op's settings raise them past those. Ops that allocate from their
settings check what they are about to make against the node's limits (`ctx.limits`, `plannedFits`) before they allocate
it; a disk cache file is held to them from its header. The plant, twig, kit and moss builders stop at
`GEO_LIMITS.builder` points as they grow, and the solvers' step loops count their steps; past any of these a cook fails
with `over_limit`. Every setting is held to `SETTING_LIMITS` (`src/graph/graph.js`: a list's entries, a string's
characters and all its strings' characters together, how deep and how large an object, array or any setting is, the
entries of a Map or a Set and the bytes of an ArrayBuffer counted too) and an op's settings to its own check, whatever
their type (object and array settings to their shapes, `src/ops/shapes.js`). Files and
settings from elsewhere have limits of their own: `PNG_LIMITS`, `MAKEHUMAN_LIMITS`, `CLIP_LIMITS`, `CAMPFIRE_LIMITS`,
`DESERT_LIMITS` and `DESERT_SCATTER_LIMITS`.

While it cooks, an op holds its typed arrays and what its solver and the GPU allocate through one account per node
(`ctx.alloc(Type, n, what)` and `ctx.reserve(n, what)`, `nodeMemory`): no one array larger than the node's output may be
(`limits.values`), and all of them together at most four times that, refused before anything is made. A GPU buffer is
counted twice, on the GPU and in the array three.js keeps of it (a storage texture once). Every op and solver counts this
way, the machine and its regions included; a test reads every allocation in `src/ops` and `src/solvers` and holds each to a
list (`test/unit/security-r14-alloc-inventory.test.js`): in an op, an array is made raw only at a fixed size or as part of
the output after `plannedFits`; working arrays sized by the input go through the account. Plugin ops can use the same two
calls.

The work a node's loops do is counted the same way, from its settings and input before the loop starts, and held to its
budget in `WORK_LIMITS` (`src/geo/limits.js`), each in its op's own units:

| Budget | What is counted | Most |
|---|---|---|
| `snowSteps` | snowcover, drift: steps x max(cells, 65,536) | 2^36 |
| `snowMesh` | snowcover on a mesh: points x hours x 6 (its settling steps of ten minutes) | 2^32 |
| `walkers` | streets' walk: walkers x steps | 2^28 |
| `walkGrid` | streets' walk: cells x steps (the ground's blur and decay) | 2^36 |
| `routes` | streets' worn paths: routes x cells (each a least-cost route over the ground) | 2^28 |
| `colonize` | colonize: live attraction points + nodes, summed over its iterations (counted as it grows) | 2^25 |
| `rope` | rope: node passes, nodes x frames x (32 + substeps x (iterations + 3)) (its weather, steps, passes) | 2^31 |
| `crag` | crag's flows: count x maxLength / step | 2^20 |
| `shallow` | shallow: cell substeps, max(cells, 16,384) x frames x substeps | 10^11 |
| `cables` | cables: node passes, nodes x steps x substeps x (iterations + 3) (each substep's step, its passes) | 2^32 |
| `strands` | strands: node steps, max(roots x nodes, 65,536) x (frames x substeps + 2) | 2^37 |
| `strandsRecord` | strands' record: its search's terms (half the frames x frequencies) + frames read x 32,768 | 2^32 |
| `smokeProbes` | smoke's probes: their search's terms, probes x half the frames x frequencies | 2^32 |
| `smoke` | smoke: cell passes, max(cells, 65,536) x frames x substeps x (iterations + 32) | 7 x 10^11 |
| `liquid` | liquid: cell passes, each substep counted as it is taken, (max(cells, 131,072) x (iterations + 16) + particles x 4) a substep, what the jets emit each substep they are on (8,192 a dispatch, 4 a particle), and read-backs, whitewater, the fills' lattices and dispatches, a mesh fill's rays, the sea's search (liquidWork) | 2.5 x 10^11 |
| `firebrands` | firespread's embers: the firebrands its torching and crowning cells send, each spotted (counted as they come) | 2^31 |
| `crevasses` | glacier's crevasse lines: cells looked at for their spacing, round each seed and traced point (counted as they go) | 2^33 |
| `routeLegs` | route's searches: the cells of every leg's box, summed (each an A* over 16 headings) | 2^26 |
| `occlusion` | occlusion: ray casts, points or cells x rays x occluders, and two a triangle placed in a ray tree | 2^29 |
| `traffic` | traffic: car-steps, cars x (steps + 1 + streets / 256) + junction tables' arms^4 / 512 | 2^24 |
| `centrality` | centrality: source searches, sources x (nodes + edges) | 2^28 |
| `economy` | economy: its steps, decades, sites, candidates and pairs costed, searches (city/economy.js ECONOMY_UNITS, counted as they come) | 2^30 |
| `parcels` | parcels: pairs of corners, lots against their blocks and each other, cuts against pieces (counted as they go) | 2^30 |
| `grow` | streets' grow: proposals taken (1,024 each) and waiting in the queue each time one is taken (counted as they go) | 2^33 |
| `skeleton` | the city ops' polygons: pairs of vertices of their straight skeletons (16 a pair in its events), ear clipping and boxes (counted as they go) | 2^31 |
| `weather` | weather: rivulet steps, the most its drops can run (drip points x drops x rows below them) + texels of openings | 2^33 |
| `snowRays` | snowcover on a mesh: ray casts, points x rays x occluders, and four a triangle put in a ray tree | 2^29 |
| `obstacleRays` | smoke's, liquid's and wind's obstacles: rays up from the cells through closed meshes, one more a crossing, and one a triangle of their tree (counted as they go) | 2^28 |
| `sourceCells` | smoke's and shallow's sources: the cells each looks at, summed (smoke: its box's; shallow: every cell) | 2^32 |
| `cragField` | crag's field: samples, each meshed chunk's (chunk + 3)^3 and each point made, + chunks looked for / 8, its path's search's cells / 32, its bucket grids' cells / 4 (counted as they go) | 2^31 |
| `windLee` | wind's lee on the GPU: columns x the steps each scans upwind (reach / half a cell) | 2^42 |
| `windShelter` | wind's shelter (Sx): the field's cells x the cells each scans upwind (shelterReach / its cell) | 2^35 |
| `boids` | boids on the GPU: agent steps, frames x substeps x (max(agents, 256) + species + predators x (1 + agents / 16,384)) | 2^25 |
| `boidsStats` | boids' stats after the run: agents x 512 + species x agents / 32 + 4 x agents x predators, and each neighbour measured (counted as they go) | 2^32 |
| `kernel` | kernel: point runs, max(points, 8,192) x iterations | 2^33 |
| `cloth` | cloth: point passes, frames x (substeps x (points x (1 + boxes) + 3 x triangles + ties + tethers) + 8 x (points + triangles)), ties x points | 3 x 10^9 |
| `rigid` | rigid: body steps, frames x substeps x (max(bodies, 4) + points / 32 + static triangles / 128 + floating x 4 or 64 + moorings), points + static triangles | 8 x 10^7 |
| `rigidShapes` | rigid: making its pieces' colliders, points made into hulls + corners tried / 512 (the collider builder's, counted as they go) | 2^24 |
| `sdf` | sdf: distance tests, inputs x cells x (56 x sweeps + 8) + the triangles' bands + rows + 128 a triangle, and each cell no triangle reached x triangles | 5 x 10^10 |
| `fill` | fill: lattice steps, walks x layers x (1 + rows x (1 + sites)) | 2^31 |
| `lightning` | lightning: site visits, its lattices set up and relaxed, and every candidate and site each leader step looks at (counted as they go) | 2^34 |
| `streampower` | streampower: cell passes, max(cells, 65,536) x steps x passes a step (14 to 26) + 512 a cell after | 2^39 |
| `erode` | erode: cell steps, max(cells, 65,536) x (iterations + 32) | 2^36 |
| `pattern` | pattern: cell steps, max(texels or points + neighbours, 65,536, 2,048 x the busiest point's neighbours) x (steps + 64) | 2^39 |
| `combustion` | combustion: cell passes, max(cells, 131,072) x (frames x substeps x (iterations + 25) + 256) + profiles x max(columns, 16,384) x 512 | 2^39 |
| `particles` | particles: particle passes, frames x (substeps x passes x max(pool, 131,072) + emitters x 64) + emit dispatches x 131,072 + pool x 256 | 2^38 |
| `stone` | stone: point passes, each stone's points placed, weathered, broken, dressed and thinned (stone.js STONE_WORK, counted as each is made) | 5 x 10^9 |
| `smokeInitial` | smoke's starting velocity: each expression's terms x the faces it is evaluated on | 2^32 |
| `cornice` | cornice: cell steps, its growths (storms x cells x (10 + cells looked up and back), creep, profile), sections' distances, voxels (cornice.js CORNICE_WORK) | 10^12 |
| `remesh` | remesh: triangle passes, (iterations + 4, + 1 measured) x the larger of the mesh and what it becomes + 8 a triangle the splits add + voxel smoothing / 16 | 4 x 10^7 |
| `machineShapes` | machine: making its colliders, points made into hulls + triangles cut / 16 + outline corners tried / 512 (machine-drawn.js SHAPE_WORK, counted as they go) | 2^24 |
| `machineCloth` | machine's cloths: point passes as cloth's (cloth.js clothWork), every sheet's settling and run, its tethers to its pins with them | 6 x 10^9 |
| `machineRopes` | machine's ropes: bead passes, steps x 6 rounds x rope points x 2 + (chains) beads x 12 iterations x (frames x 8 substeps + 120 to settle) | 2^31 |
| `machineContacts` | machine's cloth and rope contacts: colliders tried point by point, and their planes measured (counted as they go) | 5 x 10^10 |
| `machinePieces` | machine's broken pieces: pieces placed, pairs and corners tried, and planes measured (counted as they go) | 2^32 |
| `machineSand` | machine's sand regions: cell and particle substeps (sim.js mpmWork) + 24 a particle read back and gone through (counted as they start and go) | 2^38 |
| `machineLiquid` | machine's liquid regions: cell passes as liquid's (liquidWork), frame by frame as they take their substeps, + 24 a particle read back (counted as they go) | 2 x 10^11 |
| `machineRegionBodies` | machine's liquid and sand regions' boxes: (cells + particles) x boxes, each frame (a sand region's each substep: counted as they go) | 2^46 |
| `machineAudit` | machine's interpenetration audit: shapes' points spread, poses, pairs tried and points measured over their planes (counted as they go) | 2^34 |
| `machineAuditParticles` | machine's audit of its particles: particles, the colliders round them and their planes (counted as they go) | 2^28 |
| `machineSteps` | machine: body steps, steps x (max(colliders, 64) + conditions, measures, joints, 6 a gear or rack, fuses x heat, 27 a float...) + 64 a step for each collider awake and moving (counted as it goes) | 4 x 10^10 |
| `mpm` | mpm: cell and particle substeps, frames x substeps x (max(cells, 65,536) + 4 x particles) + 24 a particle read back (sim.js mpmWork) | 8 x 10^11 |
| `expressions` | heightfield's layers, blast's select, shortestpath's from and to: each expression's terms past its first 16 x the elements it is evaluated on | 2^33 |
| `smooth` | smooth: point reads, passes x (points + two neighbours an edge) | 2^36 |
| `treeskeleton` | treeskeleton: node moves, smoothIterations x nodes | 2^29 |
| `ocean` | ocean: wave terms, the grid's points x its waves (components and swell) | 2^29 |
| `windwaves` | windwaves: texel passes, its steps x texels x cascades x (2 log2 size + 2), and the grid's points x (cascades + its Gerstner waves) | 2^36 |
| `uplift` | uplift: cell tests, cells x (16 + plates + every spine's segments) | 2^33 |
| `glacier` | glacier: cell steps, its time steps x max(cells, 1,024), every run's (counted as they go) | 1.2 x 10^10 |
| `settle` | settle: its tries (eight, and one a sphere placed) and looks in its hash (one a cell, one a sphere in it) (counted as they go) | 2^35 |
| `bake` | bake: samples, the triangles' boxes + cells x (16,384 + 2 x triangles in an atlas) + texels x (channels + 8 + 6 an occlusion look) | 2^36 |
| `campfire` | campfire: segment pairs, steps x (segments^2 + 64 x segments + 1,024 + wind and blow rows) for the most its fuel makes, + 40 a pair each time its view factors are made, + a falling piece's samples squared each time it is laid on solids (counted as they are) | 2^35 |
| `gravel` | streambed's gravel: stones looked at round each stone as the stones are moved apart, and nine cells each (counted a round at a time) | 2^33 |
| `roofs` | facade's roofs: corners looked at in their ear clipping, a pass over the corners and each corner tested inside an ear (counted as they go) | 2^34 |
| `succession` | succession: patch steps, years x (patches x (species + 16 + species^2 / 8) + 8 a plant + each flying species' seed rain transforms) | 2^34 |
| `corridor` | seracs' corridors: lane segments, every segment of every lane for each place tested against them (sites, blocks' corners) (counted as they go) | 2^33 |
| `rimeRays` | rime: ray casts, points x occluders, and four a triangle put in a ray tree | 2^29 |
| `microrelief` | microrelief: evaluations, each placement try x (1 + routes + sites + features placed) (nine of them a rill's), the field's cells x (1 + mounds, hollows and rills + 2 x sites), 1,764 a mound for its tail, and the maps' boxes' cells (the trampled ground's x (sites + routes)) (counted as they go) | 2^32 |

Each is sized so the most it allows takes about one to three minutes on an Apple M-series machine and at least ten times what the largest real scene asks (the built-in examples, the tests, and large scenes made with Daedala). Where both cannot hold, because ten times the largest real use takes longer than three minutes by itself, the budget keeps the ten times: `liquid` (some 4 to 11 minutes at most), `cragField`, `cornice`, `sdf`, `glacier`, `settle`, `bake`, `rigid`, `mpm` and the machine's `machineCloth`, `machineContacts`, `machineSand`, `machineRegionBodies` and `machineSteps` (minutes to tens of minutes at most). Work known only as it goes (the substeps a liquid takes, contacts found, stones placed) is counted as it is done and stops the cook as soon as the budget is spent. A setting that asks for more fails with `over_limit`, naming the product and its numbers. The counts are the op's own, never a clock, so whether a node fits never depends on the machine or its load, and its cache key is what it was. The one raise is a script's: `cook(graph, { limits: { work: N } })` multiplies every budget by N, at most `WORK_CEILING` (64); no setting, param or MCP `set` reaches it. The limit helpers refuse a count below zero or not a number, so a bound given the wrong way round fits nothing.

## Plugins

Everything Daedala can do comes in through a plugin. Its own ops, solvers and nodes are the core plugin; a project adds more
from its `plugins/` folder, from npm or from GitHub, and they work exactly like the core's: in scenes, in `daedala find` and
`describe` (which say where each op comes from), in pages and in the cache.

### Writing a plugin

`daedala plugin new <name>` makes one (inside a project, in `plugins/<name>`): an op, a TSL node, a check scene, a unit test
and a README. In a trusted project it shows the project as it will be with the new plugin and asks before it makes it
(`--yes` answers); so does a plugin folder of its own, which is trusted as it is made.
[examples/plugins/contours](../examples/plugins/contours) is one: an op that steps heights into terraces, and a node that
draws contour lines.

```js
// index.js: the plugin is the module's default export (a sketch: the example has the op, the node, a preset and checks)
import { definePlugin } from 'daedala';
import terrace from './ops/terrace.js';       // an op: a plain object, like the ones in src/ops

export default definePlugin({
  name: 'contours', version: '0.1.0', description: 'Terraces and contour lines',
  requires: { daedala: '>=0.1.0' },           // a semver range; a plugin made for another Daedala is refused
  ops: [terrace],
  nodes: { contour: './nodes/contour.js' },   // page modules, by path: solvers the same way
  commands: { stats: { summary: 'Count the terraces in a scene', run: async (args, ctx) => ({ text: '...' }) } },
  presets: { paddies: { op: 'terrace', settings: { step: 0.25, sharpness: 0.08 } } },
  checks: ['./checks'],                       // scenes whose asserts check it: `daedala plugin test contours`
});
```

- **Ops** are the same objects as Daedala's own (name, version, category, summary, inputs, settings, example, `cook`), and
  are checked when the plugin loads: names, versions, every setting's type, range and default. A plain object with these
  fields works too, so a plugin need not import Daedala at all; when it does, `daedala` and `three` are always the copies of
  the project using it.
- **Names:** an op `terrace` is also `contours:terrace`. A bare name the core or another plugin already has is an error
  (core names win); an op declared as `contours:terrace` stays in the plugin's namespace and never collides. Scenes call a
  namespaced op with `g.op('contours:terrace', 'steps', ground, { step: 0.5 })`.
- **Solvers and nodes** are browser-safe modules. A page imports them as `daedala:<plugin>/solvers/<name>` or
  `daedala:<plugin>/nodes/<name>` through the Vite plugin (below); an npm plugin may also export them itself.
- **Commands** run as `daedala <command>` (or `daedala contours:stats`); `run(args, ctx)` gets `{ _, flags, argv }` and
  `{ root, json, log }` and returns an object (printed as JSON with `--json`, or its `text`).
- **Presets** are named settings for an op: `g.preset('paddies', 'paddies', ground, { step: 0.3 })` makes a node from them,
  the overrides merged over them.
- **Caching:** the key of a node a plugin's op cooks holds the plugin's name, version and a hash of its code, so updating a
  plugin re-cooks its nodes and what reads them, and nothing else. Bump an op's `version` when its output changes on purpose.

### Using plugins

- **A project's `plugins/` folder:** each folder (or `.js`/`.ts` file) in it is a plugin, loaded with the project's scenes.
  It is the project's own code, like its scenes, so it needs no trust step.
- **From elsewhere:** `daedala plugin add <source>`, where the source is `github:owner/repo[#ref]`,
  `https://github.com/owner/repo` (or a `/tree/<ref>/<folder>` link), any git URL (`git+https://...`, `file:///...`), an npm
  package name, or a path. It pins the plugin (a commit SHA, an exact version, a path), hashes every file, and shows what the
  plugin contributes, looked at in a separate Node process that may not read your files, write, start programs or see your
  environment (Node's permission model: a seatbelt, not a sandbox, and the network stays open). `--trust` (or `--yes`, or answering yes) writes it to `daedala.plugins.json`, which goes into version control with the
  project, and trusts its files on this machine. `--namespaced` takes in a plugin whose op names collide: its ops are then
  only `<plugin>:<op>`.
- **Trust:** a plugin runs with full access to your files, so adding one is always explicit and nothing installs from a
  scene. A plugin loads only if its files hash to what `daedala.plugins.json` pins and that hash is trusted on this machine
  (`~/.daedala/plugins.trust.json`); one whose files changed since, by an update, a pull or a hand, is refused until
  `daedala plugin trust <name>`, which first shows its files and which changed, then asks (`--yes` answers; without a yes
  neither the lockfile nor the trust store changes). On another machine, `daedala plugin install` fetches the pinned files
  and checks them, and `--trust` shows each one's review and trusts them. `daedala doctor` checks every plugin.
- **npm packages** that are plugins (named `daedala-plugin-*`, or with `"daedala": { "plugin": true }`) are found but not
  loaded until added: `daedala plugin add daedala-plugin-<name>` reviews one.
- `daedala plugin list` shows the project's plugins and their state, `plugin show <name>` everything about one,
  `plugin remove <name>` takes one out. A project's `daedala.json` lists its plugins by name.

**Pages:** with Vite, `daedala/vite` resolves the `daedala:` imports, lets the dev server read the plugins' folders and keeps
one copy of three:

```js
// vite.config.js
import { defineConfig } from 'vite';
import { daedala } from 'daedala/vite';
export default defineConfig({ plugins: [daedala()] });
```

**Scripts** that build graphs themselves (bake scripts) get the plugins of the project holding the working folder; to choose,
`await usePlugins(dir)` first, after which `await import('daedala:contours/nodes/contour')` works in Node too.

## Tested physics

`npm test` runs the unit tests, the benchmarks in `test/bench/` (each with a time budget a regression would break) and `test/physics/`, where each solver is checked against an answer known beforehand: free fall,
Ritter's dam break, a lake at rest, Manning's normal depth, sheet flow from rain (kinematic wave), the catenary, a pendulum's
period, Coulomb friction on a slope, an Atwood machine's drop and its rope's tension, a ball rolling down an incline at
5/7 g sin θ, a Taylor-Green vortex, mass kept in a closed box, vortex shedding behind a cylinder
(Strouhal number), erosion keeping mass and stopping at the talus angle, a fractured block falling as one and settling, water's visibilities and the reds lost first with depth, a clear glass vanishing in even light, a layer of glass glowing no more than a black body, a hot glass ball blown, a rod hanging, twisted and drawn in by its own skin, a sheet spun flat and a ripple levelling as fast as theory says, a sheet cooling as its emissivity says, lattice patterns meeting rays where the same patterns drawn as plain sticks have wood, a lantern folding with no panel in another, noisy light gathered to its true mean, quieter than as many paths averaged, and none of it run over an edge, a light baker matching a rectangle's form factor and an integrating sphere, caustics keeping the light's total and focusing like a lens at the ripples' focal depth, a current squeezed to half the width running twice as fast, slowing and eddying behind a coral head, micro-relief leaving its flat sites exactly as they were and its mounds' sand in the lee of their shrubs, a boot print as deep as Bekker's sinkage for its weight (10.27 mm for a 10 cm plate at 10 kPa on dry sand),
bubbles rising at Stokes', the plateau's and the spherical caps' speeds, swelling by Boyle's law, all popping at the surface
and keeping their gas when they merge, seagrass swaying at the surge's period and kept out of rock,
a school of fish falling into line,
keeping its spacing, going round a rock, milling in a vortex and as one tall column, splitting round a predator and carried by the current, a campfire's char front at 0.5 to 1.1 mm/min under 50 kW/m^2 (0.62 measured), its plume's flame height within 20 % of Heskestad's from 15 to 250 kW, its heat released exactly its fuel's heat of combustion with 12 to 19 MJ per kg of wood gasified and its mass kept, a crib's peak within 45 % of Block's and Heskestad's crib rate, ember colours within 12 of 255 of the published blackbody colours, flame heights within 20 % of Heskestad's correlation over a 25-fold range of heat release, fuel catching after Rothermel's heat of preignition (wet fuel later in proportion), embers falling at their terminal speed and cooling with the time constant of their size, thunder arriving at the speed of sound and lasting as long as the channel's spread of distances, the dielectric breakdown model's fractal dimension, lightning striking the tallest point and weak strokes getting past it, a fire's
head and backing rates against BehavePlus, the wind's ellipse (Anderson's length per width) with its area growing as t^2, twice
the rate up the slope where Rothermel's slope factor is 1, a road stopping a grass fire, retardant holding at the coverage its fuel needs and not at a tenth of it, crowns torching only above Van Wagner's
threshold, a dog's route turning about at its least radius a half circle (pi r), its trot's stride its speed over its rate
with each fore landing with the other side's hind (Hildebrand's diagonal pairs) and its walk's feet a quarter stride apart in
a lateral sequence, the feet on the ground not moving. Where there is no closed-form answer,
it checks tested behaviour: after a fire, fireweed peaks within five years and is shaded out by twenty, morels fruit only in the first two springs on burned
ground, aspen suckers only within root reach, and half the snags are down by their published half-fall time. Liquid in 3D: still water staying still with its pressure hydrostatic at every depth, a dam break keeping every particle
and its volume within 1 %, its front between a still-water wave's speed and Ritter's, a jet falling on its parabola, slabs
floating at Archimedes' draft from the water's own pressure, shallow water through a liquid region keeping its volume
exactly, a region at sea following the waves. Surfing: Savitsky's planing equilibrium against a published trim table (Sancak 2021, to 0.05 % with its constants), a board on a steady face carrying m g cos(slope) and reaching the speed where Savitsky's drag balances the pull (within 1 %), a straight run's spray at the 2D planing jet's flux (within 5 %), a surfer in the pocket keeping pace with the curl (Hutt, Black and Mead 2001: along the crest at the peel speed, c / sin(peel) in all), planted feet on a fast rolling board. Wind waves: the FFT cascades and the Gerstner waves above their cutoff carrying JONSWAP's growth law for Hs together, each cascade's band its share of the spectrum, whitecaps at Monahan and O'Muircheartaigh's cover (also under cutoffs that leave the largest tile empty or a sliver), the GPU's transform the direct sum of its modes at any time, the slowest capillary-gravity wave at 23 cm/s. Wet sand: a lake at rest leaving its sand untouched, sand conserved under the swash, the sea soaking it and the sand above the swash at the capillary band over its table (Hallin et al.'s retention curve), swash marks at the run-up's limit, a step in the ground water spreading as erfc, a tide's range and lag in a beach's water table as Nielsen's (1990), water between the sand and the surface conserved, bed load at Meyer-Peter and Mueller's rate and none under Shields' threshold, the ground water finite and its water kept on centimetre cells and in coarse sand, sand beside a wall staying put, ridges past repose slumping alike along the grid, at 45 and at 30 degrees, a spill over sand found on the bed the water moved. The surf zone: a beach at rest staying still with its swell forcing and
surf passes on, Stoker's bore onto wet ground at the jump relation's speed (its roller too), a solitary wave's run-up within
5 % of Synolakis' law, a regular swell's run-up against Hunt's formula on 1:20 and 1:30 beaches (2 % and 20 % over it), the swell's height
just inside the band as set, foam where it breaks and not in the band; bodies in water: a box, a log and a float at
Archimedes' share under and their drafts, no blow of going in for a body that starts in the water, a log lifted off the sand by the tide to float at its draft, a float carried up
the beach by the surf. Glass (`test/unit/glass-cracks.test.js`): the crack front at soda-lime's terminal 1,510 m/s and no tip faster (Quinn 2016, Table 5.1), 11 radial cracks on 0.15 mm glass struck at 10.1 m/s and their count growing as V^1/2 (Vandenberghe et al. 2013), the Hertzian cone at 22.5-27.5 degrees slowly and 50-60 at 250 m/s, tempered glass passing EN 12150-1 and ANSI Z97.1 with its count growing as the stored stress to the fourth (Barsom 1968), the ball's momentum in the pieces, a shard snapping from a 1.3 m fall but not from 5 cm, laminated glass holding UN ECE R43's and EN 356 P2A's balls and torn by a 0.51 kg ball at 55 m/s; `glass-laminate.test.js`: Kida et al.'s penetration energy (a 2.26 kg ball on a 300 mm square: 90-144 J measured) and the rebound below an elastic sheet's; `glass-rigid.test.js`: shards that keep their speed and momentum through pushes, settle, snap or not by their length, bounce off a whole target and pass its hole; `glass-bottle.test.js`: the burst pressure against the 2.8-4.0 MPa measured for such bottles. Crackle (`test/unit/crackle.test.js`): the temperature at which an even glaze cracks, the
thinnest coat that does, and the widest and narrowest gaps its energy allows (Xia and Hutchinson 2000), right angles where cracks meet, a great circle on a ball. Failures that are understood but not yet
the beach by the surf. Glass (`test/unit/glass-cracks.test.js`): the crack front at soda-lime's terminal 1,510 m/s and no tip faster (Quinn 2016, Table 5.1), 11 radial cracks on 0.15 mm glass struck at 10.1 m/s and their count growing as V^1/2 (Vandenberghe et al. 2013), the Hertzian cone at 22.5-27.5 degrees slowly and 50-60 at 250 m/s, tempered glass passing EN 12150-1 and ANSI Z97.1 with its count growing as the stored stress to the fourth (Barsom 1968), the ball's momentum in the pieces, a shard snapping from a 1.3 m fall but not from 5 cm, laminated glass holding UN ECE R43's and EN 356 P2A's balls and torn by a 0.51 kg ball at 55 m/s; `glass-laminate.test.js`: Kida et al.'s penetration energy (a 2.26 kg ball on a 300 mm square: 90-144 J measured) and the rebound below an elastic sheet's; `glass-rigid.test.js`: shards that keep their speed and momentum through pushes, settle, snap or not by their length, bounce off a whole target and pass its hole; `glass-bottle.test.js`: the burst pressure against the 2.8-4.0 MPa measured for such bottles. Pattern-welded steel
(`test/unit/weldedsteel.test.js`): the layers smiths count after folds and cuts, each small piece of iron's volume through everything done to it, quarter and whole turns. Failures that are understood but not yet
fixed are marked `known` with the reason, and reported as such.
