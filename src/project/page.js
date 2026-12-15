// A project's page as static files: the manifest's page block says how to build it ("build", a command run in the
// project's folder), where the build writes ("dist", a folder inside the project) and which file opens it ("entry", in
// dist; index.html when not given). The console serves dist at /view/<project>/ (view.js); `daedala build-page` builds it.
//
// The build is out of date when a file beside dist (in the folder holding it: web/ for web/dist, so web/src, web/*.html,
// web/vite.config.js and web/public, where bakes write their data) is newer than the built entry. A project whose declared
// outputs are all missing (a fresh copy of an example) is baked first.
import { spawn } from 'node:child_process';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { DaedalaError } from '../errors.js';
import { SKIP_DIRS, expandGlobs } from './glob.js';
import { hiddenPageSegment, readManifest } from './manifest.js';
import { daedalaFor } from './copy.js';
import { assertRunnable } from './trust.js';
import { confine } from './confine.js';
import { boxEnv } from './context.js';

const inside = (root, p) => p === root || p.startsWith(root + sep);
const WALK_LIMIT = 20000;

// The page block's static-file side: { build, dist (absolute), entry (relative to dist), entryFile } or null when the
// manifest declares no dist. Throws when dist or entry leaves the project (the manifest check refuses that too).
export function pageSpec(root, manifest) {
  const page = manifest?.page ?? {};
  if (typeof page.dist !== 'string' || !page.dist) return null;
  const dist = resolve(root, page.dist), entry = typeof page.entry === 'string' && page.entry ? page.entry.replace(/^\.?\/+/, '') : 'index.html';
  const entryFile = resolve(dist, entry);
  if (!inside(root, dist) || dist === root || !inside(dist, entryFile)) throw new DaedalaError('bad_manifest', `page.dist and page.entry must name a folder and a file inside ${root}.`, { hint: 'For example "dist": "web/dist", "entry": "index.html".' });
  // (never a dot folder or file, node_modules, .git or .daedala on the way: manifest.js refuses them, and so does this for
  // a manifest that did not go through it)
  const hidden = hiddenPageSegment(relative(root, dist)) ?? hiddenPageSegment(entry);
  if (hidden) throw new DaedalaError('bad_manifest', `page.dist and page.entry may not name '${hidden.slice(0, 64)}': a page is never served from a dot folder or file, node_modules, .git or .daedala.`, { hint: 'For example "dist": "web/dist", "entry": "index.html".' });
  return { build: typeof page.build === 'string' && page.build.trim() ? page.build : null, dist, entry, entryFile };
}

// the newest file under dir (skipping skip, node_modules, .git, .daedala and dot folders), at most WALK_LIMIT files
function newestUnder(dir, skip) {
  let best = 0, file = null, seen = 0, truncated = false;
  const walk = d => {
    if (truncated) return;
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && p !== skip) walk(p); }
      else if (e.isFile()) {
        if (++seen > WALK_LIMIT) { truncated = true; return; }
        try { const m = statSync(p).mtimeMs; if (m > best) { best = m; file = p; } } catch { /* gone */ }
      }
    }
  };
  walk(dir);
  return { mtime: best || null, file, truncated };
}

// Where a project's page stands. { viewable, reason?, build, dist, entry, built (ISO | null), newest (ISO | null),
// newestFile (relative), stale, outputs: { declared, found, missing }, needsBake, canBuild, bakes }.
export function pageStatus(root) {
  let manifest;
  try { manifest = readManifest(root).manifest; } catch (e) { return { viewable: false, reason: e.code === 'no_manifest' ? 'no_manifest' : 'bad_manifest', message: e.message }; }
  let spec;
  try { spec = pageSpec(root, manifest); } catch (e) { return { viewable: false, reason: 'bad_manifest', message: e.message }; }
  if (!spec) return { viewable: false, reason: 'no_dist', message: 'Its daedala.json has no page.dist: the folder its page builds into.', hint: 'Add "page": { "build": "npx vite build web", "dist": "web/dist" } to daedala.json.' };
  let built = null;
  try { const st = statSync(spec.entryFile); if (st.isFile()) built = st.mtimeMs; } catch { /* not built */ }
  // the sources: the folder holding dist (web/ for web/dist), or the project when dist sits at its root; walked where it
  // really is, only inside the project (or where a trusted project's person linked it): confine.js
  const src = dirname(spec.dist) === root ? root : dirname(spec.dist);
  let srcAt = null;
  try { srcAt = confine(root, src, { what: "The page's source folder", linked: true }); } catch { /* leads out: not looked in */ }
  const walked = srcAt ? newestUnder(srcAt, join(srcAt, relative(src, spec.dist))) : { mtime: null, file: null, truncated: false };
  const newest = { ...walked, file: walked.file ? join(src, relative(srcAt, walked.file)) : null };
  const declared = manifest.outputs ?? [];
  const found = declared.length ? expandGlobs(root, declared, { limit: WALK_LIMIT }).files.length : 0;
  const stale = !built || (newest.mtime !== null && newest.mtime > built + 1);
  return {
    viewable: true, build: spec.build, dist: relative(root, spec.dist).split(sep).join('/'), entry: spec.entry,
    built: built ? new Date(built).toISOString() : null, newest: newest.mtime ? new Date(newest.mtime).toISOString() : null,
    newestFile: newest.file ? relative(root, newest.file).split(sep).join('/') : null,
    stale, canBuild: !!spec.build, bakes: (manifest.bakes ?? []).length,
    outputs: { declared: declared.length, found }, needsBake: declared.length > 0 && found === 0 && (manifest.bakes ?? []).length > 0,
  };
}

