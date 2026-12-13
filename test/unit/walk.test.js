// The walker (daedala/walk) against real triangles: it climbs stairs no higher than its step, stops at a ledge that is higher,
// slides along a wall it walks into at an angle, never ends a frame inside anything solid over a long random walk, and hands
// the camera over to a tour and back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCollider, SOLID, STEP, RAY } from '../../src/collide/index.js';
import { createWalker } from '../../src/walk/index.js';

const rng = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
function boxTris(x0, y0, z0, x1, y1, z1) {
  const p = (x, y, z) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0];
  return [...quad(p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0)), ...quad(p(0, 0, 1), p(0, 1, 1), p(1, 1, 1), p(1, 0, 1)), ...quad(p(0, 0, 0), p(0, 1, 0), p(0, 1, 1), p(0, 0, 1)),
    ...quad(p(1, 0, 0), p(1, 0, 1), p(1, 1, 1), p(1, 1, 0)), ...quad(p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1)), ...quad(p(0, 0, 0), p(0, 0, 1), p(1, 0, 1), p(1, 0, 0))];
}
// a yard: three stairs up to the east (15 cm each), a ledge 50 cm high to the west, a wall to the north, a post, a hedge of
// boxes to the south with gaps narrower than a body, and a low twig (rays only) across the way
function yard() {
  const c = createCollider();
  for (let s = 0; s < 3; s++) c.add('stair', boxTris(2 + 0.5 * s, -0.1, -1.5, 6, 0.15 * (s + 1), 1.5), null, { flags: SOLID | STEP | RAY });
  c.add('ledge', boxTris(-6, -0.1, -1.5, -2.5, 0.5, 1.5), null, { flags: SOLID | STEP | RAY });
  c.add('wall', boxTris(-8, -0.1, -4.2, 8, 2.5, -4), null, { flags: SOLID | RAY });
  c.add('post', boxTris(0.9, -0.1, -2.1, 1.1, 1.5, -1.9), null, { flags: SOLID | RAY });
  for (let k = 0; k < 6; k++) c.add('hedge', boxTris(-5 + 1.7 * k, -0.1, 3, -5 + 1.7 * k + 1.4, 1.2, 3.6), null, { flags: SOLID | RAY });
  c.add('twig', boxTris(-1, 0.9, 1.0, 1, 0.92, 1.02), null, { flags: RAY });
  c.buildNow();
  return c;
}
const vec = (x = 0, y = 0, z = 0) => ({ x, y, z, clone() { return vec(this.x, this.y, this.z); } });
const camera = () => ({ position: vec(), fov: 46, look: null, lookAt(x, y, z) { this.look = [x, y, z]; } });
const make = (collider, extra = {}) => createWalker(camera(), null, { collider, floorAt: () => 0, canStand: (x, z) => Math.abs(x) < 7.5 && Math.abs(z) < 7.5, ...extra });
const DT = 1 / 60;
// walk with this input for `seconds`; after every frame the body must not be inside anything (the walker's own test: 12 mm)
function walkFor(w, seconds, input, worst = { depth: 0 }) {
  w.drive(input);
  for (let t = 0; t < seconds; t += DT) {
    w.update(DT);
    const d = w.depthAt(w.position.x, w.position.z);
    if (d > worst.depth) Object.assign(worst, { depth: d, at: [w.position.x, w.position.z] });
  }
  w.drive({});
  return worst;
}

test('climbs stairs of 15 cm, stops at a 50 cm ledge, stands on top of what it climbed', () => {
  const c = yard(), w = make(c);
  w.set({ x: 0, y: 1.55, z: 0 }, { x: 5, y: 1.55, z: 0 });                // facing east, up the stairs
  const worst = walkFor(w, 4, { forward: 1 });
  assert.ok(w.position.x > 4.5 && w.position.x < 6, `walked up onto the top stair: x ${w.position.x.toFixed(2)}`);
  assert.equal(w.underfoot, 'stair');
  assert.ok(Math.abs(w.groundAt(w.position.x, w.position.z, 0.3) - 0.45) < 1e-6, 'from the middle stair, the top one is a step up');
  assert.ok(Math.abs(w.groundAt(w.position.x, w.position.z) - 0.30) < 1e-6, 'asked from the floor: only what is a step above the floor (here inside the top stair, the middle one)');
  walkFor(w, 1.5, {});
  assert.ok(Math.abs(w.position.y - 2.0) < 0.02, `eyes 1.55 m above the stair: ${w.position.y.toFixed(3)}`);
  assert.ok(worst.depth <= 0.012, `never inside: ${worst.depth}`);
  // west, to the ledge: stopped by it, not on it
  w.set({ x: 0, y: 1.55, z: 0 }, { x: -5, y: 1.55, z: 0 });
  const w2 = walkFor(w, 5, { forward: 1 });
  assert.ok(w.position.x > -2.5 + 0.2 - 0.013 && w.position.x < -2.0, `stopped at the ledge's face: x ${w.position.x.toFixed(3)}`);
  assert.ok(Math.abs(w.position.y - 1.55) < 0.02, 'still on the ground');
  assert.ok(w2.depth <= 0.012, `never inside: ${w2.depth}`);
});

