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
  'src/ops/cables.js': { why: 'the nodes (at most GEO_LIMITS.builder) and the frames, all held by plannedFits before any is made', typed: 2, from: 10 },
  'src/ops/cache.js': { why: "one frame's velocities at a time: the input's points x 3", typed: 1 },
  'src/ops/campfire.js': { why: 'the live segments: CAMPFIRE_LIMITS holds the fuel to 256 pieces of at most 16 segments (4,096 points, 9 values each)', from: 3 },
  'src/ops/caustics.js': { why: "the surface's copy for the GPU and three layers a depth, after plannedFits (3 x res^2 x depths, at most 64 depths) and ctx.reserve for every buffer of the solver, the arrays three.js keeps of them and both read-backs (causticsMemory); the result field's res x res cells, held by that plannedFits", typed: 3, from: 1, layer: 1 },
  'src/ops/cloth.js': { why: "the frames and their joined copy, after ctx.reserve (clothArrays) and plannedFits; the pin flags, a byte an input point", typed: 1, from: 3 },
  'src/ops/code.js': { why: 'fixed: a one-number Float64Array and its Uint32 view (for hashing), and an empty array for an input with no points', typed: 3 },
  'src/ops/combustion.js': { why: "a Float64 a row of the grid, after the 8e6-cell cap, plannedFits and ctx.reserve for the solver (its other arrays through ctx.alloc); the volume's field, its cells held by that plannedFits", typed: 1, layer: 1 },
  'src/ops/crag.js': { why: 'the chunk grids, (chunk + 3)^3 with chunk at most 128; the mesh arrays hold points held to GEO_LIMITS.builder as each is made, or points and triangles held by plannedFits as each is kept', typed: 13, from: 4 },
  'src/ops/creature.js': { why: "one body from buildCreature: fixed by its DETAIL tables (at most 84 rings x 44 sides) and shape numbers within 1000", typed: 1, from: 1 },
  'src/ops/curves.js': { why: "each curve's stations and polyline, and P, after plannedFits for every curve's points and values so far", typed: 1, array: 2 },
  'src/ops/desert.js': { why: "copies of a PlantMesh held to GEO_LIMITS.builder points and GEO_LIMITS.prims triangles as it grows, and desertscatter's plants, at most DESERT_SCATTER_LIMITS.plants (checked as each is placed)", typed: 5, from: 3 },
  'src/ops/fields.js': { why: `heightfield's layers and field, and sample's points, after plannedFits for them; fieldnoise's layer one a cell of the input field; fieldwrangle's x and z, one a cell of the input field, and its written layers; ${NOT_YET}`, typed: 4, layer: 3 },
  'src/ops/fracture.js': { why: "the pieces grow into typed arrays (grown, doubling) held to the node's points and prims as each piece is added, and to the fracture's work; seedGrid's arrays through ctx.alloc (new T(k) is its default for a caller with none); the rest are one part's points, prims, polygons or cut loops: an input's own size", typed: 6, dynamic: 3, from: 6, array: 1 },
  'src/ops/generate.js': { why: "a copy of the P the node's own code returned (a function only a scene script gives)", from: 1 },
  'src/ops/hydrology.js': { why: "the rivers' and lakes' points and prims after plannedFits (the reaches counted before they are traced) and ctx.reserve for their plain arrays; the receivers and area copies after ctx.reserve", from: 12 },
  'src/ops/impostor.js': { why: "the used flags (the input's points), the unshared corners (its triangles' corners) and the map texture (the second input's atlas cells x 4); the baked atlas is held by plannedFits; the atlas's field and its ten layers, held by that plannedFits", typed: 7, texture: 1, layer: 2 },
  'src/ops/leaf.js': { why: 'sized by a Shape held to GEO_LIMITS.builder points and GEO_LIMITS.prims quads as it grows', typed: 8, from: 2 },
  'src/ops/lightning.js': { why: "the result's arrays after plannedFits and ctx.reserve for its points, polylines and attributes; the struck counter, one a point of the second input", from: 11, array: 1 },
  'src/ops/liquid.js': { why: "the grid's layers, a measure's densities, the columns and the particles of the result and of each cache frame, after the 16e6-cell cap, plannedFits (the grid's six layers, the particles, whitewater) and ctx.reserve for the solver's buffers, read-backs and cache frames (liquidMemory); a body's and the obstacles' arrays are an input's own, a box 24 numbers; the result's grid field, its six layers counted by plannedFits", typed: 23, from: 3, layer: 1 },
  'src/ops/load.js': { why: "every size is the model file's own count, held before anything is made to GLTF_LIMITS (bytes, one accessor, all accessors, points x numbers a point, triangles); mul is 16 numbers", typed: 17, dynamic: 3, array: 1, buffer: 2 },
  'src/ops/medium.js': { why: 'fixed: three lookup layers of 256 x 3; the lookup\'s field fixed at 256 x 3', from: 1, layer: 1 },
  'src/ops/modify.js': { why: `merge's attributes and topology after plannedFits for every input's points, prims, vertices, values and characters; noise, normal, blast, subset and smooth are ${INPUT}; blast's and subset's copies of the input's points, vertices and prims kept (at most the input's own)`, typed: 13, dynamic: 1, from: 4, array: 2, select: 3 },
  'src/ops/moss.js': { why: 'copies of plain arrays held to GEO_LIMITS.builder as each piece is added and before shoots are laid out; the leaf and wave tables are fixed', typed: 2, from: 5, array: 3 },
  'src/ops/pattern.js': { why: "the atlas field of the pattern's W x W texels (its two layers the solver's read-back, reserved first)", layer: 1 },
  'src/ops/obstacles.js': { why: "liquid's and smoke's solid grid: the cells' mask, distances and index lists, after the caller's cell cap and plannedFits", typed: 3, array: 2 },
  'src/ops/occlusion.js': { why: `${INPUT}: 9 floats an occluder triangle, 7 query numbers and a result a target point or cell, and shared copies and views of them; the worker list at most the thread count, the job counter 4 bytes`, typed: 12, dynamic: 1, from: 2, array: 1, buffer: 3 },
  'src/ops/rigid.js': { why: 'the connected parts, local points, colliders and frames after ctx.reserve and plannedFits; the glue map and cluster list, one an input point or piece', typed: 5, from: 6 },
  'src/ops/rope.js': { why: 'the output (15 values a node, one a line) after plannedFits for the nodes and lines ropeNodes works out before the rope is made', typed: 7, from: 4 },
  'src/ops/sdf.js': { why: "the volume's field, its cells held by plannedFits before it is made", layer: 1 },
  'src/ops/settle.js': { why: "an empty topology; the kept candidates' P, orient, scale and moves: the candidate points, a few numbers each; the kept candidates' points (at most the candidates)", typed: 2, from: 7, select: 1 },
  'src/ops/sim.js': { why: "fill's points, velocities and material after plannedFits; mpm's frames, read-backs and times after plannedFits and ctx.reserve", typed: 7, from: 2 },
  'src/ops/smoke.js': { why: "the sources, faces, scalars, result layers, vorticity and deposit copy, each at most 4 x cells, after the 16e6-cell cap and plannedFits (8 to 9 x cells); the probes' record and series through ctx.reserve and ctx.alloc; the result's field, its cells counted by that plannedFits", typed: 13, from: 2, layer: 1 },
  'src/ops/snow.js': { why: "the wind's ground (at most 3e6 under the 24e6-cell cap); the rest one value a cell of the input field, after plannedFits ((layers + adds) x cells)", typed: 5, from: 11 },
  'src/ops/sources.js': { why: 'grid, box, sphere and line after plannedFits for what they make; points copies its own settings (at most SETTING_LIMITS.entries)', typed: 8, array: 1 },
  'src/ops/strands.js': { why: "the output points, strand ids and polylines after plannedFits; dirs, lengths, roots and the ground's copy an input's size; the tips' read-back a vec4 a frame", typed: 5, from: 2, array: 1 },
  'src/ops/streambed.js': { why: `${INPUT} (the flow and ground fields' cells, the solids' points and prims, the curve's points); the gravel at most its setting's 2,000,000 points; the flow field's 17 added layers, one a cell of the input field each; ${NOT_YET}`, typed: 8, from: 9, layer: 17 },
  'src/ops/streampower.js': { why: "channelStats' receivers, donor counts and longest paths, after ctx.reserve in the op that calls it (streampower, hydrology)", typed: 3 },
  'src/ops/succession.js': { why: "the snags' and the plants' arrays, each after plannedFits for those points and values", typed: 2, from: 6 },
  'src/ops/trees.js': { why: "colonize's output, held to the node's limits and GEO_LIMITS.builder as each node is added (plannedFits); children and treeskeleton are the input graph's points (curves at most twice them)", typed: 6, from: 13, array: 2 },
  'src/ops/uv.js': { why: `${INPUT}: its vertices and points, two uv numbers an output point; the points of the unshared vertices (one a vertex of the input); ${NOT_YET}`, typed: 2, from: 1, select: 1 },
  'src/ops/vat.js': { why: 'after ctx.reserve for the connected parts, the pieces, the points about their pivots and the polygon normals; the per-frame copy is one piece\'s points at a time; the texture\'s field (W x H, its layers through ctx.alloc)', typed: 1, from: 4, array: 1, layer: 1 },
  'src/ops/water.js': { why: `one value a cell of the input field (bed, sources, held cells, sea weights, momenta, velocities, copies) or three a spill point, after plannedFits ((layers + adds) x cells); a dry ground's water layer, one a cell, within the (layers + adds) x cells plannedFits holds`, typed: 14, from: 4, layer: 1 },
  'src/ops/wind.js': { why: "the volume's field it writes (its cells counted with the box's buffers before anything is made)", layer: 1 },
  'src/ops/weather-walls.js': { why: "one wall's wet, dirt and rust grids, counted by weather's plannedFits (10 values a texel of every wall) before any wall is made", typed: 3 },
  'src/ops/weather-worker.js': { why: 'a view on the 4-byte shared job counter', typed: 1 },
  'src/ops/weather.js': { why: `the wall grids, their copies and a result a wall, after plannedFits (10 values a texel of every wall); the shared counter 4 bytes, the worker list at most the thread count; two uv numbers an input point; the atlas field and its five layers, packed from the walls; ${NOT_YET}`, typed: 2, from: 1, array: 2, buffer: 1, layer: 2 },

  // ------------------------------------------------------------------ solvers: their op counts or reserves them first
  'src/solvers/campfire.js': { why: 'held by CAMPFIRE_LIMITS: 4,096 segments, the pieces with what breaks off them, the records checked before they are kept; blackbodyTable and runCampfire are pages\' and tests\'', typed: 5, from: 5, array: 2 },
  'src/solvers/caustics.js': { why: 'ops/caustics.js reserves every buffer, the arrays three.js keeps of them, the light texture and both read-backs (causticsMemory) before it makes one; the means are one a depth (at most 64)', typed: 5, gpu: 6, texture: 1 },
  'src/solvers/climate.js': { why: "ops/climate.js reserves the padded transform, rate, rain, temperature and biomes (climateArrays) before climate() runs; fft2's two rows are one side of the grid", typed: 8 },
  'src/solvers/combustion.js': { why: "ops/combustion.js reserves every buffer, the ground, the read-backs and the profile before it makes one; the emitters are 64; the 3D texture and lights() are pages'", typed: 5, from: 1, array: 7, gpu: 2, texture: 1 },
  'src/solvers/crag.js': { why: "the arc lengths of the path it is given, one a point (ops/crag.js's second input, or a page's)", typed: 1 },
  'src/solvers/creature-shapes.js': { why: "one body's arrays, fixed by DETAIL and the shape numbers (within 1000); a ring at most 44 girths", from: 11, array: 1 },
  'src/solvers/erode.js': { why: 'ops/erode.js reserves every buffer, their copies and the read-backs (erodeBuffers) before it makes one', typed: 3, from: 1, gpu: 6 },
  'src/solvers/glacier.js': { why: "ops/glacier.js reserves its layers, velocity, strain, blurs, crevasse and bergschrund layers, readouts and erosion (glacierArrays) before it makes one; the Thomas rows (5 x the longer side) and segment flags are small", typed: 31, from: 11 },
  'src/solvers/hydrology.js': { why: "ops/hydrology.js reserves the fill, heap, order, parents, receivers, area, orders, lakes and reaches first; traceRivers' donor flags and a lake's window are about a value a cell; hydrology() and distance() are pages' and tests'", typed: 25 },
  'src/solvers/machine.js': { why: "a hull's and a mesh's copies of a shape's own lists (settings, or the input's pieces); normalForce one a body plus 1024", typed: 1, from: 3 },
  'src/solvers/medium.js': { why: 'fixed: 31 wavelengths and a 256 x 3 lookup', typed: 1, array: 2, texture: 1 },
  'src/solvers/ocean.js': { why: "bake()'s two res x res textures: only pages call bake (no op does)", texture: 2 },
  'src/solvers/pattern.js': { why: "ops/pattern.js reserves meshNeighbours' arrays and createPattern's start, GPU pair, neighbour copies and read-back first; the default start is for a page that gives none", typed: 5, from: 6, array: 1, gpu: 5 },
  'src/solvers/rigid.js': { why: 'from ops/rigid.js, the shrunk hulls are reserved first; the index list one a piece; a floater 27 samples a piece; ops/liquid.js adds at most 64 bodies', typed: 2, from: 4, array: 1 },
  'src/solvers/route.js': { why: 'grids of the input height field (slope, gradients, surface, distances, costs, one search a leg)', typed: 13, from: 2 },
  'src/solvers/sdf.js': { why: "the GPU copy of the distances it is given (an input's sdf layer, or liquid's obstacle grid, counted in liquidMemory)", gpu: 1 },
  'src/solvers/streampower.js': { why: 'ops/streampower.js reserves its copies, every GPU buffer and both read-backs (streampowerBuffers) before it makes one', typed: 14, from: 6, gpu: 17 },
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
  'src/ops/blades.js': { why: `the empty input's placeholder is fixed; ${NOT_YET}`, typed: 13 },
  'src/ops/build.js': { why: `the storeys' P, part, level and source after plannedFits for every footprint's points, prims and vertices so far; ${NOT_YET}`, dynamic: 1, from: 4 },
  'src/ops/city.js': { why: `skeleton, roofs, inset and buildings are linear in the input's polygons, traffic at most 1e6 cars; ${NOT_YET}`, typed: 2, from: 18 },
  'src/ops/conifer.js': { why: `conifer's arrays follow points counted as they grow (plannedFits); kids, fromTip and fuel are the input's points, the crown bands 24 a tree; ${NOT_YET}`, typed: 7, from: 5 },
  'src/ops/coral.js': { why: `polyps' arrays after plannedFits; lsystem's graph at most expand's 2e6 symbols; trunks and attraction points fixed (at most 17,600); latticed's one colony's; ${NOT_YET}`, typed: 5, dynamic: 1, from: 11, array: 4 },
  'src/ops/cornice.js': { why: `the crest flags are the input field's cells; the sections after plannedFits ((2 x stations + 6) x cells), the crest slots after the volume check, the column scratch at most 4,200; each section's sdf volume (its stations x the cells across it); ${NOT_YET}`, typed: 11, from: 6, layer: 2 },
  'src/ops/ecoscatter.js': { why: NOT_YET, typed: 2, from: 1 },
  'src/ops/export.js': { why: `matrices and the GLB's headers fixed (16 numbers; 12 and 8 bytes), bone matrices at most 1,024 x 16; vertex tables, indices, attribute copies and field grids ${INPUT}; the points of the unshared vertices: the input's vertices; ${NOT_YET}`, typed: 15, dynamic: 1, from: 9, array: 6, buffer: 4, select: 1 },
  'src/ops/facade.js': { why: `copies of plain arrays held to the node's points as each quad or triangle is emitted; ${NOT_YET}`, from: 12 },
  'src/ops/glacier.js': { why: `erodeBed's arrays and the start-bed and erosion copies after ctx.reserve (glacierArrays), the crevasse lines after plannedFits, the seracs' drop layer one an input cell; ${NOT_YET}`, typed: 8, from: 12 },
  'src/ops/gpu.js': { why: NOT_YET, typed: 1, dynamic: 1 },
  'src/ops/ice.js': { why: NOT_YET, from: 6 },
  'src/ops/instance.js': { why: `scatter's points, copytopoints' copies and sweep's tubes after plannedFits for each; scatter's cdf is the input's triangles; ${NOT_YET}`, typed: 19, dynamic: 1 },
  'src/ops/machine.js': { why: `tracks, rope and cloth frames, the sheets and the result after plannedFits; pins a few a cloth point; fills at most GEO_LIMITS.builder points; ${NOT_YET}`, typed: 10, from: 2, array: 2 },
  'src/ops/particles.js': { why: `the living particles' attributes (at most count, 12 values each) after plannedFits; ${NOT_YET}`, from: 8 },
  'src/ops/paths.js': { why: `subdivide's arrays after plannedFits for each level; shortestpath's search and its tree are the input's points; ${NOT_YET}`, typed: 16, dynamic: 1, from: 15, array: 1 },
  'src/ops/remesh.js': { why: `the input's copies (P, triangles, union-find); the result after isotropic's and marchingTets' own limits and plannedFits for P and N; ${NOT_YET}`, typed: 5, from: 7 },
  'src/ops/rockface.js': { why: `the grid and its columns after plannedFits (cells + 3 x nx x nz, at most 6e7 cells); sinkL is the input field's cells; ${NOT_YET}`, typed: 15, from: 2 },
  'src/ops/route.js': { why: NOT_YET, from: 22 },
  'src/ops/snowbridge.js': { why: `the sample flags after the sample budget and plannedFits, strip mode's ribbons after plannedFits; sdf mode's slab volume (its stations x the cells across it); ${NOT_YET}`, typed: 3, from: 6, layer: 2 },
  'src/ops/stone.js': { why: `straighten's bins and the break tables fixed, reduce's arrays its input's; reduce's kept points (the input's); ${NOT_YET}`, typed: 18, dynamic: 1, from: 14, array: 2, select: 1 },
  'src/solvers/boids.js': { why: `from ops/boids.js, boidsBuffers' ctx.reserve counts the boids' arrays, the GPU state, buckets, sort and read-backs; near() and view() are pages'; ${NOT_YET}`, typed: 9, array: 4, gpu: 15 },
  'src/solvers/cables.js': { why: `from ops/cables.js, the nodes are held by plannedFits and GEO_LIMITS.builder; dragScale is a page's; ${NOT_YET}`, typed: 8, from: 7 },
  'src/solvers/cloth.js': { why: `from ops/cloth.js, every lasting buffer is reserved first (clothArrays) and a step's scratch is 2 to 6 values an input point; ${NOT_YET}`, typed: 11, from: 3 },
  'src/solvers/ecoscatter.js': { why: `pages (nodes/forest.js, daedala/solvers/ecoscatter) scatter their own tiles; ${NOT_YET}`, from: 5 },
  'src/solvers/firespread.js': { why: `ops/firespread.js reserves its cells' arrays and two heaps of an entry a cell (spreadArrays) before it makes one; the stencil's moves and the heaps' first 1024 entries are fixed; ${NOT_YET}`, typed: 34, from: 4 },
  'src/solvers/lightning.js': { why: `the lattice, ground and candidates after ops/lightning.js's ctx.reserve (boltBuffers); the first lists a fixed 1024; growDBM a page's; ${NOT_YET}`, typed: 23, dynamic: 1, from: 8, array: 1 },
  'src/solvers/liquid-ocean.js': { why: `from ops/liquid.js after its ctx.reserve (liquidMemory): the band's counters fixed, biggestSets at most BIGGEST_SAMPLES, regularWaves one wave; ${NOT_YET}`, typed: 3, from: 1, array: 2, gpu: 2 },
  'src/solvers/liquid.js': { why: `from ops/liquid.js, every buffer (both copies) and read-back is reserved first (liquidMemory) after plannedFits, and createLiquid refuses more than the device holds; counters, the 8 jets and up to 64 bodies fixed; ${NOT_YET}`, typed: 10, from: 5, array: 2, gpu: 24 },
  'src/solvers/mpm-bodies.js': { why: NOT_YET, typed: 1, array: 1, gpu: 2 },
  'src/solvers/mpm.js': { why: `from ops/sim.js, mpmBuffers is reserved first; ${NOT_YET}`, gpu: 7 },
  'src/solvers/particles.js': { why: `stats, pops and the 65,536-slot hash fixed; ground an input's height layer; from liquid's whitewater the pool is reserved (liquidMemory); ${NOT_YET}`, typed: 15, from: 1, gpu: 13 },
  'src/solvers/rope.js': { why: `sized by the nodes, which ops/rope.js holds to the node's points with plannedFits; ${NOT_YET}`, typed: 12, from: 4 },
  'src/solvers/smoke.js': { why: `made by ops/smoke.js for a grid it caps at 16e6 cells and holds with plannedFits; the probes' record is reserved; readVelocity is a page's; ${NOT_YET}`, typed: 6, from: 5, gpu: 12 },
  'src/solvers/snowpack.js': { why: `made by ops/snow.js over the input field's cells (plannedFits); readDepth is a page's; ${NOT_YET}`, typed: 15, from: 1, gpu: 11, texture: 1 },
  'src/solvers/strands.js': { why: `roots x nodes, held by ops/strands.js's plannedFits and its work budget; the tips a vec4; ${NOT_YET}`, typed: 3, from: 1, gpu: 4 },
  'src/solvers/succession.js': { why: `its patches, bands, herbs, seed bank, sites and herb history are reserved first by ops/succession.js (successionArrays); the FFT tables at most 256 x 256; a few values a species; ${NOT_YET}`, typed: 102, dynamic: 1, from: 5, array: 5 },
  'src/solvers/swe.js': { why: `made by ops/water.js over the input field's cells (plannedFits); spill() is a page's; ${NOT_YET}`, typed: 12, from: 2, gpu: 11 },
  'src/solvers/wind.js': { why: `from ops/wind.js, the box's buffers, read-backs and helper layers are reserved first; the placeholder with no obstacles is one value; ${NOT_YET}`, typed: 7, from: 2, gpu: 10, texture: 1 },
};

