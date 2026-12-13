// Flocks and schools on the GPU: tens of thousands of fish, birds or anything else that steers (Reynolds 1987). Each agent
// keeps apart from its neighbours (any kind), matches the heading of and closes on its own kind; is drawn toward its
// species' goal and, if it has one, round its vortex (a school milling in a tornado); flees predators; keeps off solid shapes
// by a signed-distance function (looking ahead along its path) and under a ceiling and over a floor; is carried by the
// water's or the air's current; and keeps its speed between a species' least and most, settling toward a cruising speed.
// Neighbours come from a spatial hash sorted every step (every neighbour is seen, however crowded). Each agent also keeps a swimming phase (its tail beat or wing beat, faster as it speeds up) and how fast it
// is turning, for drawing. Written in three.js TSL: headless in Daedala's boids op, live in a page.
//
// createBoids(renderer, { count, species: [{ ...see SPECIES }], species of each agent (Int32Array or Float32Array, or by
// species order with each species' count), positions (Float32Array x, y, z), velocities, sdf: { distance(p), normal(p) } (TSL,
// e.g. createSdf(...).tsl), flow: (p, t) => TSL vec3 (the current), predators (slots, default 8), cell (m, the hash's cell),
// buckets (hash cells, a power of two), maxNeighbours (most read per cell), seed })
// -> { step(dt), setSpecies(k, params), setPredator(k, [x, y, z], radius, [vx, vy, vz]), buffers: { pos, vel, aux }, U, count, readback(),
//      near([{ start, end, max, radius }]): lists of the agents near a point, for levels of detail -> { lists, ids, flags, update(p) },
//      view([{ start, end, far, margin, indexCount }], { skip }): lists of the agents a camera sees, with indirect draw
//      arguments, so a page draws only those -> { lists (each with set({ far, margin, indexCount })), ids, args, update(camera),
//      counts() } }
// buffers: pos (x, y, z, species), vel (x, y, z, phase in radians), aux (turn rate rad/s about y, speed, panic 0..1, own
// kind seen)
import { Fn, If, Loop, float, int, uint, vec3, vec4, instancedArray, instanceIndex, uniform, uniformArray, hash, floor, clamp, max, min, mix, normalize, length, dot, cross, select, smoothstep, atomicAdd, atomicLoad, atomicStore, mx_noise_vec3, storage } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { SPECIES } from './boids-species.js';

export { SPECIES };
const STRIDE = 12;
function packSpecies(p) {
  const s = { ...SPECIES, ...p }, ax = s.vortexAxis, al = Math.hypot(...ax) || 1;
  // (an agent is away from the mill while a slow sine of its own is above this: the share of the time that it is, loose)
  const looseAt = s.vortexLoose > 0 ? (Math.cos(Math.PI * Math.min(s.vortexLoose, 1)) + 1) / 2 : 2;
  return [
    s.maxSpeed, s.minSpeed, s.maxForce, s.radius,
    s.separation, s.separate, s.align, s.cohere,
    ...s.goal, s.goalWeight,
    s.goalRadius, s.cruise, s.speedRate, s.wander,
    ...s.vortex, s.vortexWeight,
    ax[0] / al, ax[1] / al, ax[2] / al, s.vortexRadius,
    s.vortexSpeed, s.vortexHeight, s.fleeRadius, s.flee,
    s.avoid, s.avoidWeight, s.lookahead, s.drift,
    s.ceiling, s.floor, s.beat, s.idleBeat,
    s.separateOthers, s.alignZone, Math.cos(Math.PI * Math.min(Math.max(s.fov, 0), 360) / 360), s.goalRamp,
    ...s.vortexLean, s.vortexTaper,
    s.vortexFill, looseAt, s.vortexSpread, 0,
  ];
}

