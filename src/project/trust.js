// Project trust: whose code runs on this machine. A project's scenes, its own plugins (plugins/, or the folder itself when
// its package.json says it is a plugin) and its manifest's commands (cli, bakes[].run, page.build, page.shot, page.run,
// page.dev) run only when this user has trusted the project, the way a plugin from elsewhere loads only when its files
// are trusted (plugins/lock.js). Until then a project can be listed, and its manifest and README read, but nothing of it
// is imported or run: not by the command line, not by the console, not through MCP.
//
// Trust is recorded in <daedala home>/projects.trust.json (mode 0600), by the project's real path, with a fingerprint of
// what it runs: the commands above as they are written, the addresses its page is opened at (page.preview and page.url,
// besides page.dev), its scene globs and the list of its own plugins. When that
// changes (a pull brings a new bake, or a plugin folder appears) the project is "changed" and runs nothing until it is
// trusted again. The fingerprint covers what runs, not the source of scenes and plugins, which are the project's code and
// change with every edit; and not what its commands run in turn (package.json scripts, a bundler's config).
//
//   trusted when made      `daedala init` (and init --manifest), once the person has seen what it runs and said yes
//   untrusted until asked  projects registered by `project add`, found by `project discover` (and discover --add),
//                          cloned or copied from elsewhere, and any project whose fingerprint changed since it was trusted
//   trusting               `daedala project trust <dir>` (it shows what will run first, then asks), or the console's
//                          dialog; every command that trusts shows its review and waits for a yes (cli/consent.js)
//   always trusted         Daedala's own folder (its built-in examples and test scenes), part of the install; a git
//                          worktree of a trusted project, while its fingerprint is the trusted one
//
// Migration: the first time this version needs the trust file (to read it, or before it first writes the registry) and
// finds none, every project in a registry an older Daedala wrote (and the git worktrees listed under them) is recorded as
// trusted: they were added on purpose before trust existed. A registry this version writes says so ("trust": 1), so a
// trust file deleted later is never refilled from projects that were found, not trusted.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DaedalaError } from '../errors.js';
import { daedalaHome, ensureHome } from './home.js';
import { MANIFEST, findProjectRoot } from './manifest.js';
import { gitInfo, loadRegistry, registryFile, worktreesOf } from './registry.js';
import { declaredSource, looseAllowed, rootReal, runBox } from './context.js';
import { confine, fileIn, forgetLinkedState, isInside, nameKey, readFileIn, readJsonInOrNull, realish, realPath } from './confine.js';
import { writeFileExclusive } from '../cache/writer.js';

export const TRUST_FILE = 'projects.trust.json';
export const projectTrustFile = () => join(daedalaHome(), TRUST_FILE);
// Daedala's own folder: what ships with it (examples, test scenes) is trusted as part of the install
const OWN = (() => { const p = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, ''); try { return realPath(p); } catch { return p; } })();
// where a path really is, the kernel's way, a path not there yet and a dangling link included (confine.js realish); a loop
// of links is a DaedalaError 'bad_link', which refuses whatever asked
const real = p => realish(p);
// What ships with Daedala: its own folder, and what is in its examples/ and test/ folders. A folder someone puts
// anywhere else inside a Daedala checkout is a project like any other, and so is a package installed under one of them
// (examples/<x>/node_modules/<pkg>, after an `npm install` in an example): what npm put there never shipped with Daedala.
const SHIPPED = ['examples', 'test'].map(d => join(OWN, d));
export const isBuiltin = dir => {
  let r;
  try { r = real(dir); } catch { return false; }
  if (r === OWN) return true;
  return SHIPPED.some(d => (r === d || r.startsWith(d + sep)) && !relative(OWN, r).split(sep).some(isNodeModules));
};
// a node_modules folder's name, as the file system would match it (confine.js nameKey: any case on macOS and Windows)
const isNodeModules = s => nameKey(s) === 'node_modules';

