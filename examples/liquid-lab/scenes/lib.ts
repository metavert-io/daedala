// Liquid Lab's layout: the test tank (dam break, jets, floating crates), the notch in a sea cliff and the pier's piling, in
// metres, y up. The scenes build from these numbers, the bake writes them into data/meta.json, and the page reads them from
// there, so the three always agree.
//
// The code functions below go to generate nodes as their code: they must not capture anything from this module (a node's
// cache key holds the code's source text and its params, nothing else), so everything they need comes in params.

// ---------------------------------------------------------------- the tank
// A glass-sided test tank 3 m long, 1.5 m wide and 1.6 m deep (the liquid's box exactly), on a concrete plinth: concrete at
// the back (z < 0) and the left end (x < 0), glass in a steel frame at the front (z > 1.5) and the right end (x > 3).
export const TANK = { size: [3, 1.6, 1.5], wall: 0.15, glass: 0.025, plinth: 0.35 };
// the dam break: a column 0.9 m long and 0.9 m tall across the whole width, held by a gate that lifts at t = 0; a concrete
// block on the floor in its way
export const DAM = { column: [0.9, 0.9], block: { size: [0.25, 0.3, 0.4], centre: [2.225, 0.15, 0.75] }, seconds: 3 };
// jets: two nozzles over the walls into a pool 0.25 m deep (their direction; the speed is a param)
export const JETS = { pool: 0.25, nozzles: [{ at: [0.2, 0.9, 0.5], dir: [0.852, 0.524, 0], radius: 0.06 }, { at: [2.78, 0.8, 1.0], dir: [-0.739, 0.672, 0.034], radius: 0.05 }], seconds: 1.5 };
// floating crates: slabs (a cube between 0.21 and 0.79 of water's density rolls onto an edge), dropped into water 0.55 m
// deep; size, where each starts, density (kg/m^3)
export const FLOAT = { depth: 0.55, crates: [
  { size: [0.4, 0.2, 0.32], at: [0.6, 0.95, 0.5], density: 400 },
  { size: [0.5, 0.16, 0.36], at: [1.55, 1.05, 0.95], density: 600 },
  { size: [0.3, 0.14, 0.3], at: [2.4, 0.9, 0.55], density: 250 },
], seconds: 8 };

// ---------------------------------------------------------------- at sea
// The notch: a sea cliff whose face runs along x = 0 (rock at x > 0), a slot cut into it at the waterline 1.8 m deep, 2.2 m
// wide and 1.3 m high; the liquid's box stands in deep water in front of it, its back side a wall inside the rock.
export const NOTCH = {
  box: { min: [-3.2, -1.3, -1.9], max: [2.0, 1.7, 1.9] },
  slot: { min: [-1.6, -0.5, -1.1], max: [1.8, 0.8, 1.1] },
  cliff: { z: [-36, 36], y: [-9, 6], back: 14 },
  sides: ['x0', 'z0', 'z1', 'y0'],
  ocean: { wind: 10, fetch: 30000, heading: 0, choppiness: 0.55, seed: 7 }, swell: { height: 1.0, period: 8, heading: 0.15 },
  // wave gauges [x, z]: two in front of the cliff, clear of the sea sides' zone and of the run-up on the face; one in the slot
  gauges: [[-1.7, -0.8], [-1.7, 0.8], [1.0, 0]],
  // boulders fallen from the cliff: at its foot either side of the slot, one just off the mouth (centre, size, kind, seed)
  stones: [
    { at: [-0.55, -0.55, -2.15], size: 1.5, kind: 0, seed: 3, yaw: 20, squash: 0.8 },
    { at: [-0.4, -0.7, 2.25], size: 1.7, kind: 0, seed: 8, yaw: -35, squash: 0.75 },
    { at: [-2.1, -1.05, -1.35], size: 1.1, kind: 0, seed: 11, yaw: 60, squash: 0.7 },
    { at: [-1.3, -0.35, 3.6], size: 2.2, kind: 0, seed: 14, yaw: 10, squash: 0.85 },
    { at: [-1.1, -0.4, -3.7], size: 2.0, kind: 0, seed: 21, yaw: -15, squash: 0.8 },
    { at: [-0.9, -0.6, 6.2], size: 1.6, kind: 0, seed: 25, yaw: 40, squash: 0.7 },
    { at: [-2.6, -0.8, 5.0], size: 1.2, kind: 0, seed: 27, yaw: -70, squash: 0.65 },
    { at: [-1.6, -0.5, -6.4], size: 1.8, kind: 0, seed: 31, yaw: 75, squash: 0.75 },
  ],
};
// The pier: timber piles 0.25 m in radius in two rows 3.2 m apart, a bent every 4 m, standing in deep water; the deck 3.4 m
// over the sea. The liquid's box stands round the seaward pile, every side and its floor at sea.
export const PIER = {
  box: { min: [-1.8, -1.3, -1.8], max: [1.8, 1.7, 1.8] },
  pile: 0.25, rows: [0, 3.2], bents: [0, 4, 8, 12, 16, 20, 24], deck: 3.4, foot: -9,
  sides: ['x0', 'x1', 'z0', 'z1', 'y0'],
  ocean: { wind: 10, fetch: 30000, heading: 0, choppiness: 0.55, seed: 7 }, swell: { height: 1.4, period: 9, heading: 0.15 },
};

