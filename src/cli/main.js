// The daedala command. Every command takes --json and then prints exactly one JSON object:
//   { "ok": true, ... }   or   { "ok": false, "error": { "code", "message", "node"?, "op"?, "hint"?, "details"? } }
// Exit status: 0 success, 1 failure (error or failed check), 2 bad command line.
import { readdirSync, statSync, lstatSync, readFileSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve, relative, extname, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { pluginMain } from '../plugins/cli.js';
import { loadPluginSet } from '../plugins/load.js';
import { reserveCommands } from '../plugins/set.js';
import { listPlugins } from '../plugins/report.js';
import { loadGraph, cook, stats, render, registry, describeOp, DaedalaError, getGpu } from '../index.js';
import { engineOf } from '../graph/graph.js';
import { RENDER_RANGES, RENDER_VIEWS, auditHitCamera, parseCam, parseClip, parseFrames } from '../render/render.js';
import { renderFits } from '../geo/limits.js';
import { suggest } from '../errors.js';
import { MANIFEST, inferManifest, writeManifest, findProjectRoot as findProjectRootFrom } from '../project/manifest.js';
import { thumbnailInfo } from '../project/thumbnail.js';
import { addProject, removeProject, listProjects, discoverProjects, resolveProjectDir, tidyRegistry } from '../project/registry.js';
import { showProject } from '../project/show.js';
import { declaredSource, rootReal, runBox, underMcp, withAllowLoose, withRunContext } from '../project/context.js';
import { confine, fileIn, isInside, isStrictlyInside, makeFolder, readJsonInOrNull, readPlainRange, realish } from '../project/confine.js';
import { folderToFill, writeFileExclusive, writeFilesIn } from '../cache/writer.js';
import { readLog, followLog, formatEvent, parseSince, flushLogs } from '../project/log.js';
import { runBake } from '../project/bake.js';
import { cacheReport, pruneCache, indexFileFor, parseSize, cacheCap, formatSize } from '../project/cacheindex.js';
import { listSnapshots, readSnapshot, findKey, currentKeys } from '../project/snapshots.js';
import { listOutputs } from '../project/outputs.js';
import { profile } from '../project/profile.js';
import { readManifest as readProjectManifest } from '../project/manifest.js';
import { setParamOverrides, parseAssignment, paramsFileFor, paramsFileIn, readParamsFile, writeParams } from '../project/params.js';
import { expandGlobs } from '../project/glob.js';
import { editionAt, isEdition, LATEST_EDITION, EDITIONS } from '../project/edition.js';
import { commandOf, mcpRefusal, parseCore } from './argv.js';
import { assertRunnable, plainText, projectTrust, quotePath, requireTrusted, reviewLines, trustPreview, trustProject, trustReview, trustRootOf } from '../project/trust.js';
import { consent } from './consent.js';

const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'));

const HELP = `daedala ${pkg.version}: procedural 3D and physics simulation for agents

  daedala find [words]                 list ops (all, or those matching the words)
  daedala describe <op>                settings, inputs, example and pitfalls of one op
  daedala graph <scene>                the scene's nodes, settings and cache keys
  daedala cook <scene> [node...]       cook the outputs (or the named nodes); --force ignores the cache
  daedala inspect <scene> <node>       counts, bounds, attribute ranges, mesh defects, fields, frames; --by <prim attrib>
                                       (part, mat...) each group's prims and box; --force cooks again
  daedala render <scene> <node[,node]> a PNG: --view persp|top|front|side|sheet --color <attrib> --frame <n>
                                       --checker <squares> (a checker texture through uv) --size 960x640 --out <file.png>;
                                       --cam x,y,z,tx,ty,tz --fov <deg> (a camera of your own), --clip 'y<2.5' (cut at a
                                       plane, to see inside), --frames 0,15,30 (a filmstrip), --wireframe, --normals, --axes,
                                       --audit-hit (a machine's deepest interpenetration, close up); several nodes are drawn
                                       together, each tinted; --force cooks again
  daedala test <scene|folder>...       run every assert; known failures are reported, not failed
  daedala check colliders <scene> [node...]  a machine's colliders checked: a cube dropped on every face of its fixed
                                       bodies' colliders at its own settings and a coarser step (how deep, held off at
                                       rest), its bodies' colliders against what they draw, bodies starting inside each
                                       other; --cells 600x8,150x4 --prediction <m> --scale <units a metre> --cube <m>
                                       --places 1-5 (places on a face: its middle, and towards its corners) --limit <m>
  daedala doctor                       check Node, the GPU and WebGPU; says what to do when something is missing
  daedala project list                 the registered projects (a folder that is gone is marked missing)
  daedala project add <dir>            register a project (it trusts nothing: project trust does); remove <dir|name>
                                       unregisters it (its files stay)
  daedala project trust [dir]          what a project runs (its commands, scenes and plugins), then trust it: until then
                                       nothing of a project you did not make runs here (--yes: no question)
  daedala project show [dir|name]      its manifest, scenes, bakes, outputs, params, page and cache
  daedala project discover [roots...]  find projects (default roots: ~/Projects, ~/github); --add registers them, --depth <n>
  daedala project tidy                 one entry per real folder; git worktrees listed under their main checkout (--dry-run)
  daedala project edition [dir]        which edition of Daedala's defaults the project's scenes are written against; --set <n>
                                       --dry-run lists the nodes whose defaults would change and what to check again;
                                       --set <n> alone writes it to daedala.json (never done by itself)
  daedala project thumbnail --from-page  take the project's thumbnail from its page (--url <url>, --out <file>, --alt <text>)
  daedala bake [name]                  run one of the project's bakes (daedala.json), logged with everything it cooks
  daedala log                          the project's run log: --since 1h|<ISO> --limit <n> --run <id> --source cli|mcp|script|console
                                       --type cook|node|assert|bake|output --follow (--json --follow: one event per line)
  daedala cache                        the project's cache: size by graph and op, the largest entries, its cap (5 GB unless
                                       DAEDALA_CACHE_MAX or daedala.json's cache.maxSize says otherwise; the least recently
                                       used entries go when a cook takes it over)
  daedala cache --prune                delete entries: --stale (made by an older engine: never hit again), --unused (superseded,
                                       or in no graph's latest snapshot), --older-than 7d (not used since), --max-size 2G (then
                                       the least recently used), --all; --dry-run lists them first. Nothing used in the last
                                       --keep-recent (30m) goes. --daedala <dir>: the Daedala that cooks here (default: the
                                       project's node_modules/daedala, else this one)
  daedala outputs [file]               the files the project wrote, each with the graph nodes and keys that made it, and
                                       whether it is still as written (ok, changed, missing); --verify hashes them again
  daedala params [scene...]            the params the project's scenes declare (g.param), with their values and where each
                                       comes from; params set name=value... writes the params file, params unset name...
  daedala profile                      where the time and memory went, by node and by op, from the log's cooked nodes:
                                       --since, --run, --source, --by ms|peak, --limit (DAEDALA_PROFILE=1 samples each
                                       node's peak memory while it cooks)
  daedala history [graph]              graph snapshots: every graph cooked here, or one graph's nodes and what changed each
                                       time (--at <hash> an older version; --key <key> which graph version made a cache key;
                                       --diff <hash> [--to <hash>] two versions compared: nodes, keys, settings and cook times)
  daedala init <dir>                   start a project: daedala.json, a scene with checks, README, notes for agents;
                                       it shows what the project will run and asks before it is made and trusted (--yes)
  daedala init --manifest <dir>        write only daedala.json for an existing project (inferred from package.json); it
                                       shows the commands it takes from there and asks before it writes and trusts (--yes)
  daedala demo [dir]                   render a gallery of the bundled examples to <dir>/index.html (default ./daedala-demo)
  daedala skill                        where the agent skill is, and how to install it (--target claude|agy|gemini|cursor)
  daedala catalog [words]              everything Daedala can do: ops, solvers, nodes, page modules, commands, plugins and
                                       presets, each with how to use it (--kind op|solver|node|module|command|plugin|preset,
                                       --category <c>[,<c>…]; a name alone gives that entry in full)
  daedala guide [section]              the guide to Daedala, for people and agents (docs/guide.md)
  daedala view [project]               the links to a project's page in the console (/view/<project>/, on the console's
                                       page address); opening one builds the page first when it is out of date
  daedala build-page [project]         build a project's page: its daedala.json's page.build, baking first when every
                                       declared output is missing (--bake always, --no-bake never, --if-stale only when needed)
  daedala shot [project]               a picture of the project's page in a headless browser (its built page, served on
                                       127.0.0.1 for the shot, or --url), once the page says it is ready, with its console
                                       errors: --out <file.png> --size 1280x720 --ready <selector> --wait <ms> --timeout <ms>
                                       --query 'shot&t=4' --fail-on-error (Playwright when installed, else Chrome)
  daedala plugin <list|show|add|...>   plugins: ops, solvers, nodes, commands and presets from a project's plugins/,
                                       GitHub, npm or a path; add pins and hashes them (daedala plugin --help)
  daedala mcp                          serve the tools to agents over MCP (stdio): find, describe, run; paths stay inside the
                                       project holding the working folder, or --root <dir>
  daedala console                      the console: a web app for your projects, on this machine only by default (--port 4430,
                                       --listen <address> for server mode, --public-url, --open); console pair signs a browser in
                                       (daedala console --help)
  daedala version                      the version (also --version)

  Add --json to any command for one machine-readable JSON object on stdout.
  A scene is a .ts/.js/.mjs file whose default export is graph('name', g => { ... }).
  Project commands (project show, bake, log, cache, outputs, params, history) work on the project holding the current
  folder, or --project <dir|name>. --set name=value (repeatable) gives a param for this run (graph, cook, inspect, render,
  test, params).
  Scenes run only in a project trusted here (\`daedala project trust\`); a file in no project runs only with --allow-loose.
  Every command that trusts (project trust, init, plugin trust, plugin add and install --trust, plugin new) first shows
  what it will trust, then asks in a terminal; --yes answers for you, and with neither nothing is written.`;

// the command line's options: one reading of it, shared with the console and plugins (argv.js)
const parseArgs = parseCore;
const usage = (m, hint = 'Run `daedala --help`.') => Object.assign(new DaedalaError('usage', m, { hint }), { exitCode: 2 });

// where output goes: stdout, or a capture (the MCP server runs commands through capture(), since its stdout is the protocol)
const stdoutSink = s => process.stdout.write(s);
let sink = stdoutSink;
const out = (args, obj, text) => { if (args.json) sink(JSON.stringify(obj) + '\n'); else if (text) sink(text + '\n'); };

async function main(argv) {
  // `daedala --version` (or -v) is `daedala version`
  if (['--version', '-v'].includes(argv.find(a => a !== '--json'))) argv = ['version', ...argv.filter(a => !['--version', '-v'].includes(a))];
  // the command is the first word (argv.js: a command line that starts with an option is help, or an error)
  const { cmd } = commandOf(argv);
  // inside an MCP call, or in a process one started (it carries the call's root: a bake script, a page build or shot, or
  // what they run), every command line is held to what the call itself may run: the same actions, none of the options
  // that trust or that answer yes for the person (argv.js mcpRefusal), whoever reads it (the CLI in that process, a
  // plugin's command running another). Trusting, adding and making stay the person's acts.
  if (underMcp()) { const no = mcpRefusal(argv); if (no) throw Object.assign(no, { exitCode: 2 }); }
  // `console ...` runs the web console (src/console), with options of its own
  if (cmd === 'console') {
    const { consoleMain } = await import('../console/cli.js');
    return consoleMain(argv.slice(1), { out });
  }
  // `plugin ...`, and commands plugins add, take options of their own: they go first
  const viaPlugin = await pluginMain(argv, { out, say: t => sink(`${t}\n`), interactive: () => sink === stdoutSink, runCore: main, coreCommands: coreCommands() });
  if (viaPlugin !== undefined) return viaPlugin;
  const args = parseArgs(argv);
  // (`project edition --set N`: --set there is the edition to move to, not a param)
  const editionCmd = args._[0] === 'project' && args._[1] === 'edition';
  setParamOverrides(editionCmd ? {} : Object.fromEntries((args.set ?? []).map(parseAssignment)));
  // --allow-loose: a file in no project may run, on the person's command line only (MCP and the console refuse the option,
  // and so does the command line inside an MCP root: a process an MCP call started)
  if (args['allow-loose'] && (declaredSource() !== 'cli' || runBox())) throw usage(runBox() ? '--allow-loose is not taken inside an MCP root (a process an MCP call started): a file in no project never runs there' : '--allow-loose is for the command line only');
  try { return await (args['allow-loose'] ? withAllowLoose(() => command(args)) : command(args)); } finally { setParamOverrides({}); }
}

// A command that trusts shows what it will trust, then waits for the person's yes before it writes anything (consent.js):
// the review on this command's output, the question only when that output is the terminal.
const agree = (args, review, question) => consent({ cmd: args._[0], sub: args._[1] ?? null, words: args._, opts: args, kind: 'core' }, { review, question, say: t => sink(`${t}\n`), interactive: sink === stdoutSink });

async function command(args) {
  const [cmd, ...rest] = args._;
  if (!cmd || args.help) { out(args, { ok: true, version: pkg.version, help: HELP }, HELP); return 0; }
  const need = (n, what) => { if (rest.length < n) throw usage(`${cmd} needs ${what}`); };
  switch (cmd) {
    case 'version': out(args, { ok: true, version: pkg.version }, pkg.version); return 0;

    case 'find': {
      // the core's ops and those of the plugins of the project holding the current folder, each with its source
      const words = rest.map(w => w.toLowerCase()), set = await loadPluginSet(process.cwd(), { strict: false });
      const ops = set.listOps().filter(({ op, callAs, source }) => !words.length || words.every(w => `${callAs} ${op.category} ${op.summary} ${source?.plugin ?? ''}`.toLowerCase().includes(w)));
      const list = ops.map(({ op, callAs, source }) => ({ name: callAs, category: op.category, summary: op.summary, source: !source || source.kind === 'core' ? 'core' : `${source.plugin}@${source.version}` }));
      const width = Math.max(...list.map(o => o.name.length), 4);
      const notLoaded = set.problems.map(p => `${p.plugin} (${p.status ?? p.code})`);
      out(args, { ok: true, ops: list, ...(notLoaded.length ? { problems: set.problems } : {}) }, (list.length ? list.map(o => `${o.name.padEnd(width)}  ${o.category.padEnd(8)}  ${o.summary}${o.source === 'core' ? '' : `  [${o.source}]`}`).join('\n') : 'No ops match.') + (notLoaded.length ? `\nplugins not loaded: ${notLoaded.join(', ')} (daedala plugin list)` : ''));
      return 0;
    }

    case 'describe': {
      need(1, 'an op name');
      const set = await loadPluginSet(process.cwd(), { strict: false }), op = set.ops.get(rest[0]);
      if (!op) { const s = suggest(rest[0], [...set.ops.keys()]); throw new DaedalaError('unknown_op', `There is no op '${rest[0]}'.`, { hint: s.length ? `Did you mean ${s.join(' or ')}?` : 'Run `daedala find`.' }); }
      const d = describeOp(op), presets = [...set.presets].filter(([k, p]) => !k.includes(':') || !set.presets.has(k.split(':')[1])).filter(([, p]) => set.ops.get(p.op) === op || set.ops.get(`${p.plugin}:${p.op}`) === op).map(([k, p]) => ({ name: k, plugin: p.plugin, ...(p.summary ? { summary: p.summary } : {}), settings: p.settings }));
      if (presets.length) d.presets = presets;
      const lines = [`${d.name} (v${d.version}, ${d.category}): ${d.summary}`, ...(d.source.plugin !== 'core' ? [`from: plugin ${d.source.plugin} ${d.source.version} (${d.source.kind}); always reachable as '${d.source.name}'`] : []), '', `inputs: ${d.inputs.min}..${d.inputs.max}${d.inputs.doc ? `  ${d.inputs.doc}` : ''}`, 'settings:'];
      for (const [k, v] of Object.entries(d.settings)) lines.push(`  ${k}: ${v.type}${v.values ? ` (${v.values.join(' | ')})` : ''}${v.required ? ' REQUIRED' : v.default !== undefined ? ` = ${JSON.stringify(v.default)}` : ''}${v.editions ? `  [by edition: ${Object.entries(v.editions).map(([e, x]) => `${e}: ${x === null ? '(left out)' : JSON.stringify(x)}`).join(', ')}]` : ''}${v.doc ? `\n      ${v.doc}` : ''}`);
      if (d.reads.length) lines.push(`reads: ${d.reads.join(', ')}`);
      if (d.writes.length) lines.push(`writes: ${d.writes.join(', ')}`);
      if (d.example) lines.push('', `example: ${d.example}`);
      if (d.pitfalls.length) lines.push('', 'pitfalls:', ...d.pitfalls.map(p => `  - ${p}`));
      if (d.presets) lines.push('', 'presets (g.preset(node, name, inputs?, overrides?)):', ...d.presets.map(p => `  ${p.name}${p.summary ? `: ${p.summary}` : ''}  ${JSON.stringify(p.settings)}`));
      out(args, { ok: true, op: d }, lines.join('\n'));
      return 0;
    }

    case 'graph': {
      need(1, 'a scene file');
      const g = await loadGraph(sceneTrusted(rest[0])), j = g.toJSON();
      out(args, { ok: true, ...j }, `${j.graph}: ${j.nodes.length} nodes, outputs ${j.outputs.join(', ')}\n` + j.nodes.map(n => `  ${n.name.padEnd(20)} ${n.op.padEnd(12)} <- ${n.inputs.join(', ') || '-'}  ${n.key}`).join('\n')
        + (j.params ? `\nparams: ${j.params.map(p => `${p.name} = ${JSON.stringify(p.value)} (${p.from})`).join(', ')}` : ''));
      return 0;
    }

    case 'cook': {
      need(1, 'a scene file');
      const g = await loadGraph(sceneTrusted(rest[0])), t0 = performance.now();
      const r = await cook(g, { targets: rest.slice(1), force: args.force });
      const ms = +(performance.now() - t0).toFixed(1);
      const cooked = r.nodes.filter(n => !n.cached).length;
      out(args, { ok: true, graph: g.name, targets: r.targets, ms, cooked, cached: r.nodes.length - cooked, nodes: r.nodes, asserts: r.asserts },
        r.nodes.map(n => `  ${n.cached ? 'cached' : 'cooked'} ${n.name.padEnd(20)} ${String(n.ms).padStart(9)} ms  ${n.points} points, ${n.prims} prims`).join('\n') + `\n${g.name}: ${cooked} cooked, ${r.nodes.length - cooked} from cache, ${ms} ms`);
      return 0;
    }

    case 'inspect': {
      need(2, 'a scene file and a node name');
      if (args.by !== undefined && !ATTRIB_NAME.test(String(args.by))) throw usage('--by names a prim attribute, e.g. --by part or --by mat');
      const g = await loadGraph(sceneTrusted(rest[0]));
      g.node(rest[1]);   // (a node the graph has, before anything cooks)
      const r = await cook(g, { targets: [rest[1]], force: args.force });
      const geo = r.values.get(rest[1]), s = stats(geo);
      if (args.by !== undefined) s.groups = groupStats(geo, String(args.by), rest[1]);
      out(args, { ok: true, node: rest[1], stats: s }, JSON.stringify(s, null, 2));
      return 0;
    }

    case 'render': {
      need(2, 'a scene file and a node name');
      // the nodes (one, or several drawn together: a,b), the picture's size and every option, checked before the scene loads
      const targets = String(rest[1]).split(',').map(x => x.trim());
      if (!targets.length || targets.some(t => !NODE_NAME.test(t))) throw usage(`render takes a node name, or several joined by commas (a,b), each letters, digits, _ and - (got '${String(rest[1]).slice(0, 80)}')`);
      if (new Set(targets).size !== targets.length) throw usage('render: a node named twice');
      const sz = /^(\d{1,5})x(\d{1,5})$/.exec(String(args.size ?? '960x640'));
      if (!sz) throw usage('--size must look like 960x640');
      const [w, h] = [Number(sz[1]), Number(sz[2])];
      const view = args.view ?? 'persp';
      if (!RENDER_VIEWS.includes(view)) throw usage(`--view is ${RENDER_VIEWS.join(', ')}`);
      if (args.frame !== undefined && !(/^-?\d{1,9}$/.test(String(args.frame)) && Math.abs(Number(args.frame)) <= RENDER_RANGES.frame)) throw usage('--frame needs a frame number, e.g. --frame 12 (negative: from the end)');
      const [c0, c1] = RENDER_RANGES.checker;
      if (args.checker !== undefined && !(Number(args.checker) >= c0 && Number(args.checker) <= c1)) throw usage(`--checker needs a number of squares from ${c0} to ${c1}, e.g. --checker 16`);
      const [f0, f1] = RENDER_RANGES.fov, fov = args.fov !== undefined ? Number(args.fov) : undefined;
      if (fov !== undefined && !(fov >= f0 && fov <= f1)) throw usage(`--fov must be from ${f0} to ${f1} degrees`);
      if (args.color !== undefined && !ATTRIB_NAME.test(String(args.color))) throw usage('--color names a point attribute or a volume layer, e.g. --color v');
      const cam = parseCam(args.cam), clip = parseClip(args.clip), frames = parseFrames(args.frames);
      if (args['audit-hit'] && (cam || frames)) throw usage('--audit-hit places the camera and picks the frame itself: leave out --cam and --frames');
      // (the pixels it would draw, before anything cooks: RENDER_LIMITS)
      renderFits({ width: w, height: h, frames: frames?.length ?? 1, nodes: targets.length });
      const g = await loadGraph(sceneTrusted(rest[0]));
      for (const t of targets) g.node(t);   // (every node one the graph has, before anything cooks)
      // the default picture: out/ beside the scene, its name made only of safe characters (and saying how it was drawn, so
      // one kind of picture never writes over another), and out/ (once links are followed) still beside the scene
      const part = x => String(x).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '_');
      const how = [args['audit-hit'] ? 'audit' : cam ? 'cam' : view, args.color ? part(args.color) : '', args.checker ? 'checker' : '', args.frame !== undefined ? `f${Number(args.frame)}` : '', frames ? 'strip' : '',
        clip ? 'clip' : '', args.wireframe ? 'wire' : '', args.normals ? 'normals' : '', args.axes ? 'axes' : ''].filter(Boolean).join('-');
      const outDir = join(dirname(g.file), 'out'), name = `${part(targets.join('+'))}-${how}.png`;
      // where the picture goes, resolved once (links followed the kernel's way: confine.js realish) and used as resolved
      const real = p => { try { return realish(p); } catch { return null; } };
      let file;
      if (args.out === undefined) {
        // (out/ a link that leads nowhere yet is where it leads, a loop nowhere at all)
        const sceneDir = real(dirname(g.file)), outReal = real(outDir);
        if (!outReal || (sceneDir && !outReal.startsWith(sceneDir + sep))) throw new DaedalaError('bad_out', `${outDir} is a link that leads out of the scene's folder; the picture is not written there.`, { hint: 'Give --out <file.png>, or make out/ a plain folder.' });
        file = join(outReal, name);
      } else {
        // the folder it goes in, resolved; the name itself is replaced (renamed over), never written through
        const at = real(dirname(String(args.out)));
        if (!at) throw new DaedalaError('bad_out', `--out ${args.out} goes through a loop of links.`);
        file = join(at, basename(String(args.out)));
      }
      // a picture is a file: never a folder that is there (the rename over it fails), and through MCP strictly inside the
      // server's root (never the root itself, which the temporary file written beside it would leave)
      try { if (statSync(file).isDirectory()) throw new DaedalaError('bad_out', `--out ${file} is a folder; the picture is a file.`, { hint: 'Give a file name, e.g. --out out/picture.png.' }); } catch (e) { if (e instanceof DaedalaError) throw e; }
      const box = runBox();
      if (box && !isStrictlyInside(rootReal(box), file)) throw new DaedalaError('outside_root', `The picture (${file}) is not a file inside this MCP server's root (${box}), so it is not written.`, { hint: `Give --out a file inside ${box}.` });
      // the arguments and where the picture goes are checked first, before anything cooks or renders: bad input fails
      // the same way with a GPU or without one
      const r = await cook(g, { targets, force: args.force });
      const geos = targets.map(t => r.values.get(t));
      // --audit-hit: the machine's deepest interpenetration, seen close up, at the frame of its time where a node records
      // frames (auditHitCamera)
      let audit = null;
      if (args['audit-hit']) {
        audit = auditHitCamera(geos);
        if (!audit) throw new DaedalaError('no_finding', `${targets.join(', ')} ${targets.length > 1 ? 'have' : 'has'} no interpenetration finding to look at (detail.machine.penetration).`, { hint: "--audit-hit is for a machine node whose audit found a contact: the audit runs at edition 2 or with the machine's audit setting; `daedala inspect <scene> <node>` shows detail.machine.penetration." });
      }
      const frame = args.frame !== undefined ? Number(args.frame) : audit?.frame ?? undefined;
      const img = await render(geos.length === 1 ? geos[0] : geos, {
        view, width: w, height: h, color: args.color, frame, frames: frames ?? undefined,
        checker: args.checker !== undefined ? Number(args.checker) : undefined,
        cam: cam ?? audit?.cam ?? undefined, fov, clip: clip ?? undefined,
        wireframe: !!args.wireframe, normals: !!args.normals, axes: !!args.axes,
      });
      // (its folder made where it was resolved, each folder in its real parent: never through a link that came onto it since)
      makeFolder(dirname(file), { what: "The picture's folder", code: 'bad_out' });
      // written beside it and renamed over it (a link already at that name is replaced, never written through; a failed
      // rename leaves no temporary file), the folder checked again as it is written (real: the path realish gave)
      writeFileExclusive(fileIn(dirname(file), basename(file), { what: 'The picture', real: true }), img.png, { real: true });
      const auditHit = audit ? { pair: audit.pair, depth: audit.depth, at: audit.at, point: audit.point, frame: frame ?? null, shown: args.frame !== undefined ? `frame ${frame}` : audit.shown, cam: audit.cam } : null;
      out(args, { ok: true, file, width: img.width, height: img.height, views: img.views, nodes: targets, ...(img.frames ? { frames: img.frames } : {}), ...(auditHit ? { auditHit } : {}), color: img.range },
        `${file}${img.range ? `  (${img.range.attrib} ${img.range.of}: ${img.range.min.toPrecision(4)} .. ${img.range.max.toPrecision(4)})` : ''}${auditHit ? `\n${auditHit.pair}: ${(auditHit.depth * 1000).toFixed(1)} mm at ${auditHit.at} s, shown ${auditHit.shown}` : ''}`);
      return 0;
    }

    case 'test': {
      need(1, 'a scene file or folder');
      // files named on the command line must be scenes; in a folder, modules that export no graph are helpers and are skipped
      const scanned = new Set();
      // each file or folder named, where it really is (checked there, and only that path is listed or loaded)
      const named = rest.map(p => sceneTrusted(p));
      // a folder's scene files (never links in it: a link could lead anywhere), each checked again where it really is
      const files = named.flatMap(p => statSync(p).isDirectory() ? readdirSync(p, { withFileTypes: true }).filter(e => e.isFile() && ['.ts', '.js', '.mjs'].includes(extname(e.name))).map(e => e.name).sort().map(f => { scanned.add(join(p, f)); return join(p, f); }) : [p]);
      for (const f of files) sceneTrusted(f);
      const results = [];
      let failed = 0, known = 0, passed = 0, fixed = 0, noGpu = 0;
      // a scene that needs the GPU on a machine without one is skipped, not failed (DAEDALA_REQUIRE_GPU=1 fails it instead)
      const requireGpu = !!process.env.DAEDALA_REQUIRE_GPU && process.env.DAEDALA_REQUIRE_GPU !== '0';
      for (const f of files) {
        // a module in a folder with no default export is a helper (a bake script, a plan): skipped without running it
        if (scanned.has(f) && !hasDefaultExport(f)) { results.push({ file: relative(process.cwd(), f), ok: true, skipped: true, checks: [], note: 'not a scene (no default export): skipped' }); continue; }
        try {
          const g = await loadGraph(f);
          const asserts = [...g.nodes.values()].filter(n => n.op === 'assert').map(n => n.name);
          if (!asserts.length) { results.push({ file: relative(process.cwd(), f), graph: g.name, ok: true, checks: [], note: 'no asserts' }); continue; }
          const r = await cook(g, { targets: asserts, keepGoing: true, force: args.force });
          for (const a of r.asserts) {
            if (a.ok) { passed++; if (a.known) fixed++; } else if (a.known) known++; else failed++;
            results.push({ file: relative(process.cwd(), f), graph: g.name, ...a });
          }
        } catch (e) {
          if (scanned.has(f) && e instanceof DaedalaError && e.code === 'bad_graph_file') { results.push({ file: relative(process.cwd(), f), ok: true, skipped: true, checks: [], note: 'not a scene (no graph exported): skipped' }); continue; }
          if (e instanceof DaedalaError && e.code === 'gpu_unavailable' && !requireGpu) { noGpu++; results.push({ file: relative(process.cwd(), f), ok: true, skipped: true, noGpu: true, checks: [], note: `needs the GPU, which is not available here (${e.details?.reason ?? e.message}): skipped` }); continue; }
          failed++;
          results.push({ file: relative(process.cwd(), f), ok: false, error: e instanceof DaedalaError ? e.toJSON() : { code: 'crash', message: String(e?.message ?? e) } });
        }
      }
      const text = results.map(r => {
        // a known failure that now passes is reported as fixed, so its note gets removed rather than hiding a later regression
        const tag = r.error ? 'ERROR' : r.skipped ? 'skip ' : r.ok ? (r.known ? 'fixed' : 'pass ') : r.known ? 'known' : 'FAIL ';
        const what = r.error ? `${r.error.node ? `[${r.error.node}] ` : ''}${r.error.code}: ${r.error.message}${r.error.hint ? ` (${r.error.hint})` : ''}` : r.checks?.length ? r.checks.map(c => `${c.ok ? '' : '✗ '}${c.expect}`).join('; ') : r.note ?? '';
        const vals = r.values ? `   [${Object.entries(r.values).map(([k, v]) => `${k} = ${typeof v === 'number' ? +v.toPrecision(5) : JSON.stringify(v)}`).join(', ')}]` : '';
        const note = r.known ? (r.ok ? `\n      this known failure now passes: remove its known note (was: ${r.known})` : `\n      known: ${r.known}`) : '';
        return `${tag} ${r.file}${r.node ? ` ${r.node}` : ''}: ${what}${note}${vals}`;
      }).join('\n') + `\n${passed} passed${fixed ? ` (${fixed} marked known: remove the notes)` : ''}, ${failed} failed, ${known} known${noGpu ? `, ${noGpu} scene${noGpu > 1 ? 's' : ''} skipped for want of a GPU (\`daedala doctor\` says why)` : ''}`;
      out(args, { ok: failed === 0, passed, failed, known, fixed, ...(noGpu ? { skippedNoGpu: noGpu } : {}), results }, text);
      return failed ? 1 : 0;
    }

    case 'check': {
      if (rest[0] !== 'colliders') throw usage('daedala check colliders <scene> [node...]: colliders is the one check (more may come)');
      need(2, 'colliders and a scene file');
      const num = (k, lo, hi, whole = false) => { if (args[k] === undefined) return undefined; const v = Number(args[k]); if (!(v >= lo && v <= hi) || (whole && !Number.isInteger(v))) throw usage(`--${k} needs ${whole ? 'a whole number' : 'a number'} from ${lo} to ${hi}`); return v; };
      const cells = args.cells === undefined ? undefined : String(args.cells).split(',').map(c => { const m = /^(\d+)x(\d+)$/.exec(c.trim()); if (!m || !(+m[1] >= 30 && +m[1] <= 100000 && +m[2] >= 1 && +m[2] <= 256)) throw usage('--cells takes steps a second x solver iterations, e.g. --cells 600x8,150x4'); return { rate: +m[1], iterations: +m[2] }; });
      const opts = { cells, prediction: num('prediction', 0, 1), scale: num('scale', 0.01, 1e4), cube: num('cube', 1e-4, 1), places: num('places', 1, 5, true), limit: num('limit', 0, 1) };
      const g = await loadGraph(sceneTrusted(rest[1]));
      const { checkColliders, collidersText } = await import('./check-colliders.js');
      const r = await checkColliders(g, rest.slice(2), Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)));
      out(args, { ok: r.ok, graph: g.name, ...r }, collidersText(r));
      return r.ok ? 0 : 1;
    }

    case 'doctor': {
      const { nodeCheck, gpuAdvice, doctorText } = await import('./doctor.js');
      const report = { node: process.version, platform: `${process.platform}-${process.arch}`, nodeCheck: nodeCheck() };
      try { const g = await getGpu(); report.gpu = g.info; report.webgpu = true; } catch (e) { report.webgpu = false; report.error = e instanceof DaedalaError ? e.toJSON() : String(e); report.advice = gpuAdvice(e); }
      // the project's plugins: each one's files hashed against daedala.plugins.json, and trusted here
      const pl = await listPlugins(process.cwd());
      report.plugins = pl.plugins.filter(p => p.kind !== 'core').map(p => ({ name: p.name, version: p.version, kind: p.kind, status: p.status, ...(p.error ? { error: p.error } : {}) }));
      // the project's thumbnail: a warning, never a failure
      const root = findProjectRootFrom(process.cwd());
      if (root) { try { const m = readProjectManifest(root).manifest, t = thumbnailInfo(root, m); report.warnings = t ? t.warnings : ['no thumbnail in daedala.json: add "thumbnail": "thumbnail.jpg" (1280 x 720)']; if (t) report.thumbnail = (({ file, ...x }) => x)(t); } catch { /* no manifest, or a broken one: project show says */ } }
      const pluginsOk = report.plugins.every(p => p.status === 'ok'), ok = report.webgpu && pluginsOk && report.nodeCheck.ok;
      out(args, { ok, ...report, ...(pl.pending.length ? { pendingPlugins: pl.pending } : {}) }, doctorText(report)
        + (report.plugins.length ? `\nplugins: ${report.plugins.map(p => `${p.name} ${p.status === 'ok' ? 'ok' : `${p.status.toUpperCase()} (${p.error?.message ?? ''})`}`).join('; ')}` : '')
        + (report.warnings?.length ? `\n${report.warnings.map(w => `warning: ${w}`).join('\n')}` : ''));
      return ok ? 0 : 1;
    }

    case 'init': {
      need(1, 'a folder for the new project');
      const dir = resolve(rest[0]);
      if (args.manifest) {
        // only the manifest, for a folder that already holds a project
        if (!existsSync(dir)) throw new DaedalaError('not_found', `${dir} does not exist.`, { hint: 'Give the folder of an existing project, or leave out --manifest to start a new one.' });
        if (existsSync(join(dir, MANIFEST)) && !args.force) throw new DaedalaError('manifest_exists', `${join(dir, MANIFEST)} already exists.`, { hint: 'Edit it, or add --force to write a new one over it.' });
        // (a folder that already holds a project ran its scenes as edition 1, a project without a manifest; it stays there
        // until its person moves it: daedala project edition --set 2 --dry-run)
        const inferred = inferManifest(dir, { daedalaVersion: pkg.version }), m = { name: inferred.name, edition: 1, ...inferred }, text = JSON.stringify(m, null, 2) + '\n';
        // the person who writes a project's manifest trusts it (project/trust.js), once they have seen what it will run
        // (the commands taken from package.json's scripts, and those scripts, its scenes and plugins) and said yes: nothing
        // is written before (consent.js)
        const review = trustPreview(dir, { overlay: { [MANIFEST]: text } });
        if (!await agree(args, [`daedala.json, from what is in ${dir}:`, ...text.trimEnd().split('\n').map(l => `  ${plainText(l)}`), ...reviewLines(review)].join('\n'), `Write ${join(dir, MANIFEST)} and trust ${plainText(review.name)} here?`)) {
          out(args, { ok: true, dir, written: false, trusted: false, needs: 'yes', manifest: m, review }, `Nothing written. To write it and trust it: daedala init --manifest ${quotePath(rest[0])}${args.force ? ' --force' : ''} --yes`);
          return 0;
        }
        const file = writeManifest(dir, m);
        const trust = trustReview(dir, trustProject(dir, { via: 'init', expect: review }));
        out(args, { ok: true, dir, file, manifest: m, trust }, `wrote ${file}; trusted here: its commands, scenes and plugins may run`);
        return 0;
      }
      if (existsSync(dir) && readdirSync(dir).length) throw new DaedalaError('not_empty', `${dir} exists and is not empty.`, { hint: 'Give a new folder, or an empty one; for an existing project, `daedala init --manifest <dir>` writes only daedala.json.' });
      // the project's own copy of Daedala: this checkout (file:), or, for an installed copy, the GitHub repository it came
      // from (Daedala is not on the npm registry, so a bare version range would ask the registry for someone else's package)
      const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), installed = root.split(/[\\/]/).includes('node_modules');
      const name = dir.split(/[\\/]/).pop().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      const files = {
        'package.json': JSON.stringify({ name, private: true, type: 'module', scripts: { test: 'daedala test scenes' }, dependencies: { daedala: installed ? githubSpec(pkg) : `file:${root}` } }, null, 2) + '\n',
        [MANIFEST]: JSON.stringify({ name, edition: LATEST_EDITION, scenes: ['scenes/**/*.ts'], bakes: [], outputs: [], params: 'daedala.params.json', daedala: `>=${pkg.version.replace(/-.*$/, '')}` }, null, 2) + '\n',
        'scenes/start.ts': STARTER,
        'README.md': `# ${name}\n\nA Daedala project. Scenes live in scenes/; each is a graph with its own checks.\n\n\`\`\`sh\nnpm install\nnpx daedala test scenes\nnpx daedala render scenes/start.ts hills --view persp\n\`\`\`\n`,
        'AGENTS.md': AGENT_NOTES,
        '.gitignore': 'node_modules/\n.daedala/\nout/\n',
      };
      // a project made here is this person's: trusted as it is made (project/trust.js), once they have seen what it will
      // run and said yes; nothing is made before (consent.js)
      const review = trustPreview(dir, { overlay: files });
      if (!await agree(args, reviewLines(review).join('\n'), `Make ${name} in ${dir} and trust it here?`)) {
        out(args, { ok: true, dir, made: false, trusted: false, needs: 'yes', review }, `Nothing made. To make it and trust it: daedala init ${quotePath(rest[0])} --yes`);
        return 0;
      }
      // (in the folder the person named, new or empty: each file at its own name in its real folder, never through a link)
      writeFilesIn(dir, files, { what: 'The new project', followLink: true });
      trustProject(dir, { via: 'init', expect: review });
      out(args, { ok: true, dir, files: Object.keys(files), next: ['npm install', 'npx daedala test scenes'] }, `made ${dir}: ${Object.keys(files).join(', ')}\nnext: cd ${rest[0]} && npm install && npx daedala test scenes`);
      return 0;
    }

    case 'demo': {
      const dir = resolve(rest[0] ?? 'daedala-demo'), root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
      // (the folder first, before anything cooks: never a link at its own name or, below the working folder, on the way to
      // it, which a repository could have shipped to lead the demo's files into a folder of yours; each file then written
      // at its own name in it, never through a link: cache/writer.js writeFilesIn)
      folderToFill(dir, { what: 'The demo folder', make: false });
      const items = [
        ['examples/hello/scenes/hello.ts', 'scene', 'persp', 'Procedural basics: terrain, scattered rocks, a swept vine and a GPU ripple'],
        ['test/physics/dam-break.ts', 'flow', 'persp', "Shallow water: a dam break against Ritter's exact solution"],
        ['test/physics/smoke.ts', 'closed_box', 'front', 'Smoke on the GPU: a warm plume in a closed box'],
        ['examples/wind/scenes/vortex.ts', 'street', 'front', 'A wind tunnel: smoke streaks rolled into a von Karman vortex street behind a cylinder'],
        ['examples/erosion/scenes/island.ts', 'island', 'persp', 'An island worn by rain: hydraulic and thermal erosion on the GPU'],
        ['examples/destruction/scenes/fracture-ball.ts', 'exploded', 'persp', 'A stone ball cut into Voronoi pieces, pulled apart', 'shade'],
        ['examples/growth/scenes/veins-ball.ts', 'veins', 'persp', 'Veins over a lumpy ball: shortest paths that merge like rivers, as thick as the flow', 'width'],
        ['examples/hello/scenes/city-block.ts', 'block', 'persp', 'A city block from footprints: storeys, bays, set-back windows, shopfronts, roof clutter (coloured by material)', 'mat'],
      ];
      const shown = [];
      for (const [scene, node, view, caption, color] of items) {
        const g = await loadGraph(join(root, scene)), r = await cook(g, { targets: [node] });
        const img = await render(r.values.get(node), { view, width: 900, height: 600, ...(color ? { color } : {}) }), file = `${node}-${view}.png`;
        writeFilesIn(dir, { [file]: img.png }, { what: 'The demo folder' }); shown.push({ scene, node, file, caption });
        if (!args.json) process.stderr.write(`rendered ${scene} ${node}\n`);
      }
      const html = `<!doctype html><meta charset="utf-8"><title>Daedala demo</title><style>body{background:#0d0f14;color:#e6e9ef;font:15px system-ui;margin:32px}figure{display:inline-block;margin:0 18px 26px 0;vertical-align:top;width:900px;max-width:100%}img{width:100%;border-radius:8px}figcaption{margin-top:6px;opacity:.85}code{opacity:.6}</style><h1>Daedala</h1><p>Procedural 3D and physics for agents. Each picture below was cooked and rendered headless by <code>daedala demo</code>.</p>${shown.map(s => `<figure><img src="${s.file}"><figcaption>${s.caption}<br><code>${s.scene} · ${s.node}</code></figcaption></figure>`).join('')}`;
      writeFilesIn(dir, { 'index.html': html }, { what: 'The demo folder' });
      out(args, { ok: true, dir, index: join(dir, 'index.html'), items: shown }, `${join(dir, 'index.html')} (${shown.length} renders)`);
      return 0;
    }

    case 'catalog': {
      const { buildCatalog, searchCatalog, CATALOG_KINDS: KINDS } = await import('./catalog.js');
      if (args.kind !== undefined && !KINDS.includes(args.kind)) throw usage(`--kind is one of ${KINDS.join(', ')}`);
      const all = await buildCatalog({ cwd: args.project ? resolveProjectDir(args.project) : process.cwd(), help: HELP });
      const q = rest.join(' ');
      const exact = q ? all.filter(e => e.name === q || e.name === q.replace(/^daedala\//, '')) : [];
      if (exact.length === 1 && !args.kind) {
        const e = exact[0], u = e.usage;
        out(args, { ok: true, entry: e }, [`${e.name} (${e.kind}, ${e.category}${e.source !== 'core' ? `, from ${e.source}` : ''})`, e.summary, '',
          ...(u.scene ? ['in a scene:', `  ${u.scene}`] : []), ...(u.page ? ['in a page:', `  ${u.page}`] : []), ...(u.cli?.length ? ['command line:', ...u.cli.map(c => `  ${c}`)] : []),
          ...(u.mcp?.length ? ['MCP:', ...u.mcp.map(c => `  ${c.tool} ${JSON.stringify(c.arguments)}`)] : u.note ? [u.note] : []),
          ...(e.details?.doc ? ['', e.details.doc] : [])].join('\n'));
        return 0;
      }
      const list = searchCatalog(all, q, { kind: args.kind, category: args.category });
      const limit = args.limit !== undefined ? Number(args.limit) : null;
      const shown = limit ? list.slice(0, limit) : list;
      const counts = all.reduce((a, e) => ({ ...a, [e.kind]: (a[e.kind] ?? 0) + 1 }), {});
      out(args, { ok: true, query: q || null, count: list.length, counts, entries: shown },
        (shown.length ? shown.map(e => `${e.kind.padEnd(8)} ${e.name.padEnd(26)} ${e.summary.slice(0, 110)}`).join('\n') : 'Nothing matches.') + `\n${list.length} of ${all.length} (${Object.entries(counts).map(([k, v]) => `${v} ${k}s`).join(', ')}); \`daedala catalog <name>\` shows one in full`);
      return 0;
    }

    case 'view': {
      const { pageStatus } = await import('../project/page.js');
      const { projectSlugs } = await import('../console/slugs.js');
      const { knownViewUrls } = await import('../console/urls.js');
      const root = resolveProjectDir(rest[0] ?? args.project), p = projectSlugs().find(x => x.dir === root);
      if (!p) throw new DaedalaError('not_registered', `${root} is not a registered project: the console shows registered projects only.`, { hint: `Register it: daedala project add ${root}` });
      const st = pageStatus(root);
      if (!st.viewable) throw new DaedalaError(st.reason === 'no_dist' ? 'no_page' : st.reason, st.message, { hint: st.hint });
      const k = knownViewUrls(), links = k.urls.map(u => ({ ...u, link: `${u.url}view/${encodeURIComponent(p.slug)}/` }));
      const state = !st.built ? (st.canBuild ? `not built yet: opening it ${st.needsBake ? 'bakes its data and ' : ''}builds it first (or \`daedala build-page ${p.name}\` now)` : 'not built, and its daedala.json has no page.build')
        : st.stale ? (st.canBuild ? `out of date (${st.newestFile} changed): opening it builds it again first` : 'out of date') : `built ${st.built.slice(0, 16).replace('T', ' ')}, up to date`;
      out(args, { ok: true, project: p.name, slug: p.slug, dir: root, running: k.running, links, page: st },
        [...links.map(l => `${l.link}${l.kind === 'public' ? '  (public)' : l.kind === 'network' ? '  (on the network)' : ''}`), state,
          ...(k.running ? (k.urls.length ? [] : ['(this console serves no pages: it was started with --no-view)']) : ['(the console is not running: start it with `daedala console`; the links work once it runs)'])].join('\n'));
      return 0;
    }

    case 'build-page': {
      const { buildPage, pageStatus } = await import('../project/page.js');
      const root = resolveProjectDir(rest[0] ?? args.project);
      if (args.bake && args['no-bake']) throw usage('--bake and --no-bake do not go together');
      const before = pageStatus(root);
      if (before.viewable) assertRunnable(root, { what: 'its page build' });
      if (!before.viewable) throw new DaedalaError(before.reason === 'no_dist' ? 'no_page' : before.reason, before.message, { hint: before.hint });
      if (args['if-stale'] && before.built && !before.stale && !args.bake) { out(args, { ok: true, built: false, upToDate: true, page: before }, `the page is up to date (built ${before.built.slice(0, 16).replace('T', ' ')})`); return 0; }
      const r = await buildPage(root, { bake: args.bake ? true : args['no-bake'] ? false : 'auto' });
      if (!r.ok) throw new DaedalaError(r.failed === 'bake' ? 'bake_failed' : 'build_failed', r.missing ? `The build finished but wrote no ${r.status.dist}/${r.status.entry}.` : `The page's ${r.failed} failed (${r.steps.at(-1).label}, exit ${r.steps.at(-1).code}).`, { hint: r.missing ? 'Check page.dist and page.entry in daedala.json against where the build writes.' : 'Its output is above.', details: { steps: r.steps } });
      out(args, { ok: true, built: true, steps: r.steps, ms: r.ms, page: r.status }, `built ${r.status.dist}/${r.status.entry} in ${(r.ms / 1000).toFixed(1)} s (${r.steps.map(x => x.step).join(', then ')})`);
      return 0;
    }

    case 'shot': {
      // a picture of the project's page in a browser, and what the page reported (project/pageshot.js): its built page
      // (served on 127.0.0.1 for the shot alone) or its running one
      const { pageShot } = await import('../project/pageshot.js');
      const root = resolveProjectDir(rest[0] ?? args.project);
      const r = await pageShot(root, { url: args.url, out: args.out, size: args.size, wait: args.wait, timeout: args.timeout, ready: args.ready, query: args.query, failOnError: !!args['fail-on-error'] });
      out(args, { ok: true, ...r }, [`${r.file} (${r.width} x ${r.height}, ${r.url}, with ${r.with}, ready by ${r.ready}, ${r.ms} ms)`,
        `${r.errors.length} error${r.errors.length === 1 ? '' : 's'}, ${r.warnings.length} warning${r.warnings.length === 1 ? '' : 's'}`,
        ...r.errors.slice(0, 10).map(e => `  error: ${plainText(e)}`), ...r.warnings.slice(0, 5).map(w => `  warning: ${plainText(w)}`)].join('\n'));
      return 0;
    }

    case 'guide': {
      const file = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'guide.md');
      if (!existsSync(file)) throw new DaedalaError('not_found', `This copy of Daedala has no guide (${file}).`);
      const md = readFileSync(file, 'utf8'), sections = [...md.matchAll(/^## (.+)$/gm)].map((m, i) => ({ n: i + 1, title: m[1], at: m.index }));
      let text = md;
      if (rest[0]) {
        const want = rest.join(' ').toLowerCase(), i = sections.findIndex(s => String(s.n) === want || s.title.toLowerCase().includes(want));
        if (i < 0) throw new DaedalaError('no_section', `The guide has no section '${rest.join(' ')}'.`, { hint: `Sections: ${sections.map(s => `${s.n} ${s.title}`).join('; ')}.` });
        text = md.slice(sections[i].at, sections[i + 1]?.at ?? md.length);
      }
      out(args, { ok: true, file, sections: sections.map(({ n, title }) => ({ n, title })), markdown: text }, text.trimEnd());
      return 0;
    }

    case 'skill': {
      // the agent skill: SKILL.md and its topic references (references/*.md), one folder, laid out the same for every agent
      // that reads SKILL.md skills; each agent keeps its skills in a folder of its own (SKILL_TARGETS)
      const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skill', 'daedala'), file = join(dir, 'SKILL.md');
      const refs = readdirSync(join(dir, 'references')).filter(f => f.endsWith('.md')).sort(), files = ['SKILL.md', ...refs.map(f => `references/${f}`)];
      const want = args.target === undefined ? null : String(args.target).toLowerCase();
      if (want !== null && !Object.hasOwn(SKILL_TARGETS, want)) throw usage(`unknown --target '${String(args.target).slice(0, 40)}'`, `Targets: ${Object.keys(SKILL_TARGETS).join(', ')}.`);
      const q = quotePath;
      const target = k => { const t = SKILL_TARGETS[k], dest = join(homedir(), ...t.dest); return { name: t.name, dest, project: t.project, write: `daedala skill --target ${k} --out ${q(dest)}`, copy: `mkdir -p ${q(dest)} && cp -R ${q(dir)}/. ${q(dest)}/`, mcp: t.mcp }; };
      if (args.out !== undefined) {
        // the layout written where the person said: the folder (made when it is not there) and SKILL.md and references/ in it,
        // each file at its own name, never through a link (cache/writer.js writeFilesIn)
        if (want === null) throw usage('--out writes the skill for one agent: give --target too', `Targets: ${Object.keys(SKILL_TARGETS).join(', ')}.`);
        const top = writeFilesIn(String(args.out), Object.fromEntries(files.map(f => [f, readFileSync(join(dir, ...f.split('/')))])), { what: 'The skill folder' });
        out(args, { ok: true, target: want, dir: top, files, mcp: SKILL_TARGETS[want].mcp }, `wrote the skill for ${SKILL_TARGETS[want].name} to ${top}: ${files.join(', ')}\nits MCP server: ${SKILL_TARGETS[want].mcp}`);
        return 0;
      }
      const shown = want ? [want] : Object.keys(SKILL_TARGETS), targets = Object.fromEntries(shown.map(k => [k, target(k)]));
      out(args, { ok: true, dir, file, files, install: target(want ?? 'claude').copy, targets },
        [`${dir} (${files.join(', ')})`, ...shown.map(k => { const t = targets[k]; return `${t.name}:\n  skill: ${t.write}${t.project ? `  (a project's own: ${t.project})` : ''}\n  mcp:   ${t.mcp}`; })].join('\n'));
      return 0;
    }

    case 'project': {
      const [sub = 'list', ...more] = rest;
      const mb = b => (b / 1e6).toFixed(b < 1e7 ? 2 : 0) + ' MB';
      if (sub === 'list') {
        const ps = listProjects().map(withTrust);
        out(args, { ok: true, projects: ps }, ps.length ? ps.map(p => `${p.missing ? 'MISSING ' : ''}${p.name.padEnd(22)} ${p.dir}${p.git?.branch ? `  [${p.git.branch}]` : ''}${p.kind === 'example' ? '  (example)' : ''}${p.manifest ? '' : '  (no daedala.json)'}${p.trust === 'untrusted' ? '  (not trusted)' : p.trust === 'changed' ? '  (changed since trusted)' : ''}${p.problems ? `  (manifest: ${p.problems[0].message})` : ''}${p.git?.worktree ? `  (a worktree of ${p.git.main}: \`daedala project tidy\`)` : ''}`
          + (p.worktrees ?? []).map(w => `\n  worktree ${w.name.padEnd(13)} ${w.dir}  [${w.branch ?? '?'}]`).join('')).join('\n') : 'No projects registered. `daedala project discover --add` finds them.');
        return 0;
      }
      if (sub === 'add') {
        if (!more.length) throw usage('project add needs a folder');
        // adding a project registers it and trusts nothing, as discovery does: trusting it is `daedala project trust`, which
        // shows what it runs first and asks (consent.js), or the console's dialog. (--no-trust, which once kept add from
        // trusting, is still taken; it changes nothing.)
        const r = more.map(d => { const x = addProject(d); return { ...x, trust: trustReview(x.project.dir) }; });
        out(args, { ok: true, results: r }, r.map(x => `${x.added ? 'added' : 'already registered'}: ${x.project.name} ${x.project.dir}${x.trust.trusted ? '' : `  (not trusted: \`daedala project trust ${quotePath(x.project.dir)}\` shows what it runs and asks)`}`).join('\n'));
        return 0;
      }
      if (sub === 'trust') {
        const dir = resolveProjectDir(more[0] ?? args.project);
        if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new DaedalaError('not_found', `${dir} is not a folder.`);
        const now = projectTrust(dir), review = trustReview(dir, now), lines = reviewLines(review);
        if (now.trusted) { out(args, { ok: true, trusted: true, changed: false, review }, `${lines.join('\n')}\nnothing to do: it is trusted as it is`); return 0; }
        if (!await agree(args, lines.join('\n'), `Trust ${plainText(review.name)} and let it run here?`)) { out(args, { ok: true, trusted: false, needs: 'yes', review }, `Not trusted. To trust it: daedala project trust ${quotePath(dir)} --yes`); return 0; }
        const after = trustReview(dir, trustProject(dir, { via: 'trust', expect: now }));
        out(args, { ok: true, trusted: true, changed: now.state === 'changed', review: after }, `trusted ${plainText(review.name)}: its scenes, plugins and the commands above may run here`);
        return 0;
      }
      if (sub === 'remove') {
        if (!more.length) throw usage('project remove needs a folder or a name');
        const r = more.map(d => removeProject(d));
        out(args, { ok: true, removed: r }, r.map(p => `removed ${p.name} ${p.dir} (its files are untouched)`).join('\n'));
        return 0;
      }
      if (sub === 'show') {
        const s = showProject(resolveProjectDir(more[0] ?? args.project), { version: pkg.version });
        s.trust = trustReview(s.dir);
        const lines = [`${s.name}${s.title ? ` (${s.title})` : ''}  ${s.dir}${s.registered ? '' : '  [not registered]'}${s.trust.trusted ? '' : s.trust.state === 'changed' ? '  [CHANGED since trusted: daedala project trust]' : '  [not trusted: daedala project trust]'}`];
        if (!s.manifest) lines.push('  no daedala.json: `daedala init --manifest .` writes one');
        if (s.problems) lines.push(...s.problems.map(p => `  manifest problem: ${p.path ? `${p.path}: ` : ''}${p.message}`));
        if (s.daedala?.want) lines.push(`  daedala ${s.daedala.want}: ${s.daedala.ok ? 'ok' : 'NOT satisfied'} by ${s.daedala.have}`);
        lines.push(`  scenes (${s.scenes.length}): ${s.scenes.join(', ') || '-'}`);
        if (s.modules?.length) lines.push(`  modules, not scenes (${s.modules.length}): ${s.modules.join(', ')}`);
        for (const b of s.bakes) lines.push(`  bake ${b.name}: ${b.run}  -> ${b.outputs.count} files, ${mb(b.outputs.bytes)}${b.outputs.newest ? `, newest ${b.outputs.newest}` : ''}`);
        lines.push(`  outputs: ${s.outputs.count} files, ${mb(s.outputs.bytes)}`);
        lines.push(`  params: ${s.params.file}${s.params.exists ? ` (${Object.keys(s.params.values).length} set)` : ' (none set)'}`);
        if (Object.keys(s.page).length) lines.push(`  page: ${Object.entries(s.page).map(([k, v]) => `${k} ${v}`).join(', ')}`);
        lines.push(`  cache: ${s.cache.entries} entries, ${mb(s.cache.bytes)}; ${s.recorded} outputs recorded; ${s.graphs.length} graphs cooked`);
        if (s.thumbnail) lines.push(`  thumbnail: ${s.thumbnail.src}${s.thumbnail.exists ? ` (${s.thumbnail.format ?? '?'}, ${s.thumbnail.width ?? '?'} x ${s.thumbnail.height ?? '?'})` : ' (missing)'}${s.thumbnail.alt ? `: ${s.thumbnail.alt}` : ''}`);
        for (const w of s.warnings ?? []) lines.push(`  warning: ${w}`);
        const a = s.activity, when = e => `${e.ts} by ${e.source}${e.agent ? `/${e.agent}` : ''}`;
        if (a.lastCook) lines.push(`  last cook: ${a.lastCook.graph} ${a.lastCook.ok ? 'ok' : 'FAILED'} ${when(a.lastCook)}`);
        if (a.lastBake) lines.push(`  last bake: ${a.lastBake.bake} ${a.lastBake.ok ? 'ok' : 'FAILED'} ${when(a.lastBake)}`);
        if (a.lastFailure && a.lastFailure !== a.lastCook) lines.push(`  last failure: ${a.lastFailure.graph ?? a.lastFailure.bake} ${when(a.lastFailure)}${a.lastFailure.error ? `: ${a.lastFailure.error.code}` : ''}`);
        out(args, { ok: true, project: s }, lines.join('\n'));
        return 0;
      }
      if (sub === 'discover') {
        const depth = args.depth !== undefined ? Number(args.depth) : undefined;
        if (depth !== undefined && !(Number.isInteger(depth) && depth >= 0)) throw usage('--depth must be a whole number');
        const r = discoverProjects(more, depth !== undefined ? { depth } : {});
        // --add registers main checkouts: a worktree adds the main checkout of its repository instead
        if (args.add) { const dirs = [...new Set(r.found.map(f => f.worktreeOf ?? f.dir))]; r.added = dirs.map(d => addProject(d, { via: 'discover' })).filter(x => x.added).map(x => x.project); }
        out(args, { ok: true, ...r }, (r.found.length ? r.found.map(f => `${f.registered || r.added?.some(a => a.dir === f.dir) ? 'registered ' : 'new        '} ${f.name.padEnd(22)} ${f.dir}\n             ${f.reasons.map(x => x.detail).join('; ')}`).join('\n') : 'No projects found.')
          + `\nsearched ${r.scanned.dirs} folders under ${r.roots.join(', ')} in ${r.scanned.ms} ms${r.scanned.truncated ? ` (stopped early: ${r.scanned.truncated})` : ''}${r.added ? `; added ${r.added.length}` : r.found.some(f => !f.registered) ? '; --add registers the new ones' : ''}`);
        return 0;
      }
      if (sub === 'thumbnail') {
        if (!args['from-page']) throw usage('project thumbnail takes its picture from the project\'s page: add --from-page (and --url <url> if the page is elsewhere); a thumbnail you make yourself goes in daedala.json as "thumbnail"');
        const { thumbnailFromPage } = await import('../project/pageshot.js');
        const r = await thumbnailFromPage(resolveProjectDir(more[0] ?? args.project), { url: args.url, out: args.out, alt: args.alt });
        out(args, { ok: true, ...r }, `took ${r.file} (${r.width} x ${r.height}) from ${r.url} with ${r.with}; daedala.json's thumbnail is now ${JSON.stringify(r.thumbnail)}`);
        return 0;
      }
      if (sub === 'edition') {
        const dir = resolveProjectDir(more[0] ?? args.project), now = editionAt(dir);
        if (!now.root || now.from === 'loose') throw new DaedalaError('no_project', `${dir} is in no project.`, { hint: 'A loose scene takes the newest edition; `daedala init --manifest <dir>` makes a folder a project.' });
        const show = e => `edition ${e}: ${EDITIONS[e]}`;
        if (args.set === undefined) {
          out(args, { ok: true, dir: now.root, edition: now.edition, from: now.from, latest: LATEST_EDITION, editions: EDITIONS },
            `${now.root}: ${show(now.edition)}${now.from === 'missing' ? ' (daedala.json gives none: edition 1)' : now.from === 'project' ? ' (no daedala.json: edition 1)' : ''}${now.edition < LATEST_EDITION ? `\nnewest: ${show(LATEST_EDITION)}\n\`daedala project edition --set ${LATEST_EDITION} --dry-run\` lists what would change` : ''}`);
          return 0;
        }
        const want = Number([].concat(args.set).at(-1));
        if (!isEdition(want)) throw usage(`--set takes an edition from 1 to ${LATEST_EDITION}`);
        const root = now.root;
        if (!existsSync(join(root, MANIFEST))) throw new DaedalaError('no_manifest', `${root} has no ${MANIFEST}, so it has nowhere to keep its edition.`, { hint: 'Write one with `daedala init --manifest <dir>` (it says edition 1), then move it.' });
        // what changes: every scene built at both editions, node by node, the settings whose resolved defaults differ
        assertRunnable(root, { what: 'its scenes' });
        let globs = ['scenes/**/*.ts']; try { globs = readProjectManifest(root).manifest.scenes; } catch { /* defaults */ }
        const files = expandGlobs(root, globs).files.map(f => join(root, f)), changes = [], failed = [], machines = [];
        for (const f of files) {
          let a, b;
          try { a = (await loadGraph(f, { edition: now.edition })).toJSON(); b = (await loadGraph(f, { edition: want })).toJSON(); } catch (e) { failed.push({ scene: relative(root, f), error: e.message }); continue; }
          const before = new Map(a.nodes.map(n => [n.name, n]));
          for (const n of b.nodes) {
            const o = before.get(n.name); if (!o || o.op !== n.op) continue;
            const keys = new Set([...Object.keys(o.settings), ...Object.keys(n.settings)]), diff = {};
            for (const k of keys) if (JSON.stringify(o.settings[k]) !== JSON.stringify(n.settings[k])) diff[k] = { from: o.settings[k] ?? null, to: n.settings[k] ?? null };
            if (Object.keys(diff).length) changes.push({ scene: relative(root, f), node: n.name, op: n.op, settings: diff });
            if (n.op === 'machine') machines.push(`${relative(root, f)}:${n.name}`);
          }
        }
        let bakes = []; try { bakes = readProjectManifest(root).manifest.bakes.map(x => x.name); } catch { /* none */ }
        const check = [...(bakes.length ? [`re-bake: ${bakes.map(x => `daedala bake ${x}`).join(', ')}`] : []), 'run the tests: daedala test scenes',
          ...(machines.length && want >= 2 ? [`look at the interpenetration audit: detail.machine.penetration of ${machines.join(', ')}`] : [])];
        const dry = !!args['dry-run'] || want === now.edition;
        if (!dry) { const raw = readProjectManifest(root).raw, m = {}; for (const [k, v] of Object.entries(raw)) { m[k] = v; if (k === 'name') m.edition = want; } m.edition = want; writeManifest(root, m); }
        const lines = [`${root}: edition ${now.edition} -> ${want}${want === now.edition ? ' (already)' : dry ? ' (dry run: nothing written)' : ' (written to daedala.json)'}`, show(want),
          changes.length ? `nodes whose defaults change (${changes.length}):` : 'no node\'s defaults change',
          ...changes.map(c => `  ${c.scene} ${c.node} (${c.op}): ${Object.entries(c.settings).map(([k, d]) => `${k} ${JSON.stringify(d.from)} -> ${JSON.stringify(d.to)}`).join('; ')}`),
          ...failed.map(x => `  could not build ${x.scene}: ${x.error}`), 'then check again:', ...check.map(c => `  ${c}`)];
        out(args, { ok: true, dir: root, from: now.edition, to: want, written: !dry, changes, failed, check }, lines.join('\n'));
        return 0;
      }
      if (sub === 'tidy') {
        const r = tidyRegistry({ dryRun: args['dry-run'] });
        out(args, { ok: true, ...r }, [...r.removed.map(x => `${r.dryRun ? 'would remove' : 'removed'} ${x.name} ${x.dir}: ${x.why}`), ...r.added.map(x => `${r.dryRun ? 'would add' : 'added'} ${x.name} ${x.dir} (the main checkout)`), `${r.kept} projects${r.dryRun ? ' would be' : ''} registered${!r.removed.length && !r.added.length ? '; nothing to tidy' : ''}`].join('\n'));
        return 0;
      }
      const s = suggest(sub, ['list', 'add', 'remove', 'show', 'discover', 'tidy', 'thumbnail', 'trust', 'edition']);
      throw usage(`unknown project command '${sub}'${s.length ? `; did you mean ${s.join(' or ')}?` : ''}`);
    }

    case 'bake': {
      const bakeDir = resolveProjectDir(args.project);
      assertRunnable(bakeDir, { what: `its bake${rest[0] ? ` ${rest[0]}` : ''}` });
      const r = await runBake(bakeDir, rest[0], { quiet: args.json, extraArgs: rest.slice(1) });
      if (!r.ok) throw new DaedalaError('bake_failed', `bake ${r.bake} of ${r.project} exited with ${r.exit} after ${(r.ms / 1000).toFixed(1)} s.`, { hint: '`daedala log --run ' + r.run + '` shows what it cooked and where it failed.', details: r });
      out(args, { ok: true, ...r }, `bake ${r.bake} of ${r.project}: done in ${(r.ms / 1000).toFixed(1)} s; ${r.outputs.written} files written, ${r.outputs.count} in its outputs (${(r.outputs.bytes / 1e6).toFixed(1)} MB); run ${r.run}`);
      return 0;
    }

    case 'cache': {
      const projectDir = resolveProjectDir(args.project), state = join(projectDir, '.daedala'), dir = join(state, 'cache'), index = indexFileFor(state, dir);
      const mb = b => (b / 1e6).toFixed(1) + ' MB';
      let manifest = null;
      try { manifest = readProjectManifest(projectDir).manifest; } catch { /* no manifest, or a broken one: the default cap */ }
      const cap = cacheCap({ manifest });
      const capText = r => (cap.bytes === null ? `no cap (${cap.from === 'env' ? 'DAEDALA_CACHE_MAX' : 'cache.maxSize in daedala.json'} is ${cap.setting})`
        : `cap ${formatSize(cap.bytes)} (${cap.from === 'default' ? 'the default; DAEDALA_CACHE_MAX or cache.maxSize in daedala.json changes it' : cap.from === 'env' ? 'DAEDALA_CACHE_MAX' : 'cache.maxSize in daedala.json'}), ${Math.round(100 * r.bytes / cap.bytes)}% full; after a cook that writes, the least recently used entries go until it fits`)
        + (cap.problem ? `\nwarning: ${cap.problem}` : '');
      if (args.prune) {
        const before = args['older-than'] !== undefined ? parseSince(args['older-than']) : null;
        if (args['older-than'] !== undefined && before === null) throw usage('--older-than takes a time like 12h, 7d or 2w, or an ISO date');
        const maxBytes = args['max-size'] !== undefined ? parseSize(args['max-size']) : null;
        if (args['max-size'] !== undefined && maxBytes === null) throw usage('--max-size takes a size like 500M or 2G');
        const recentAgo = args['keep-recent'] !== undefined ? parseSince(args['keep-recent'], 0) : -30 * 60e3;
        if (recentAgo === null || recentAgo > 0) throw usage('--keep-recent takes a time like 30m or 2h');
        if (before === null && !args.unused && !args.all && !args.stale && maxBytes === null) throw usage('cache --prune needs --stale, --unused, --older-than <time>, --max-size <size> or --all');
        let stale = null, engine = null;
        if (args.stale) {
          // The Daedala that cooks here: --daedala <dir> (the person's), else the project's node_modules/daedala where it
          // really is (inside the project, or, for a project trusted here, where its person linked it: confine.js), else this
          // one. Through MCP it must be inside the server's root, checked before anything of it is looked at; then it must
          // be a copy of Daedala (its package.json says so); then its .js files are read as plain files, bounded (engineOf).
          const root = dirname(state), nm = join(root, 'node_modules', 'daedala'), box = runBox();
          let lexists = false;
          try { lstatSync(nm); lexists = true; } catch { /* none */ }
          const linkHint = 'A project\'s node_modules/daedala (or its src) that links out of it is read only when the project is trusted here: trust it, or give --daedala <dir>.';
          const base = args.daedala ? resolve(args.daedala) : lexists ? confine(root, nm, { what: "The project's copy of Daedala (node_modules/daedala)", linked: true, hint: linkHint }) : fileURLToPath(new URL('../..', import.meta.url));
          const src = join(base, 'src');
          let srcAt;
          try { srcAt = realish(src); } catch (e) { throw new DaedalaError('not_found', `No Daedala src folder at ${src} (${e.message}).`); }
          // the project's own copy: its src (and the folder holding it, whose package.json is read) confined to the project
          // as the copy itself is, every link in it followed (one out of the project only for a project trusted here)
          if (!args.daedala && lexists) {
            srcAt = confine(root, src, { what: "The project's copy of Daedala's src folder", linked: true, hint: linkHint });
            confine(root, dirname(srcAt), { what: "The folder holding the project's copy of Daedala's src", linked: true, hint: linkHint });
          }
          if (box && !isInside(rootReal(box), srcAt)) throw new DaedalaError('outside_root', `The Daedala that cooks here (${srcAt}) is outside this MCP server's root (${box}), so its files are not read.`, { hint: 'Run `daedala cache --prune --stale` on the command line, or give --daedala <dir> inside the root.' });
          let isDir = false;
          try { isDir = statSync(srcAt).isDirectory(); } catch { /* not there */ }
          if (!isDir) throw new DaedalaError('not_found', `No Daedala src folder at ${src}.`, { hint: '--daedala <dir> names the Daedala checkout that cooks in this project.' });
          const named = readJsonInOrNull(dirname(srcAt), 'package.json', { what: 'package.json' })?.name ?? null;
          if (named !== 'daedala') throw new DaedalaError('not_found', `${dirname(srcAt)} is not a copy of Daedala (no package.json named daedala).`, { hint: '--daedala <dir> names the Daedala checkout that cooks in this project.' });
          stale = engineOf(srcAt); engine = { src, hash: stale.hash, birth: new Date(stale.birth).toISOString() };
        }
        const r = pruneCache(dir, index, { before, unused: args.unused, stale, maxBytes, all: args.all, dryRun: args['dry-run'], keep: currentKeys(state), keepRecent: -recentAgo });
        out(args, { ok: true, dir, ...(engine ? { engine } : {}), ...r }, `${r.dryRun ? 'would remove' : 'removed'} ${r.removed} entries (${mb(r.bytes)}: ${Object.entries(r.byReason).map(([k, v]) => `${k} ${mb(v)}`).join(', ') || 'nothing'})${r.tmp ? ` and ${r.tmp} stale temporary files` : ''}; ${r.kept} kept (${mb(r.keptBytes)})${engine ? `\nengine ${engine.hash} from ${engine.src}, last changed ${engine.birth}` : ''}`);
        return 0;
      }
      const r = cacheReport(dir, index);
      out(args, { ok: true, ...r, cap: { bytes: cap.bytes, from: cap.from, setting: cap.setting, ...(cap.problem ? { problem: cap.problem } : {}) } }, [`${dir}: ${r.entries} entries, ${mb(r.bytes)}${r.unindexed ? ` (${r.unindexed} from before the index)` : ''}; superseded: ${r.superseded.entries} (${mb(r.superseded.bytes)})`, capText(r),
        'by graph:', ...r.byGraph.slice(0, 12).map(g => `  ${String(g.graph).padEnd(28)} ${String(g.entries).padStart(5)}  ${mb(g.bytes)}`),
        'by op:', ...r.byOp.slice(0, 12).map(g => `  ${String(g.op).padEnd(28)} ${String(g.entries).padStart(5)}  ${mb(g.bytes)}`),
        'largest:', ...r.largest.slice(0, 8).map(e => `  ${e.key.slice(0, 12)} ${String(e.graph ?? '?').padEnd(18)} ${String(e.node ?? '?').padEnd(22)} ${mb(e.bytes)}  last used ${e.lastUsed ?? e.mtime}`)].join('\n'));
      return 0;
    }

    case 'profile': {
      const dir = join(resolveProjectDir(args.project), '.daedala');
      const since = parseSince(args.since);
      if (args.since !== undefined && since === null) throw usage('--since takes a time like 2h, 3d or an ISO date');
      if (args.by !== undefined && !['ms', 'peak'].includes(args.by)) throw usage('--by is ms or peak');
      const limit = args.limit !== undefined ? Number(args.limit) : 25;
      const r = profile(readLog(dir, { since, run: args.run, source: args.source }), { by: args.by ?? 'ms', limit });
      const mb = b => (b ? `${(b / 1e6).toFixed(0)} MB` : '-');
      const row = x => `  ${String(x.ms.toFixed(0)).padStart(9)} ms ${(x.share * 100).toFixed(1).padStart(5)}%  max ${String(x.maxMs.toFixed(0)).padStart(7)} ms  x${String(x.cooks).padEnd(4)} peak ${mb(x.peak).padStart(8)} (+${mb(x.peakUp)})  ${x.node ? `${x.graph} ${x.node} (${x.op})` : x.op}`;
      out(args, { ok: true, ...r }, [`${r.total.cooked} nodes cooked in ${(r.total.ms / 1000).toFixed(1)} s over ${r.cooks} cooks (${r.total.cached} from cache)`, 'by node:', ...r.nodes.map(row), 'by op:', ...r.ops.map(row)].join('\n'));
      return 0;
    }

    case 'outputs': {
      const root = resolveProjectDir(args.project);
      let globs = [];
      try { globs = readProjectManifest(root).manifest.outputs; } catch { /* no manifest: recorded files only */ }
      const r = listOutputs(root, { verify: args.verify, globs });
      if (rest[0]) {
        const want = rest[0].split(/[\\/]/).join('/'), f = r.files.find(x => x.file === want || x.file.endsWith('/' + want));
        if (!f) throw new DaedalaError('no_output', `No recorded output '${rest[0]}' in ${root}.`, { hint: '`daedala outputs` lists the recorded files.' });
        const made = f.nodes.map(n => ({ ...n, by: n.key ? findKey(join(root, '.daedala'), n.key)[0] ?? null : null }));
        out(args, { ok: true, output: { ...f, nodes: made } }, [`${f.file}: ${f.status}, ${f.bytes ?? '?'} bytes, written ${f.ts} by ${f.source}${f.agent ? `/${f.agent}` : ''} (run ${f.run})`, ...made.map(n => `  ${n.graph ?? f.graph ?? '?'} ${n.node ?? '?'} ${n.key?.slice(0, 16) ?? ''}${n.by ? `  (${n.by.op}, graph version ${n.by.hash}${n.by.current ? ', current' : ''})` : ''}`)].join('\n'));
        return 0;
      }
      const counts = r.files.reduce((a, f) => ({ ...a, [f.status]: (a[f.status] ?? 0) + 1 }), {});
      out(args, { ok: true, dir: root, files: r.files, unrecorded: r.unrecorded, counts }, [...r.files.map(f => `${f.status.padEnd(8)} ${f.file.padEnd(44)} ${String(f.graph ?? '?').padEnd(22)} ${f.nodes.map(n => n.node).slice(0, 4).join(', ')}${f.nodes.length > 4 ? ', ...' : ''}`),
        `${r.files.length} recorded (${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'})${r.unrecorded.length ? `; ${r.unrecorded.length} files in the manifest's outputs not recorded` : ''}`].join('\n'));
      return 0;
    }

    case 'params': {
      const root = resolveProjectDir(args.project);
      // the project's params file, inside it (and, through MCP, inside the root), links followed: paramsFileIn
      const file = paramsFileFor(root) ?? paramsFileIn(root);
      if (rest[0] === 'set' || rest[0] === 'unset') {
        if (rest.length < 2) throw usage(`params ${rest[0]} needs ${rest[0] === 'set' ? 'name=value' : 'a name'}`);
        const values = rest[0] === 'set' ? writeParams(file, Object.fromEntries(rest.slice(1).map(parseAssignment))) : writeParams(file, {}, rest.slice(1));
        out(args, { ok: true, file, values }, `${file}\n${JSON.stringify(values, null, 2)}`);
        return 0;
      }
      // the declared params: from the scenes named, else every scene in the manifest (importing them: the project must be
      // trusted)
      assertRunnable(root, { what: 'its scenes' });
      let scenes = rest.map(f => sceneTrusted(f));
      if (!scenes.length) { let globs = ['scenes/**/*.ts']; try { globs = readProjectManifest(root).manifest.scenes; } catch { /* defaults */ } scenes = expandGlobs(root, globs).files.map(f => join(root, f)); }
      const params = new Map(), problems = [];
      for (const f of scenes) {
        if (!rest.length && !hasDefaultExport(f)) continue;   // helpers and bake scripts are not imported (they may run)
        try {
          const g = await loadGraph(f);
          for (const [name, p] of g.params) { const had = params.get(name); params.set(name, { name, ...p, graphs: [...(had?.graphs ?? []), g.name] }); }
        } catch (e) { if (!(e instanceof DaedalaError && e.code === 'bad_graph_file')) problems.push({ scene: relative(root, f), error: e instanceof DaedalaError ? e.toJSON() : { code: 'crash', message: String(e?.message ?? e) } }); }
      }
      const fileValues = readParamsFile(file), list = [...params.values()].sort((a, b) => a.name.localeCompare(b.name));
      const undeclared = Object.keys(fileValues).filter(k => !params.has(k));
      out(args, { ok: true, file, params: list, undeclared, problems }, [...list.map(p => `${p.name.padEnd(20)} ${JSON.stringify(p.value).padEnd(12)} (${p.from}; ${p.type}${p.min !== undefined || p.max !== undefined ? ` ${p.min ?? ''}..${p.max ?? ''}` : ''}${p.options ? ` ${p.options.join('|')}` : ''}, default ${JSON.stringify(p.default)})${p.doc ? `  ${p.doc}` : ''}  [${p.graphs.join(', ')}]`),
        ...(list.length ? [] : ['No params declared (g.param) in the scenes.']), ...undeclared.map(k => `${k}: set in ${file} but no scene declares it`), ...problems.map(p => `could not load ${p.scene}: ${p.error.code}: ${p.error.message}`)].join('\n'));
      return 0;
    }

    case 'history': {
      const state = join(resolveProjectDir(args.project), '.daedala');
      if (args.key) {
        const hits = findKey(state, args.key);
        out(args, { ok: true, key: args.key, found: hits }, hits.length ? hits.map(h => `${h.key.slice(0, 16)}  ${h.graph} @ ${h.hash} (${h.ts}${h.current ? ', current' : ''}): node ${h.node} (${h.op}) <- ${h.inputs.join(', ') || '-'}\n    ${JSON.stringify(h.settings).slice(0, 300)}`).join('\n') : `No snapshot has a key starting ${args.key}.`);
        return 0;
      }
      if (!rest[0]) {
        const list = listSnapshots(state);
        out(args, { ok: true, graphs: list }, list.length ? list.map(g => `${g.graph.padEnd(28)} ${g.hash}  ${g.ts}  ${g.nodes} nodes, ${g.versions} version${g.versions > 1 ? 's' : ''}`).join('\n') : `No graph snapshots in ${state} yet: they are written when a graph cooks.`);
        return 0;
      }
      if (args.diff) {
        const { compareVersions } = await import('../project/compare.js');
        const r = compareVersions(state, rest[0], args.diff, args.to);
        out(args, { ok: true, ...r }, [`${r.graph}: ${r.a.hash} (${r.a.ts}) -> ${r.b.hash} (${r.b.ts})`, ...r.added.map(n => `  + ${n}`), ...r.removed.map(n => `  - ${n}`),
          ...r.changed.map(c => `  ~ ${c.node} (${c.why}${c.settings ? `: ${c.settings.map(s => `${s.name} ${JSON.stringify(s.was)} -> ${JSON.stringify(s.now)}`).join(', ')}` : ''})${c.ms ? `  ${c.ms.was ?? '-'} -> ${c.ms.now ?? '-'} ms` : ''}`),
          `${r.added.length} added, ${r.removed.length} removed, ${r.changed.length} changed${r.time ? `; cook time ${r.time.was} -> ${r.time.now} ms` : ''}`].join('\n'));
        return 0;
      }
      const snap = readSnapshot(state, rest[0], args.at);
      if (!snap) throw new DaedalaError('no_snapshot', `No snapshot of graph '${rest[0]}'${args.at ? ` at ${args.at}` : ''} in ${state}.`, { hint: '`daedala history` lists the graphs cooked in this project.' });
      const lines = [`${snap.graph} @ ${snap.hash}  ${snap.ts}  ${snap.nodes.length} nodes, outputs ${snap.outputs.join(', ')}`, ...snap.nodes.map(n => `  ${n.name.padEnd(24)} ${n.op.padEnd(14)} ${n.key.slice(0, 16)} <- ${n.inputs.join(', ') || '-'}`), 'history:',
        ...(snap.history ?? []).map(h => `  ${h.hash} ${h.ts} ${h.source}: ${h.added.length ? `+${h.added.length} ` : ''}${h.removed.length ? `-${h.removed.length} ` : ''}${h.changed.map(c => `${c.node} (${c.why}${c.settings ? `: ${c.settings.join(', ')}` : ''})`).slice(0, 8).join(', ')}${h.changed.length > 8 ? ', ...' : ''}`)];
      out(args, { ok: true, snapshot: snap }, lines.join('\n'));
      return 0;
    }

    case 'log': {
      const dir = join(resolveProjectDir(args.project), '.daedala');
      const since = parseSince(args.since);
      if (args.since !== undefined && since === null) throw usage('--since takes a time like 90s, 10m, 2h, 3d or an ISO date');
      const limit = args.limit !== undefined ? Number(args.limit) : since === null ? 200 : undefined;
      if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw usage('--limit must be a positive whole number');
      const filter = { since, run: args.run, source: args.source, type: args.type };
      const events = readLog(dir, { ...filter, limit });
      if (!args.follow) {
        out(args, { ok: true, file: join(dir, 'log.jsonl'), events }, events.length ? events.map(formatEvent).join('\n') : `No events in ${join(dir, 'log.jsonl')}${args.since ? ` since ${args.since}` : ''}.`);
        return 0;
      }
      if (sink !== stdoutSink) throw usage('--follow streams, so it only works on a terminal or a pipe (not through MCP)');
      for (const e of events) sink((args.json ? JSON.stringify(e) : formatEvent(e)) + '\n');
      const match = e => (!filter.run || e.run === filter.run) && (!filter.source || e.source === filter.source) && (!filter.type || e.type === filter.type || e.type.startsWith(filter.type + '.'));
      await new Promise(res => { const stop = followLog(dir, e => sink((args.json ? JSON.stringify(e) : formatEvent(e)) + '\n'), { filter: match }); process.once('SIGINT', () => { stop(); res(); }); });
      return 0;
    }

    case 'mcp': {
      const { serve } = await import('./mcp.js');
      await serve({ root: args.root });
      return 0;
    }

    default: {
      const s = suggest(cmd, ['find', 'describe', 'graph', 'cook', 'inspect', 'render', 'test', 'check', 'doctor', 'init', 'demo', 'skill', 'mcp', 'console', 'version', 'project', 'bake', 'log', 'cache', 'history', 'outputs', 'params', 'profile', 'catalog', 'guide', 'view', 'build-page', 'shot']);
      throw usage(`unknown command '${cmd}'${s.length ? `; did you mean ${s.join(' or ')}?` : ''}`);
    }
  }
}

// Where each agent that reads SKILL.md skills keeps them (under the home folder; `project` a project's own), and how it is
// given Daedala's MCP server
export const SKILL_TARGETS = Object.freeze({
  claude: { name: 'Claude Code', dest: ['.claude', 'skills', 'daedala'], project: '.claude/skills/daedala', mcp: 'claude mcp add daedala -- npx daedala mcp' },
  agy: { name: 'Antigravity CLI (agy)', dest: ['.gemini', 'antigravity-cli', 'skills', 'daedala'], project: null, mcp: '"mcpServers": { "daedala": { "command": "npx", "args": ["daedala", "mcp"] } } in its MCP settings' },
  gemini: { name: 'Gemini CLI', dest: ['.gemini', 'skills', 'daedala'], project: '.gemini/skills/daedala', mcp: 'gemini mcp add daedala npx daedala mcp' },
  cursor: { name: 'Cursor', dest: ['.cursor', 'skills', 'daedala'], project: '.cursor/skills/daedala', mcp: '"mcpServers": { "daedala": { "command": "npx", "args": ["daedala", "mcp"] } } in .cursor/mcp.json' },
});

// The core's command names (from the help above), which plugin commands may not take.
let core = null;
function coreCommands() { return (core ??= new Set([...HELP.matchAll(/^ {2}daedala ([a-z][a-z-]*)/gm)].map(m => m[1]))); }
reserveCommands(coreCommands());

// github:owner/repo from package.json's repository (where an installed copy came from and where `npm install` finds it)
// (pinned to this version's tag, v<version>: a new project gets the Daedala that made it, never whatever the default branch
// holds later)
const githubSpec = p => { const m = String(p.repository?.url ?? p.repository ?? '').match(/(?:github\.com[/:]|^github:)([^/]+\/[^/.#]+)/); return m ? `github:${m[1]}#v${p.version}` : `^${p.version}`; };
// A scene runs only when the project really holding it (links followed) is trusted here, with a daedala.json or without
// one; a file in no project only with --allow-loose (project/trust.js assertRunnable, which loadGraph calls too: this is
// the early, clear refusal).
// Returns where the scene (or folder) really is (confine.js realish: links followed left to right, `..` where the walk
// really is), which is what the command then uses: the path is resolved once, checked, and never read as text again.
function sceneTrusted(file) {
  const at = realish(String(file));
  assertRunnable(at, { what: 'its scenes' });
  return at;
}
// a node's name (graph.js's rule) and an attribute's (geometry.js's), as the command line takes them
export const NODE_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,255}$/;
export const ATTRIB_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;
// inspect --by: the node's prims grouped by one prim attribute (its value; for load's part, the part's name), each group's
// prims, corners and box; at most GROUPS_SHOWN groups listed (count says how many there are)
const GROUPS_SHOWN = 1024;
function groupStats(geo, by, node) {
  if (!geo.prims.has(by)) throw new DaedalaError('missing_attribute', `Node '${node}' has no prim attribute '${by}'.`, { hint: `Its prim attributes: ${geo.prims.names().join(', ') || '(none)'}.` });
  const a = geo.prims.get(by), names = by === 'part' ? geo.detail?.load?.parts : null, groups = new Map();
  for (let p = 0; p < geo.primCount; p++) {
    const raw = a.size === 1 ? a.data[p] : Array.from(a.data.slice(p * a.size, (p + 1) * a.size)).join(',');
    const key = names && Number.isInteger(raw) && typeof names[raw]?.name === 'string' ? names[raw].name : String(raw);
    let gr = groups.get(key);
    if (!gr) groups.set(key, gr = { key, prims: 0, verts: 0, mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity] });
    gr.prims++;
    for (let v = geo.primStart[p]; v < geo.primStart[p + 1]; v++) {
      gr.verts++;
      const pt = geo.vertPoint[v];
      for (let c = 0; c < 3; c++) { const x = geo.P[pt * 3 + c]; if (x < gr.mn[c]) gr.mn[c] = x; if (x > gr.mx[c]) gr.mx[c] = x; }
    }
  }
  const r6 = n => Math.round(n * 1e6) / 1e6, list = [...groups.values()];
  return {
    by, count: list.length, ...(list.length > GROUPS_SHOWN ? { shown: GROUPS_SHOWN } : {}),
    items: list.slice(0, GROUPS_SHOWN).map(gr => ({
      key: gr.key, prims: gr.prims, verts: gr.verts,
      bbox: Number.isFinite(gr.mn[0]) ? { min: gr.mn.map(r6), max: gr.mx.map(r6), size: gr.mx.map((v, i) => r6(v - gr.mn[i])), center: gr.mx.map((v, i) => r6((v + gr.mn[i]) / 2)) } : null,
    })),
  };
}
const withTrust = p => { if (p.missing) return p; try { const t = projectTrust(p.dir); return { ...p, trust: t.state }; } catch { return p; } };
// (a file checked by assertRunnable first: looked into where it really is, as a plain file, its first 4 MB)
// (f where it really is, the path test checked: read as it is, and still that file once open)
const hasDefaultExport = f => { try { return /export\s+default\b/.test(readPlainRange(realish(f), { bytes: 4 * 1024 * 1024, what: 'A scene file', real: true }).buf.toString('utf8')); } catch { return true; } };

// who: { source, agent, run? } for the run log (the CLI is 'cli'; the MCP server passes 'mcp' and its client's name; the
// console 'console' and, so it can find the command's events in the log, the run id it chose)
export async function run(argv, who = {}) {
  const json = argv.includes('--json');
  const cmd = Array.isArray(argv) && typeof argv[0] === 'string' && !argv[0].startsWith('-') ? argv[0] : undefined;
  // a command the console started in a process of its own is the console's (it only ever narrows what may run)
  const source = who.source ?? (process.env.DAEDALA_SOURCE === 'console' ? 'console' : 'cli');
  try {
    return await withRunContext({ source, agent: who.agent, command: cmd ?? null, ...(who.run ? { run: who.run } : {}), ...(who.box ? { box: who.box } : {}) }, () => main(argv)); } catch (e) {
    const err = e instanceof DaedalaError ? e : new DaedalaError('crash', String(e?.message ?? e), { details: { stack: String(e?.stack ?? '').split('\n').slice(0, 6).join('\n') } });
    if (json) sink(JSON.stringify({ ok: false, error: err.toJSON() }) + '\n');
    else process.stderr.write(`error ${err.code}${err.node ? ` in '${err.node}'` : ''}: ${err.message}${err.hint ? `\n  hint: ${err.hint}` : ''}${err.details?.pointer ? `\n${err.details.pointer}` : ''}\n`);
    return e.exitCode ?? 1;
  }
}

// Run a command and return its JSON result instead of printing it: { code, result }.
export async function capture(argv, who) {
  let text = '';
  const prev = sink;
  sink = t => { text += t; };
  try {
    const code = await run([...argv.filter(a => a !== '--json'), '--json'], who);
    const lines = text.trim().split('\n').filter(Boolean);
    return { code, result: lines.length ? JSON.parse(lines[lines.length - 1]) : { ok: code === 0 } };
  } finally { sink = prev; }
}

const STARTER = `// A first scene: rolling ground with a pond, and rocks scattered over it. Each stage is a node; the asserts check it.
//   npx daedala test scenes            run the checks
//   npx daedala inspect scenes/start.ts hills
//   npx daedala render scenes/start.ts hills --view persp
import { graph } from 'daedala';

export default graph('start', g => {
  const ground = g.heightfield('ground', { size: [20, 20], dx: 0.1, layers: { height: '0.8 * exp(-(x * x + z * z) / 30) - 0.2', water: 'max(0 - height, 0)' } });
  const hills = g.fieldnoise('hills', ground, { amplitude: 0.3, size: 4, seed: 1 });
  const spots = g.scatter('spots', g.grid('area', { size: [16, 16], rows: 20, cols: 20 }), { count: 30, seed: 2 });
  const rocks = g.copytopoints('rocks', [g.sphere('rock', { radius: 0.2, rows: 8, cols: 12 }), spots], { align: 'none' });
  g.assert('a_hill', hills, { expect: 'fields.terrain.layers.height.max > 0.4', values: ['fields.terrain.layers.height.max'] });
  g.assert('rocks_are_closed', rocks, { expect: ['mesh.openEdges == 0', 'points > 1000'], values: ['prims'] });
});
`;

const AGENT_NOTES = `# Notes for agents

This project uses Daedala: scenes in scenes/ are graphs of ops, checked by their asserts.

- Find and read an op before using it: \`npx daedala find <words>\`, \`npx daedala describe <op>\`. Unknown settings are errors.
- Run \`npx daedala test scenes\` after every change; add \`--json\` for machine-readable output.
- Look at what you made: \`npx daedala inspect <scene> <node>\` (numbers), \`npx daedala render <scene> <node>\` (a PNG).
- In wrangle, fieldwrangle and generate code, put constants in params (they are in the cache key; captured values are not).
- One stage per function, wrapped in g.once(key, ...), so later stages can build on it.
- Put known answers in asserts (formulas, conservation, reference data); mark understood failures known: 'date: why'.
`;
