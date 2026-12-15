# The Daedala guide

Daedala makes 3D scenes and physics simulations from code. This guide walks through it from the first project to agents
that drive it. Every example is a command you can copy, with the output it really prints. An agent can follow the guide
step by step: each section says what to run, what comes back, and what to do next.

The same guide is printed by `daedala guide` (`daedala guide 5` prints section 5 only) and shown in the console at `/guide`.

## 1. What Daedala is

Node-based procedural tools were made for a person at a screen. Daedala is the same
kind of tool without the screen: a scene is a graph written in TypeScript, cooked from the command line, checked by its
own tests and looked at as numbers and pictures.

- **A scene is a graph.** Each node runs one op (a grid, noise, an erosion, a shallow-water simulation) on the outputs of
  the nodes before it.
- **Cached and repeatable.** A node's result is stored under a hash of its op, its settings, its inputs and Daedala's own
  code, so a change cooks again only what depends on it, and the same scene gives the same result every time.
- **Strict and loud.** Settings are typed. A mistake stops with an error that names the node, the op and a hint.
- **Checks live in the scene.** `g.assert` nodes check results against known answers.
- **One solver, two places.** Simulations run on the GPU through WebGPU: headless in Node to bake, live in a page with
  three.js.

Everything is also a command with `--json`, and an MCP server for agents (section 9).

## 2. Install

Daedala needs Node 22.18 or later. Its GPU solvers and `daedala render` need a GPU with WebGPU (Metal on a Mac, Vulkan on
Linux, Direct3D 12 on Windows); everything else runs without one.

```sh
npm install -g github:metavert-io/daedala
daedala doctor               # checks Node, the GPU and WebGPU
```

Or from a checkout of Daedala's repository:

```sh
git clone https://github.com/metavert-io/daedala.git && cd daedala && npm ci
npm link                     # puts `daedala` on your PATH (or run node /path/to/daedala/bin/daedala.js)
```

`daedala doctor` prints:

```text
node v22.23.4 on darwin-arm64
WebGPU: yes (apple apple-m5-pro; Metal driver on macOS Version 27.0.1 (Build 26A434))
```

If it says `WebGPU: NO`, it also says why, what still works without a GPU and what to do on your system; section 10 has
more.

## 3. The first project

```sh
daedala init my-scene && cd my-scene && npm install
```

```text
my-scene  /Users/you/my-scene
  status   not trusted here yet
  runs
    scenes  scenes/**/*.ts
  Trusting it lets its scenes, its plugins and these commands run here with your access to your files.
Make my-scene in /Users/you/my-scene and trust it here? [y/N] y
made /Users/you/my-scene: package.json, daedala.json, scenes/start.ts, README.md, AGENTS.md, .gitignore
next: cd my-scene && npm install && npx daedala test scenes
```

It shows what the project will run before it makes it, and asks. In a script, or from an agent, `--yes` answers; with no
terminal and no `--yes` it makes nothing and says so.

It holds:

- `daedala.json`: the manifest, which says what the project is: its scenes, bakes, outputs, params and page (section 6);
- `scenes/start.ts`: a first scene with two checks;
- `AGENTS.md`: short notes for agents that work in the project.

Run its checks:

```sh
daedala test scenes
```

```text
pass  scenes/start.ts a_hill: fields.terrain.layers.height.max > 0.4   [fields.terrain.layers.height.max = 0.6239]
pass  scenes/start.ts rocks_are_closed: mesh.openEdges == 0; points > 1000   [prims = 2880]
2 passed, 0 failed, 0 known
```

A project can show a picture of itself in the console and in listings. Put one in the project (JPEG, PNG or WebP; 1280 x
720, 16:9, is the size to aim for) and name it in `daedala.json`:

```json
"thumbnail": { "src": "thumbnail.jpg", "alt": "Rolling hills with rocks scattered over them" }
```

`daedala project show` warns when it is missing, too small or has no alt text. With the project's page running,
`daedala project thumbnail --from-page` takes one from the page and sets the field.

## 4. Scenes and graphs

A scene is a module whose default export is `graph(name, g => { ... })`. Each `g.<op>(name, inputs, settings)` call adds
a node and returns a reference to it:

