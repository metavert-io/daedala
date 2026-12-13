// Rigid bodies (Rapier) in the liquid, both ways: each frame the bodies' places and velocities go to the liquid (solids moving
// in its grid), and the push the water gives them comes back as forces and torques (readBodyForces), applied for the frame.
//
// The water's push arrives a frame late (the body and the water are solved in turn), which makes light bodies overshoot: a
// body must also move the water round it (its added mass), and a late push cannot hold it back. So each body carries some of
// that added mass in Rapier as well (addedMass x the water its shape displaces, in mass and in inertia), with the weight of
// that extra mass taken off again: where it comes to rest is unchanged, and the exchange stays steady.
//
// coupleBodies(liquid, bodies: [{ body (Rapier RigidBody), halfExtents: [x, y, z], radius (rounding, or a sphere's) }],
//   { addedMass: 0.5, gravity: 9.81, density (the liquid's), smooth (1: the push as read; less: smoothed over reads) })
// -> { sync() (before liquid.step), async apply() (after it: reads the forces and adds them), forces (the last) }
export function coupleBodies(liquid, list, o = {}) {
  const k = o.addedMass ?? 0.5, g = o.gravity ?? 9.81, rho = o.density ?? liquid.density ?? 1000;
  const extra = list.map(b => {
    const h = b.halfExtents ?? [0, 0, 0], r = b.radius ?? 0;
    // the shape's volume (a rounded box) and the inertia of that extra mass as a solid of the same shape
    const V = 8 * h[0] * h[1] * h[2] + 4 * r * (h[0] * h[1] + h[1] * h[2] + h[0] * h[2]) + 2 * Math.PI * r * r * (h[0] + h[1] + h[2]) + (4 / 3) * Math.PI * r ** 3;
    const ma = k * rho * V, e = h.map(v => 2 * (v + r));
    const I = [(e[1] ** 2 + e[2] ** 2) * ma / 12, (e[0] ** 2 + e[2] ** 2) * ma / 12, (e[0] ** 2 + e[1] ** 2) * ma / 12];
    if (ma > 0) b.body.setAdditionalMassProperties(ma, { x: 0, y: 0, z: 0 }, { x: I[0], y: I[1], z: I[2] }, { x: 0, y: 0, z: 0, w: 1 }, true);
    return ma;
  });
  let forces = [];
  return {
    addedMass: extra,
    get forces() { return forces; },
    sync() {
      liquid.setBodies(list.map(b => {
        const t = b.body.translation(), q = b.body.rotation(), v = b.body.linvel(), w = b.body.angvel();
        return { position: [t.x, t.y, t.z], quaternion: [q.x, q.y, q.z, q.w], halfExtents: b.halfExtents ?? [0, 0, 0], radius: b.radius ?? 0, velocity: [v.x, v.y, v.z], angular: [w.x, w.y, w.z] };
      }));
    },
    async apply() {
      const fresh = await liquid.readBodyForces();
      // (o.smooth: each read moves the applied push that share of the way to the new one: when the push arrives frames late
      // in a page that does not wait for it, smoothing keeps the late push from setting light bodies bobbing)
      const k = o.smooth ?? 1;
      forces = fresh.map((f, q) => (k >= 1 || !forces[q] ? f : { force: f.force.map((v, c) => forces[q].force[c] + k * (v - forces[q].force[c])), torque: f.torque.map((v, c) => forces[q].torque[c] + k * (v - forces[q].torque[c])) }));
      list.forEach((b, q) => {
        const f = forces[q]; if (!f) return;
        b.body.resetForces(true); b.body.resetTorques(true);
        b.body.addForce({ x: f.force[0], y: f.force[1] + extra[q] * g, z: f.force[2] }, true);   // (the added mass weighs nothing)
        b.body.addTorque({ x: f.torque[0], y: f.torque[1], z: f.torque[2] }, true);
      });
      return forces;
    },
  };
}
