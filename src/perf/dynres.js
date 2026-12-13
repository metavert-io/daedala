// Dynamic resolution for a page (plain JavaScript, browser-safe: import from 'daedala/perf'): render the scene at a
// smaller scale when frames run late, and back up when there is room, so the frame rate holds and the picture is as sharp
// as the machine allows.
//
// createResolution({ target = 1000 / 60, min = 0.6, max = 1, step = 0.1, window = 40, slack = 1.12, probe = 3, cool = 8,
//   apply(scale) })
//   feed(dtMs) once a frame with the time since the last frame (what the eye gets: CPU, GPU and vsync together).
//   - Down: when the median of the last `window` frames is over target x slack, one step down (and the window starts again).
//   - Up: when frames have kept to the target for `probe` seconds, one step up to see if it holds; a step that made frames
//     late is not tried again for `cool` seconds, twice as long after each such failure (so it does not see-saw between
//     two scales).
//   - apply(scale) is called on every change (e.g. a three.js PassNode's setResolutionScale); at most one change a second.
//   -> { feed, scale, reset(scale?), get history() }
// Vsync hides headroom (every frame takes a whole refresh at best), which is why going up is a probe and not a reading.
export function createResolution({ target = 1000 / 60, min = 0.6, max = 1, step = 0.1, window = 40, slack = 1.12, probe = 3, cool = 8, apply = () => {} } = {}) {
  let scale = max, buf = [], sinceChange = 0, good = 0, banned = new Map(), fails = new Map(), clock = 0;
  const history = [];
  const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const set = (v, why) => { v = Math.round(Math.min(max, Math.max(min, v)) * 1000) / 1000; if (v === scale) return; history.push({ t: +(clock / 1000).toFixed(2), from: scale, to: v, why }); scale = v; buf = []; sinceChange = 0; good = 0; apply(scale); };
  return {
    get scale() { return scale; }, get history() { return history; },
    reset(v = max) { scale = v; buf = []; sinceChange = 0; good = 0; banned.clear(); fails.clear(); apply(scale); },
    feed(dt) {
      if (!(dt > 0) || dt > 1000) return scale;   // (a tab coming back from the background)
      clock += dt; sinceChange += dt; buf.push(dt); if (buf.length > window) buf.shift();
      for (const [s, until] of banned) if (clock > until) banned.delete(s);
      if (buf.length < window || sinceChange < 1000) return scale;
      const m = med(buf);
      if (m > target * slack) {
        // (the scale that could not hold is barred from a retry for a while)
        if (history.length && history[history.length - 1].why === 'probe' && history[history.length - 1].to === scale) { const n = (fails.get(scale) ?? 0) + 1; fails.set(scale, n); banned.set(scale, clock + cool * 1000 * 2 ** (n - 1)); }
        set(scale - step, 'late');
      } else if (m <= target * 1.04) {
        good += dt;
        const up = Math.round(Math.min(max, scale + step) * 1000) / 1000;
        if (good > probe * 1000 && up > scale && !banned.has(up)) set(up, 'probe');
      } else good = 0;
      return scale;
    },
  };
}
