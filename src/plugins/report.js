// What a project's plugins are and what state they are in, as JSON: `daedala plugin list` and `plugin show`, `doctor`, and
// the console (listPlugins, showPlugin are exported from 'daedala').
import { dirname } from 'node:path';
import { existsSync, lstatSync, readlinkSync } from 'node:fs';
import { DaedalaError, suggest } from '../errors.js';
import { describePlugin } from './define.js';
import { entryOf, loadPluginSet, planFor, pluginRootOf, sourceLabel, readPackage } from './load.js';
import { diffFiles, hashPlugin, isTrusted, lastTrusted, readLock } from './lock.js';
import { assertRunnable } from '../project/trust.js';
import { rootReal, runBox, underMcp } from '../project/context.js';
import { isInside, realish } from '../project/confine.js';
import { inspectPlugin } from './inspect.js';

// why a plugin was not looked at (its code not run to say what it contributes)
const NOT_LOOKED = {
  project: 'Not looked at: it is this project\'s own code, and nothing of a project runs until the project is trusted here (daedala project trust). Its files are listed; what it contributes is shown once the project is trusted.',
  mcp: 'Not looked at through MCP (nor in a process an MCP call started): looking runs its code, and its files are not trusted here. What the lockfile records it contributes is shown instead; the person can look with `daedala plugin show` in their terminal.',
  elsewhere: 'Not looked at: its files are not in this project (it is a link to somewhere else), so they are neither hashed nor run as this project\'s code.',
};
// Are a project's own plugin's files in the project where they really are (and, through MCP, in the server's root)?
const ownFiles = (root, dir) => { try { const r = realish(dir), box = runBox(); return !!root && isInside(realish(root), r) && (!box || isInside(rootReal(box), r)); } catch { return false; } };
const statusOfCode = code => (/_collision$/.test(code) ? 'collision' : code === 'plugin_incompatible' ? 'incompatible' : code === 'plugin_missing' ? 'missing' : 'broken');

function summary(plugin, info, set) {
  const callAs = op => set.listOps().find(o => o.op === op)?.callAs ?? op.name;
  return {
    name: plugin.name, version: plugin.version, kind: info.kind, source: info.source?.label ?? info.kind, status: 'ok', description: plugin.description,
    ops: plugin.ops.map(callAs), solvers: Object.keys(plugin.solvers), nodes: Object.keys(plugin.nodes), commands: Object.keys(plugin.commands),
    presets: Object.keys(plugin.presets), checks: plugin.checks.length,
    ...(info.namespaced ? { namespaced: true } : {}), ...(info.codeHash ? { codeHash: info.codeHash } : {}),
    ...(['git', 'npm', 'path'].includes(info.kind) ? { integrity: info.integrity, trusted: true } : {}),
  };
}

// { root, plugins: [{ name, version, kind, source, status, ops, ... }], pending: [npm packages not added] }.
// status: ok | untrusted | changed | missing | collision | incompatible | broken.
export async function listPlugins(start = process.cwd()) {
  const root = pluginRootOf(start), set = await loadPluginSet(start, { strict: false });
  const plugins = set.plugins.map(({ plugin, info }) => summary(plugin, info, set));
  const lock = root ? readLock(root) : { plugins: {} };
  for (const p of set.problems) {
    const l = lock.plugins[p.plugin];
    plugins.push({ name: p.plugin, version: l?.version ?? null, kind: p.kind, source: l ? sourceLabel(l.source) : p.kind, status: p.status && p.status !== 'ok' ? p.status : statusOfCode(p.code), error: { code: p.code, message: p.message, ...(p.hint ? { hint: p.hint } : {}) } });
  }
  return { root, daedala: set.plugins[0]?.plugin.version, plugins, pending: set.pending.map(({ package: pkg, version, reason }) => ({ package: pkg, version, reason })) };
}

