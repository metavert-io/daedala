// Baked animation for a rig, compact and deterministic: each bone's rotation (and the root's position) kept only at the
// frames a straight interpolation between them cannot reproduce within a tolerance, quantized to 16 bits; played back by
// sampling any time (binary search per bone, cached cursor). Plain JavaScript, browser-safe.
//
// const rec = clipRecorder(boneCount, fps)        rec.push(localQuats (Float32Array 4 x bones), rootPos [x, y, z])
// const clip = rec.finish({ tolerance, tolerances }) -> { fps, frames, bones, t0, keys, error }   (tolerance: radians;
//   tolerances: per bone, e.g. looser for fingers and the face; error.max: the largest angle (radians) between the
//   playback and what was pushed, over every bone and frame)
// packClip(clip) -> { header, arrays: [[name, typedArray]] }   unpackClip(header, get(name)) -> clip
// createSampler(clip) -> { sample(t, outQuats (Float32Array 4 x bones), outRoot (3)) }
//
// A baked clip is a file from elsewhere: unpackClip checks its header against CLIP_LIMITS and its arrays against each
// other (every bone's keys inside the key arrays, in order, at least one each) before anything is allocated for it.
import { qangle } from './math.js';

export const CLIP_LIMITS = Object.freeze({ bones: 4096, frames: 1 << 24 });

// (the playback's own interpolation, nlerp: the keys are chosen against exactly what the sampler will do)
function qnlerp(a, b, t) {
  let [bx, by, bz, bw] = b; if (a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; }
  const x = a[0] + (bx - a[0]) * t, y = a[1] + (by - a[1]) * t, z = a[2] + (bz - a[2]) * t, w = a[3] + (bw - a[3]) * t, l = Math.hypot(x, y, z, w) || 1;
  return [x / l, y / l, z / l, w / l];
}

export function clipRecorder(bones, fps, t0 = 0) {
  if (!Number.isInteger(bones) || bones < 0 || bones > CLIP_LIMITS.bones) throw new Error(`clipRecorder: bones must be a whole number up to CLIP_LIMITS.bones (${CLIP_LIMITS.bones}), got ${bones}`);
  const Q = [], P = [];
  return {
    push(quats, root) {
      if (Q.length >= CLIP_LIMITS.frames) throw new Error(`clipRecorder: more than CLIP_LIMITS.frames (${CLIP_LIMITS.frames}) frames`);
      Q.push(Float32Array.from(quats)); P.push(Float32Array.from(root));
    },
    get count() { return Q.length; },
    finish({ tolerance = 0.004, tolerances = null, rootTolerance = 0.002, maxGap = 240 } = {}) {
      const n = Q.length, keys = [];
      let errMax = 0;
      const q = (f, b) => [Q[f][b * 4], Q[f][b * 4 + 1], Q[f][b * 4 + 2], Q[f][b * 4 + 3]];
      for (let b = 0; b < bones; b++) {
        const tol = tolerances?.[b] ?? tolerance;
        // (keep neighbouring frames' quaternions in one hemisphere, so interpolation takes the short way)
        for (let f = 1; f < n; f++) { const a = Q[f - 1], c = Q[f]; if (a[b * 4] * c[b * 4] + a[b * 4 + 1] * c[b * 4 + 1] + a[b * 4 + 2] * c[b * 4 + 2] + a[b * 4 + 3] * c[b * 4 + 3] < 0) for (let k = 0; k < 4; k++) c[b * 4 + k] = -c[b * 4 + k]; }
        const kf = [0];
        let k = 0;
        while (k < n - 1) {
          let j = k + 1, good = k + 1;
          const qk = q(k, b);
          // extend the span while every frame inside it is within tolerance of the straight interpolation
          let dev = qangle(qk, q(k + 1, b));
          for (j = k + 2; j < n && j - k <= maxGap; j++) {
            const qj = q(j, b);
            // (a bone that has stayed within half the tolerance of the span's first key needs no check)
            dev = Math.max(dev, qangle(qk, qj));
            if (dev <= tol * 0.5) { good = j; continue; }
            let ok = true;
            for (let m = k + 1; m < j; m++) { if (qangle(qnlerp(qk, qj, (m - k) / (j - k)), q(m, b)) > tol) { ok = false; break; } }
            if (!ok) break;
            good = j;
          }
          kf.push(good); k = good;
        }
        // its error over the kept keys
        for (let i = 0; i < kf.length - 1; i++) { const a = kf[i], c = kf[i + 1], qa = q(a, b), qc = q(c, b); for (let m = a + 1; m < c; m++) errMax = Math.max(errMax, qangle(qnlerp(qa, qc, (m - a) / (c - a)), q(m, b))); }
        const quats = new Int16Array(kf.length * 4);
        kf.forEach((f, i) => { for (let c = 0; c < 4; c++) quats[i * 4 + c] = Math.round(Q[f][b * 4 + c] * 32767); });
        keys.push({ frames: Uint32Array.from(kf), quats });
      }
      // the root's position: the same, by distance
      const rf = [0];
      { let k = 0; while (k < n - 1) { let good = k + 1; for (let j = k + 2; j < n && j - k <= maxGap; j++) { let ok = true; for (let m = k + 1; m < j; m++) { const u = (m - k) / (j - k); for (let c = 0; c < 3; c++) if (Math.abs(P[k][c] + (P[j][c] - P[k][c]) * u - P[m][c]) > rootTolerance) { ok = false; break; } if (!ok) break; } if (!ok) break; good = j; } rf.push(good); k = good; } }
      const rootPos = new Float32Array(rf.length * 3); rf.forEach((f, i) => rootPos.set(P[f], i * 3));
      return { fps, frames: n, bones, t0, keys, root: { frames: Uint32Array.from(rf), pos: rootPos }, error: { max: errMax } };
    },
  };
}

