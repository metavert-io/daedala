# Daedala: Pages: WebGPU, surfaces, ground, water, grass, sky, impostors, VAT and checking a page

What is in here: three.js WebGPU performance (lights, warming materials), nodes/surface, nodes/wear, nodes/ground, nodes/water, nodes/sea (foam, sdfwater, spray), nodes/grass, nodes/sky, twilight, stars, sun shadows, impostors, forests, VAT, glass, baked light, lattices, soft light, marbling, damascus steel, perf, collide/walk/pick, the camera path, daedala shot. Read SKILL.md first; `daedala describe <op>` and `daedala catalog <name>` give the
settings and functions in full.

- **A tour's camera path:** `daedala/solvers/path`: `makePath({ keys: [[t, eye, look], ...], clearance, relax })` makes a
  centripetal Catmull-Rom curve through the eyes, optimised off obstacles (`clearanceFromSamples({ surface, balls, want })`
  for surfaces sampled with normals and things as balls, or `clearanceFromSdf(sdf, want)`), timed by arc length (a
  monotone cubic: even speed, holds where two keys share a place), its gaze on a critically damped spring; `playPath(path)`
  gives `{ eye, look }` at any time for a page; `path.report` has the least clearance and the acceleration (`motion`).
- **Wear on hard surfaces (props, machines, frames):** `daedala/nodes/wear`. `wear(material, { kind: 'paint' | 'metal' |
  'chrome' | 'anodised' | 'rubber', seed, amount: { edge, grime, dust, smudge, breakup, scuff, base }, edgeRadius, space,
  relief, hands: [lo, hi], floor: y | { y, reach } })` sets a node material's colour, roughness and metalness (and the
  chips' relief) in its own shader: chipped convex edges, grime in concave corners, dust on faces looking up, smudges on
  polished metal, broken-up roughness; with `hands` (world heights) scuffs and sideways scratches in that band, with
  `floor` grime rising from the floor. A sub-pixel bevel shows no edge wear from afar (the mask fades so it cannot
  sparkle): what reads at a distance is the scuffs, the base grime and the knocks. Edges come from the
  curvature of the interpolated normal, so round the edges you want worn (the bevel op, or a profile with fillets): a
  flat-shaded hard edge has none. World space (the default) suits static meshes merged by material; give moving parts
  `space: 'object'`. Call it outside `If` and `Loop` (screen derivatives); `wearMasks()` gives the masks themselves.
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
- **Checking a page in a browser:** `daedala shot [project]` opens the project's page headless and takes a PNG once the
  page says it is ready: its built page (page.dist, served on 127.0.0.1 for the shot alone through the console's own page
  code) or its running one (`--url`, else page.preview, page.dev or page.url, which must answer first). A page says it is
  ready with `window.__daedalaReady = true` (set it to `false` before the load event, `{ error: '...' }` when it cannot
  start; the examples' shell does both), or give `--ready <css selector>`; a page with neither is ready at its load event.
  `--wait <ms>` lets it draw a little longer, `--timeout <ms>` bounds the wait (`not_ready`), `--query 'shot&t=4'` adds to
  its address, `--fail-on-error` fails on its console errors. The result lists the page's errors (console.error, uncaught
  exceptions, failed loads) and warnings. It uses Playwright when installed (playwright-core or playwright), else Chrome or
  Chromium over the DevTools protocol; it never downloads a browser. An old picture at `--out` is removed first, so a failed
  shot leaves none.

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
- **Relief and textures on any surface, with no UVs:** `daedala/nodes/surface`. `surfaceBump(height, { scale })` as a
  material's `normalNode` turns any height in metres (noise, a texture read, a mix) into the normal by Mikkelsen's
  surface gradient: metric, with no UVs or tangents, right on mirrored meshes, and on a double-sided material's back
  faces the front's relief (`faces: 'both'` raises it toward the eye on either side). Use it instead of three's
  `bumpMap`, which takes a height's change across a pixel for its slope (bumping harder further off) and finds nothing
  in a procedural height. Several heights: add their `surfaceGradient`s and `perturbNormal` the sum (exact), or pass one
  bump as the next one's `normal`. It takes screen derivatives, so call it outside `If` and `Loop`; inside them pass `dh`
  and `dp` taken before, or give `perturbNormal` a slope worked out another way. `triplanarSample(tex, { scale,
  sharpness, space: 'world' | 'object' })` reads a texture along three axes blended by the normal (each face the right
  way round; `level` inside loops and compute shaders, `grad: [dFdx(P), dFdy(P)]` inside branches); for a triplanar
  height's relief use `perturbNormal(triplanarGradient(tex, { height: t => t.r }), { scale: depth })`, not a bump of
  `triplanarSample(...).r` (the blend's own change on a curved surface shows as false slopes along the seams).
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
- **Sea and surf:** `daedala/nodes/sea`'s `seaSurface` for an ocean or a surf zone's surface (give it the unresolved
  slopes: Cox-Munk for the wind less what `chopSlope` draws, and `sparkle` for glints), `waterLight` with a `thickness`
  (`thicknessInHeightfield`) for crests lit from behind; `daedala/nodes/foam`'s `laceFoam` on a solver's foam amount, carried
  by its flow; a 3D breaking wave from a narrow-band SDF with `daedala/nodes/sdfwater` (keep the reef inside its box or
  give `bedHeight`, so the water sees it); `daedala/nodes/spray` for crest spray and mist (each particle a parcel of
  droplets). Expose for the glints: their radiance is hundreds of times the water's. The whole recipe: fluids-water.md, "A sea
  and a breaking wave in a page".
- **Grass:** `daedala/nodes/grass`'s `createGrass` (lattices fixed in the world, three compute passes each with its own
  storage buffers, only when the camera moves): give it the ground as drawn, a density that is 0 on streets, water and
  ploughed land, and the ground's own colour rules so the blades melt into the texture where they end; draw it only near
  the ground.