// Everything about one plugin: what it contributes (looked at in the inspection process when it is not loaded), where it
// comes from, its pin and hashes, whether it is trusted here, and which files changed since it last was.
// The project is the one the loader uses (pluginRootOf: through MCP, none outside the server's root), and each plugin is
// what the loader's plan says it is, checked where it really is: a project's own plugin is hashed only when its files are
// in the project (and the MCP root), and looked at (which runs it) only when it would load, after the same check every
// import gets (assertRunnable).
export async function showPlugin(start, name) {
  const root = pluginRootOf(start), set = await loadPluginSet(start, { strict: false });
  const loaded = set.plugin(name);
  if (loaded) {
    const { plugin, info } = loaded, core = info.kind === 'core';
    const d = describePlugin(plugin, { base: info.entry ? dirname(info.entry) : null, root: info.root, core });
    if (!core) d.ops = d.ops.map(o => ({ ...o, callAs: set.listOps().find(x => x.op === plugin.ops.find(p => p.name === o.name))?.callAs ?? o.name }));
    else d.ops = d.ops.map(({ name: n, version, category }) => ({ name: n, version, category }));
    return { ...d, kind: info.kind, status: 'ok', source: info.source?.label ?? info.kind, root: info.root, ...(info.entry ? { entry: info.entry } : {}),
      ...(info.codeHash ? { codeHash: info.codeHash } : {}), ...(['git', 'npm', 'path'].includes(info.kind) ? { integrity: info.integrity, trusted: true, pin: pinOf(readLock(root).plugins[name]) } : {}),
      ...(info.namespaced ? { namespaced: true } : {}) };
  }
  const problem = set.problems.find(p => p.plugin === name);
  const plan = root ? planFor(root) : { entries: [], pending: [] };
  const e = plan.entries.find(x => (x.name ?? x.source?.path) === name);
  if (problem || e) {
    const l = e?.lock, out = { name, kind: e?.kind ?? problem.kind, status: e?.status && e.status !== 'ok' ? e.status : statusOfCode(problem?.code), source: l ? sourceLabel(l.source) : e?.source?.path ?? null,
      ...(l ? { version: l.version, pin: pinOf(l), integrity: l.integrity, recorded: l.contributes } : {}), ...(problem ? { error: { code: problem.code, message: problem.message, ...(problem.hint ? { hint: problem.hint } : {}) } } : {}) };
    const own = ['self', 'project'].includes(e?.kind ?? problem?.kind);
    // a project's own plugin whose files are not in the project (a folder in plugins/ that links elsewhere): not read here
    if (own && e?.dir && !ownFiles(root, e.dir)) { out.contributes = null; out.inspection = NOT_LOOKED.elsewhere; return out; }
    // a pinned plugin (git, npm, path) whose own folder or file is a link: the link is what is wrong with it, so that is what
    // is shown; what it leads to is not hashed or looked at (it is not the files the lockfile names)
    let rootLink = null;
    if (!own && e?.dir) { try { if (lstatSync(e.dir).isSymbolicLink()) rootLink = readlinkSync(e.dir); } catch { /* not there */ } }
    if (rootLink !== null) { out.dir = e.dir; out.links = [{ path: '.', target: rootLink, escapes: true }]; out.contributes = null; return out; }
    if (e?.dir && existsSync(e.dir)) {
      // hashed to show it, links and all (a link out of a pinned plugin's files is why it is refused: shown, never run)
      const hash = e.hash ?? hashPlugin(e.dir, { links: 'allow' }), entry = entryOf(e.dir);
      out.dir = e.dir; out.now = { integrity: hash.integrity, files: Object.keys(hash.files).length };
      const last = lastTrusted(name);
      if (last && last.integrity !== hash.integrity) out.changedSinceTrusted = { at: last.at, ...diffFiles(last.files, hash.files) };
      if (hash.links.some(x => x.escapes)) out.links = hash.links.filter(x => x.escapes);
      const refused = !!out.links && !['self', 'project'].includes(out.kind);
      if (entry) out.entry = entry;
      // Looking at a plugin runs its top-level code (inspect.js). Never for a project's own plugin that would not load (its
      // project not trusted, or the plugin really somewhere else: the plan's status), and then only past assertRunnable,
      // as an import would be; never through MCP for files not trusted here: an agent's request is not the person's look.
      // The lockfile's record of what it contributes is shown instead.
      if (own && e.status !== 'ok') { out.contributes = null; out.inspection = NOT_LOOKED.project; }
      else if (!own && underMcp() && !isTrusted(hash.integrity)) { out.contributes = null; out.inspection = NOT_LOOKED.mcp; }
      else if (entry && !refused) {
        if (own) assertRunnable(entry, { what: 'its plugins' });
        const r = inspectPlugin(e.dir, entry); out.contributes = r.ok ? r.plugin : null; if (!r.ok) out.inspectError = r.error; out.inspection = r.note;
      }
    }
    return out;
  }
  const pending = set.pending.find(p => p.package === name || readPackage(p.dir)?.name === name);
  if (pending) {
    if (underMcp()) return { name: pending.package, kind: 'npm', status: 'not added', version: pending.version, dir: pending.dir, reason: pending.reason, contributes: null, inspection: NOT_LOOKED.mcp };
    const entry = entryOf(pending.dir), r = entry ? inspectPlugin(pending.dir, entry) : { ok: false, error: { code: 'bad_plugin', message: 'no entry module' } };
    return { name: pending.package, kind: 'npm', status: 'not added', version: pending.version, dir: pending.dir, reason: pending.reason, contributes: r.ok ? r.plugin : null, ...(r.note ? { inspection: r.note } : {}), ...(r.ok ? {} : { inspectError: r.error }) };
  }
  const names = [...set.plugins.map(p => p.plugin.name), ...set.problems.map(p => p.plugin), ...set.pending.map(p => p.package)];
  const close = suggest(name, names);
  throw new DaedalaError('unknown_plugin', `There is no plugin '${name}' in ${root ?? 'this folder'}.`, { hint: close.length ? `Did you mean ${close.join(' or ')}?` : `Plugins here: ${names.join(', ')}. \`daedala plugin list\` shows them.` });
}

export function pinOf(l) {
  if (!l) return null;
  const s = l.source ?? {};
  return s.type === 'git' ? { commit: s.commit, ...(s.ref ? { ref: s.ref } : {}) } : s.type === 'npm' ? { version: s.version } : s.type === 'path' ? { path: s.path } : null;
}
