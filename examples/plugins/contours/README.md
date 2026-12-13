# contours

A [Daedala](https://github.com/metavert-io/daedala) plugin: terraces for height fields and points (the op `terrace`), and
contour lines for pages (the TSL node `contour`). Made with `daedala plugin new`: change the op and the node into your own.

## Use it

- **In a project's `plugins/` folder**: copy this folder there. Daedala loads it for the project's scenes (it is the
  project's own code, like its scenes).
- **From GitHub**: push this folder as a repository, then in a project `daedala plugin add github:<you>/<repo>`: Daedala
  shows what it contributes, and `--trust` pins it (commit and file hashes in daedala.plugins.json).
- **From npm**: publish it as `daedala-plugin-contours`; `npm install` it, then `daedala plugin add daedala-plugin-contours`.

In a scene:

```ts
const steps = g.terrace('steps', ground, { step: 0.5, sharpness: 0.2 });   // or g.op('contours:terrace', 'steps', ground, {...})
const paddies = g.preset('paddies', 'paddies', ground);                  // the plugin's preset
```

In a page (Vite with `daedala/vite`'s plugin):

```js
import { contourLines } from 'daedala:contours/nodes/contour';
```

## Check it

```sh
npx daedala plugin test        # the asserts in checks/ (in this folder, or: daedala plugin test contours in a project)
node --test "test/*.test.js"   # the node's unit test
npx daedala describe terrace     # the op as agents see it
```

## Rules

- Bump an op's `version` when its output for the same settings changes, and the plugin's `version` when you release.
  Daedala's cache keys hold both and a hash of the plugin's code, so a change re-cooks only this plugin's nodes.
- Ops return a new Geometry; never change an input. Fail with `ctx.fail(code, message, { hint })`.
- Import `daedala` and `three` freely: they are always the copies of the project using the plugin.
- Page modules (`solvers`, `nodes`) must be browser-safe: no `node:` imports.
