// The project registry: the Daedala projects this user works on, in <daedala home>/registry.json (see home.js), so tools
// and the console can list them. `daedala project add|remove|list|show|discover|tidy`; a cook or bake in a folder with a
// daedala.json adds its project on its own (DAEDALA_NO_REGISTER=1 turns that off).
//
// registry.json: { "version": 1, "projects": [{ "dir" (its real path), "name", "added" (ISO time), "via": "add" | "discover" |
// "cook" | "bake" | "tidy" | "example", "kind"? ("example" for Daedala's own examples) }] }
//
// Folders are stored as real paths (symbolic links resolved), so a project reached two ways is one entry. Git worktrees of a
// repository are one project: the main checkout is the entry, its worktrees are listed under it (read from the
// repository's files, no git process). A cook registers only a main checkout, never a worktree (it registers the main
// checkout's project instead, when it has one) or a temporary folder (unless Daedala's home is itself temporary, as in
// tests). `daedala project tidy` brings an older registry into line. Daedala's built-in examples are registered on their
// own, the first time the registry is listed (examples.js).
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { DaedalaError } from '../errors.js';
import { daedalaHome, ensureHome } from './home.js';
import { MANIFEST, findProjectRoot, readManifest } from './manifest.js';
import { confine, fileIn, inRealFolder, isInside, readJsonInOrNull, readPlainFile, readPlainRange, realish } from './confine.js';
import { rootReal, runBox } from './context.js';
import { ensureTrustMigrated } from './trust.js';
import { seedExamples } from './examples.js';
import { writeFileExclusive } from '../cache/writer.js';

export const registryFile = () => join(daedalaHome(), 'registry.json');
export const realDir = p => { const abs = resolve(p); try { return realpathSync.native(abs); } catch { return abs; } };

export function loadRegistry() {
  const file = registryFile();
  if (!existsSync(file)) return { version: 1, projects: [] };
  try {
    const r = JSON.parse(readFileSync(file, 'utf8'));
    return { version: 1, projects: Array.isArray(r.projects) ? r.projects.filter(p => p && typeof p.dir === 'string') : [] };
  } catch (e) {
    throw new DaedalaError('bad_registry', `${file} is not valid JSON: ${e.message}`, { hint: 'Fix or delete it; `daedala project discover --add` builds it again.' });
  }
}

// Written private (0600, in a 0700 home), marked "trust": 1 (a Daedala that keeps project trust wrote it). Before this
// version first writes it, the projects an older one registered are trusted (trust.js: the migration).
function saveRegistry(reg) {
  const file = registryFile();
  ensureHome();
  ensureTrustMigrated();
  // (by an exclusive temporary file at a name no one can guess, renamed over it: never through a link, never a temporary
  // file another writer shares; the home named from its setting and resolved here, the first time)
  writeFileExclusive(fileIn(dirname(file), basename(file), { what: 'The registry', box: null, real: false }), JSON.stringify({ version: 1, trust: 1, projects: reg.projects }, null, 1) + '\n', { real: true, mode: 0o600 });
}

// a project's name: its manifest's, else package.json's, else the folder's
function nameOf(dir) {
  try { return readManifest(dir).manifest.name; } catch { /* no manifest, or a broken one */ }
  const n = readJsonInOrNull(dir, 'package.json', { what: 'package.json' })?.name; if (typeof n === 'string' && n) return n;
  return basename(dir);
}

// ------------------------------------------------------------------ git: repositories and their worktrees
// A git pointer file (.git, HEAD, commondir, gitdir): a plain file of at most 64 kB, never a link, a pipe or a device
// (a project can put any of them in its folder: reading one must never wait, or take in a file it leads to)
// (its folders where they really are, and still those once it is open: confine.js inRealFolder, openPlainFile real)
const readText = f => { try { return readPlainFile(inRealFolder(f), { max: 65536, code: 'bad_git_file', what: 'A git file', real: true }).trim(); } catch { return null; } };
const branchOf = gitDir => { const h = readText(join(gitDir, 'HEAD')); if (!h) return null; const m = /^ref:\s*refs\/heads\/(.+)$/.exec(h); return m ? m[1] : `detached ${h.slice(0, 7)}`; };

