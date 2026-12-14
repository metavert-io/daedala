// Daedala's built-in example projects: the folders under examples/ in Daedala's own package that hold a daedala.json
// (hello, wind, growth, destruction, sand, erosion, liquid-lab). They are registered as kind 'example' the first time the
// registry is listed in a Daedala home, so the console shows them, with their thumbnails, without anyone running discovery.
//
// Seeding happens once per Daedala home and Daedala folder, remembered in <home>/examples.json: an example someone removes
// stays removed, and an example added in a later version of Daedala is registered the next time. DAEDALA_EXAMPLES=0 turns
// it off (the unit tests do), as does DAEDALA_NO_REGISTER=1. A linked git worktree of Daedala itself does not seed unless
// DAEDALA_EXAMPLES=1: a developer's many worktrees would each register the same examples again.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { daedalaHome, ensureHome } from './home.js';
import { MANIFEST, readManifest } from './manifest.js';
import { fileIn } from './confine.js';
import { writeFileExclusive } from '../cache/writer.js';

export const DAEDALA_DIR = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
export const EXAMPLES_DIR = join(DAEDALA_DIR, 'examples');
// the order people meet them in: the starter first, then the five simulations, then the liquid bench
export const EXAMPLE_ORDER = ['hello', 'wind', 'growth', 'destruction', 'sand', 'erosion', 'liquid-lab'];

// The built-in examples: [{ name, title, description, dir, manifest }] in EXAMPLE_ORDER (others after, by name). A folder
// whose manifest is broken is left out here (its own tests report it).
export function builtinExamples(root = EXAMPLES_DIR) {
  let names = [];
  try { names = readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name); } catch { return []; }
  const out = [];
  for (const n of names) {
    const dir = join(root, n);
    if (!existsSync(join(dir, MANIFEST))) continue;
    try { const m = readManifest(dir).manifest; out.push({ name: m.name, title: m.title ?? m.name, description: m.description ?? '', dir, manifest: m }); } catch { /* broken: left out */ }
  }
  const rank = e => { const i = EXAMPLE_ORDER.indexOf(e.name); return i < 0 ? EXAMPLE_ORDER.length : i; };
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

// a linked git worktree (its .git is a file pointing at the main repository), not a main checkout or an installed package
const linkedWorktree = dir => { try { return statSync(join(dir, '.git')).isFile(); } catch { return false; } };
export const seedFile = () => join(daedalaHome(), 'examples.json');

// Register the examples not yet seeded in this home. add(dir, { via, kind }) is the registry's addProject (passed in, so
// this module does not import the registry). Returns the names it registered; never throws.
export function seedExamples(add, { root = EXAMPLES_DIR, env = process.env } = {}) {
  if (env.DAEDALA_EXAMPLES === '0' || env.DAEDALA_NO_REGISTER === '1') return [];
  if (env.DAEDALA_EXAMPLES !== '1' && linkedWorktree(DAEDALA_DIR)) return [];
  try {
    const file = seedFile();
    let state = { version: 1, seeded: {} };
    try { const s = JSON.parse(readFileSync(file, 'utf8')); if (s && typeof s.seeded === 'object') state = { version: 1, seeded: s.seeded }; } catch { /* first run */ }
    const done = new Set(Array.isArray(state.seeded[root]) ? state.seeded[root] : []), added = [];
    let changed = false;
    for (const ex of builtinExamples(root)) {
      if (done.has(ex.name)) continue;
      try { if (add(ex.dir, { via: 'example', kind: 'example' }).added) added.push(ex.name); } catch { continue; }
      done.add(ex.name); changed = true;
    }
    if (changed) {
      state.seeded[root] = [...done].sort();
      ensureHome();
      // (by an exclusive temporary file at a name no one can guess, renamed over it: never through a link)
      writeFileExclusive(fileIn(dirname(file), basename(file), { what: "The examples' record", box: null, real: false }), JSON.stringify(state, null, 1) + '\n', { real: true, mode: 0o600 });
    }
    return added;
  } catch { return []; }   // the examples are a convenience: never let them break a listing
}