// The folder whose trust decides whether code at `start` (a file or a folder) may run: the deepest of
//   - the nearest folder above it with a daedala.json,
//   - the nearest with daedala.plugins.json or package.json,
//   - the registered project holding it (a project found by discovery may have no manifest at all),
//   - a folder trusted here that holds it,
//   - and, inside a node_modules folder, the installed package itself (node_modules/<name>, node_modules/@scope/<name>);
// null when there is none (a loose file: see assertRunnable). So a project nested in another (its own daedala.json,
// package.json or lockfile, or registered on its own) and a package installed under one are their own projects: the
// enclosing project's trust never covers them (its fingerprint never saw what they run).
const OTHER_MARKERS = ['daedala.plugins.json', 'package.json'];
export function trustRootOf(start) {
  if (!start) return null;
  // (where it really is, a file not there yet too: every folder above is then a real one, and so is every candidate)
  let dir = real(start);
  try { if (!statSync(dir).isDirectory()) dir = dirname(dir); } catch { dir = dirname(dir); }
  const manifest = findProjectRoot(dir);
  let marker = null;
  for (let d = dir; ; d = dirname(d)) {
    if (OTHER_MARKERS.some(m => existsSync(join(d, m)))) { marker = d; break; }
    if (dirname(d) === d) break;
  }
  let registered = null, vouched = null;
  const holds = r => dir === r || dir.startsWith(r + sep);
  try { for (const p of loadRegistry().projects) { const r = real(p.dir); if (holds(r) && (!registered || r.length > registered.length)) registered = r; } } catch { /* no registry */ }
  try { for (const r of Object.keys(readProjectTrust().projects)) if (holds(r) && (!vouched || r.length > vouched.length)) vouched = r; } catch { /* no trust store */ }
  // every candidate is a folder holding `dir` (real paths): the longest is the deepest
  return [manifest, marker, registered, vouched, packageFloor(dir)].filter(Boolean).map(real).sort((a, b) => b.length - a.length)[0] ?? null;
}

// The installed package a folder is in: the deepest node_modules/<name> (or node_modules/@scope/<name>) holding it, or the
// node_modules (or @scope) folder itself when it is that; null outside node_modules. What npm installed (with or without
// its scripts) is never the enclosing project's own code.
export function packageFloor(dir) {
  const parts = dir.split(sep), i = parts.findLastIndex(isNodeModules);
  if (i < 0) return null;
  let end = i + 1;
  if (parts.length > end) { end++; if (parts[end - 1].startsWith('@') && parts.length > end) end++; }
  return parts.slice(0, end).join(sep) || sep;
}

// The one check before Daedala imports or runs anything of a project: a scene, a project's own plugin, a manifest's
// command (a bake, a page build, a page shot). Decided on the real path, links followed:
//   - through MCP, it must be inside the server's root;
//   - inside a project (trustRootOf), that project must be trusted here (or ship with Daedala): requireTrusted;
//   - inside no project at all (a loose file): never through MCP or the console; on the command line only with
//     --allow-loose (or put it in a folder you trust: `daedala project trust <dir>`).
// via: who asks, as the front end declared it (context.js declaredSource); a program that imports Daedala itself (via
// null) is its author's, and is not checked here, unless it runs inside an MCP server's root: a process an MCP call
// started (a bake script, a page build) declares no front end but carries the root (context.js runBox), and is held to
// everything a call through MCP is (the root, the project's trust, no loose files). Returns the trust state, or null
// when nothing was checked.
export function assertRunnable(path, { via = declaredSource(), what = 'its code', box = runBox() } = {}) {
  if (!via && !box) return null;
  via ??= 'mcp';
  // where it really is (a file not there yet, under a link to somewhere else, is there), and the root the same way
  const at = real(path), b = box ? rootReal(box) : null;
  if (b && !isInside(b, at)) throw new DaedalaError('outside_root', `${at} is outside this MCP server's root (${box}), so it does not run.`, { hint: 'Paths through MCP, links followed, stay inside the root the user started `daedala mcp --root <dir>` with.' });
  const root = trustRootOf(at);
  // through MCP, the project that decides must be inside the root too: a project above the root neither vouches for what
  // is in it nor has its own files read to say why not (its fingerprint and review are never computed here)
  if (b && root && !isInside(b, root)) throw new DaedalaError('outside_root', `${at} belongs to the project ${root}, which is outside this MCP server's root (${box}), so it does not run.`, { hint: 'Start `daedala mcp --root <dir>` at the project (the folder with its daedala.json or package.json), or run it from the command line.' });
  if (root) return requireTrusted(root, { what });
  // (--allow-loose is the person's, on their command line: never inside an MCP root, a process a call started included)
  if (via === 'cli' && !b && looseAllowed()) return null;
  throw new DaedalaError('loose_file', `${at} is in no project, so ${what} does not run${via === 'cli' && !b ? ' unless you say so' : ''}.`, { hint: via === 'cli' && !b ? 'Run it anyway with --allow-loose, or trust the folder that holds it: `daedala project trust <dir>`.' : 'A file in no project never runs through MCP or the console: trust its folder in a terminal (`daedala project trust <dir>`) first.' });
}

