# Daedala: projects, plugins, trust and agents

What is in here: plugins (making and adding them), projects (what was cooked, by whom, what it made), trust, the console,
params, and agents over MCP. Read SKILL.md first.

## Plugins

Ops, solvers, nodes, commands and presets also come from plugins: a project's `plugins/` folder, npm or GitHub.
`daedala find` and `daedala describe` show each op's source (`[contours@0.1.0]`); use them the same way. A namespaced op is
called with `g.op('contours:terrace', 'steps', ground, { ... })`; a preset with `g.preset('node', 'paddies', inputs?, overrides?)`.

- **Make one:** `daedala plugin new <name>` (in a project: `plugins/<name>`, loaded with its scenes; the project stays trusted).
  It shows the project with the new plugin and asks first; when the user asked for the plugin, say so and add `--yes`.
  Ops are the same objects as `src/ops/*.js`; put checks in `checks/` and run `daedala plugin test <name>`. Bump an op's
  `version` when its output changes; the cache keys hold the plugin's version and code hash, so only its nodes re-cook.
- **Add one from elsewhere** only when the user asked for that plugin: `daedala plugin add <github-url|npm-name|path>` first,
  which pins and hashes it and shows what it contributes without trusting it; show the user that review. `--trust` (or
  `--yes`) only on the user's word: a plugin runs with full access to their files.
- A project that is refused (`project_untrusted`, `project_changed`): nothing of it runs until it is trusted on this machine.
  A project you did not make (found by discovery, cloned) is the user's to trust: show them what `daedala project trust <dir>`
  lists and let them run it. If the change it names is one you just made at the user's request (a bake, a page command, a
  plugin folder), say so and run `daedala project trust <dir> --yes`. Never through MCP (it refuses), never to get past a
  refusal you did not cause.
- A plugin that is refused (`plugin_untrusted`, `plugin_changed`, `plugin_missing`) is never worked around: report it, with
  `daedala plugin show <name>` (which files changed); `daedala plugin trust <name>` (which shows them and asks, or takes
  `--yes`) and `plugin install --trust` are the user's decisions too.
- Pages import a plugin's modules as `daedala:<plugin>/nodes/<name>` (and `/solvers/`), with `plugins: [daedala()]` from
  `daedala/vite` in the Vite config.

## Projects: what was cooked, by whom, and what it made

A project has a `daedala.json` (scenes, bakes and their outputs, params file, page); `daedala init --manifest .` writes one.
Like `daedala init`, it first shows what the project will run (for `--manifest`, the commands it takes from package.json's
scripts) and writes nothing without a yes: show the user that review, and add `--yes` only on their word.
`daedala project add` only registers a project; `daedala project trust` is what trusts it.
Use these instead of guessing what happened:

- `daedala project show --json`: scenes, bakes and the files they wrote, outputs, params, the last cook, bake and failure.
- `daedala log --since 1h --json`: every cook, node (ms, size, memory, cached or not), assert, bake and output, with its source
  (cli, mcp, script, console) and agent. `--type cook` for just the cooks; failures carry the typed error and its hint.
- `daedala bake [name]`: run a bake from the manifest so everything it cooks is logged as one run.
- `daedala history <graph> --json`: the graph's nodes and settings at each cook, and why keys changed (settings, inputs,
  version, engine). `daedala outputs <file> --json`: the nodes and keys that made a file; `--verify` re-hashes.
- `daedala cache --json` for sizes; `daedala cache --prune --stale --unused` drops what an older Daedala made and what edits
  superseded (nothing used in the last 30 minutes goes). The disk is shared: prune after big changes.
- `daedala profile --json`: where a project's cook time and memory go, by node and op (`DAEDALA_PROFILE=1` for peaks).
- In bake scripts, after writing a file: `recordOutput(file, { graph: G, nodes: ['towers', 'flood'] })` (or node references,
  a graph for its outputs, keys).
- A person may be watching in the console (`daedala console`): it shows the same log, graphs, checks and params, and its
  own runs are logged with source `console`. Never run `daedala console url` or `daedala console pair` for the user: their
  links and codes sign a browser in (with `--json` they are masked); tell them to run it in their own terminal.
- A project's page: `"page": { "build": "npx vite build web", "dist": "web/dist", "entry": "index.html" }` (relative asset
  paths: Vite's `base: './'`). `daedala build-page` builds it (baking first when its outputs are all missing); `daedala
  view` prints where the console serves it (`/view/<project>/`, on the console's page address) and whether the build is
  up to date. Give the person that link; do not open or sign in to it for them.
- A project's picture is its manifest's `"thumbnail": { "src": "thumbnail.jpg", "alt": "..." }` (JPEG, PNG or WebP inside
  the project, 1280 x 720). `project show` warns when it is missing; never invent one, ask, or take it from the running page
  with `daedala project thumbnail --from-page` when asked to.
- `daedala catalog <words>` (MCP: `daedala_run` with action `catalog`) finds what Daedala can do across ops, page solvers
  and nodes, commands, plugins and presets, with how to use each. `daedala guide` is the full walkthrough
  (docs/guide.md): read it once when you start on Daedala.
- Values a person may want to turn go in params: `const wind = g.param('wind', { type: 'number', default: 4, min: 0, max: 30,
  doc: 'm/s' })`; then `daedala cook scene.ts --set wind=8` or `daedala params set wind=8`. Feed the value into settings
  (or a code op's `params`), never only into a closure, so it is in the cache key.

## Agents with MCP

`daedala mcp` serves three tools over stdio: `daedala_find`, `daedala_describe`, `daedala_run` (graph | cook | inspect |
render | test on a scene; plugin | project | bake | log | cache | history | outputs | params with `args`, the rest of the command
line, e.g. `{ action: 'log', args: ['--since', '1h'] }`; `set: { wind: 8 }` for params). Render results include the PNG. The
server works inside its root (`daedala mcp --root <dir>`, else the project it starts in): paths outside it are refused (also
through links: a project's `.daedala`, params file or a plugin path that leads out of the root gives `outside_root`), and
trusting, `plugin add` and `install`, `project add` (which only registers), `init` and `console` are not available
through it.

The typed tools take named, typed arguments, each checked before anything runs against the limits the command line holds to
(a render's size, frames and nodes within RENDER_LIMITS: at most 8192 x 8192, 16 frames, 8 nodes, 2^26 pixels drawn in all;
the field of view 5 to 150 degrees; node names as the graph takes them): `daedala_catalog { words, kind, category, project }`,
`daedala_inspect { scene, node, by, set, force }`, `daedala_render { scene, node, view, cam, fov, clip, frame, frames,
wireframe, normals, axes, auditHit, color, checker, size, out, set, force }`, `daedala_test { scene, set, force }`. A value
of the wrong type, out of range or too long is refused with `usage`; a render past its pixels with `over_limit`.