- **Big shaders in Safari:** call `shaderLets(renderer)` (`daedala/perf/shaderlets`) once after `renderer.init()`. three.js makes a variable of every step of a node graph; Safari
  refuses a shader with more than 8,192 bytes of them, and says so only in the console: the mesh is missing. Chrome draws it, so look at the page in Safari too. `privateBytes(wgsl)` counts them, for a test.
- **Frame rate:** `daedala/perf`'s `createResolution({ apply: s => scenePass.setResolutionScale(s) })`, fed each frame's
  interval: down a step when frames run late, probing back up when they keep time. Turn it off for screenshot and
  measuring tools. A page of short shots times each of them once before it begins, where it is heaviest, and calls
  `reset(scale, most)` at every cut: a step up in the middle of a shot is a stutter. A sun shadow map need not be drawn every frame from the air: with `shadow.autoUpdate = false`, three
  reads the last map with the matrices it was drawn with, so still things keep exact shadows between redraws.
- **Lights: never switch `castShadow` or `visible` at runtime.** three's WebGPU renderer builds every lit material for
  the lights drawn (which lights, and whether each casts a shadow), so turning either on or off on one light (a sun's
  shadow off at sunset, a lamp hidden) rebuilds every lit material's shader at once: half a second on a fast Mac,
  seconds on a small GPU, and the page looks locked up. Set them once, before the first frame, and change the light's
  `intensity` instead (0 for a light that is out); a shadow not needed for now keeps `castShadow` and stops being drawn
  with `shadow.autoUpdate = false` (a sun that sets: `sun.shadow.autoUpdate = sunUp`). Adding or removing a light
  rebuilds them the same way.