test('walking into a wall at an angle slides along it; a narrow gap is not squeezed through; a twig does not stop you', () => {
  const c = yard(), w = make(c);
  // toward the wall (z = -4) heading 35 degrees off straight at it
  w.set({ x: -3, y: 1.55, z: -2 }, { x: -3 + Math.sin(0.61) * 5, y: 1.55, z: -2 - Math.cos(0.61) * 5 });
  const worst = walkFor(w, 6, { forward: 1 });
  assert.ok(w.position.z > -4 + 0.2 - 0.013 && w.position.z < -3.6, `against the wall: z ${w.position.z.toFixed(3)}`);
  assert.ok(w.position.x > 0.5, `slid along it to x ${w.position.x.toFixed(2)}`);
  assert.ok(worst.depth <= 0.012, `never inside: ${worst.depth}`);
  // south, at a 30 cm gap in the hedge: a 40 cm body does not pass
  const gapX = -5 + 1.4 + 0.15;
  w.set({ x: gapX, y: 1.55, z: 1.5 }, { x: gapX, y: 1.55, z: 6 });
  walkFor(w, 4, { forward: 1 });
  assert.ok(w.position.z < 3 - Math.sqrt(0.2 ** 2 - 0.15 ** 2) + 0.013, `stopped where the body meets the gap's two corners: z ${w.position.z.toFixed(3)}`);
  // north through the twig at knee height: rays only, so the body walks on
  w.set({ x: 0, y: 1.55, z: 2.5 }, { x: 0, y: 1.55, z: -6 });
  walkFor(w, 1.5, { forward: 1 });
  assert.ok(w.position.z < 0.5, `walked past the twig: z ${w.position.z.toFixed(2)}`);
});

test('a long random walk never ends a frame inside anything solid', () => {
  const c = yard(), w = make(c), r = rng(17), worst = { depth: 0 };
  w.set({ x: 0, y: 1.55, z: 0 }, { x: 0, y: 1.55, z: -1 });
  let frames = 0;
  for (let leg = 0; leg < 120; leg++) {
    walkFor(w, 0.3 + r() * 1.2, { forward: r() < 0.8 ? 1 : -1, side: r() < 0.3 ? (r() < 0.5 ? 1 : -1) : 0, turn: (r() - 0.5) * 2, run: r() < 0.3 }, worst);
    frames += 1;
    assert.ok(w.canStand(w.position.x, w.position.z), 'inside the yard');
  }
  assert.ok(worst.depth <= 0.012, `deepest ${worst.depth.toFixed(4)} m at ${worst.at}`);
});

test('glides to a view, hands the camera to a tour and back, walks to a spot; without a collider, walks round discs', () => {
  const c = yard(), cam = camera(), w = createWalker(cam, null, { collider: c, floorAt: () => 0, canStand: (x, z) => Math.abs(x) < 7.5 && Math.abs(z) < 7.5 });
  w.set([0, 1.55, 0], [0, 1.55, -1]);
  w.goTo({ x: 1, y: 3, z: 1 }, { x: 0, y: 0, z: 0 }, 1);
  for (let t = 0; t < 1.05; t += DT) w.update(DT);
  assert.ok(Math.hypot(w.position.x - 1, w.position.y - 3, w.position.z - 1) < 1e-9 && cam.position.y === 3, 'arrived');
  assert.ok(!w.free, 'within 3 m of the ground: standing');
  w.pose({ x: 0, y: 6, z: 0 }, { x: 0, y: 0, z: -5 });
  assert.ok(w.free, 'a tour flies it');
  w.release(); assert.ok(!w.free, 'released over ground you can stand on');
  for (let t = 0; t < 4; t += DT) w.update(DT);
  assert.ok(Math.abs(w.position.y - 1.55) < 0.05, `settled to eye height: ${w.position.y.toFixed(2)}`);
  const look = w.lookTarget({ x: 0, y: 0, z: 0 }, 4);
  assert.ok(Math.abs(Math.hypot(look.x - w.position.x, look.y - w.position.y, look.z - w.position.z) - 4) < 1e-9);
  assert.ok(w.walkToward(-1, 1.6));
  for (let t = 0; t < 4; t += DT) w.update(DT);
  assert.ok(Math.hypot(w.position.x + 1, w.position.z - 1.6) < 0.06, 'walked to the spot');
  assert.equal(w.walkToward(20, 0), false, 'not outside the yard');
  // no collider: a disc round the post
  const d = createWalker(camera(), null, { floorAt: () => 0, blockers: [{ x: 1, z: -2, r: 0.5 }] });
  d.set({ x: 1, y: 1.55, z: 0 }, { x: 1, y: 1.55, z: -5 });
  walkFor(d, 3, { forward: 1 });
  assert.ok(d.position.z > -1.5 - 0.03, `stopped at the disc: z ${d.position.z.toFixed(3)}`);
});
