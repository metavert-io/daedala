// The catalog's entries (`daedala catalog --json`) and the same fuzzy search as the command line's (src/cli/catalog.js).
import type { IconName } from '../icons/icons';
import { CATEGORY_ORDER, categoryRank } from './palette';
export type Usage = { cli?: string[]; scene?: string; page?: string; mcp?: { tool: string; arguments: Record<string, unknown> }[]; note?: string };
export type Setting = { type: string; values?: unknown[]; default?: unknown; required?: boolean; min?: number; max?: number; doc?: string };
export type Entry = {
  kind: 'op' | 'solver' | 'node' | 'module' | 'command' | 'plugin' | 'preset'; name: string; category: string; summary: string; source: string;
  details: { version?: number | string; inputs?: { min: number; max: number | 'any'; doc?: string }; settings?: Record<string, Setting>; reads?: string[]; writes?: string[]; pitfalls?: string[]; import?: string; exports?: string[]; doc?: string; usage?: string; op?: string; status?: string; [k: string]: unknown };
  usage: Usage;
};

const words = (t: unknown) => String(t ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function edit1(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
  return d + (a.length - i) + (b.length - j) <= 1;
}
const subseq = (q: string, s: string) => { let i = 0; for (const c of s) if (c === q[i]) i++; return i === q.length; };

export function scoreEntry(e: Entry, query: string) {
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
// category: one, or several (an array, or names joined by commas as the command line's --category takes them)
export function searchCatalog(entries: Entry[], query = '', { kind, category }: { kind?: string | null; category?: string | string[] | null } = {}) {
  const cats = categoryList(category);
  return entries.filter(e => (!kind || e.kind === kind) && (!cats.length || cats.includes(e.category)))
    .map(e => ({ e, s: scoreEntry(e, query) })).filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.e.kind.localeCompare(b.e.kind) || a.e.name.localeCompare(b.e.name)).map(x => x.e);
}
export const categoryList = (c: string | string[] | null | undefined) => (Array.isArray(c) ? c : String(c ?? '').split(',')).map(x => x.trim()).filter(Boolean);
export const mcpText = (m: { tool: string; arguments: Record<string, unknown> }) => JSON.stringify({ name: m.tool, arguments: m.arguments });

// ------------------------------------------------------------------ kinds and families
// Kind is shown by shape (an icon and its name), category by colour (lib/palette.ts): never two colour systems.
export const KINDS: { kind: Entry['kind']; label: string; icon: IconName }[] = [
  { kind: 'op', label: 'Ops', icon: 'workflow' }, { kind: 'solver', label: 'Solvers', icon: 'activity' }, { kind: 'node', label: 'Nodes', icon: 'box' },
  { kind: 'module', label: 'Page modules', icon: 'layout-grid' }, { kind: 'command', label: 'Commands', icon: 'terminal' },
  { kind: 'plugin', label: 'Plugins', icon: 'puzzle' }, { kind: 'preset', label: 'Presets', icon: 'sliders-horizontal' },
];
export const kindIcon = (k: string): IconName => KINDS.find(x => x.kind === k)?.icon ?? 'circle-dashed';

// The category whose colour an entry wears: its own, except a preset, whose category is the op it sets up (it wears
// that op's category).
export function colourCategory(e: Entry, opCategory: Map<string, string>) {
  return e.kind === 'preset' ? opCategory.get(e.category) ?? e.category : e.category;
}
export const opCategories = (entries: Entry[]) => new Map(entries.filter(e => e.kind === 'op').map(e => [e.name, e.category]));

// The list without search words: one section per category, in the palette's pipeline order (a preset's section sits
// after its op's category), each section's entries in the order given.
export function groupByCategory(entries: Entry[], opCategory = opCategories(entries)) {
  const by = new Map<string, Entry[]>();
  for (const e of entries) by.set(e.category, [...(by.get(e.category) ?? []), e]);
  const known = (c: string) => (CATEGORY_ORDER as readonly string[]).includes(c);
  return [...by.entries()].map(([category, list]) => { const colour = colourCategory(list[0], opCategory); return { category, colour, entries: list, rank: categoryRank(colour) + (known(category) ? 0 : 0.25) }; })
    .sort((a, b) => a.rank - b.rank || a.category.localeCompare(b.category));
}
