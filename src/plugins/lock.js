// What pins and protects plugins from elsewhere:
//
// - The lockfile, daedala.plugins.json at the project's root (committed with the project): each plugin's source pinned to
//   an exact commit or version, and the integrity hash of its files.
// - The trust store, plugins.trust.json in Daedala's home (~/.daedala, $DAEDALA_HOME or $XDG_DATA_HOME/daedala): the file
//   hashes this user has trusted on this machine. A plugin loads only if its files hash to what the lockfile pins AND that
//   hash is trusted here. So a pulled commit that changes a plugin (and its lock entry with it) is refused until someone
//   here trusts it again, and nothing runs just because a scene or a project mentions it.
// - The store, plugins/ in Daedala's home: git sources checked out at their pinned commit, shared by every project.
//
// What the integrity hash covers: every file of the plugin's folder except version control (.git), installed npm
// dependencies (node_modules: a plugin's own npm dependencies are outside the hash, as they are outside npm's lockfile
// review), and what Daedala writes there (.daedala, out). The loader refuses to import a module from .git, .daedala or
// out inside a pinned plugin (load.js), and a pinned plugin may hold no symbolic link that leads out of what is hashed.
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DaedalaError } from '../errors.js';
import { daedalaHome, ensureHome } from '../project/home.js';
import { confine, fileIn, inRealFolder, namedIn, openPlainFile, readJsonIn, readPlainFile, realPath } from '../project/confine.js';
import { writeFileExclusive } from '../cache/writer.js';

export const LOCKFILE = 'daedala.plugins.json';
export const LOCK_VERSION = 1;
export const TRUSTFILE = 'plugins.trust.json';

// ------------------------------------------------------------------ hashing a plugin's files
// Skipped everywhere: version control, installed dependencies, Daedala's cache and renders.
// (exported: what the hash leaves out is what a pinned plugin may never load from: load.js)
export const SKIP_DIRS = new Set(['.git', 'node_modules', '.daedala', 'out', '.DS_Store']);
// Not part of what an op cooks to (left out of the cache identity, still in the integrity hash): docs, tests, checks.
const NOT_CODE = (rel) => /(^|\/)(test|tests|checks|docs|examples)\//.test(rel) || /\.(md|markdown|txt)$/i.test(rel) || /(^|\/)LICEN[CS]E[^/]*$/i.test(rel) || /\.(test|spec)\.[cm]?[jt]s$/.test(rel);

