// Finding and loading a project's plugins. A project's root is the nearest folder holding daedala.plugins.json,
// daedala.json or package.json. Its plugins come from:
//
//   self      the root itself, when its package.json says it is a Daedala plugin (developing a plugin in its own repo)
//   project   each folder (or .js/.mjs/.ts file) in the root's plugins/: the project's own code, like its scenes, so it
//             loads without a trust step
//   git, npm, path   the entries of daedala.plugins.json: code from elsewhere, loaded only when its files hash to what the
//             lockfile pins and this user has trusted that hash (see lock.js)
//
// npm dependencies that are Daedala plugins (named daedala-plugin-*, or "daedala": { "plugin": true } in their package.json)
// but are not in the lockfile are found and reported, never loaded: `daedala plugin add <name>` reviews and trusts one.
//
// Plugin code imports 'daedala' and 'three'; those always resolve to the copies running here, wherever the plugin lives
// (a plugin with its own copy would make Geometry a different class). Pages and scripts import a plugin's page modules as
// 'daedala:<plugin>/solvers/<name>' (and nodes/); in Node that resolves through the active set, in Vite through
// daedala/vite.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, extname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DaedalaError } from '../errors.js';
import { satisfies } from '../project/semver.js';
import { definePlugin, PLUGIN, PLUGIN_NAME } from './define.js';
import { activeSet, getCoreSet, setActiveSet, isDefaultActive } from './set.js';
import { assertRunnable, projectTrust, changesText, runnableProblem } from '../project/trust.js';
import { rootReal, runBox } from '../project/context.js';
import { loadingNow, inSealedLoad } from '../project/loading.js';
import { LATEST_EDITION } from '../project/edition.js';
import { confine, namedIn, nameKey, readJsonInOrNull, realish, realPath } from '../project/confine.js';
import { SKIP_DIRS, hashPlugin, isTrusted, readLock, readManifestPlugins, readTrust, LOCKFILE, storePathFor, storeSubdir } from './lock.js';

const SELF_URL = new URL('../index.js', import.meta.url).href;
export const DAEDALA_ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
export const DAEDALA_VERSION = JSON.parse(readFileSync(join(DAEDALA_ROOT, 'package.json'), 'utf8')).version;
const ENTRY_NAMES = ['index.js', 'index.mjs', 'index.ts', 'plugin.js', 'plugin.mjs', 'plugin.ts'];
const FILE_EXT = ['.js', '.mjs', '.ts'];

