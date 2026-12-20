// Editions: a project says which edition of Daedala's defaults its scenes are written against, in daedala.json's
// "edition" (an integer), as Rust's editions and Go's `go` directive do. Upgrading Daedala never changes an existing
// project's results: an op setting whose default changed with an edition takes, when a scene leaves it out, the default
// of the scene's project's edition, and that resolved value is part of the node's cache key. A project moves to a newer
// edition only when its person asks (`daedala project edition --set N`), never by itself.
//
//   1  Daedala 0.1's defaults. A project whose daedala.json has no "edition", and a project with no daedala.json at all
//      (a folder Daedala counts as a project by its package.json, lockfile or registration), is edition 1.
//   2  Collisions and containment on: in the machine op, bodies collide as they are drawn (colliders made from each body's
//      drawn geometry), cloth and ropes collide with the bodies both ways, liquid and sand are kept out of every body in
//      their box, small fast bodies get continuous collision, and every run is audited for parts passing through each other.
//   3  The rigid op's and the machine's worlds in Rapier units of a centimetre (scale 100), with air drag from each body's
//      shape and the run's self-checks (energy, momentum, masses, lost motion); a rigid piece the collider builder refuses
//      fails the cook (strictColliders: below edition 3 it collides as Rapier's own hull of it, listed).
//
// New projects (`daedala init`) and loose scene files in no project at all (`--allow-loose`) get the newest edition.
//
// A scene's edition is its own project's: the nearest project holding it, as trust draws the line (project/trust.js
// trustRootOf). A project nested in another (a folder with its own daedala.json, package.json, lockfile or registration)
// is never the enclosing one's edition: with a daedala.json, that file's; without one, 1.
//
// Each graph has its edition, fixed when it is built: graph(name, build, { edition }) or loadGraph(file, { edition }) say it
// (`daedala project edition --set N --dry-run` builds the scenes at N that way); otherwise its scene's project's. One graph's
// edition never changes another's: a load's edition (asked for, or its scene's project's) holds for the scene it imports
// only (an async-local store with the rest of that load, project/loading.js; not a setting of the process).
//
// An op declares an edition-dependent setting with `editions: { 2: value }` beside (or instead of) its `default`: the value
// of the highest edition at or below the project's; below the lowest listed, `default` (or the setting is left out).
import { dirname, resolve } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { findProjectRoot, readManifest } from './manifest.js';
import { trustRootOf } from './trust.js';
import { realish } from './confine.js';
import { loadingNow, withLoading } from './loading.js';

export const LATEST_EDITION = 3;
export const EDITIONS = Object.freeze({
  1: "Daedala 0.1's defaults.",
  2: 'Collisions and containment on: machine bodies collide as they are drawn, cloth and ropes collide with them both ways, liquid and sand are kept out of every body, small fast bodies get continuous collision, and runs are audited for parts passing through each other.',
  3: "The rigid op's and the machine's worlds are in Rapier units of a centimetre (scale 100), with air drag from each body's shape and the run's self-checks (energy, momentum, masses, lost motion); a rigid piece the collider builder refuses fails the cook (strictColliders).",
});
export const isEdition = n => Number.isInteger(n) && n >= 1 && n <= LATEST_EDITION;

// The edition of the project holding `start` (a file or a folder): daedala.json's "edition", else 1 for any project
// (a manifest without the field, or a folder that is a project by other marks), else the newest (a loose file). The
// project is the nearest boundary (trustRootOf): a daedala.json further up, past a nested project's own marks, is not its.
// { edition, root, from: 'manifest' | 'missing' | 'project' | 'loose' }
export function editionAt(start) {
  if (!start) return { edition: LATEST_EDITION, root: null, from: 'loose' };
  let dir = resolve(start);
  try { if (existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir); } catch { dir = dirname(dir); }
  const root = findProjectRoot(dir), nearest = trustRootOf(dir);
  if (root && (!nearest || realish(root) === nearest)) {
    let raw = null;
    try { raw = readManifest(root).raw; } catch { /* a broken manifest: as if it had no edition (cooking it fails elsewhere) */ }
    return isEdition(raw?.edition) ? { edition: raw.edition, root, from: 'manifest' } : { edition: 1, root, from: 'missing' };
  }
  return nearest ? { edition: 1, root: nearest, from: 'project' } : { edition: LATEST_EDITION, root: null, from: 'loose' };
}

// The default a setting's spec gives at an edition: editions[k] for the highest k <= edition, else spec.default.
export function editionDefault(spec, edition) {
  if (spec?.editions) {
    const ks = Object.keys(spec.editions).map(Number).filter(k => k <= edition).sort((a, b) => b - a);
    if (ks.length) return spec.editions[ks[0]];
  }
  return spec?.default;
}

// The edition the load this code runs in builds its graph at (load-graph.js: the one it was asked for, else its scene's
// project's), held with the rest of that load in an async-local store (loading.js) for its own work only: two loads at
// once, or a load never awaited, cannot change another's edition, nor that of a graph built in code. null outside a load.
export function withEdition(edition, fn) {
  if (!isEdition(edition)) throw new Error(`withEdition: ${edition} is not an edition (1 to ${LATEST_EDITION})`);
  return withLoading({ edition }, fn);
}
export const editionOverride = () => loadingNow()?.edition ?? null;
