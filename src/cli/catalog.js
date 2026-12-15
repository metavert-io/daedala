// `daedala catalog [words] [--kind op|solver|node|module|command|plugin|preset] [--category c[,c…]]`: everything Daedala can do,
// each with what it does and how to use it from the command line, a scene, a page or an agent (MCP). The console's Catalog
// view reads the same entries. Search is fuzzy: every word must match a name, a category or the description (a prefix, a
// near spelling, or the letters of a name in order).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPluginSet } from '../plugins/load.js';
import { listPlugins } from '../plugins/report.js';
import { describeOp } from '../ops/index.js';
import { OWN_ROOT } from '../project/copy.js';
import { MCP_ACTIONS } from './argv.js';
import { extractSignatures } from './signatures.js';

// the kinds of entry, as --kind takes them (the CLI and the MCP tools)
export const CATALOG_KINDS = Object.freeze(['op', 'solver', 'node', 'module', 'command', 'plugin', 'preset']);

// page modules whose header is a note on where the code came from rather than what it does
const NOTES = {
  './solvers/swe': 'Shallow water on the GPU: depth and flow over a terrain (rain, floods, rivers, a dam break), in three.js TSL, headless in Node to bake and live in a page.',
  './solvers/mpm': 'Material point method on the GPU: sand, snow, mud and soft solids as particles on a grid, in three.js TSL, headless in Node to bake and live in a page.',
  './collide/worker': 'The collider\'s tree, built off the main thread in a Web Worker (createCollider().build() starts it).',
  './cache/format': 'The format of Daedala\'s streamed caches: a run\'s frames in chunks a page fetches as it plays (shared by the writer and the player).',
};
// the commands MCP's daedala_run takes as its action