// ---------------------------------------------------------------- the tank's parts (generate code: kit meshes)
// floor (tiles), the concrete walls and coping, the glass panes, the steel frame, the dam's gate and its lifting beam, the
// jets' nozzle pipes and the crates (each crate at the origin: the page moves them)
export const tankCode = ({ kit, params }: any) => {
  const { size: [LX, LY, LZ], wall: W, glass: G, plinth: PL } = params.tank, m = kit.mesh(), V = kit.V;
  const part = (mesh: any, name: string, mat: string) => m.add(mesh.part(name).material(mat));
  const box = (sx: number, sy: number, sz: number, c: number[], r = 0.01, seg = [1, 1, 1]) => kit.rbox(sx, sy, sz, { r, seg }).move(c[0], c[1], c[2]);
  // the floor: a tiled slab the size of the tank, under it the plinth
  part(box(LX, 0.06, LZ, [LX / 2, -0.03, LZ / 2], 0.002, [6, 1, 3]), 'floor', 'tiles');
  part(box(LX + 2 * W + 0.3, PL, LZ + 2 * W + 0.3, [LX / 2, -0.06 - PL / 2, LZ / 2], 0.03), 'plinth', 'concrete');
  // concrete: the back wall and the left end, with a coping along their tops
  part(box(LX + W, LY, W, [(LX - W) / 2, LY / 2 - 0.06, -W / 2], 0.012, [4, 2, 1]), 'walls', 'concrete');
  part(box(W, LY, LZ + G, [-W / 2, LY / 2 - 0.06, (LZ + G) / 2], 0.012, [1, 2, 3]), 'walls', 'concrete');
  part(box(LX + W + 0.04, 0.05, W + 0.04, [(LX - W) / 2, LY - 0.035, -W / 2], 0.01), 'walls', 'steel');
  part(box(W + 0.04, 0.05, LZ + G + 0.04, [-W / 2, LY - 0.035, (LZ + G) / 2], 0.01), 'walls', 'steel');
  // glass: the front (z = LZ) and the right end (x = LX), panes between the frame's posts
  part(box(LX, LY - 0.06, G, [LX / 2, (LY - 0.06) / 2, LZ + G / 2], 0.003), 'glass', 'glass');
  part(box(G, LY - 0.06, LZ, [LX + G / 2, (LY - 0.06) / 2, LZ / 2], 0.003), 'glass', 'glass');
  // the steel frame: posts every metre along the glass, a rail along the top and a sill at the foot
  const S = 0.05;
  for (const x of [0, LX / 2, LX]) part(box(S, LY + 0.02, S, [x + (x === LX ? G / 2 : 0), LY / 2 - 0.05, LZ + G / 2], 0.006), 'frame', 'steel');
  for (const z of [0]) part(box(S, LY + 0.02, S, [LX + G / 2, LY / 2 - 0.05, z], 0.006), 'frame', 'steel');
  part(box(LX + S, S, S, [LX / 2, LY - 0.03, LZ + G / 2], 0.006), 'frame', 'steel');
  part(box(S, S, LZ + S, [LX + G / 2, LY - 0.03, LZ / 2], 0.006), 'frame', 'steel');
  part(box(LX + S, 0.08, S + 0.02, [LX / 2, -0.02, LZ + G / 2], 0.006), 'frame', 'steel');
  part(box(S + 0.02, 0.08, LZ + S, [LX + G / 2, -0.02, LZ / 2], 0.006), 'frame', 'steel');
  // the dam's gate: a steel plate across the tank at the column's face, lifted by a beam running in guides outside the walls
  const X0 = params.dam.column[0], H = params.dam.column[1] + 0.06;
  part(box(0.02, H, LZ - 0.02, [X0 + 0.01, H / 2, LZ / 2], 0.004, [1, 2, 4]), 'gate', 'steel');
  part(box(0.12, 0.08, LZ + 2 * W + 0.2, [X0 + 0.01, H + 0.04, LZ / 2], 0.008), 'gate', 'steel');
  for (const z of [-W - 0.04, LZ + G + 0.04]) part(box(0.07, LY + 1.3, 0.05, [X0 + 0.01, (LY + 1.3) / 2 - 0.06, z], 0.006), 'guides', 'steel');
  part(box(0.09, 0.09, LZ + 2 * W + 0.3, [X0 + 0.01, LY + 1.28, LZ / 2], 0.008), 'guides', 'steel');
  // the jets' nozzles: a standpipe up through the floor, bent over into the jet's direction, ending at the nozzle
  params.jets.nozzles.forEach((n: any, k: number) => {
    const d = V.norm(n.dir), E = n.at, foot = [E[0] - d[0] * 0.22, -0.1, E[2] - d[2] * 0.22], top = [foot[0], E[1] - 0.3, foot[2]];
    const path: number[][] = [];
    for (let t = 0; t < 6; t++) path.push(V.lerp(foot, top, t / 6));
    const c1 = V.add(top, [0, 0.16, 0]), c2 = V.sub(E, V.mul(d, 0.12));
    for (let t = 0; t <= 12; t++) path.push(kit.bezier(top, c1, c2, E, t / 12));
    part(kit.tube(path, n.radius + 0.012, { sides: 20 }), `nozzle${k}`, 'steel');
    part(kit.tube([V.sub(E, V.mul(d, 0.05)), E], n.radius + 0.022, { sides: 20 }), `nozzle${k}`, 'brass');
  });
  // crates: planks round a frame (rounded slabs with battens), each at the origin
  params.float.crates.forEach((c: any, k: number) => {
    const [sx, sy, sz] = c.size, g = kit.mesh();
    g.add(kit.rbox(sx, sy, sz, { r: 0.012, seg: [3, 1, 2] }));
    for (const s of [-1, 1]) g.add(kit.rbox(0.035, sy + 0.012, sz + 0.012, { r: 0.006 }).move(s * (sx / 2 - 0.03), 0, 0));
    part(g, `crate${k}`, k === 1 ? 'paint' : 'wood');
  });
  return m;
};