// assertRunnable's answer without throwing, for a caller that marks what would be refused before anything is imported
// (the plugin loader's plan: a project's own plugins): null when it may run, else the DaedalaError. Unlike assertRunnable
// it always checks: a caller with no front end (a program that imports Daedala) is held to the command line's rules.
export function runnableProblem(path, opts = {}) {
  try { assertRunnable(path, { ...opts, via: opts.via ?? declaredSource() ?? 'cli' }); return null; } catch (e) { if (e instanceof DaedalaError) return e; throw e; }
}

// ------------------------------------------------------------------ the fingerprint: what a project runs
// the page's commands, and the addresses a page shot (and a thumbnail from the page) opens in a browser and fetches: a
// pulled change that points preview or url somewhere else is shown and asked about, as a new command is. (Appended, and
// added only when present: a project with neither keeps the fingerprint it had.) dist and entry are not here: they only
// choose which of the project's own files a browser is served, inside its real root, never dot files or folders,
// node_modules, .git or .daedala from the project's folder down, never a link out (console/view.js locatePageFile, and
// manifest.js refuses a dist or entry that names one); those files' contents are the project's code, which
// no fingerprint covers, so their folder's name would add nothing a change to the files themselves could not do.
const PAGE_COMMANDS = ['build', 'shot', 'run', 'dev', 'preview', 'url'];
const PLUGIN_EXT = ['.js', '.mjs', '.ts'];
// Daedala's own files in its home (the registry, for the migration)
const readHomeJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return undefined; } };
// A project's own file, for its fingerprint and review: where it really is, inside the project's real folder (links
// followed), a plain file of at most 4 MB (confine.js). Not boxed by an MCP root: what a project runs, and so whether it is
// trusted, never depends on who asks. A file that leads out of the project is never read: its fingerprint says so instead.
const MAX_OWN = 4 * 1024 * 1024;
function ownBytes(root, name) {
  try { return { bytes: readFileIn(root, name, { what: name, code: 'unreadable', max: MAX_OWN, box: null, encoding: null }) }; } catch (e) {
    const why = e?.details?.why === 'outside' ? 'a link out of the project' : e?.details?.why ?? 'unreadable';
    return { bytes: null, why };
  }
}
const ownJson = (root, name) => readJsonInOrNull(root, name, { what: name, max: MAX_OWN, box: null }) ?? undefined;
const parsedOrUndefined = text => { try { return JSON.parse(String(text)); } catch { return undefined; } };

