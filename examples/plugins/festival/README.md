# Festival

[Resonance](https://github.com/metavert-io/resonance) uses the same numerical routines to direct a show in the browser. Copy this directory into a project's `plugins/` directory. All twelve operations produce points plus a report at `detail.<op name>`. Time is measured in seconds. Equipment dimensions are in metres.

From the Daedala repository root, run the [graph checks](checks/geometry.ts) with generated audio.

```sh
node bin/daedala.js plugin test --project examples/plugins/festival
```

| Operation | What to pass | What to read |
| --- | --- | --- |
| musicMap | Decoded mono PCM at 12 kHz, normalized to ±1 | Beat times, confidence, dynamics at 50 Hz, pitch and waveform |
| phraseMatches | Music map | Pairs of recurring 16-beat passages and their similarity |
| showEnding | Music map | Audible end and fade timing |
| festivalShow | Music map and edition number | Sections, shots, transitions and ending |
| lightCues | Music map and edition | Attacks, anticipation, color changes and blackouts |
| screenCues | Music map and edition | Chapters and timing of graphics and type |
| panelProjection | Flat XYZ triples, eye and target plane depth | Points on a common display plane |
| laserScan | Pattern, count, time and spread | Ordered planar samples |
| kineticRig | Form, count, time and stroke | Panel heights and angles |
| sightline | Sampled camera XYZ triples, one subject, upright obstacles and a lift limit | Corrected eye positions, common lift, feasibility and the limiting sample and obstacle |
| rigChase | Time relative to the cue, lead, delay, stroke, speed and acceleration | Each suspension offset, attainable stroke and move duration |
| waveBank | Wind, fetch, swell, seed and component budget | Phase and motion vectors, retained variance fraction and maximum omitted height bound |

For a renderer or any other client, use the pure modules directly. Pass the returned map to subsequent operations rather than passing a geometry as settings.

```js
import { analyze } from './music.js';
import { arrange, sample } from './director.js';
import { rigChase } from './spatial.js';

const clicks = Float32Array.from({length: 12000 * 16}, (_, i) =>
  i % 6000 < 240 ? Math.sin(i * .19) : 0);
const map = analyze(clicks);
const score = arrange(map, 0);
const frame = sample(map, score, 8);
const pose = rigChase({ time: -1, lead: 4, count: 12, stroke: 3 });
```

The bank reaches its lowest point at time zero. A short lead reduces the stroke so each quintic move stays within the speed and acceleration limits. This is an animation model.

For an existing Daedala ocean, call `waveBank(ocean, count)` in [spatial.js](spatial.js). Each four-value phase entry holds wave vector X and Z, angular frequency and phase. Its motion entry holds amplitude, X and Z lean coefficients and wave number. `waveDisplacement` is a reference evaluator. The vertical error bound compares displacements at the same undisplaced point. The variance uses the sum of squared amplitudes, so it measures height energy and says nothing about lost surface detail.

For the additional Node tests, run `node --test test/*.test.js` here in a project with the Daedala peer installed. Tests include seeking, projection, signal analysis and numeric checks against the ocean solver.


### Checking a camera move

A camera looking over a railing can lose its subject in the middle of a dolly. Give `sightline` a series of eye positions and one fixed subject. Each obstacle is a vertical cylinder described by center X, center Z, radius and top Y in metres.

```js
import { sightline } from './spatial.js';
const path = sightline({
  eyes: [0, 2, 10, 0, 3, 10], target: [0, 2, 0],
  blockers: [0, 5, 1, 3], clearance: 0, maxLift: 3
});
if (path.feasible) console.log(path.positions); // [[0,4.5,10],[0,5.5,10]]
```

The solver computes the minimum upward translation shared by the sampled eyes. A constant lift keeps the camera's velocity unchanged. Check `feasible` before rendering. When the lift exceeds the budget, the solver caps the returned positions and reports the uncapped `required` lift. The value is null for a target inside the blocked volume. Indices `obstacle` and `sample` are zero-based and default to −1 when no correction is needed.

This tests the ray to one point at each supplied sample. Sample densely around narrow obstacles. Allow clearance for motion and check multiple targets if the entire subject must stay visible. It does not check the camera body against ceilings or guarantee visibility between samples.