const sentence = (text, max = 260) => { const t = text.replace(/\s+/g, ' ').trim(); if (t.length <= max) return t; const cut = t.slice(0, max); const k = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; ')); return (k > 80 ? cut.slice(0, k + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`); };

// a module's header comment (its leading // lines), without provenance notes
function header(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { summary: '', doc: '' }; }
  const lines = [];
  for (const l of text.split('\n')) { if (/^\s*\/\//.test(l)) lines.push(l.replace(/^\s*\/\/\s?/, '')); else if (lines.length || l.trim()) break; }
  const paras = lines.join('\n').split(/\n\s*\n/).map(p => p.replace(/\n/g, ' ').trim()).filter(p => p && !/^Origin:/i.test(p));
  return { summary: sentence(paras[0] ?? ''), doc: paras.join('\n\n') };
}
// what a module exports, with each function's parameters and the comment above it (read from its text: importing a GPU
// module just to list it costs too much; signatures.js, the reading types/modules.d.ts is made from)
function moduleExports(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { exports: [], signatures: [] }; }
  const sigs = extractSignatures(text, file).filter(s => s.kind !== 'default');
  return {
    exports: sigs.map(s => s.name),
    signatures: sigs.map(s => ({ name: s.name, kind: s.kind, ...(s.kind === 'function' ? { params: s.params ?? '', ...(s.async ? { async: true } : {}) } : {}), ...(s.doc ? { doc: s.doc } : {}) })),
  };
}

const quote = a => (/^[A-Za-z0-9_\-+=.,/:@%^]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

function opEntry({ op, callAs, source }) {
  const d = describeOp(op), required = Object.entries(d.settings).filter(([, s]) => s.required).map(([k, s]) => `${k}: ${JSON.stringify(s.default ?? (s.type === 'number' ? 1 : s.type === 'string' ? '' : null))}`);
  const takesInput = d.inputs.max === 'any' || d.inputs.max > 0;
  const snippet = d.example ?? `g.${callAs}('my_${callAs.replace(/\W/g, '_')}', ${takesInput ? 'input, ' : ''}{ ${required.join(', ')} });`;
  return {
    kind: 'op', name: callAs, category: d.category, summary: d.summary, source: !source || source.kind === 'core' ? 'core' : `${source.plugin}@${source.version}`,
    details: { version: d.version, inputs: d.inputs, settings: d.settings, reads: d.reads, writes: d.writes, pitfalls: d.pitfalls, ...(d.alwaysRuns ? { alwaysRuns: true } : {}) },
    usage: {
      cli: [`daedala describe ${quote(callAs)}`, `daedala find ${quote(d.category)}`],
      scene: snippet,
      mcp: [{ tool: 'daedala_describe', arguments: { op: callAs } }, { tool: 'daedala_run', arguments: { action: 'cook', scene: 'scenes/my-scene.ts' } }],
    },
  };
}

function moduleEntries(set) {
  const pkg = JSON.parse(readFileSync(join(OWN_ROOT, 'package.json'), 'utf8')), out = [];
  for (const [k, target] of Object.entries(pkg.exports ?? {})) {
    // (an export is its file, or { types, default }: its file is the default)
    const rel = typeof target === 'string' ? target : target?.default;
    if (k === '.' || k === './vite' || typeof rel !== 'string') continue;
    const file = join(OWN_ROOT, rel), h = header(file), { exports: exp, signatures } = moduleExports(file), spec = `daedala${k.slice(1)}`;
    const kind = k.startsWith('./solvers/') ? 'solver' : k.startsWith('./nodes/') ? 'node' : 'module';
    const summary = NOTES[k] ?? h.summary;
    out.push({
      kind, name: k.slice(2), category: kind === 'solver' ? 'simulation' : kind === 'node' ? 'page drawing' : 'page tools', summary, source: 'core',
      details: { import: spec, exports: exp, signatures, doc: NOTES[k] ? `${NOTES[k]}\n\n${h.doc}`.trim() : h.doc, file: rel },
      usage: {
        page: `import { ${exp.slice(0, 3).join(', ') || '...'} } from '${spec}';`,
        cli: [`daedala catalog ${quote(k.slice(2))}`],
        mcp: [{ tool: 'daedala_catalog', arguments: { words: k.slice(2) } }],
      },
    });
  }
  // what the project's plugins add for pages
  for (const { plugin, info } of set.plugins) {
    if (info.kind === 'core') continue;
    for (const [kind, map] of [['solver', plugin.solvers], ['node', plugin.nodes]]) for (const name of Object.keys(map ?? {})) {
      out.push({ kind, name: `${plugin.name}/${name}`, category: kind === 'solver' ? 'simulation' : 'page drawing', summary: `From the plugin ${plugin.name}.`, source: `${plugin.name}@${plugin.version}`, details: { import: `${plugin.name}/${name}` }, usage: { page: `import ... from '${plugin.name}/${name}';`, cli: [`daedala plugin show ${quote(plugin.name)}`], mcp: [{ tool: 'daedala_run', arguments: { action: 'plugin', args: ['show', plugin.name] } }] } });
    }
  }
  return out;
}

function commandEntries(help, set) {
  const out = [];
  let cur = null;
  for (const line of help.split('\n')) {
    const m = /^ {2}daedala (\S+(?: [^\s]+)*?)\s{2,}(.*)$/.exec(line);
    if (m) {
      const words = m[1].split(' '), name = words[0];
      cur = { kind: 'command', name: m[1].replace(/\s*[[<].*$/, '').trim(), category: 'command line', summary: m[2].trim(), source: 'core', details: { usage: `daedala ${m[1]}` }, usage: { cli: [`daedala ${m[1]}`, `daedala ${name} --help`] } };
      if (MCP_ACTIONS.includes(name)) cur.usage.mcp = [{ tool: 'daedala_run', arguments: { action: name, ...(words.length > 1 && !/^[[<]/.test(words[1]) ? { args: [words[1]] } : {}) } }];
      else if (name === 'find' || name === 'describe') cur.usage.mcp = [{ tool: name === 'find' ? 'daedala_find' : 'daedala_describe', arguments: name === 'find' ? { words: 'water' } : { op: 'noise' } }];
      else cur.usage.note = 'Command line only.';
      out.push(cur);
    } else if (cur && /^\s{20,}\S/.test(line)) cur.summary = `${cur.summary} ${line.trim()}`;
  }
  for (const [name, c] of set.commands ?? []) {
    if (!name.includes(':')) continue;
    out.push({ kind: 'command', name, category: 'plugin command', summary: c.summary ?? `A command of the plugin ${c.plugin}.`, source: c.plugin, details: {}, usage: { cli: [`daedala ${name}`], mcp: [{ tool: 'daedala_run', arguments: { action: 'plugin', args: ['run', name] } }] } });
  }
  return out;
}

export async function buildCatalog({ cwd = process.cwd(), help = '' } = {}) {
  const set = await loadPluginSet(cwd, { strict: false });
  const entries = [...set.listOps().map(opEntry), ...moduleEntries(set), ...commandEntries(help, set)];
  const pl = await listPlugins(cwd);
  for (const p of pl.plugins) {
    entries.push({ kind: 'plugin', name: p.name, category: p.kind === 'core' ? 'core' : `plugin (${p.kind})`, summary: p.description ?? (p.kind === 'core' ? 'Daedala\'s own ops and page modules.' : ''), source: p.kind === 'core' ? 'core' : p.source,
      details: { version: p.version, status: p.status, ops: p.ops?.length ?? 0, solvers: p.solvers ?? [], nodes: p.nodes ?? [], commands: p.commands ?? [], presets: p.presets ?? [] },
      usage: { cli: [`daedala plugin show ${quote(p.name)}`, ...(p.kind === 'core' ? [] : [`daedala plugin test ${quote(p.name)}`])], mcp: [{ tool: 'daedala_run', arguments: { action: 'plugin', args: ['show', p.name] } }] } });
  }
  for (const [name, p] of set.presets ?? []) {
    if (name.includes(':') && set.presets.has(name.split(':')[1])) continue;
    entries.push({ kind: 'preset', name, category: p.op, summary: p.summary ?? `Settings for ${p.op}.`, source: p.plugin ?? 'core', details: { op: p.op, settings: p.settings },
      usage: { scene: `g.preset('my_${p.op}', '${name}', input, { /* overrides */ });`, cli: [`daedala describe ${quote(p.op)}`], mcp: [{ tool: 'daedala_describe', arguments: { op: p.op } }] } });
  }
  return entries;
}

// ------------------------------------------------------------------ search
const words = t => String(t ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function edit1(a, b) {   // at most one letter added, dropped or changed
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
  return d + (a.length - i) + (b.length - j) <= 1;
}
const subseq = (q, s) => { let i = 0; for (const c of s) if (c === q[i]) i++; return i === q.length; };

export function scoreEntry(e, query) {
  const toks = words(query);
  if (!toks.length) return 1;
  const name = e.name.toLowerCase(), nameWords = words(e.name), text = words(`${e.category} ${e.kind} ${e.summary} ${e.source}`);
  let total = 0;
  for (const t of toks) {
    let s = 0;
    if (name === t) s = 100;
    else if (name.startsWith(t) || nameWords.some(w => w.startsWith(t))) s = 60;
    else if (name.includes(t)) s = 40;
    else if (text.includes(t)) s = 18;
    else if (text.some(w => w.startsWith(t))) s = 12;
    else if (t.length >= 4 && [...nameWords, ...text].some(w => w.length >= 4 && edit1(t, w))) s = 7;
    else if (t.length >= 3 && subseq(t, name.replace(/[^a-z0-9]/g, ''))) s = 5;
    if (!s) return 0;
    total += s;
  }
  return total;
}
// category: one, or several joined by commas (--category simulate,city), or an array
export function searchCatalog(entries, query = '', { kind, category } = {}) {
  const cats = (Array.isArray(category) ? category : String(category ?? '').split(',')).map(c => c.trim()).filter(Boolean);
  return entries.filter(e => (!kind || e.kind === kind) && (!cats.length || cats.includes(e.category)))
    .map(e => ({ e, s: scoreEntry(e, query) })).filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.e.kind.localeCompare(b.e.kind) || a.e.name.localeCompare(b.e.name)).map(x => x.e);
}