// What runs in a project: [{ kind: 'cli' | 'bake' | 'page' | 'scenes' | 'plugin' | 'manifest', label, value }], in a
// fixed order, and its hash. Read straight from the files (a manifest that does not pass its checks still has a
// fingerprint: nothing of it runs anyway). overlay: files a command is about to write, by their path in the project
// ({ 'daedala.json': text, 'plugins/x/index.js': text, ... }): the fingerprint the project will have once they are written,
// for the review a person reads before anything is (trustPreview).
export function fingerprint(dir, { overlay } = {}) {
  const root = real(dir), items = [];
  const mf = join(root, MANIFEST), over = name => (overlay && Object.hasOwn(overlay, name) ? { bytes: Buffer.from(String(overlay[name])) } : null);
  if (over(MANIFEST) || existsSync(mf)) {
    const { bytes, why } = over(MANIFEST) ?? ownBytes(root, MANIFEST);
    let m;
    try { m = bytes === null ? undefined : JSON.parse(bytes.toString('utf8')); } catch { m = undefined; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      // its own bytes when it is the project's own file; otherwise only why it was not read (never a file elsewhere)
      items.push({ kind: 'manifest', label: MANIFEST, value: bytes === null ? `unreadable (${why})` : `unreadable (${createHash('sha256').update(bytes).digest('hex').slice(0, 12)})` });
    } else {
      if (m.cli !== undefined) items.push({ kind: 'cli', label: 'cli', value: String(m.cli) });
      if (Array.isArray(m.bakes)) for (const b of m.bakes) items.push({ kind: 'bake', label: `bake ${String(b?.name ?? '?')}`, value: String(b?.run ?? '') });
      if (m.page && typeof m.page === 'object') for (const k of PAGE_COMMANDS) if (m.page[k] !== undefined) items.push({ kind: 'page', label: `page.${k}`, value: String(m.page[k]) });
      const scenes = m.scenes === undefined ? ['scenes/**/*.ts'] : typeof m.scenes === 'string' ? [m.scenes] : Array.isArray(m.scenes) ? m.scenes.map(String) : [String(m.scenes)];
      items.push({ kind: 'scenes', label: 'scenes', value: scenes.join(', ') });
    }
  }
  // the project's own plugins, as the plugin loader finds them (plugins/load.js planFor)
  const pkg = over('package.json') ? parsedOrUndefined(overlay['package.json']) : ownJson(root, 'package.json');
  if (pkg && typeof pkg === 'object' && pkg.name !== 'daedala' && (/^(@[^/]+\/)?daedala-plugin-/.test(String(pkg.name ?? '')) || pkg.daedala?.plugin)) items.push({ kind: 'plugin', label: 'plugin (this folder)', value: `package.json: ${typeof pkg.daedala?.plugin === 'string' ? pkg.daedala.plugin : pkg.name}` });
  // (a plugins/ folder that leads out of the project is not listed: the plugin loader loads nothing from it)
  let names = [], linkOut = false;
  try {
    if (statSync(join(root, 'plugins')).isDirectory()) {
      let pdir = null;
      try { pdir = confine(root, 'plugins', { box: null }); } catch { linkOut = true; items.push({ kind: 'plugin', label: 'plugins/', value: 'a link out of the project (nothing in it loads)' }); }
      if (pdir) names = readdirSync(pdir, { withFileTypes: true });
    }
  } catch { /* none */ }
  // (what the overlay puts in plugins/: a folder for plugins/<name>/..., a file for plugins/<name>, beside what is there)
  if (overlay && !linkOut) {
    for (const k of Object.keys(overlay)) {
      const s = k.split('/');
      if (s[0] !== 'plugins' || s.length < 2 || !s[1] || names.some(e => e.name === s[1])) continue;
      const folder = s.length > 2;
      names.push({ name: s[1], isFile: () => !folder, isDirectory: () => folder, isSymbolicLink: () => false });
    }
  }
  for (const e of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
    if (e.isFile() && !PLUGIN_EXT.includes(extname(e.name))) continue;
    if (!e.isFile() && !e.isDirectory() && !e.isSymbolicLink()) continue;
    items.push({ kind: 'plugin', label: `plugin plugins/${e.name}`, value: `plugins/${e.name}${e.isSymbolicLink() ? ' (a link)' : ''}` });
  }
  const hash = createHash('sha256').update(JSON.stringify(items.map(i => [i.kind, i.label, i.value]))).digest('hex');
  return { root, items, hash };
}

// What changed between two fingerprints' items: labels added, removed, changed.
export function fingerprintChanges(before = [], after = []) {
  const b = new Map(before.map(i => [i.label, i.value])), a = new Map(after.map(i => [i.label, i.value]));
  return {
    added: [...a.keys()].filter(k => !b.has(k)),
    removed: [...b.keys()].filter(k => !a.has(k)),
    changed: [...a.keys()].filter(k => b.has(k) && b.get(k) !== a.get(k)),
  };
}

// ------------------------------------------------------------------ the store
// (0600 in the 0700 home, by an exclusive temporary file at a name no one can guess, renamed over the store: never through
// a link, never a temporary file another writer shares; the home named from its setting and resolved here, the first time)
function writePrivate(file, obj) {
  ensureHome();
  writeFileExclusive(fileIn(dirname(file), basename(file), { what: 'The trust store', box: null, real: false }), JSON.stringify(obj, null, 1) + '\n', { real: true, mode: 0o600 });
}