```ts
import { graph } from 'daedala';

export default graph('start', g => {
  const ground = g.heightfield('ground', { size: [20, 20], dx: 0.1, layers: { height: '0.8 * exp(-(x * x + z * z) / 30) - 0.2' } });
  const hills = g.fieldnoise('hills', ground, { amplitude: 0.3, size: 4, seed: 1 });
  const spots = g.scatter('spots', g.grid('area', { size: [16, 16], rows: 20, cols: 20 }), { count: 30, seed: 2 });
  const rocks = g.copytopoints('rocks', [g.sphere('rock', { radius: 0.2, rows: 8, cols: 12 }), spots], { align: 'none' });
  g.assert('a_hill', hills, { expect: 'fields.terrain.layers.height.max > 0.4' });
  g.assert('rocks_are_closed', rocks, { expect: ['mesh.openEdges == 0', 'points > 1000'] });
});
```

Find an op, then read it before you use it. Unknown settings are errors, so read first:

```sh
daedala find erode
daedala describe fieldnoise
```

```text
erode  fields    Erode a height field's ground: rain carves channels and leaves fans and filled basins (hydraulic, the pipe model), ...

fieldnoise (v1, fields): Add fractal noise (fBm of Perlin noise) to a height field's layer: rolling ground, lumps, ripples.

inputs: 1..1
settings:
  field: string = ""
      Which field (default: the only one).
  layer: string = "height"
  amplitude: number = 1
      Peak to peak, roughly: the noise added lies within about plus or minus half of it.
```

`daedala catalog` lists everything Daedala can do (ops, the solvers and nodes pages import, commands, plugins, presets),
with how to use each. `daedala catalog water` searches it, and `daedala catalog shallow` shows one entry in full.

See the graph a scene builds, with each node's cache key:

```sh
daedala graph scenes/start.ts
```

```text
start: 8 nodes, outputs a_hill, rocks_are_closed
  ground               heightfield  <- -  9e8aa65ddbea500b
  hills                fieldnoise   <- ground  9087f4c6dbf4b6f3
  rocks                copytopoints <- rock, spots  29aa33656c4343b4
  ...
```

A module in `scenes/` without a default graph export is a helper the scenes import, not a scene. `daedala test` and the
console leave it alone.

## 5. Cook, render, inspect, test

**Cook** computes the graph's outputs (or the nodes you name). Anything whose key has not changed comes from the cache:

```sh
daedala cook scenes/start.ts
```

```text
  cached ground                     0.4 ms  0 points, 0 prims
  cached hills                      0.2 ms  0 points, 0 prims
  cooked a_hill                       5 ms  0 points, 0 prims
  cached rocks                      0.1 ms  2580 points, 2880 prims
  cooked rocks_are_closed             6 ms  2580 points, 2880 prims
start: 2 cooked, 6 from cache, 35.4 ms
```

`--force` cooks every node again. `--set name=value` gives a param for this run (section 6).

**Inspect** gives one node's numbers: counts, bounds, every attribute's range, mesh defects, fields and frames:

```sh
daedala inspect scenes/start.ts rocks
```

```text
{
  "points": 2580,
  "prims": 2880,
  "verts": 10800,
  "bbox": { "min": [-8.080901, -0.2, -8.077089], "max": [7.887761, 0.2, 7.941286], ... },
  ...
  "mesh": { "polygons": 2880, "openEdges": 0, "nonManifoldEdges": 0, "degenerate": 0 }
}
```

**Render** draws a node to a PNG (`--view persp|top|front|side|sheet`, `--color <attribute>`, `--size 960x640`):

```sh
daedala render scenes/start.ts hills --view persp
```

```text
/Users/you/my-scene/scenes/out/hills-persp.png
```

**Test** runs every `assert` in the scenes or folders given. A known failure, marked with `known: 'date: why'`, is
reported but does not fail the run:

```sh
daedala test scenes
```

Add `--json` to any command for one JSON object on stdout: `{ "ok": true, ... }`, or `{ "ok": false, "error": { "code",
"message", "node", "op", "hint" } }`. The exit status is 0 for success, 1 for a failure and 2 for a bad command line.

## 6. Projects

A folder with a `daedala.json` is a project:

```json
{
  "name": "my-scene",
  "title": "My scene",
  "scenes": ["scenes/**/*.ts"],
  "bakes": [{ "name": "bake", "run": "node bake.mjs", "outputs": ["web/public/data/**"] }],
  "outputs": ["web/public/data/**"],
  "params": "daedala.params.json",
  "page": { "build": "npx vite build web", "dist": "web/dist", "entry": "index.html", "run": "npx vite web", "dev": "http://127.0.0.1:5173/" },
  "thumbnail": { "src": "thumbnail.jpg", "alt": "What the picture shows" },
  "daedala": ">=0.1.0"
}
```

