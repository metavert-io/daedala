// The console's one palette for what things are: each category of Daedala's catalog has one colour, the same wherever
// it shows (the graph viewer's nodes, lanes and timeline; the catalog's rows, section heads, chips and entries). An op
// takes its category's colour; solvers are 'simulation', the nodes pages import 'page drawing', page modules 'page
// tools', commands 'command line' and plugins 'plugin'.
//
// The colours are quiet on the dark ground and never violet (OKLCH hue 270..330). Each is at least 4.5:1 on the ground
// and on a panel, so it may also colour a small label. CATEGORY_ORDER reads like the pipeline (sources and making,
// then modifying, placing, growing, fields and simulation, the city, the page, export, check and code, the command line
// last); neighbours in it stay apart for full colour vision and under protanopia and deuteranopia, and every pair
// stays apart for full colour vision (palette.test.ts measures both). Colour is never the only sign: the category's
// name is always written beside it.
export const CATEGORY_ORDER = [
  'source', 'make', 'build', 'modify', 'place', 'grow', 'fields', 'simulate', 'simulation', 'city',
  'page drawing', 'page tools', 'export', 'check', 'code', 'plugin', 'command line',
] as const;
export type CategoryKey = (typeof CATEGORY_ORDER)[number] | 'other';

export const CATEGORY_COLORS: Record<CategoryKey, string> = {
  source: '#6995d0', make: '#74d5ba', build: '#e18e70', modify: '#e7d47d', place: '#8aa75b', grow: '#aae8a6', fields: '#dca95f',
  simulate: '#6acfe8', simulation: '#2f9bb2', city: '#fab3bc', 'page drawing': '#bd7a9b', 'page tools': '#f4bb8c',
  export: '#a78954', check: '#cfdcc9', code: '#86a7bf', plugin: '#92e4e7', 'command line': '#9f9a8d', other: '#b0b2aa',
};
// the categories an op can have (src/ops: each op's category)
export const OP_CATEGORIES = ['source', 'make', 'build', 'modify', 'place', 'grow', 'fields', 'simulate', 'city', 'code', 'export', 'check'] as const;

// A category as the catalog or an op names it, to its key in the palette: the core and a plugin's own entries and
// commands are 'plugin'; anything unknown is 'other'.
export function categoryKey(category: string | null | undefined): CategoryKey {
  if (!category) return 'other';
  if ((CATEGORY_ORDER as readonly string[]).includes(category)) return category as CategoryKey;
  if (category === 'core' || category === 'plugin command' || category.startsWith('plugin')) return 'plugin';
  return 'other';
}
export const categoryColor = (category: string | null | undefined) => CATEGORY_COLORS[categoryKey(category)];
// where a category sorts: its place in CATEGORY_ORDER; one the palette does not know sorts just before the command line
export function categoryRank(category: string | null | undefined) {
  const k = categoryKey(category), i = (CATEGORY_ORDER as readonly string[]).indexOf(k);
  return i >= 0 ? i : CATEGORY_ORDER.indexOf('command line') - 0.5;
}