// The trust store: { version, migrated, projects: { <real path>: { hash, items, at, via } } } (projects has no prototype).
export function readProjectTrust() {
  const file = projectTrustFile();
  if (!existsSync(file)) ensureTrustMigrated();
  let t;
  try { t = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    if (e?.code === 'ENOENT') return { version: 1, migrated: null, projects: Object.create(null) };   // a read-only home
    throw new DaedalaError('bad_trust_store', `${file} is not valid JSON: ${e.message}`, { hint: 'Move it aside; every project then needs trusting again (`daedala project trust <dir>`).' });
  }
  const projects = Object.create(null);
  if (t && typeof t.projects === 'object' && t.projects && !Array.isArray(t.projects)) {
    // (each folder in the canonical form trust is looked up by: a folder trusted under another spelling of its name, on a
    // volume that ignores case, is still that folder; its own record wins over another spelling's)
    for (const [k, v] of Object.entries(t.projects)) {
      if (!v || typeof v !== 'object' || typeof v.hash !== 'string') continue;
      let c = k;
      try { c = realish(k); } catch { /* a loop of links: kept as written */ }
      if (c === k || !Object.hasOwn(projects, c)) projects[c] = v;
    }
  }
  return { version: 1, migrated: t?.migrated ?? null, projects };
}

// Make the trust file if there is none, trusting the projects of a registry an older Daedala wrote (and their worktrees).
// The registry calls this before it writes (registry.js), so a project this version registers is never swept in. Returns
// whether it made the file.
export function ensureTrustMigrated() {
  const file = projectTrustFile();
  if (existsSync(file)) return false;
  const projects = Object.create(null), at = new Date().toISOString();
  const reg = readHomeJson(registryFile());
  if (reg && Array.isArray(reg.projects) && reg.trust === undefined) {
    const record = dir => { try { if (!existsSync(dir)) return; const f = fingerprint(dir); projects[f.root] = { hash: f.hash, items: f.items, at, via: 'migration' }; } catch { /* unreadable: left untrusted */ } };
    for (const p of reg.projects) {
      if (!p || typeof p.dir !== 'string') continue;
      record(p.dir);
      // the worktrees the console lists under it: other checkouts of its repository that hold the project
      const g = existsSync(p.dir) ? gitInfo(p.dir) : null;
      if (g && !g.worktree && g.checkout) for (const w of worktreesOf(g.commonDir)) { const d = join(w.top, g.rel); if (existsSync(join(d, MANIFEST))) record(d); }
    }
  }
  try { writePrivate(file, { version: 1, migrated: at, projects }); } catch { return false; }
  return true;
}

// Record that this user trusts this project as it is now. via: 'init' | 'trust' | 'plugin new' | ... A command line calls
// this only once the person said yes to what it showed (cli/consent.js), and passes what it showed as expect ({ hash,
// items }: projectTrust's or trustPreview's): a project whose fingerprint is no longer that (a pull while the question
// was open) is not trusted ('project_changed').
export function trustProject(dir, { via = 'trust', expect } = {}) {
  const f = fingerprint(dir), t = readProjectTrust();
  if (expect && f.hash !== expect.hash) {
    const c = fingerprintChanges(expect.items ?? [], f.items);
    throw new DaedalaError('project_changed', `${f.root} changed while its review was shown (${changesText(c)}), so it was not trusted: what it runs now is not what you saw.`, { hint: 'Run the command again to see what it runs now.', details: { changes: c } });
  }
  t.projects[f.root] = { hash: f.hash, items: f.items, at: new Date().toISOString(), via };
  writePrivate(projectTrustFile(), { version: 1, migrated: t.migrated, projects: t.projects });
  forgetLinkedState();   // what confine.js remembered of this project's links answers again from the new trust
  return projectTrust(f.root, { store: t });
}