// Hash a plugin's folder (or its one file): every file's sha256 by its path. Symbolic links inside it are hashed as their
// target text, never followed; the plugin itself being a link is refused unless links: 'allow' (a project's own plugin, which
// the loader checks where it really is), when it is followed. Each file is opened as a plain file (no pipe or device, never
// waited on) and counted against HASH_LIMITS from its size before a byte of it is read, then streamed into its hash, so a
// huge file costs nothing but the refusal. Returns { integrity: 'sha256-<base64>', codeHash: '<16 hex>', files: { path: hex }, links: [...] }.
// A link that leads out of what is hashed (out of the plugin's real folder, into one of the folders skipped here, to
// nothing, or round in a loop) would let the code that runs change while the hash stays the same: such a plugin is
// refused ('plugin_symlink') unless links: 'allow' (a project's own plugins, which are not pinned by a hash).
export const HASH_LIMITS = { files: 20000, bytes: 512 * 1024 * 1024 };
export function hashPlugin(path, { links: linkRule = 'refuse' } = {}) {
  const lst = lstatSync(path), files = {}, links = [];
  // the plugin itself a link (its folder, or its one file): what it points to can change with no hash to say so
  if (lst.isSymbolicLink() && linkRule !== 'allow') {
    throw new DaedalaError('plugin_symlink', `${path} is a symbolic link (to ${readlinkSync(path)}), not the plugin's own folder or file.`, { hint: 'Give the plugin\'s real folder (or file); a pinned plugin may not be a link to somewhere else.', details: { links: [{ path: '.', target: readlinkSync(path) }] } });
  }
  // allowed (a project's own plugin, or hashed only to be shown), the link is still reported: whoever looks at a pinned
  // plugin's hash this way sees that it is not its own folder, and refuses to look inside (report.js)
  if (lst.isSymbolicLink()) links.push({ path: '.', target: readlinkSync(path), escapes: true });
  const st = lst.isSymbolicLink() ? statSync(path) : lst;
  let count = 0, bytes = 0;
  const tally = n => {
    count++; bytes += n;
    if (count > HASH_LIMITS.files || bytes > HASH_LIMITS.bytes) throw new DaedalaError('plugin_too_large', `${path} holds more than ${count > HASH_LIMITS.files ? `${HASH_LIMITS.files} files` : `${HASH_LIMITS.bytes >> 20} MB`}: that is not a plugin folder.`, { hint: 'Check the plugin\'s path (and subdir) in daedala.plugins.json.' });
  };
  if (st.isFile()) {
    files[path.split(/[\\/]/).pop()] = hashFile(lst.isSymbolicLink() ? realPath(path) : inRealFolder(path), tally);
  } else {
    const rootReal = realPath(path);
    const walk = dir => {
      for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        if (SKIP_DIRS.has(e.name)) continue;
        const f = join(dir, e.name), rel = relative(rootReal, f).split(sep).join('/');
        if (e.isSymbolicLink()) {
          const target = readlinkSync(f);
          files[rel] = sha256hex(`symlink:${target}`);
          links.push({ path: rel, target, escapes: linkEscapes(f, rootReal) });
        } else if (e.isDirectory()) walk(f);
        else if (e.isFile()) files[rel] = hashFile(f, tally);
      }
    };
    walk(rootReal);
  }
  const out = links.filter(x => x.escapes);
  if (out.length && linkRule !== 'allow') {
    throw new DaedalaError('plugin_symlink', `${path} has symbolic links that lead out of the plugin's hashed files: ${out.slice(0, 5).map(x => `${x.path} -> ${x.target}`).join(', ')}${out.length > 5 ? `, and ${out.length - 5} more` : ''}.`, { hint: 'A plugin from elsewhere may hold no link out of its own folder (or into .git, node_modules, .daedala or out, or to nothing): its files would change without its hash changing. Replace the links with the files themselves.', details: { links: out } });
  }
  const digest = (filter) => {
    const h = createHash('sha256');
    for (const k of Object.keys(files).sort()) if (filter(k)) h.update(k).update('\0').update(files[k]).update('\n');
    return h.digest();
  };
  return { integrity: `sha256-${digest(() => true).toString('base64')}`, codeHash: digest(k => !NOT_CODE(k)).toString('hex').slice(0, 16), files, links };
}
// Does this link lead out of what is hashed: to nothing (or a loop), out of the plugin's real folder, or into a folder
// the hash skips?
function linkEscapes(link, rootReal) {
  let real;
  try { real = realPath(link); } catch { return true; }
  const rel = relative(rootReal, real);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return !!rel;
  // (into a skipped folder by any spelling of its name the file system matches: confine.js namedIn)
  return rel.split(sep).some(s => namedIn(SKIP_DIRS, s));
}
const sha256hex = d => createHash('sha256').update(d).digest('hex');
// one plain file's sha256, its size counted (tally) before it is read, read in pieces of 1 MB
const CHUNK = Buffer.allocUnsafe(1 << 20);
function hashFile(f, tally) {
  // (f is a real path: the plugin's real folder walked, or its one file in its real folder; still that once open)
  const { fd, size } = openPlainFile(f, { code: 'plugin_unreadable', what: 'A plugin file', real: true });
  try {
    tally(size);
    const h = createHash('sha256');
    for (let at = 0, n; at < size && (n = readSync(fd, CHUNK, 0, Math.min(CHUNK.length, size - at), at)) > 0; at += n) h.update(CHUNK.subarray(0, n));
    return h.digest('hex');
  } finally { closeSync(fd); }
}
const isLink = p => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

// Which files differ between two hashPlugin().files maps.
export function diffFiles(before = {}, after = {}) {
  const added = [], removed = [], changed = [];
  for (const k of Object.keys(after)) if (!(k in before)) added.push(k); else if (before[k] !== after[k]) changed.push(k);
  for (const k of Object.keys(before)) if (!(k in after)) removed.push(k);
  return { added, removed, changed };
}

