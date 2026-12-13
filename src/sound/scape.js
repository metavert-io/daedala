// Sound in a page, the playing half: loops and one-shots made from the sample buffers (synth.js, nature.js), each voice with
// its own gain, pan and low-pass, set from the simulation every frame; and hear(), which says how loud, from which side and how
// dull a source sounds from where the listener stands. Browser-safe: createSoundscape takes the page's AudioContext (anything
// with the Web Audio API's node methods), so the same code runs against a stand-in in tests.
//
// distanceGain(r, size, law): a point source (a fall, a bell) falls 6 dB a doubling of distance (1/r), a line (a stream, a
//   road) 3 dB (1/sqrt r); within `size` (m, the source's own extent) it gets no louder.
// pathCutoff(r, alpha): the frequency (Hz) above which the path has taken 6 dB, with absorption rising as the frequency squared
//   (alpha dB/m at 1 kHz: about 0.005 in open air, 0.02 to 0.1 through foliage): far water loses its hiss.
// hear({ at, size, law, level }, { position, right }, { alpha }) -> { distance, gain, pan (-1..1), cutoff }
// createSoundscape(ctx, { destination }) -> { loop(name, samples, { gain, pan, cutoff, rate }), set(name, { gain, pan, cutoff },
//   smooth s), play(samples, { gain, pan, cutoff, when, rate }), buffer(samples), setOn(on, fade s), voices, master, dispose() }
const xyz = v => Array.isArray(v) || ArrayBuffer.isView(v) ? v : [v.x, v.y, v.z];

export function distanceGain(r, size = 1, law = 'point') {
  const g = size / Math.hypot(size, r);
  return law === 'line' ? Math.sqrt(g) : g;
}
export function pathCutoff(r, alpha = 0.02) { return r <= 0 ? 20000 : Math.min(20000, 1000 * Math.sqrt(6 / (alpha * r))); }
export function hear({ at, size = 1, law = 'point', level = 1 }, { position, right = [1, 0, 0] }, { alpha = 0.02 } = {}) {
  const a = xyz(at), p = xyz(position), rt = xyz(right), dx = a[0] - p[0], dy = a[1] - p[1], dz = a[2] - p[2], d = Math.hypot(dx, dy, dz);
  return { distance: d, gain: level * distanceGain(d, size, law), pan: Math.max(-1, Math.min(1, (dx * rt[0] + dy * rt[1] + dz * rt[2]) / (d + size * 0.5))), cutoff: pathCutoff(d, alpha) };
}

export function createSoundscape(ctx, { destination = ctx.destination } = {}) {
  const master = ctx.createGain(); master.gain.value = 0; master.connect(destination);
  const voices = new Map();
  const buffer = samples => { const b = ctx.createBuffer(1, samples.length, ctx.sampleRate); if (b.copyToChannel) b.copyToChannel(samples, 0); else b.getChannelData(0).set(samples); return b; };
  // a chain: source -> low-pass -> gain -> pan -> master
  const chain = ({ gain = 1, pan = 0, cutoff = 20000 }) => {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff; lp.Q.value = 0.5;
    const g = ctx.createGain(); g.gain.value = gain;
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    lp.connect(g); g.connect(p); p.connect(master);
    return { lp, g, p };
  };
  /** A looping voice (water, wind, rain): starts silent unless gain is given. Replaces a voice of the same name. */
  function loop(name, samples, { gain = 0, pan = 0, cutoff = 20000, rate = 1 } = {}) {
    voices.get(name)?.stop();
    const c = chain({ gain, pan, cutoff }), s = ctx.createBufferSource(); s.buffer = samples.numberOfChannels ? samples : buffer(samples); s.loop = true; s.playbackRate.value = rate;
    s.connect(c.lp); s.start();
    const v = { ...c, source: s, stop() { try { s.stop(); } catch { /* already stopped */ } s.disconnect?.(); c.p.disconnect?.(); voices.delete(name); } };
    voices.set(name, v);
    return v;
  }
  /** Glide a voice's gain, pan and cutoff toward new values (time constant `smooth` s). */
  function set(name, { gain, pan, cutoff, rate } = {}, smooth = 0.15) {
    const v = voices.get(name); if (!v) return false;
    const t = ctx.currentTime;
    if (gain !== undefined) v.g.gain.setTargetAtTime(gain, t, smooth);
    if (pan !== undefined) v.p.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, smooth);
    if (cutoff !== undefined) v.lp.frequency.setTargetAtTime(Math.max(40, Math.min(20000, cutoff)), t, smooth);
    if (rate !== undefined) v.source.playbackRate.setTargetAtTime(rate, t, smooth);
    return true;
  }
  /** A one-shot (a knock, a bell, a step): plays once from `when` s from now. */
  function play(samples, { gain = 1, pan = 0, cutoff = 20000, when = 0, rate = 1 } = {}) {
    const c = chain({ gain, pan, cutoff }), s = ctx.createBufferSource(); s.buffer = samples.numberOfChannels ? samples : buffer(samples); s.playbackRate.value = rate;
    s.connect(c.lp); s.onended = () => c.p.disconnect?.(); s.start(ctx.currentTime + when);
    return s;
  }
  /** Fade everything in or out (and resume a suspended context when turning on). */
  function setOn(on, fade = 1.2) {
    if (on) ctx.resume?.();
    const t = ctx.currentTime; master.gain.cancelScheduledValues?.(t); master.gain.setValueAtTime?.(master.gain.value, t); master.gain.linearRampToValueAtTime(on ? 1 : 0, t + fade);
  }
  return { loop, set, play, buffer, setOn, voices, master, dispose() { for (const v of [...voices.values()]) v.stop(); master.disconnect?.(); } };
}
