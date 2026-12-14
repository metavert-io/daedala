// Every raw allocation in src/ops and src/solvers (a typed array, a plain array of a given length, a buffer, a GPU buffer or
// texture), held against the list below, file by file and kind by kind (alloc-sites.js finds them by reading the code). An
// op's settings can come from a caller it does not trust, so what it allocates is counted before it is made: its output
// with plannedFits, its own typed arrays with ctx.alloc, what a solver or the GPU will allocate with ctx.reserve
// (geo/limits.js). A raw allocation is safe when what sizes it is held already: counts checked above it, an input's own
// size (an input is a node's output, held to the limits), a fixed size, or a browser page's own data.
//
// So a new raw allocation anywhere in these folders fails this test until someone has looked at it: count it first, or,
// when what sizes it is already held, raise its count here and say why. The counts are exact, so one removed is taken off
// the list too. A file whose why ends "not yet counted: see NOT_YET_COUNTED" holds allocations a setting or an input can
// make large before anything counts them; NOT_YET_COUNTED says which, and the file comes off it once they are counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COUNTED, RAW, byFile, codeOf, scan, sitesIn } from './alloc-sites.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const INPUT = "sized by its input (points, prims, vertices or cells, a few numbers each, or a copy of an input's arrays), which is a node's output already held to the limits";
const PAGE = who => `a browser page's module (${who}); no op makes it: sized by the page's own data`;
const NOT_YET = 'not yet counted: see NOT_YET_COUNTED';

