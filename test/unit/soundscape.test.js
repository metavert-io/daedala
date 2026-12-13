// Hearing a source from where you stand: a point falls 6 dB a doubling, a line 3 dB; far sources lose their highs; a source on
// your right pans right. The soundscape builds its voices on a page's AudioContext (here a stand-in) and glides them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distanceGain, pathCutoff, hear, createSoundscape } from '../../src/sound/index.js';

const db = r => 20 * Math.log10(r);

test('distance: 6 dB a doubling from a point, 3 dB from a line, no louder inside the source; far sources lose their highs', () => {
  assert.ok(Math.abs(db(distanceGain(40, 1) / distanceGain(20, 1)) + 6.02) < 0.05);
  assert.ok(Math.abs(db(distanceGain(40, 1, 'line') / distanceGain(20, 1, 'line')) + 3.01) < 0.05);
  assert.ok(distanceGain(0, 2) === 1 && distanceGain(0.5, 2) > 0.95, 'inside its own size, about full');
  assert.ok(pathCutoff(20) < pathCutoff(5) && pathCutoff(5) < pathCutoff(1));
  assert.ok(Math.abs(pathCutoff(100, 0.06) - 1000) < 1e-9, 'alpha r = 6 dB at 1 kHz: the cutoff is 1 kHz');
  const right = hear({ at: [3, 0, 0], size: 0.5 }, { position: [0, 0, 0], right: [1, 0, 0] }), left = hear({ at: { x: -3, y: 0, z: 0 }, size: 0.5 }, { position: { x: 0, y: 0, z: 0 }, right: { x: 1, y: 0, z: 0 } });
  assert.ok(right.pan > 0.8 && left.pan < -0.8 && Math.abs(right.gain - left.gain) < 1e-12 && Math.abs(right.distance - 3) < 1e-12);
  const ahead = hear({ at: [0, 0, -5], level: 2 }, { position: [0, 0, 0], right: [1, 0, 0] });
  assert.ok(Math.abs(ahead.pan) < 1e-12 && Math.abs(ahead.gain - 2 / Math.hypot(1, 5)) < 1e-12);
});

// a stand-in for the Web Audio API: params remember their last target; nodes remember what they connect to
function fakeContext() {
  const param = v => ({ value: v, target: v, setTargetAtTime(x) { this.target = x; }, linearRampToValueAtTime(x) { this.target = x; }, setValueAtTime(x) { this.value = x; }, cancelScheduledValues() {} });
  const node = extra => ({ outs: [], connect(n) { this.outs.push(n); return n; }, disconnect() { this.outs = []; }, ...extra });
  const ctx = { currentTime: 10, sampleRate: 44100, destination: node({}), started: [], resumed: 0, resume() { this.resumed++; },
    createGain: () => node({ gain: param(1) }), createStereoPanner: () => node({ pan: param(0) }), createBiquadFilter: () => node({ type: '', frequency: param(350), Q: param(1) }),
    createBuffer: (ch, n, sr) => { const d = new Float32Array(n); return { numberOfChannels: ch, length: n, sampleRate: sr, getChannelData: () => d }; },
    createBufferSource() { const s = node({ buffer: null, loop: false, playbackRate: param(1), start: t => ctx.started.push({ s, t: t ?? ctx.currentTime }), stop() { s.stopped = true; } }); return s; } };
  return ctx;
}

test('the soundscape: loops start silent and glide to what the page sets; one-shots start on time; on and off fade', () => {
  const ctx = fakeContext(), sc = createSoundscape(ctx);
  const v = sc.loop('fall', new Float32Array([0.1, 0.2, 0.3]));
  assert.ok(v.source.loop && v.source.buffer.getChannelData(0)[2] === Float32Array.from([0.3])[0] && v.g.gain.value === 0, 'a silent loop of the samples');
  assert.ok(v.source.outs[0] === v.lp && v.lp.outs[0] === v.g && v.g.outs[0] === v.p && v.p.outs[0] === sc.master && sc.master.outs[0] === ctx.destination, 'source -> low-pass -> gain -> pan -> master -> out');
  assert.ok(sc.set('fall', { gain: 0.4, pan: 2, cutoff: 5 }));
  assert.ok(v.g.gain.target === 0.4 && v.p.pan.target === 1 && v.lp.frequency.target === 40, 'pan clamped to the right, cutoff to 40 Hz');
  assert.equal(sc.set('nothing', { gain: 1 }), false);
  const again = sc.loop('fall', new Float32Array(4));
  assert.ok(v.source.stopped && sc.voices.get('fall') === again && sc.voices.size === 1, 'a voice of the same name replaces the old one');
  const s = sc.play(new Float32Array(8), { when: 0.5, gain: 0.3 });
  assert.equal(ctx.started.at(-1).s, s); assert.equal(ctx.started.at(-1).t, 10.5);
  sc.setOn(true); assert.ok(sc.master.gain.target === 1 && ctx.resumed === 1);
  sc.setOn(false); assert.equal(sc.master.gain.target, 0);
  sc.dispose(); assert.equal(sc.voices.size, 0);
});
