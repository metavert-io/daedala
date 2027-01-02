// Every raw allocation in src/ops and src/solvers (a typed array, a plain array of a given length, a buffer, a GPU buffer or
// texture), held against the list below, file by file and kind by kind (alloc-sites.js finds them by reading the code). An
// op's settings can come from a caller it does not trust, so what it allocates is counted before it is made: its output
// with plannedFits, its own typed arrays with ctx.alloc, what a solver or the GPU will allocate with ctx.reserve
// (geo/limits.js). A raw allocation is safe when what sizes it is held already: counts checked above it, a fixed size, or a
// browser page's own data.
//
// So a new raw allocation anywhere in these folders fails this test until someone has looked at it: count it first, or,
// when what sizes it is already held, raise its count here and say why. The counts are exact, so one removed is taken off
// the list too. A file whose why ends "not yet counted: see NOT_YET_COUNTED" holds allocations a setting or an input can
// make large before anything counts them; NOT_YET_COUNTED says which, and the file comes off it once they are counted.
//
// In src/ops a why alone is not enough: the scan reads what sizes each raw allocation (alloc-sites.js sizeOf), and one may
// stay raw only if it is fixed in size (constant arguments) or part of the op's output as it is made (an argument of an
// output call, or assigned to a name its function passes whole to one: plannedFits and the cook's checkGeometry hold the
// output to the node's limits). An array an op works in, sized by its input or its settings (a copy, a query, scratch,
// flags, a map, a buffer shared with worker threads, a copy for the GPU), goes through ctx.alloc, or is counted with
// ctx.reserve before it is made: that is the one kind of raw site an entry lists by hand there, as `reserved: n`, in a
// file that calls ctx.reserve (or a helper module whose why names the op, ops/<name>.js, that reserves them for it), its
// why saying what that reserve counts. "Sized by its input" is no reason: an input is
// held to the node's limits, but an op that holds several copies of it beside its output can hold far more than it may
// return (occlusion, before it counted them: its queries, results and every occluder's tree, and shared copies of them,
// some 2 GB).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COUNTED, HELPERS, RAW, byFile, codeOf, scan, sitesIn } from './alloc-sites.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const PAGE = who => `a browser page's module (${who}); no op makes it: sized by the page's own data`;
const NOT_YET = 'not yet counted: see NOT_YET_COUNTED';

