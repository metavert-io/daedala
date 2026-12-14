// One project in full, for `daedala project show` and the console: its manifest, scenes, bakes with the files they wrote,
// outputs, params, page, the Daedala version it wants, and its cache.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MANIFEST, readManifest, versionCheck, withDefaults } from './manifest.js';
import { expandGlobs } from './glob.js';
import { loadRegistry } from './registry.js';
import { tailLog } from './log.js';
import { readOutputs } from './outputs.js';
import { listSnapshots } from './snapshots.js';
import { thumbnailInfo } from './thumbnail.js';
import { paramsFileIn, readParamsFile } from './params.js';
import { confine, isInside, readPlainRange, realish, statePath, statePathOrNull } from './confine.js';
import { runBox } from './context.js';
import { DaedalaError } from '../errors.js';

// files matched by globs, with their total size and newest time; the first `list` of them by name
export function fileSummary(root, globs, list = 200) {
  const { files, truncated } = globs.length ? expandGlobs(root, globs) : { files: [], truncated: false };
  let bytes = 0, newest = 0;
  const rows = files.map(f => {
    let s = null; try { s = statSync(join(root, f)); } catch { /* gone meanwhile */ }
    if (s) { bytes += s.size; newest = Math.max(newest, s.mtimeMs); }
    return { file: f, bytes: s?.size ?? 0, mtime: s ? new Date(s.mtimeMs).toISOString() : null };
  });
  return { globs, count: files.length, bytes, newest: newest ? new Date(newest).toISOString() : null, truncated, files: rows.slice(0, list) };
}

// (a cache folder that leads out of its project, through a link, is not looked in: confine.js)
export function cacheSummary(dir) {
  let entries = 0, bytes = 0;
  const at = statePathOrNull(dir, "The project's cache");
  if (at) { try { for (const e of readdirSync(at, { withFileTypes: true })) if (e.isFile() && e.name.endsWith('.dgeo')) { entries++; bytes += statSync(join(at, e.name)).size; } } catch { /* no cache yet */ } }
  return { dir, entries, bytes };
}

// A scene is a module whose default export is a graph; the rest a manifest's globs match (helpers a scene imports, bake
// steps, plans) are listed as modules, never offered as scenes.
// (files the glob found: plain files in real folders of the project; each looked into as a plain file, its first 4 MB)
const SCENE_RE = /export\s+default\b/;
export function splitScenes(root, files) {
  const scenes = [], modules = [];
  for (const f of files) {
    let text = '';
    // (where it really is, inside the project, and still that once open: a file that leads out is listed as a module)
    try { text = readPlainRange(confine(root, f, { what: 'A scene file' }), { bytes: 4 * 1024 * 1024, what: 'A scene file', real: true }).buf.toString('utf8'); } catch { /* unreadable: list it as a module */ }
    (SCENE_RE.test(text) ? scenes : modules).push(f);
  }
  return { scenes, modules };
}

// Inside an MCP root (a call's, or a process one started: context.js runBox), a project outside it is not shown, and
// nothing of it is read ('outside_root'); one inside it is read where it really is.
export function showProject(dir, { version } = {}) {
  const box = runBox();
  let root = resolve(dir);
  if (box) {
    let at = null;
    try { at = realish(root); } catch { /* a loop of links: where it is cannot be told, so it is outside */ }
    if (!at || !isInside(box, at)) throw new DaedalaError('outside_root', `The project ${at ?? root} is outside this MCP server's root (${box}), so it is not shown.`, { hint: 'Paths through MCP, links followed, stay inside the root the user started `daedala mcp --root <dir>` with.' });
    root = at;
  }
  let m, problems = null;
  const hasManifest = existsSync(join(root, MANIFEST));
  try { m = readManifest(root).manifest; } catch (e) {
    if (e.code === 'bad_manifest') problems = e.details?.problems ?? [{ path: '', message: e.message }];
    m = withDefaults({ name: root.split(/[\\/]/).pop() });
  }
  const thumb = hasManifest ? thumbnailInfo(root, m) : null;
  // only a params file inside the project is read (paramsFileIn)
  let params = null, paramsFile = null;
  try { paramsFile = paramsFileIn(root, m.params); } catch (e) { params = { $error: e.message }; }
  if (paramsFile && existsSync(paramsFile)) { try { params = readParamsFile(paramsFile); } catch (e) { params = { $error: e.message }; } }
  // what Daedala keeps in .daedala, read only where it stays in the project (or a trusted project linked it): confine.js
  const state = join(root, '.daedala'), warnings = [];
  const fromState = (f, empty) => { try { statePath(state, "The project's .daedala folder"); return f(); } catch (e) { if (e?.code !== 'outside_project' && e?.code !== 'outside_root') throw e; if (!warnings.length) warnings.push(`${e.message} Its cache, log, graph snapshots and records are not shown.`); return empty; } };
  return {
    name: m.name, title: m.title ?? null, description: m.description ?? null, dir: root,
    manifest: hasManifest ? m : null, problems,
    registered: loadRegistry().projects.some(p => p.dir === root),
    daedala: version ? versionCheck(m, version) : null,
    ...splitScenes(root, expandGlobs(root, m.scenes).files),
    bakes: m.bakes.map(b => ({ name: b.name, run: b.run, doc: b.doc ?? null, scenes: b.scenes.length ? expandGlobs(root, b.scenes).files : [], outputs: fileSummary(root, b.outputs, 50) })),
    outputs: fileSummary(root, m.outputs),
    params: { file: m.params, exists: params !== null, values: params ?? {} },
    page: m.page,
    plugins: m.plugins ?? [],
    cache: cacheSummary(join(state, 'cache')),
    recorded: fromState(() => Object.keys(readOutputs(state).files).length, 0),
    graphs: fromState(() => listSnapshots(state).map(g => ({ graph: g.graph, hash: g.hash, ts: g.ts, nodes: g.nodes })), []),
    activity: activity(state),
    thumbnail: thumb ? (({ file, ...t }) => t)(thumb) : null,
    warnings: [...(hasManifest && !thumb ? ['no thumbnail: add "thumbnail": "thumbnail.jpg" (1280 x 720) to daedala.json, or take one with `daedala project thumbnail --from-page`'] : []), ...(thumb?.warnings ?? []), ...warnings],
  };
}

// the latest cook and bake, and the latest failure, from the end of the log
function activity(state) {
  const ev = tailLog(state), pick = f => { for (let i = ev.length - 1; i >= 0; i--) if (f(ev[i])) return ev[i]; return null; };
  const brief = e => e && { ts: e.ts, source: e.source, ...(e.agent ? { agent: e.agent } : {}), run: e.run, ...(e.graph ? { graph: e.graph } : {}), ...(e.bake ? { bake: e.bake } : {}), ok: e.ok, ms: e.ms, ...(e.error ? { error: e.error } : {}), ...(e.cooked !== undefined ? { cooked: e.cooked, cached: e.cached } : {}) };
  return { lastCook: brief(pick(e => e.type === 'cook.end')), lastBake: brief(pick(e => e.type === 'bake.end')), lastFailure: brief(pick(e => (e.type === 'cook.end' || e.type === 'bake.end') && !e.ok)) };
}
