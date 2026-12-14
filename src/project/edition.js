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
//
// New projects (`daedala init`) and loose scene files in no project at all (`--allow-loose`) get the newest edition.
//
// An op declares an edition-dependent setting with `editions: { 2: value }` beside (or instead of) its `default`: the value
// of the highest edition at or below the project's; below the lowest listed, `default` (or the setting is left out).
import { dirname, resolve } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { findProjectRoot, readManifest } from './manifest.js';
import { trustRootOf } from './trust.js';

export const LATEST_EDITION = 2;
export const EDITIONS = Object.freeze({
  1: "Daedala 0.1's defaults.",
  2: 'Collisions and containment on: machine bodies collide as they are drawn, cloth and ropes collide with them both ways, liquid and sand are kept out of every body, small fast bodies get continuous collision, and runs are audited for parts passing through each other.',
});
export const isEdition = n => Number.isInteger(n) && n >= 1 && n <= LATEST_EDITION;

// The edition of the project holding `start` (a file or a folder): daedala.json's "edition", else 1 for any project
// (a manifest without the field, or a folder that is a project by other marks), else the newest (a loose file).
// { edition, root, from: 'manifest' | 'missing' | 'project' | 'loose' | 'override' }
export function editionAt(start) {
  if (override !== null) return { edition: override, root: null, from: 'override' };
  if (!start) return { edition: LATEST_EDITION, root: null, from: 'loose' };
  let dir = resolve(start);
  try { if (existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir); } catch { dir = dirname(dir); }
  const root = findProjectRoot(dir);
  if (root) {
    let raw = null;
    try { raw = readManifest(root).raw; } catch { /* a broken manifest: as if it had no edition (cooking it fails elsewhere) */ }
    return isEdition(raw?.edition) ? { edition: raw.edition, root, from: 'manifest' } : { edition: 1, root, from: 'missing' };
  }
  const other = trustRootOf(dir);
  return other ? { edition: 1, root: other, from: 'project' } : { edition: LATEST_EDITION, root: null, from: 'loose' };
}

// The default a setting's spec gives at an edition: editions[k] for the highest k <= edition, else spec.default.
export function editionDefault(spec, edition) {
  if (spec?.editions) {
    const ks = Object.keys(spec.editions).map(Number).filter(k => k <= edition).sort((a, b) => b - a);
    if (ks.length) return spec.editions[ks[0]];
  }
  return spec?.default;
}

// For `daedala project edition --set N --dry-run` and tests: graphs built while this is set take this edition.
let override = null;
export async function withEdition(edition, fn) {
  if (!isEdition(edition)) throw new Error(`withEdition: ${edition} is not an edition (1 to ${LATEST_EDITION})`);
  const prev = override; override = edition;
  try { return await fn(); } finally { override = prev; }
}
export const editionOverride = () => override;
