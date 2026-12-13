// The console's palette, measured rather than eyeballed. The colour maths is the dataviz skill's validator's
// (validate_palette.js): OKLab distances x100, colour-vision deficiency simulated with Machado, Oliveira and
// Fernandes (2009) at full severity, WCAG contrast. That every category the engine's catalog has today maps to a colour
// is checked against the real catalog in test/unit/console-round2.test.js.
import { describe, expect, it } from 'vitest';
import { CATEGORY_COLORS, CATEGORY_ORDER, categoryColor, categoryKey, categoryRank, OP_CATEGORIES } from './palette';
import { KIND_COLORS, kindColor } from '../views/graph/model';

const MACHADO = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
} as const;
const lin = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
function oklab([r, g, b]: number[]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
const simulate = (h: string, k: keyof typeof MACHADO) => { const c = lin(h), M = MACHADO[k]; return M.map(row => Math.max(0, Math.min(1, row[0] * c[0] + row[1] * c[1] + row[2] * c[2]))); };
const deltaE = (a: string, b: string, k?: keyof typeof MACHADO) => { const p = oklab(k ? simulate(a, k) : lin(a)), q = oklab(k ? simulate(b, k) : lin(b)); return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
const cvd = (a: string, b: string) => Math.min(deltaE(a, b, 'protan'), deltaE(a, b, 'deutan'));
const lum = (h: string) => { const [r, g, b] = lin(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const lch = (h: string) => { const [L, a, b] = oklab(lin(h)); return { L, C: Math.hypot(a, b), H: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 }; };

const GROUND = '#161c1a', PANEL = '#1f2725';   // --p-bg and --p-surface in styles/app.css
const colours = Object.entries(CATEGORY_COLORS);

describe('the console\'s palette', () => {
  it('every category in the catalog has a colour of its own', () => {
    // the catalog's categories today (`daedala catalog --json`): the ops' own, and one for each other kind
    for (const c of [...OP_CATEGORIES, 'simulation', 'page drawing', 'page tools', 'command line', 'core']) expect(categoryKey(c), c).not.toBe('other');
    for (const k of CATEGORY_ORDER) expect(CATEGORY_COLORS[k], k).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set(Object.values(CATEGORY_COLORS)).size).toBe(colours.length);
    expect(categoryKey('core')).toBe('plugin'); expect(categoryKey('plugin (npm)')).toBe('plugin'); expect(categoryKey('plugin command')).toBe('plugin');
    expect(categoryKey('nonsense')).toBe('other'); expect(categoryKey(undefined)).toBe('other');
  });
  it('the graph and the catalog agree: an op\'s colour is its category\'s', () => {
    for (const c of OP_CATEGORIES) { expect(kindColor(c)).toBe(categoryColor(c)); expect(KIND_COLORS[c]).toBe(CATEGORY_COLORS[c]); }
    expect(kindColor(undefined)).toBe(CATEGORY_COLORS.other);
    expect(categoryRank('source')).toBeLessThan(categoryRank('simulate'));
    expect(categoryRank('simulate')).toBeLessThan(categoryRank('page drawing'));
    expect(categoryRank('nonsense')).toBeLessThan(categoryRank('command line'));
  });
  it('never violet, and every colour clear on the ground and on a panel (4.5:1, so it may colour a small label)', () => {
    for (const [k, h] of colours) {
      const { C, H } = lch(h);
      if (C > 0.02) expect(H > 262 && H < 340, `${k} ${h} hue ${H.toFixed(0)}`).toBe(false);
      expect(contrast(h, GROUND), `${k} on the ground`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(h, PANEL), `${k} on a panel`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('neighbours in the pipeline order are distinct, also under protanopia and deuteranopia', () => {
    // neighbours touch: adjacent sections of the grouped list, adjacent chips. The dataviz targets: 15 for full
    // colour vision, 8 under simulated protanopia and deuteranopia.
    for (let i = 0; i + 1 < CATEGORY_ORDER.length; i++) {
      const a = CATEGORY_ORDER[i], b = CATEGORY_ORDER[i + 1];
      expect(deltaE(CATEGORY_COLORS[a], CATEGORY_COLORS[b]), `${a}/${b}`).toBeGreaterThanOrEqual(15);
      expect(cvd(CATEGORY_COLORS[a], CATEGORY_COLORS[b]), `${a}/${b} (cvd)`).toBeGreaterThanOrEqual(8);
    }
  });
  it('every pair can be told apart side by side (a floor: 18 colours cannot all reach the neighbours\' targets)', () => {
    // Search results mix categories, so any two can sit together. No set of 18 quiet colours keeps every pair at the
    // neighbours' targets; these floors hold instead, and the category's name is always written beside its colour.
    for (let i = 0; i < colours.length; i++) for (let j = i + 1; j < colours.length; j++) {
      const [a, ha] = colours[i], [b, hb] = colours[j];
      expect(deltaE(ha, hb), `${a}/${b}`).toBeGreaterThanOrEqual(7);
      expect(cvd(ha, hb), `${a}/${b} (cvd)`).toBeGreaterThanOrEqual(4);
    }
  });
});