// ------------------------------------------------------------------ the lockfile
// The lockfile is the project's own file: read only where it stays in the project (and, through MCP, in the server's root),
// links followed, and only a plain file (confine.js).
export function readLock(root) {
  const file = join(root, LOCKFILE);
  if (!existsSync(file) && !isLink(file)) return { lockfileVersion: LOCK_VERSION, plugins: {} };
  const hint = 'daedala.plugins.json is a plain file at the project\'s root (committed with the project), not a link to a file elsewhere.';
  const at = confine(root, file, { what: 'The plugin lockfile', code: 'bad_lockfile', hint });
  let lock;
  try { lock = JSON.parse(readPlainFile(at, { max: 16 * 1024 * 1024, code: 'bad_lockfile', what: 'The plugin lockfile', real: true })); } catch (e) {
    if (e instanceof DaedalaError) throw e;
    throw new DaedalaError('bad_lockfile', `${file} is not valid JSON: ${e.message}`, { hint: 'Fix it by hand, or restore it from version control.' });
  }
  if (lock === null || typeof lock !== 'object' || typeof lock.plugins !== 'object' || lock.plugins === null) throw new DaedalaError('bad_lockfile', `${file} has no "plugins" object.`, { hint: 'Restore it from version control; `daedala plugin add` writes it.' });
  if (lock.lockfileVersion > LOCK_VERSION) throw new DaedalaError('bad_lockfile', `${file} is lockfile version ${lock.lockfileVersion}, newer than this Daedala reads (${LOCK_VERSION}).`, { hint: 'Update Daedala.' });
  return lock;
}

export function writeLock(root, lock) {
  const plugins = {};
  for (const k of Object.keys(lock.plugins).sort()) plugins[k] = sortKeys(lock.plugins[k]);
  writeProjectJSON(root, LOCKFILE, { lockfileVersion: LOCK_VERSION, plugins }, 'The plugin lockfile', 'bad_lockfile');
}

// daedala.json may list the project's plugins (names, or { name, namespaced? }): read here, and kept in step by add and remove.
// (the project's own daedala.json only: inside it, links followed, a plain file of at most 4 MB; confine.js)
const readOwnManifest = root => readJsonIn(root, 'daedala.json', { what: "The project's daedala.json", code: 'bad_manifest', max: 4 * 1024 * 1024 });
export function readManifestPlugins(root) {
  try {
    const m = readOwnManifest(root);
    if (m === null) return null;
    return Array.isArray(m.plugins) ? m.plugins.map(p => (typeof p === 'string' ? { name: p } : p)).filter(p => p && typeof p.name === 'string') : [];
  } catch { return null; }
}

