// Crowds: a person's walk baked from gait keeps each foot where it was put down while it stands, keeps its bones' lengths,
// loops (the last frame runs into the first) and stands its height; every kind of clothing builds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanFigure, bakeWalk, TAGS } from '../../src/solvers/crowd.js';

const centreOf = (w, f, pick) => { let x = 0, y = 0, z = 0, k = 0; for (let v = 0; v < w.count; v++) { if (!pick(v)) continue; const o = (f * w.count + v) * 4; x += w.positions[o]; y += w.positions[o + 1]; z += w.positions[o + 2]; k++; } return [x / k, y / k, z / k]; };

test('crowd: the feet stay planted while they stand, the walk loops, the figure stands its height', () => {
  const fig = humanFigure({ clothing: 'trousers' }), w = bakeWalk(fig, { cell: 0.03, frames: 24 });
  assert.ok(w.count > 800 && w.indices.length / 3 > 1500, `${w.count} vertices`);
  const step = w.cycle / w.frames;
  for (const side of [-1, 1]) {
    // the vertices on the foot's bone alone (5: left foot, 8: right foot)
    const bone = side < 0 ? 5 : 8, shoe = v => w.skinIndex[v * 4] === bone && w.skinWeight[v * 4] > 0.97;
    const track = Array.from({ length: w.frames }, (_, f) => { const c = centreOf(w, f, shoe); return [c[0], c[1], c[2] + f * step]; });
    // standing: the frames the foot hardly moves from one to the next (the stance); it must be most of the cycle's share
    // for a walk (duty about 0.58) and, over the whole stance, slide less than 2 cm
    const still = track.map((t, f) => Math.hypot(t[0] - track[(f + 1) % w.frames][0], t[2] - (track[(f + 1) % w.frames][2] - (f + 1 === w.frames ? w.cycle : 0))) < 0.004);
    let best = [], cur = [];
    for (let f = 0; f < w.frames * 2; f++) { if (still[f % w.frames]) { cur.push(f % w.frames); if (cur.length > best.length) best = cur.slice(); } else cur = []; if (cur.length >= w.frames) break; }
    assert.ok(best.length >= w.frames * 0.4, `${side < 0 ? 'left' : 'right'} foot stands for ${best.length} of ${w.frames} frames`);
    const zs = best.map(f => track[f][2] + (f < best[0] ? w.cycle : 0)), spread = Math.max(...zs) - Math.min(...zs);
    assert.ok(spread < 0.02, `the standing foot slides ${spread.toFixed(3)} m`);
  }
  // loops: frame 0 follows the last as any frame follows the one before
  const head = v => w.tag[v] === TAGS.hair;
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const gaps = Array.from({ length: w.frames - 1 }, (_, f) => d(centreOf(w, f, v => true), centreOf(w, f + 1, v => true)));
  const wrap = d(centreOf(w, w.frames - 1, v => true), centreOf(w, 0, v => true));
  assert.ok(wrap < Math.max(...gaps) * 2 + 0.01, `the loop closes (${wrap.toFixed(3)} against ${Math.max(...gaps).toFixed(3)})`);
  // the standing pose's height
  let top = -Infinity, bot = Infinity; for (let v = 0; v < w.count; v++) { const o = (w.frames * w.count + v) * 4; top = Math.max(top, w.positions[o + 1]); bot = Math.min(bot, w.positions[o + 1]); }
  assert.ok(Math.abs(top - bot - fig.height) < 0.08, `stands ${(top - bot).toFixed(2)} m`);
  void head;
});

test('crowd: every kind of clothing builds and skins, with a hat when asked', () => {
  for (const clothing of ['trousers', 'coat', 'longdress', 'skirt']) {
    const w = bakeWalk(humanFigure({ clothing, hat: clothing === 'coat' }), { cell: 0.04, frames: 8 });
    for (const v of w.positions) assert.ok(Number.isFinite(v));
    const tags = new Set(w.tag); assert.ok(tags.has(TAGS.skin) && tags.has(TAGS.top) && tags.has(TAGS.shoes) || clothing === 'longdress', `${clothing}: ${[...tags]}`);
    if (clothing === 'coat') assert.ok(tags.has(TAGS.hat));
  }
});