// The declared outputs of a project, as real paths inside it (no dot folders, no node_modules): what the view may serve
// beside dist, so data baked after the last build is seen without building again.
export function outputFiles(root) {
  let manifest;
  try { manifest = readManifest(root).manifest; } catch { return []; }
  const declared = manifest.outputs ?? [];
  if (!declared.length) return [];
  return expandGlobs(root, declared, { limit: WALK_LIMIT }).files.filter(f => !f.split('/').some(s => s.startsWith('.')));
}

// The commands that make a project's page: [{ step: 'bake' | 'build', label, cmd, args, shell }], in order. bake:
// 'auto' (when every declared output is missing), true or false.
export function pageSteps(root, { bake = 'auto' } = {}) {
  const st = pageStatus(root);
  if (!st.viewable) throw new DaedalaError(st.reason === 'no_dist' ? 'no_page' : st.reason, st.message, { hint: st.hint });
  if (!st.canBuild) throw new DaedalaError('no_build', 'Its daedala.json has no page.build: the command that builds its page.', { hint: 'Add "build" to its page block, for example "npx vite build web".' });
  const steps = [];
  if (bake === true || (bake === 'auto' && st.needsBake)) {
    const copy = daedalaFor(root);
    steps.push(copy.cli
      ? { step: 'bake', label: 'daedala bake', cmd: `${copy.cli} bake`, args: [], shell: true }
      : { step: 'bake', label: 'daedala bake', cmd: process.execPath, args: [join(copy.dir, 'bin', 'daedala.js'), 'bake'], shell: false });
  }
  steps.push({ step: 'build', label: st.build, cmd: st.build, args: [], shell: true });
  return { status: st, steps };
}

// Run a project's page steps here, their output on stderr (stdout stays free for --json). Resolves with
// { ok, steps: [{ step, label, code, ms }], ms, status (after) }.
export async function buildPage(root, { bake = 'auto', onOutput = s => process.stderr.write(s), env = process.env } = {}) {
  const real = realpathSync.native(root);
  assertRunnable(real, { what: 'its page build' });
  const { steps } = pageSteps(real, { bake }), t0 = Date.now(), done = [];
  for (const s of steps) {
    const t = Date.now();
    const code = await new Promise(res => {
      // (through MCP, the server's root goes with it, and Daedala's run context as a preload, so the build's own code takes
      // the root before it runs: context.js boxEnv)
      const child = spawn(s.cmd, s.args, { cwd: real, env: { ...env, ...boxEnv(env) }, shell: s.shell, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', d => onOutput(String(d)));
      child.stderr.on('data', d => onOutput(String(d)));
      child.on('error', e => { onOutput(`${e.message}\n`); res(127); });
      child.on('close', c => res(c ?? 1));
    });
    done.push({ step: s.step, label: s.label, code, ms: Date.now() - t });
    if (code !== 0) return { ok: false, steps: done, ms: Date.now() - t0, failed: s.step, status: pageStatus(real) };
  }
  const status = pageStatus(real);
  if (!status.built) return { ok: false, steps: done, ms: Date.now() - t0, failed: 'build', missing: true, status };
  return { ok: true, steps: done, ms: Date.now() - t0, status };
}

