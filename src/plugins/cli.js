// `daedala plugin ...` and the commands plugins add. The command line hands over before parsing its own options, since
// plugin commands take options of their own. Every result is one JSON object with --json, like the rest of the CLI.
//
//   plugin list                          the project's plugins and their state (and npm plugins installed but not added)
//   plugin show <name>                   what one contributes, where from, its pin and hashes, trust, what changed
//   plugin add <source> [--trust]        fetch and pin (a commit SHA, an exact version, a path), hash, show what it
//                                        contributes; --trust (or answering yes) writes daedala.plugins.json and trusts it
//   plugin remove <name>                 take it out of daedala.plugins.json (and daedala.json's list)
//   plugin trust <name>                  trust its files as they are now (after a change, or on a new machine): it shows
//                                        them first and asks, or takes --yes (cli/consent.js)
//   plugin install [--trust]             fetch every pinned plugin missing here and check it; --trust trusts new ones
//   plugin new <name> [--dir <dir>]      scaffold a plugin: an op, a TSL node, a check scene, a unit test, docs
//   plugin test [name...]                run the plugins' check scenes
//   plugin run <command> [args...]       a plugin's command (also: daedala <command>, daedala <plugin>:<command>)
import { existsSync, readdirSync } from 'node:fs';
import { writeFilesIn } from '../cache/writer.js';
import { confine, isInside, isStrictlyInside, realish } from '../project/confine.js';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { DaedalaError, suggest } from '../errors.js';
import { PLUGIN_NAME } from './define.js';
import { DAEDALA_VERSION, entryOf, findRoot, loadPluginSet, planFor, readPackage, sourceLabel } from './load.js';
import { diffFiles, hashPlugin, lastTrusted, LOCKFILE, readLock, readTrust, isTrusted, trustPlugin, updateManifestPlugins, writeLock } from './lock.js';
import { inspectPlugin } from './inspect.js';
import { listPlugins, showPlugin } from './report.js';
import { dropStore, ensureNpm, fetchGit, installAsReviewed, isDir, npmInstalled, npmReviewCopy, parseSource, pathForLock } from './sources.js';
import { scaffoldFiles } from './scaffold.js';
import { satisfies } from '../project/semver.js';
import { reserveCommands } from './set.js';
import { commandOf, parsePlugin, readCommandArgs, saysYes } from '../cli/argv.js';
import { consent } from '../cli/consent.js';
import { resolveProjectDir } from '../project/registry.js';
import { plainText, projectTrust, quotePath, reviewLines, trustPreview, trustProject } from '../project/trust.js';

const SUBS = ['list', 'show', 'add', 'remove', 'trust', 'install', 'new', 'test', 'run'];
// plugin's options are read by the one parser every front end shares (src/cli/argv.js)
const parse = parsePlugin;
const usage = m => Object.assign(new DaedalaError('usage', m, { hint: 'Run `daedala plugin --help`.' }), { exitCode: 2 });

export const PLUGIN_HELP = `daedala plugin: ops, solvers, nodes, commands and presets from elsewhere

  daedala plugin list                       the project's plugins and their state
  daedala plugin show <name>                what one contributes, its source, pin, hashes and trust
  daedala plugin add <source> [--trust]     pin, hash and review a plugin; --trust adds it to daedala.plugins.json
                                            sources: ./path, github:owner/repo[#ref], https://github.com/owner/repo,
                                            any git URL (git+https://, file://), an npm package name
                                            --namespaced: its ops only as '<plugin>:<op>'; --subdir <dir> in a repo
  daedala plugin remove <name>              take it out of daedala.plugins.json
  daedala plugin trust <name>               trust its files as they are now (after a change, or on another machine)
  daedala plugin install [--trust]          fetch the pinned plugins missing here and check their hashes
  daedala plugin new <name> [--dir <dir>]   scaffold a plugin (default: plugins/<name> in a project)
  daedala plugin test [name...]             run the plugins' check scenes
  daedala plugin run <command> [args...]    run a plugin's command (also: daedala <command> or daedala <plugin>:<command>)

  --project <dir> works on that project instead of the one holding the current folder. --json: one JSON object.
  Plugins run with full access to your files: adding one is always explicit, nothing installs from a scene, and a plugin
  whose files changed since it was trusted is refused until \`daedala plugin trust\`. Whatever trusts (trust, add and
  install with --trust, new) shows what it trusts first and asks in a terminal; --yes (or --trust for add and install)
  answers for you, and with neither nothing is written.`;