// Where a project stands: { root, state, trusted, items, hash, at?, via?, changes? }. state: 'builtin' (Daedala's own),
// 'trusted', 'untrusted' (never trusted here) or 'changed' (trusted, but what it runs is not what was trusted).
export function projectTrust(dir, { store } = {}) {
  const root = real(dir);
  if (isBuiltin(root)) { const f = fingerprint(root); return { root, state: 'builtin', trusted: true, items: f.items, hash: f.hash }; }
  const f = fingerprint(root), t = store ?? readProjectTrust();
  let rec = Object.hasOwn(t.projects, root) ? t.projects[root] : null, via = rec?.via;
  // a git worktree of a trusted project, while it runs what the main checkout was trusted to run
  if (!rec) {
    const g = gitInfo(root);
    if (g?.worktree && g.main) {
      const main = real(join(g.main, g.rel)), m = Object.hasOwn(t.projects, main) ? t.projects[main] : null;
      if (m && m.hash === f.hash) { rec = m; via = 'worktree'; }
    }
  }
  const base = { root, items: f.items, hash: f.hash };
  // one of a trusted project's own plugins (plugins/<name>, a folder with a package.json of its own): its project's trust
  // covers it, since the project's fingerprint lists it; not one with a daedala.json of its own (a project in its own right,
  // whose commands that fingerprint never listed)
  // (the folder holding it is that project's plugins/ folder itself, as the file system resolves the name: on a volume that
  // ignores case a folder spelt Plugins is it, on one that does not it is another folder)
  if (!rec && nameKey(basename(dirname(root))) === 'plugins' && !existsSync(join(root, MANIFEST)) && ownPluginsFolder(dirname(root))) {
    const project = dirname(dirname(root)), pt = projectTrust(project, { store: t });
    if (pt.trusted && pt.items.some(i => i.kind === 'plugin' && i.value.startsWith(`plugins/${basename(root)}`))) return { ...base, state: 'trusted', trusted: true, at: pt.at, via: `its project (${project})` };
  }
  if (!rec) return { ...base, state: 'untrusted', trusted: false };
  if (rec.hash !== f.hash) return { ...base, state: 'changed', trusted: false, at: rec.at, via, changes: fingerprintChanges(rec.items, f.items) };
  return { ...base, state: 'trusted', trusted: true, at: rec.at, via };
}

const ownPluginsFolder = dir => { try { return realish(join(dirname(dir), 'plugins')) === dir; } catch { return false; } };

// The review a person reads before trusting (the CLI prints it, the console's dialog lists it). scripts: the package.json
// scripts its commands run (`npm run <name>`, with npm's pre and post scripts), which are what really runs.
export function trustReview(dir, state = projectTrust(dir), { overlay } = {}) {
  let name = state.root.split(/[\\/]/).pop();
  const m = overlay && Object.hasOwn(overlay, MANIFEST) ? parsedOrUndefined(overlay[MANIFEST]) : ownJson(state.root, MANIFEST);
  if (m && typeof m.name === 'string') name = m.name;
  const scripts = npmScripts(state.items, overlay && Object.hasOwn(overlay, 'package.json') ? parsedOrUndefined(overlay['package.json']) : ownJson(state.root, 'package.json'));
  return { dir: state.root, name, state: state.state, trusted: state.trusted, items: state.items, ...(state.at ? { at: state.at } : {}), ...(state.via ? { via: state.via } : {}), ...(state.changes ? { changes: state.changes } : {}), ...(scripts ? { scripts } : {}) };
}
function npmScripts(items, pkg) {
  const all = pkg && typeof pkg.scripts === 'object' && pkg.scripts && !Array.isArray(pkg.scripts) ? pkg.scripts : {}, out = {};
  for (const i of items) {
    const k = /^npm run(?:-script)? ([A-Za-z0-9:._@/-]+)/.exec(i.kind === 'scenes' || i.kind === 'plugin' ? '' : i.value)?.[1];
    if (k) for (const s of [`pre${k}`, k, `post${k}`]) if (Object.hasOwn(all, s)) out[s] = String(all[s]);
  }
  return Object.keys(out).length ? out : undefined;
}

// The review of a project as it will be once a command writes overlay (files by their path in the project: init's,
// init --manifest's daedala.json, plugin new's folder), for the person to read before anything is written. Its state is
// against what is trusted here now: 'untrusted', 'changed' (trusted now, and this changes what it runs: changes), or
// 'trusted' (nothing that runs changes). preview: true; hash: the fingerprint it will have, which trustProject's expect
// takes once the files are written.
export function trustPreview(dir, { overlay } = {}) {
  const now = projectTrust(dir), f = fingerprint(dir, { overlay });
  const state = now.state === 'builtin' ? 'builtin' : !now.trusted ? 'untrusted' : f.hash === now.hash ? 'trusted' : 'changed';
  const s = { root: f.root, state, trusted: false, items: f.items, ...(now.trusted ? { at: now.at, via: now.via } : {}), ...(state === 'changed' ? { changes: fingerprintChanges(now.items, f.items) } : {}) };
  return { ...trustReview(dir, s, { overlay }), hash: f.hash, preview: true };
}