// file -> { why, <kind>: count, reserved: count } (kinds: alloc-sites.js RAW; reserved: in src/ops, the raw sites neither
// fixed in size nor part of the output that the op counts with ctx.reserve before making them)
const ALLOWED = {
  // ------------------------------------------------------------------ ops: counted first, an input's size, or fixed
  'src/ops/bake.js': { why: "an empty input's placeholder; the sheet's field and its layers, its W x H cells held by the plannedFits for its texels and channels first (the triangle list, the normals in view space, the cell map, a cell's triangles and weights through ctx.alloc)", typed: 1, layer: 3 },
  'src/ops/cables.js': { why: "the output's places, velocities, pins, frames joined and times, after plannedFits for the nodes (at most GEO_LIMITS.builder) and frames; reserved: the nodes' masses, inverse masses and the copies handed to the solver (6 values a node, 3 a link), and each frame recorded, counted with ctx.reserve with the frames joined and the solver's own (cablesBuffers) before any is made, and a cable's drawn points copied into a plain array one cable at a time (the most one has, reserved once)", typed: 2, from: 10, array: 1, reserved: 8 },
  'src/ops/campfire.js': { why: 'the live segments: CAMPFIRE_LIMITS holds the fuel to 256 pieces of at most 16 segments (4,096 points, 9 values each)', from: 3 },
  'src/ops/caustics.js': { why: "three layers a depth, after plannedFits (3 x res^2 x depths, at most 64 depths); the result field's res x res cells, held by that plannedFits; reserved: the surface's copy for the GPU, with every buffer of the solver, the arrays three.js keeps of them and both read-backs (causticsMemory)", typed: 3, from: 1, layer: 1, reserved: 1 },
  'src/ops/cloth.js': { why: "the frames and their joined copy after ctx.reserve, and their times after plannedFits (the solver's own arrays and a step's are reserved first: clothArrays; the pin flags through ctx.alloc); a torn sheet's frames (solvers/cloth.js tornFrames), planned and reserved for its room (twice its points and 64), and its output's positions and attributes through ctx.alloc; reserved: the input's attributes copied to a torn sheet's points and corners (their numbers counted with ctx.reserve before each copy)", typed: 1, from: 3, select: 1, reserved: 1 },
  'src/ops/code.js': { why: 'fixed: a one-number Float64Array and its Uint32 view (for hashing), and an empty array for an input with no points', typed: 3 },
  'src/ops/combustion.js': { why: "the volume's field, its cells held by plannedFits after the 8e6-cell cap (its arrays, the ground and the burning summed a layer through ctx.alloc; the solver's buffers, the profiles' tops and a profile read back through ctx.reserve)", layer: 1 },
  'src/ops/crag.js': { why: "the output's arrays (the points' places, normals, edge and attributes, the triangles' corners, starts, flags and attributes), its points and triangles held by plannedFits as each triangle is kept; the plain arrays they are made from go through ctx.reserve as they grow, its working arrays (a level's chunk grids, (chunk + 3)^3 with chunk at most 128, the points' kept values) through ctx.alloc", typed: 5, from: 4 },
  'src/ops/creature.js': { why: "one body from buildCreature: fixed by its DETAIL tables (at most 84 rings x 44 sides) and shape numbers within 1000", typed: 1, from: 1 },
  'src/ops/curves.js': { why: "each curve's polyline and P, after plannedFits for every curve's points and values so far (its stations through ctx.alloc); reserved: a curve's points copied into a plain array one curve at a time, the most one has counted with ctx.reserve before the first", typed: 1, array: 2, reserved: 1 },
  'src/ops/desert.js': { why: "copies of a PlantMesh held to GEO_LIMITS.builder points and GEO_LIMITS.prims triangles as it grows, and desertscatter's plants' places, at most DESERT_SCATTER_LIMITS.plants (checked as each is placed; their attributes through ctx.alloc)", typed: 4, from: 3 },
  'src/ops/fields.js': { why: "heightfield's layers and field, and sample's points, after plannedFits for them; fieldnoise's and fieldwrangle's new layers, after plannedFits for the field's layers (fieldwrangle's cell places through ctx.alloc, its copies of the layers it reads through ctx.reserve)", typed: 2, layer: 3 },
  'src/ops/fracture.js': { why: "the output's topology, and a part's points for its ray tree, held to the node's limits as each piece is added and to the fracture's work; reserved: the pieces' typed arrays as they grow (grown: what each doubling adds, counted on the node's account first) and one call's working arrays at a time (scratchOf: a cut's loops and ear clipping, a part's weld, the most one call has made counted as each is made); the parts' arrays and seedGrid's through ctx.alloc", typed: 1, dynamic: 3, from: 2, reserved: 2 },
  'src/ops/generate.js': { why: "a copy of the P the node's own code returned (a function only a scene script gives), and of a str attribute's names, put into the output as made", from: 1, array: 1 },
  'src/ops/hydrology.js': { why: "the rivers' and lakes' points and prims after plannedFits (the reaches counted before they are traced) and ctx.reserve for their plain arrays; reserved: the receivers' directions and the area copied for channelStats (ctx.reserve, a quarter value and a value a cell)", from: 12, reserved: 2 },
  'src/ops/impostor.js': { why: "the map's texels for its texture; the atlas's field and its ten layers, held by the plannedFits for the baked atlas; reserved: the map's texels and its texture on the GPU, counted before the GPU is asked for (the used flags and the unshared corners through ctx.alloc, their copies on the GPU through ctx.reserve)", typed: 1, texture: 1, layer: 2, reserved: 2 },
  'src/ops/leaf.js': { why: 'the output of a Shape held to GEO_LIMITS.builder points and GEO_LIMITS.prims quads as it grows (the coverage check\'s triangles through ctx.alloc)', typed: 6, from: 2 },
  'src/ops/lightning.js': { why: "the result's arrays after plannedFits and ctx.reserve for its points, polylines and attributes (the objects' strikes, one a point of the second input, through ctx.alloc)", from: 11 },
  'src/ops/liquid.js': { why: "the grid's layers, the particles and whitewater of the result after plannedFits (the grid's six layers, the particles, whitewater); a box 24 numbers; reserved: a measure's densities and the run-up's columns (once, before the run), each cache frame's particles, surface and whitewater and the result's grid layers (liquidMemory, before the GPU is asked for), the bodies' parts and points about their centres, and the obstacles' triangles and points for the bodies' world (each reserved before it is made), and air's cells read back each substep (in its nine values a cell)", typed: 24, from: 3, layer: 1, reserved: 21 },
  'src/ops/load.js': { why: "the output's float copies, attributes and topology, the model file's own counts held to GLTF_LIMITS first; mul is 16 numbers; reserved: the model file and its buffer files as they are read (kept whole, or a megabyte at a time for the cache key) and a data: URI's buffer as it is decoded, counted with ctx.reserve before each is made (the accessors' numbers, the placed and joined copies and the weld's arrays through ctx.alloc)", typed: 6, array: 1, buffer: 3, reserved: 3 },
  'src/ops/index.js': { why: "fixed: one entry an edition of Daedala (LATEST_EDITION), for an op's description", array: 1 },
  'src/ops/medium.js': { why: 'fixed: three lookup layers of 256 x 3; the lookup\'s field fixed at 256 x 3', from: 1, layer: 1 },
  'src/ops/microrelief.js': { why: "the relief's layers on the field (sand, rill, crust, trample, settled: one a cell each), after plannedFits for the input's values and those layers (reliefMaps' feature map, RGBA bytes a cell, made in ground/relief.js, is counted with ctx.reserve first, held to RELIEF_LIMITS.texels, before the input is copied)", layer: 2 },
  'src/ops/modify.js': { why: "merge's attributes and topology after plannedFits for every input's points, prims, vertices, values and characters; subset's topology and its copies of the points, vertices and prims kept (at most the input's own; noise's displacements, normal's normals, blast's flags, subset's numbers and lists, smooth's neighbours and places through ctx.alloc and ctx.reserve)", typed: 3, dynamic: 1, from: 3, array: 1, select: 3 },
  'src/ops/moss.js': { why: 'copies of plain arrays held to GEO_LIMITS.builder as each piece is added and before shoots are laid out; the leaf tables fixed', typed: 2, from: 5, array: 2 },
  'src/ops/pattern.js': { why: "the atlas field of the pattern's W x W texels (its two layers the solver's read-back, reserved first)", layer: 1 },
  'src/ops/obstacles.js': { why: "reserved: sdfFromSolid's two distance passes and the distances it returns, three values a cell, reserved by its caller (ops/liquid.js: 3 x cells) before it is called (the solid grid through the caller's account, or one of its own; the meshes' ray tree through the account's reserve when one is given)", typed: 2, reserved: 2 },
  'src/ops/occlusion.js': { why: "a height field's topology for its ray tree (triGeo) and the job counter (4 bytes); reserved: the ray trees' triangles (meshTree, nine numbers a triangle) and a height field's points (fieldTriangles), counted with each tree's kept arrays and the largest one's building before any is made (snow's and rime's by their ops), and the shared copies of the trees, queries and results and the view on the results (SharedArrayBuffers: measureAll reserves them, whether or not threads take the job, before it makes them; each worker thread takes views, nothing copied); the normals, queries, results and the share of sky seen through ctx.alloc", typed: 5, dynamic: 1, from: 2, buffer: 3, reserved: 6 },
  'src/ops/rigid.js': { why: "the frames' times after plannedFits; reserved: the connected parts, the pieces' points about their centres, the colliders' points and corners and the frames recorded, counted with ctx.reserve before any is made (the glue map and the glued bodies through ctx.alloc)", typed: 4, from: 5, reserved: 7 },
  'src/ops/rope.js': { why: "the output (15 values a node, one a line) after plannedFits for the nodes and lines ropeNodes works out before the rope is made, and ctx.reserve for the rope's own (ropeMemory); reserved: a line's drawn points copied into a plain array one line at a time, the most one has counted with ctx.reserve before the first", typed: 7, from: 4, array: 1, reserved: 1 },
  'src/ops/sdf.js': { why: "the volume's field, its cells held by plannedFits before it is made", layer: 1 },
  'src/ops/settle.js': { why: "an empty topology; the kept candidates' P, orient, scale and moves: the candidate points, a few numbers each; the kept candidates' points (at most the candidates)", typed: 2, from: 7, select: 1 },
  'src/ops/sim.js': { why: "fill's points, velocities and material, and mpm's output, after plannedFits; reserved: mpm's frames and the views on its read-backs, counted with ctx.reserve with the solver's buffers, both copies (mpmBuffers), before any is made", typed: 7, from: 2, reserved: 4 },
  'src/ops/smoke.js': { why: "the deposit layer's copy, which smokeBuffers reserves (the deposit's copy) before the solver is made; the result's field, its cells counted by plannedFits (8 to 9 x cells); the sources, faces, scalars, starting velocity, result layers and vorticity go through ctx.alloc, the probes' record and series through ctx.reserve and ctx.alloc; reserved: the probes' series as plain arrays in detail.smoke, counted with ctx.reserve (two values a number) before the GPU is asked for", from: 1, layer: 1, array: 1, reserved: 1 },
  'src/ops/snow.js': { why: "the field's layers, one value a cell, after plannedFits ((layers + adds) x cells); reserved: the arrays handed to the solvers, which copy them (the wind's ground, a value a column of its box, at most 3e6 under the 24e6-cell cap, and the snow at the start), counted with ctx.reserve with the solvers' buffers before the GPU is asked for", typed: 5, from: 11, reserved: 3 },
  'src/ops/sources.js': { why: "grid, box, sphere and line after plannedFits for what they make; points copies its own settings (at most SETTING_LIMITS.entries; line's own points through ctx.alloc and ctx.reserve)", typed: 8 },
  'src/ops/strands.js': { why: "the output points, strand ids and polylines after plannedFits; reserved: the ground's copy for the GPU (strandsBuffers) and a view on the tips' read-back, a vec4 a frame (the directions, lengths and roots' copy through ctx.alloc)", typed: 3, from: 1, array: 1, reserved: 2 },
  'src/ops/streambed.js': { why: "the gravel's points and attributes, at most its setting's 2,000,000 points; the ground field's 17 added layers, one a cell each, after plannedFits for the field's layers (the flow's and the ground's working grids, the solids' pieces and the gravel's running density through ctx.alloc)", typed: 1, from: 5, layer: 17 },
  'src/ops/streampower.js': { why: "reserved: channelStats' receivers, donor counts and longest paths, counted with ctx.reserve by the op that calls it (streampower; and ops/hydrology.js) before it is called", typed: 3, reserved: 3 },
  'src/ops/succession.js': { why: "the snags' and the plants' arrays, each after plannedFits for those points and values; reserved: the cover history as plain arrays in detail.succession, counted with ctx.reserve before they are made", typed: 2, from: 6, array: 1, reserved: 1 },
  'src/ops/trees.js': { why: "colonize's output, held to the node's limits and GEO_LIMITS.builder as each node is added (plannedFits); treeskeleton's graph and curves (curves at most twice the input graph's points; the starting graph's children, the skeleton's places, areas, radii and path lengths through ctx.alloc)", typed: 3, from: 13 },
  'src/ops/uv.js': { why: "the unshared vertices' points (one a chart corner of the input's vertices) and their uvs, after plannedFits for them with every point attribute (the used flags through ctx.alloc)", typed: 1, from: 1, select: 1 },
  'src/ops/vat.js': { why: "the texture's field (W x H, its layers through ctx.alloc); reserved: the connected parts' arrays, the points' pieces as a plain array (from the piece attribute or the connected parts), the polygon normals (a frame's at a time and the rest pose's), the pieces' points about their pivots and a piece's points about its centre in a frame (the largest piece's, once), counted with ctx.reserve before any is made", typed: 1, from: 4, layer: 1, array: 2, reserved: 7 },
  'src/ops/water.js': { why: `the spill points' places, directions and attributes, after plannedFits for them (fourteen values a point, with the field's layers); a dry ground's water layer, one a cell, within the (layers + adds) x cells plannedFits holds; its arrays of one value a cell (bed, sources, held cells, sea weights, momenta, velocities, copies) go through ctx.alloc`, typed: 3, from: 1, layer: 1 },
  'src/ops/wind.js': { why: "the volume's field it writes (its cells counted with the box's buffers before anything is made)", layer: 1 },
  'src/ops/weather-walls.js': { why: "reserved: one wall's wet, dirt and rust grids, three numbers a texel, reserved by ops/weather.js for every wall (and held by its plannedFits, 10 values a texel) before the rivulets run", typed: 3, reserved: 3 },
  'src/ops/weather-worker.js': { why: 'reserved: a view on the 4-byte shared job counter, reserved by ops/weather.js with the results before the rivulets run', typed: 1, reserved: 1 },
  'src/ops/weather.js': { why: "the shared job counter, 4 bytes; the atlas field and its five layers, after plannedFits for the atlas as the shelves pack it; reserved: the rivulets' results (a list, one a wall) and a wall's wet texels sorted for its scale (the largest wall's, once), counted with ctx.reserve (the openings' flags and the points' atlas places through ctx.alloc; the rivulets' grids, the copies each worker thread is sent, the counter and the openings and edges found through ctx.reserve)", from: 1, array: 1, buffer: 1, layer: 2, reserved: 2 },

  // ------------------------------------------------------------------ solvers: their op counts or reserves them first
  'src/solvers/campfire.js': { why: 'held by CAMPFIRE_LIMITS: 4,096 segments, the pieces with what breaks off them, the records checked before they are kept, restLine\'s order of a falling piece\'s samples (at most CAMPFIRE_LIMITS.length / 3 mm + 8: 1,675); blackbodyTable and runCampfire are pages\' and tests\'', typed: 5, from: 5, array: 3 },
  'src/solvers/caustics.js': { why: 'ops/caustics.js reserves every buffer, the arrays three.js keeps of them, the light texture and both read-backs (causticsMemory) before it makes one; the means are one a depth (at most 64)', typed: 5, gpu: 6, texture: 1 },
  'src/solvers/climate.js': { why: "ops/climate.js reserves the padded transform, rate, rain, temperature and biomes (climateArrays) before climate() runs; fft2's two rows are one side of the grid", typed: 8 },
  'src/solvers/combustion.js': { why: "ops/combustion.js reserves every buffer (on the GPU and in the array three.js keeps of it), the ground, the read-backs and the profile before it makes one; the emitters are 64; the 3D texture and lights() are pages'", typed: 5, from: 1, array: 7, gpu: 2, texture: 1 },
  'src/solvers/crag.js': { why: "the arc lengths of the path it is given, one a point (ops/crag.js's second input, or a page's); the bucket grids and caches are given to the account ops/crag.js passes (reserve) before or as they grow", typed: 1 },
  'src/solvers/creature-shapes.js': { why: "one body's arrays, fixed by DETAIL and the shape numbers (within 1000); a ring at most 44 girths", from: 11, array: 1 },
  'src/solvers/erode.js': { why: 'ops/erode.js reserves every buffer on the GPU and in the array three.js keeps of it, and the read-backs (erodeBuffers), before it makes one', typed: 3, from: 1, gpu: 6 },
  'src/solvers/glacier.js': { why: "ops/glacier.js reserves its layers, velocity, strain, blurs, crevasse and bergschrund layers, readouts and erosion (glacierArrays) before it makes one; the Thomas rows (5 x the longer side) and segment flags are small; crevasseLines' lines (plain arrays) are held to the node's points as they are traced, and the cells they look at to WORK_LIMITS.crevasses", typed: 31, from: 11 },
  'src/solvers/hydrology.js': { why: "ops/hydrology.js reserves the fill, heap, order, parents, receivers, area, orders, lakes and reaches first; traceRivers' donor flags and a lake's window are about a value a cell; hydrology() and distance() are pages' and tests'", typed: 25 },
  'src/solvers/machine.js': { why: "a hull's and a mesh's copies of a shape's own lists handed to Rapier (a mesh's in one of two branches: its internal edges fixed in a scaled world, or not), reserved by ops/machine.js with every collider before the machine is made (15 values a hull's point with Rapier's own polyhedron, 3 a mesh's point and 12 a triangle); normalForce one a body plus 1024", typed: 1, from: 5 },
  'src/solvers/medium.js': { why: 'fixed: 31 wavelengths and a 256 x 3 lookup', typed: 1, array: 2, texture: 1 },
  'src/solvers/ocean.js': { why: "bake()'s two res x res textures: only pages call bake (no op does)", texture: 2 },
  'src/solvers/pattern.js': { why: "ops/pattern.js reserves meshNeighbours' arrays and createPattern's start, GPU pair and the arrays three.js keeps of it, neighbour copies and read-back first; the default start is for a page that gives none", typed: 5, from: 6, array: 1, gpu: 5 },
  'src/solvers/rigid.js': { why: "from ops/rigid.js, the shrunk hulls are reserved first; the index list one a piece; a floater 27 samples a piece; ops/liquid.js adds at most 64 bodies; with scale, the pieces' points in Rapier's units, and with checks a piece's hull's corners as a list for its volume, reserved by ops/rigid.js with the options; a ball's one-point piece (addSphere: a page's or a bake's own)", typed: 4, from: 5, array: 2 },
  'src/solvers/position-pass.js': { why: "from ops/rigid.js and ops/machine.js with positionPass, every body's parts (its colliders' corners, face planes and shared faces; a round part's corners; a triangle mesh's welded corners, their links and closed convex parts) are reserved with the options before the world is made (16 values a hull's point, 64 a collider, 8 a static point)", typed: 6, from: 3, array: 1 },
  'src/solvers/air-drag.js': { why: "from ops/rigid.js and ops/machine.js with air, a body's hull's area vectors (3 values a triangle of its hull) are reserved with the options (6 values a hull's point, 64 a collider); prismFaces and areaVectors are a page's or a bake's own", typed: 3 },
  'src/solvers/rigid-motion.js': { why: "originFrame.shift: the static colliders' points in Rapier's units, the copy ops/rigid.js reserves as the colliders' points in the physics engine", typed: 1, from: 1 },
  'src/solvers/route.js': { why: "from ops/route.js, the cells' costs and a leg's search (its costs, parents and cells done, one leg at a time) are reserved by planRoute on the op's account (o.mem) before the first is made; the ground's grids go through its alloc (makeGround's mem; a page's or a test's ground counts them on an account of its own)", typed: 4 },
  'src/solvers/sdf.js': { why: "the GPU copy of the distances it is given (an input's sdf layer, or liquid's obstacle grid, counted in liquidMemory)", gpu: 1 },
  'src/solvers/streampower.js': { why: 'ops/streampower.js reserves its copies, every GPU buffer and the array three.js keeps of it, and both read-backs (streampowerBuffers) before it makes one', typed: 14, from: 6, gpu: 17 },
  'src/solvers/tectonics.js': { why: 'ops/tectonics.js reserves its four layers and both warp lattices before it runs', typed: 6 },

  // ------------------------------------------------------------------ browser page modules
  'src/solvers/glasscaustics.js': { why: PAGE('daedala/solvers/glasscaustics') + ' (its light points, a net of corners each, with one place more a corner where what lands on the inside of a hollow glass is asked for, and one sheet)', typed: 1, gpu: 6, texture: 1 },
  'src/solvers/glasslight.js': { why: PAGE('daedala/solvers/glasslight') + ' (65 numbers a row of the mesh it is given, whose own arrays must be there for every row and layer it is said to have, which is checked first; at most 32 stretches of its hollow, and what each sees of the others; and its tables, 63 heats by 48 thicknesses)', typed: 28, array: 1 },
  'src/solvers/glassoptics.js': { why: PAGE('daedala/solvers/glassoptics') + ' (41 wavelengths, and a small table a glass; a place for two glasses has one for each step of their mixture, at most 64 of them, which is checked first)', typed: 10, array: 2, texture: 1 },
  'src/solvers/hotglass.js': { why: "a page, a worker or a project's own bake script calls it (daedala/solvers/hotglass); no op does: sized by its mesh, `along` x `across` quads (128 x 10 unless told otherwise): nine numbers a node, and one more for the turning with a hold's edge moved by a row (xe), three banded systems over the nodes, and a table a degree", typed: 43, from: 1, array: 3 },
  'src/solvers/piecefield.js': { why: PAGE('daedala/solvers/piecefield') + ' (the outline of a mesh of `along` x `across` quads, its vertices, three textures of `res`, and at most 64 pieces of skin a square of `tile` texels)', typed: 7, array: 3, gpu: 2, texture: 2 },
  'src/solvers/softlight.js': { why: "a page's own tracer hands it its light (daedala/solvers/softlight); no op does: at most seven small settings buffers, a table of at most 1,024 parts twice, and fifteen buffers of the picture's size, its sides at most 8,192 and each buffer held to what the device allows, checked above them", typed: 1, array: 1, gpu: 1 },
  'src/solvers/lattice.js': { why: "a page's own shader reads it (daedala/solvers/lattice); no op does: a lantern's twenty panels, a table of 65 rows for a round form, and three buffers of a fixed size, at most 800 panels and 60 round forms, checked above them", typed: 4, array: 5 },
  'src/solvers/marbling.js': { why: "a page's own shader reads it (daedala/solvers/marbling); no op does: the list at most 65,536 entries, the film at most 2048 by 2048 cells and its maps 1 GiB, checked before any buffer is made; the taps and strokes sent on are at most 4,096 at a time, a step's settings at most 512 slots; the read-back is of its own grid; PlainFilm at most 1024 by 1024 cells", typed: 13, buffer: 1, gpu: 2, texture: 1 },
  'src/solvers/lightbake.js': { why: "a project's own bake script or page calls it (daedala/solvers/lightbake); no op does: sized by the set, the lights and the points it is given", typed: 13, buffer: 1, gpu: 4 },
  'src/solvers/turned.js': { why: PAGE('daedala/solvers/turned') + ' (a profile of at most `most` pieces, 4,096 unless the page says otherwise, two textures of `res`, the 31 points of a lip\'s half round, and a number for each of the page\'s rings and parts in viewFactors)', typed: 8, array: 1, gpu: 2, texture: 1 },
  'src/solvers/body.js': { why: PAGE('daedala/solvers/body, and solvers/crowd.js'), typed: 8, from: 2 },
  'src/solvers/burnstate.js': { why: PAGE('daedala/solvers/burnstate'), typed: 13, from: 5 },
  'src/solvers/crackle.js': { why: "a page's or a bake's own glaze (daedala/solvers/crackle); no op uses it: its grid at most CRACKLE_MOST cells (1,048,576; some 180 bytes each), checked before any array of that size is made, a crack's points as they are made (each at most 6 (width + height) / step); crackleField at most 67,108,864 places, checked first; coolWall's six layers", typed: 19, from: 2, array: 3 },
  'src/solvers/weldedsteel.js': { why: "a page's own shader reads it (daedala/solvers/weldedsteel); no op does: the list at most STEEL_MOST (65,536) entries of 8 numbers, counted as each is put; the curves of a twist a fixed 65 x 65 grid of 3, made once", typed: 4 },
  'src/solvers/crowd.js': { why: PAGE('daedala/solvers/crowd'), typed: 2, array: 3 },
  'src/solvers/embers.js': { why: PAGE('daedala/solvers/embers'), typed: 7, gpu: 6 },
  'src/solvers/liquid-mesh.js': { why: PAGE('daedala/solvers/liquid-mesh'), typed: 2, gpu: 5 },
  'src/solvers/liquid-surface.js': { why: PAGE('daedala/solvers/liquid-surface: render targets sized to its canvas'), texture: 4 },
  'src/solvers/liquid-swe.js': { why: PAGE('daedala/solvers/liquid-swe'), typed: 2, from: 1, gpu: 6 },
  'src/solvers/path.js': { why: PAGE('daedala/solvers/path'), typed: 3, array: 2 },
  'src/solvers/ripples.js': { why: PAGE('daedala/solvers/ripples'), typed: 12, from: 4, array: 2, gpu: 9 },
  'src/solvers/urbanfire.js': { why: PAGE('daedala/solvers/urbanfire'), typed: 16, from: 5, array: 1 },
  'src/solvers/wet.js': { why: PAGE('daedala/solvers/wet'), typed: 7, from: 2, gpu: 5, texture: 2 },
  'src/solvers/wetsand.js': { why: "ops/water.js (shallow's sand) reserves its buffers on the GPU and in the arrays three.js keeps of them, its texture and its read-backs (one to five values a cell of the shallow grid; the faces' fluxes and the water's new depths too) before it makes one; otherwise a page's (daedala/solvers/wetsand)", typed: 6, from: 5, gpu: 8, texture: 1 },
  'src/solvers/windlift.js': { why: PAGE('daedala/solvers/windlift, and a bake in Node: a tile at most 512 x 512 texels, the maps kept held to its megabytes'), typed: 4, from: 3 },
  'src/solvers/windwaves.js': { why: "ops/ocean.js (windwaves) reserves its modes, initial amplitudes, transforms, foam and read-backs before it makes one, their size an enum (at most 512 x 512 texels, 4 cascades) and a band list of at most four; otherwise a page's (daedala/solvers/windwaves)", typed: 17, array: 1, gpu: 7, texture: 2 },

  // ------------------------------------------------------------------ not yet counted (see NOT_YET_COUNTED)
  'src/ops/blades.js': { why: "the empty input's placeholder is fixed (the blades' points, attributes and quads go through ctx.alloc after plannedFits)", typed: 1 },
  'src/ops/build.js': { why: "the storeys' P, part, level, source and the footprints' carried prim attributes, after plannedFits for every footprint's points, prims, vertices and values so far; reserved: a footprint's points copied into a plain array one footprint at a time, the most one has counted with ctx.reserve before the first", dynamic: 1, from: 4, array: 1, reserved: 1 },
  'src/ops/city.js': { why: "network, blocks, streets, traffic, centrality and economy build their networks counted as they grow (ctx.reserve: each node, edge and cell of the hash a segment covers), streets' streamlines, parcels' lots and the economy's sites, decades and flows the same, and their outputs after plannedFits; skeleton, roofs and buildings are linear in the input's polygons (inset's, parcels' and the footprints' outputs after plannedFits); traffic's cars (its 'cars' output) each counted as it is placed, with every junction's table, and centrality's searches before they start (ctx.reserve)", typed: 2, from: 18 },
  'src/ops/conifer.js': { why: "conifer's arrays follow points counted as they grow (plannedFits); needles' cards are counted as each is made (ctx.reserve), and those kept and their fuel held by plannedFits before their arrays (the children, the distances from the tips and each tree's reach through ctx.alloc)", typed: 4, from: 4 },
  'src/ops/coral.js': { why: "polyps' arrays after plannedFits; lsystem's graph at most expand's 2e6 symbols; attraction points fixed (at most 17,600); a colony's ages and colony numbers, and latticed's bridges, part of the colonies' merge that plannedFits holds before each is kept (the roots' places, latticed's branch map and polyps' order through ctx.alloc); reserved: polyps' curves, each one's points copied into a plain array and kept with its lengths along it, counted with ctx.reserve (two numbers a corner) before the first", typed: 4, dynamic: 1, from: 11, array: 1, reserved: 1 },
  'src/ops/cornice.js': { why: "the mesh's copies and topology after marchingTets (held to the node's limits as it is made) and plannedFits for every crest's points, triangles and numbers so far (and GEO_LIMITS.builder); reserved: each crest's sdf volume and its crack slots, one crest at a time, the largest crest's counted with ctx.reserve before the first is made (after plannedFits for its voxels); the crest points' groups and the sections' cells, sags, tops and distance fields through ctx.alloc, within four times the plannedFits for the sections ((2 x stations + 6) x cells)", typed: 4, from: 6, layer: 2, reserved: 3 },
  'src/ops/ecoscatter.js': { why: "the plants' arrays after plannedFits; the scatter keeps no more than the node's points and values allow (most), checked as each is kept", typed: 2, from: 1 },
  'src/ops/export.js': { why: "matrices and the GLB's headers and padding fixed (16 numbers; 12, 8 and 3 bytes); the points of the unshared vertices and their attributes (splitCorners, at most the input's vertices); reserved: a part's arrays (partArrays: its points, attributes, skin, morph targets and indices, the most one part has made counted on the node's account as each is made) and the morph normals' working normals, made target by target and reserved once a part; the vertex tables, indices, attribute copies and field grids of the flat file, splitCorners' working arrays and the bones' matrices through ctx.alloc, and the writer's copies (each buffer view in the file's chunks, the chunks joined, the file) through ctx.reserve; the writer's buffers made from a typed array's own memory (views, no copy) are fixed; reserved: a chunk's copy padded to four bytes (a buffer view's, an interleaved view's, the JSON's), the chunks joined, the JSON chunk's bytes and the file, each counted with ctx.reserve before it is made", dynamic: 3, array: 2, buffer: 11, select: 1, reserved: 6 },
  'src/ops/facade.js': { why: "copies of plain arrays held to the node's points and values (17 a point and every carried prim attribute's) as each quad or triangle is emitted; reserved: a building's footprint points and carried prim attributes, copied into plain arrays one building at a time, the most a footprint has counted with ctx.reserve before the first", from: 12, array: 2, reserved: 2 },
  'src/ops/glacier.js': { why: "the crevasse lines after plannedFits (and held to the node's points as they are traced: solvers/glacier.js), the seracs' drop layer, one a cell of the field the output keeps; the seracs' mesh copies after their points and triangles, and the numbers they hold with the field, were held to the node's limits (and GEO_LIMITS.builder) as each was added; reserved: erodeBed's erosion and talus arrays (one erosion step at a time) and the start bed's and the erosion's copies, counted with ctx.reserve (glacierArrays: erosion's layers) before the model is made", typed: 8, from: 12, reserved: 4 },
  'src/ops/gpu.js': { why: "reserved: a vec3's copy padded to four for the GPU, and a typed view on a written attribute's read-back, counted with ctx.reserve for every bound attribute's copy and GPU buffer and the largest read-back (and plannedFits for the attributes it adds) before the GPU is asked for", typed: 1, dynamic: 1, reserved: 2 },
  'src/ops/ice.js': { why: "the icicles' copies, after plannedFits for each icicle's points (twelve numbers each) and triangles with those before it (and GEO_LIMITS.builder), before it is made", from: 6 },
  'src/ops/instance.js': { why: "scatter's points, copytopoints' copies and sweep's tubes after plannedFits for each; an empty shape's placeholder; copytopoints' variant pieces, made as targets pick them, are the shape's own prims, vertices and points once each (their copies of its fields counted first; scatter's running areas, normals and carried attributes and copytopoints' map of the shape's points through ctx.alloc); reserved: sweep's curve points copied into a plain array one curve at a time, the most one has counted with ctx.reserve before the first", typed: 14, dynamic: 1, from: 3, array: 1, select: 3, reserved: 1 },
  'src/ops/machine.js': { why: "a region's fill handed to its solver (a liquid's points, a sand region's with their material and velocity), a sand region's particles read back each frame and a cache frame's particles, all reserved before the run with everything a region holds (regionMemory: its solver's buffers, both copies, its boxes, fill, read-backs and cache; a box more for each it is given past its walls' as it starts); the tracks, the cloths' and ropes' points and frames, the pins and the result go through ctx.alloc after plannedFits, the colliders, hulls and meshes, the cloths' solvers (clothArrays), the chains and the audit through ctx.reserve as they are made; and the scenery's points and triangles as plain lists (reserved just before), and machine.json's rounded copies of the hulls' points (reserved with the tracks)", typed: 4, from: 2, array: 3, reserved: 9 },
  'src/ops/particles.js': { why: "the living particles' attributes (at most count, 12 values each) after plannedFits, and ctx.reserve for them, the plain arrays they are gathered in, the pool and its read-backs (particlesBuffers)", from: 8 },
  'src/ops/paths.js': { why: "subdivide's arrays after plannedFits for each level; shortestpath's tree and its paths after plannedFits for every route's points, and its routes over a field after their work budget (WORK_LIMITS.routes) and plannedFits as each is kept (shortestpath's search, its neighbour sets, heap and the tree's working arrays through ctx.alloc and ctx.reserve)", typed: 4, dynamic: 1, from: 13 },
  'src/ops/remesh.js': { why: "the result after isotropic's and marchingTets' own limits and plannedFits for its points, triangles and every number they hold (P, the carried float attributes, the corners' normals); an empty features list and one point's three numbers (the input's copies, the pieces' points and union-find, the smoothed surface's points and the carried attributes through ctx.alloc; the passes' arrays, before they start and as they grow, and the pieces' lists through ctx.reserve); reserved: the raw surface's points and triangles copied into plain arrays for its smoothing, counted with ctx.reserve before they are made", typed: 4, from: 2, array: 2, reserved: 2 },
  'src/ops/rockface.js': { why: "the surface's points and normals and the field's sink layer, after plannedFits for the points, triangles and the layer (the columns, the box's distances, the smoothing's arrays and the points' other attributes through ctx.alloc, the smoothing's edges through ctx.reserve)", typed: 2, from: 1 },
  'src/ops/route.js': { why: "the output's arrays after plannedFits for its route, anchors or lines; planRoute's line and samples (one every step metres) are counted against the node's account before they are made, and its legs' searches held to WORK_LIMITS.routeLegs", from: 22 },
  'src/ops/snowbridge.js': { why: "each stretch's slab volume (its distances through ctx.alloc, with the sample flags, after the sample budget and plannedFits for its voxels); the mesh's copies and topology after plannedFits for the ribbons so far (strip), or after marchingTets (held to the node's limits as it is made) and plannedFits for every bridge's points, triangles and numbers so far (and GEO_LIMITS.builder)", typed: 2, from: 6, layer: 1 },
  'src/ops/stone.js': { why: "every stone's mesh held to the node's points as it is placed (makeStone); the break tables fixed; the result's copies, carried attributes and topology after plannedFits for all the stones so far (points, triangles, numbers and characters) and GEO_LIMITS.builder; reduce's topology and kept points (at most its input's); reserved: one stone's working arrays at a time (scratchOf: its outline's bins, the points moved, cut or stood back, the breaks' and chips' reach, its curvature and its points' sources), the most one stone has made counted on the node's account as each is made, and reduce's triangles' corners and points copied into plain arrays, counted with ctx.reserve with the mesh as triangles before they are made", typed: 4, dynamic: 2, from: 12, array: 4, select: 1, reserved: 4 },
  'src/solvers/boids.js': { why: "from ops/boids.js, boidsBuffers' ctx.reserve counts the boids' arrays, the GPU state, buckets and sort (each on the GPU and in the array three.js keeps of it), the species' and predators' uniforms (a three.js Vector4 each in a plain array, the uniforms' array and buffer) and the read-backs; near() and view() are pages'", typed: 9, array: 4, gpu: 15 },
  'src/solvers/cables.js': { why: "from ops/cables.js (the nodes held by plannedFits and GEO_LIMITS.builder) and from solvers/rope.js (ops/rope.js: ropeMemory), every array is reserved first (cablesBuffers, with the rope's compliance and tension a link); dragScale is a page's", typed: 8, from: 7 },
  'src/solvers/cloth.js': { why: "from ops/cloth.js and from ops/machine.js's cloths, every lasting buffer is reserved first (clothArrays, with the machine's reactions) and a step's scratch, 2 to 6 values an input point, with it; a tearing sheet's room for copies (twice its points and 64) in every point array, its triangles' rest shapes, its edges' records and the triangles round each point, and the starter cuts' neighbour sets, reserved by ops/cloth.js with its tear setting (40 values a point of room, 90 a triangle, 16 a point for the cuts); tearSheet's and edgesAlong's lists, a page's or a test's own; tornFrames's playback frames, from ops/cloth.js its torn output's frames (planned and reserved for the room)", typed: 33, from: 4, array: 2 },
  'src/solvers/bonds.js': { why: "no op runs it: a page's, a bake's or a test's own bond networks (addBonds, createBondNetwork: the bodies' state a few values a body, the bonds' records a few dozen values a bond), and the builders' pieces (brickWall, rcBeam: a cell's points about its centre), sized by the caller's wall or beam; a bar segment's eight-point ring for its faces", typed: 12, array: 1 },
  'src/solvers/shell.js': { why: "no op runs it: a page's, a bake's or a test's own shells (createShell: its points' and triangles' arrays, with room for what tearing adds, maxPoints; recordShell's frames; shellCan's and shellSheet's meshes), sized by the caller's mesh", typed: 41, from: 15 },
  'src/solvers/glass-cracks.js': { why: "no op uses it: a page's or a bake's own pane (its size and fragment size given by the page, not a scene's settings); the event heap and the tempered seeds sized by that pane's cracks and cells", typed: 2, array: 1 },
  'src/solvers/glass-shards.js': { why: "no op uses it: a page's or a bake's pieces (the pane's shards or cells), their release order, held flags and queue sized by them", typed: 6, array: 2 },
  'src/solvers/glass-laminate.js': { why: "no op uses it: a page's or a bake's laminate: its sheet's points on the page's pane at the page's spacing, its membrane edges from the sheet's triangles, a three-point probe of the cloth", typed: 4, from: 5 },
  'src/solvers/glass-rigid.js': { why: "no op uses it: a page's or a bake's shards (the hulls' corners, the tracks, the release order and the standing pane's tile of each piece, sized by the pane's pieces)", typed: 2, from: 1, array: 1 },
  'src/solvers/glass-bottle.js': { why: "no op uses it: a page's or a bake's own bottle (its fracture's pieces and spray sized by the bottle's wall)", array: 1 },
  'src/solvers/mpm-solid.js': { why: "no op uses it: a page's, a bake's or a test's own solid. Its particles, grid nodes, colliders and materials are held to SOLID_LIMITS before any buffer is made (createSolidMPM: the particle, grid and collider buffers, the material table); the lattice fillSolid walks, and the per-particle fields weibullStrength, weibullField and grainField make, likewise; the read-backs are of its own buffers and colliders; a batch of substeps is at most BATCH (32) passes", typed: 6, from: 4, array: 3, gpu: 5 },
  'src/solvers/mpm-fragments.js': { why: "no op uses it: a bake's or a page's fragments of its own solid, its particles and its lattice's cells held to SOLID_LIMITS first (fragments): the cell and particle maps, the pieces and their lists, the list of loose grains (at most the particles), each piece's sample box (within the lattice) and its mesh (at most a vertex a dual cell of it); decimateOuter, vertexNormals and skinVertices are the size of the mesh they are given; a fit's 3 x 3 and 4 x 4 matrices are fixed", typed: 21, from: 11, array: 4 },
  'src/solvers/ecoscatter.js': { why: "the plants kept: from ops/ecoscatter.js at most the node's points (most, checked as each is kept); pages (nodes/forest.js, daedala/solvers/ecoscatter) scatter their own tiles", from: 5 },
  'src/solvers/firespread.js': { why: "ops/firespread.js reserves its cells' arrays and two heaps of two entries a cell (spreadArrays) before it makes one, and a heap's growth past that is counted on its account (mem) before it is made; the stencil's moves and the heaps' first 1024 entries are fixed", typed: 34, from: 4 },
  'src/solvers/lightning.js': { why: "the lattice, ground, candidates and the tree assemble makes of the sites after ops/lightning.js's ctx.reserve (boltBuffers); the refined bolt's points counted on its account (mem) and held to the node's points (most) before each segment's are made; the first lists a fixed 1024; growDBM a page's", typed: 23, dynamic: 1, from: 8, array: 1 },
  'src/solvers/liquid-ocean.js': { why: "from ops/liquid.js after its ctx.reserve (liquidMemory): the band's counters fixed, biggestSets at most BIGGEST_SAMPLES (its search counted in the run's work), regularWaves one wave; an inflow carry a sea side (at most five, each named once) and openSea's waves (at most 576: checkSea holds the ocean as the ocean op holds its own)", typed: 3, from: 1, array: 2, gpu: 2 },
  'src/solvers/liquid.js': { why: "from ops/liquid.js, every buffer (both copies) and read-back is reserved first (liquidMemory) after plannedFits, and from ops/machine.js's liquid regions before the run (liquidMemory, and 84 values a box for the most boxes a region may be given: both copies of five vec4s and eight sums, the copy on the CPU and the forces read back); createLiquid refuses more than the device holds; counters, the 8 jets and up to 64 bodies fixed; airPressure's float a cell in liquidValues and liquidMemory", typed: 10, from: 5, array: 2, gpu: 25 },
  'src/solvers/machine-audit.js': { why: "from ops/machine.js, on its account (o.mem) before each is made: every shape's surface points (at most 400), their copy and the copy placed in the world (20 values a point), a cloth's or a rope's points copied, and a pose's candidates sorted in a copy (the most a pose has had); the fall report's free-fall flags, a byte a recorded frame of one part at a time, as many as its track (7 values a frame) already held on the account", typed: 4, from: 1 },
  'src/solvers/colliders.js': { why: "a piece's lengths' cut planes, at most COLLIDER_RULES.pieces (checked first); a prism's corners copied about its centre and its rings' keys, one each of the mesh's vertices (a caller's mesh, held by its own limits: MACHINE_LIMITS.hullPoints and meshTriangles by checkPiece); a hull's triangles' faces (hullFaces, one each of quickhull's triangles of the caller's points, held by its hull limits); a hull's corners and triangles for Rapier (meshOf), as many as the hull has, its points held by the caller's hull limits; a hull's slivers' islands, a flag a face region, at most one each of quickhull's triangles", typed: 3, from: 1, array: 4 },
  'src/solvers/machine-drawn.js': { why: "a piece's mesh, uvs or drawing copied for three.js (drawnGeometry: a page's; from ops/machine.js only a piece made into one hull, its points counted from its numbers by checkPiece first, at most MACHINE_LIMITS.hullPoints); a lathe's angles, at most colliderSegments + 1 (257); a mesh piece's or an addon shape's indices copied for three.js (drawnGeometry, as above), and a mesh piece's vertices and indices copied for a triangle-mesh collider (at most MACHINE_LIMITS.meshTriangles, checked by checkPiece first); an extrusion's drawing, its points, normals and indices copied for the prism cut (extrudeColliders: a draw piece's own geometry, its outline and holes held by checkPiece first); the colliders and hulls made go on the op's account as each piece's are made", from: 3, array: 9 },
  'src/solvers/machine-ropes.js': { why: "the chains' beads and where they were, at most ROPE_BEADS a rope, reserved by ops/machine.js before they are made (12 values a bead, with ropeBeads' count); points() is a page's", typed: 1, from: 2 },
  'src/solvers/mpm-bodies.js': { why: "from ops/machine.js's sand regions, reserved with the region before the run (regionMemory: five vec4s and eight sums a box, both copies, and the sums and forces read back, 64 values a box) and a box more for each it is given past its walls' as it starts, at most MACHINE_LIMITS.regionBodies", typed: 1, array: 1, gpu: 2 },
  'src/solvers/mpm.js': { why: "from ops/sim.js and from ops/machine.js's sand regions, every buffer is reserved first, both copies (mpmBuffers)", gpu: 7 },
  'src/solvers/particles.js': { why: "ops/particles.js reserves the pool on the GPU and in the arrays three.js keeps, the ground's copy and the read-backs (particlesBuffers), and ops/liquid.js its whitewater's (liquidMemory), before either makes one; stats, pops and the 65,536-slot hash fixed", typed: 15, from: 1, gpu: 13 },
  'src/solvers/rope.js': { why: "sized by the nodes, which ops/rope.js holds to the node's points with plannedFits and reserves first (ropeMemory: its arrays, each line's cables, the air at each node and the ground's plane cache)", typed: 12, from: 4 },
  'src/solvers/smoke.js': { why: "ops/smoke.js reserves every buffer on the GPU and in the array three.js keeps of it, the read-backs (smokeBuffers) and the probes' record before it makes one (a grid it caps at 16e6 cells); readVelocity is a page's", typed: 6, from: 5, gpu: 12 },
  'src/solvers/snowpack.js': { why: "ops/snow.js reserves every buffer on the GPU and in the array three.js keeps of it, the texture (on the GPU only) and both read-backs (snowpackBuffers) before it makes one; readDepth is a page's", typed: 15, from: 1, gpu: 11, texture: 1 },
  'src/solvers/strands.js': { why: "ops/strands.js reserves the nodes' and strands' buffers on the GPU and in the arrays three.js keeps of them and the end's read-backs (strandsBuffers) before it makes one; the tips a vec4", typed: 3, from: 1, gpu: 4 },
  'src/solvers/succession.js': { why: "its patches, bands, herbs, seed banks, sites, herb history, and each species' tables, kernel spectra, seed grids and histories are reserved first by ops/succession.js (successionArrays); the records ever made, the snags and morels, build()'s pools and the arrays read from them are counted on its account (mem) as they are made; the FFT tables at most 256 x 256; a crown's stamp, a year's sums and the years' counts a few values", typed: 103, dynamic: 1, from: 5, array: 5 },
  'src/solvers/swe.js': { why: "ops/water.js reserves every buffer on the GPU and in the array three.js keeps of it and the read-backs (sweBuffers) before it makes one, with dispersion its seven buffers and the bed's smoothing (sweBuffers with dispersion), and the gauges' records (8 values a gauge a frame); the gauges' places at most 64; spill() is a page's; readHistory()'s copy of the breaking memory (a value a cell) is a page's or a bake tool's: no op calls it", typed: 18, from: 4, gpu: 20 },
  'src/solvers/run-state.js': { why: "a page's or a bake's, no op calls it: one read buffer no larger than the largest buffer the device already holds and than `chunk` (64 MiB), and a view of what was read", typed: 1, gpu: 1 },
  'src/solvers/liquid-surf.js': { why: "pocketsByPlane's four masks and a column's from ops/liquid.js's sea.overturn after its ctx.reserve (the larger plane's cells four times); shallowSea's two textures, coupleSurf, tubeAir (its sections, its speeds, a slice of the cells) and entrainedAir (a vec2 a particle, read back) are a page's or a bake's: no op makes them; trappedAir's from ops/liquid.js's air after its ctx.reserve of nine values a cell (two labels and the pressure a cell, the covered cells' list and their air, the cells read back), its nodes', edges' and regions' arrays each at most the covered cells' count, a region's band at most BAND_MAX (2^22) values (past it conjugate gradients in the region's own vectors), its sections' speeds a plane's; its runState copies of those", typed: 50, from: 2, array: 5, texture: 1, gpu: 1 },
  'src/solvers/surf.js': { why: "ops/water.js reserves the surf's buffers (foam twice, fronts and rollers a block each), on the GPU and in the arrays three.js keeps of them, and its read-backs (sweBuffers with surf) before createSWE makes them; state()'s copies (what the foam and the rollers hold already, read back) are a page's or a bake tool's, through readHistory(): no op calls it", typed: 8, gpu: 6 },
  'src/solvers/surfboard.js': { why: PAGE("daedala/solvers/surfboard: a board's mesh (its stations, sections and fins, fixed by their counts' defaults or a page's own choice), the monotone outline's slopes (seven points) and, for its volume in columns, a half section's points (always 33); a riding board's reading points (at most 64), and the strips of its bottom (a fixed number) with their depths"), typed: 7, array: 4 },
  'src/solvers/swell.js': { why: 'fixed: the spreading and spectrum quantiles\' 721 and 401 values', typed: 2 },
  'src/solvers/water-forces.js': { why: "fixed: a clipped face's 12 values; a hull's shape (corners, their indices and face normals, from the hull's faces) from ops/rigid.js, which reserves it for each piece with water forces", typed: 4 },
  'src/solvers/surf-bodies.js': { why: "the probes at most PROBE_LIMITS.bodies (256) bodies, 12 values each, read back; the bed's mesh (heightfieldMesh) reserved by ops/rigid.js before it is made, or a page's own field", typed: 3, array: 1, gpu: 1 },
  'src/solvers/wind.js': { why: "ops/wind.js and ops/snow.js reserve the box's buffers on the GPU and in the arrays three.js keeps of them and the texture (on the GPU only) first, and the wind op its read-backs and helper layers (windSolverBuffers); the placeholder with no obstacles is one value", typed: 7, from: 2, gpu: 10, texture: 1 },
};

