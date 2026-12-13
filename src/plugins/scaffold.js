// `daedala plugin new <name>`: a plugin with an example op (terraces), an example TSL node (contour lines), a check scene for
// the op, a unit test for the node, and docs. examples/plugins/contours is this with op 'terrace' and node 'contour'.
export function scaffoldFiles(name, { op = name.replace(/-/g, '_'), node = 'contour', daedala = '>=0.1.0-0' } = {}) {
  const fn = 'contourLines';
  return {
    'package.json': JSON.stringify({
      name: `daedala-plugin-${name}`, version: '0.1.0', description: `${name}: a Daedala plugin`, type: 'module', license: 'MIT',
      exports: { '.': './index.js', [`./nodes/${node}`]: `./nodes/${node}.js` },
      daedala: { plugin: true },
      peerDependencies: { daedala: daedala },
      scripts: { test: 'daedala plugin test && node --test "test/*.test.js"' },
    }, null, 2) + '\n',

    'index.js': `// The ${name} plugin: what it adds to Daedala. Its default export is the plugin; Daedala finds it in a project's plugins/
// folder, as an npm dependency, or from a GitHub repository added with \`daedala plugin add\`.
import { definePlugin } from 'daedala';
import ${op} from './ops/${op}.js';

export default definePlugin({
  name: '${name}',
  version: '0.1.0',                       // bump it when an op's output changes: it is in the cache key of every node it cooks
  description: 'Terraces for height fields and points, and contour lines for pages',
  requires: { daedala: '${daedala}' },
  ops: [${op}],
  nodes: { ${node}: './nodes/${node}.js' },   // pages import it as 'daedala:${name}/nodes/${node}'
  presets: { paddies: { op: '${op}', settings: { step: 0.25, sharpness: 0.08 }, summary: 'Rice paddies: low, flat steps with steep edges' } },
  checks: ['./checks'],                   // \`daedala plugin test ${name}\` runs the asserts in these scenes
});
`,

    [`ops/${op}.js`]: `// ${op}: heights stepped into terraces. An op is a plain object: name, version, category, summary, inputs, settings (each
// with a type, a default and a doc), an example, and cook(ctx, inputs, settings), which returns a new Geometry (never
// change an input: clone it). \`daedala describe ${op}\` shows what is written here.
export default {
  name: '${op}', version: 1, category: 'fields',
  summary: "Step heights into terraces: a height field's layer and the points' y. Each step is flat, then rises over the last share of its height (sharpness): rice paddies, mesas, a contour model.",
  inputs: { min: 1, max: 1, doc: 'A height field, a mesh or points.' },
  settings: {
    step: { type: 'number', default: 0.5, min: 1e-6, doc: 'Height of one terrace (m).' },
    sharpness: { type: 'number', default: 0.2, min: 0, max: 1, doc: 'Share of each step spent rising: 0 is a sheer wall, 1 leaves the slope as it was.' },
    offset: { type: 'number', default: 0, doc: 'A height where a terrace begins.' },
    layer: { type: 'string', default: 'height', doc: "The height fields' layer to step." },
  },
  reads: ['P', 'fields: <layer>'], writes: ['P', 'fields: <layer>', 'detail.${op} (levels, flat: the share of samples on a flat)'],
  example: "g.${op}('steps', ground, { step: 0.5, sharpness: 0.2 })",
  pitfalls: ['A height field coarser than a step cannot show its edges: give it a dx of a fifth of the step or less.'],
  cook(ctx, [src], s) {
    const g = src.clone(), levels = new Set();
    let flat = 0, n = 0;
    const terrace = h => {
      const t = (h - s.offset) / s.step, k = Math.floor(t), f = t - k, rise = 1 - s.sharpness;
      levels.add(k); n++;
      if (f < rise || s.sharpness === 0) { flat++; return s.offset + k * s.step; }
      return s.offset + (k + (f - rise) / s.sharpness) * s.step;
    };
    for (const field of g.fields.values()) {
      if (field.kind !== 'height' || !field.layers.has(s.layer)) continue;
      const d = field.layer(s.layer);
      for (let i = 0; i < d.length; i++) d[i] = terrace(d[i]);
    }
    if (g.pointCount) { const P = g.P; for (let i = 1; i < P.length; i += 3) P[i] = terrace(P[i]); }
    if (!n) ctx.fail('nothing_to_step', \`${op} found no points and no height field with a '\${s.layer}' layer.\`, { hint: 'Give it a mesh, points or a height field.' });
    g.detail.${op} = { levels: levels.size, flat: +(flat / n).toFixed(4) };
    return g;
  },
};
`,

    [`nodes/${node}.js`]: `// Contour lines for a page's material (three.js TSL; browser-safe). Lines of even width on screen at every \`spacing\` of
// height, antialiased by the height's own screen derivative: mix them into a colour, or use them as an emissive mask.
//   import { ${fn} } from 'daedala:${name}/nodes/${node}';
//   material.colorNode = mix(baseColor, vec3(0.1), ${fn}({ height: positionWorld.y, spacing: float(0.5) }));
import { abs, float, fract, fwidth, smoothstep } from 'three/tsl';

export function ${fn}({ height, spacing = float(0.5), width = float(1.2) }) {
  const h = height.div(spacing);
  const d = abs(fract(h.add(0.5)).sub(0.5));          // distance to the nearest line, in steps
  const w = fwidth(h).mul(width).max(1e-6);            // a line's half width, in steps
  return float(1).sub(smoothstep(w.mul(0.5), w, d));   // 1 on a line, 0 between
}

// The same mask on the CPU (for checks, and for pages that draw lines another way).
export function contourMask(height, spacing, pixel, width = 1.2) {
  const h = height / spacing, d = Math.abs(((h + 0.5) % 1 + 1) % 1 - 0.5), w = Math.max((pixel / spacing) * width, 1e-6);
  const t = Math.min(Math.max((d - w / 2) / (w / 2), 0), 1);
  return 1 - t * t * (3 - 2 * t);
}
`,

    [`checks/${op}.ts`]: `// Checks for ${op}, against what a terrace must be: a ramp of heights from -2.5 to 2.5 m stepped by 0.5 m has ten levels,
// 80 % of it lies on flats when a fifth of each step rises, it is never raised, and it keeps its extent.
//   daedala plugin test ${name}     (or: daedala test checks)
import { graph } from 'daedala';

export default graph('${op}-checks', g => {
  const ramp = g.heightfield('ramp', { size: [20, 4], dx: 0.05, layers: { height: '0.25 * x' } });
  const steps = g.${op}('steps', ramp, { step: 0.5, sharpness: 0.2 });
  g.assert('ten_levels', steps, { expect: 'detail.${op}.levels == 10', values: ['detail.${op}.levels'] });
  g.assert('flat_share', steps, { expect: 'approx(detail.${op}.flat, 0.8, 0.01)', values: ['detail.${op}.flat'] });
  g.assert('never_raised', steps, { expect: ['fields.terrain.layers.height.max <= 2.5', 'fields.terrain.layers.height.min >= -2.5'], values: ['fields.terrain.layers.height.max'] });
  const sheer = g.${op}('sheer', ramp, { step: 0.5, sharpness: 0 });
  g.assert('sheer_is_all_flat', sheer, { expect: 'detail.${op}.flat == 1' });
  const box = g.${op}('box_steps', g.box('box', { size: [1, 3, 1], divisions: 12 }), { step: 1, sharpness: 0 });
  g.assert('points_too', box, { expect: 'detail.${op}.levels == 4', values: ['bbox.size.y'] });
  const paddies = g.preset('paddies', 'paddies', ramp);
  g.assert('preset_steps', paddies, { expect: 'detail.${op}.levels == 20' });
});
`,

    [`test/${node}.test.js`]: `// The contour node builds a TSL node, and its CPU twin draws a line at every spacing and none between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { float } from 'three/tsl';
import { ${fn}, contourMask } from '../nodes/${node}.js';

test('${fn} makes a node', () => {
  const n = ${fn}({ height: float(1.25), spacing: float(0.5) });
  assert.ok(n && n.isNode, 'a TSL node');
});

test('contourMask: lines at each spacing, clear between', () => {
  for (const h of [0, 0.5, 1, -1.5]) assert.equal(contourMask(h, 0.5, 0.01), 1, \`a line at \${h}\`);
  for (const h of [0.25, 0.75, -1.25]) assert.equal(contourMask(h, 0.5, 0.01), 0, \`clear at \${h}\`);
});
`,

    'README.md': `# ${name}

A [Daedala](https://github.com/metavert-io/daedala) plugin: terraces for height fields and points (the op \`${op}\`), and
contour lines for pages (the TSL node \`${node}\`). Made with \`daedala plugin new\`: change the op and the node into your own.

## Use it

- **In a project's \`plugins/\` folder**: copy this folder there. Daedala loads it for the project's scenes (it is the
  project's own code, like its scenes).
- **From GitHub**: push this folder as a repository, then in a project \`daedala plugin add github:<you>/<repo>\`: Daedala
  shows what it contributes, and \`--trust\` pins it (commit and file hashes in daedala.plugins.json).
- **From npm**: publish it as \`daedala-plugin-${name}\`; \`npm install\` it, then \`daedala plugin add daedala-plugin-${name}\`.

In a scene:

\`\`\`ts
const steps = g.${op}('steps', ground, { step: 0.5, sharpness: 0.2 });   // or g.op('${name}:${op}', 'steps', ground, {...})
const paddies = g.preset('paddies', 'paddies', ground);                  // the plugin's preset
\`\`\`

In a page (Vite with \`daedala/vite\`'s plugin):

\`\`\`js
import { ${fn} } from 'daedala:${name}/nodes/${node}';
\`\`\`

## Check it

\`\`\`sh
npx daedala plugin test        # the asserts in checks/ (in this folder, or: daedala plugin test ${name} in a project)
node --test "test/*.test.js"   # the node's unit test
npx daedala describe ${op}     # the op as agents see it
\`\`\`

## Rules

- Bump an op's \`version\` when its output for the same settings changes, and the plugin's \`version\` when you release.
  Daedala's cache keys hold both and a hash of the plugin's code, so a change re-cooks only this plugin's nodes.
- Ops return a new Geometry; never change an input. Fail with \`ctx.fail(code, message, { hint })\`.
- Import \`daedala\` and \`three\` freely: they are always the copies of the project using the plugin.
- Page modules (\`solvers\`, \`nodes\`) must be browser-safe: no \`node:\` imports.
`,

    '.gitignore': 'node_modules/\n.daedala/\nout/\n',
  };
}