// A one-line summary of what changed, for messages.
export const changesText = c => (c ? ['added', 'removed', 'changed'].map(k => (c[k].length ? `${k} ${c[k].join(', ')}` : '')).filter(Boolean).join('; ') || 'what it runs' : '');

// Throw unless the project may run: 'project_untrusted' (never trusted here) or 'project_changed'. what: what was about
// to run, for the message ('its scenes', 'bake x', ...). details.trust is the review.
export function requireTrusted(dir, { what = 'its code' } = {}) {
  const s = projectTrust(dir);
  if (s.trusted) return s;
  const review = trustReview(dir, s), cmd = `daedala project trust ${quotePath(s.root)}`;
  if (s.state === 'changed') throw new DaedalaError('project_changed', `${review.name} (${s.root}) changed since you trusted it (${changesText(s.changes)}), so ${what} will not run until you trust it again.`, { hint: `See what it runs and trust it: ${cmd} (or in the console). If you made the change yourself, that is all it takes.`, details: { trust: review } });
  throw new DaedalaError('project_untrusted', `${review.name} (${s.root}) is not trusted on this machine, so ${what} will not run.`, { hint: `See what it runs, then trust it: ${cmd} (or in the console). A project you made with daedala init is trusted already; one added with daedala project add is only registered.`, details: { trust: review } });
}
// a path as a shell reads it back, for a command a message suggests
export const quotePath = p => (/^[A-Za-z0-9_\-+=.,/:@]+$/.test(String(p)) ? String(p) : `'${String(p).replace(/'/g, `'\\''`)}'`);

// The review as lines of text (the CLI). What a project wrote (its name, labels, commands, scripts) is shown as plain
// text: a control character, or one that reorders or hides text, is shown as its \u code, so no value can draw lines of
// the review that are not there or hide what is.
export function reviewLines(r) {
  const when = String(r.at ?? '').slice(0, 16).replace('T', ' ');
  const L = [`${r.name}  ${r.dir}`];
  L.push(`  status   ${r.state === 'builtin' ? "Daedala's own: trusted as part of the install" : r.state === 'trusted' ? `trusted ${when}${r.via ? ` (${r.via})` : ''}` : r.state === 'changed' ? (r.preview ? `trusted ${when}; this changes what it runs: ${changesText(r.changes)}` : `CHANGED since trusted ${when}: ${changesText(r.changes)}`) : r.preview ? 'not trusted here yet' : 'NOT trusted on this machine'}`);
  if (!r.items.length) L.push('  runs     nothing declared (no daedala.json commands, scenes or plugins)');
  else {
    L.push('  runs');
    const w = Math.max(...r.items.map(i => plainText(i.label).length));
    for (const i of r.items) L.push(`    ${plainText(i.label).padEnd(w)}  ${i.value}`);
  }
  if (r.scripts) {
    L.push('  npm scripts those commands run (package.json)');
    const w = Math.max(...Object.keys(r.scripts).map(k => plainText(k).length));
    for (const [k, v] of Object.entries(r.scripts)) L.push(`    ${plainText(k).padEnd(w)}  ${v}`);
  }
  L.push('  Trusting it lets its scenes, its plugins and these commands run here with your access to your files.');
  return L.map(plainText);
}
// A line of text with every control character (line breaks, escape sequences) and every character that reorders or hides
// text (bidirectional overrides and isolates, zero-width marks) shown as \u followed by its code.
const esc = n => `\\u{${n.toString(16)}}`;
const HIDDEN = new RegExp(`[${[[0x00, 0x1f], [0x7f, 0x9f], [0xad], [0x61c], [0x180e], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff], [0xfff9, 0xfffb]].map(([a, b = a]) => `${esc(a)}-${esc(b)}`).join('')}]`, 'gu');
export const plainText = s => String(s).replace(HIDDEN, ch => `\\u${ch.codePointAt(0).toString(16).padStart(4, '0')}`);
