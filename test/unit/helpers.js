// Shared helpers for the unit tests.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaedalaError } from '../../src/index.js';
import { tempDirFor } from '../temp-dirs.js';
import { trustProject } from '../../src/project/trust.js';

// Runs fn (sync or async) and checks it throws a DaedalaError with this code. Returns the error for further checks.
export async function rejectsWith(code, fn) {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  assert.ok(err, `expected an error with code ${code}, but nothing was thrown`);
  assert.ok(err instanceof DaedalaError, `expected a DaedalaError, got ${err?.constructor?.name}: ${err?.message}`);
  assert.equal(err.code, code, `expected code ${code}, got ${err.code}: ${err.message}`);
  return err;
}

// (removed when the test's process ends: test/temp-dirs.js)
// real paths (macOS's /var is /private/var): the registry stores folders as real paths
export const tempDir = () => realpathSync(tempDirFor('daedala-test-'));

// A graph built in code (no scene file) reads and writes files inside the working folder's project, or the working folder
// (project/outdir.js: export's .glb, load's model, a cache): a test file that exports or loads files in its temporary
// folders works from the folder that holds them all.
export function workInTemp() { process.chdir(realpathSync(tmpdir())); }
// The same for one call (sync or async): the working folder is the temporary folder while fn runs, then what it was.
export async function inTemp(fn) { const prev = process.cwd(); process.chdir(realpathSync(tmpdir())); try { return await fn(); } finally { process.chdir(prev); } }

// Tests never touch the user's own registry: anything a test registers goes to a throwaway home.
if (!process.env.DAEDALA_HOME) process.env.DAEDALA_HOME = tempDir();
// ...and Daedala's built-in examples are not registered in it unless a test asks (project-examples.test.js)
process.env.DAEDALA_EXAMPLES ??= '0';

// A throwaway project a test made is the test's own: trusted as it is now (project/trust.js), as `daedala init` would.
// Call it again after the test changes what the project runs (a bake, a page command, a plugin folder).
export function trusted(dir) {
  trustProject(dir, { via: 'test' });
  return dir;
}