export function createBoids(renderer, o) {
  const species = o.species ?? [{}], S = species.length;
  const N = o.count ?? species.reduce((t, s) => t + (s.count ?? 0), 0);
  if (!(N > 0)) throw new Error('createBoids: no agents (give count, or a count per species)');
  // who is what: given, or by species order and counts
  const kind = new Float32Array(N);
  if (o.speciesOf) for (let i = 0; i < N; i++) kind[i] = o.speciesOf[i];
  else { let i = 0; species.forEach((s, k) => { for (let c = 0; c < (s.count ?? (S === 1 ? N : 0)) && i < N; c++) kind[i++] = k; }); }
  const P0 = new Float32Array(N * 4), V0 = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    for (let c = 0; c < 3; c++) { P0[i * 4 + c] = o.positions ? o.positions[i * 3 + c] : 0; V0[i * 4 + c] = o.velocities ? o.velocities[i * 3 + c] : 0; }
    P0[i * 4 + 3] = kind[i];
    V0[i * 4 + 3] = ((i * 2.399963) % (2 * Math.PI));   // phases spread (golden angle)
    if (!o.velocities) { const a = i * 2.399963, sp = species[kind[i]]?.cruise ?? SPECIES.cruise; V0[i * 4] = Math.cos(a) * sp; V0[i * 4 + 2] = Math.sin(a) * sp; }
  }
  const pos = instancedArray(P0, 'vec4'), vel = instancedArray(V0, 'vec4'), nvel = instancedArray(N, 'vec4'), aux = instancedArray(N, 'vec4');
  const params = uniformArray(Array.from({ length: S * STRIDE }, () => new THREE.Vector4()), 'vec4');
  const setSpecies = (k, p) => { const v = packSpecies({ ...(species[k] = { ...species[k], ...p }) }); for (let j = 0; j < STRIDE; j++) params.array[k * STRIDE + j].set(v[j * 4], v[j * 4 + 1], v[j * 4 + 2], v[j * 4 + 3]); };
  species.forEach((p, k) => setSpecies(k, p));
  const NP = o.predators ?? 8;
  const preds = uniformArray(Array.from({ length: Math.max(1, NP) }, () => new THREE.Vector4(0, -1e9, 0, 0)), 'vec4');
  const predVel = uniformArray(Array.from({ length: Math.max(1, NP) }, () => new THREE.Vector4()), 'vec4');
  const U = { dt: uniform(1 / 60), time: uniform(0), seed: uniform(o.seed ?? 0) };
  // neighbours by a spatial hash, sorted every step (a counting sort: count agents per bucket, a prefix sum of the counts, each
  // agent written to its bucket's run), so every agent sees every neighbour, however crowded. Cells are as large as the
  // widest neighbourhood.
  const cs = o.cell ?? Math.max(...species.map(s => s.radius ?? SPECIES.radius)), H = o.buckets ?? Math.max(16384, 1 << Math.ceil(Math.log2(N * 2)));
  if (H & (H - 1)) throw new Error('createBoids: buckets must be a power of two');
  const BLOCK = 256, NB = Math.ceil(H / BLOCK), MAXN = o.maxNeighbours ?? 1024;
  const counts = instancedArray(H, 'uint').toAtomic(), starts = instancedArray(H, 'uint'), blockSums = instancedArray(NB, 'uint');
  const bucketOf = instancedArray(N, 'uint'), rankOf = instancedArray(N, 'uint'), sorted = instancedArray(N, 'uint');
  const cellOf = p => floor(p.div(cs));
  const hashCell = c => { const u = uint(int(c.x).add(1 << 20)), v = uint(int(c.y).add(1 << 20)), w = uint(int(c.z).add(1 << 20)); const x = u.mul(uint(0x8da6b343)).bitXor(v.mul(uint(0xd8163841))).bitXor(w.mul(uint(0xcb1ab31f))).toVar();
    x.assign(x.bitXor(x.shiftRight(uint(16))).mul(uint(0x7feb352d))); x.assign(x.bitXor(x.shiftRight(uint(15)))); return x.bitAnd(uint(H - 1)); };
  const prm = (k, j) => params.element(int(k).mul(STRIDE).add(j));
  const sdf = o.sdf ?? null, flow = o.flow ?? null;
  // (an atomic load goes through a variable: used in place it mistypes)
  const load = ptr => { const n = uint(0).toVar(); n.assign(atomicLoad(ptr)); return n; };

  const clear = Fn(() => { atomicStore(counts.element(instanceIndex), uint(0)); })().compute(H);
  const count = Fn(() => {
    const h = hashCell(cellOf(pos.element(instanceIndex).xyz));
    bucketOf.element(instanceIndex).assign(h);
    rankOf.element(instanceIndex).assign(atomicAdd(counts.element(h), uint(1)));
  })().compute(N);
  // the prefix sum, in three small passes: each block's total, the blocks' running totals, each bucket's start
  const blockTotals = Fn(() => {
    const b0 = uint(instanceIndex).mul(uint(BLOCK)), sum = uint(0).toVar();
    Loop({ start: 0, end: BLOCK, type: 'uint', condition: '<', name: 'q' }, ({ q }) => { If(b0.add(q).lessThan(uint(H)), () => { sum.addAssign(load(counts.element(b0.add(q)))); }); });
    blockSums.element(instanceIndex).assign(sum);
  })().compute(NB);
  const blockRunning = Fn(() => {
    const sum = uint(0).toVar();
    Loop({ start: 0, end: NB, type: 'uint', condition: '<', name: 'q' }, ({ q }) => { const t = blockSums.element(q).toVar(); blockSums.element(q).assign(sum); sum.addAssign(t); });
  })().compute(1);
  const bucketStarts = Fn(() => {
    const b0 = uint(instanceIndex).mul(uint(BLOCK)), sum = blockSums.element(instanceIndex).toVar();
    Loop({ start: 0, end: BLOCK, type: 'uint', condition: '<', name: 'q' }, ({ q }) => { If(b0.add(q).lessThan(uint(H)), () => { starts.element(b0.add(q)).assign(sum); sum.addAssign(load(counts.element(b0.add(q)))); }); });
  })().compute(NB);
  const scatter = Fn(() => { sorted.element(starts.element(bucketOf.element(instanceIndex)).add(rankOf.element(instanceIndex))).assign(uint(instanceIndex)); })().compute(N);

  const steer = Fn(() => {
    const me = int(instanceIndex), P = pos.element(me), V = vel.element(me), p = P.xyz.toVar(), v = V.xyz.toVar(), k = int(P.w);
    const A = prm(k, 0), B = prm(k, 1), G = prm(k, 2), Q = prm(k, 3), VX = prm(k, 4), VA = prm(k, 5), VS = prm(k, 6), AV = prm(k, 7), LM = prm(k, 8), XO = prm(k, 9), VT = prm(k, 10), VU = prm(k, 11);
    const maxSpeed = A.x, minSpeed = A.y, maxForce = A.z, radius = A.w, sepD = B.x;
    // neighbours: the 27 cells round this one. In zones (after Couzin et al. 2002): too close, any kind, it moves apart; past
    // that it closes on its own kind out to its radius, and nearer than the alignment zone takes their heading. It does not
    // see straight behind.
    const sep = vec3(0).toVar(), ali = vec3(0).toVar(), coh = vec3(0).toVar(), nAli = float(0).toVar(), nCoh = float(0).toVar();
    const c0 = cellOf(p), heading = v.div(max(length(v), 1e-5)), alignZone = mix(sepD, radius, XO.y), blindCos = XO.z;
    Loop({ start: -1, end: 2, type: 'int', condition: '<', name: 'dz' }, ({ dz }) => {
      Loop({ start: -1, end: 2, type: 'int', condition: '<', name: 'dy' }, ({ dy }) => {
        Loop({ start: -1, end: 2, type: 'int', condition: '<', name: 'dx' }, ({ dx }) => {
          const cell = c0.add(vec3(float(dx), float(dy), float(dz))), h = hashCell(cell), first = starts.element(h).toVar(), n = min(load(counts.element(h)), uint(MAXN));
          Loop({ start: 0, end: n, type: 'uint', condition: '<', name: 's' }, ({ s }) => {
            const j = int(sorted.element(first.add(s))), Pj = pos.element(j);
            // (only agents really in this cell: another cell hashed to the same bucket is not a neighbour twice)
            const cj = cellOf(Pj.xyz);
            If(j.notEqual(me).and(cj.x.equal(cell.x)).and(cj.y.equal(cell.y)).and(cj.z.equal(cell.z)), () => {
              const d = p.sub(Pj.xyz), dist = length(d);
              If(dist.lessThan(radius).and(dist.greaterThan(1e-5)), () => {
                const same = int(Pj.w).equal(k), seen = dot(d.negate().div(dist), heading).greaterThan(blindCos);
                If(dist.lessThan(sepD), () => { const t = float(1).sub(dist.div(sepD)); sep.addAssign(d.div(dist).mul(t.mul(t).add(t)).mul(select(same, B.y, XO.x))); })
                  .ElseIf(same.and(seen), () => {
                    If(dist.lessThan(alignZone), () => { ali.addAssign(vel.element(j).xyz); nAli.addAssign(1); });
                    coh.addAssign(Pj.xyz); nCoh.addAssign(1);
                  });
              });
            });
          });
        });
      });
    });
    const nOwn = nAli.add(nCoh);
    const acc = vec3(0).toVar();
    const toward = want => want.sub(v);   // the steering that would turn v into want
    // heading: turned toward the neighbours' mean heading (speed kept), less when they disagree
    If(nAli.greaterThan(0), () => { const av = ali.div(nAli), al = length(av), agree = clamp(al.div(max(Q.y, 1e-3)), 0, 1); acc.addAssign(av.div(max(al, 1e-5)).mul(length(v)).sub(v).mul(B.z).mul(agree.sqrt())); });
    // toward the others: a pull growing with how far off their centre is (none when in the middle of them)
    If(nCoh.greaterThan(0), () => { const to = coh.div(nCoh).sub(p); acc.addAssign(to.div(max(radius, 1e-3)).mul(maxForce).mul(B.w).mul(2)); });
    // the goal, once further than its radius (its pull growing over goalRamp beyond it)
    const gd = G.xyz.sub(p), gl = length(gd);
    acc.addAssign(toward(gd.div(max(gl, 1e-4)).mul(maxSpeed)).mul(G.w).mul(smoothstep(Q.x, Q.x.add(max(XO.w, 1e-3)), gl)));
    // the vortex: round the axis at its radius and speed, drawn to its ring and within its height. A column: its centre bent
    // off the axis toward the top by the lean, its radius growing toward the top by the taper; each agent on a ring of its
    // own (the fill makes the shell ragged), at a level of its own (the spread), and now and then away from it (loose)
    If(VX.w.greaterThan(0), () => {
      const ax = VA.xyz, H = max(VS.y, 1e-3), along0 = dot(p.sub(VX.xyz), ax), h01 = clamp(along0.add(H).div(H.mul(2)), 0, 1);
      const lean = VT.xyz.sub(ax.mul(dot(VT.xyz, ax))), centre = VX.xyz.add(lean.mul(h01.mul(h01)));
      const r = p.sub(centre), along = dot(r, ax), rp = r.sub(ax.mul(along)), rl = max(length(rp), 1e-3), radial = rp.div(rl);
      const own = hash(float(me).mul(0.6180339).add(17.3)), level = hash(float(me).mul(0.7548777).add(3.1)).mul(2).sub(1).mul(H).mul(0.92);
      const R = VA.w.mul(float(1).add(VT.w.mul(h01))).mul(float(1).add(VU.x.mul(own.sub(0.5))));
      const tc = cross(ax, radial), tang = tc.div(max(length(tc), 1e-4)), ring = R.sub(rl), over = max(along.abs().sub(H), 0).mul(along.sign().negate());
      const want = tang.mul(VS.x).add(radial.mul(ring.mul(0.6))).add(ax.mul(over.mul(0.5).add(level.sub(along0).mul(VU.z))));
      const swing = hash(float(me).mul(0.31).add(5.7)), s01 = float(0.5).add(float(0.5).mul(U.time.mul(swing.mul(0.06).add(0.04)).add(own.mul(6.2832)).sin()));
      const held = float(1).sub(smoothstep(VU.y.sub(0.03), VU.y.add(0.03), s01));
      acc.addAssign(toward(want).mul(VX.w).mul(held));
    });
    // predators: away, the nearer the harder, and in a burst of speed; out of a moving predator's path sideways rather than
    // ahead of it (the fountain effect: a school splits round a predator and closes behind it)
    const panic = float(0).toVar();
    Loop(NP, ({ i }) => {
      const pr = preds.element(i), pv = predVel.element(i).xyz, d = p.sub(pr.xyz), dl = length(d), R = max(pr.w, VS.z);
      If(pr.w.greaterThan(0).and(dl.lessThan(R)), () => {
        const t = float(1).sub(dl.div(R)), w = t.mul(t), ps = length(pv), pd = pv.div(max(ps, 1e-4));
        const side = d.sub(pd.mul(dot(d, pd))), sl = length(side), away = d.div(max(dl, 1e-3));
        const sideways = side.div(max(sl, 1e-4)).mul(2).add(away), dir = select(ps.greaterThan(0.2).and(sl.greaterThan(1e-3)), normalize(sideways), away);
        acc.addAssign(toward(dir.mul(maxSpeed.mul(1.6))).mul(VS.w.mul(w).mul(2)));
        panic.assign(max(panic, t));
      });
    });
    // solids: look ahead along the path; closer than the margin (now or there), steer out along the surface's normal and
    // cancel the part of the velocity heading in
    if (sdf) {
      const ahead = p.add(v.mul(AV.z)), dA = sdf.distance(ahead), dN = sdf.distance(p), d = min(dA, dN);
      If(d.lessThan(AV.x), () => {
        const nrm = sdf.normal(select(dA.lessThan(dN), ahead, p)), t = float(1).sub(d.div(AV.x)).clamp(0, 2);
        const into = min(dot(v, nrm), 0);
        acc.addAssign(nrm.mul(maxForce.mul(t).mul(AV.y)).sub(nrm.mul(into).mul(t).mul(4)));
      });
    }
    // ceiling and floor
    acc.y.subAssign(smoothstep(LM.x.sub(AV.x), LM.x, p.y).mul(maxForce).mul(2));
    acc.y.addAssign(smoothstep(LM.y.add(AV.x), LM.y, p.y).mul(maxForce).mul(2));
    // wander: a slow noise field, different per agent
    const wn = mx_noise_vec3(p.mul(0.15).add(vec3(float(me).mul(0.37), U.time.mul(0.25), float(me).mul(0.11).add(U.seed))));
    acc.addAssign(wn.mul(Q.w));
    // speed toward cruise
    const sp = length(v);
    acc.addAssign(v.div(max(sp, 1e-4)).mul(Q.y.sub(sp)).mul(Q.z));
    // the most it can do, more in a panic
    const am = length(acc), lim = maxForce.mul(panic.mul(1.5).add(1));
    acc.assign(select(am.greaterThan(lim), acc.mul(lim.div(am)), acc));
    // keeping apart comes first: outside the limit the rest shares, with its own (twice it)
    const sa = sep.mul(maxForce).mul(2), sl = length(sa);
    acc.addAssign(select(sl.greaterThan(maxForce.mul(2)), sa.mul(maxForce.mul(2).div(sl)), sa));
    const nv = v.add(acc.mul(U.dt)).toVar(), ns = length(nv), top = maxSpeed.mul(panic.mul(0.6).add(1));
    nv.assign(nv.div(max(ns, 1e-5)).mul(clamp(ns, minSpeed, top)));
    If(ns.lessThan(1e-5), () => { nv.assign(vec3(minSpeed, 0, 0)); });
    // how fast it turns about the vertical, smoothed (for banking and the body's bend); the panic
    const yaw = cross(v, nv).y.div(max(dot(v, v), 1e-4)).div(U.dt), a0 = aux.element(me);
    aux.element(me).assign(vec4(mix(a0.x, yaw, 0.15), length(nv), max(panic, a0.z.mul(0.97)), nCoh));
    nvel.element(me).assign(vec4(nv, V.w));
  })().compute(N);

  const integrate = Fn(() => {
    const me = int(instanceIndex), P = pos.element(me), k = int(P.w), nv = nvel.element(me), AV = prm(k, 7), LM = prm(k, 8);
    const p = P.xyz.toVar(), v = nv.xyz;
    const drift = flow ? flow(p, U.time).mul(AV.w) : vec3(0);
    p.addAssign(v.add(drift).mul(U.dt));
    // never inside: pushed back out to the surface (a hand's breadth off it)
    if (sdf) { const d = sdf.distance(p); If(d.lessThan(0.05), () => { p.addAssign(sdf.normal(p).mul(float(0.05).sub(d))); }); }
    // the beat: faster as it swims faster
    const phase = nv.w.add(U.dt.mul(length(v).mul(LM.z).add(LM.w)).mul(6.283185)).mod(6.283185 * 64);
    pos.element(me).assign(vec4(p, P.w));
    vel.element(me).assign(vec4(v, phase));
  })().compute(N);

  // near lists, for levels of detail: for each range of agents, the indices of up to max of them within radius of a point
  // (the camera), each frame, and a flag per agent (1 if it is in a list). A page draws a range twice: its finer body for the
  // listed ones (instance i is agent ids[offset + i], or -1: none) and its plain body for the rest (skipping the flagged).
  const near = (groups) => {
    const G = groups.length, offsets = []; let total = 0;
    for (const g of groups) { offsets.push(total); total += g.max; }
    const counters = instancedArray(G, 'uint').toAtomic(), ids = instancedArray(Math.max(1, total), 'int'), flags = instancedArray(N, 'uint');
    const at = uniform(new THREE.Vector3()), radii = uniformArray(groups.map(g => g.radius), 'float'), off = uniformArray(offsets.map(v => v), 'uint'), cap = uniformArray(groups.map(g => g.max), 'uint');
    // (which range each agent is in: G is small, so a short scan)
    const starts = uniformArray(groups.map(g => g.start), 'uint'), ends = uniformArray(groups.map(g => g.end), 'uint');
    const reset = Fn(() => { atomicStore(counters.element(instanceIndex), uint(0)); })().compute(G);
    const gather = Fn(() => {
      const me = uint(instanceIndex), grp = int(-1).toVar();
      Loop({ start: 0, end: G, type: 'int', condition: '<', name: 'q' }, ({ q }) => { If(me.greaterThanEqual(starts.element(q)).and(me.lessThan(ends.element(q))), () => { grp.assign(q); }); });
      flags.element(me).assign(uint(0));
      If(grp.greaterThanEqual(0), () => {
        If(length(pos.element(me).xyz.sub(at)).lessThan(radii.element(grp)), () => {
          const slot = atomicAdd(counters.element(grp), uint(1)).toVar();
          If(slot.lessThan(cap.element(grp)), () => { ids.element(off.element(grp).add(slot)).assign(int(me)); flags.element(me).assign(uint(1)); });
        });
      });
    })().compute(N);
    // (slots past a list's count hold no agent)
    const lists = groups.map((g, k) => ({ ...g, offset: offsets[k], ids }));
    const groupOfSlot = j => { const gk = int(0).toVar(); Loop({ start: 1, end: G, type: 'int', condition: '<', name: 'q' }, ({ q }) => { If(j.greaterThanEqual(off.element(q)), () => { gk.assign(q); }); }); return gk; };
    const finish = Fn(() => {
      const j = uint(instanceIndex), gk = groupOfSlot(j), n = load(counters.element(gk));
      If(j.sub(off.element(gk)).greaterThanEqual(n), () => { ids.element(j).assign(int(-1)); });
    })().compute(Math.max(1, total));
    return {
      lists, ids, flags, total,
      update(p) { at.value.set(p[0] ?? p.x, p[1] ?? p.y, p[2] ?? p.z); renderer.compute([reset, gather, finish]); },
      async readback() { return { ids: new Int32Array(await renderer.getArrayBufferAsync(ids.value)).slice(0, total), flags: new Uint32Array(await renderer.getArrayBufferAsync(flags.value)).slice(0, N) }; },
    };
  };

  // view lists, to draw only what a camera sees: for each range of agents, the indices of those inside its view (the frustum
  // widened by the range's margin, about its agents' size) and nearer than its far distance, leaving out those a near list
  // flagged (skip: its flags), made each frame; and per range the arguments of an indexed indirect draw (index count, then
  // the list's length as the instance count). A page draws a range's body with geometry.setIndirect(args, list.argOffset)
  // and instance i as agent ids[list.offset + i]: the vertices of fish out of sight or lost in the water are never run.
  const view = (groups, { skip = null } = {}) => {
    const G = groups.length, offsets = []; let total = 0;
    for (const g of groups) { offsets.push(total); total += g.end - g.start; }
    const ids = instancedArray(Math.max(1, total), 'int');
    const init = new Uint32Array(G * 5); groups.forEach((g, k) => { init[k * 5] = g.indexCount ?? 0; });
    const args = new THREE.IndirectStorageBufferAttribute(init, 5), argsA = storage(args, 'uint', G * 5).toAtomic();
    const planes = uniformArray(Array.from({ length: 6 }, () => new THREE.Vector4()), 'vec4'), eye = uniform(new THREE.Vector3());
    const far = uniformArray(groups.map(g => g.far ?? 1e9), 'float'), margin = uniformArray(groups.map(g => g.margin ?? 0), 'float');
    const off = uniformArray(offsets, 'uint'), starts = uniformArray(groups.map(g => g.start), 'uint'), ends = uniformArray(groups.map(g => g.end), 'uint');
    const reset = Fn(() => { atomicStore(argsA.element(uint(instanceIndex).mul(5).add(1)), uint(0)); })().compute(G);
    const gather = Fn(() => {
      const me = uint(instanceIndex), grp = int(-1).toVar();
      Loop({ start: 0, end: G, type: 'int', condition: '<', name: 'q' }, ({ q }) => { If(me.greaterThanEqual(starts.element(q)).and(me.lessThan(ends.element(q))), () => { grp.assign(q); }); });
      If(grp.greaterThanEqual(0), () => {
        const p = pos.element(me).xyz, m = margin.element(grp), seen = float(1).toVar();
        for (let k = 0; k < 6; k++) { const pl = planes.element(k); seen.assign(seen.mul(select(dot(pl.xyz, p).add(pl.w).greaterThan(m.negate()), float(1), float(0)))); }
        const ok = seen.greaterThan(0.5).and(length(p.sub(eye)).lessThan(far.element(grp)));
        If(skip ? ok.and(skip.element(me).equal(uint(0))) : ok, () => {
          const slot = atomicAdd(argsA.element(uint(grp).mul(5).add(1)), uint(1));
          ids.element(off.element(grp).add(slot)).assign(int(me));
        });
      });
    })().compute(N);
    // (a range's far distance, margin and index count can be given later, once the page has made its body: set({ ... }))
    const lists = groups.map((g, k) => ({ ...g, offset: offsets[k], argOffset: k * 5 * 4, ids,
      set({ far: f, margin: mg, indexCount } = {}) { if (f !== undefined) far.array[k] = f; if (mg !== undefined) margin.array[k] = mg; if (indexCount !== undefined) { args.array[k * 5] = indexCount; args.needsUpdate = true; } } }));
    const F = new THREE.Frustum(), PV = new THREE.Matrix4();
    return {
      lists, ids, args, total,
      // the lists for this camera (after the agents have moved this frame)
      update(camera) {
        camera.updateMatrixWorld(); PV.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); F.setFromProjectionMatrix(PV);
        F.planes.forEach((pl, k) => planes.array[k].set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant)); eye.value.copy(camera.position);
        renderer.compute([reset, gather]);
      },
      // how many of each range are listed (a readback: for checking and measuring, not every frame)
      async counts() { const a = new Uint32Array(await renderer.getArrayBufferAsync(args)); return groups.map((g, k) => a[k * 5 + 1]); },
      async readback() { return new Int32Array(await renderer.getArrayBufferAsync(ids.value)).slice(0, total); },
    };
  };

  let t = 0;
  return {
    count: N, species, U, buffers: { pos, vel, aux }, params, predatorSlots: NP, cell: cs, buckets: H,
    setSpecies, near, view,
    // a predator in slot k: where it is, the distance it scares from, and how it is moving (for the sideways escape)
    setPredator(k, at, radius = 6, velocity = [0, 0, 0]) { if (k < 0 || k >= NP) throw new Error(`predator slot ${k} of ${NP}`); preds.array[k].set(at[0], at[1], at[2], radius); predVel.array[k].set(velocity[0], velocity[1], velocity[2], 0); },
    clearPredator(k) { preds.array[k].set(0, -1e9, 0, 0); predVel.array[k].set(0, 0, 0, 0); },
    step(dt) { U.dt.value = dt; renderer.compute([clear, count, blockTotals, blockRunning, bucketStarts, scatter, steer, integrate]); t += dt; U.time.value = t; },
    get time() { return t; },
    async readback() {
      const [p, v, a] = await Promise.all([pos, vel, aux].map(async b => new Float32Array(await renderer.getArrayBufferAsync(b.value))));
      return { pos: p.slice(0, N * 4), vel: v.slice(0, N * 4), aux: a.slice(0, N * 4) };
    },
  };
}
