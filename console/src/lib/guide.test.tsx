import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { inline, parse, slug } from './markdown';
import { colourCategory, groupByCategory, kindIcon, opCategories, scoreEntry, searchCatalog, type Entry } from './catalog';

describe('the guide\'s markdown', () => {
  it('headings, lists, tables and code, with no HTML getting through', () => {
    const b = parse('# Title\n\n## 8. The console\n\nSome `code` and **bold**.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```sh\ndaedala console\n```\n\n<script>alert(1)</script>\n');
    expect(b.map(x => x.t)).toEqual(['h', 'h', 'p', 'ul', 'table', 'code', 'p']);
    expect(b[1]).toMatchObject({ level: 2, id: '8-the-console' });
    expect(slug('9. Agents: MCP and the skill')).toBe('9-agents-mcp-and-the-skill');
    const { container } = render(<p>{inline((b[6] as { text: string }).text)}</p>);
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>');
  });
});

describe('the catalog\'s search', () => {
  const E = (name: string, summary: string, kind: Entry['kind'] = 'op', category = 'simulate'): Entry => ({ kind, name, category, summary, source: 'core', details: {}, usage: {} });
  const all = [E('shallow', 'Water flowing over a height field'), E('erode', 'Rain carves channels', 'op', 'fields'), E('solvers/swe', 'Shallow water on the GPU', 'solver'), E('cook', 'cook the outputs', 'command', 'command line')];
  it('names first, then descriptions; every word must match; a typo is forgiven', () => {
    expect(searchCatalog(all, 'shallow').map(e => e.name)).toEqual(['shallow', 'solvers/swe']);
    expect(searchCatalog(all, 'water').map(e => e.name)).toEqual(['shallow', 'solvers/swe']);
    expect(searchCatalog(all, 'rain channels').map(e => e.name)).toEqual(['erode']);
    expect(searchCatalog(all, 'shalow').map(e => e.name)).toContain('shallow');
    expect(searchCatalog(all, 'water', { kind: 'solver' }).map(e => e.name)).toEqual(['solvers/swe']);
    expect(scoreEntry(all[0], 'nothing like it')).toBe(0);
  });
  it('one category, or several, as the command line\'s --category takes them', () => {
    expect(searchCatalog(all, '', { category: 'fields' }).map(e => e.name)).toEqual(['erode']);
    expect(searchCatalog(all, '', { category: 'fields,command line' }).map(e => e.name).sort()).toEqual(['cook', 'erode']);
    expect(searchCatalog(all, '', { category: ['fields', 'command line'] }).length).toBe(2);
    expect(searchCatalog(all, '', { category: [] }).length).toBe(all.length);
  });
  it('without search words, sections by category in pipeline order; a preset wears its op\'s colour', () => {
    const more = [...all, E('city_block', 'Blocks', 'op', 'city'), E('core', 'Daedala\'s own ops', 'plugin', 'core'), E('rainy', 'Settings for erode', 'preset', 'erode'), E('stone', 'Stones', 'op', 'source')];
    const g = groupByCategory(more);
    expect(g.map(x => x.category)).toEqual(['source', 'fields', 'erode', 'simulate', 'city', 'core', 'command line']);
    expect(g.find(x => x.category === 'erode')!.colour).toBe('fields');
    expect(colourCategory(more[6], opCategories(more))).toBe('fields');
    expect(kindIcon('solver')).toBe('activity'); expect(kindIcon('nonsense')).toBe('circle-dashed');
  });
});