export function updateManifestPlugins(root, fn) {
  let m;
  try { m = readOwnManifest(root); } catch { return false; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  const list = Array.isArray(m.plugins) ? m.plugins : [];
  const next = fn(list);
  if (JSON.stringify(next) === JSON.stringify(list)) return false;
  if (next.length) m.plugins = next; else delete m.plugins;
  writeProjectJSON(root, 'daedala.json', m, "The project's daedala.json", 'bad_manifest');
  return true;
}

// ------------------------------------------------------------------ the trust store
export const trustFile = () => join(daedalaHome(), TRUSTFILE);

export function readTrust() {
  const file = trustFile();
  if (!existsSync(file)) return { version: 1, trusted: Object.create(null) };
  let t;
  try { t = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    throw new DaedalaError('bad_trust_store', `${file} is not valid JSON: ${e.message}`, { hint: 'Move it aside; every plugin then needs trusting again (`daedala plugin trust <name>`).' });
  }
  // only its own entries, each an object, on an object with no prototype: no key ('toString', '__proto__') is ever trusted by accident
  const trusted = Object.create(null);
  if (t && typeof t.trusted === 'object' && t.trusted && !Array.isArray(t.trusted)) {
    for (const [k, v] of Object.entries(t.trusted)) if (v && typeof v === 'object' && !Array.isArray(v)) trusted[k] = v;
  }
  return { ...(t && typeof t === 'object' && !Array.isArray(t) ? t : {}), version: 1, trusted };
}

export const isTrusted = (integrity, trust = readTrust()) => typeof integrity === 'string' && !!trust?.trusted && Object.hasOwn(trust.trusted, integrity) && !!trust.trusted[integrity];

// Record that this user trusts these exact files. Old entries stay: trust is by content, so going back to a trusted
// version needs no new trust. The trust store is this user's alone: mode 0600.
export function trustPlugin({ integrity, name, version, source, files }) {
  const t = readTrust();
  t.trusted[integrity] = { name, version, source, at: new Date().toISOString(), files };
  writeJSON(trustFile(), t, { mode: 0o600 });
}

// The files of the latest trusted entry for a plugin of this name (to say what changed since).
export function lastTrusted(name, trust = readTrust()) {
  let best = null;
  for (const integrity of Object.keys(trust.trusted)) {
    const e = trust.trusted[integrity];
    if (e?.name === name && (!best || e.at > best.at)) best = { integrity, ...e };
  }
  return best;
}

// ------------------------------------------------------------------ the store
export const storeDir = () => join(daedalaHome(), 'plugins');

// The store folder of a git source at a commit: <store>/git/<the URL as one folder name>/<commit>. The name is one path
// segment of safe characters; a URL that would make it empty, '.' or '..' gets a name from its hash instead, so no URL
// leads out of the store.
// A git source's subdir inside a checkout in the store: a real folder of the repository, reached through no symbolic link
// (a link would let the pinned commit stand for files elsewhere on this machine), its real path inside the checkout's. The
// checkout itself when there is no subdir. Checked when a source is fetched and again every time a lock entry is located
// (load.js locate): a lockfile can name any subdir of any checkout already in the store. Throws 'bad_source'.
export function storeSubdir(base, subdir, label = base) {
  if (!subdir) return base;
  const bad = why => new DaedalaError('bad_source', `${label}: subdir '${subdir}' ${why}.`, { hint: 'Give a folder of the repository itself, not a link.' });
  if (typeof subdir !== 'string' || isAbsolute(subdir) || subdir.split(/[\\/]/).includes('..')) throw bad('leaves the repository');
  let p = base;
  for (const seg of subdir.split(/[\\/]/).filter(Boolean)) {
    p = join(p, seg);
    let st;
    try { st = lstatSync(p); } catch { throw bad('is not in it'); }
    if (st.isSymbolicLink()) throw bad('passes through a symbolic link');
  }
  let real, top;
  try { real = realPath(p); top = realPath(base); } catch { throw bad('is not in it'); }
  if (!(real === top || real.startsWith(top + sep))) throw bad('leads out of the repository');
  return p;
}

export function storePathFor(url, commit) {
  if (typeof commit !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new DaedalaError('bad_source', `'${String(commit).slice(0, 80)}' is not a commit id.`);
  let clean = String(url).replace(/^git\+/, '').replace(/^[a-z]+:\/\//, '').replace(/^git@([^:]+):/, '$1/').replace(/\.git$/, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '').slice(0, 120);
  if (!clean || /^\.+$/.test(clean)) clean = `url-${createHash('sha256').update(String(url)).digest('hex').slice(0, 16)}`;
  return join(storeDir(), 'git', clean, commit);
}

// ------------------------------------------------------------------ small things
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; }
  return v;
}

// A project's own JSON file (its lockfile, its daedala.json), named directly in its folder: the folder where it really is,
// the name never followed (confine.js fileIn), written by an exclusive temporary file checked once made and renamed over
// the name, so a link there is replaced, never written through (cache/writer.js writeFileExclusive real).
function writeProjectJSON(root, name, value, what, code) {
  writeFileExclusive(fileIn(root, name, { what, code, real: false }), JSON.stringify(value, null, 2) + '\n', { real: true });   // (real: false: the project's folder as its caller named it, resolved here for the first time)
}
// Write JSON atomically: Daedala's own files in its home. mode: for a private file (the trust store): the file gets it,
// and a folder made for it 0700.
export function writeJSON(file, value, { mode } = {}) {
  if (mode) ensureHome();
  mkdirSync(dirname(file), { recursive: true, ...(mode ? { mode: 0o700 } : {}) });
  // (the temporary file made afresh: never written through a link left at its name)
  const tmp = `${file}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', ...(mode ? { mode } : {}) });
  if (mode) chmodSync(tmp, mode);
  renameSync(tmp, file);
}