// What a setting or an input can make large before anything counts it, file by file: each comes off once it is counted
// first (plannedFits for the output, ctx.alloc for the op's own arrays, ctx.reserve for a solver's or the GPU's).
const NOT_YET_COUNTED = {
};

const sites = scan(ROOT), by = byFile(sites);

test('every raw allocation in src/ops and src/solvers is one this list knows', () => {
  const problems = [], s = n => (n === 1 ? '' : 's');
  for (const [file, kinds] of by) for (const kind of RAW) {
    const lines = kinds[kind] ?? [], want = ALLOWED[file]?.[kind] ?? 0;
    if (lines.length > want) problems.push(`${file}:${lines.join(',')}: ${lines.length} raw ${kind} allocation${s(lines.length)}, ${want} known. Count it first (plannedFits for the output, ctx.alloc for the op's own arrays, ctx.reserve for what a solver or the GPU will allocate: geo/limits.js), or, when what sizes it is already held (counts checked above it, a fixed size, the output's own arrays after plannedFits), set ALLOWED['${file}'].${kind} to ${lines.length} and say why.`);
    // (none left at all: the check below says to take the kind off)
    if (lines.length && lines.length < want) problems.push(`${file}:${lines.join(',')}: ${lines.length} raw ${kind} allocation${s(lines.length)}, ${want} listed: set ALLOWED['${file}'].${kind} to ${lines.length}.`);
  }
  for (const [file, allowed] of Object.entries(ALLOWED)) {
    assert.ok(typeof allowed.why === 'string' && allowed.why.length > 10, `${file}: say why`);
    for (const [kind, n] of Object.entries(allowed)) {
      if (kind === 'why' || kind === 'reserved') continue;
      assert.ok(RAW.includes(kind), `${file}: '${kind}' is not a kind alloc-sites.js finds (${RAW.join(', ')})`);
      if (n > 0 && !by.get(file)?.[kind]) problems.push(`${file}: no raw ${kind} allocation any more, ${n} listed: take ${kind} off ALLOWED['${file}'].`);
    }
    assert.ok(existsSync(join(ROOT, file)), `${file} is listed but not there`);
  }
  assert.deepEqual(problems, [], `\n${problems.join('\n')}`);
});

