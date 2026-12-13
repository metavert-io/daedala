import { describe, expect, it } from 'vitest';
import { adjacency, collapse, costScale, groupsOf, heat, kindColor, layoutOf, lineage, prefixOf, searchNodes, whyPath, type GNode, type NodeState } from './model';

const n = (name: string, inputs: string[] = [], op = 'grid'): GNode => ({ name, op, version: 1, inputs, settings: {}, key: name.padEnd(16, '0') });
// ground -> hills -> a_hill ; rock + spots -> rocks -> check
const G = [n('ground'), n('hills', ['ground'], 'fieldnoise'), n('a_hill', ['hills'], 'assert'), n('area'), n('spots', ['area'], 'scatter'), n('rock', [], 'sphere'), n('rocks', ['rock', 'spots'], 'copytopoints'), n('check', ['rocks'], 'assert')];
const st = (why: NodeState['why'] = []): NodeState => ({ state: 'cached', key: '', bytes: null, ms: null, points: null, prims: null, made: null, lastUsed: null, last: null, why });

describe('lineage', () => {
  it('upstream and downstream, all the way', () => {
    const l = lineage(adjacency(G), 'rocks');
    expect([...l.up].sort()).toEqual(['area', 'rock', 'spots']);
    expect([...l.down]).toEqual(['check']);
    expect(lineage(adjacency(G), 'ground').down).toEqual(new Set(['hills', 'a_hill']));
  });
});

describe('why it cooked again', () => {
  it('lights the path back to the setting that changed', () => {
    const h = 'v2';
    const states: Record<string, NodeState> = Object.fromEntries(G.map(x => [x.name, st()]));
    states.rock = st([{ node: 'rock', was: 'a', now: 'b', why: 'settings', settings: ['radius'], ts: '', source: 'console', run: 'r', hash: h }]);
    states.rocks = st([{ node: 'rocks', was: 'a', now: 'b', why: 'inputs', ts: '', source: 'console', run: 'r', hash: h }]);
    states.check = st([{ node: 'check', was: 'a', now: 'b', why: 'inputs', ts: '', source: 'console', run: 'r', hash: h }]);
    const w = whyPath(adjacency(G), states, 'check')!;
    expect(w.roots.map(r => [r.node, r.why, r.settings])).toEqual([['rock', 'settings', ['radius']]]);
    expect([...w.path].sort()).toEqual(['check', 'rock', 'rocks']);
    expect(w.path.has('spots')).toBe(false);
    expect(whyPath(adjacency(G), states, 'ground')).toBeNull();
  });
});

describe('groups', () => {
  it('a shared name prefix of three or more nodes is a group; collapsed, it is one box with the edges in and out', () => {
    expect(prefixOf('stack_ground0')).toBe('stack'); expect(prefixOf('road12')).toBe('road'); expect(prefixOf('plain')).toBeNull();
    const nodes = [n('stack_a'), n('stack_b', ['stack_a']), n('stack_c', ['stack_b']), n('out', ['stack_c']), n('other')];
    const groups = groupsOf(nodes);
    expect([...groups.keys()]).toEqual(['stack']);
    const v = collapse(nodes, groups, new Set(['stack']));
    expect(v.map(x => x.id).sort()).toEqual(['group:stack', 'other', 'out']);
    expect(v.find(x => x.id === 'out')!.inputs).toEqual(['group:stack']);
    expect(v.find(x => x.id === 'group:stack')!.members).toHaveLength(3);
  });
  it('lays out hundreds of nodes, in lanes too, quickly', () => {
    const big: GNode[] = [];
    for (const part of ['road', 'house', 'tree', 'lamp', 'wall', 'well']) for (let i = 0; i < 60; i++) big.push(n(`${part}_${i}`, i ? [`${part}_${i - 1}`] : [], i % 3 ? 'transform' : 'grid'));
    const t0 = performance.now();
    const L = layoutOf(collapse(big, new Map(), new Set()));
    const ms = performance.now() - t0;
    expect(L.pos.size).toBe(360); expect(ms).toBeLessThan(4000);
    const lanes = layoutOf(collapse(big, new Map(), new Set()), { lanes: true, laneOf: v => (v.name.endsWith('0') ? 'make' : 'modify') });
    expect(lanes.lanes!.map(l => l.kind)).toEqual(['make', 'modify']);
  });
});

describe('cost, colours and search', () => {
  it('a log scale between the smallest and largest cost', () => {
    const s = costScale([1, 10, 100, null]);
    expect(s(1)).toBeCloseTo(0.04, 2); expect(s(10)).toBeCloseTo(0.5, 2); expect(s(100)).toBe(1); expect(s(null)).toBe(0);
    expect(heat(0)).toBe('rgb(31,39,37)'); expect(heat(1)).toBe('rgb(150,80,70)');
  });
  it('one colour per kind of op, never violet, a fallback for the rest', () => {
    expect(kindColor('simulate')).not.toBe(kindColor('fields')); expect(kindColor('nonsense')).toBe(kindColor('other'));
  });
  it('finds nodes by name first, then by op', () => {
    expect(searchNodes(G, 'rock').map(x => x.name)).toEqual(['rock', 'rocks']);
    expect(searchNodes(G, 'scatter').map(x => x.name)).toEqual(['spots']);
    expect(searchNodes(G, '')).toEqual([]);
  });
});