// Run argv if it is a plugin command; undefined when it is the core's. ctx: { out(args, obj, text), runCore(argv) -> code,
// coreCommands: Set }.
export async function pluginMain(argv, ctx) {
  // the command is argv[0], as every front end reads it (argv.js)
  const c = commandOf(argv);
  const cmd = c.cmd;
  if (!cmd) return undefined;
  reserveCommands(ctx.coreCommands);
  if (cmd === 'plugin') {
    if (c.sub === 'run') {
      // the command's own options, as the one reading of its command line took them (argv.js readCommandArgs, which the MCP
      // server checked too); only --project and --json are Daedala's
      const a = { json: c.opts.json, ...(c.opts.project !== undefined ? { project: c.opts.project } : {}) };
      return runCommand(c.run.name, c.run, ctx, a);
    }
    const args = c.opts;
    const [sub = 'list', ...more] = args._;
    if (args.help) { ctx.out(args, { ok: true, help: PLUGIN_HELP }, PLUGIN_HELP); return 0; }
    if (!SUBS.includes(sub)) { const s = suggest(sub, SUBS); throw usage(`unknown plugin command '${sub}'${s.length ? `; did you mean ${s.join(' or ')}?` : ''}`); }
    return SUB[sub](args, more, { ...ctx, line: c });
  }
  if (ctx.coreCommands.has(cmd) || c.kind !== 'plugin-command') return undefined;
  // a plugin's command: '<plugin>:<command>', or its bare name when it has one
  const set = await loadPluginSet(process.cwd(), { strict: false });
  if (set.commands.has(cmd)) { const line = readCommandArgs(argv.slice(1), { offset: 1 }); return runCommand(cmd, line, ctx, { json: line.json }, set); }
  return undefined;
}

// line: the command's own command line as argv.js readCommandArgs read it (the one reading, which the MCP server checks)
async function runCommand(name, line, ctx, a, set) {
  if (!name) throw usage('plugin run needs a command');
  set ??= await loadPluginSet(a.project ? projectDirOf(a.project) : process.cwd(), { strict: false });
  const c = set.commands.get(name);
  if (!c) {
    const s = suggest(name, [...set.commands.keys()]);
    throw new DaedalaError('unknown_command', `No plugin here has a command '${name}'.`, { hint: s.length ? `Did you mean ${s.join(' or ')}?` : set.commands.size ? `Commands: ${[...set.commands.keys()].filter(k => k.includes(':')).join(', ')}.` : 'No plugin here adds commands.' });
  }
  const json = line.json || !!a.json;
  const lines = [];
  const r = await c.run({ _: [...line.positional], flags: { ...line.flags }, argv: [...line.argv] }, { root: set.root, json, cwd: process.cwd(), log: t => lines.push(String(t)), plugins: set, version: DAEDALA_VERSION });
  const obj = r && typeof r === 'object' && !Array.isArray(r) ? r : { result: r ?? null };
  const text = [...lines, typeof obj.text === 'string' ? obj.text : r === undefined ? '' : JSON.stringify(obj, null, 2)].filter(Boolean).join('\n');
  ctx.out({ json }, { ok: obj.ok ?? true, plugin: c.plugin, command: c.name, ...obj }, text);
  return obj.ok === false ? 1 : 0;
}

// --project: a folder or a registered name, read as the rest of the command line reads it (a name never walks up from a
// folder that does not exist to a project above it)
const projectDirOf = ref => resolveProjectDir(ref);
const projectRoot = (a, need = true) => {
  const root = findRoot(a.project ? projectDirOf(a.project) : process.cwd());
  if (!root && need) throw new DaedalaError('no_project', 'This is not inside a project (a folder with package.json, daedala.json or daedala.plugins.json).', { hint: 'cd into the project, or pass --project <dir>. `daedala init <dir>` starts one.' });
  return root;
};

// ------------------------------------------------------------------ text
const contribLines = d => {
  if (!d) return ['  contributes: unknown (it could not be looked at)'];
  const L = [];
  for (const o of d.ops ?? []) L.push(`  op      ${o.callAs ?? o.name} (v${o.version}, ${o.category}): ${o.summary}`);
  for (const k of ['solvers', 'nodes']) for (const m of d[k] ?? []) L.push(`  ${k.slice(0, -1).padEnd(7)} ${m.name}  import from '${m.import}'  (${m.file})`);
  for (const c of d.commands ?? []) L.push(`  command ${c.name}${c.summary ? `: ${c.summary}` : ''}`);
  for (const p of d.presets ?? []) L.push(`  preset  ${p.name} (${p.op})${p.summary ? `: ${p.summary}` : ''}`);
  for (const c of d.checks ?? []) L.push(`  checks  ${c}`);
  for (const w of d.warnings ?? []) L.push(`  warning ${w.path}: ${w.message}`);
  return (L.length ? L : ['  contributes nothing']).map(plainText);
};

