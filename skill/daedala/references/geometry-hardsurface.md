# Daedala: Hard surface, geometry, modelling, baking and glTF

What is in here: facade, boolean, bevel, remesh, uv, stone, streambed, occlusion, weather, wood, sdf, settle, bake, load and export, kit, hulls. Read SKILL.md first; `daedala describe <op>` and `daedala catalog <name>` give the
settings and functions in full.

- **Buildings:** `facade` turns closed footprints (prim attributes `height`, `floor`, `seed`, `front`, `lod`) into finished
  buildings. Points carry `mat` (0 wall, 1 frame, 2 glass, 3 trim, 4 shop glass, 5 shutter, 6 fascia, 7 roof, 8 parapet,
  9 roof stuff, 10 door, 11 unit, 12 beacon), `uv` in metres, and per pane `wuv`, `wsize` and `wid` for interior mapping.
  Split by `mat` to give each part its own material; give distant buildings `lod: 1`. For variety, give each building its own
  settings as prim attributes (window_width, bay_min, ledge_every, balconies, balconyStyle, bayWindows, grilles, ribbon, fins,
  cornice, ...); mat 13 is grille bars.
- **A mason's stone (a waterfall's water-falling stone):** `stone` with `dress: [{ seed, dir: [x, z], origin: [x, z], face,
  lean, channels: [[t, halfWidth, depth]], rough, ledge, steps, wear, chips }]` splits that stone's front to a rough plane
  leaning back (bedding ledges, chipped arrises), cuts its top level and the channels as worn dishes (full depth across their
  width, rising gently beyond it: the sheet spreads), and wears the lip round; in the world's frame, whatever the stone's
  yaw. `head: 0` keeps a tall stone's head from breaking on a slant (a blunt, mossable top).
- **Weathering:** `weather` runs rain down a facade mesh (rivulets from sill ends, ledges, units, around the openings) and
  writes an atlas field `weather` (kind 'atlas': wet, dirt, rust, moss, soot) that each point addresses through `wuv2`
  (-1 on roofs). For soot, give it a second input: `smoke` with `deposit: true` and the buildings as obstacles.