test('what is not yet counted is listed, and only for files that still allocate', () => {
  for (const [file, allowed] of Object.entries(ALLOWED)) {
    const says = allowed.why.includes(NOT_YET);
    assert.equal(says, Object.hasOwn(NOT_YET_COUNTED, file), says ? `${file}: its why says ${NOT_YET}, but NOT_YET_COUNTED has no entry for it` : `${file} is in NOT_YET_COUNTED, but its why does not say so`);
  }
  for (const [file, what] of Object.entries(NOT_YET_COUNTED)) {
    assert.ok(ALLOWED[file], `${file} is in NOT_YET_COUNTED but not in ALLOWED`);
    assert.ok(what.length > 10, `${file}: say what is not yet counted`);
  }
});

// In src/ops, every raw allocation the scan cannot read as fixed in size or as part of the output (alloc-sites.js size) is
// one the op works in: it is made through ctx.alloc, or counted with ctx.reserve first and listed as reserved, exactly.
test('in src/ops, a raw allocation is fixed in size or part of the output; an array the op works in is counted first', () => {
  const problems = [], s = n => (n === 1 ? '' : 's');
  for (const [file, kinds] of by) {
    if (!file.startsWith('src/ops/')) continue;
    const lines = sites.filter(x => x.file === file && RAW.includes(x.kind) && !x.size).map(x => x.line), want = ALLOWED[file]?.reserved ?? 0;
    if (lines.length > want) problems.push(`${file}:${lines.join(',')}: ${lines.length} raw allocation${s(lines.length)} neither fixed in size nor part of the output as made, ${want} listed as reserved. An array the op works in, sized by its input or its settings (a copy, a query, scratch, flags, a map, a buffer shared with worker threads, a copy for the GPU), goes through ctx.alloc (ctx.alloc(Array, n) for a plain array); a buffer, a GPU buffer or a solver's is counted with ctx.reserve before it is made, and then ALLOWED['${file}'].reserved is ${lines.length}, its why saying what that reserve counts. (An output array the scan cannot follow, made in a helper or put in the output later, can go through ctx.alloc too: the node holds it while it cooks.)`);
    if (lines.length < want) problems.push(`${file}:${lines.join(',')}: ${lines.length} raw allocation${s(lines.length)} neither fixed in size nor part of the output as made, ${want} listed as reserved: set ALLOWED['${file}'].reserved to ${lines.length}${lines.length ? '' : ' (take it off)'}.`);
    // (a helper module an op calls, its arrays reserved by that op: its why names the op's file, ops/<name>.js, which calls it)
    const reservedBy = [...(ALLOWED[file]?.why ?? '').matchAll(/ops\/([\w-]+)\.js/g)].map(m => `src/ops/${m[1]}.js`).filter(f => f !== file && by.get(f)?.reserve);
    if (want && !kinds.reserve && !reservedBy.length) problems.push(`${file}: ALLOWED lists ${want} reserved, but the file never calls ctx.reserve (nor does its why name the op, ops/<name>.js, that reserves them for it)`);
    if (want && !/reserv/.test(ALLOWED[file].why)) problems.push(`${file}: ALLOWED lists ${want} reserved: its why must say what ctx.reserve counts for them`);
  }
  for (const [file, allowed] of Object.entries(ALLOWED)) {
    if (allowed.reserved === undefined) continue;
    if (!file.startsWith('src/ops/')) problems.push(`${file}: reserved is for src/ops entries (a solver's why names the op that counts it)`);
    if (!(Number.isInteger(allowed.reserved) && allowed.reserved > 0)) problems.push(`${file}: reserved must be a count above zero`);
  }
  assert.deepEqual(problems, [], `\n${problems.join('\n')}`);
});

