// The project manifest: daedala.json at a project's root says what the project is, where its scenes are, which bakes it
// runs and what they write, its params file and its page. The rules are schema/daedala.schema.json's, checked here by hand
// (no dependency); a broken manifest is a DaedalaError 'bad_manifest' listing every problem with its path.
// daedala.json (and package.json, for inferManifest) is read where it really is: inside the project's real folder, links
// followed, and through MCP inside the server's root, a plain file of at most 4 MB (confine.js readFileIn). One that is a
// link out of the project is 'bad_manifest', and nothing of the file it leads to is read.
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve, parse as parsePath } from 'node:path';
import { DaedalaError } from '../errors.js';
import { fileIn, namedIn, readFileIn, readJsonInOrNull } from './confine.js';
import { writeFileExclusive } from '../cache/writer.js';
import { parseRange, satisfies } from './semver.js';
import { SKIP_DIRS, expandGlobs, globProblem } from './glob.js';
import { thumbnailShapeProblems } from './thumbnail.js';

export const MANIFEST = 'daedala.json';
export const MANIFEST_MAX = 4 * 1024 * 1024;
export const DEFAULTS = Object.freeze({ scenes: ['scenes/**/*.ts'], bakes: [], outputs: [], params: 'daedala.params.json' });
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TOP = ['$schema', 'name', 'title', 'description', 'edition', 'scenes', 'bakes', 'outputs', 'params', 'page', 'daedala', 'plugins', 'thumbnail', 'cache'];
// (editions: project/edition.js, which reads this file; kept here as a number so the manifest needs nothing else)
const LATEST_EDITION_CHECKED = 2;
const BAKE = ['name', 'run', 'outputs', 'scenes', 'doc'];
const PAGE = ['dev', 'preview', 'url', 'run', 'shot', 'build', 'dist', 'entry'];