- **Hard surface (machined parts, props, architecture):** carve with `boolean` (`[part, cutter1, cutter2]`, operation
  `difference`, `union` or `intersection`; inputs must be closed and face outward; `weld` closes meshes whose points were
  split; `polygons: true` gives flat faces back as convex polygons, not fans of slivers: use it before bevel and uv; one
  input of several closed pieces, such as a set of cutters made together, is their union, so overlapping cutters cut
  cleanly: `detail.boolean.joined`). Faces keep their input's prim attributes (`mat`) and get `operand` (0 the part, 1.. the cutters: a different
  material inside the holes). Check `detail.boolean.volume`, `genus` (holes through) and `mesh.openEdges == 0`. Round the
  edges with `bevel` (`width` in metres into each face, `segments` (1: chamfer), `profile` 0.5 round, 0.25 flat, toward 1
  square, toward 0 cove; edges by `angle` or `edges: 'convex > 0 && angle > 30'`); `detail.bevel.narrowed` counts points
  held back where a short edge or a nearby feature left no room (`proximity`: by a feature closer than twice the width; the
  narrowing eases along the strip) (`clamp: 'global'` narrows all instead). Prim `bevel` tells strips (1) and
  corners (2) from the original faces (0); corner normals come as vertex N. `remesh` evens out triangles (booleans leave long
  slivers): `edgeLength`, `featureAngle` (sharper edges stay exact); `mode: 'voxel'` rebuilds anything as one closed
  surface at `voxel` cells (overlapping pieces merge, `offset` grows or shrinks; sharp edges round off). Check
  `detail.remesh.distance.hausdorff` against the input. Then texture coordinates last: `uv` unwraps any polygon mesh
  (seams at edges turning more than `angle`, where the surface curves more than `curvature` steradians per chart, and any
  edges you mark with `seams: 'seam > 0'` (a vertex attribute marks the polygon side that starts at that vertex) or by
  position, `'abs(P.y) < 0.01'`), flattens each chart conformally and packs them with `padding` texels at `resolution`, at
  one texel density (`texelDensity` fixes it; too large is an error naming what fits). No seam runs through a flat face: a
  flat face with holes, or one wide beside its bevels, is its own chart, laid flat exactly (a similarity of its plane: draw
  a dial's numerals or a label through it and they line up; `detail.uv.flatFaces` counts them). A bevel's rows and the
  wall between them round an edge become bands, strips laid out row by row (a wheel's teeth: a few hundred charts, not
  thousands), and small leftovers are joined to a neighbour; all within the stretch `curvature` allows. Its detail says how good it is:
  `detail.uv.distortion` (angle in degrees, conformal ratio, area ratio; 1 is perfect), `pack.efficiency`,
  `pack.overlapTexels` (must be 0). Look at it: `daedala render <scene> <node> --checker 16`. `output: 'point'` (default)
  splits points along seams for export and pages; `'vertex'` keeps the mesh closed.
- **Ships' hulls:** `generate`'s `kit.hull({ length, beam, depth, draft, cb, deadrise, bow: { run, curve }, stern: { kind:
  'transom' | 'round' | 'pointed', width, rise, run }, sheer: [aft, fore], tumblehome })` is a closed hull with its design
  waterline at y = 0 (bow at +x, starboard +z), its block coefficient solved to `cb`, the deck its own material; `.lines`
  has `deckAt(x)`, `keelAt(x)`, `halfBreadth(x, y)`, `volume`, `displacement`. `kit.hullDeck(lines, { inset, from, to })`
  is the deck's prism: `boolean` difference for bulwarks round a sunken deck, intersection with a box for a castle. Check
  hydrostatics with a boolean intersection against a box below y = 0 (its volume is the displacement's).
- **Stones:** `stone` makes one natural stone at every point (attributes kind: boulder 0, tall 1, flat 2, step 3, pebble 4,
  block 5; size in metres; squash; yaw; seed; thin; fine for stones seen close; breaks 0 for stones a solved flow already goes
  round). Each stands with its middle at its point: set it into the ground by moving it down (its points carry S, the blank's
  half extents: a tall stone is usually buried to S.y * 0.5 below its middle, a boulder 0.3, a slab 0.18). Points carry
  `edge` (0 crease, 0.5 flat, 1 sharp edge: worn pale rims, dirt in creases), `layer` (the way its bedding faces, for fine
  joints along it), `own` (a number per stone), `rockh` (-1..1 up the stone) and `stone` (which input point). `density`
  sets the triangle budget per square metre; points are split along sharp edges unless `split_points: false`. `reduce`
  thins any mesh the same way (quadric error).
- **A stream's bed:** `streambed` takes [cells (a height field at the bed's resolution, 1 to 2 cm; optional layers shore,
  cover), the `shallow` result, stones and pebbles as meshes, a centreline] and writes layers grain (0 silt, 1/3 sand,
  2/3 fine gravel, 1 coarse), dz (the shaping, m, within `limits` and under the water), moves (the largest grain the water
  moves), depth, speed, margin, covered, near (to the nearest stone) and density; with `gravel: N`, points for small stones
  (size, yaw, up, grain). A `shore` layer (signed distance to still water) turns on the shore's sorting, step and bank.
- **Ambient occlusion (sky visibility):** `occlusion` (first input: a mesh's points, or a height field's cells; then the
  occluders) casts `rays` cosine-weighted rays per point within `distance` and writes `ao` (0..1). Big height fields: `step`
  2-4 (measured every few cells, filled between). Leaf cards and other thin things: give them as polygons with an `opacity`
  below 1. Pages multiply the ambient light by it (pack it as a byte per vertex or cell).