// The ops that count what they and their solvers will hold before they allocate it, and the calls each makes for it:
// plannedFits (fits) for its output, ctx.alloc (alloc) for its own typed arrays, ctx.reserve (reserve) for its solver's and
// the GPU's buffers. None of them may lose one. (That each count comes before what it counts is made is what
// security-r14-alloc-a.test.js and security-r14-alloc-b.test.js show, op by op: a setting that asks for too much fails
// with "would", before anything is allocated or the GPU is asked for.)
const COUNTING = {
  boids: 'fits alloc reserve', caustics: 'fits reserve', climate: 'fits alloc reserve', cloth: 'fits alloc reserve',
  combustion: 'fits alloc reserve', erode: 'fits alloc reserve', firespread: 'fits alloc reserve', glacier: 'fits alloc reserve',
  hydrology: 'fits alloc reserve', lightning: 'fits alloc reserve', liquid: 'fits alloc reserve', ocean: 'fits alloc', particles: 'fits reserve', pattern: 'fits alloc reserve',
  remesh: 'fits alloc reserve work', rigid: 'fits alloc reserve', sdf: 'fits alloc reserve', sim: 'fits alloc reserve', smoke: 'fits alloc reserve', snow: 'fits reserve', strands: 'fits alloc reserve',
  streampower: 'fits alloc reserve', succession: 'fits reserve', tectonics: 'fits alloc reserve', vat: 'fits alloc reserve', water: 'fits alloc reserve', wind: 'fits alloc reserve',
  cables: 'fits reserve', export: 'alloc reserve', gpu: 'fits reserve', rope: 'fits reserve',
  fields: 'fits alloc reserve', streambed: 'fits alloc reserve', uv: 'fits alloc', weather: 'fits alloc reserve', occlusion: 'fits alloc reserve',
  cornice: 'fits alloc reserve', ice: 'fits', rockface: 'fits alloc reserve', snowbridge: 'fits alloc', stone: 'fits alloc reserve',
  build: 'fits', city: 'fits reserve', paths: 'fits alloc reserve', route: 'fits',
  blades: 'fits alloc', conifer: 'fits alloc reserve', coral: 'fits alloc reserve', ecoscatter: 'fits',
  bake: 'fits alloc', cache: 'alloc', curves: 'fits alloc', desert: 'alloc', fracture: 'alloc reserve', impostor: 'fits alloc reserve',
  instance: 'fits alloc', leaf: 'alloc', load: 'alloc reserve', modify: 'fits alloc reserve', sources: 'fits alloc reserve', trees: 'fits alloc reserve', facade: 'alloc',
  crag: 'fits alloc reserve', machine: 'fits alloc reserve',
  rime: 'fits reserve work', microrelief: 'fits reserve work',
};
const CALL ={ fits: 'plannedFits', alloc: 'ctx.alloc', reserve: 'ctx.reserve', work: 'plannedWork' };
test('the ops that count what they hold still call plannedFits, ctx.alloc and ctx.reserve as they did (in their code, not a comment)', () => {
  const missing = [];
  for (const [op, kinds] of Object.entries(COUNTING)) {
    const file = `src/ops/${op}.js`;
    for (const k of kinds.split(' ')) { assert.ok(COUNTED.includes(k), k); if (!by.get(file)?.[k]?.length) missing.push(`${file} no longer calls ${CALL[k]}`); }
  }
  assert.deepEqual(missing, [], `\n${missing.join('\n')}\nEach of these ops counted what it makes before making it: count it again (geo/limits.js), or, if what it allocated is gone, take the call off COUNTING.`);
});

