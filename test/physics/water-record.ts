// The water's record over time (shallow's record): in a lake at rest every wet cell is wet for the whole run and water runs
// nowhere (the record's run length stays near zero); the island's dry top is never wet. In a steady stream down a slope the
// distance run over a cell is its speed times the time it was wet.
import { graph } from 'daedala';

export default graph('water-record', g => {
  const lake = g.heightfield('lake', {
    size: [4, 4], dx: 0.05,
    layers: { height: '0.3 * exp(-((x - 0.4)^2 + z^2) / 0.3) + 0.05 * sin(2 * x) * cos(3 * z) + 0.05', water: 'max(0.2 - height, 0)' },
  });
  const still = g.shallow('still', lake, { seconds: 2, manning: 0, record: true });
  // wet cells' time, and the island's top (height above the water: never wet)
  const checked = g.fieldwrangle('lake_record', still, { reads: ['wetTime', 'runLength', 'water', 'height'], writes: ['wetOk', 'dryOk'], code: ({ n, wetTime, runLength, water, height, wetOk, dryOk }) => {
    for (let i = 0; i < n; i++) { wetOk[i] = water[i] > 0.01 ? (Math.abs(wetTime[i] - 2) < 0.02 && runLength[i] < 1e-3 ? 1 : 0) : 1; dryOk[i] = height[i] > 0.25 ? (wetTime[i] === 0 ? 1 : 0) : 1; }
  } });
  g.assert('lake_wet_all_along_and_still', checked, { expect: ['fields.terrain.layers.wetOk.min == 1', 'fields.terrain.layers.dryOk.min == 1'], values: ['fields.terrain.layers.wetTime.max', 'fields.terrain.layers.runLength.max'] });
  // a steady stream: a tilted plane, a spring at its top, after it has settled
  const slope = g.heightfield('slope', { size: [6, 2], dx: 0.05, layers: { height: '0.1 * (3 - x)', water: 0 } });
  const stream = g.shallow('stream', slope, { seconds: 12, manning: 0.03, record: true, sources: [{ at: [-2.6, 0], radius: 0.4, flow: 0.01 }] });
  const ratio = g.fieldwrangle('stream_ratio', stream, { reads: ['wetTime', 'runLength', 'speed', 'water'], writes: ['err'], code: ({ n, x, wetTime, runLength, speed, water, err }) => {
    for (let i = 0; i < n; i++) err[i] = (x[i] > 0 && x[i] < 2 && water[i] > 0.002 && wetTime[i] > 6) ? Math.abs(runLength[i] / wetTime[i] - speed[i]) / Math.max(speed[i], 1e-3) : 0;
  } });
  g.assert('stream_run_is_speed_times_time', ratio, { expect: ['fields.terrain.layers.err.max < 0.35', 'fields.terrain.layers.runLength.max > 1'], values: ['fields.terrain.layers.err.max', 'fields.terrain.layers.runLength.max'] });
});
