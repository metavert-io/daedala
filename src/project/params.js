// Params: the values a person (or the console) turns without editing a scene. A scene declares one with
//   const wind = g.param('wind', { type: 'number', default: 4, min: 0, max: 30, step: 0.5, doc: 'Wind speed, m/s' });
// and gets its value: `--set wind=8` on the command line first, else the project's params file (daedala.json's "params",
// default daedala.params.json: { "wind": 8 }), else the default. The value is checked against its type and range. It
// reaches the cache keys through the settings it feeds; a value captured by a code op's function is not in its key, so
// pass it through that op's params setting.
import { lstatSync, statSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { DaedalaError } from '../errors.js';
import { DEFAULTS, findProjectRoot, readManifest } from './manifest.js';
import { confine, fileIn, inRealFolder, isInside, isStrictlyInside, readPlainFile, realish } from './confine.js';
import { writeFileExclusive } from '../cache/writer.js';
import { rootReal, runBox } from './context.js';
import { loadingNow } from './loading.js';
import { canonicalJSON } from '../hash.js';

let overrides = {};

// --set values for this process (the CLI sets them per command and clears them after). A load reads them once, when it
// starts (load-graph.js): its scene's params take those, whatever the process's are by the time it builds.
export function setParamOverrides(o) { overrides = { ...(o ?? {}) }; }
export const paramOverrides = () => loadingNow()?.overrides ?? overrides;
// the scene file the load this code runs in is loading (project/loading.js), so g.param finds its project; null when a
// graph is built in code, outside every load
export const loadingFileNow = () => loadingNow()?.file ?? null;

// The params file a graph built now reads: the project of the scene its load is loading, else of the running script, else
// of the working folder. null outside a project.
export function paramsFileFor(start) {
  // (in the plugins' sealed load, loading.js: none, but one asked for by its folder)
  if (!start && loadingNow()?.isolated) return null;
  const loading = loadingFileNow();
  const from = start ?? loading ?? (process.argv[1] ? dirname(resolve(process.argv[1])) : null) ?? process.cwd();
  const root = findProjectRoot(from) ?? (start || loading ? null : findProjectRoot(process.cwd()));
  if (!root) return null;
  let name = DEFAULTS.params;
  try { name = readManifest(root).manifest.params; } catch { /* a broken manifest: the default name */ }
  return paramsFileIn(root, name);
}

// <root>/<name> when it stays inside the project: the path itself, and with symbolic links resolved (the folder it is
// in, and the file when it is there), and through MCP inside the server's root (confine.js). Throws 'bad_params_file'
// (or 'outside_root') otherwise: a params file elsewhere is never read or written. name: daedala.json's "params", else
// the default (a folder with no daedala.json has the default).
export function paramsFileIn(root, name = DEFAULTS.params) {
  const abs = resolve(root, String(name));
  const hint = 'daedala.json\'s "params" names a file inside the project (default daedala.params.json), not through a link that leads out of it.';
  // (no `..` at all: a name inside the project needs none, and one after a link would climb from where the link leads)
  if (!abs.startsWith(resolve(root) + sep) || String(name).split(/[\\/]/).includes('..')) throw new DaedalaError('bad_params_file', `The params file ${name} is outside the project ${root}.`, { hint });
  // where it leads must be a file inside the project (never the project folder itself); the path used from then on has its
  // folders where they really are and its own name as named, so a link there is still refused when it is read (a plain
  // file only) and the readers and writers can check it once open (confine.js inRealFolder; real). That path, its folders
  // walked as written, must itself be inside the project and, through MCP, the server's root.
  confine(root, String(name), { what: 'The params file', code: 'bad_params_file', hint, strict: true });
  const realRoot = realish(root), at = inRealFolder(`${realRoot}${sep}${relative(resolve(root), abs)}`), box = runBox();
  if (!isStrictlyInside(realRoot, at)) throw new DaedalaError('bad_params_file', `The params file ${name} is at ${at}, outside the project ${realRoot}.`, { hint });
  if (box && !isInside(rootReal(box), at)) throw new DaedalaError('outside_root', `The params file (${at}) is outside this MCP server's root (${box}), so it is not read or written.`);
  return at;
}

const fileCache = new Map();   // file -> { mtime, values }
// The values in a params file (named by paramsFileIn/paramsFileFor): a plain file, never a link, at most 16 MB.
export function readParamsFile(file) {
  if (!file) return {};
  let st;
  try { st = lstatSync(file); } catch { return {}; }
  if (st.isSymbolicLink() || !st.isFile()) throw new DaedalaError('bad_params_file', `${file} is ${st.isSymbolicLink() ? 'a symbolic link' : 'not a plain file'}, so it is not read.`, { hint: 'The params file is a plain JSON file inside the project: replace the link with the file itself.' });
  const mtime = st.mtimeMs, c = fileCache.get(file);
  if (c && c.mtime === mtime) return c.values;
  let values;
  try { values = JSON.parse(readPlainFile(file, { max: 16 * 1024 * 1024, code: 'bad_params_file', what: 'The params file', real: true })); } catch (e) {
    if (e instanceof DaedalaError) throw e;
    throw new DaedalaError('bad_params_file', `${file} is not valid JSON: ${e.message}`, { hint: 'It holds { "name": value, ... }; `daedala params set name=value` writes it.' });
  }
  if (values === null || typeof values !== 'object' || Array.isArray(values)) throw new DaedalaError('bad_params_file', `${file} must hold an object of { "name": value }.`);
  fileCache.set(file, { mtime, values });
  return values;
}

// A stamp of everything params depend on for a scene file now (the file's params and the --set values its load reads), so
// loadGraph can tell when a scene must be built again in a long-lived process (MCP server, console). The --set values as
// canonical JSON (keys sorted): the same values given in another order are the same stamp.
export function paramsStamp(sceneFile, set = paramOverrides()) {
  const f = paramsFileFor(dirname(sceneFile));
  let m = 0; try { m = f ? statSync(f).mtimeMs : 0; } catch { /* none */ }
  return createHash('sha256').update(`${f}\0${m}\0${canonicalJSON(set ?? {})}`).digest('hex').slice(0, 12);
}

// 'name=value' -> [name, value]: the value read as JSON when it is (numbers, true, [1, 2], "text"), else as text.
export function parseAssignment(s) {
  const k = String(s).indexOf('=');
  if (k <= 0) throw Object.assign(new DaedalaError('usage', `'${s}' is not name=value.`, { hint: 'Write --set wind=8 (or a JSON value: --set size=[2,3]).' }), { exitCode: 2 });
  const name = s.slice(0, k).trim(), raw = s.slice(k + 1);
  let value; try { value = JSON.parse(raw); } catch { value = raw; }
  return [name, value];
}

// Write the params file (named by paramsFileIn: its real path): the values as they are, changed; written beside it, checked
// once made, and renamed over it, so a link at that name is replaced, never written through (writeFileExclusive real).
export function writeParams(file, changes, remove = []) {
  const cur = readParamsFile(file), next = { ...cur, ...changes };
  for (const k of remove) delete next[k];
  const sorted = Object.fromEntries(Object.keys(next).sort().map(k => [k, next[k]]));
  writeFileExclusive(fileIn(dirname(file), basename(file), { what: 'The params file', real: true }), JSON.stringify(sorted, null, 2) + '\n', { real: true });
  fileCache.delete(file);
  return sorted;
}