// An op that calls a helper which allocates for it in another module (alloc-sites.js HELPERS: a ray tree, a height field
// as triangles, the polygons as triangles, normals, a copy of a whole geometry) has no raw site of its own for it, so the
// list above never sees it: such an op counts in its own file too (plannedFits, ctx.alloc, ctx.reserve, or a budget for its
// work: plannedWork, workCounter), or is listed here with why it need not. (rime called meshTree, fieldTriangles over a
// whole height field, triGeo, pointNormals and clone, and counted nothing: some 125 million triangles from fifteen fields
// of 2048 x 2048, and a ray from every point against each.)
const HELPERS_UNCOUNTED = {
  'src/ops/code.js': "inputView's meshQuery (wrangle's intersect) is built only when the node's own code asks for it: a function only a scene script gives, which can allocate as it likes, over an input held to the node's limits",
};
test('in src/ops, an op that calls a helper that allocates for it counts in the same file, or says why not', () => {
  const problems = [];
  for (const [file, kinds] of by) {
    if (!file.startsWith('src/ops/') || !kinds.helper) continue;
    const counts = COUNTED.some(k => kinds[k]?.length);
    if (!counts && !HELPERS_UNCOUNTED[file]) problems.push(`${file}:${kinds.helper.join(',')}: calls a helper that allocates (${HELPERS.join(', ')}) and counts nothing in the file. Count what it makes first (plannedFits for the output, ctx.reserve for a ray tree or a helper's arrays, plannedWork for its loops: geo/limits.js), or list it in HELPERS_UNCOUNTED with why it need not.`);
    if (counts && HELPERS_UNCOUNTED[file]) problems.push(`${file} counts in its own file now: take it off HELPERS_UNCOUNTED.`);
  }
  for (const [file, why] of Object.entries(HELPERS_UNCOUNTED)) {
    if (!by.get(file)?.helper) problems.push(`${file} calls no helper any more: take it off HELPERS_UNCOUNTED.`);
    assert.ok(why.length > 10, `${file}: say why`);
  }
  assert.deepEqual(problems, [], `\n${problems.join('\n')}`);
});