`daedala init --manifest .` writes one for an existing folder, from its package.json: it shows the manifest, the
commands it took from the scripts and the scripts themselves, and asks before it writes and trusts it. The `page` block
says how the project's page is built into static files (`build`, a command run in the project's folder), where they go
(`dist`, a folder inside the project) and which file opens it (`entry`, `index.html` when left out); `run` and `dev` are
its development server. Build pages with relative asset paths (Vite's `base: './'`), so they work under any address.
`daedala build-page` builds one, and the console serves it (section 8). If the project's scenes find Daedala through a
loader of their own, add `"cli"`: the command that runs Daedala's command line there (for example `"node --import
./tools/register.mjs tools/daedala-cli.mjs"`); the console runs the scenes through it. What the project's cooks leave
behind lives in its `.daedala/` folder, and these commands read it:

| command | what it tells you |
|---|---|
| `daedala project show` | the manifest, scenes, bakes and their files, outputs, params, the last cook and bake, warnings |
| `daedala bake [name]` | runs a bake from the manifest; everything it cooks is logged as one run |
| `daedala log --since 1h` | every cook, node, check, bake and output, and who ran it (cli, mcp and the agent, script, console) |
| `daedala cache` | the cache's size by graph and op, and its cap (5 GB by default: after a cook that writes, the least recently used entries go until it fits); `--prune --stale --unused --dry-run` previews a clean-up |
| `daedala history [graph]` | what each graph was at each cook, and why a node cooked again (settings, inputs, version, engine) |
| `daedala outputs [file] --verify` | which nodes made each file a bake wrote, and whether the file is still as written |
| `daedala params` | the params the scenes declare, their values and where each comes from |
| `daedala profile --by ms` | where the cook time (or, with `--by peak`, the memory) goes, by node and by op |
| `daedala build-page` | builds the page (`page.build`), baking first when every declared output is missing; `--if-stale`, `--bake` |
| `daedala view` | the links to the page in the console, and whether its build is up to date |

`daedala project show` prints:

```text
my-scene  /Users/you/my-scene
  daedala >=0.1.0: ok by 0.1.0
  scenes (1): scenes/start.ts
  outputs: 0 files, 0.00 MB
  params: daedala.params.json (none set)
  cache: 6 entries, 0.84 MB; 0 outputs recorded; 1 graphs cooked
  last cook: start ok 2026-12-13T11:34:47.823Z by cli
```

**Params** are values people turn without editing a scene. A scene declares one and uses its value:

```ts
const radius = g.param('rock_radius', { type: 'number', default: 0.2, min: 0.05, max: 0.5, doc: 'How big the rocks are, in metres' });
const rock = g.sphere('rock', { radius, rows: 8, cols: 12 });
```

`daedala params set rock_radius=0.3` writes the params file; the next cook cooks again only what the radius feeds.

**The registry.** Daedala keeps the projects you work on in `~/.daedala/registry.json`. A cook in a project adds it.
`daedala project list` shows them, `project discover --add` finds the ones under `~/Projects` and `~/github`, and
`project remove` forgets one (its files stay). A repository's git worktrees are one project: the main checkout is listed,
and its worktrees appear under it as branches. `daedala project tidy` folds older entries into that shape.

**Trust.** A project's scenes, its own plugins and its manifest's commands run only in a project you trust on this
machine. One you make with `daedala init` is trusted, once you have seen what it runs and said yes. One you add with
`daedala project add <dir>`, find with `project discover`, or clone from someone else is only registered: nothing of it
runs (not even its plugins through `daedala find`) until you trust it.

```sh
daedala project trust ../cloned-thing     # what it runs (its commands, scenes, plugins); then it asks
```

When what a project runs changes (a pull adds a bake, a plugin folder appears), it asks to be trusted again; editing a
scene does not. The console asks the same in a dialog that lists the commands.

Every command that trusts (`project trust`, `init`, `plugin trust`, `plugin new`, and `plugin add` or `install` with
`--trust`) shows what it will trust first, then asks. `--yes` answers for you; with no terminal and no `--yes`, nothing
is written.

A scene file in no project at all (no `daedala.json` or `package.json` above it, not in your registry) runs only when you
say so: `daedala cook ~/Downloads/try.ts --allow-loose`. Through the console or an agent it never runs.

A file belongs to the deepest project holding it: a folder inside your project with its own `daedala.json`, `package.json`
or `daedala.plugins.json` (or registered on its own) is a project of its own, and so is a package under `node_modules`.
Your project's trust does not cover them; trust such a folder on its own if its files are scenes you run. A folder in
your project's `plugins/` is the exception: it is your project's plugin.

A project's `.daedala` folder (its cache, log, snapshots and records), its params file and its plugin lockfile are used
only where they really are inside the project: a project from elsewhere cannot point them at your other files through a
link. A project you trust may keep `.daedala` (or `.daedala/cache`) on another disk through a link you made.

### Editions

A project says which edition of Daedala's defaults its scenes are written against, in `daedala.json`'s `"edition"`, as
Rust's editions and Go's `go` directive do. Upgrading Daedala never changes what an existing project makes: an op setting
whose default changed with an edition takes, when a scene leaves it out, the default of its project's edition, and the
value it resolved to is part of the node's cache key, so results at two editions never share a cache entry. A setting a
scene gives always wins.

- **Edition 1** is Daedala 0.1's defaults, and its `machine` makes what Daedala 0.1 made, output for output. A project
  whose `daedala.json` has no `"edition"`, and a folder that is a project without one (by its `package.json`, say), is
  edition 1. A project nested in another is its own: its own `daedala.json`'s edition, else 1, never the enclosing one's.
- **Edition 2** turns collisions and containment on in the `machine` op: a body that has `draw` collides as it is drawn (its
  colliders are made from what it draws: primitives exactly, rings and tubes as capsules, a lathe's outline cut into convex
  pieces and turned into boxes sector by sector, meshes as hulls), cloth collides with the bodies both ways, ropes hang as
  chains of beads that sag, wrap their pulleys, go round what is in their way and dangle when cut, liquid and sand are kept
  out of every body in their box, small fast bodies get continuous collision, and every run is audited for parts passing
  through each other (`detail.machine.penetration`, each finding with the world `point` of its deepest overlap, which fails
  the scene's checks past 3 mm unless a pair is declared `joined`, whether the run was cooked now or read from the cache).
  A body a rule acts on wakes with everything attached to
  it (`wakeOnRule`), so a part that moves only late needs no `canSleep: false`. `daedala describe machine` shows each
  setting's default at each edition.

`daedala init` writes the newest edition, and a loose scene file in no project takes it too. To move a project:

```sh
daedala project edition                     # which edition it is, and the newest
daedala project edition --set 2 --dry-run   # the nodes whose defaults would change, and what to check again
daedala project edition --set 2             # write it to daedala.json
```

then bake again, run the tests, and look at what the audit says. Daedala never moves a project by itself. A script can build
one graph at another edition, `graph(name, build, { edition })` or `loadGraph(file, { edition })`, for that graph only.

A machine's sizes are held to `MACHINE_LIMITS` (`daedala/solvers/machine-limits`) and its work to the `machine...` keys of
`WORK_LIMITS` (`src/geo/limits.js`), sized
at ten times what the largest machine made with Daedala asks: a draw piece's segments and outlines, a hull's points, the
colliders in all, a region's boxes, a rope's beads, the contacts, the broken pieces and the audit. Past one, the cook fails
with `over_limit` and says which; the audit instead stops where it is, fails its check and keeps the run
(`detail.machine.penetration.stopped`). A script may raise every budget for one cook: `cook(g, { limits: { work: 4 } })`.

## 7. Plugins

Plugins add ops, solvers, page nodes, commands and presets. A folder in the project's `plugins/` loads with its scenes
(when the project is trusted).
Anything from elsewhere is added explicitly, pinned and hashed:

```sh
daedala plugin add github:owner/daedala-plugin-ivy      # shows what it adds, its source, files and hash; adds nothing yet
daedala plugin add github:owner/daedala-plugin-ivy --trust
daedala plugin list
daedala plugin new ivy                                   # scaffold your own: an op, a node, a check scene, docs
```

A plugin runs with full access to your files, so trust only what you have read. If a plugin's files change after you
trusted it, it is refused until you run `daedala plugin trust <name>` again, which shows which files changed and asks.

## 8. The console

`daedala console` is a web app for your projects. It shows:

- the projects and each one's graph, with every node's state, time and size, and an inspector;
- the activity, live;
- the checks, params, cache and profiling;
- the plugins and the doctor;
- the catalog, and this guide.

Every action in it shows the command it runs ("Copy as CLI").

**On this machine (the default):**

```sh
daedala console
```

```text
daedala console (this machine only) on:
  http://localhost:4430/
sign in a browser with the pairing code T8RA-5EYE (good for 10 minutes, once); `daedala console pair` makes another
Ctrl-C stops it
```

Open the address and type the code. There are no passwords: a browser signs in with a short pairing code. Each code works
once and lasts 10 minutes. `daedala console pair` prints a new one, and so does Enter in the console's terminal. The
browser stays signed in; the Devices page (or `daedala console devices` and `revoke <id>`) lists the signed-in browsers and
signs any of them out. `daedala console url` prints a one-time sign-in link instead (good once, for 10 minutes; its code
is in the link's `#fragment`, which no server or proxy sees), so keep it to yourself.

**As a server for other machines:**

```sh
daedala console --listen 0.0.0.0                 # every interface; or one of this machine's addresses
```

It then answers on this machine's names and addresses (it works them out itself) and prints a link for each. Every request
still needs a signed-in browser. Over plain HTTP on a network, anyone on that network can read sessions and codes in
transit, and the console warns you so. Put an HTTPS reverse proxy in front and give its address:

```sh
daedala console --public-url https://console.example.com     # behind Caddy, nginx, a cloud tunnel, ...
daedala console --tls-cert cert.pem --tls-key key.pem --listen 0.0.0.0   # or serve HTTPS itself
```

For example, with Tailscale, keep the console on this machine and let `tailscale serve` publish it to your own devices
over HTTPS:

```sh
daedala console --public-url https://my-machine.my-tailnet.ts.net:8458
tailscale serve --bg --https=8458 http://127.0.0.1:4430
```

Every request is checked for its Host (against DNS rebinding), its Origin (against cross-site requests) and its session.
`daedala console allow <name>` adds a host name a proxy uses.

**Project pages.** The console serves each project's built page at `/view/<project>/`, on an address of its own: the same
host on the next port (4431 when the console has 4430; `--view-port` changes it, `--no-view` turns pages off). A page is
code, its own and whatever it loads; on a separate origin it can never use the console's session or API, and the API
refuses requests from it. The View button on a project (and on each card of the Projects page) opens the page in a new
tab: when the page's files changed since its last build, the console builds it first (and bakes first when its declared
outputs are all missing, as in a fresh copy of an example), showing the progress; then it hands that browser a one-time
ticket for that page, so there is nothing more to sign in to. Opening the page's address directly serves its last build
and never builds anything. Only trusted projects' pages are served. Files are served with their types, byte ranges and
caching; data a bake wrote into the page's public folder (`web/public` for `web/dist`) after the last build is served
from there.

```sh
daedala view my-scene          # the page's links, and whether its build is up to date
daedala build-page my-scene    # build it now
```

Behind a reverse proxy, publish the page address too and give its public address. With Tailscale:

```sh
daedala console --public-url https://my-machine.my-tailnet.ts.net:8458 --public-view-url https://my-machine.my-tailnet.ts.net:8459
tailscale serve --bg --https=8458 http://127.0.0.1:4430
tailscale serve --bg --https=8459 http://127.0.0.1:4431
```

Daedala's own examples are listed on the Projects page under Examples; viewing one the first time bakes its data and
builds its page.

## 9. Agents: MCP and the skill

`daedala mcp` serves Daedala's tools over MCP (stdio). They give the same answers as the command line:

- `daedala_find`: ops matching some words;
- `daedala_describe`: one op's settings, inputs, example and pitfalls;
- `daedala_catalog`: everything Daedala can do, page modules with their functions' signatures;
- `daedala_inspect` (`by` groups a node's prims by an attribute), `daedala_render` (one node or several, a camera of its own,
  a clip plane, a filmstrip, wireframe, normals, axes, a machine's worst contact; the picture comes back) and
  `daedala_test`: typed arguments, each checked for its type, range and length before anything runs;
- `daedala_run`, with an action:
  - on a scene file: `graph`, `cook`, `inspect`, `render` (the picture comes back too), `test`;
  - on projects: `project`, `bake`, `log`, `cache`, `history`, `outputs`, `params`, `profile`, `plugin`, `catalog`;
  - `args` holds the rest of the command line and `set` holds params, for example `{ "action": "log", "args": ["--since", "1h"] }`.

The server works inside a root: `daedala mcp --root <dir>`, else the project holding the folder it starts in. Every path a
call names (a scene, a project, `--out`) must be inside it (a file it names, such as `--out`, never the root itself), and
so must every file Daedala reads or writes for the call, links followed (the project's `.daedala` folder, its params file,
a plugin named by a path or found in `node_modules`), and so must the project a scene belongs to (its `daedala.json` or
`package.json` folder). A bake the call runs is held to the same root. Through MCP an agent cannot add, install or trust a plugin
(adding one runs its code to describe it), trust or add a project (adding trusts), start the console or make a project:
those stay yours.

**Claude Code:**

```sh
claude mcp add daedala -- daedala mcp
daedala skill --target claude --out ~/.claude/skills/daedala   # the agent skill: SKILL.md and its topic references
```

`daedala skill` says where each agent keeps its skills (`--target claude`, `agy`, `gemini` or `cursor`); `--out` writes
the skill's folder there.

**Other clients** (Cursor, Codex, Gemini CLI and anything that reads an `mcpServers` file):

```json
{ "mcpServers": { "daedala": { "command": "daedala", "args": ["mcp"] } } }
```

An agent's runs are logged with source `mcp` and the client's name, so the console's Activity shows who did what. A way of
working that suits agents:

1. Read before writing: `daedala catalog <words>`, then `daedala describe <op>`.
2. Change the scene, then run `daedala test scenes --json` and read the errors' `hint`.
3. Look at the result: `daedala inspect` for numbers, `daedala render` for a picture.
4. Turn values into params (`g.param`), so people can tune them in the console.
5. Ask the log, `daedala log --since 1h --json`, and the history, `daedala history <graph> --json`, instead of guessing
   what happened.

## 10. Troubleshooting

| what you see | what to do |
|---|---|
| `WebGPU: NO` from `daedala doctor` | it says why and what to do: update the GPU driver or the OS; on Linux install the Vulkan driver (`vulkaninfo --summary` should list the GPU); in a container, pass the GPU in. Without a GPU the GPU ops and `render` cannot run, `daedala test` skips the scenes that need them, and everything else works |
| `gpu_unavailable` from a cook | the same: `daedala doctor` says why. `DAEDALA_NO_GPU=1` turns the GPU off on purpose |
| `unknown_op` or `unknown_setting` | `daedala catalog <words>` or `daedala find <words>`, then `daedala describe <op>`: the error's hint suggests the nearest names |
| `bad_graph_file: ... does not export a graph` | that file is a helper, not a scene: give a file whose default export is `graph(...)` |
| a node cooks every time | it is an export, or an op kept in memory only: `daedala describe <op>` says so; otherwise `daedala history <graph>` says why its key changed |
| the cache grows | it stays under a cap, 5 GB unless `DAEDALA_CACHE_MAX` or daedala.json's `cache.maxSize` says otherwise (`daedala cache` shows it); to clear more now, `daedala cache --prune --stale --unused --dry-run`, then without `--dry-run` |
| the console says "not signed in" | `daedala console pair` where it runs, and type the code; `daedala console devices` lists the signed-in browsers |
| the console refuses a host name | open it by an address `daedala console url` prints; behind a proxy, start it with `--public-url` |
| a plugin is `changed` or `untrusted` | `daedala plugin show <name>` says what changed; `daedala plugin trust <name>` once you have read it |
| `project_untrusted` or `project_changed` | the project is not trusted here, or what it runs changed since: `daedala project trust <dir>` shows what it runs, then trusts it |
| `outside_project` | a file Daedala keeps or reads for the project (`.daedala` and what is in it, the params file, the plugin lockfile) is a link that leads out of it: make it a plain file or folder; if you linked `.daedala` to another disk yourself, trust the project |
| `outside_root` (MCP) | a path, or a file the call would read or write (links followed), is outside the server's root: start `daedala mcp --root <dir>` where it is inside, or use the command line |
| the console signs a browser out after an update | sessions from an older console have no key: sign it in again with `daedala console pair` |
| a project is listed twice | `daedala project tidy --dry-run`, then `daedala project tidy` |
| `no thumbnail` warnings | add a 1280 x 720 picture and `"thumbnail"` to daedala.json, or `daedala project thumbnail --from-page` |

Every error carries a `code`, a `message` and usually a `hint`. With `--json`, read the hint first.