export function packClip(clip) {
  const nk = clip.keys.map(k => k.frames.length), total = nk.reduce((a, b) => a + b, 0);
  const frames = new Uint32Array(total), quats = new Int16Array(total * 4), start = new Uint32Array(clip.bones + 1);
  let o = 0; clip.keys.forEach((k, b) => { start[b] = o; frames.set(k.frames, o); quats.set(k.quats, o * 4); o += k.frames.length; }); start[clip.bones] = o;
  return { header: { fps: clip.fps, frames: clip.frames, bones: clip.bones, t0: clip.t0, keys: total, error: clip.error }, arrays: [['keyStart', start], ['keyFrames', frames], ['keyQuats', quats], ['rootFrames', clip.root.frames], ['rootPos', clip.root.pos]] };
}
export function unpackClip(h, get) {
  const bad = msg => { throw new Error(`unpackClip: ${msg}`); };
  if (!h || typeof h !== 'object') bad('no header');
  const B = h.bones;
  if (!Number.isInteger(B) || B < 0 || B > CLIP_LIMITS.bones) bad(`bones must be a whole number up to CLIP_LIMITS.bones (${CLIP_LIMITS.bones}), got ${B}`);
  if (!Number.isInteger(h.frames) || h.frames < 1 || h.frames > CLIP_LIMITS.frames) bad(`frames must be a whole number from 1 to CLIP_LIMITS.frames (${CLIP_LIMITS.frames}), got ${h.frames}`);
  if (!(Number.isFinite(h.fps) && h.fps > 0) || !Number.isFinite(h.t0)) bad('fps must be a positive number and t0 a number');
  // (each array exactly as packClip makes it: a float or a BigInt array where whole numbers belong would let fractional
  // or mixed values through the checks below)
  const arr = (name, C) => { const a = get(name); if (!(a instanceof C)) bad(`${name} must be a ${C.name}, got ${a?.constructor?.name ?? typeof a}`); return a; };
  const start = arr('keyStart', Uint32Array), frames = arr('keyFrames', Uint32Array), quats = arr('keyQuats', Int16Array), rootFrames = arr('rootFrames', Uint32Array), rootPos = arr('rootPos', Float32Array);
  if (!rootPos.every(Number.isFinite)) bad('rootPos holds a value that is not a finite number');
  if (start.length < B + 1) bad(`keyStart has ${start.length} entries for ${B} bones`);
  if (quats.length < frames.length * 4) bad(`keyQuats has ${quats.length} values for ${frames.length} keys`);
  // each bone at least one key, its keys inside the arrays and in order
  const inOrder = (fr, a, b) => { for (let i = a + 1; i < b; i++) if (!(fr[i] > fr[i - 1])) return false; return true; };
  if (start[0] !== 0) bad('keyStart must begin at 0');
  for (let b = 0; b < B; b++) if (!(start[b + 1] > start[b] && start[b + 1] <= frames.length) || !inOrder(frames, start[b], start[b + 1])) bad(`bone ${b}'s keys (${start[b]} to ${start[b + 1]}) are not in order inside the ${frames.length} keys`);
  if (rootFrames.length < 1 || rootPos.length < rootFrames.length * 3 || !inOrder(rootFrames, 0, rootFrames.length)) bad(`the root's ${rootFrames.length} keys and ${rootPos.length} positions do not match`);
  const keys = []; for (let b = 0; b < B; b++) keys.push({ frames: frames.subarray(start[b], start[b + 1]), quats: quats.subarray(start[b] * 4, start[b + 1] * 4) });
  return { fps: h.fps, frames: h.frames, bones: B, t0: h.t0, keys, root: { frames: rootFrames, pos: rootPos } };
}