test('the scan reads code, not words: comments, strings and regular expressions are skipped; allocations in template code are not', () => {
  const src = [
    "import { Geometry, Field } from '../geo/geometry.js';",
    "import * as THREE from 'three/webgpu';",
    "class Heap {}",
    "// new Float32Array(n) in a comment, Array(5) and instancedArray(n) too",
    "/* new Array(n) */ const msg = 'new Uint8Array(n)', re = /Float32Array\\.from\\(/;",
    "const t = `new Int32Array(n) ${new Float64Array(n)}`;",
    "const a = new Float32Array(n), b = Float32Array.from(x), c = Uint8Array.of(1, 2), d = new BigInt64Array(2);",
    "const e = new Array(n), f = Array(n), g = Array.from({ length: n }, () => 0), h = Array.from(x);",
    "const i = new SharedArrayBuffer(8), j = Buffer.alloc(4), k = new ArrayBuffer(4);",
    "const l = instancedArray(n, 'vec4'), m = device.createBuffer({ size }), o = new THREE.StorageBufferAttribute(a, 4);",
    "const p = new THREE.Storage3DTexture(nx, ny, nz), q = new DataTexture(d, w, h);",
    // (a constructor chosen as it runs: a parenthesised one, an attribute's own, an index, a parameter)
    "const r = new (w ? Int32Array : Float32Array)(n), s2 = new a.data.constructor(n), u = new C[t](n), grow = (T, n) => new T(n);",
    // (classes, built-ins, and names that only start with new)
    "const v = new Map(), w2 = new Geometry(), x2 = new Heap(), y = newState(n), z = new THREE.Vector3(), isA = Array.isArray(a), bpe = Float32Array.BYTES_PER_ELEMENT;",
    // (the node's account and the output's plan)
    "ctx.alloc(Float32Array, n, 'x'); mem.reserve(n); (ctx.alloc ? ctx : mem).alloc(Int32Array, n); plannedFits(L, { points: n }); alloc(Uint8Array, n);",
    // (a field and its layers, an attribute table's copy for a list of indices)
    "const fld = new Field({ kind: 'height', dims: [n, n] }), lay = fld.addLayer('h'), sel = g.points.select(idx), has = fld.layers.has('h');",
    // (after a spread's three dots, as anywhere; a member of something else is not one)
    "const sp = [...Array(n).keys()], sq = f(...new Float32Array(n)), notOne = x.Array(n);",
    // (a copy of anything, Node's buffers made from or joined, a WebGPU texture; the budgets for work)
    "const bf = Buffer.from(s), bc = Buffer.concat([bf, bf]), tx = device.createTexture({ size }); plannedWork(L, 'k', n); const wc = workCounter(L, 'k');",
    // (the helpers that allocate for an op, called by name or as a member; a function declared with one's name is no call)
    "const q2 = meshTree(g), t2 = G.triangulate(g), c2 = g.clone(), n2 = pointNormals(g, mem); function triGeo(P) { return P; }",
  ].join('\n');
  const got = sitesIn('x.js', src).map(s => `${s.line}:${s.kind}`).sort();
  const want = [
    '6:typed',
    '7:typed', '7:from', '7:from', '7:typed',
    '8:array', '8:array', '8:array', '8:array',
    '9:buffer', '9:buffer', '9:buffer',
    '10:gpu', '10:gpu', '10:gpu',
    '11:texture', '11:texture',
    '12:dynamic', '12:dynamic', '12:dynamic', '12:dynamic',
    '14:alloc', '14:reserve', '14:alloc', '14:fits', '14:alloc',
    '15:layer', '15:layer', '15:select',
    '16:array', '16:typed',
    '17:buffer', '17:buffer', '17:texture', '17:work', '17:work',
    '18:helper', '18:helper', '18:helper', '18:helper',
  ].sort();
  assert.deepEqual(got, want);
  assert.equal(codeOf("a('new Float32Array(n) // y'); new Float32Array(2)").includes('new Float32Array(2)'), true);
  // every kind is one the scan finds, and the counted calls are kinds of their own
  for (const k of [...RAW, ...COUNTED]) assert.equal(typeof k, 'string');
  assert.equal(RAW.some(k => COUNTED.includes(k)), false);
});