function reviewText(r) {
  const d = r.contributes;
  const L = [`${r.name ?? '?'} ${r.version ?? ''}${d?.description ? `: ${d.description}` : ''}`.trim()];
  L.push(`  source  ${r.sourceLabel}`);
  L.push(`  files   ${r.files} (${r.integrity})`);
  if (d?.requires?.daedala) L.push(`  needs   daedala ${d.requires.daedala} (this is ${DAEDALA_VERSION}: ${r.compatible ? 'ok' : 'NOT compatible'})`);
  if (r.dependencies?.length) L.push(`  depends ${r.dependencies.join(', ')} (npm dependencies are not installed by Daedala)`);
  if (r.links?.length) L.push(`  LINKS OUTSIDE IT: ${r.links.map(x => `${x.path} -> ${x.target}`).join(', ')}`);
  if (r.inspection) L.push(`  note    ${r.inspection}`);
  if (r.changed) L.push(`  changed since trusted: ${['added', 'removed', 'changed'].map(k => r.changed[k].length ? `${k} ${r.changed[k].join(', ')}` : '').filter(Boolean).join('; ') || 'nothing'}`);
  L.push(...contribLines(d));
  if (r.inspectError) L.push(`  could not look at it: ${r.inspectError.message}`);
  for (const c of r.collisions ?? []) L.push(`  COLLISION ${c.message}`);
  // (what a plugin says of itself, and its files' names, shown as plain text: project/trust.js plainText)
  return L.map(plainText).join('\n');
}

// Everything to know before trusting a plugin's files: hash them (a link out of them refuses it: 'plugin_symlink'), look
// at them in the inspection process (its entry must be inside them), check names and the Daedala version.
async function review(dir, { root, label }) {
  const { entryInfo } = await import('./load.js');
  const hash = hashPlugin(dir), { entry, problem } = entryInfo(dir);
  const insp = entry ? inspectPlugin(dir, entry) : { ok: false, error: problem ? { code: problem.code, message: problem.message } : { code: 'bad_plugin', message: `${dir} has no entry module (index.js, or package.json's "daedala": { "plugin": "./x.js" })` } };
  const d = insp.ok ? insp.plugin : null, pkg = readPackage(dir);
  const deps = Object.keys(pkg?.dependencies ?? {}).filter(x => !['daedala', 'three'].includes(x));
  return {
    name: d?.name ?? null, version: d?.version ?? null, sourceLabel: label, dir, entry, integrity: hash.integrity, codeHash: hash.codeHash, files: Object.keys(hash.files).length, fileHashes: hash.files,
    links: hash.links.filter(x => x.escapes), dependencies: deps, contributes: d, compatible: !d?.requires?.daedala || satisfies(DAEDALA_VERSION, d.requires.daedala),
    ...(insp.note ? { inspection: insp.note } : {}), ...(insp.ok ? {} : { inspectError: insp.error }), root,
  };
}

// Names the plugin would take that the core or another plugin of the project already has.
async function collisionsOf(r, root, { namespaced = false, replacing = null } = {}) {
  if (!r.contributes) return [];
  const set = await loadPluginSet(root, { strict: false }), out = [];
  const others = n => { const op = set.ops.get(n); if (!op) return null; const p = set.listOps().find(o => o.op === op)?.source?.plugin; return p === replacing ? null : p ?? 'core'; };
  if (set.plugin(r.name) && r.name !== replacing) out.push({ code: 'plugin_collision', message: `the project already has a plugin named '${r.name}'` });
  for (const o of r.contributes.ops) {
    if (o.name.includes(':') || namespaced) continue;
    const by = others(o.name);
    if (by) out.push({ code: 'op_collision', op: o.name, other: by, message: `op '${o.name}' is taken by ${by === 'core' ? "Daedala's core (core names win)" : `plugin '${by}'`}: add it with --namespaced to use it as '${r.name}:${o.name}'` });
  }
  return out;
}

const publicReview = r => { const { fileHashes, root, ...rest } = r; return rest; };

// A command that trusts shows what it will trust, then waits for the person's yes before it writes anything
// (cli/consent.js): the review on the command's output, the question only when that output is the terminal.
const agree = (ctx, review, question) => consent(ctx.line, { review, question, say: ctx.say ?? (t => ctx.out({ json: false }, null, t)), interactive: !!ctx.interactive?.() });

const lockEntry = (r, source, extra = {}) => ({
  version: r.version, source, integrity: r.integrity,
  contributes: { ops: (r.contributes?.ops ?? []).map(o => o.name), solvers: (r.contributes?.solvers ?? []).map(m => m.name), nodes: (r.contributes?.nodes ?? []).map(m => m.name), commands: (r.contributes?.commands ?? []).map(c => c.name), presets: (r.contributes?.presets ?? []).map(p => p.name) },
  ...extra,
});