export function createSampler(clip) {
  const cur = new Int32Array(clip.bones + 1);
  const find = (fr, f, c) => {
    // the key span holding frame f, starting from the last one found
    let i = Math.min(cur[c], fr.length - 1);
    if (fr[i] > f) { let lo = 0, hi = i; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (fr[m] <= f) lo = m; else hi = m - 1; } i = lo; }
    else while (i < fr.length - 1 && fr[i + 1] <= f) i++;
    cur[c] = i; return i;
  };
  const s = 1 / 32767;
  return {
    sample(t, out, root) {
      const f = Math.max(0, Math.min(clip.frames - 1, (t - clip.t0) * clip.fps));
      for (let b = 0; b < clip.bones; b++) {
        const K = clip.keys[b], i = find(K.frames, f, b), q = K.quats;
        if (i >= K.frames.length - 1 || K.frames.length === 1) {
          // (a key as stored: 16-bit, so made unit length again)
          const x = q[i * 4], y = q[i * 4 + 1], z = q[i * 4 + 2], w = q[i * 4 + 3], l = 1 / (Math.hypot(x, y, z, w) || 1);
          out[b * 4] = x * l; out[b * 4 + 1] = y * l; out[b * 4 + 2] = z * l; out[b * 4 + 3] = w * l; continue;
        }
        const u = (f - K.frames[i]) / (K.frames[i + 1] - K.frames[i]);
        let ax = q[i * 4] * s, ay = q[i * 4 + 1] * s, az = q[i * 4 + 2] * s, aw = q[i * 4 + 3] * s;
        let bx = q[i * 4 + 4] * s, by = q[i * 4 + 5] * s, bz = q[i * 4 + 6] * s, bw = q[i * 4 + 7] * s;
        // (nlerp: within a key span the turn is small, and it is what the tolerance was checked against closely enough)
        if (ax * bx + ay * by + az * bz + aw * bw < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; }
        let x = ax + (bx - ax) * u, y = ay + (by - ay) * u, z = az + (bz - az) * u, w = aw + (bw - aw) * u;
        const l = 1 / (Math.hypot(x, y, z, w) || 1);
        out[b * 4] = x * l; out[b * 4 + 1] = y * l; out[b * 4 + 2] = z * l; out[b * 4 + 3] = w * l;
      }
      if (root) {
        const fr = clip.root.frames, i = find(fr, f, clip.bones), P = clip.root.pos;
        if (i >= fr.length - 1) { root[0] = P[i * 3]; root[1] = P[i * 3 + 1]; root[2] = P[i * 3 + 2]; }
        else { const u = (f - fr[i]) / (fr[i + 1] - fr[i]); for (let c = 0; c < 3; c++) root[c] = P[i * 3 + c] + (P[i * 3 + 3 + c] - P[i * 3 + c]) * u; }
      }
    },
  };
}