// What a setting or an input can make large before anything counts it, file by file: each comes off once it is counted
// first (plannedFits for the output, ctx.alloc for the op's own arrays, ctx.reserve for a solver's or the GPU's).
const NOT_YET_COUNTED = {
  'src/ops/blades.js': 'the blades: roots x rows x cols points (up to 192 a root, 15 values each), with no plannedFits',
  'src/ops/build.js': "the prim attributes carried onto the storeys (prims x their sizes): the plan counts points, prims and vertices, not values",
  'src/ops/city.js': "network (a node at every crossing of the input's curves, or the tensor's streamlines), blocks (its faces), parcels (lots a block from frontage / width) and economy (sites reopened year after year): copies of plain arrays nothing counts first",
  'src/ops/conifer.js': "needles' cards: the input's points x layers (4) or tuftCards (5), 18 values each (budget thins them once they are made)",
  'src/ops/coral.js': 'merge: every colony together, one a root point, each held to the limits only on its own',
  'src/ops/cornice.js': "the mesh copies after marchingTets (called without limits): voxel and overhang size them, and only the output check sees them",
  'src/ops/ecoscatter.js': "the plants, as many as the scatter keeps (area / spacing^2, up to SCATTER_MAX_SITES, four times a node's points), with no plannedFits",
  'src/ops/export.js': "morph targets: up to 256, each a part's points x 6 (offsets, normal changes and their copies)",
  'src/ops/facade.js': 'the values a point holds: 17, plus every carried prim attribute (only the points are counted)',
  'src/ops/glacier.js': "the seracs' mesh: up to 300,000 blocks of 20 to 100 points, and with rubble up to 102 fallen blocks each",
  'src/ops/fields.js': "fieldwrangle's written layers: one a cell of the input field for each name in writes (up to SETTING_LIMITS.entries), with no plannedFits",
  'src/ops/gpu.js': "each bound attribute's copy and each written attribute's read-back (the input's points x size for up to 64 writes), and their GPU buffers",
  'src/ops/ice.js': 'the icicles: drip points x (2 + rings x sides) points (rings up to 200, sides up to 64), built in plain arrays',
  'src/ops/instance.js': "copytopoints' variant masks: one mask the shape's size for each distinct variant value",
  'src/ops/machine.js': "the sand and liquid regions: their solvers (up to 16 of each), wall boxes, read-backs and cache frames, with no ctx.reserve (see solvers/liquid.js, mpm.js, mpm-bodies.js, cloth.js)",
  'src/ops/particles.js': "the particle pool (about 23 values a particle) and its read-backs: plannedFits holds count, nothing reserves them",
  'src/ops/paths.js': "shortestpath's paths (a route to each end: about n^2 / 2 points at worst) and the routes over a field (ends x route cells, each a search over the field)",
  'src/ops/remesh.js': "the carried point attributes: the output's points x the input's f32 components (plannedFits counts P and N)",
  'src/ops/rockface.js': "the surface-net mesh: its vertices reach the grid's cells when rough or sink fills the box (plannedFits counts the grid)",
  'src/ops/route.js': "planRoute's samples, anchors and fixed lines: one a step (at least 0.1 m) along the route's 3D length for every via leg, with no plannedFits or work budget",
  'src/ops/streambed.js': "the flow field's 17 added layers on top of the input's: 17 x its cells, counted only by the output check after they are made",
  'src/ops/snowbridge.js': "sdf mode's slab meshes from marchingTets (called without limits): voxel sizes them",
  'src/ops/stone.js': "every stone's mesh (about area / edge^2; edge may be near 0, the size attribute has no bound) and the output of all of them (input points x each stone's triangles)",
  'src/ops/uv.js': "the unshared copy: every point attribute for every vertex (the input's vertices x its point attributes' components), with no plannedFits",
  'src/ops/weather.js': "the atlas the walls are packed into (shelves, so more texels than the walls hold) and its five layers: the plan counts the walls' texels, not the packed atlas",
  'src/solvers/boids.js': "params' 12 vec4s a species and 2 a predator (the lists have no maximum); and the arrays three.js keeps of its buffers, which boidsBuffers counts once",
  'src/solvers/cables.js': "about 33 values a node: from ops/cables.js the nodes are counted but the solver is not reserved; solvers/rope.js makes one a rope line with nothing counted",
  'src/solvers/cloth.js': "ops/machine.js's cloths: up to 64 sheets of 513 x 513, about 1.4e7 values a sheet, nothing reserved",
  'src/solvers/ecoscatter.js': "on ops/ecoscatter.js's path, the kept sites' copies: up to SCATTER_MAX_SITES rather than the node's limits",
  'src/solvers/firespread.js': "a heap's growth past an entry a cell (stale entries and many ignitions), past what spreadArrays reserves",
  'src/solvers/lightning.js': "assemble's arrays (about 20 values a leader site) and the refined bolt (cell and segment have no bound), made before the op's plannedFits",
  'src/solvers/liquid-ocean.js': "an inflow carry for each sea.sides entry (repeats allowed) and openSea's waves (sea.ocean.components, not checked)",
  'src/solvers/liquid.js': "ops/machine.js's liquid regions (up to 16, nothing reserved) and their wall boxes (walls x the named bodies' shapes, no cap)",
  'src/solvers/mpm-bodies.js': "ops/machine.js's sand regions: as many bodies as their wall boxes (walls x the named bodies' shapes), with no cap or ctx.reserve",
  'src/solvers/mpm.js': "ops/machine.js's sand regions (up to 16, 26 values a particle and 9 a cell each), nothing reserved; and the arrays three.js keeps of its buffers, which mpmBuffers counts once",
  'src/solvers/particles.js': 'the pool from ops/particles.js, which reserves none of it',
  'src/solvers/rope.js': "about 55 values a node (and 33 more in solvers/cables.js), none reserved: past a node's memory account at the largest rope plannedFits allows; a ground's plane cache, 18 values a node of a line",
  'src/solvers/smoke.js': 'the grid\'s own buffers and read-back, about 76 values a cell with the arrays three.js keeps, not reserved',
  'src/solvers/snowpack.js': 'its buffers and read-backs, about 66 values a cell, not reserved',
  'src/solvers/strands.js': 'its buffers and the end read-backs, about 28 values a node, not reserved',
  'src/solvers/succession.js': "per-species spectra and tables (the species list), the records ever made (atArrays, grow, wOff and wLen: past the alive-at-once reserve) and build()'s pooled copy of the herb history",
  'src/solvers/swe.js': 'its buffers and read-backs, about 48 values a cell, not reserved',
  'src/solvers/wind.js': "from ops/snow.js (under its 24e6-cell cap) nothing is reserved; from ops/wind.js, the arrays three.js keeps of its buffers, which the reserve counts once",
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
  hydrology: 'fits alloc reserve', lightning: 'fits reserve', liquid: 'fits alloc reserve', ocean: 'fits alloc', pattern: 'fits alloc reserve',
  remesh: 'fits', rigid: 'fits reserve', sdf: 'fits alloc', sim: 'fits alloc reserve', smoke: 'fits alloc reserve', strands: 'fits alloc',
  streampower: 'fits alloc reserve', succession: 'fits reserve', tectonics: 'fits alloc reserve', vat: 'fits alloc reserve', wind: 'fits alloc reserve',
};
const CALL = { fits: 'plannedFits', alloc: 'ctx.alloc', reserve: 'ctx.reserve' };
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
