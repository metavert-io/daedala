// Making fracture sounds: one break of each material, the way a page makes
// them under its loading bar. Each body struck by many small blows (grains, splinters, a creak's releases, a tear) is rung
// once through a resonator bank from an excitation track, not struck again blow by blow: a brick wall's crumble struck
// its modes per grain took 28 ms alone and a tearing sheet 32 ms, about 80 ms for the eleven; now 35 to 50 ms.
import { test } from 'node:test';
import { fractureSound } from '../../src/sound/fracture.js';
import { best, withinBudget } from './helpers.js';

const BREAKS = [['annealed glass', 'break', 55, 0.5], ['tempered glass', 'shatter', 55, 0.5], ['laminated glass', 'break', 45, 0.5], ['ceramic', 'break', 42, 0.6], ['wood', 'crack', 40, 0.8],
  ['ice', 'snap', 30, 2], ['wood', 'split', 20, 0.8], ['clay brick', 'break', 15, 2.3], ['concrete', 'break', 10, 2], ['brick wall', 'crumble', 8, 5], ['sheet metal', 'tear', 35, 0.5]];

test('one break of each material, at 44.1 kHz', async t => {
  for (const [material, kind, speed, mass] of BREAKS) fractureSound({ material, kind, speed, mass, seed: 1 });   // warm the JIT
  const { ms } = await best(() => { let n = 0; for (const [material, kind, speed, mass] of BREAKS) n += fractureSound({ material, kind, speed, mass, seed: 2 }).samples.length; return n; }, 3);
  withinBudget(t, 'eleven breaks', ms, 70, 'about 80 ms with the bodies struck blow by blow');
});