// The cliff (generate code): a rock face along x = 0 from z0 to z1 and y0 to y1, closed behind at x = back. The face leans
// back as it rises, stands in beds (ledges every metre or so, each set back), and is broken up by noise at three scales.
// Its grid is finest round the slot (fine m) and coarser away from it. A closed mesh, faces outward.
export const cliffCode = ({ kit, params }: any) => {
  const { z: [z0, z1], y: [y0, y1], back, fine, coarse, seed } = params, nz = kit.noise;
  // grid lines: fine within `near` of the slot, growing to coarse
  const lines = (a: number, b: number, c: number, near: number) => {
    const out = [a]; let x = a;
    while (x < b - 1e-6) { const d = Math.abs(x - c), h = d < near ? fine : Math.min(coarse, fine + (d - near) * 0.12); x = Math.min(b, x + h); out.push(x); }
    return out;
  };
  const Z = lines(z0, z1, 0, 4.5), Y = lines(y0, y1, 0.2, 2.6);
  // the face's x at (y, z): lean, beds set back in ledges, the cove the slot is cut into (the headlands either side curving out
  // to sea), buttresses between vertical joints, and noise at three scales
  const face = (y: number, z: number, yTop: number) => {
    const lean = 0.1 * Math.max(0, y) + 0.03 * Math.max(0, -y);
    const bed = Math.floor((y + 0.37 * Math.sin(z * 0.21 + 1.3)) / 1.15), bedOff = 0.28 * Math.sin(bed * 12.9898 + seed) * Math.sin(bed * 4.1 + 2);
    const bay = -0.02 * Math.max(0, Math.abs(z) - 5) ** 2 * (1 - 0.3 * Math.sin(z * 0.13));
    const joint = 0.22 * Math.abs(Math.sin((z + 0.6 * nz.fbm([0, y * 0.2, z * 0.2], 1, seed + 7, 2)) * 0.9));
    const lumps = 0.45 * nz.fbm([0, y * 0.5, z * 0.7], 0.5, seed, 4), ribs = 0.1 * nz.fbm([0, y * 2.8, z * 0.35], 1.0, seed + 3, 3), grit = 0.03 * nz.fbm([y * 3, y * 4, z * 4], 1.0, seed + 5, 2);
    const cove = -0.35 * Math.exp(-(z * z) / 18) * Math.exp(-((y - 0.2) ** 2) / 10);
    // (the crest worn back: the face leans further over its top metre and a half)
    const crest = 1.6 * Math.max(0, (y - (yTop - 1.6)) / 1.6) ** 2;
    return lean + bedOff + bay + joint + lumps + ribs + grit + cove + crest;
  };
  // the top, higher and lower along the cliff (heights scaled above a metre)
  const top = (z: number) => 0.75 + 0.3 * nz.fbm([0, 0, z * 0.08], 1, seed + 11, 3);
  const at = (y: number, z: number) => { const k = top(z), yy = y > 1 ? 1 + (y - 1) * k : y; return [face(yy, z, 1 + (y1 - 1) * k), yy, z]; };
  // the face (rows up y, columns along z) and a flat back of the same grid at x = back, turned the other way; strips join
  // their outlines (each outline in its grid's own order, so the strips' edges run against both grids': a closed shell)
  const m = kit.mesh(), I = m.grid(Y.map(y => Z.map(z => at(y, z))), 'rock'), J = m.grid(Y.map(y => Z.map(z => [back, at(y, z)[1], z])), 'rock', { flip: true });
  const nY = Y.length - 1, nZ = Z.length - 1;
  const loop = (A: number[][]) => [...Z.map((_, j) => A[0][j]).slice(0, nZ), ...Y.map((_, i) => A[i][nZ]).slice(0, nY), ...Z.map((_, j) => A[nY][nZ - j]).slice(0, nZ), ...Y.map((_, i) => A[nY - i][0]).slice(0, nY)];
  const a = loop(I), b = loop(J);
  for (let k = 0; k < a.length; k++) { const k1 = (k + 1) % a.length; m.face([a[k1], a[k], b[k], b[k1]], 'rock'); }
  return m.outward();
};

