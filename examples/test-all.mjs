// Run every built-in example's scene checks: `npm run test:examples` (or `node examples/test-all.mjs wind sand` for some).
// Each example is tested from its own folder, so its own params and cache (.daedala/) are used. Exits 1 if any fails.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { builtinExamples, DAEDALA_DIR } from '../src/project/examples.js';

const only = process.argv.slice(2);
const cli = join(DAEDALA_DIR, 'bin', 'daedala.js');
let failed = 0;
for (const ex of builtinExamples()) {
  if (only.length && !only.includes(ex.name)) continue;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [cli, 'test', 'scenes'], { cwd: ex.dir, stdio: 'inherit' });
  console.log(`${r.status === 0 ? 'pass' : 'FAIL'}  ${ex.name.padEnd(12)} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (r.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