- **Wood that never repeats:** `daedala/nodes/wood`'s `woodGrain({ along, across, depth, seed, ring, light, dark, knots,
  fibre, aa: true })` draws a board's grain in a page's material from its own log (rings round a pith of its own, the face
  dipping through them into cathedral arches, runout, a knot now and then, the board's own tone). Give every board a seed
  and its points their place across it and depth below its face (two attributes); `aa` fades rings finer than a pixel.
- **Shapes to keep out of:** `sdf` turns closed meshes and height fields (their union) into a signed-distance volume (field
  `sdf`, negative inside). Pages bake its layer and call `createSdf({ data, dims, origin, dx })` from `daedala/solvers/sdf`:
  `distanceAt`/`normalAt` on the CPU, `tsl.distance(p)`/`tsl.normal(p)` in compute passes and shaders. Give it a box that
  holds the surfaces nearest every cell (distances are carried only from triangles the box reaches). Inputs are measured
  one by one and joined by least distance; `sign` per input: 'parity' for closed meshes, 'normals' for an open face (a cliff
  hung in front of a height field), trusted within `normalsBand` of it.
- **Placing things without overlaps:** `settle` takes candidate points (P, `orient` quaternion or N and yaw, `scale`, `tpl`
  naming the template, and optionally `priority`, `clearance`, `fixed`, `minScale`, `onGround`), a height field to stand
  on, and the templates; it keeps what fits (shrinking, then moving, then leaving out what does not) and writes `orient`,
  `scale`, `shrunk`, `moved`, `tilted`. Assert on `detail.settle.overlaps`, `floating` and `buried` to keep a scene clean.
  Pages and bakes can use `daedala/solvers/settle` (`fitShape`, `settle`, `measure`) directly.
- **Textures from geometry:** `bake` photographs geometry straight on (view 'front' for things built in the xy plane, 'top' for
  things lying flat) into an atlas field: `layers` 'alpha', 'normal' (normal_x/_y/_z as seen: x right, y up the image),
  'height', 'thickness' (every surface crossed), 'occlusion' (sky visibility from the viewer's side) and any attribute of the
  nearest surface (ids, masks, Cd); `sums` adds attributes up through every layer. `mode: 'atlas'` with `cells` puts each
  piece in the cell its `cell` attribute names (0 top-left; build every piece in the same cell frame); `mode: 'tile'` wraps
  whatever crosses an edge, for seamless tiles. Then `writeImage(result, { r: 'shade', g: 'leafid', b: ['normal_x', -1, 1],
  a: 'alpha' }, file)` from 'daedala' (top row first; WebP with cwebp afterwards). Noise tiles: fieldwrangle with `tnoise`,
  `tfbm`, `tcellular` (periodic: they repeat every whole tile, also when warped by each other).
- **Meshes in and out:** `load` reads glTF (.glb/.gltf; `weld: true` closes meshes split at seams); `export` writes any result as
  .glb for three.js or Blender. Custom attributes travel both ways (`foam` <-> `_FOAM`). WebGPU binds at most 8 vertex buffers a pipeline
  (three.js binds every attribute in every pass, shadows too): past that, export packs the custom float attributes into one
  interleaved buffer (`interleave: 'auto'`; `detail.export.vertexBuffers` says what each primitive needs). `merge` makes the
  normals an input lacks from its own faces (never zeros), and `transform` turns corner normals (vertex N) too. Vertex attributes (bevel's and remesh's
  corner normals, a vertex uv) go out per corner: points are split only where their corners differ (`detail.export.corners`).
- **Modelling made things in code:** `generate`'s code gets `kit`: `const m = kit.mesh()` then `m.vert`, `m.face(idx, mat, uv)`,
  `m.grid(rows, mat, { uv, wrap })`, `m.add(shape, matrix)`, `move`/`rot(axis, deg)`/`scale`, `push(fn(p, n))` along normals,
  `warp`, `flip`, `outward`, `twoSided`, `uvGrain(axis)` (wood), `tag(name, value, points)` (per-point values, e.g. forced
  occlusion), `part(name)`; shapes `kit.rbox`, `beam`, `lathe(profile, n)`, `tube(path, radii)`, `prism(n, profile)` (rounded
  polygons, a lantern's roof), `loft`, `ellipsoid`, `stone` (a rough natural stone), `culm` (bamboo with nodes and cut tops),
  `lashing`, `knot`; `kit.noise.fbm/vec`, `kit.curve`, `kit.bezier`, `kit.M4`, `kit.V`. Return the mesh: generate builds it (points
  split where corner uvs differ, smooth normals over shared points, box uvs in metres, `mat`/`part` str prim attributes).
  Shapes are made round z and turned to `axis` (default 'y'): code ported from a z-up tool can stay z-up and end with `m.zUp()`.
- **Made things, creatures, rigs as glTF scenes:** give each polygon a part name and a material name (str prim attributes from
  `generate`'s `primAttribs: { part: { type: 'str', data } }`) and export with `parts: 'part', material: 'mat'`: a node per part,
  a glTF material per name (factors in `materials`). `nodes: { lid: { parent: 'box', translation, rotation, extras } }` makes a
  pivot and a rest pose (geometry stays where it was built; the part is written in its node's frame). Named loose points become
  empties (`empties: 'name'`). Skins: a `skeleton` of `{ name, parent, head }` bones and `joints`/`weights` point attributes (4 each);
  morph targets: `morphs: { fold: 'foldOffset' }`. A graph can carry all of it in `detail.gltf` (nodes, skeleton, materials), and
  several inputs export into one file. Avoid an extras key named `pivot` (three.js's GLTFLoader takes it).
- **Models from Blender (or any glTF):** `load` keeps each triangle's material by name (prim attribute `mat`, the names in
  `detail.load.materials`) and the empty nodes (`detail.load.empties`: `{ name, position, quat, scale, extras }`, a pivot or
  a socket placed in the model, its custom properties in `extras`; `emptiesOf(geo)` indexes them by name), and with `weld`
  keeps a corner's own uv and normal where they differ from the welded point's (vertex attributes: a hard edge stays hard).
  `daedala inspect <scene> <node> --by mat` (or `--by part`) lists each group's prims and box.