// The slot's cutter (generate code): a box whose walls are pushed in and out by noise, so the slot's floor, walls, roof and
// back are as rough as the face. Rounded where its walls meet. A closed mesh, faces outward.
export const slotCode = ({ kit, params }: any) => {
  const { min, max, cell, seed } = params, nz = kit.noise;
  const sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
  const seg = [Math.ceil(sx / cell), Math.ceil(sy / cell), Math.ceil(sz / cell)];
  const g = kit.rbox(sx, sy, sz, { r: Math.min(sy, sz) * 0.3, seg }).move((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  // (pushed along the normal; nothing at the mouth, where the cutter stands clear of the face)
  g.push((p: number[]) => p[0] < -0.9 ? 0 : 0.16 * nz.fbm(p, 0.8, seed, 4) + 0.04 * nz.fbm(p, 3.2, seed + 9, 2));
  return g;
};

// The pier (generate code): piles (slightly tapered, from the sea floor to the caps), caps across each bent, stringers along,
// deck planks across with gaps, a kerb and a rail of posts along each side, and cross-bracing in each bent above the water.
// The seaward pile at (0, 0) is the one the liquid stands round; params.only = 'pile' returns just it (for the solver).
export const pierCode = ({ kit, params }: any) => {
  const { pile: R, rows, bents, deck: Y, foot, only } = params, m = kit.mesh(), rnd = kit.rng(7), V = kit.V;
  const pileMesh = (x: number, z: number) => kit.lathe([[0, foot], [R * 1.06, foot], [R * 1.02, Y - 0.6], [R * 0.97, Y - 0.32], [0, Y - 0.32]], 28, { uvRadius: R }).move(x, 0, z);
  // (closed, for the sdf: no uvs, which would split its points along the lathe's seam)
  if (only === 'pile') return pileMesh(rows[0], bents[0]).build({ uvs: false });
  for (const z of bents) for (const x of rows) m.add(pileMesh(x, z).material('timber').part('piles'));
  const W = rows[1] - rows[0], span = bents[bents.length - 1] - bents[0], zc = (bents[0] + span / 2);
  // caps: a pair of beams clamping each bent's piles
  for (const z of bents) for (const s of [-1, 1]) m.add(kit.beam(W + 1.2, 0.3, 0.12, { grain: [1, 0, 0], rand: rnd }).move(rows[0] + W / 2, Y - 0.47, z + s * (R + 0.06)).material('timber').part('caps'));
  // stringers along the pier over the caps
  for (let x = rows[0] - 0.3; x <= rows[1] + 0.31; x += (W + 0.6) / 4) m.add(kit.beam(0.1, 0.25, span + 3.2, { grain: [0, 0, 1], rand: rnd }).move(x, Y - 0.2, zc).material('timber').part('stringers'));
  // deck planks across, 0.2 m wide with 15 mm gaps, a little uneven
  for (let z = bents[0] - 1.6; z < bents[bents.length - 1] + 1.6; z += 0.215) m.add(kit.beam(W + 1.3, 0.06, 0.2, { grain: [1, 0, 0], rand: rnd, r: 0.006 }).move(rows[0] + W / 2 + (rnd() - 0.5) * 0.04, Y - 0.04 + (rnd() - 0.5) * 0.008, z + 0.1).material('deck').part('deck'));
  // kerbs and the rail
  for (const x of [rows[0] - 0.62, rows[1] + 0.62]) {
    m.add(kit.beam(0.14, 0.14, span + 3.2, { grain: [0, 0, 1], rand: rnd }).move(x, Y + 0.07, zc).material('timber').part('rail'));
    for (let z = bents[0] - 1.5; z <= bents[bents.length - 1] + 1.5; z += 2) m.add(kit.beam(0.12, 1.05, 0.12, { grain: [0, 1, 0], rand: rnd }).move(x, Y + 0.6, z).material('timber').part('rail'));
    for (const h of [0.62, 1.1]) m.add(kit.beam(0.08, 0.1, span + 3.0, { grain: [0, 0, 1], rand: rnd }).move(x, Y + h, zc).material('timber').part('rail'));
  }
  // cross-bracing in each bent, above the box's top (1.7 m), so the liquid sees only the pile
  for (const z of bents) {
    const a = [rows[0] + R, 1.95, z + R + 0.05], b = [rows[1] - R, Y - 0.65, z + R + 0.05], c = [rows[0] + R, Y - 0.65, z - R - 0.05], d = [rows[1] - R, 1.95, z - R - 0.05];
    for (const [p, q] of [[a, b], [d, c]]) {
      const len = V.len(V.sub(q, p)), ang = Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI, mid = V.lerp(p, q, 0.5);
      m.add(kit.beam(len, 0.2, 0.08, { grain: [1, 0, 0], rand: rnd }).rot('z', ang).move(mid[0], mid[1], mid[2]).material('timber').part('bracing'));
    }
  }
  return m;
};

// an empty input (the liquid op's inputs it skips): one per graph, shared by every scene built into it
export const nothing = (g: any) => g.once('nothing', () => g.points('nothing', { positions: [] }));
