// The Daedala a project cooks with: its node_modules/daedala (followed to the real folder), else this one. Its scenes
// import that copy, and its cache keys are made with that copy's engine, so anything that loads its scenes from outside
// (the console, `daedala thumbnail`) runs that copy's CLI.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest } from './manifest.js';
import { readJsonInOrNull } from './confine.js';
import { projectTrust } from './trust.js';
import { fileURLToPath } from 'node:url';

export const OWN_ROOT = realpathSync.native(fileURLToPath(new URL('../..', import.meta.url)));
export const OWN_VERSION = JSON.parse(readFileSync(join(OWN_ROOT, 'package.json'), 'utf8')).version;

const copies = new Map();
// A manifest's "cli" (a command that runs Daedala's command line with the project's own loader) wins: { cli, dir: root }.
// Both are the project's code: a project not trusted here (trust.js) always gets this Daedala, which runs none of it.
export function daedalaFor(root) {
  if (!root) return { dir: OWN_ROOT, version: OWN_VERSION, own: true };
  try { if (!projectTrust(root).trusted) return { dir: OWN_ROOT, version: OWN_VERSION, own: true, untrusted: true }; } catch { return { dir: OWN_ROOT, version: OWN_VERSION, own: true, untrusted: true }; }
  let cli = null;
  try { cli = readManifest(root).manifest.cli ?? null; } catch { /* no manifest, or a broken one */ }
  if (cli) return { dir: root, version: null, own: false, cli };
  let real = null;
  try { real = realpathSync.native(join(root, 'node_modules', 'daedala')); } catch { /* none */ }
  if (!real || !existsSync(join(real, 'bin', 'daedala.js')) || real === OWN_ROOT) return { dir: OWN_ROOT, version: OWN_VERSION, own: true };
  let c = copies.get(real);
  if (!c) { const v = readJsonInOrNull(real, 'package.json', { what: 'package.json', box: null })?.version; c = { dir: real, version: typeof v === 'string' ? v : null, own: false }; copies.set(real, c); }
  return c;
}