// file -> { why, <kind>: count } (kinds: alloc-sites.js RAW)
const ALLOWED = {
  // ------------------------------------------------------------------ ops: counted first, an input's size, or fixed
  'src/ops/bake.js': { why: "the sheet's weights are part of the W x H x channels plannedFits holds first; the triangle list, cell selections, cell map and normals are the input's triangles and points; one empty array; the sheet's field and its layers are its W x H cells, held by that plannedFits", typed: 6, from: 1, layer: 3 },
  'src/ops/boids.js': { why: "the column's 1 m slices, after plannedFits for them (the boids' own arrays go through ctx.alloc, the solver's through ctx.reserve)", typed: 1 },
  'src/ops/cables.js': { why: "the nodes (at most GEO_LIMITS.builder) and the frames, all held by plannedFits and ctx.reserve (the frames twice, the nodes' plain arrays and copies, the solver's own: cablesBuffers) before any is made", typed: 2, from: 10 },
  'src/ops/cache.js': { why: "one frame's velocities at a time: the input's points x 3", typed: 1 },
  'src/ops/campfire.js': { why: 'the live segments: CAMPFIRE_LIMITS holds the fuel to 256 pieces of at most 16 segments (4,096 points, 9 values each)', from: 3 },
  'src/ops/caustics.js': { why: "the surface's copy for the GPU and three layers a depth, after plannedFits (3 x res^2 x depths, at most 64 depths) and ctx.reserve for every buffer of the solver, the arrays three.js keeps of them and both read-backs (causticsMemory); the result field's res x res cells, held by that plannedFits", typed: 3, from: 1, layer: 1 },
  'src/ops/cloth.js': { why: "the frames and their joined copy after ctx.reserve, and their times after plannedFits (the solver's own arrays and a step's are reserved first: clothArrays; the pin flags through ctx.alloc)", typed: 1, from: 2 },
  'src/ops/code.js': { why: 'fixed: a one-number Float64Array and its Uint32 view (for hashing), and an empty array for an input with no points', typed: 3 },
  'src/ops/combustion.js': { why: "the volume's field, its cells held by plannedFits after the 8e6-cell cap (its arrays, the ground and the burning summed a layer through ctx.alloc; the solver's buffers, the profiles' tops and a profile read back through ctx.reserve)", layer: 1 },
  'src/ops/crag.js': { why: "the chunk grids, (chunk + 3)^3 with chunk at most 128; the output's arrays (the points' places, normals, edge and attributes, the triangles' corners, starts, flags and attributes), its points and triangles held by plannedFits as each triangle is kept; the plain arrays they are made from go through ctx.reserve as they grow, its working arrays through ctx.alloc", typed: 8, from: 4 },
  'src/ops/creature.js': { why: "one body from buildCreature: fixed by its DETAIL tables (at most 84 rings x 44 sides) and shape numbers within 1000", typed: 1, from: 1 },
  'src/ops/curves.js': { why: "each curve's stations and polyline, and P, after plannedFits for every curve's points and values so far", typed: 1, array: 2 },
  'src/ops/desert.js': { why: "copies of a PlantMesh held to GEO_LIMITS.builder points and GEO_LIMITS.prims triangles as it grows, and desertscatter's plants, at most DESERT_SCATTER_LIMITS.plants (checked as each is placed)", typed: 5, from: 3 },
  'src/ops/fields.js': { why: `heightfield's layers and field, and sample's points, after plannedFits for them; fieldnoise's layer one a cell of the input field; fieldwrangle's x and z, one a cell of the input field, and its written layers, after plannedFits for the field's layers (the copies of the layers it reads after ctx.reserve)`, typed: 4, layer: 3 },
  'src/ops/fracture.js': { why: "the pieces grow into typed arrays (grown, doubling) held to the node's points and prims as each piece is added, and to the fracture's work; seedGrid's arrays through ctx.alloc (new T(k) is its default for a caller with none); the rest are one part's points, prims, polygons or cut loops: an input's own size", typed: 6, dynamic: 3, from: 6, array: 1 },
  'src/ops/generate.js': { why: "a copy of the P the node's own code returned (a function only a scene script gives)", from: 1 },
  'src/ops/hydrology.js': { why: "the rivers' and lakes' points and prims after plannedFits (the reaches counted before they are traced) and ctx.reserve for their plain arrays; the receivers and area copies after ctx.reserve", from: 12 },
  'src/ops/impostor.js': { why: "the used flags (the input's points), the unshared corners (its triangles' corners) and the map texture (the second input's atlas cells x 4); the baked atlas is held by plannedFits; the atlas's field and its ten layers, held by that plannedFits", typed: 7, texture: 1, layer: 2 },
  'src/ops/leaf.js': { why: 'sized by a Shape held to GEO_LIMITS.builder points and GEO_LIMITS.prims quads as it grows', typed: 8, from: 2 },
  'src/ops/lightning.js': { why: "the result's arrays after plannedFits and ctx.reserve for its points, polylines and attributes; the struck counter, one a point of the second input", from: 11, array: 1 },
  'src/ops/liquid.js': { why: "the grid's layers, a measure's densities, the columns and the particles of the result and of each cache frame, after the 16e6-cell cap, plannedFits (the grid's six layers, the particles, whitewater) and ctx.reserve for the solver's buffers, read-backs and cache frames (liquidMemory); a body's and the obstacles' arrays are an input's own, a box 24 numbers; the result's grid field, its six layers counted by plannedFits", typed: 23, from: 3, layer: 1 },
  'src/ops/load.js': { why: "every size is the model file's own count, held before anything is made to GLTF_LIMITS (bytes, one accessor, all accessors, points x numbers a point, triangles); mul is 16 numbers", typed: 17, dynamic: 3, array: 1, buffer: 2 },
  'src/ops/index.js': { why: "fixed: one entry an edition of Daedala (LATEST_EDITION), for an op's description", array: 1 },
  'src/ops/medium.js': { why: 'fixed: three lookup layers of 256 x 3; the lookup\'s field fixed at 256 x 3', from: 1, layer: 1 },
  'src/ops/modify.js': { why: `merge's attributes and topology after plannedFits for every input's points, prims, vertices, values and characters; noise, normal, blast, subset and smooth are ${INPUT}; blast's and subset's copies of the input's points, vertices and prims kept (at most the input's own)`, typed: 13, dynamic: 1, from: 4, array: 2, select: 3 },
  'src/ops/moss.js': { why: 'copies of plain arrays held to GEO_LIMITS.builder as each piece is added and before shoots are laid out; the leaf and wave tables are fixed', typed: 2, from: 5, array: 3 },
  'src/ops/pattern.js': { why: "the atlas field of the pattern's W x W texels (its two layers the solver's read-back, reserved first)", layer: 1 },
  'src/ops/obstacles.js': { why: "the solid grid of a caller that gives no account (smoke gives its own, ctx.alloc), and sdfFromSolid's distances and index lists, one value a cell of the caller's grid, after its cell cap and plannedFits; the meshes' ray tree goes through the account's reserve when one is given", typed: 3, array: 2 },
  'src/ops/occlusion.js': { why: "the ray trees' triangles (meshTree: nine numbers a triangle) and a height field's points and topology (fieldTriangles, triGeo), each tree's kept arrays and the largest one's building reserved by the op first (snow's and rime's are counted by their ops); the shared copies of the trees, queries and results (SharedArrayBuffers and views on them: the op reserves them, whether or not threads take the job, before measureAll makes them; each worker thread takes views, nothing copied); the worker list at most the thread count, the job counter 4 bytes (the normals, queries, results and the share of sky seen through ctx.alloc)", typed: 5, dynamic: 1, from: 2, array: 1, buffer: 3 },
  'src/ops/rigid.js': { why: "the connected parts, the pieces' local points, the colliders' points and corners and the frames after ctx.reserve, and the frames' times after plannedFits (the glue map and the glued bodies through ctx.alloc)", typed: 4, from: 5 },
  'src/ops/rope.js': { why: "the output (15 values a node, one a line) after plannedFits for the nodes and lines ropeNodes works out before the rope is made, and ctx.reserve for the rope's own (ropeMemory)", typed: 7, from: 4 },
  'src/ops/sdf.js': { why: "the volume's field, its cells held by plannedFits before it is made", layer: 1 },
  'src/ops/settle.js': { why: "an empty topology; the kept candidates' P, orient, scale and moves: the candidate points, a few numbers each; the kept candidates' points (at most the candidates)", typed: 2, from: 7, select: 1 },
  'src/ops/sim.js': { why: "fill's points, velocities and material after plannedFits; mpm's frames, read-backs and times after plannedFits and ctx.reserve (with the solver's buffers, both copies: mpmBuffers)", typed: 7, from: 2 },
  'src/ops/smoke.js': { why: "the deposit layer's copy, which smokeBuffers reserves (the deposit's copy) before the solver is made; the result's field, its cells counted by plannedFits (8 to 9 x cells); the sources, faces, scalars, starting velocity, result layers and vorticity go through ctx.alloc, the probes' record and series through ctx.reserve and ctx.alloc", from: 1, layer: 1 },
  'src/ops/snow.js': { why: "the wind's ground (at most 3e6 under the 24e6-cell cap); the rest one value a cell of the input field, after plannedFits ((layers + adds) x cells)", typed: 5, from: 11 },
  'src/ops/sources.js': { why: 'grid, box, sphere and line after plannedFits for what they make; points copies its own settings (at most SETTING_LIMITS.entries)', typed: 8, array: 1 },
  'src/ops/strands.js': { why: "the output points, strand ids and polylines after plannedFits; dirs, lengths, roots and the ground's copy an input's size; the tips' read-back a vec4 a frame", typed: 5, from: 2, array: 1 },
  'src/ops/streambed.js': { why: `${INPUT} (the flow and ground fields' cells, the solids' points and prims, the curve's points); the gravel at most its setting's 2,000,000 points; the ground field's 17 added layers, one a cell each, after plannedFits for the field's layers`, typed: 8, from: 9, layer: 17 },
  'src/ops/streampower.js': { why: "channelStats' receivers, donor counts and longest paths, after ctx.reserve in the op that calls it (streampower, hydrology)", typed: 3 },
  'src/ops/succession.js': { why: "the snags' and the plants' arrays, each after plannedFits for those points and values", typed: 2, from: 6 },
  'src/ops/trees.js': { why: "colonize's output, held to the node's limits and GEO_LIMITS.builder as each node is added (plannedFits); children and treeskeleton are the input graph's points (curves at most twice them)", typed: 6, from: 13, array: 2 },
  'src/ops/uv.js': { why: `${INPUT}: its vertices and points, two uv numbers an output point; the points of the unshared vertices (one a chart corner of the input's vertices), after plannedFits for them with every point attribute`, typed: 2, from: 1, select: 1 },
  'src/ops/vat.js': { why: 'after ctx.reserve for the connected parts, the pieces, the points about their pivots and the polygon normals; the per-frame copy is one piece\'s points at a time; the texture\'s field (W x H, its layers through ctx.alloc)', typed: 1, from: 4, array: 1, layer: 1 },
  'src/ops/water.js': { why: `the spill points' places, directions and attributes, after plannedFits for them (fourteen values a point, with the field's layers); a dry ground's water layer, one a cell, within the (layers + adds) x cells plannedFits holds; its arrays of one value a cell (bed, sources, held cells, sea weights, momenta, velocities, copies) go through ctx.alloc`, typed: 3, from: 1, layer: 1 },
  'src/ops/wind.js': { why: "the volume's field it writes (its cells counted with the box's buffers before anything is made)", layer: 1 },
  'src/ops/weather-walls.js': { why: "one wall's wet, dirt and rust grids, three numbers a texel, reserved by the weather op for every wall (and held by its plannedFits, 10 values a texel) before the rivulets run", typed: 3 },
  'src/ops/weather-worker.js': { why: 'a view on the 4-byte shared job counter', typed: 1 },
  'src/ops/weather.js': { why: `a wall's wet texels sorted for its scale, the largest wall's reserved once; the shared counter 4 bytes, the worker list and the results' list at most the thread count and one a wall; the atlas field and its five layers, after plannedFits for the atlas as the shelves pack it (the openings' flags and the points' atlas places through ctx.alloc; the rivulets' grids, the copies each worker thread is sent, and the openings and edges found through ctx.reserve)`, from: 1, array: 2, buffer: 1, layer: 2 },

  // ------------------------------------------------------------------ solvers: their op counts or reserves them first
  'src/solvers/campfire.js': { why: 'held by CAMPFIRE_LIMITS: 4,096 segments, the pieces with what breaks off them, the records checked before they are kept; blackbodyTable and runCampfire are pages\' and tests\'', typed: 5, from: 5, array: 2 },
  'src/solvers/caustics.js': { why: 'ops/caustics.js reserves every buffer, the arrays three.js keeps of them, the light texture and both read-backs (causticsMemory) before it makes one; the means are one a depth (at most 64)', typed: 5, gpu: 6, texture: 1 },
  'src/solvers/climate.js': { why: "ops/climate.js reserves the padded transform, rate, rain, temperature and biomes (climateArrays) before climate() runs; fft2's two rows are one side of the grid", typed: 8 },
  'src/solvers/combustion.js': { why: "ops/combustion.js reserves every buffer (on the GPU and in the array three.js keeps of it), the ground, the read-backs and the profile before it makes one; the emitters are 64; the 3D texture and lights() are pages'", typed: 5, from: 1, array: 7, gpu: 2, texture: 1 },
  'src/solvers/crag.js': { why: "the arc lengths of the path it is given, one a point (ops/crag.js's second input, or a page's); the bucket grids and caches are given to the account ops/crag.js passes (reserve) before or as they grow", typed: 1 },
  'src/solvers/creature-shapes.js': { why: "one body's arrays, fixed by DETAIL and the shape numbers (within 1000); a ring at most 44 girths", from: 11, array: 1 },
  'src/solvers/erode.js': { why: 'ops/erode.js reserves every buffer on the GPU and in the array three.js keeps of it, and the read-backs (erodeBuffers), before it makes one', typed: 3, from: 1, gpu: 6 },
  'src/solvers/glacier.js': { why: "ops/glacier.js reserves its layers, velocity, strain, blurs, crevasse and bergschrund layers, readouts and erosion (glacierArrays) before it makes one; the Thomas rows (5 x the longer side) and segment flags are small; crevasseLines' lines (plain arrays) are held to the node's points as they are traced, and the cells they look at to WORK_LIMITS.crevasses", typed: 31, from: 11 },
  'src/solvers/hydrology.js': { why: "ops/hydrology.js reserves the fill, heap, order, parents, receivers, area, orders, lakes and reaches first; traceRivers' donor flags and a lake's window are about a value a cell; hydrology() and distance() are pages' and tests'", typed: 25 },
  'src/solvers/machine.js': { why: "a hull's and a mesh's copies of a shape's own lists handed to Rapier, reserved by ops/machine.js with every collider before the machine is made (15 values a hull's point with Rapier's own polyhedron, 3 a mesh's point and 12 a triangle); normalForce one a body plus 1024", typed: 1, from: 3 },
  'src/solvers/medium.js': { why: 'fixed: 31 wavelengths and a 256 x 3 lookup', typed: 1, array: 2, texture: 1 },
  'src/solvers/ocean.js': { why: "bake()'s two res x res textures: only pages call bake (no op does)", texture: 2 },
  'src/solvers/pattern.js': { why: "ops/pattern.js reserves meshNeighbours' arrays and createPattern's start, GPU pair and the arrays three.js keeps of it, neighbour copies and read-back first; the default start is for a page that gives none", typed: 5, from: 6, array: 1, gpu: 5 },
  'src/solvers/rigid.js': { why: 'from ops/rigid.js, the shrunk hulls are reserved first; the index list one a piece; a floater 27 samples a piece; ops/liquid.js adds at most 64 bodies', typed: 2, from: 4, array: 1 },
  'src/solvers/route.js': { why: 'grids of the input height field (slope, gradients, surface, distances, costs, one search a leg)', typed: 13, from: 2 },
  'src/solvers/sdf.js': { why: "the GPU copy of the distances it is given (an input's sdf layer, or liquid's obstacle grid, counted in liquidMemory)", gpu: 1 },
  'src/solvers/streampower.js': { why: 'ops/streampower.js reserves its copies, every GPU buffer and the array three.js keeps of it, and both read-backs (streampowerBuffers) before it makes one', typed: 14, from: 6, gpu: 17 },
  'src/solvers/tectonics.js': { why: 'ops/tectonics.js reserves its four layers and both warp lattices before it runs', typed: 6 },

  // ------------------------------------------------------------------ browser page modules
  'src/solvers/body.js': { why: PAGE('daedala/solvers/body, and solvers/crowd.js'), typed: 8, from: 2 },
  'src/solvers/burnstate.js': { why: PAGE('daedala/solvers/burnstate'), typed: 13, from: 5 },
  'src/solvers/crowd.js': { why: PAGE('daedala/solvers/crowd'), typed: 2, array: 3 },
  'src/solvers/embers.js': { why: PAGE('daedala/solvers/embers'), typed: 7, gpu: 6 },
  'src/solvers/liquid-mesh.js': { why: PAGE('daedala/solvers/liquid-mesh'), typed: 2, gpu: 5 },
  'src/solvers/liquid-surface.js': { why: PAGE('daedala/solvers/liquid-surface: render targets sized to its canvas'), texture: 4 },
  'src/solvers/liquid-swe.js': { why: PAGE('daedala/solvers/liquid-swe'), typed: 2, from: 1, gpu: 6 },
  'src/solvers/path.js': { why: PAGE('daedala/solvers/path'), typed: 3, array: 2 },
  'src/solvers/ripples.js': { why: PAGE('daedala/solvers/ripples'), typed: 12, from: 4, array: 2, gpu: 9 },
  'src/solvers/urbanfire.js': { why: PAGE('daedala/solvers/urbanfire'), typed: 16, from: 5, array: 1 },
  'src/solvers/wet.js': { why: PAGE('daedala/solvers/wet'), typed: 7, from: 2, gpu: 5, texture: 2 },

  // ------------------------------------------------------------------ not yet counted (see NOT_YET_COUNTED)
  'src/ops/blades.js': { why: "the empty input's placeholder is fixed (the blades' points, attributes and quads go through ctx.alloc after plannedFits)", typed: 1 },
  'src/ops/build.js': { why: "the storeys' P, part, level, source and the footprints' carried prim attributes, after plannedFits for every footprint's points, prims, vertices and values so far", dynamic: 1, from: 4 },
  'src/ops/city.js': { why: "network, blocks, streets, traffic, centrality and economy build their networks counted as they grow (ctx.reserve: each node, edge and cell of the hash a segment covers), streets' streamlines, parcels' lots and the economy's sites, decades and flows the same, and their outputs after plannedFits; skeleton, roofs and buildings are linear in the input's polygons (inset's, parcels' and the footprints' outputs after plannedFits); traffic's cars (its 'cars' output) each counted as it is placed, with every junction's table, and centrality's searches before they start (ctx.reserve)", typed: 2, from: 18 },
  'src/ops/conifer.js': { why: "conifer's arrays follow points counted as they grow (plannedFits); needles' cards are counted as each is made (ctx.reserve), and those kept held by plannedFits before their arrays; kids, fromTip and fuel are the input's points, the crown bands 24 a tree", typed: 7, from: 5 },
  'src/ops/coral.js': { why: "polyps' arrays after plannedFits; lsystem's graph at most expand's 2e6 symbols; trunks and attraction points fixed (at most 17,600); latticed's one colony's; the colonies' merge after plannedFits holds them together, before each is kept", typed: 5, dynamic: 1, from: 11, array: 4 },
  'src/ops/cornice.js': { why: "the crest flags are the input field's cells; the sections after plannedFits ((2 x stations + 6) x cells), the column scratch at most 4,200; each crest's sdf volume, its layer and its crack slots after plannedFits for its voxels, before any section is grown; the mesh's copies and topology after marchingTets (held to the node's limits as it is made) and plannedFits for every crest's points, triangles and numbers so far (and GEO_LIMITS.builder)", typed: 11, from: 6, layer: 2 },
  'src/ops/ecoscatter.js': { why: "the plants' arrays after plannedFits; the scatter keeps no more than the node's points and values allow (most), checked as each is kept", typed: 2, from: 1 },
  'src/ops/export.js': { why: `matrices and the GLB's headers fixed (16 numbers; 12 and 8 bytes), bone matrices at most 1,024 x 16; vertex tables, indices, attribute copies and field grids ${INPUT}; the points of the unshared vertices: the input's vertices; morph targets (a part's points x 3, twice with normals, and the writer's two copies) and their normals' working arrays after ctx.reserve`, typed: 15, dynamic: 1, from: 9, array: 6, buffer: 4, select: 1 },
  'src/ops/facade.js': { why: "copies of plain arrays held to the node's points and values (17 a point and every carried prim attribute's) as each quad or triangle is emitted", from: 12 },
  'src/ops/glacier.js': { why: "erodeBed's arrays and the start-bed and erosion copies after ctx.reserve (glacierArrays), the crevasse lines after plannedFits (and held to the node's points as they are traced: solvers/glacier.js), the seracs' drop layer one an input cell; the seracs' mesh copies after their points and triangles, and the numbers they hold with the field, were held to the node's limits (and GEO_LIMITS.builder) as each was added", typed: 8, from: 12 },
  'src/ops/gpu.js': { why: "a vec3's copy padded to four for the GPU, and a typed view on a written attribute's read-back, after plannedFits for the attributes it adds and ctx.reserve for every bound attribute's copy and GPU buffer and the largest read-back, before the GPU is asked for", typed: 1, dynamic: 1 },
  'src/ops/ice.js': { why: "the icicles' copies, after plannedFits for each icicle's points (twelve numbers each) and triangles with those before it (and GEO_LIMITS.builder), before it is made", from: 6 },
  'src/ops/instance.js': { why: "scatter's points, copytopoints' copies and sweep's tubes after plannedFits for each; scatter's cdf is the input's triangles; copytopoints' variant pieces, made as targets pick them, are the shape's own prims, vertices and points once each, through one map of its points (their copies of its fields counted first)", typed: 18, dynamic: 1, from: 3, select: 3 },
  'src/ops/machine.js': { why: "a region's fill handed to its solver (a liquid's points, a sand region's with their material and velocity), a sand region's particles read back each frame and a cache frame's particles, all reserved before the run with everything a region holds (regionMemory: its solver's buffers, both copies, its boxes, fill, read-backs and cache; a box more for each it is given past its walls' as it starts); the tracks, the cloths' and ropes' points and frames, the pins and the result go through ctx.alloc after plannedFits, the colliders, hulls and meshes, the cloths' solvers (clothArrays), the chains and the audit through ctx.reserve as they are made", typed: 4, from: 2 },
  'src/ops/particles.js': { why: "the living particles' attributes (at most count, 12 values each) after plannedFits, and ctx.reserve for them, the plain arrays they are gathered in, the pool and its read-backs (particlesBuffers)", from: 8 },
  'src/ops/paths.js': { why: "subdivide's arrays after plannedFits for each level; shortestpath's search and its tree are the input's points, its paths after plannedFits for every route's points (each point's hops from its start counted first, ctx.alloc), and its routes over a field after their work budget (WORK_LIMITS.routes) and plannedFits as each is kept", typed: 16, dynamic: 1, from: 15, array: 1 },
  'src/ops/remesh.js': { why: "the result after isotropic's and marchingTets' own limits and plannedFits for its points, triangles and every number they hold (P, the carried float attributes, the corners' normals); an empty features list and one point's three numbers (the input's copies, the pieces' points and union-find, the smoothed surface's points through ctx.alloc; the passes' arrays, the pieces' lists and the smoothing's copies through ctx.reserve)", typed: 5, from: 2 },
  'src/ops/rockface.js': { why: "the grid and its columns after plannedFits (cells + 3 x nx x nz, at most 6e7 cells); the smoothing's arrays and the points' attributes are the surface's points and triangles, held to the node's limits (and GEO_LIMITS.builder) as each is made and by plannedFits before the attributes; sinkL is the input field's cells", typed: 15, from: 2 },
  'src/ops/route.js': { why: "the output's arrays after plannedFits for its route, anchors or lines; planRoute's line and samples (one every step metres) are counted against the node's account before they are made, and its legs' searches held to WORK_LIMITS.routeLegs", from: 22 },
  'src/ops/snowbridge.js': { why: "the sample flags after the sample budget and plannedFits; each stretch's slab volume and its layer after plannedFits for its voxels; the mesh's copies and topology after plannedFits for the ribbons so far (strip), or after marchingTets (held to the node's limits as it is made) and plannedFits for every bridge's points, triangles and numbers so far (and GEO_LIMITS.builder)", typed: 3, from: 6, layer: 2 },
  'src/ops/stone.js': { why: "every stone's mesh, and its working arrays (a few numbers a point of it), held to the node's points as it is placed (makeStone); the break tables and straighten's bins fixed; the result's copies, carried attributes and topology after plannedFits for all the stones so far (points, triangles, numbers and characters) and GEO_LIMITS.builder; reduce's arrays and kept points are its input's", typed: 18, dynamic: 1, from: 14, array: 2, select: 1 },
  'src/solvers/boids.js': { why: "from ops/boids.js, boidsBuffers' ctx.reserve counts the boids' arrays, the GPU state, buckets and sort (each on the GPU and in the array three.js keeps of it), the species' and predators' uniforms (a three.js Vector4 each in a plain array, the uniforms' array and buffer) and the read-backs; near() and view() are pages'", typed: 9, array: 4, gpu: 15 },
  'src/solvers/cables.js': { why: "from ops/cables.js (the nodes held by plannedFits and GEO_LIMITS.builder) and from solvers/rope.js (ops/rope.js: ropeMemory), every array is reserved first (cablesBuffers, with the rope's compliance and tension a link); dragScale is a page's", typed: 8, from: 7 },
  'src/solvers/cloth.js': { why: "from ops/cloth.js and from ops/machine.js's cloths, every lasting buffer is reserved first (clothArrays, with the machine's reactions) and a step's scratch, 2 to 6 values an input point, with it", typed: 11, from: 3 },
  'src/solvers/ecoscatter.js': { why: "the plants kept: from ops/ecoscatter.js at most the node's points (most, checked as each is kept); pages (nodes/forest.js, daedala/solvers/ecoscatter) scatter their own tiles", from: 5 },
  'src/solvers/firespread.js': { why: "ops/firespread.js reserves its cells' arrays and two heaps of two entries a cell (spreadArrays) before it makes one, and a heap's growth past that is counted on its account (mem) before it is made; the stencil's moves and the heaps' first 1024 entries are fixed", typed: 34, from: 4 },
  'src/solvers/lightning.js': { why: "the lattice, ground, candidates and the tree assemble makes of the sites after ops/lightning.js's ctx.reserve (boltBuffers); the refined bolt's points counted on its account (mem) and held to the node's points (most) before each segment's are made; the first lists a fixed 1024; growDBM a page's", typed: 23, dynamic: 1, from: 8, array: 1 },
  'src/solvers/liquid-ocean.js': { why: `from ops/liquid.js after its ctx.reserve (liquidMemory): the band's counters fixed, biggestSets at most BIGGEST_SAMPLES, regularWaves one wave; ${NOT_YET}`, typed: 3, from: 1, array: 2, gpu: 2 },
  'src/solvers/liquid.js': { why: "from ops/liquid.js, every buffer (both copies) and read-back is reserved first (liquidMemory) after plannedFits, and from ops/machine.js's liquid regions before the run (liquidMemory, and 84 values a box for the most boxes a region may be given: both copies of five vec4s and eight sums, the copy on the CPU and the forces read back); createLiquid refuses more than the device holds; counters, the 8 jets and up to 64 bodies fixed", typed: 10, from: 5, array: 2, gpu: 24 },
  'src/solvers/machine-audit.js': { why: "from ops/machine.js, on its account (o.mem) before each is made: every shape's surface points (at most 400), their copy and the copy placed in the world (20 values a point), a cloth's or a rope's points copied, and a pose's candidates sorted in a copy (the most a pose has had)", typed: 3, from: 1 },
  'src/solvers/machine-drawn.js': { why: "a piece's mesh, uvs or drawing copied for three.js (drawnGeometry: a page's; from ops/machine.js only a piece made into one hull, its points counted from its numbers by checkPiece first, at most MACHINE_LIMITS.hullPoints); a lathe's angles, at most colliderSegments + 1 (257); the colliders and hulls made go on the op's account as each piece's are made", from: 3, array: 1 },
  'src/solvers/machine-ropes.js': { why: "the chains' beads and where they were, at most ROPE_BEADS a rope, reserved by ops/machine.js before they are made (12 values a bead, with ropeBeads' count); points() is a page's", typed: 1, from: 2 },
  'src/solvers/mpm-bodies.js': { why: "from ops/machine.js's sand regions, reserved with the region before the run (regionMemory: five vec4s and eight sums a box, both copies, and the sums and forces read back, 64 values a box) and a box more for each it is given past its walls' as it starts, at most MACHINE_LIMITS.regionBodies", typed: 1, array: 1, gpu: 2 },
  'src/solvers/mpm.js': { why: "from ops/sim.js and from ops/machine.js's sand regions, every buffer is reserved first, both copies (mpmBuffers)", gpu: 7 },
  'src/solvers/particles.js': { why: "ops/particles.js reserves the pool on the GPU and in the arrays three.js keeps, the ground's copy and the read-backs (particlesBuffers), and ops/liquid.js its whitewater's (liquidMemory), before either makes one; stats, pops and the 65,536-slot hash fixed", typed: 15, from: 1, gpu: 13 },
  'src/solvers/rope.js': { why: "sized by the nodes, which ops/rope.js holds to the node's points with plannedFits and reserves first (ropeMemory: its arrays, each line's cables, the air at each node and the ground's plane cache)", typed: 12, from: 4 },
  'src/solvers/smoke.js': { why: "ops/smoke.js reserves every buffer on the GPU and in the array three.js keeps of it, the read-backs (smokeBuffers) and the probes' record before it makes one (a grid it caps at 16e6 cells); readVelocity is a page's", typed: 6, from: 5, gpu: 12 },
  'src/solvers/snowpack.js': { why: "ops/snow.js reserves every buffer on the GPU and in the array three.js keeps of it, the texture (on the GPU only) and both read-backs (snowpackBuffers) before it makes one; readDepth is a page's", typed: 15, from: 1, gpu: 11, texture: 1 },
  'src/solvers/strands.js': { why: "ops/strands.js reserves the nodes' and strands' buffers on the GPU and in the arrays three.js keeps of them and the end's read-backs (strandsBuffers) before it makes one; the tips a vec4", typed: 3, from: 1, gpu: 4 },
  'src/solvers/succession.js': { why: "its patches, bands, herbs, seed banks, sites, herb history, and each species' tables, kernel spectra, seed grids and histories are reserved first by ops/succession.js (successionArrays); the records ever made, the snags and morels, build()'s pools and the arrays read from them are counted on its account (mem) as they are made; the FFT tables at most 256 x 256; a crown's stamp, a year's sums and the years' counts a few values", typed: 103, dynamic: 1, from: 5, array: 5 },
  'src/solvers/swe.js': { why: "ops/water.js reserves every buffer on the GPU and in the array three.js keeps of it and the read-backs (sweBuffers) before it makes one; spill() is a page's", typed: 12, from: 2, gpu: 11 },
  'src/solvers/wind.js': { why: "ops/wind.js and ops/snow.js reserve the box's buffers on the GPU and in the arrays three.js keeps of them and the texture (on the GPU only) first, and the wind op its read-backs and helper layers (windSolverBuffers); the placeholder with no obstacles is one value", typed: 7, from: 2, gpu: 10, texture: 1 },
};