// The repository a folder is in: { top (the checkout's folder), rel (the folder within it), gitDir, commonDir, branch,
// worktree (a linked worktree, not the main checkout), main (the main checkout's folder), checkout (its .git is a folder:
// a main checkout) }, or null outside git. Git's files are read as plain files of at most 64 kB (readText).
// box: an MCP server's root, for what is shown to an agent (a project's branch, its worktrees): a .git file that points
// outside it is not followed (no file there is read), and the folder is shown as in no repository. Trust (a worktree of a
// trusted project) asks without one: it shows nothing, and must not depend on who asks.
const inBox = (box, p) => { try { return isInside(rootReal(box), realish(p)); } catch { return false; } };
export function gitInfo(dir, { box = null } = {}) {
  const start = realDir(dir);
  let d = start;
  for (let i = 0; i < 64; i++) {
    const g = join(d, '.git');
    let st = null;
    try { st = lstatSync(g); } catch { /* not here */ }
    // git never makes .git a symbolic link: one that is (to another checkout's .git) makes this no checkout at all
    if (st?.isSymbolicLink()) return null;
    if (st) {
      let gitDir = g, linked = false;
      if (!st.isDirectory()) {
        const m = /^gitdir:\s*(.+)$/m.exec(readText(g) ?? '');
        if (!m) return null;
        gitDir = resolve(d, m[1].trim()); linked = true;
        if (box && !inBox(box, gitDir)) return null;
      }
      // (a commondir means something only in a linked worktree's git folder: a main checkout's .git folder has none, and
      // one put there would point the repository's worktree list at another folder)
      const commondir = linked ? readText(join(gitDir, 'commondir')) : null;
      const commonDir = commondir ? resolve(gitDir, commondir) : gitDir;
      if (box && !inBox(box, commonDir)) return null;
      // a linked worktree has a commondir; a submodule's .git file points at .git/modules/<name> with none: its own repo.
      // A .git file is only a pointer anyone can write: a worktree is one git made, checked both ways on real paths (its
      // gitdir is <common>/worktrees/<name>, and that folder's gitdir file points back at this .git); else this is no
      // checkout at all (project trust leans on it: a worktree of a trusted project is trusted)
      if (linked && commondir && !linkedBothWays(g, gitDir, commonDir)) return null;
      const worktree = linked && !!commondir;
      const main = basename(commonDir) === '.git' ? dirname(commonDir) : null;
      // checkout: a main checkout (its .git a folder in it), whose worktrees are listed from that folder; a .git file with no
      // commondir (a submodule, or a pointer anyone can write) is a repository of its own, with no worktrees listed
      return { top: d, rel: relative(d, start), gitDir, commonDir, branch: branchOf(gitDir), worktree: worktree && main !== d, main: worktree ? main : d, checkout: !linked };
    }
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

function linkedBothWays(dotGit, gitDir, commonDir) {
  try {
    // this .git is a plain file (not a link), and the worktree's entry points back at exactly it
    if (!lstatSync(dotGit).isFile()) return false;
    const cd = realpathSync.native(commonDir), gd = realpathSync.native(gitDir);
    if (!statSync(cd).isDirectory() || dirname(gd) !== join(cd, 'worktrees')) return false;
    const back = readText(join(gd, 'gitdir'));
    return !!back && realpathSync.native(resolve(gd, back)) === join(realpathSync.native(dirname(dotGit)), '.git');
  } catch { return false; }
}

// The worktrees of a repository (not the main checkout): [{ top, branch }]. Only worktrees git made: the repository's
// worktrees/ is a real folder of its git folder (not a link to another's), each entry a real folder in it, and the
// worktree's .git file and the entry point at each other (both ways, on real paths), so a folder a project names in a
// worktrees/<x>/gitdir file of its own is never taken for one of its worktrees. box: as gitInfo (none outside it is read).
const samePath = (a, b) => { try { return realpathSync.native(a) === realpathSync.native(b); } catch { return false; } };
export function worktreesOf(commonDir, { box = null } = {}) {
  const out = [], wdir = join(commonDir, 'worktrees');
  try { if (!lstatSync(wdir).isDirectory()) return out; } catch { return out; }
  let names = [];
  try { names = readdirSync(wdir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return out; }
  for (const n of names) {
    const gd = join(wdir, n), f = readText(join(gd, 'gitdir'));
    if (!f) continue;
    const dotGit = resolve(gd, f), top = dirname(dotGit);
    if (box && !inBox(box, top)) continue;
    const m = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? '');
    if (!m || !samePath(resolve(top, m[1].trim()), gd) || !linkedBothWays(dotGit, gd, commonDir)) continue;
    out.push({ top, branch: branchOf(gd) });
  }
  return out.sort((a, b) => a.top.localeCompare(b.top));
}

// a temporary folder: the system's temp folder, /tmp, macOS's /var/folders
// (DAEDALA_TEMP_ROOTS, colon-separated, replaces the list: for tests that need a temporary folder that is not temporary)
const TEMP_ROOTS = () => (process.env.DAEDALA_TEMP_ROOTS ? process.env.DAEDALA_TEMP_ROOTS.split(':').filter(Boolean).map(realDir) : [...new Set([realDir(tmpdir()), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'])]);
export const isTempDir = p => { const r = realDir(p); return TEMP_ROOTS().some(t => r === t || r.startsWith(t + sep)); };

// Register a folder. Returns { added, project }; adding one already there refreshes its name.
export function addProject(dir, { via = 'add', kind } = {}) {
  const abs = realDir(dir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new DaedalaError('not_found', `${abs} is not a folder.`, { hint: 'Give the folder of a project.' });
  const reg = loadRegistry(), name = nameOf(abs), had = reg.projects.find(p => realDir(p.dir) === abs);
  if (had) { if (had.name !== name || had.dir !== abs || (kind && had.kind !== kind)) { had.name = name; had.dir = abs; if (kind) had.kind = kind; saveRegistry(reg); } return { added: false, project: had }; }
  const project = { dir: abs, name, added: new Date().toISOString(), via, ...(kind ? { kind } : {}) };
  reg.projects.push(project);
  reg.projects.sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
  saveRegistry(reg);
  return { added: true, project };
}

// Find a registered project by folder or by name. A name several entries share is the main checkout's when only one of
// them is one (the others are its worktrees); otherwise an error that lists them.
export function findProject(ref, reg = loadRegistry()) {
  const abs = realDir(ref), byDir = reg.projects.find(p => p.dir === abs || realDir(p.dir) === abs);
  if (byDir) return byDir;
  let byName = reg.projects.filter(p => p.name === ref);
  if (byName.length > 1) { const mains = byName.filter(p => !gitInfo(p.dir)?.worktree); if (mains.length === 1) byName = mains; }
  if (byName.length > 1) throw new DaedalaError('ambiguous_project', `${byName.length} projects are named '${ref}'.`, { hint: `Give the folder instead: ${byName.map(p => p.dir).join(' or ')}.`, details: { dirs: byName.map(p => p.dir) } });
  return byName[0] ?? null;
}

export function removeProject(ref) {
  const reg = loadRegistry(), p = findProject(ref, reg);
  if (!p) throw new DaedalaError('not_registered', `No registered project is '${ref}'.`, { hint: 'Run `daedala project list` to see them.' });
  reg.projects = reg.projects.filter(x => x !== p);
  saveRegistry(reg);
  return p;
}

function describeEntry(p) {
  const e = { ...p, missing: !existsSync(p.dir), manifest: false };
  if (!e.missing && existsSync(join(p.dir, MANIFEST))) {
    e.manifest = true;
    try { const m = readManifest(p.dir).manifest; e.name = m.name; if (m.title) e.title = m.title; } catch (err) { e.problems = err.details?.problems ?? [{ path: '', message: err.message }]; }
  }
  return e;
}

// Every registered project, with what is true of it now: missing (its folder is gone), manifest (it has a daedala.json),
// problems (its manifest is broken), title, git ({ branch, worktree, main }) and worktrees: the other checkouts of its
// repository that hold the same project ({ dir, name, title?, branch, manifest, registered }). A registered worktree whose
// main checkout holds the project is listed under it, not on its own (`daedala project tidy` removes such entries).
// Daedala's built-in examples (kind 'example') are registered here the first time (examples.js).
// Through MCP (a box), only the projects inside the server's root are looked at: nothing of the others is read (nor are
// Daedala's examples registered then: the next listing outside a root does it).
export function listProjects({ box = runBox() } = {}) {
  if (!box) seedExamples(addProject);
  const reg = loadRegistry().projects, seen = new Set(), entries = [];
  for (const p of reg) { const r = realDir(p.dir); if (seen.has(r) || (box && !inBox(box, r))) continue; seen.add(r); entries.push(describeEntry({ ...p, dir: r })); }
  const registered = new Set(entries.map(e => e.dir));
  const info = new Map(entries.map(e => [e.dir, e.missing ? null : gitInfo(e.dir, { box })]));
  const folded = new Set();
  for (const e of entries) {
    const g = info.get(e.dir);
    if (g?.worktree && g.main) { const mainDir = join(g.main, g.rel); if (registered.has(mainDir)) folded.add(e.dir); }
  }
  const out = [];
  for (const e of entries) {
    if (folded.has(e.dir)) continue;
    const g = info.get(e.dir);
    if (g) {
      e.git = { branch: g.branch, worktree: g.worktree, ...(g.worktree ? { main: join(g.main, g.rel) } : {}) };
      // Daedala's own examples sit in Daedala's repository: its worktrees are Daedala's branches, not the example's
      if (!g.worktree && g.checkout && e.kind !== 'example') {
        const wts = [];
        for (const w of worktreesOf(g.commonDir, { box })) {
          const dir = join(w.top, g.rel);
          if (dir === e.dir || (!existsSync(join(dir, MANIFEST)) && !registered.has(dir))) continue;
          const d = describeEntry({ dir, name: nameOf(dir) });
          wts.push({ dir, name: d.name, ...(d.title ? { title: d.title } : {}), branch: w.branch, missing: d.missing, manifest: d.manifest, registered: registered.has(dir) });
        }
        if (wts.length) e.worktrees = wts;
      }
    }
    out.push(e);
  }
  return out;
}

// Bring the registry into line: one entry per real folder; a worktree whose main checkout holds the project replaced by
// the main checkout; temporary folders a cook registered removed (unless Daedala's home is temporary too). Returns what
// changed; dryRun changes nothing.
export function tidyRegistry({ dryRun = false } = {}) {
  const reg = loadRegistry(), keep = [], removed = [], added = [], seen = new Map();
  const tempHome = isTempDir(daedalaHome());
  for (const p of reg.projects) {
    const r = realDir(p.dir);
    if (seen.has(r)) { removed.push({ dir: p.dir, name: p.name, why: `the same folder as ${seen.get(r)}` }); continue; }
    const g = existsSync(r) ? gitInfo(r) : null;
    if (g?.worktree && g.main) {
      const mainDir = join(g.main, g.rel);
      if (existsSync(join(mainDir, MANIFEST))) {
        removed.push({ dir: p.dir, name: p.name, why: `a git worktree (branch ${g.branch ?? '?'}) of ${mainDir}: listed under it` });
        if (!seen.has(mainDir) && !reg.projects.some(x => realDir(x.dir) === mainDir)) { const m = { dir: mainDir, name: nameOf(mainDir), added: new Date().toISOString(), via: 'tidy' }; keep.push(m); added.push(m); seen.set(mainDir, mainDir); }
        continue;
      }
    }
    if (!tempHome && ['cook', 'bake'].includes(p.via) && isTempDir(r)) { removed.push({ dir: p.dir, name: p.name, why: 'a temporary folder a cook registered' }); continue; }
    seen.set(r, p.dir);
    keep.push({ ...p, dir: r });
  }
  const changed = removed.length || added.length || keep.some((p, i) => p.dir !== reg.projects[i]?.dir);
  if (!dryRun && changed) { keep.sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir)); saveRegistry({ projects: keep }); }
  return { dryRun, removed, added, kept: keep.length };
}

// The folder a command means: an explicit --project (a folder or a registered name), else the project holding cwd, else cwd.
export function resolveProjectDir(ref, cwd = process.cwd()) {
  if (ref) {
    if (existsSync(resolve(ref)) && statSync(resolve(ref)).isDirectory()) return findProjectRoot(realDir(ref)) ?? realDir(ref);
    const p = findProject(ref);
    if (!p) throw new DaedalaError('not_registered', `'${ref}' is neither a folder nor a registered project.`, { hint: 'Run `daedala project list`.' });
    return realDir(p.dir);
  }
  return findProjectRoot(cwd) ?? resolve(cwd);
}

// Auto-registration from cooks and bakes: once per folder per process, only a write when the folder is new, and only for
// a repository's main checkout (a worktree registers its main checkout's project, when that has one) outside temporary
// folders.
const checked = new Set();
export function ensureRegistered(dir, via = 'cook') {
  if (process.env.DAEDALA_NO_REGISTER === '1' || checked.has(dir)) return false;
  checked.add(dir);
  try {
    let target = realDir(dir);
    if (isTempDir(target) && !isTempDir(daedalaHome())) return false;
    const g = gitInfo(target);
    if (g?.worktree) {
      const mainDir = g.main ? join(g.main, g.rel) : null;
      if (!mainDir || !existsSync(join(mainDir, MANIFEST))) return false;
      target = mainDir;
    }
    if (loadRegistry().projects.some(p => p.dir === target || realDir(p.dir) === target)) return false;
    return addProject(target, { via }).added;
  } catch { return false; }   // the registry is a convenience: never let it break a cook
}
export const forgetRegistrationCache = () => checked.clear();

// ------------------------------------------------------------------ discovery
// Folders never searched: dependencies, version control, build output, caches, the user's Library, app bundles.
const SKIP = new Set(['node_modules', 'Library', 'dist', 'build', 'target', 'vendor', 'Pods', 'DerivedData', '__pycache__', 'venv', 'coverage', 'tmp', 'cache', 'caches', 'Caches', 'out', 'bower_components', 'site-packages']);
const SKIP_EXT = /\.(app|bundle|framework|xcassets|xcodeproj|photoslibrary|musiclibrary|tvlibrary|lproj|asar)$/i;
const SCENE = /export\s+default\s+graph\s*\(/;
const SCENE_EXT = /\.(ts|js|mjs)$/;

export const defaultRoots = () => [join(homedir(), 'Projects'), join(homedir(), 'github')].filter(d => existsSync(d));

// Find Daedala projects under the roots (default: ~/Projects and ~/github). A folder counts when it has a daedala.json,
// a package.json that depends on daedala, or a scenes/ folder whose files export graph(...). A project's own subfolders
// are not searched, nor dot folders and the folders in SKIP; copies of Daedala itself (package name 'daedala') are
// skipped. Symbolic links are followed only when they stay inside a root. Stops at maxDirs folders or timeMs.
// Inside an MCP root (a call's, or a process one started: context.js runBox), the root is searched by default, never
// ~/Projects and ~/github; a folder outside it (links followed) is refused ('outside_root') before anything is looked at,
// and no folder the search reaches leaves it.
export function discoverProjects(roots = [], { depth = 5, maxDirs = 50000, timeMs = 15000 } = {}) {
  const box = runBox();
  const asked = (roots.length ? roots : box ? [box] : defaultRoots()).map(r => resolve(r));
  if (box) for (const r of asked) if (!inBox(box, r)) throw new DaedalaError('outside_root', `The folder to search ${r} is outside this MCP server's root (${box}).`, { hint: `Search inside ${box}; to search elsewhere, the user runs \`daedala project discover\` in their terminal.` });
  const list = asked.filter(r => existsSync(r));
  const real = list.map(r => { try { return realpathSync.native(r); } catch { return r; } });
  const inside = p => real.some(r => p === r || p.startsWith(r + sep)) && (!box || isInside(box, p));
  const reg = loadRegistry(), registered = new Set(reg.projects.map(p => realDir(p.dir)));
  const found = [], visited = new Set(), t0 = performance.now();
  let dirs = 0, truncated = null, engines = 0;
  const visit = (dir, d) => {
    if (truncated) return;
    if (++dirs > maxDirs) { truncated = 'maxDirs'; return; }
    if (performance.now() - t0 > timeMs) { truncated = 'time'; return; }
    let rp; try { rp = realpathSync.native(dir); } catch { return; }
    if (visited.has(rp) || !inside(rp)) return;
    visited.add(rp);
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const names = new Set(entries.map(e => e.name)), reasons = [];
    let pkg = null;
    // its own package.json only (inside the folder, links followed; a plain file under 1 MB): confine.js
    if (names.has('package.json')) pkg = readJsonInOrNull(dir, 'package.json', { what: 'package.json', max: 1e6 });
    if (pkg?.name === 'daedala') { engines++; return; }   // Daedala itself (a checkout or worktree), not a project using it
    if (names.has(MANIFEST)) reasons.push({ why: 'manifest', detail: MANIFEST });
    const dep = pkg && ['dependencies', 'devDependencies', 'peerDependencies'].map(k => pkg[k]?.daedala).find(Boolean);
    if (dep) reasons.push({ why: 'dependency', detail: `package.json depends on daedala (${dep})` });
    if (names.has('scenes')) {
      let sdir = null;
      try { sdir = confine(dir, 'scenes'); } catch { /* a scenes folder that leads out of the folder: not looked in */ }
      const scenes = sdir ? sceneFiles(sdir) : [];
      if (scenes.length) reasons.push({ why: 'scenes', detail: `${scenes.length}${scenes.length >= 8 ? '+' : ''} scene file${scenes.length > 1 ? 's' : ''} export graph(...): ${scenes.slice(0, 3).map(f => `scenes/${f}`).join(', ')}` });
    }
    if (reasons.length) {
      let name = basename(dir);
      try { name = reasons[0].why === 'manifest' ? readManifest(dir).manifest.name : pkg?.name ?? name; } catch { /* broken manifest: the folder's name */ }
      // a git worktree whose main checkout holds the project is that project, on another branch
      const g = gitInfo(rp, { box }), main = g?.worktree && g.main ? join(g.main, g.rel) : null;
      found.push({ dir: rp, name, reasons, manifest: names.has(MANIFEST), registered: registered.has(rp), ...(g ? { branch: g.branch } : {}), ...(main && (!box || inBox(box, main)) && existsSync(join(main, MANIFEST)) ? { worktreeOf: main } : {}) });
      return;
    }
    if (d >= depth) return;
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP.has(e.name) || SKIP_EXT.test(e.name)) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) visit(p, d + 1);
      else if (e.isSymbolicLink()) {
        let t; try { t = realpathSync.native(p); } catch { continue; }
        if (inside(t) && statSync(t).isDirectory()) visit(p, d + 1);
      }
    }
  };
  for (const r of list) visit(r, 0);
  return { roots: list, found, scanned: { dirs: Math.min(dirs, maxDirs), ms: +(performance.now() - t0).toFixed(1), depth, truncated, skippedDaedalaCopies: engines } };
}

// up to 8 scene files (exporting graph(...)) at the top of a scenes folder or one level down; small files only
function sceneFiles(dir) {
  const out = [];
  const scan = (d, rel, level) => {
    let es; try { es = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (out.length >= 8) return;
      const p = join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isFile() && SCENE_EXT.test(e.name)) {
        try { const h = readPlainRange(inRealFolder(p), { bytes: 512e3, what: 'A scene file', real: true }); if (h.size < 512e3 && SCENE.test(h.buf.toString('utf8'))) out.push(r); } catch { /* unreadable */ }
      } else if (e.isDirectory() && level < 1 && !e.name.startsWith('.') && e.name !== 'node_modules') scan(p, r, level + 1);
    }
  };
  scan(dir, '', 0);
  return out;
}
