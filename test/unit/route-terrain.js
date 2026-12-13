// Synthetic mountain ground for the route and rope tests: a headwall with ledges and a groove, a crevassed glacier with
// snowbridges and an icefall, a bergschrund under a snow slope, a corniced ridge, and all of them in a row as one mountain.
// Each returns { nx, nz, dx, origin: [x, z] (first cell's centre), height, layers, waypoints } in the route solver's terms.
import { SURFACE } from '../../src/solvers/route.js';

const T = d => Math.tan(d * Math.PI / 180);
const gauss = (d, w) => Math.exp(-(d * d) / (w * w));

function grid(x0, x1, z0, z1, dx) {
  const nx = Math.round((x1 - x0) / dx), nz = Math.round((z1 - z0) / dx), n = nx * nz;
  const L = () => new Float32Array(n);
  return { nx, nz, dx, origin: [x0 + dx / 2, z0 + dx / 2], height: L(), layers: { surface: L(), glacier: L(), crevasse: L(), bridge: L(), schrund: L(), serac: L(), cornice: L(), snowDepth: L() }, x: i => x0 + (i + 0.5) * dx, z: j => z0 + (j + 0.5) * dx };
}

// a face's profile: steep steps with ledges between, from z0 at height y0; returns { h(z), top, end, ledges: [z ranges] }
function wallProfile(z0, y0, steps) {
  const segs = []; let z = z0, y = y0;
  for (const [angle, rise] of steps) { const run = rise / T(angle); segs.push([z, z + run, y, y + rise, angle]); z += run; y += rise; }
  const h = zz => { if (zz <= z0) return y0; for (const [a, b, ya, yb] of segs) if (zz <= b) return ya + (yb - ya) * (zz - a) / (b - a); return y; };
  return { h, end: z, top: y, segs };
}

// the headwall: an approach of snow at 12 degrees, a 165 m face of four steep steps (65 to 75 degrees) with snowy ledges
// between, a groove slanting up it (cracks: the line of weakness; ice in its upper part), and snow at 15 degrees above
export function headwall({ dx = 1 } = {}) {
  const G = grid(-80, 80, 0, 360, dx), H = G.height, S = G.layers.surface, D = G.layers.snowDepth;
  const foot = 120, y0 = foot * T(12);
  const prof = wallProfile(foot, y0, [[72, 45], [16, 1.2], [68, 40], [16, 1.2], [75, 50], [16, 1.2], [65, 30]]);
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) {
    const x = G.x(i), z = G.z(j), k = j * G.nx + i;
    let h = z < foot ? z * T(12) : z <= prof.end ? prof.h(z) : prof.top + (z - prof.end) * T(15);
    // the face bulges out (steeper and blanker) away from the middle: the groove is the easy way
    const onWall = z > foot && z < prof.end;
    const gx = -12 + 0.35 * (z - foot);
    if (onWall) h -= 1.4 * gauss(x - gx, 3.5);
    H[k] = h;
  }
  // surface after slopes are known: rock where steep, snow on the rest; ice in the groove's upper part
  for (let j = 1; j < G.nz - 1; j++) for (let i = 1; i < G.nx - 1; i++) {
    const k = j * G.nx + i, z = G.z(j), x = G.x(i), s = Math.atan(Math.hypot((H[k + 1] - H[k - 1]) / (2 * dx), (H[k + G.nx] - H[k - G.nx]) / (2 * dx))) * 180 / Math.PI;
    const gx = -12 + 0.35 * (z - foot);
    if (s > 40) { S[k] = Math.abs(x - gx) < 3 && z > foot + 45 ? SURFACE.ice : SURFACE.rock; D[k] = 0; }
    else if (z > foot - 2 && z < prof.end + 2) { S[k] = SURFACE.rock; D[k] = 0.15; } // ledges: a skim of snow over rock
    else { S[k] = SURFACE.snow; D[k] = 1.6; }
  }
  return { ...G, waypoints: [[0, 20], [0, 340]], wall: prof, foot };
}

// the glacier: a 4 degree snow-covered glacier with four bands of crevasses across it (two end short of a side, two run
// across with snowbridges: one sound, one too weak), then an icefall of serac blocks with gaps between
export function glacier({ dx = 1 } = {}) {
  const G = grid(-120, 120, 0, 320, dx), H = G.height, Ly = G.layers;
  const bands = [
    { z: 60, from: -120, to: 60, bridges: [] },
    { z: 100, from: -60, to: 120, bridges: [] },
    { z: 140, from: -120, to: 120, bridges: [{ x: 12, w: 5, strength: 0.85 }, { x: -50, w: 6, strength: 0.2 }] },
    { z: 180, from: -120, to: 120, bridges: [{ x: -30, w: 5, strength: 0.8 }] },
  ];
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) {
    const x = G.x(i), z = G.z(j), k = j * G.nx + i;
    let h = z * T(4) + 0.6 * Math.sin(x / 17) * Math.cos(z / 23);
    Ly.glacier[k] = 1; Ly.surface[k] = SURFACE.snow; Ly.snowDepth[k] = 2.5;
    for (const b of bands) {
      const zc = b.z + 6 * Math.sin(x / 40);
      if (Math.abs(z - zc) < 1.4 && x >= b.from && x <= b.to) {
        Ly.crevasse[k] = 1;
        for (const br of b.bridges) if (Math.abs(x - br.x) < br.w / 2) { Ly.bridge[k] = br.strength; }
        if (Ly.bridge[k] === 0) h -= 6;
      }
    }
    // the icefall: serac blocks 10 m square, 7 m apart, staggered row by row
    if (z > 220 && z < 290) {
      const row = Math.floor((z - 220) / 17), zz = (z - 220) - row * 17, shift = row % 2 ? 8.5 : 0, xx = ((x + 120 + shift) % 17 + 17) % 17;
      if (zz < 10 && xx < 10) { Ly.serac[k] = 1; h += 9; Ly.surface[k] = SURFACE.glacier; Ly.snowDepth[k] = 0; }
    }
    H[k] = h;
  }
  return { ...G, waypoints: [[0, 10], [0, 310]] };
}

