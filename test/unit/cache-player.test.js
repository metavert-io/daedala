// Playing a stored cache: the frame a seek asked for last is the one on display, however long an earlier one takes to come.
// A volume needs no GPU, so this runs everywhere; the loader below hands each chunk over when the test says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCachePlayer } from '../../src/cache/player.js';

const FPS = 24, FRAMES = 6;
// a cache of one-frame chunks, frame i holding the value i everywhere, each chunk held back until release(i) (or fail(i))
async function held(o = {}) {
  const manifest = {
    format: 'daedala-cache', version: 1, kind: 'volume', dims: [2, 2, 2], bits: 8, fps: FPS, frames: FRAMES,
    chunks: Array.from({ length: FRAMES }, (_, i) => ({ file: `${i}.bin` })),
    frameIndex: Array.from({ length: FRAMES }, (_, i) => ({ chunk: i, offset: 0, bytes: 8, lo: i, hi: i })),
  };
  const waiting = new Map(), asked = [];
  const player = createCachePlayer(null, {
    ahead: 0, loop: false, ...o,
    load: file => file === 'cache.json' ? new TextEncoder().encode(JSON.stringify(manifest)).buffer
      : new Promise((resolve, reject) => { const i = parseInt(file); asked.push(i); waiting.set(i, { resolve: () => resolve(new ArrayBuffer(8)), reject }); }),
  });
  await player.ready;
  const turn = () => new Promise(r => setTimeout(r, 2));   // (lets what was handed over be unpacked and shown)
  const release = async i => { waiting.get(i).resolve(); await turn(); };
  const fail = async i => { waiting.get(i).reject(new Error('gone')); await turn(); };
  return { player, asked, release, fail, turn, at: i => i / FPS, shows: () => [player.frame, player.frameData[0]] };
}

test('a frame asked for earlier that comes later does not replace the one asked for last', async () => {
  const c = await held();
  const zero = c.player.settle(c.at(0)); await c.release(0); await zero;
  assert.deepEqual(c.shows(), [0, 0]);
  c.player.update(c.at(1));
  const two = c.player.settle(c.at(2)).then(c.shows);   // (what is on display the moment it says so)
  c.release(2); await c.turn(); await c.release(1);
  assert.deepEqual(await two, [2, 2], 'settled on frame 2');
  assert.deepEqual(c.shows(), [2, 2], 'and still there afterwards');
});

test('settle does not wait for frames nobody asks for any more', async () => {
  const c = await held();
  c.player.update(c.at(1));
  const two = c.player.settle(c.at(2));
  await c.release(2);
  assert.equal(await Promise.race([two.then(() => 'settled'), c.turn().then(c.turn).then(() => 'waiting')]), 'settled');
  assert.deepEqual(c.shows(), [2, 2]);
  await c.release(1);
  assert.deepEqual(c.shows(), [2, 2]);
});

test('going back to the frame on display, or to one still on its way, drops what was asked for between', async () => {
  const c = await held();
  const zero = c.player.settle(c.at(0)); await c.release(0); await zero;
  c.player.update(c.at(1));                      // asked for, not here yet
  await c.player.settle(c.at(0));                // back to the one on display
  await c.release(1);
  assert.deepEqual(c.shows(), [0, 0]);
  c.player.update(c.at(3)); c.player.update(c.at(4));
  const three = c.player.settle(c.at(3));        // on its way already: asked for again, so it counts as the last
  await c.release(4); await c.release(3); await three;
  assert.deepEqual(c.shows(), [3, 3]);
});

test('playing on with chunks slower than the frames still shows each as it comes', async () => {
  const c = await held(), seen = [];
  for (let i = 0; i < 4; i++) { c.player.update(c.at(i)); c.player.update(c.at(i)); if (i > 0) { await c.release(i - 1); seen.push(c.player.frame); } }
  await c.release(3); seen.push(c.player.frame);
  assert.deepEqual(seen, [0, 1, 2, 3]);
});

test('a chunk that did not arrive is asked for again, and the frame before it stays', async () => {
  const c = await held();
  const zero = c.player.settle(c.at(0)); await c.release(0); await zero;
  const one = c.player.settle(c.at(1)); await c.fail(1); await one;
  assert.deepEqual(c.shows(), [0, 0]);
  const again = c.player.settle(c.at(1)); await c.release(1); await again;
  assert.deepEqual(c.shows(), [1, 1]);
  assert.deepEqual(c.asked, [0, 1, 1]);
});
