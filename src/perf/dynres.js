// Dynamic resolution for a page (plain JavaScript, browser-safe: import from 'daedala/perf'): render the scene at a
// smaller scale when frames run late, and back up when there is room, so the frame rate holds and the picture is as sharp
// as the machine allows.
//
// createResolution({ target = 1000 / 60, min = 0.6, max = 1, step = 0.1, window = 40, slack = 1.12, probe = 3, cool = 8, drops = 0.02,
//   apply(scale) })
//   feed(dtMs) once a frame with the time since the last frame (what the eye gets: CPU, GPU and vsync together).
//   - Down: when the median of the last `window` frames is over target x slack, one step down (and the window starts again).
//   - Up: when frames have kept to the target for `probe` seconds, one step up to see if it holds; a step that made frames
//     late is not tried again for `cool` seconds, twice as long after each such failure (so it does not see-saw between
//     two scales). A step up is also taken back when it brings dropped frames, however good the median: when over the last 120 frames the share
//     that took half as long again as they should is more than `drops` above what it was before the step.
//   - apply(scale) is called on every change (e.g. a three.js PassNode's setResolutionScale); at most one change a second.
//   - reset(scale, most) starts anew at a scale, for another view; most (max by default): no step up goes past it until the next reset. For a page that has timed each of its views beforehand: in one that lasts a
//     few seconds, and grows heavier before it ends, a step up is a stutter, and what it would gain is hardly seen.
//   -> { feed, scale, reset(scale?, most?), get history() }
// Vsync hides headroom (every frame takes a whole refresh at best), which is why going up is a probe and not a reading.
export function createResolution({ target = 1000 / 60, min = 0.6, max = 1, step = 0.1, window = 40, slack = 1.12, probe = 3, cool = 8, drops = 0.02, apply = () => {} } = {}) {
  let scale = max, ceiling = max, buf = [], sinceChange = 0, good = 0, banned = new Map(), fails = new Map(), clock = 0, recent = [], before = null;   // (before: the share of dropped frames at the scale a probe left)
  const history = [];
  const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const dropped = () => recent.filter(d => d > target * 1.45).length / Math.max(recent.length, 1);
  // (the scale that could not hold is barred from a retry for a while)
  const bar = () => { const n = (fails.get(scale) ?? 0) + 1; fails.set(scale, n); banned.set(scale, clock + cool * 1000 * 2 ** (n - 1)); };
  const set = (v, why) => { v = Math.round(Math.min(max, Math.max(min, v)) * 1000) / 1000; if (v === scale) return; before = why === 'probe' ? dropped() : null; recent = []; history.push({ t: +(clock / 1000).toFixed(2), from: scale, to: v, why }); scale = v; buf = []; sinceChange = 0; good = 0; apply(scale); };
  return {
    get scale() { return scale; }, get history() { return history; },
    reset(v = max, most = max) { ceiling = Math.max(Math.min(most, max), v); scale = v; buf = []; recent = []; before = null; sinceChange = 0; good = 0; banned.clear(); fails.clear(); apply(scale); },
    feed(dt) {
      if (!(dt > 0) || dt > 1000) return scale;   // (a tab coming back from the background)
      clock += dt; sinceChange += dt; buf.push(dt); if (buf.length > window) buf.shift(); recent.push(dt); if (recent.length > 120) recent.shift();
      for (const [s, until] of banned) if (clock > until) banned.delete(s);
      if (buf.length < window || sinceChange < 1000) return scale;
      const m = med(buf);
      if (m > target * slack) {
        if (history.length && history[history.length - 1].why === 'probe' && history[history.length - 1].to === scale) bar();
        set(scale - step, 'late');
      } else if (before !== null && recent.length === 120 && dropped() > before + drops) { bar(); set(scale - step, 'drops');
      } else if (m <= target * 1.04) {
        good += dt;
        const up = Math.floor(Math.min(ceiling, scale + step) * 1000 + 1e-6) / 1000;   // (never past the most there is, by a rounding either)
        if (good > probe * 1000 && up > scale && !banned.has(up)) set(up, 'probe');
      } else good = 0;
      return scale;
    },
  };
}