// the bergschrund: a glacier at 8 degrees to a snow slope at 40 degrees; the gap at the break across the whole width, with a
// snow plug at one place. rockLip: the upper lip a rounded nose of bare rock that high (m), standing out of the slope
export function bergschrund({ dx = 1, rockLip = 0 } = {}) {
  const G = grid(-60, 60, 0, 240, dx), H = G.height, Ly = G.layers, brk = 150;
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) {
    const x = G.x(i), z = G.z(j), k = j * G.nx + i;
    let h = z < brk ? z * T(8) : brk * T(8) + 3 + (z - brk) * T(40);
    Ly.surface[k] = SURFACE.snow; Ly.snowDepth[k] = z < brk ? 2.5 : 1.8; Ly.glacier[k] = z < brk + 2 ? 1 : 0;
    if (rockLip && z >= brk + 2 && z < brk + 9) { h += rockLip * gauss(z - (brk + 4.5), 1.8); Ly.surface[k] = SURFACE.rock; Ly.snowDepth[k] = 0.05; }
    if (z > brk - 2 && z < brk + 2) {
      Ly.schrund[k] = 1;
      if (Math.abs(x - 8) < 3.5) { Ly.bridge[k] = 0.9; h = brk * T(8) + (z - (brk - 2)) * 0.75; } else h -= 8;
    }
    H[k] = h;
  }
  return { ...G, waypoints: [[0, 100], [0, 210]], plug: 8, brk };
}

// the corniced ridge: a crest along z rising at 14 degrees, its windward side (x < 0) at 36 degrees, its lee at 55; the
// cornice over the lee and back 5 m on the windward side to its fracture line
export function ridge({ dx = 1 } = {}) {
  const G = grid(-100, 100, 0, 300, dx), H = G.height, Ly = G.layers;
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) {
    const x = G.x(i), z = G.z(j), k = j * G.nx + i, crest = z * T(14);
    H[k] = x < 0 ? crest + x * T(36) : crest - x * T(55);
    Ly.surface[k] = x < 0 ? SURFACE.snow : SURFACE.rock; Ly.snowDepth[k] = x < 0 ? 1.6 : 0.1;
    if (x > -5 && x < 14) { Ly.cornice[k] = 1; Ly.surface[k] = SURFACE.snow; Ly.snowDepth[k] = 2; }
  }
  return { ...G, waypoints: [[-10, 10], [-9, 290]] };
}