// The folder holding daedala.json at or above `start` (a folder or a file), or null. A handful of stat calls: cheap enough
// to run on every cook.
export function findProjectRoot(start) {
  if (!start) return null;
  let dir = resolve(start);
  if (existsSync(dir) && !isDir(dir)) dir = dirname(dir);
  const top = parsePath(dir).root;
  for (;;) {
    if (existsSync(join(dir, MANIFEST))) return dir;
    if (dir === top) return null;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
const isDir = p => { try { return statSync(p).isDirectory(); } catch { return false; } };
// a path that leaves the project: absolute (/x, \\x, C:x) or with a .. segment (either slash)
const outside = p => /^[\\/]/.test(p) || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).includes('..');
// a page's dist or entry that names a folder a page is never served from: a dot folder or file (.git, .daedala, .env...),
// or node_modules, anywhere on its way. A manifest travels between machines, so its text is read the same on every one:
// node_modules in any case, wherever the volume it is checked on tells cases apart (confine.js namedIn adds the
// spellings a volume that ignores case matches)
const SKIP_LOWER = new Set([...SKIP_DIRS].map(s => s.toLowerCase()));
export const hiddenPageSegment = p => String(p).split(/[\\/]/).find(s => (s.startsWith('.') && s !== '.') || namedIn(SKIP_DIRS, s) || SKIP_LOWER.has(s.toLowerCase())) ?? null;

// Every problem with a manifest object: [{ path, message }]. Empty when it is good.
export function validateManifest(m) {
  const out = [], bad = (path, message) => out.push({ path, message });
  if (m === null || typeof m !== 'object' || Array.isArray(m)) { bad('', 'the manifest must be a JSON object'); return out; }
  // cli: the project's own command line for Daedala (copy.js)
  for (const k of Object.keys(m)) if (!TOP.includes(k) && k !== 'cli') bad(k, `unknown field '${k}' (fields: ${[...TOP.slice(1), 'cli'].join(', ')})`);
  if (typeof m.name !== 'string') bad('name', 'name is required: a short name of letters, digits, ., _ and -');
  else if (!NAME.test(m.name)) bad('name', `name '${m.name}' must be 1-80 letters, digits, ., _ and -, starting with a letter or digit`);
  for (const k of ['title', 'description', 'params', '$schema', 'cli']) if (m[k] !== undefined && typeof m[k] !== 'string') bad(k, `${k} must be a string`);
  // params: a JSON file inside the project (never read or written anywhere else)
  if (typeof m.params === 'string' && (!m.params || outside(m.params) || m.params.split(/[\\/]/).some(s => s.startsWith('.') && s !== '.'))) bad('params', `params '${m.params}' must be a file inside the project (no leading /, no .. and no dot folders or files)`);
  const globs = (v, path) => {
    if (v === undefined) return;
    const list = typeof v === 'string' ? [v] : v;
    if (!Array.isArray(list) || !list.every(x => typeof x === 'string' && x.length)) return bad(path, `${path} must be a glob or a list of globs`);
    for (const g of list) {
      if (outside(g)) bad(path, `${path}: '${g}' must stay inside the project (no leading / or ..)`);
      else { const p = globProblem(g); if (p) bad(path, `${path}: '${g}' ${p}`); }
    }
  };
  globs(m.scenes, 'scenes');
  if (m.outputs !== undefined && !Array.isArray(m.outputs)) bad('outputs', 'outputs must be a list of globs'); else globs(m.outputs, 'outputs');
  if (m.bakes !== undefined) {
    if (!Array.isArray(m.bakes)) bad('bakes', 'bakes must be a list of { name, run, outputs?, scenes?, doc? }');
    else {
      const names = new Set();
      m.bakes.forEach((b, i) => {
        const p = `bakes[${i}]`;
        if (b === null || typeof b !== 'object' || Array.isArray(b)) return bad(p, `${p} must be an object { name, run, outputs?, scenes?, doc? }`);
        for (const k of Object.keys(b)) if (!BAKE.includes(k)) bad(`${p}.${k}`, `unknown field '${k}' in a bake (fields: ${BAKE.join(', ')})`);
        if (typeof b.name !== 'string' || !NAME.test(b.name)) bad(`${p}.name`, 'a bake needs a name of letters, digits, ., _ and -');
        else if (names.has(b.name)) bad(`${p}.name`, `two bakes are named '${b.name}'`); else names.add(b.name);
        if (typeof b.run !== 'string' || !b.run.trim()) bad(`${p}.run`, 'a bake needs run: the command that runs it, e.g. "node bake.mjs"');
        if (b.outputs !== undefined && !Array.isArray(b.outputs)) bad(`${p}.outputs`, 'outputs must be a list of globs'); else globs(b.outputs, `${p}.outputs`);
        if (b.scenes !== undefined && !Array.isArray(b.scenes)) bad(`${p}.scenes`, 'scenes must be a list of globs'); else globs(b.scenes, `${p}.scenes`);
        if (b.doc !== undefined && typeof b.doc !== 'string') bad(`${p}.doc`, 'doc must be a string');
      });
    }
  }
  if (m.page !== undefined) {
    if (m.page === null || typeof m.page !== 'object' || Array.isArray(m.page)) bad('page', 'page must be an object { dev, preview, url, run, shot, build, dist, entry }');
    else for (const [k, v] of Object.entries(m.page)) {
      if (!PAGE.includes(k)) bad(`page.${k}`, `unknown field '${k}' in page (fields: ${PAGE.join(', ')})`);
      else if (typeof v !== 'string') bad(`page.${k}`, `page.${k} must be a string`);
      else if ((k === 'dist' || k === 'entry') && outside(v)) bad(`page.${k}`, `page.${k} '${v}' must stay inside the project (no leading / or ..)`);
      else if ((k === 'dist' || k === 'entry') && hiddenPageSegment(v)) bad(`page.${k}`, `page.${k} '${v.slice(0, 200)}' names '${hiddenPageSegment(v).slice(0, 64)}': a page is never served from a dot folder or file, node_modules, .git or .daedala`);
    }
  }
  // edition: which edition of Daedala's defaults the scenes are written against (project/edition.js); none is edition 1
  if (m.edition !== undefined && !(Number.isInteger(m.edition) && m.edition >= 1 && m.edition <= LATEST_EDITION_CHECKED)) bad('edition', `edition must be a whole number from 1 to ${LATEST_EDITION_CHECKED} (the editions this Daedala knows), got ${JSON.stringify(m.edition)}`);
  if (m.daedala !== undefined && (typeof m.daedala !== 'string' || !parseRange(m.daedala))) bad('daedala', `daedala must be a semver range such as "^0.1.0", got ${JSON.stringify(m.daedala)}`);
  // cache: { maxSize }: the cap on .daedala/cache (a size such as "5G", or "off"); DAEDALA_CACHE_MAX overrides it
  if (m.cache !== undefined) {
    if (m.cache === null || typeof m.cache !== 'object' || Array.isArray(m.cache)) bad('cache', 'cache must be an object { maxSize }');
    else for (const [k, v] of Object.entries(m.cache)) {
      if (k !== 'maxSize') bad(`cache.${k}`, `unknown field '${k}' in cache (fields: maxSize)`);
      else if (!(typeof v === 'string' && (/^(0|off|none|no)$/i.test(v.trim()) || /^\d+(\.\d+)?\s*[kmgt]?b?$/i.test(v.trim()))) && v !== 0) bad('cache.maxSize', `cache.maxSize must be a size such as "5G" or "500M", or "off", got ${JSON.stringify(v)}`);
    }
  }
  // thumbnail: a picture inside the project (whether it is there and its size are warnings: thumbnail.js)
  for (const p of thumbnailShapeProblems(m.thumbnail)) bad(p.path, p.message);
  // plugins: read by the plugin registry (`daedala plugin`); only the shape is checked here: names, or objects with a name
  if (m.plugins !== undefined) {
    if (!Array.isArray(m.plugins)) bad('plugins', 'plugins must be a list of plugin names or { name, ... } objects');
    else m.plugins.forEach((p, i) => {
      const ok = (typeof p === 'string' && p.trim()) || (p && typeof p === 'object' && !Array.isArray(p) && typeof p.name === 'string' && p.name.trim());
      if (!ok) bad(`plugins[${i}]`, `plugins[${i}] must be a plugin name or an object with a name`);
    });
  }
  return out;
}

// A manifest with every default filled in (scenes always a list).
export function withDefaults(m) {
  const scenes = m.scenes === undefined ? DEFAULTS.scenes.slice() : typeof m.scenes === 'string' ? [m.scenes] : m.scenes.slice();
  return { ...m, scenes, bakes: (m.bakes ?? []).map(b => ({ outputs: [], scenes: [], ...b })), outputs: m.outputs ?? [], params: m.params ?? DEFAULTS.params, page: m.page ?? {}, plugins: m.plugins ?? [] };
}

// Read and check <dir>/daedala.json. Throws 'no_manifest' or 'bad_manifest'. Returns { dir, file, manifest (defaults filled), raw }.
export function readManifest(dir) {
  const root = resolve(dir), file = join(root, MANIFEST);
  if (!existsSync(file)) throw new DaedalaError('no_manifest', `${root} has no ${MANIFEST}.`, { hint: 'Write one with `daedala init --manifest <dir>`.' });
  let text;
  try { text = readFileIn(root, MANIFEST, { what: `The project's ${MANIFEST}`, code: 'bad_manifest', max: MANIFEST_MAX, hint: `${MANIFEST} is a plain file in the project, not a link to a file elsewhere.` }); } catch (e) {
    if (e instanceof DaedalaError) { e.details = { ...(e.details ?? {}), file }; throw e; }
    throw new DaedalaError('bad_manifest', `${file} could not be read (${e.code ?? e.message}).`, { details: { file } });
  }
  if (text === null) throw new DaedalaError('no_manifest', `${root} has no ${MANIFEST}.`, { hint: 'Write one with `daedala init --manifest <dir>`.' });
  let raw;
  try { raw = JSON.parse(text); } catch (e) {
    throw new DaedalaError('bad_manifest', `${file} is not valid JSON: ${e.message}`, { hint: 'Fix the JSON; schema/daedala.schema.json in the daedala package describes the fields.', details: { file } });
  }
  const problems = validateManifest(raw);
  if (problems.length) throw new DaedalaError('bad_manifest', `${file}: ${problems.map(p => p.message).join('; ')}`, { hint: 'schema/daedala.schema.json in the daedala package describes the fields.', details: { file, problems } });
  return { dir: root, file, manifest: withDefaults(raw), raw };
}

// Does the running Daedala satisfy the manifest's range? { want, have, ok } (ok true when no range is given).
export function versionCheck(manifest, have) {
  return { want: manifest.daedala ?? null, have, ok: manifest.daedala ? satisfies(have, manifest.daedala) : true };
}

// Write a manifest (checked first), atomically.
export function writeManifest(dir, m) {
  const problems = validateManifest(m);
  if (problems.length) throw new DaedalaError('bad_manifest', `The manifest is not valid: ${problems.map(p => p.message).join('; ')}`, { details: { problems } });
  // in the folder where it really is, the name never followed (confine.js fileIn), written by an exclusive temporary file
  // checked once made and renamed over the manifest (a link there is replaced, never written through)
  const file = fileIn(resolve(dir), MANIFEST, { what: "The project's daedala.json", code: 'bad_manifest', real: false });   // (real: false: the project's folder as named, resolved here for the first time)
  writeFileExclusive(file, JSON.stringify(m, null, 2) + '\n', { real: true });
  return file;
}

// A first manifest for an existing folder, from what is there: package.json's name, description and scripts (bake*, dev,
// preview), and the scenes folder.
export function inferManifest(dir, { daedalaVersion } = {}) {
  const root = resolve(dir);
  let pkg = readJsonInOrNull(root, 'package.json', { what: 'package.json' });
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) pkg = {};
  const name = String(pkg.name ?? root.split(/[\\/]/).pop()).toLowerCase().replace(/^@[^/]+\//, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '') || 'project';
  const m = { name };
  if (pkg.description) m.description = pkg.description;
  const scenes = ['ts', 'js', 'mjs'].filter(ext => expandGlobs(root, [`scenes/**/*.${ext}`], { limit: 2000 }).files.length);
  m.scenes = scenes.length ? scenes.map(ext => `scenes/**/*.${ext}`) : DEFAULTS.scenes.slice();
  const scripts = pkg.scripts ?? {};
  const bakes = Object.entries(scripts).filter(([k]) => /^bake(:|$)/.test(k)).map(([k]) => ({ name: k === 'bake' ? 'bake' : k.slice(5), run: `npm run ${k}`, outputs: [] }));
  if (bakes.length) m.bakes = bakes;
  m.outputs = [];
  const page = {}, port = s => s?.match(/--port[ =](\d+)/)?.[1];
  if (port(scripts.dev)) page.dev = `http://127.0.0.1:${port(scripts.dev)}/`;
  if (port(scripts.preview)) page.preview = `http://127.0.0.1:${port(scripts.preview)}/`;
  if (scripts.dev) page.run = 'npm run dev';
  if (scripts.shot) page.shot = 'npm run shot';
  if (Object.keys(page).length) m.page = page;
  if (daedalaVersion) m.daedala = `>=${daedalaVersion.replace(/-.*$/, '')}`;
  return m;
}