// ------------------------------------------------------------------ module resolution
const pluginRoots = new Set();   // file URLs (ending in /) of folders holding plugin code
// Plugins pinned by a hash (git, npm, path): their real folder (or, for a one-file plugin, the file), to keep them from
// importing what the hash does not cover (lock.js): a file outside their folder (for a one-file plugin, any file but
// itself), or a module in their .git, .daedala or out folders. What they may import besides their own hashed files:
// Daedala itself (and three, through it) and npm dependencies (a path through a node_modules folder), which are outside
// the hash by design.
const pinnedRoots = [];
// what the integrity hash leaves out (lock.js SKIP_DIRS: .git, node_modules, .daedala, out, .DS_Store), one set for every check
// (a folder's name as the file system would match it: on macOS and Windows OUT is out; confine.js namedIn)
const UNHASHED = SKIP_DIRS;
const unhashedPath = rel => rel.split(sep).some(s => namedIn(UNHASHED, s));
const isNodeModules = s => nameKey(s) === 'node_modules';
let hooked = false;
export function installHooks() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(spec, ctx, next) {
      // (the set of the load resolving this import, when one is: these hooks run in the import's own async context)
      // A page module named this way is one the set declares, inside its own plugin's folder and, for a pinned plugin,
      // a file its hash covers (confinedResolver, when the set was made): a pinned plugin importing one reaches what the
      // project chose to run, as a scene does, and its own imports are checked against its own plugin (checkPinnedImport)
      if (spec.startsWith('daedala:')) {
        const m = activeSet()?.module(spec.slice(8));
        if (m) return { url: pathToFileURL(m.file).href, shortCircuit: true, format: undefined };
        throw new DaedalaError('unknown_module', `There is no page module '${spec.slice(8)}' in the active plugins.`, { hint: "Page modules are 'daedala:<plugin>/solvers/<name>' or 'daedala:<plugin>/nodes/<name>'; `daedala plugin show <plugin>` lists them. In a script, call `await usePlugins()` first." });
      }
      if ((spec === 'daedala' || spec.startsWith('daedala/') || spec === 'three' || spec.startsWith('three/')) && ctx.parentURL && inPluginRoot(ctx.parentURL)) {
        return next(spec, { ...ctx, parentURL: SELF_URL });
      }
      const r = next(spec, ctx);
      if (pinnedRoots.length && ctx.parentURL?.startsWith('file:') && r?.url?.startsWith('file:')) checkPinnedImport(r.url, ctx.parentURL, spec);
      return r;
    },
  });
}
const inPluginRoot = url => { for (const r of pluginRoots) if (url.startsWith(r)) return true; return false; };
function addRoot(dir, kind) {
  const d = statSync(dir).isDirectory() ? dir : dirname(dir);
  for (const p of new Set([d, safeReal(d)])) if (p) pluginRoots.add(pathToFileURL(p).href.replace(/\/?$/, '/'));
  if (['git', 'npm', 'path'].includes(kind)) {
    const real = safeReal(dir);
    if (real && !pinnedRoots.some(x => x.path === real)) pinnedRoots.push({ path: real, file: statSync(real).isFile() });
  }
}
const safeReal = p => { try { return realPath(p); } catch { return null; } };
// is this path (links followed as far as it exists) outside the MCP server's root?
// (a path whose links do not resolve, a loop, is outside: refused)
const outsideBox = (box, p) => { try { return !isInside(rootReal(box), realish(p)); } catch { return true; } };
const isInside = (root, p) => { const r = relative(root, p); return r === '' || (!!r && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };
// A module a pinned plugin's code imports must be one its hash covers, Daedala's own, or an npm dependency.
let daedalaReal = null;
// (an npm dependency is a bare name, 'x' or '@s/x', that Node found in a node_modules folder: a relative or absolute path
// through some node_modules folder is not one)
const bareSpec = s => typeof s === 'string' && !/^(\.{1,2}(\/|$)|\/|[A-Za-z][A-Za-z0-9+.-]*:)/.test(s);
function checkPinnedImport(url, parentURL, spec) {
  let file, parent;
  try { file = realPath(fileURLToPath(url)); parent = realPath(fileURLToPath(parentURL)); } catch { return; }
  daedalaReal ??= safeReal(DAEDALA_ROOT) ?? DAEDALA_ROOT;
  const elsewhereOk = isInside(daedalaReal, file) || (bareSpec(spec) && file.split(sep).includes('node_modules'));
  for (const root of pinnedRoots) {
    if (root.file) {
      // a one-file plugin: its hash is that file alone
      if (parent === root.path && file !== root.path && !elsewhereOk) throw unhashed(file, root.path);
      continue;
    }
    if (!isInside(root.path, parent)) continue;
    // inside its folder: a file its hash covers; one in node_modules only as an npm dependency (a bare name), never one
    // in .git, .daedala, out or .DS_Store
    if (isInside(root.path, file)) {
      const segs = relative(root.path, file).split(sep);
      if (segs.some(s => namedIn(UNHASHED, s) && !isNodeModules(s)) || (segs.some(isNodeModules) && !bareSpec(spec))) throw unhashed(file, root.path);
      continue;
    }
    // outside its folder: a file its hash never saw (../helper.js, a path elsewhere, the rest of a repository's checkout)
    if (!elsewhereOk) throw unhashed(file, root.path);
  }
}
const unhashed = (file, root) => new DaedalaError('plugin_unhashed_import', `A pinned plugin (${root}) imports ${file}, which its integrity hash does not cover.`, { hint: 'A plugin from elsewhere may import only its own hashed files (nothing outside its folder, nor its .git, .daedala or out folders; for a one-file plugin, nothing but itself), its npm dependencies, daedala and three.' });

// ------------------------------------------------------------------ finding things
const MARKERS = [LOCKFILE, 'daedala.json', 'package.json'];
export function findRoot(start) {
  if (!start) return null;
  let dir = resolve(start);
  try { if (!statSync(dir).isDirectory()) dir = dirname(dir); } catch { dir = dirname(dir); }
  const top = parsePath(dir).root;
  for (;;) {
    if (MARKERS.some(m => existsSync(join(dir, m)))) return dir;
    if (dir === top) return null;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// The project (or plugin) folder a command works on through MCP may not be outside the server's root: null then, as for no
// project at all (a project above the root lends it no plugins). Every reader of a project's plugins starts here.
export function pluginRootOf(start, { box = runBox() } = {}) {
  const root = findRoot(start);
  if (box && root && outsideBox(box, root)) return null;
  return root;
}

// A folder's own package.json: inside the folder where it really is (links followed), a plain file of at most 4 MB
// (confine.js); null when there is none, or it is not that. Not boxed by an MCP root here: the callers decide which
// folders may be looked at (planFor boxes the project and its path and npm plugins; git plugins are in Daedala's store).
export function readPackage(dir) {
  const pkg = readJsonInOrNull(dir, 'package.json', { what: 'package.json', box: null });
  return pkg && typeof pkg === 'object' && !Array.isArray(pkg) ? pkg : null;
}

export const isPluginPackage = pkg => !!pkg && (/^(@[^/]+\/)?daedala-plugin-/.test(pkg.name ?? '') || !!pkg.daedala?.plugin);

// The module a plugin folder starts from: package.json's daedala.plugin (a path), exports['.'], main; else index.js/.mjs/.ts.
// Whichever it is must be a file inside the plugin's real folder (after following links): an entry elsewhere would be
// code the plugin's hash does not cover. { entry, problem }: entry null and a problem when one is named but leads out.
export function entryInfo(dir) {
  if (statSync(dir).isFile()) return { entry: dir, problem: null };
  const pkg = readPackage(dir), real = safeReal(dir) ?? resolve(dir);
  const cands = [];
  if (pkg) {
    if (typeof pkg.daedala?.plugin === 'string') cands.push(pkg.daedala.plugin);
    const ex = pkg.exports, dot = typeof ex === 'string' ? ex : ex?.['.'] ?? null;
    const pick = d => (typeof d === 'string' ? d : d && (pick(d.import) ?? pick(d.node) ?? pick(d.default)));
    if (dot) { const p = pick(dot); if (p) cands.push(p); }
    if (typeof pkg.main === 'string') cands.push(pkg.main);
  }
  cands.push(...ENTRY_NAMES);
  const refused = [];
  for (const c of cands) {
    // a path relative to the folder: no absolute paths, no URLs (file:, or a drive letter), nothing that leaves it
    if (isAbsolute(c) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(c)) { refused.push(c); continue; }
    const f = resolve(dir, c);
    if (!existsSync(f) || !statSync(f).isFile()) continue;
    const fr = safeReal(f);
    // inside the folder, and in none of the folders its hash leaves out (an entry there could change after trust)
    if (!fr || !isInside(real, fr) || unhashedPath(relative(real, fr))) { refused.push(c); continue; }
    return { entry: f, problem: null };
  }
  return { entry: null, problem: refused.length ? outsideEntry(dir, refused) : null };
}
export const entryOf = dir => entryInfo(dir).entry;
const outsideEntry = (dir, refused) => ({ code: 'bad_plugin', message: `${dir}: its entry (${refused.map(c => JSON.stringify(c)).join(', ')}) leads out of the plugin's folder, or into one its hash leaves out (.git, node_modules, .daedala, out, .DS_Store).`, hint: 'A plugin\'s entry (package.json\'s "daedala": { "plugin" }, "exports" or "main", or index.js) must be a file inside its own folder, named by a relative path.' });

// npm package names (an optional @scope/, then the name): nothing else is looked up in node_modules
export const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

// An installed npm package's folder, looked up from the root through node_modules folders above it, as its real path (a
// package npm linked, `npm link` or a file: dependency, is the folder it links to: that is what is hashed and loaded).
// null for anything that is not an npm package name (a name with .. or a leading / would lead out of node_modules).
export function locateNpm(root, name) {
  if (typeof name !== 'string' || !NPM_NAME.test(name)) return null;
  let dir = root;
  for (;;) {
    const d = join(dir, 'node_modules', ...name.split('/'));
    if (existsSync(join(d, 'package.json'))) return safeReal(d) ?? d;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// Where a lock entry's files are on this machine. A git entry's subdir must be a real folder of the checkout in the store,
// reached through no link (lock.js storeSubdir: 'bad_source' otherwise); a checkout not fetched yet is its path (missing).
export function locate(entry, root) {
  const s = entry.source ?? {};
  if (s.type === 'git') { const store = storePathFor(s.url, s.commit); return existsSync(store) ? storeSubdir(store, s.subdir, sourceLabel(s)) : join(store, s.subdir ?? ''); }
  if (s.type === 'npm') return locateNpm(root, s.package);
  if (s.type === 'path') return resolve(root, s.path);
  return null;
}

export function sourceLabel(s) {
  if (!s) return '';
  if (s.type === 'git') return `${s.url.replace(/^https:\/\//, '').replace(/\.git$/, '')}${s.subdir ? `/${s.subdir}` : ''}@${s.commit.slice(0, 7)}${s.ref ? ` (${s.ref})` : ''}`;
  if (s.type === 'npm') return `npm ${s.package}@${s.version}`;
  if (s.type === 'path') return `path ${s.path}`;
  if (s.type === 'project') return s.path;
  if (s.type === 'self') return 'this folder';
  return s.type;
}

// ------------------------------------------------------------------ the plan: what a root has, and in what state
// Returns { root, entries: [{ kind, name?, dir, entry, lock?, status, hash?, problem? }], pending, expected, namespaced }.
// status: ok | missing | changed | untrusted | broken. Nothing is imported here.
export function planFor(root, { box = runBox() } = {}) {
  const plan = { root, entries: [], pending: [], expected: [], namespaced: new Set() };
  if (!root) return plan;
  // through MCP, a project outside the server's root has nothing to show or load (pluginRootOf)
  if (box && outsideBox(box, root)) return plan;
  const pkg = readPackage(root);
  if (isPluginPackage(pkg) && pkg.name !== 'daedala') {
    const { entry, problem } = entryInfo(root);
    plan.entries.push(entry ? { kind: 'self', dir: root, entry, status: 'ok', source: { type: 'self', path: '.' } } : { kind: 'self', dir: root, status: 'broken', problem: problem ?? noEntry(root) });
  }
  // the project's plugins/ folder where it really is: inside the project (a link out of it lends the project nothing)
  let pdir = null;
  if (existsSync(join(root, 'plugins')) && statSync(join(root, 'plugins')).isDirectory()) {
    try { pdir = confine(root, 'plugins', { what: "The project's plugins folder", box: null }); } catch (err) {
      plan.entries.push({ kind: 'project', status: 'broken', source: { type: 'project', path: 'plugins' }, problem: { code: err.code, message: err.message, hint: 'A project\'s own plugins are folders (or files) in its plugins/ folder, inside the project: make plugins/ a plain folder.' } });
    }
  }
  if (pdir) {
    for (const e of readdirSync(pdir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
      const p = join(root, 'plugins', e.name);
      if (e.isFile() && !FILE_EXT.includes(extname(e.name))) continue;
      if (!e.isFile() && !e.isDirectory() && !e.isSymbolicLink()) continue;
      const source = { type: 'project', path: `plugins/${e.name}` };
      // where it really is, before anything of it is read (its package.json, its entry): through MCP inside the server's
      // root; a link to somewhere else is that place's code, not looked into unless that place may run (assertRunnable)
      const stop = (status, problem) => plan.entries.push({ kind: 'project', status, source, problem });
      if (box && outsideBox(box, p)) { stop('broken', { code: 'outside_root', message: `${source.path} leads outside this MCP server's root (${box}), so it is not looked at or loaded through MCP.`, hint: 'Keep a project\'s plugins inside it, or use the command line.' }); continue; }
      let at = null;
      try { at = realish(p); } catch (err) { stop('broken', { code: err.code ?? 'bad_link', message: err.message, hint: err.hint }); continue; }
      if (!isInside(realish(root), at)) {
        const why = runnableProblem(at, { what: 'its plugins', box });
        if (why) { stop(['project_untrusted', 'project_changed'].includes(why.code) ? 'untrusted' : 'broken', { code: why.code, message: `${source.path} is a link to ${at}, outside the project: ${why.message}`, hint: why.hint }); continue; }
      }
      if (!existsSync(p)) { stop('broken', { code: 'plugin_missing', message: `${source.path} is a link to ${at}, which is not there.`, hint: 'Remove the link, or put the plugin there.' }); continue; }
      let info;
      try { info = entryInfo(p); } catch (err) { stop('broken', { code: err.code ?? 'bad_plugin', message: String(err.message ?? err) }); continue; }
      const { entry, problem } = info;
      plan.entries.push(entry ? { kind: 'project', dir: p, entry, status: 'ok', source } : { kind: 'project', dir: p, status: 'broken', source, problem: problem ?? noEntry(p) });
    }
  }
  // the project's own plugins run only when the project is trusted here (project/trust.js): never just because a command
  // (find, describe, doctor, a mistyped one) was run in a folder someone else made
  const own = plan.entries.filter(e => (e.kind === 'self' || e.kind === 'project') && e.status === 'ok');
  if (own.length) {
    const t = projectTrust(root);
    if (!t.trusted) {
      const problem = { code: t.state === 'changed' ? 'project_changed' : 'project_untrusted', message: t.state === 'changed' ? `${root} changed since you trusted it (${changesText(t.changes)}): its own plugins do not load until you trust it again.` : `${root} is not trusted on this machine: its own plugins do not load.`, hint: `See what it runs and trust it: daedala project trust ${root} (or in the console).` };
      for (const e of own) { e.status = 'untrusted'; e.problem = problem; delete e.entry; }
    }
    // each one where it really is (links followed), as the import will be checked (assertRunnable): through MCP inside the
    // server's root, and in a project trusted here (a folder in plugins/ that is a link to somewhere else is that place's
    // code, not this project's). Anything that would not import is not looked at, hashed or shown as ok either.
    for (const e of own) {
      if (e.status !== 'ok') continue;
      if (box && (outsideBox(box, e.dir) || outsideBox(box, e.entry))) {
        Object.assign(e, { status: 'broken', problem: { code: 'outside_root', message: `${e.source?.path ?? e.dir} leads to ${realish(e.entry)}, outside this MCP server's root (${box}), so it is not looked at or loaded through MCP.`, hint: 'Keep a project\'s plugins inside it, or use the command line.' } });
        delete e.entry; delete e.dir; continue;
      }
      const why = runnableProblem(e.entry, { what: 'its plugins', box });
      if (why) { Object.assign(e, { status: ['project_untrusted', 'project_changed'].includes(why.code) ? 'untrusted' : 'broken', problem: { code: why.code, message: why.message, hint: why.hint } }); delete e.entry; }
    }
  }
  const manifest = readManifestPlugins(root) ?? [];
  for (const m of manifest) { plan.expected.push(m.name); if (m.namespaced) plan.namespaced.add(m.name); }
  const lock = readLock(root), trust = Object.keys(lock.plugins).length ? readTrust() : null;
  for (const [name, l] of Object.entries(lock.plugins).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const bad = badEntry(name, l);
    if (bad) { plan.entries.push({ kind: l?.source?.type ?? 'unknown', name, status: 'broken', lock: l, source: l?.source, problem: { code: 'bad_lockfile', message: `${LOCKFILE}: plugin '${name}' ${bad}.`, hint: 'Restore the lockfile from version control, or remove the entry and add the plugin again.' } }); continue; }
    let dir;
    try { dir = locate(l, root); } catch (err) {
      if (!(err instanceof DaedalaError)) throw err;
      plan.entries.push({ kind: l.source?.type ?? 'unknown', name, status: 'broken', lock: l, source: l.source, problem: { code: err.code, message: err.message, hint: err.hint } });
      continue;
    }
    const e = { kind: l.source?.type ?? 'unknown', name, dir, lock: l, source: l.source };
    if (l.namespaced) plan.namespaced.add(name);
    // through MCP, a plugin the lockfile finds on this machine by a path (a path entry, an npm package in a node_modules
    // folder) must really be inside the server's root: one outside it is neither looked for, hashed nor loaded (git
    // sources live in Daedala's own store, pinned by commit)
    const out = box && dir && (e.kind === 'path' || e.kind === 'npm') ? outsideBox(box, dir) : null;
    if (out) { delete e.dir; plan.entries.push({ ...e, status: 'broken', problem: { code: 'outside_root', message: `Plugin '${name}' (${sourceLabel(l.source)}) is outside this MCP server's root (${box}), so it is not looked at or loaded through MCP.`, hint: 'The person can use it from the command line or the console, or start `daedala mcp --root <dir>` with a root that holds it.' } }); continue; }
    if (!dir || !existsSync(dir)) e.status = 'missing';
    else {
      try { e.hash = hashPlugin(dir); } catch (err) {
        if (!(err instanceof DaedalaError)) throw err;
        plan.entries.push({ ...e, status: 'broken', problem: { code: err.code, message: err.message, hint: err.hint } });
        continue;
      }
      const installed = l.source?.type === 'npm' ? readPackage(dir)?.version : null;
      if (e.hash.integrity !== l.integrity || (installed && installed !== l.source.version)) e.status = 'changed';
      else if (!isTrusted(l.integrity, trust)) e.status = 'untrusted';
      else { const en = entryInfo(dir); e.entry = en.entry; e.status = e.entry ? 'ok' : 'broken'; if (!e.entry) e.problem = en.problem ?? noEntry(dir); }
      if (installed) e.installed = installed;
    }
    plan.entries.push(e);
  }
  // npm dependencies that are plugins but not in the lockfile: found, not loaded
  if (pkg) {
    const locked = new Set(Object.values(lock.plugins).filter(l => l.source?.type === 'npm').map(l => l.source.package));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies })) {
      if (locked.has(dep) || dep === 'daedala') continue;
      const dir = locateNpm(root, dep);
      if (dir && box && outsideBox(box, dir)) continue;   // through MCP, nothing outside the root is read
      if (dir && isPluginPackage(readPackage(dir))) plan.pending.push({ package: dep, dir, version: readPackage(dir).version, reason: 'installed with npm but not added: `daedala plugin add ' + dep + '` reviews it and, with --trust, adds it' });
    }
  }
  return plan;
}
// What is wrong with a lock entry's shape, or null. Paths into the store must stay in it. (Checked before anything a
// lock entry names is fetched, read or looked up: by the loader and by `plugin install`.)
export function badEntry(name, l) {
  const s = l?.source;
  if (!PLUGIN_NAME.test(name)) return 'has a name that is not a plugin name';
  if (!s || typeof s !== 'object') return 'has no source';
  if (typeof l.integrity !== 'string' || !/^sha256-[A-Za-z0-9+/]+=*$/.test(l.integrity)) return 'has no integrity hash';
  if (s.type === 'git') {
    if (typeof s.url !== 'string' || !/^(https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|git@[A-Za-z0-9.-]+:)[^\s]+$/.test(s.url)) return 'has no git URL Daedala fetches (https://, ssh://, git://, file:// or git@host:)';
    if (s.ref !== undefined && (typeof s.ref !== 'string' || !/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(s.ref))) return 'has a ref that is not a branch, tag or commit name';
    if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(s.commit ?? '')) return 'is not pinned to a commit (40 or 64 hex digits)';
    if (s.subdir !== undefined && (typeof s.subdir !== 'string' || s.subdir.startsWith('/') || s.subdir.split(/[\\/]/).includes('..'))) return 'has a subdir that leaves the repository';
  } else if (s.type === 'npm') {
    if (typeof s.package !== 'string' || !/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(s.package)) return 'has no npm package name';
    if (typeof s.version !== 'string' || !/^\d+\.\d+\.\d+/.test(s.version)) return 'is not pinned to an exact version';
  } else if (s.type === 'path') {
    if (typeof s.path !== 'string' || !s.path) return 'has no path';
  } else return `has an unknown source type ${JSON.stringify(s.type)}`;
  return null;
}
const noEntry = dir => ({ code: 'bad_plugin', message: `${dir} has no entry module.`, hint: `Give it an index.js (or .ts/.mjs) whose default export is definePlugin({...}), or name the entry in package.json ("daedala": { "plugin": "./src/plugin.js" }).` });

// Why an entry cannot load, as a DaedalaError.
export function entryError(e, root) {
  const label = e.name ?? e.source?.path ?? e.dir;
  if (e.problem) return new DaedalaError(e.problem.code, e.problem.message, { hint: e.problem.hint, details: { plugin: label } });
  const s = sourceLabel(e.source);
  switch (e.status) {
    case 'missing': return new DaedalaError('plugin_missing', `Plugin '${label}' (${s}) is in ${LOCKFILE} but its files are not on this machine.`, { hint: e.kind === 'npm' ? `Run \`npm install\`, then \`daedala plugin install\`.` : '`daedala plugin install` fetches the pinned files and shows what they contribute; add --trust to trust them.', details: { plugin: label, root } });
    case 'changed': return new DaedalaError('plugin_changed', `Plugin '${label}' (${s}): its files are not what ${LOCKFILE} pins (${e.installed && e.installed !== e.source?.version ? `version ${e.installed} installed, ${e.source.version} pinned` : 'their hash differs'}). It is refused until it is trusted again.`, { hint: e.kind === 'git' ? 'The copy in the store was changed: `daedala plugin install` fetches the pinned commit again.' : `\`daedala plugin show ${label}\` says which files changed; \`daedala plugin trust ${label}\` trusts them as they are now.`, details: { plugin: label, root } });
    case 'untrusted': return new DaedalaError('plugin_untrusted', `Plugin '${label}' (${s}) is pinned in ${LOCKFILE} but not trusted on this machine.`, { hint: `\`daedala plugin show ${label}\` shows what it contributes; \`daedala plugin trust ${label}\` trusts it. Plugins run with full access to your files.`, details: { plugin: label, root } });
    default: return new DaedalaError('plugin_broken', `Plugin '${label}' cannot load.`, { details: { plugin: label, root } });
  }
}

// ------------------------------------------------------------------ loading
// The plugin set for the project holding `start` (a folder or a file). strict: any plugin that cannot load is an error
// (what scenes get); otherwise it is recorded in set.problems and left out (what list, show, find and doctor want).
// In a sealed load (project/loading.js inSealedLoad): a plugin's entry module, and what it imports or builds as it loads,
// sees the core's plugins alone (its daedala:<plugin>/... imports, activeSet, the ops of a graph it builds, which never
// reach for the working folder's), the newest edition, and no params file or --set values. Never the load that asked for
// the set (a scene that loads another project's scene lends that project's plugins nothing of its own), nor the plugins
// the process chose, nor the project the working folder is in. (The newest edition, as for a file in no project: what
// a plugin builds as it loads belongs to none, and is built the same whichever project's set loads it first.)
const sealed = fn => inSealedLoad({ plugins: getCoreSet(), edition: LATEST_EDITION }, fn);
export async function loadPluginSet(start, opts = {}) { return sealed(() => build(pluginRootOf(start), opts, importAsync)); }
export function loadPluginSetSync(start, opts = {}) { return sealed(() => build(pluginRootOf(start), opts, importSync)); }

const req = createRequire(import.meta.url);
async function importAsync(file) { return import(pathToFileURL(file).href); }
function importSync(file) {
  try { return req(file); } catch (e) {
    if (e?.code === 'ERR_REQUIRE_ASYNC_MODULE') throw new DaedalaError('plugin_async', `${file} uses top-level await, so it cannot load while a graph is being built.`, { hint: 'Load plugins first: `await usePlugins()` before building graphs (loadGraph and the command line do this), or move the await into the op\'s cook.' });
    throw e;
  }
}

function build(root, { strict = true } = {}, load) {
  // through MCP, a project above or beside the server's root lends it no plugins: the core alone
  const box = runBox();
  if (box && root && !isInside(safeReal(box) ?? box, safeReal(root) ?? root)) root = null;
  const core = getCoreSet();
  installHooks();
  const plan = planFor(root);
  if (!plan.entries.length && !plan.pending.length && !plan.expected.length) return core;
  const set = core.extend(root);
  set.pending = plan.pending;
  const problem = (e, err, name) => {
    if (strict) throw err;
    set.problems.push({ plugin: name ?? e.name ?? e.source?.path ?? e.dir, kind: e.kind, status: e.status, ...(e.source?.path && e.kind === 'project' ? { path: e.source.path } : {}), ...err.toJSON() });
  };
  const steps = [];
  for (const e of plan.entries) {
    if (e.status !== 'ok') { problem(e, entryError(e, root)); continue; }
    steps.push(e);
  }
  const finish = (e, mod) => {
    let plugin = null;
    try {
      const def = mod?.default?.[PLUGIN] ? mod.default : mod?.default ?? mod;
      plugin = definePlugin(def?.default && !def[PLUGIN] && !def.name ? def.default : def);
      if (plugin.requires.daedala && !satisfies(DAEDALA_VERSION, plugin.requires.daedala)) throw new DaedalaError('plugin_incompatible', `Plugin '${plugin.name}' ${plugin.version} needs daedala ${plugin.requires.daedala}; this is ${DAEDALA_VERSION}.`, { hint: 'Update Daedala, or use a version of the plugin made for this one.', details: { plugin: plugin.name } });
      if (e.name && e.name !== plugin.name) throw new DaedalaError('plugin_renamed', `${LOCKFILE} has '${e.name}', but its files define plugin '${plugin.name}'.`, { hint: `Remove it (\`daedala plugin remove ${e.name}\`) and add it again.`, details: { plugin: e.name } });
      // a project's own plugins are not pinned by a hash: links out of them are the project's business
      const hash = e.hash ?? hashPlugin(e.dir, { links: ['self', 'project'].includes(e.kind) ? 'allow' : 'refuse' });
      const resolveIn = confinedResolver(e.dir, e.entry, plugin.name, { pinned: ['git', 'npm', 'path'].includes(e.kind) });
      // every page module and check path first, so a plugin with one that leads out comes in not at all
      for (const p of [...Object.values(plugin.solvers), ...Object.values(plugin.nodes), ...plugin.checks]) resolveIn(p);
      set.add(plugin, {
        kind: e.kind, root: e.dir, entry: e.entry, codeHash: hash.codeHash, integrity: e.lock?.integrity ?? hash.integrity, source: { ...e.source, label: sourceLabel(e.source) },
        namespaced: plan.namespaced.has(plugin.name),
        resolve: resolveIn,
      });
    } catch (err) {
      problem(e, err instanceof DaedalaError ? err : new DaedalaError('plugin_load_failed', `Plugin ${e.name ?? e.source?.path ?? e.dir} could not load: ${err?.message ?? err}`, { details: { plugin: e.name ?? e.dir, stack: String(err?.stack ?? '').split('\n').slice(0, 6).join('\n') } }), plugin?.name ?? (typeof err?.details?.plugin === 'string' ? err.details.plugin : undefined));
    }
  };
  // a project's own plugin is the project's code: it loads where it really is, in a trusted project (project/trust.js)
  const imported = e => { if (e.kind === 'project' || e.kind === 'self') assertRunnable(e.entry, { what: 'its plugins' }); addRoot(e.dir, e.kind); return load(e.entry); };
  const wrapLoad = (e, err) => problem(e, err instanceof DaedalaError ? err : new DaedalaError('plugin_load_failed', `Plugin ${e.name ?? e.source?.path ?? e.dir} could not load: ${err?.message ?? err}`, { hint: 'Its entry module threw while loading.', details: { plugin: e.name ?? e.dir, entry: e.entry, stack: String(err?.stack ?? '').split('\n').slice(0, 6).join('\n') } }));
  const after = () => {
    const have = new Set(set.plugins.map(p => p.plugin.name));
    for (const name of plan.expected) if (!have.has(name) && !set.problems.some(p => p.plugin === name)) {
      problem({ name, kind: 'manifest' }, new DaedalaError('plugin_missing', `daedala.json lists plugin '${name}', but the project does not have it.`, { hint: `Add it: \`daedala plugin add <source>\` (a GitHub URL, an npm name or a path), or remove it from daedala.json's plugins.`, details: { plugin: name, root } }));
    }
    return set;
  };
  if (load === importSync) {
    for (const e of steps) { let mod; try { mod = imported(e); } catch (err) { wrapLoad(e, err); continue; } finish(e, mod); }
    return after();
  }
  return (async () => {
    for (const e of steps) { let mod; try { mod = await imported(e); } catch (err) { wrapLoad(e, err); continue; } finish(e, mod); }
    return after();
  })();
}

// A plugin's paths (page modules, checks): relative to its entry's folder, or a file: URL; either way inside the
// plugin's real folder (a one-file plugin's: the folder holding it). A pinned plugin's (git, npm, path) must also be files
// its hash covers: never in its .git, .daedala or out folders, and for a one-file plugin nothing but that file. Anything
// else is a DaedalaError.
export function confinedResolver(dir, entry, name = dir, { pinned = false } = {}) {
  const real = safeReal(dir) ?? resolve(dir), oneFile = statSync(real).isFile(), root = oneFile ? dirname(real) : real, base = dirname(entry);
  return p => {
    let abs;
    try { abs = p instanceof URL || String(p).startsWith('file:') ? fileURLToPath(p instanceof URL ? p : String(p)) : resolve(base, String(p)); } catch { abs = null; }
    const at = abs && (safeReal(abs) ?? abs);
    if (!at || !isInside(root, at)) throw new DaedalaError('plugin_path_outside', `Plugin '${name}' names ${String(p)}, which is outside its folder (${root}).`, { hint: 'A plugin\'s solvers, nodes and checks are paths inside its own folder, relative to its entry file (or file: URLs that point there).', details: { plugin: name, path: String(p) } });
    if (pinned && (oneFile ? at !== real : unhashedPath(relative(root, at)))) {
      throw new DaedalaError('plugin_path_outside', `Plugin '${name}' names ${String(p)}, which its integrity hash does not cover.`, { hint: oneFile ? 'A one-file plugin is that file alone: put its page modules and checks in a plugin folder.' : 'A pinned plugin\'s solvers, nodes and checks may not be in its .git, .daedala or out folders.', details: { plugin: name, path: String(p) } });
    }
    return abs;
  };
}

// ------------------------------------------------------------------ activation
// Make a project's plugins the ones graphs built in code are built against, for the process. Scripts that build graphs
// themselves (bake scripts) call `await usePlugins()` (the project holding the working folder) or usePlugins(dir) first.
// (A scene loadGraph loads is built against its own project's, held for that load only: project/loading.js.) Returns the
// set.
export async function usePlugins(start = process.cwd(), opts) {
  const set = await loadPluginSet(start, opts);
  setActiveSet(set);
  return set;
}

// graph() calls this when an op is unknown and nothing has chosen a project yet: the working folder's project, once. Never
// inside a load: its scene's ops are its own project's, which the load holds (project/loading.js).
let autoTried = false;
export function autoActivate() {
  if (autoTried || !isDefaultActive() || loadingNow()?.plugins) return false;
  autoTried = true;
  const set = loadPluginSetSync(process.cwd());
  if (set === getCoreSet()) return false;
  setActiveSet(set);
  return true;
}

// The file of a page module: 'contours/solvers/flow', 'daedala:contours/nodes/contour', or a core one ('solvers/swe').
export function resolvePluginModule(spec, set = activeSet()) {
  const s = spec.replace(/^daedala:/, '');
  const m = set.module(s) ?? set.module(`core/${s}`);
  if (!m) throw new DaedalaError('unknown_module', `There is no page module '${s}'.`, { hint: `Known: ${[...set.modules.keys()].slice(0, 12).join(', ')}${set.modules.size > 12 ? ', ...' : ''}.` });
  return m.file;
}