- **Warm the materials under the loading bar.** three builds a material's shader the first time it is drawn, so a cut to
  a part of the scene not seen yet (another place, a fire lit, the next beat of a tour) stalls while its materials
  compile, up to a second. Before the loading bar goes, draw each of the page's main shots once with the picture
  hidden (the camera at each, through the page's own render and post-processing, the canvas under the loading screen)
  and wait for the GPU after the last; then put the camera back. The load takes longer (one page's went from 2.9 to
  4.7 s), and the tour no longer stalls.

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

- **Glass (bowls, vases, bottles, a gather of molten glass):** `daedala/nodes/glass`. Give `wallProfile({ centre: [[r, y, thickness], ...] })`
  or `solidProfile({ outline })` (`daedala/solvers/turned`) to `createTurnedField(renderer).set(profile).bake()`, then
  `createGlass({ field, optics, surroundings, light, temperature, coats, canes, veil, flecks, seeds, core, warp, samples })` and add
  `.mesh` to the scene (drawn over it, premultiplied). `optics` is `createGlassOptics(THREE, TSL, ['clear', 'cobalt', 'orange'])`
  from `daedala/solvers/glassoptics`. `surroundings({ origin, dir, spread })` returns the light a ray that has left the glass meets, in
  cd/m^2: intersect what stands close (the table) exactly and read a cube map of the room for the rest, its mip level from `spread`
  (radians), or bright edges sparkle. Set `U.bright` to the brightest light the picture shows, and `U.hot` to 1 only while it glows.
  Soft glass on a turning pipe sags toward the floor: leave the mesh still and turn `U.turn`; turn the mesh of a hard piece. Glass wound round a
  pipe by hand is not true to it: `askew` sets what stands above a height a little aside and tipped (turn `U.askew.by` and `.tip` with the piece).
  The hot rim of an open bowl, mirrored in the bowl's own wall, is a closed line that looks drawn: `U.itself` = 0.05 leaves such weak images out and keeps a window's.
  `light({ point, normal })` is the light on a white surface there, over pi: count what the lit table throws up at the outer skin too, or
  canes and chips there go dead (`viewFactors(profile, { radii, y, parts })` gives it, and the glow a hot piece throws on the table).
  Colour is per metre of the real spectra: 0.1 mm of the cobalt is already blue, so thin a coat with its `strength`. An orange
  over a dark room is brown: put a `veil` (white) between two coats. Goldstone or torn leaf: `flecks: [{ depth, around: 4096, along: 0.000065, size: [6e-5, 1.3e-4], colour, shine,
  tilt, soft, body, within: ({ turn, s }) => 0 to 1 }]`, a crowd of plates wherever `within` says there is metal; it costs up to 1.6 times the glass, so make a second glass with it, `U: first.U`, and draw that in the first's place. Leaf: no `size` or `share`, but `torn: ({ turn, s }) => vec3(times as wide as when it was laid on, times as long, metres of wall per metre of s)`: it tears into islands as the glass is drawn out (`gold()` and `copper()` in solvers/glassoptics are their colours). Blue glass is dead in firelight: put a window behind it, low enough
  that it still stands behind the glass from where the camera is. A lamp straight overhead flattens glass; hang it low, behind and to one side.
- **The light under a glass:** `createGlassCaustics(renderer, { glass, sources: [{ name, points }], y, size })`, `.trace()` once, `.update(turn)` each frame, and multiply the surface's straight light
  from each source by `.node(name, positionWorld)`; bounced light needs only a soft shadow. Hand-made glass has cords and ribs: give `createGlass`
  a `relief`, and the lamp's source `lines: true`, or the pool under it looks printed. Wide sources can take turns: `.update(turn, ['lamp', next])`. One bowl in two glasses: `share` the first's sheet.
  Glass of another shape, or stood elsewhere: `.fit(pose).trace()`.
- **Light baked for a still room:** `daedala/solvers/lightbake`'s `createLightBaker(gpu, { positions, indices, material, albedo, lights, groups })` ->
  `bake({ points, normals, samples, bounces })` gives lux per point for each group of lights (light-map texels through the `uv` op's
  second uv set, `name: 'uv1'`, or vertices). In the page: colour * sum(level[g] * light[g]) / pi, a level per group to dim or flicker.
  A point standing for a patch of light in a shine calculation is never nearer than the patch is wide: clamp the distance.
- **Damascus (pattern-welded) steel:** `daedala/solvers/weldedsteel`, for a raw WebGPU shader. Make bars as a smith does, each call changing the bar:
  `createBar({ layers: 5, width, height, length }).fold().draw(w, h).twist(turns, { from, to })`, lay them side by side with `weldBars([...])` (equally
  high; a one-layer bar is a plain edge), and `forge([[at, width, height], ...])` last. Write `packSteel([bar]).data` to a storage buffer and put
  `weldedSteelWGSL()` before the shader: `let h = steel_whence(p, 0u)` with p in the bar's own frame (x along it, y through its layers, z across),
  then `steel_share(h.through, fwidth(h.through), h.first)` for the tone. Ask below the forged skin (`bar.sizeAt(x)`), as grinding does: at
  the skin a twisted bar shows only stripes, halfway down stars and ovals. Real layers waver: add a little noise to p.
- **Light through a lattice (a kumiko lantern, a pierced screen):** `daedala/solvers/lattice`, for a raw WebGPU shader. Make things
  (`cubePanels({ pattern: 'squarehemp' })`, `roundPanels({ girth: t => 0.1 })`, or `{ panels: foldingLantern().pose(j => closed), ball: [x, y, z, r] }`, the ball
  round all of it in every pose), `placeLattice(thing, { to, turn, scale })`, write `packLattice(things)` into three uniform buffers, and put `latticeWGSL()` before
  your shader: `lattice_nearest(o, d, tmax)` is what the camera sees, `lattice_blocks(o, d, tmax)` a shadow ray. Use one `size` for the things and the packing.
  For soft edges send shadow rays to points over the lamp, a few a frame, and gather them while the picture is still; while it moves, spread their
  starts over the pixel too, or the edges on the walls are jagged. A small lamp throws the crispest pattern, and a second as bright muddles it.
- **Marbled paper (ebru, suminagashi), colour on a bath:** `daedala/solvers/marbling`, for a raw WebGPU shader. `film = await createMarbleFilm(device)`,
  `list = createMarbleList()`, and `ops`, the sitting in order of time: taps `{ kind: MARBLE.tap, at, drops: [{ x, y, r, colour, seed }] }` and the needle's
  short strokes `{ kind: MARBLE.stroke, at, x, y, x1, y1, near }`, each made once (a tap is known by its being the same object). Each frame: `film.sync(ops, t)`,
  then fill the list with all done by `t`: `list.tap(op, itsNumber, film.landing)`, `list.stroke(...)`, `list.comb(...)`. Write `list.data` to a storage buffer and
  colour each pixel by `marble_whence(p, count, 0)` from `marblingWGSL()`. After a few hundred entries that walk is slow every frame: draw the settled first
  entries once into a picture, and walk only the rest with `from`. Small drops thrown alone on a bare bath come out too small; a covered bath is right.
- **A scene traced live, without its noise:** `daedala/solvers/softlight`, for a raw WebGPU tracer. Each frame trace straight light for every pixel, with a few shadow rays,
  into `soft.buffers.light`, `colour` and `facing` (w: the distance, and which part it is on), and one bounced path a pixel at half the size each way into `light2`, `colour2`,
  `facing2`; then `soft.run(encoder, { camera, before, parts, partsBefore, still, jitter })` and draw `soft.picture`. Say `still: true` when nothing has moved, and it goes on
  getting finer. Bounced light is soft by nature, and while things move what is finer in it than some 40 pixels is lost, so trace sharp shadows as straight light, never as bounced.
- **Many materials in a still set:** one material that reads each thing's colour and roughness from a small table by a number on its
  points compiles once; a material each took seconds on a first visit. WebGPU promises 16 textures a shader: pack light into sheets.