// the whole climb in a row: moraine path, crevassed glacier, icefall, bergschrund, headwall, snow shoulder, corniced ridge,
// summit. 300 m wide, 1500 m long.
export function mountain({ dx = 1 } = {}) {
  const G = grid(-150, 150, 0, 1500, dx), H = G.height, Ly = G.layers;
  // the long profile: z -> [height, what it is]
  const moraine = [0, 260], ice = [260, 640], icefall = [640, 780], schr = 800;
  const wallFoot = 830, prof = wallProfile(wallFoot, 0, [[70, 40], [15, 1.2], [66, 40], [15, 1.2], [74, 45], [15, 1.2], [62, 30]]);
  const base = z => {
    if (z < moraine[1]) return z * T(9);
    let y = moraine[1] * T(9);
    if (z < ice[1]) return y + (z - ice[0]) * T(4);
    y += (ice[1] - ice[0]) * T(4);
    if (z < icefall[1]) return y + (z - icefall[0]) * T(16);
    y += (icefall[1] - icefall[0]) * T(16);
    if (z < schr) return y + (z - icefall[1]) * T(8);
    y += (schr - icefall[1]) * T(8);
    if (z < wallFoot) return y + 3 + (z - schr) * T(38);
    y += 3 + (wallFoot - schr) * T(38);
    if (z <= prof.end) return y + prof.h(z);
    y += prof.top;
    if (z < prof.end + 220) return y + (z - prof.end) * T(30);
    y += 220 * T(30);
    return y + (z - prof.end - 220) * T(14);
  };
  const ridgeStart = prof.end + 220;
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) {
    const x = G.x(i), z = G.z(j), k = j * G.nx + i;
    let h = base(z);
    let surf = SURFACE.snow, depth = 1.8, glacier = 0;
    if (z < moraine[1]) {
      // the moraine: a crest running up the valley side, hummocky
      h += 6 * gauss(x + 30, 25) + 0.8 * Math.sin(x / 7) * Math.sin(z / 11);
      surf = SURFACE.moraine; depth = 0;
    } else if (z < schr + 2) {
      glacier = 1; depth = 2.5;
      // crevasses across the glacier: bands that end short of one side, or run across with a bridge
      const bands = [[330, -150, 40, []], [390, -40, 150, []], [450, -150, 150, [[20, 6, 0.85], [-60, 6, 0.15]]], [520, -150, 150, [[-25, 5, 0.8]]], [580, -80, 150, []]];
      for (const [zb, a, b, brs] of bands) {
        const zc = zb + 7 * Math.sin(x / 45);
        if (Math.abs(z - zc) < 1.5 && x >= a && x <= b) {
          Ly.crevasse[k] = 1;
          for (const [bx, w, st] of brs) if (Math.abs(x - bx) < w / 2) Ly.bridge[k] = st;
          if (!Ly.bridge[k]) h -= 8;
        }
      }
      if (z > icefall[0] && z < icefall[1]) {
        const row = Math.floor((z - icefall[0]) / 18), zz = (z - icefall[0]) - row * 18, shift = row % 2 ? 9 : 0, xx = ((x + 150 + shift) % 18 + 18) % 18;
        if (zz < 11 && xx < 11) { Ly.serac[k] = 1; h += 10; surf = SURFACE.glacier; depth = 0; }
      }
      if (z > schr - 2) { Ly.schrund[k] = 1; if (Math.abs(x - 6) < 3.5) Ly.bridge[k] = 0.9; else h -= 8; }
    } else if (z > wallFoot - 1 && z < prof.end + 1) {
      const gx = -10 + 0.3 * (z - wallFoot);
      h -= 1.4 * gauss(x - gx, 3.5);
    } else if (z >= ridgeStart) {
      // the summit ridge: a crest at x = 20 with the cornice over the lee (x > 20) back to its fracture line
      const d = x - 20;
      h += d < 0 ? d * T(34) : -d * T(52);
      if (d > -5 && d < 14) { Ly.cornice[k] = 1; depth = 2.2; }
      if (d >= 14) { surf = SURFACE.rock; depth = 0.1; }
    }
    // the summit: a little dome at the ridge's end (on the crest, its top outside the cornice line)
    H[k] = h; Ly.surface[k] = surf; Ly.snowDepth[k] = depth; Ly.glacier[k] = glacier;
  }
  // the headwall's surface: rock where steep (ice in the groove's upper part), a skim of snow on its ledges
  for (let j = 1; j < G.nz - 1; j++) for (let i = 1; i < G.nx - 1; i++) {
    const k = j * G.nx + i, z = G.z(j), x = G.x(i);
    if (z <= wallFoot - 1 || z >= prof.end + 1) continue;
    const s = Math.atan(Math.hypot((H[k + 1] - H[k - 1]) / (2 * dx), (H[k + G.nx] - H[k - G.nx]) / (2 * dx))) * 180 / Math.PI, gx = -10 + 0.3 * (z - wallFoot);
    if (s > 40) { Ly.surface[k] = Math.abs(x - gx) < 3 && z > wallFoot + 40 ? SURFACE.ice : SURFACE.rock; Ly.snowDepth[k] = 0; }
    else { Ly.surface[k] = SURFACE.rock; Ly.snowDepth[k] = 0.15; }
  }
  const waypoints = [[-30, 10], [-30, 250], [0, 700], [6, schr], [0, wallFoot - 6], [0, prof.end + 30], [8, ridgeStart + 10], [12, 1490]];
  return { ...G, waypoints, wallFoot, wallEnd: prof.end, ridgeStart, schr };
}

// two ways down 20 m between walls: straight down a 70 deg step (x near 0), or a detour out to x = out and back where the
// same 20 m go down gently (for descentCost)
export function twoWays({ out = 45 } = {}) {
  const G = grid(-20, 80, 0, 200, 1), H = G.height, Ly = G.layers; Ly.blocked = new Float32Array(G.nx * G.nz);
  const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) {
    const x = G.x(i), z = G.z(j), k = j * G.nx + i;
    const inA = Math.abs(x) <= 3, inB = (Math.abs(x - out) <= 3 && z >= 40 && z <= 160) || ((Math.abs(z - 40) <= 3 || Math.abs(z - 160) <= 3) && x >= 0 && x <= out + 3);
    H[k] = 120 - (inA ? 20 * sm(100, 107, z) : 20 * sm(40, 160, z)) + z * 0.02;
    Ly.surface[k] = SURFACE.snow; Ly.snowDepth[k] = 1.5; Ly.blocked[k] = inA || inB ? 0 : 1;
  }
  return { ...G, waypoints: [[0, 10], [0, 190]] };
}