// ------------------------------------------------------------------ sub-commands
const SUB = {
  async list(a, _, ctx) {
    const r = await listPlugins(a.project ? projectDirOf(a.project) : process.cwd());
    const L = r.plugins.map(p => `${p.status === 'ok' ? '' : `${p.status.toUpperCase()} `}${p.name.padEnd(16)} ${String(p.version ?? '').padEnd(10)} ${p.kind.padEnd(8)} ${p.status === 'ok' ? `${p.ops.length} ops${p.nodes.length ? `, ${p.nodes.length} nodes` : ''}${p.solvers.length ? `, ${p.solvers.length} solvers` : ''}${p.commands.length ? `, ${p.commands.length} commands` : ''}${p.presets.length ? `, ${p.presets.length} presets` : ''}` : p.error.message}${p.kind !== 'core' && p.source ? `  ${p.source}` : ''}`);
    for (const p of r.pending) L.push(`not added      ${p.package} ${p.version}: ${p.reason}`);
    ctx.out(a, { ok: true, ...r }, `${r.root ?? '(no project)'}\n${L.join('\n')}`);
    return 0;
  },

  async show(a, [name], ctx) {
    if (!name) throw usage('plugin show needs a plugin name');
    const r = await showPlugin(a.project ? projectDirOf(a.project) : process.cwd(), name);
    const d = r.status === 'ok' ? r : r.contributes;
    const L = [`${r.name} ${r.version ?? ''}  ${r.status}${r.kind ? `  (${r.kind}${r.source && r.kind !== 'core' ? `: ${r.source}` : ''})` : ''}`];
    if (r.description) L.push(`  ${r.description}`);
    if (r.error) L.push(`  ${r.error.message}${r.error.hint ? `\n  hint: ${r.error.hint}` : ''}`);
    if (r.integrity) L.push(`  integrity ${r.integrity}${r.now && r.now.integrity !== r.integrity ? `, now ${r.now.integrity}` : ''}`);
    if (r.changedSinceTrusted) L.push(`  changed since trusted (${r.changedSinceTrusted.at}): ${['added', 'removed', 'changed'].map(k => r.changedSinceTrusted[k].length ? `${k} ${r.changedSinceTrusted[k].join(', ')}` : '').filter(Boolean).join('; ')}`);
    if (r.kind === 'core') L.push(`  ${r.ops.length} ops, ${r.solvers.length} solvers, ${r.nodes.length} nodes (daedala find lists the ops)`);
    else if (r.status !== 'ok' && !r.contributes && r.recorded) L.push(`  recorded in ${LOCKFILE}: ${['ops', 'solvers', 'nodes', 'commands', 'presets'].map(k => (r.recorded[k]?.length ? `${k} ${r.recorded[k].join(', ')}` : '')).filter(Boolean).join('; ') || 'nothing'}`);
    else L.push(...contribLines(d));
    if (r.inspection && r.status !== 'ok') L.push(`  note    ${r.inspection}`);
    ctx.out(a, { ok: true, plugin: r }, L.map(plainText).join('\n'));
    return 0;
  },

  async add(a, [spec], ctx) {
    if (!spec) throw usage('plugin add needs a source: a GitHub URL, an npm package name or a path');
    const root = projectRoot(a), source = parseSource(spec, { subdir: a.subdir ?? '' }), yes = saysYes(ctx.line);
    // fetched: a checkout this add put in the store, removed again unless the person trusts it (what was only looked at
    // does not stay on this machine for a lockfile to name later)
    let dir, lockSource, reviewCopy = null, fetched = null, added = false;
    try {
    if (source.type === 'git') {
      const f = fetchGit(source);
      fetched = f.fresh ? { url: source.url, commit: f.commit } : null;
      dir = f.dir; lockSource = { type: 'git', url: source.url, ...(source.ref ? { ref: source.ref } : {}), commit: f.commit, ...(source.subdir ? { subdir: source.subdir } : {}) };
    } else if (source.type === 'npm') {
      // installed already, or --trust (--yes): the project's copy (installed as before). Otherwise a copy in a private
      // temporary folder to look at: the project's package.json and node_modules change only once it is trusted
      if (npmInstalled(source, root) || yes) { const n = ensureNpm(source, root); dir = n.dir; lockSource = { type: 'npm', package: source.package, version: n.version }; }
      else { reviewCopy = npmReviewCopy(source); dir = reviewCopy.dir; lockSource = { type: 'npm', package: source.package, version: reviewCopy.version }; }
    } else {
      if (!isDir(source.path) && !existsSync(source.path)) throw new DaedalaError('not_found', `${source.path} does not exist.`);
      const rel = relative(join(root, 'plugins'), source.path);
      if (!rel.startsWith('..') && !rel.startsWith('/')) throw new DaedalaError('already_loaded', `${source.path} is in the project's plugins/ folder, so it already loads as the project's own code.`, { hint: 'Nothing to add. `daedala plugin list` shows it.' });
      dir = source.path; lockSource = { type: 'path', path: pathForLock(source.path, root) };
    }
    const r = await review(dir, { root, label: sourceLabel(lockSource) });
    if (!r.contributes && !yes) throw new DaedalaError('inspect_failed', `Could not look at what ${spec} contributes: ${r.inspectError?.message}`, { hint: 'Read its source before trusting it; --trust adds it anyway, and it is then checked when it loads.', details: publicReview(r) });
    if (r.contributes && !r.compatible) throw new DaedalaError('plugin_incompatible', `${r.name} ${r.version} needs daedala ${r.contributes.requires.daedala}; this is ${DAEDALA_VERSION}.`, { details: publicReview(r) });
    const name = r.name ?? (source.package ?? spec).split('/').pop().replace(/^daedala-plugin-/, '');
    const replacing = readLock(root).plugins[name] ? name : null;
    r.collisions = await collisionsOf(r, root, { namespaced: !!a.namespaced, replacing });
    const before = lastTrusted(name);
    if (before && before.integrity !== r.integrity) r.changed = diffFiles(before.files, r.fileHashes);
    const text = reviewText(r);
    if (r.collisions.length) throw new DaedalaError(r.collisions[0].code, `${name} cannot be added: ${r.collisions.map(c => c.message).join('; ')}.`, { hint: r.collisions.some(c => c.code === 'op_collision') ? 'Add it with --namespaced, so its ops are only <plugin>:<op>.' : 'Remove the other one first.', details: publicReview(r) });
    // the review first, then the person's yes (--trust or --yes, or the answer in a terminal); nothing is written before
    if (!await agree(ctx, text, `Trust ${plainText(name)} and add it? It will run with full access to your files.`)) {
      ctx.out(a, { ok: true, added: false, trusted: false, needs: 'trust', review: publicReview(r) }, a.json ? null : `Not added. To trust it and add it: daedala plugin add ${spec} --trust${a.namespaced ? ' --namespaced' : ''}`);
      return 0;
    }
    // trusted after looking at a review copy: now install it into the project, and it must be the very files reviewed
    if (reviewCopy) { const n = installAsReviewed(source, root, { version: lockSource.version, integrity: r.integrity }); r.dir = n.dir; }
    // (the lockfile as it is now, after the question: what else changed in it meanwhile stays)
    const lock = readLock(root);
    lock.plugins[name] = lockEntry(r, lockSource, a.namespaced ? { namespaced: true } : {});
    writeLock(root, lock);
    trustPlugin({ integrity: r.integrity, name, version: r.version, source: sourceLabel(lockSource), files: r.fileHashes });
    const manifest = updateManifestPlugins(root, list => (list.some(p => (typeof p === 'string' ? p : p?.name) === name) ? list : [...list, name]));
    added = true;
    ctx.out(a, { ok: true, added: true, trusted: true, replaced: !!replacing, lockfile: join(root, LOCKFILE), manifest, review: publicReview(r) }, `${replacing ? 'updated' : 'added'} ${name} ${r.version} (${sourceLabel(lockSource)}) to ${join(root, LOCKFILE)}; trusted here`);
    return 0;
    } finally { reviewCopy?.drop(); if (fetched && !added) { try { dropStore(fetched); } catch { /* best effort */ } } }
  },

  async remove(a, [name], ctx) {
    if (!name) throw usage('plugin remove needs a plugin name');
    const root = projectRoot(a), lock = readLock(root);
    if (!lock.plugins[name]) {
      const own = planFor(root).entries.find(e => e.kind === 'project' && (e.source?.path === `plugins/${name}` || e.source?.path?.startsWith(`plugins/${name}.`)));
      if (own) throw new DaedalaError('own_plugin', `${name} is a folder in the project's plugins/, not an added plugin.`, { hint: `Delete ${own.dir} to remove it.` });
      const s = suggest(name, Object.keys(lock.plugins));
      throw new DaedalaError('unknown_plugin', `${LOCKFILE} has no plugin '${name}'.`, { hint: s.length ? `Did you mean ${s.join(' or ')}?` : `It has: ${Object.keys(lock.plugins).join(', ') || 'none'}.` });
    }
    const was = lock.plugins[name];
    delete lock.plugins[name];
    writeLock(root, lock);
    const manifest = updateManifestPlugins(root, list => list.filter(p => (typeof p === 'string' ? p : p?.name) !== name));
    const hint = was.source?.type === 'npm' ? ` (npm uninstall ${was.source.package} removes the package too)` : '';
    ctx.out(a, { ok: true, removed: name, source: was.source, manifest }, `removed ${name} from ${join(root, LOCKFILE)}${hint}`);
    return 0;
  },

  async trust(a, [name], ctx) {
    if (!name) throw usage('plugin trust needs a plugin name');
    const root = projectRoot(a), lock = readLock(root), l = lock.plugins[name];
    if (!l) throw new DaedalaError('unknown_plugin', `${LOCKFILE} has no plugin '${name}'.`, { hint: 'Plugins from elsewhere are added with `daedala plugin add <source>`; plugins in the project\'s plugins/ need no trust.' });
    const e = planFor(root).entries.find(x => x.name === name);
    if (e.status === 'missing') throw new DaedalaError('plugin_missing', `${name}'s files are not on this machine.`, { hint: '`daedala plugin install` fetches them first.' });
    // a broken entry (a bad lock entry, links out of its files, an entry outside them) is never trusted as it is
    if (e.status === 'broken' && e.problem) throw new DaedalaError(e.problem.code, e.problem.message, { hint: e.problem.hint });
    if (l.source.type === 'git' && e.hash.integrity !== l.integrity) throw new DaedalaError('plugin_changed', `${name}'s copy in the store is not the pinned commit's files.`, { hint: '`daedala plugin install` fetches the pinned commit again. To use another commit, add it again: `daedala plugin add <url>#<ref> --trust`.' });
    const r = await review(e.dir, { root, label: sourceLabel(l.source) });
    if (!r.contributes) throw new DaedalaError('inspect_failed', `Could not look at what ${name} contributes now: ${r.inspectError?.message}`, { details: publicReview(r) });
    if (r.name !== name) throw new DaedalaError('plugin_renamed', `${name}'s files now define plugin '${r.name}'.`, { hint: `Remove it and add it again.` });
    if (!r.compatible) throw new DaedalaError('plugin_incompatible', `${name} ${r.version} needs daedala ${r.contributes.requires.daedala}; this is ${DAEDALA_VERSION}.`);
    const before = lastTrusted(name);
    if (before && before.integrity !== r.integrity) r.changed = diffFiles(before.files, r.fileHashes);
    r.collisions = await collisionsOf(r, root, { namespaced: !!l.namespaced, replacing: name });
    if (r.collisions.length) throw new DaedalaError(r.collisions[0].code, `${name} as it is now collides: ${r.collisions.map(c => c.message).join('; ')}.`, { details: publicReview(r) });
    const changed = l.integrity !== r.integrity;
    // pinned and trusted as it is: nothing to write, nothing to ask
    if (!changed && isTrusted(r.integrity)) { ctx.out(a, { ok: true, trusted: name, changed: false, review: publicReview(r) }, `${reviewText(r)}\nnothing to do: ${plainText(name)} is trusted as it is`); return 0; }
    // the review first (its files, what they contribute, which changed since it was last trusted), then the person's yes
    // (--yes, or the answer in a terminal); neither the lockfile nor the trust store is written before
    if (!await agree(ctx, reviewText(r), `Trust ${plainText(name)} ${plainText(r.version)} as it is now? It will run with full access to your files.`)) {
      ctx.out(a, { ok: true, trusted: false, needs: 'yes', changed, review: publicReview(r) }, `Not trusted; nothing written. To trust it: daedala plugin trust ${quotePath(name)}${a.project ? ` --project ${quotePath(a.project)}` : ''} --yes`);
      return 0;
    }
    // (the lockfile as it is now, after the question: an entry that changed meanwhile is not what was shown)
    const fresh = readLock(root);
    if (JSON.stringify(fresh.plugins[name] ?? null) !== JSON.stringify(l)) throw new DaedalaError('plugin_changed', `${name}'s entry in ${LOCKFILE} changed while its review was shown, so it was not trusted.`, { hint: 'Run the command again to see it as it is now.' });
    const source = l.source.type === 'npm' ? { ...l.source, version: e.installed ?? l.source.version } : l.source;
    fresh.plugins[name] = lockEntry(r, source, l.namespaced ? { namespaced: true } : {});
    writeLock(root, fresh);
    trustPlugin({ integrity: r.integrity, name, version: r.version, source: sourceLabel(source), files: r.fileHashes });
    ctx.out(a, { ok: true, trusted: name, changed, review: publicReview(r) }, `trusted ${plainText(name)} ${plainText(r.version)} as it is now${changed ? ` (updated ${LOCKFILE})` : ''}`);
    return 0;
  },

  async install(a, _, ctx) {
    const { badEntry } = await import('./load.js');
    const root = projectRoot(a), lock = readLock(root), results = [], trust = readTrust(), yes = saysYes(ctx.line);
    for (const [name, l] of Object.entries(lock.plugins)) {
      // the entry's shape first: nothing a broken (or hostile) entry names is fetched, read or looked up
      const bad = badEntry(name, l);
      if (bad) { results.push({ name, source: String(l?.source?.type ?? '?'), status: 'error', error: { code: 'bad_lockfile', message: `${LOCKFILE}: plugin '${name}' ${bad}.`, hint: 'Restore the lockfile from version control, or remove the entry and add the plugin again.' } }); continue; }
      const res = { name, source: sourceLabel(l.source) };
      try {
        let dir;
        if (l.source.type === 'git') {
          // a repository on this machine is fetched only when you name it yourself (plugin add), never from a lockfile
          // someone else wrote (DAEDALA_PLUGIN_FILE_URLS=1 allows it, for local mirrors and tests)
          if (/^file:/i.test(l.source.url) && process.env.DAEDALA_PLUGIN_FILE_URLS !== '1') throw new DaedalaError('file_url_refused', `${name}'s source is a repository on this machine (${l.source.url}): \`plugin install\` does not fetch those from a lockfile.`, { hint: `If you know this repository, add it yourself: daedala plugin add ${l.source.url}#${l.source.commit} --trust` });
          let f = fetchGit(l.source);
          if (hashPlugin(f.dir).integrity !== l.integrity) { dropStore(l.source); f = fetchGit(l.source); res.refetched = true; }
          dir = f.dir;
        } else if (l.source.type === 'npm') dir = ensureNpm(l.source, root, { install: false }).dir;
        else { dir = resolve(root, l.source.path); if (!existsSync(dir)) throw new DaedalaError('plugin_missing', `${dir} does not exist on this machine.`); }
        const h = hashPlugin(dir);
        if (h.integrity !== l.integrity) throw new DaedalaError('plugin_changed', `${name}'s files do not match ${LOCKFILE}.`, { hint: l.source.type === 'git' ? 'The pinned commit gives other files than were pinned: the history was rewritten, or the lockfile was edited.' : `\`daedala plugin show ${name}\` says what changed; \`daedala plugin trust ${name}\` trusts it as it is.` });
        if (isTrusted(l.integrity, trust)) res.status = 'ok';
        else if (yes) {
          const r = await review(dir, { root, label: res.source });
          if (!r.contributes) throw new DaedalaError('inspect_failed', `Could not look at ${name}: ${r.inspectError?.message}`);
          if (r.integrity !== l.integrity) throw new DaedalaError('plugin_changed', `${name}'s files changed while they were being looked at.`, { hint: 'Run the command again.' });
          res.review = publicReview(r); res.status = 'untrusted';
          // its review first, then the yes the command line gave (--trust or --yes: cli/consent.js)
          if (await agree(ctx, reviewText(r), `Trust ${plainText(name)}?`)) {
            trustPlugin({ integrity: l.integrity, name, version: l.version, source: res.source, files: h.files });
            res.status = 'trusted';
          }
        } else { res.status = 'untrusted'; const r = await review(dir, { root, label: res.source }); res.review = publicReview(r); }
      } catch (e) {
        if (!(e instanceof DaedalaError)) throw e;
        res.status = 'error'; res.error = e.toJSON();
      }
      results.push(res);
    }
    const bad = results.filter(r => r.status === 'error'), untrusted = results.filter(r => r.status === 'untrusted');
    const text = results.map(r => `${r.status.padEnd(9)} ${r.name} (${r.source})${r.error ? `: ${r.error.message}` : ''}${r.status === 'untrusted' ? `\n${reviewText(r.review).split('\n').map(x => `    ${x}`).join('\n')}` : ''}`).join('\n')
      + (untrusted.length ? `\n${untrusted.length} not trusted here: \`daedala plugin install --trust\` trusts them after you have read the above` : '') || 'No plugins pinned.';
    ctx.out(a, { ok: !bad.length, root, results }, text);
    return bad.length ? 1 : 0;
  },

  async new(a, [name], ctx) {
    if (!name || !PLUGIN_NAME.test(name) || name === 'core') throw usage(`plugin new needs a name: lowercase letters, digits and - (got ${JSON.stringify(name ?? '')})`);
    // in a project: its plugins/ folder; elsewhere (or in a plugin's own repo, or in Daedala itself): a folder of its own
    const root = findRoot(a.project ? projectDirOf(a.project) : process.cwd()), project = root && !isPluginRoot(root) && readPackage(root)?.name !== 'daedala';
    // --dir: the folder the person named (a link there followed to where they mean); else, in a project, plugins/<name>
    // where it really is, which must be inside the project (a plugins/ that is a link out of it is refused, never written
    // through); else a folder of its own in the working folder
    const named = a.dir !== undefined;
    const dir = named ? resolve(a.dir) : project ? confine(root, join('plugins', name), { what: 'The new plugin\'s folder', strict: true, hint: 'Make plugins/ a plain folder in the project, or give --dir <dir>.' }) : resolve(`daedala-plugin-${name}`);
    if (existsSync(dir) && readdirSync(dir).length) throw new DaedalaError('not_empty', `${dir} exists and is not empty.`, { hint: 'Give a new folder with --dir.' });
    // (a plugin of the project: where it really is, inside the project's plugins/ folder where that really is)
    const inProject = !!root && isStrictlyInside(realish(join(root, 'plugins')), realish(dir)) && isInside(realish(root), realish(join(root, 'plugins')));
    const files = scaffoldFiles(name);
    // a plugin made here is this person's code: a trusted project stays trusted with it (its list of plugins is part of
    // what its trust covers), and a plugin folder of its own is trusted as it is made (project/trust.js). Either is
    // shown first, as it will be with the new plugin in it, and made only on the person's yes (cli/consent.js).
    const before = inProject ? projectTrust(root) : null;
    const target = before?.trusted && before.state !== 'builtin' ? root : !inProject ? dir : null;
    // (in the folder named, new or empty: each file at its own name in its real folder, never through a link; followed
    // through a link only to the folder the person named with --dir)
    const make = () => writeFilesIn(dir, files, { what: 'The new plugin', followLink: named });
    if (target) {
      const at = realish(target), base = realish(dir);
      const preview = trustPreview(target, { overlay: Object.fromEntries(Object.entries(files).map(([f, t]) => [relative(at, join(base, f)).split(sep).join('/'), t])) });
      if (!await agree(ctx, reviewLines(preview).join('\n'), target === root ? `Make ${dir} and trust ${plainText(preview.name)} again with it?` : `Make ${dir} and trust it?`)) {
        ctx.out(a, { ok: true, dir, made: false, trusted: false, needs: 'yes', review: preview }, `Nothing made. To make it and trust ${target === root ? `${plainText(preview.name)} again with it` : 'it'}: daedala plugin new ${name}${named ? ` --dir ${quotePath(a.dir)}` : ''}${a.project ? ` --project ${quotePath(a.project)}` : ''} --yes`);
        return 0;
      }
      make();
      trustProject(target, { via: 'plugin new', expect: preview });
    } else make();   // (in a project not trusted here, or in Daedala itself: nothing is trusted)
    ctx.out(a, { ok: true, dir, files: Object.keys(files), inProject: !!inProject, next: inProject ? [`daedala plugin test ${name}`, `daedala describe ${name.replace(/-/g, '_')}`] : [`cd ${relative(process.cwd(), dir)}`, 'daedala plugin test'] },
      `made ${dir}: ${Object.keys(files).join(', ')}\n${inProject ? `it loads with this project's scenes; next: daedala plugin test ${name}` : `next: cd ${relative(process.cwd(), dir) || '.'} && daedala plugin test   (in a project: put it in plugins/, or daedala plugin add <path>)`}`);
    return 0;
  },

  async test(a, names, ctx) {
    const set = await loadPluginSet(a.project ? projectDirOf(a.project) : process.cwd(), { strict: true });
    const mine = set.plugins.filter(p => p.info.kind !== 'core');
    const chosen = names.length ? names.map(n => mine.find(p => p.plugin.name === n) ?? (() => { throw new DaedalaError('unknown_plugin', `There is no plugin '${n}' here.`, { hint: `Plugins: ${mine.map(p => p.plugin.name).join(', ') || 'none'}.` }); })()) : mine;
    const paths = [];
    // a check path that leads out of its plugin's folder is an error (the loader refuses such a plugin already)
    for (const { plugin, info } of chosen) for (const c of plugin.checks) {
      const p = info.resolve ? info.resolve(c) : c instanceof URL ? c.pathname : resolve(dirname(info.entry), String(c));
      if (existsSync(p)) paths.push(p);
    }
    if (!paths.length) { ctx.out(a, { ok: true, passed: 0, failed: 0, known: 0, results: [], note: 'no checks' }, chosen.length ? 'These plugins have no checks.' : 'No plugins here.'); return 0; }
    return ctx.runCore(['test', ...paths, ...(a.json ? ['--json'] : [])]);
  },
};

const isPluginRoot = root => { const pkg = readPackage(root); return !!pkg?.daedala?.plugin; };