// What a setting or an input can make large before anything counts it, file by file: each comes off once it is counted
// first (plannedFits for the output, ctx.alloc for the op's own arrays, ctx.reserve for a solver's or the GPU's).
const NOT_YET_COUNTED = {
  'src/solvers/liquid-ocean.js': "an inflow carry for each sea.sides entry (repeats allowed) and openSea's waves (sea.ocean.components, not checked)",
};

const sites = scan(ROOT), by = byFile(sites);

test('every raw allocation in src/ops and src/solvers is one this list knows', () => {
  const problems = [], s = n => (n === 1 ? '' : 's');
  for (const [file, kinds] of by) for (const kind of RAW) {
    const lines = kinds[kind] ?? [], want = ALLOWED[file]?.[kind] ?? 0;
    if (lines.length > want) problems.push(`${file}:${lines.join(',')}: ${lines.length} raw ${kind} allocation${s(lines.length)}, ${want} known. Count it first (plannedFits for the output, ctx.alloc for the op's own arrays, ctx.reserve for what a solver or the GPU will allocate: geo/limits.js), or, when what sizes it is already held (counts checked above it, an input's own size, a fixed size), set ALLOWED['${file}'].${kind} to ${lines.length} and say why.`);
    // (none left at all: the check below says to take the kind off)
    if (lines.length && lines.length < want) problems.push(`${file}:${lines.join(',')}: ${lines.length} raw ${kind} allocation${s(lines.length)}, ${want} listed: set ALLOWED['${file}'].${kind} to ${lines.length}.`);
  }
  for (const [file, allowed] of Object.entries(ALLOWED)) {
    assert.ok(typeof allowed.why === 'string' && allowed.why.length > 10, `${file}: say why`);
    for (const [kind, n] of Object.entries(allowed)) {
      if (kind === 'why') continue;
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

// The ops that count what they and their solvers will hold before they allocate it, and the calls each makes for it:
// plannedFits (fits) for its output, ctx.alloc (alloc) for its own typed arrays, ctx.reserve (reserve) for its solver's and
// the GPU's buffers. None of them may lose one. (That each count comes before what it counts is made is what
// security-r14-alloc-a.test.js and security-r14-alloc-b.test.js show, op by op: a setting that asks for too much fails
// with "would", before anything is allocated or the GPU is asked for.)
const COUNTING = {
  boids: 'fits alloc reserve', caustics: 'fits reserve', climate: 'fits alloc reserve', cloth: 'fits alloc reserve',
  combustion: 'fits alloc reserve', erode: 'fits alloc reserve', firespread: 'fits alloc reserve', glacier: 'fits alloc reserve',
  hydrology: 'fits alloc reserve', lightning: 'fits reserve', liquid: 'fits alloc reserve', ocean: 'fits alloc', particles: 'fits reserve', pattern: 'fits alloc reserve',
  remesh: 'fits alloc reserve', rigid: 'fits alloc reserve', sdf: 'fits alloc reserve', sim: 'fits alloc reserve', smoke: 'fits alloc reserve', snow: 'fits reserve', strands: 'fits alloc reserve',
  streampower: 'fits alloc reserve', succession: 'fits reserve', tectonics: 'fits alloc reserve', vat: 'fits alloc reserve', water: 'fits alloc reserve', wind: 'fits alloc reserve',
  cables: 'fits reserve', export: 'reserve', gpu: 'fits reserve', rope: 'fits reserve',
  fields: 'fits reserve', streambed: 'fits', uv: 'fits', weather: 'fits alloc reserve', occlusion: 'fits alloc reserve',
  cornice: 'fits', ice: 'fits', rockface: 'fits', snowbridge: 'fits', stone: 'fits',
  build: 'fits', city: 'fits reserve', paths: 'fits alloc', route: 'fits',
  blades: 'fits alloc', conifer: 'fits reserve', coral: 'fits', ecoscatter: 'fits',
  crag: 'fits alloc reserve', machine: 'fits alloc reserve',
};
const CALL ={ fits: 'plannedFits', alloc: 'ctx.alloc', reserve: 'ctx.reserve' };
test('the ops that count what they hold still call plannedFits, ctx.alloc and ctx.reserve as they did (in their code, not a comment)', () => {
  const missing = [];
  for (const [op, kinds] of Object.entries(COUNTING)) {
    const file = `src/ops/${op}.js`;
    for (const k of kinds.split(' ')) { assert.ok(COUNTED.includes(k), k); if (!by.get(file)?.[k]?.length) missing.push(`${file} no longer calls ${CALL[k]}`); }
  }
  assert.deepEqual(missing, [], `\n${missing.join('\n')}\nEach of these ops counted what it makes before making it: count it again (geo/limits.js), or, if what it allocated is gone, take the call off COUNTING.`);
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
  ].join('\n');
  const got = sitesIn('x.js', src).map(s => `${s.line}:${s.kind}`).sort();
  const want = [
    '6:typed',
    '7:typed', '7:from', '7:from', '7:typed',
    '8:array', '8:array', '8:array',
    '9:buffer', '9:buffer', '9:buffer',
    '10:gpu', '10:gpu', '10:gpu',
    '11:texture', '11:texture',
    '12:dynamic', '12:dynamic', '12:dynamic', '12:dynamic',
    '14:alloc', '14:reserve', '14:alloc', '14:fits', '14:alloc',
    '15:layer', '15:layer', '15:select',
  ].sort();
  assert.deepEqual(got, want);
  assert.equal(codeOf("a('new Float32Array(n) // y'); new Float32Array(2)").includes('new Float32Array(2)'), true);
  // every kind is one the scan finds, and the counted calls are kinds of their own
  for (const k of [...RAW, ...COUNTED]) assert.equal(typeof k, 'string');
  assert.equal(RAW.some(k => COUNTED.includes(k)), false);
});