test('the scan reads what sizes a raw allocation: fixed, part of the output as made, or an array the op works in', () => {
  const op = [
    "import { GEO_LIMITS } from '../geo/limits.js'; import { Geometry, Field } from '../geo/geometry.js';",
    'const SIDE = 64, CELLS = SIDE * SIDE, TABLE = Object.freeze({ rings: 12 });',
    'export function op(ctx, g, n, s) {',
    // (fixed: constants, a module's constant names and imported ones in capitals, a view on an array's own buffer)
    '  const a = new Float32Array(16), b = new Uint8Array(CELLS), c = new Float64Array(GEO_LIMITS.builder), d = Array.from({ length: TABLE.rings }, () => 0), view = new Uint32Array(a.buffer);',
    // (output: an output call's argument, or a name its function passes whole to one; a list pushed and passed; frames)
    "  const out = Geometry.fromPositions(new Float32Array(n * 3)); out.points.set('w', 'f32', 1, Float32Array.from(s.w));",
    "  const N = new Float32Array(n * 3).fill(0), start = new Uint32Array(n + 1), vp = new Uint32Array(n); out.points.set('N', 'f32', 3, N); out.setTopology(start, vp, new Uint8Array(n).fill(1));",
    '  const polys = []; for (let i = 0; i < n; i++) polys.push(Array.from({ length: s.k }, (_, k) => k)); out.setPolys(polys);',
    "  const times = new Float32Array(s.frames), data = new Float32Array(s.frames * n * 3); out.frames = { fps: 30, times, attribs: new Map([['P', { size: 3, data }]]) };",
    "  const A = k => new Float32Array(n); out.points.set('a', 'f32', 1, A(0)); out.points = g.points.select(s.keep);",
    // (a field: new Field holds no cells; a layer added to one in the output is output, to one the op keeps is not)
    "  const f = new Field({ kind: 'height', dims: [n, n] }); f.addLayer('h'); out.fields.set('h', f); const vol = new Field({ kind: 'volume', dims: [n, n, n] }); vol.addLayer('sdf', 1);",
    // (neither: what the op works in, an array passed to another function first, one made and at once changed into another)
    "  const tmp = new Float32Array(n * 3), copy = Float32Array.from(g.P), flags = new Uint8Array(n), nb = Array.from({ length: n }, () => []);",
    "  out.points.set('s', 'f32', 1, smooth(new Float32Array(n))); const m = new Float32Array(n).map(v => v + 1); out.points.set('m', 'f32', 1, m);",
    '  return out;',
    '}',
    // occlusion as it was before it counted them: its ray trees' triangles, the results, the shared copies of the trees, queries and
    // results, a view on them, the worker list and its queries (the result's own share of sky, ao, is output)
    'export function meshTree(g) {',
    '  const P = g.P, { tri, prim } = triangulate(g), nt = prim.length, T = new Float32Array(nt * 9);',
    '  return { bvh: buildBVH(T), triangles: nt };',
    '}',
    'async function measureAll(occ, dirs, o, Q, total) {',
    '  const out = new Float64Array(total), work = total * o.rays * occ.length, n = work >= MIN_RAYS() ? Math.min(await threads(), Math.ceil(total / 64)) : 1;',
    '  const share = a => { const b = new SharedArrayBuffer(a.byteLength); new a.constructor(b).set(a); return b; };',
    '  const qs = share(Q), res = new SharedArrayBuffer(total * 8), next = new SharedArrayBuffer(4), chunk = Math.max(16, Math.min(1024, Math.ceil(total / (n * 16))));',
    '  const counts = await Promise.all(Array.from({ length: n }, () => new Promise((resolve, reject) => { })));',
    '  out.set(new Float64Array(res));',
    '  return { out, rays: counts.reduce((a, b) => a + b, 0) };',
    '}',
    'async function cook(ctx, inputs, s) {',
    "  const ao = new Float32Array(n), Q = new Float64Array(n * 7); const m = await measureAll(occ, dirs, o, Q, n); out.points.set('ao', 'f32', 1, ao);",
    '}',
  ].join('\n');
  const got = sitesIn('x.js', op).filter(x => RAW.includes(x.kind)).map(x => `${x.line}:${x.kind}:${x.size ?? '-'}`);
  assert.deepEqual(got, [
    '4:typed:fixed', '4:typed:fixed', '4:typed:fixed', '4:typed:fixed', '4:array:fixed',
    '5:typed:output', '5:from:output',
    '6:typed:output', '6:typed:output', '6:typed:output', '6:typed:output',
    '7:array:output',
    '8:typed:output', '8:typed:output',
    '9:typed:output', '9:select:output',
    '10:layer:fixed', '10:layer:fixed', '10:layer:output', '10:layer:-',
    '11:typed:-', '11:typed:-', '11:from:-', '11:array:-',
    '12:typed:-', '12:typed:-',
    '16:typed:-',
    '20:typed:-',
    '21:buffer:-', '21:dynamic:-',
    '22:buffer:-', '22:buffer:fixed',
    '23:array:-',
    '24:typed:-',
    '28:typed:output', '28:typed:-',
  ]);
});
