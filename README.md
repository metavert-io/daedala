# Daedala

Procedural 3D and physics simulation for three.js and WebGPU, built for AI agents to drive.

A scene is a graph written in TypeScript. Daedala cooks it from the command line, checks it with tests that live inside
the graph, and caches every node by a hash of what made it, so a change re-cooks only what depends on it. Every op has a
JSON schema that agents read before they write (`daedala describe --json`), and every mistake comes back as a typed error
with a hint. The GPU solvers (shallow water, smoke, fire, sand and snow, 3D liquid, cloth, flocks, erosion and more) are
three.js TSL that runs headless in Node through Dawn to bake, and live in the browser from the same module.

https://github.com/user-attachments/assets/56002f28-2b3e-474c-b8bc-3460c3e98803

## Quick start

Daedala needs Node 22.18 or later, installed so that you own its global folder (nvm, fnm, Volta or Homebrew, not
`sudo npm`): the built-in examples and the demo keep their caches and baked data inside Daedala's own folder.

```sh
npm install -g github:metavert-io/daedala
daedala doctor                                   # Node, the GPU and WebGPU, and what to do if something is missing
daedala init my-scene && cd my-scene && npm install   # shows what the project will run, then asks
daedala test scenes                              # run the scene's checks
daedala render scenes/start.ts hills --view persp   # a picture: scenes/out/hills-persp.png
daedala console                                  # the web console, with the built-in examples
```

A scene:

```ts
import { graph } from 'daedala';

export default graph('pond', g => {
  const ground = g.heightfield('ground', { size: [20, 20], dx: 0.1, layers: { height: '0.6 * exp(-(x * x + z * z) / 20) - 0.15' } });
  const rain = g.shallow('rain', ground, { seconds: 120, rain: 60, manning: 0.03 });
  g.assert('water_kept', rain, { expect: 'approx(detail.shallow.inflow, detail.shallow.volume - detail.shallow.volume0, 1e-3)' });
});
```

`daedala cook` runs it, `daedala inspect` gives a node's numbers, `daedala render` a picture of it, and `daedala test`
runs its checks. Every command takes `--json` and prints one JSON object. Settings are typed in your editor too: the
package ships TypeScript types for every op, generated from the same schemas, and for every page module
(`daedala/solvers/cloth`, `daedala/collide`...), so a page that imports only those is typed as well.

To look closer: `daedala inspect <scene> <node> --by part` gives each part's (or material's) prims and box, and
`daedala render` takes a camera of your own (`--cam x,y,z,tx,ty,tz`, `--fov`), a plane to cut at and see inside
(`--clip 'y<2.5'`), a filmstrip of frames (`--frames 0,15,30`), `--wireframe`, `--normals`, `--axes`, several nodes at
once (`a,b`), and `--audit-hit` for a machine's worst contact. `daedala shot` takes a project's page in a headless browser
once the page says it is ready, and lists the page's console errors.

## Examples

Daedala comes with built-in examples. Open them in the console (`daedala console`, then Examples on the Projects page):
the first view bakes the data and builds the page. Each folder's README says how to run it by hand.

| | Example | What it shows |
|---|---|---|
| [<img src="examples/wind/thumbnail.jpg" width="320" alt="Smoke streaks flowing past a twisted sculpture into a turbulent wake">](examples/wind) | **[Wind](examples/wind)** | A wind tunnel round a twisted sculpture: the smoke solver computes the air at bake time, and about 1.5 million particles stream through it on the GPU in the page. |
| [<img src="examples/growth/thumbnail.jpg" width="320" alt="Gold veins branching over a dark glazed figure pierced by a hole">](examples/growth) | **[Growth](examples/growth)** | Veins grow over a glazed figure: about 3,000 tips routed to three roots by shortest paths over the surface, merging like rivers, with time on a slider. |
| [<img src="examples/destruction/thumbnail.jpg" width="320" alt="A Doric porch collapsing as a boulder hits its front row">](examples/destruction) | **[Destruction](examples/destruction)** | A Doric porch built stone by stone, cut into Voronoi pieces and knocked down by a boulder with the rigid solver; scrub the collapse forwards and back. |
| [<img src="examples/sand/thumbnail.jpg" width="320" alt="A seated figure of sand on rippled dunes, its back streaming away downwind">](examples/sand) | **[Sand](examples/sand)** | A seated figure of about 68,000 simulated sand grains blown apart by a gust and built again, on a loop; drag through it to knock grains loose. |
| [<img src="examples/erosion/thumbnail.jpg" width="320" alt="A mountain island at golden hour with snow, forested valleys, rivers and a lake">](examples/erosion) | **[Erosion](examples/erosion)** | An 8 km island raised by colliding plates and cut by rivers over three million years, with lakes, snow, forests and rain running down it on the GPU. |
| [<img src="examples/hello/thumbnail.jpg" width="320" alt="Green hills round a rippling pond, boulders and a vine">](examples/hello) | **[Hello](examples/hello)** | The starter: four small scenes (hills with a pond and a GPU ripple, a city block, impostors, baked animation), each shown live next to its code and its checks. |
| [<img src="examples/liquid-lab/thumbnail.jpg" width="320" alt="A dam-break surge in a glass test tank">](examples/liquid-lab) | **[Liquid Lab](examples/liquid-lab)** | Water in 3D, solved live on the GPU: a dam break, jets, floating crates, a notch in a sea cliff and a pier in swell. |

> [!TIP]
> **[Awesome Daedala](https://github.com/metavert-io/awesome-daedala)** is the catalog of what people have made with
> Daedala: projects, plugins, scenes and demos. Made something? Add it there.

## Using Daedala from an agent

Daedala is built to be driven by agents: everything is a command with `--json`, every op describes itself, and errors say
what to do next. `daedala mcp` serves seven tools over MCP (stdio), which give the same answers as the command line:

- `daedala_find`: the ops matching some words;
- `daedala_describe`: one op's settings, inputs, example and pitfalls;
- `daedala_catalog`: everything Daedala can do, page modules with their functions' signatures;
- `daedala_inspect`, `daedala_render` (the picture comes back too) and `daedala_test`, with typed arguments, each checked
  for its type, range and length before anything runs;
- `daedala_run`: graph, cook, inspect, render, test, and the project commands.

**Claude Code:**

```sh
claude mcp add daedala -- daedala mcp
daedala skill --target claude --out ~/.claude/skills/daedala   # the agent skill: SKILL.md and its topic references
```

`daedala skill` says where each agent keeps its skills (`--target claude`, `agy`, `gemini` or `cursor`) and writes the
skill's folder there with `--out`.

**Other clients** (Codex, Gemini CLI, Cursor and anything that reads an `mcpServers` file):

```json
{ "mcpServers": { "daedala": { "command": "daedala", "args": ["mcp"] } } }
```

An agent's runs are logged with the client's name, so the console's Activity page shows who did what. Section 9 of the
[guide](docs/guide.md#9-agents-mcp-and-the-skill) describes a way of working that suits agents.

## The console

`daedala console` serves a web app for your projects at `http://localhost:4430`, on this machine only. A browser signs
in with a one-time pairing code (`daedala console pair`); there are no passwords. It shows your projects and the
built-in examples, each scene as a graph with an inspector and a 3D view of any node, bakes with progress, outputs,
params, activity by source and agent, checks, the cache, profiling, plugins, the doctor, the catalog and the guide. Every
action shows the command it runs. Projects' pages are served on a separate origin, and server mode (`--listen`, behind
HTTPS) is opt-in: [SECURITY.md](SECURITY.md) explains the model.

## Documentation

- [The guide](docs/guide.md) (`daedala guide`): from the first project to agents, every step a command you can copy.
- The catalog (`daedala catalog [words]`): every op, solver, page module, command, plugin and preset, with how to use it
  from a scene, a page, the command line and MCP. `daedala describe <op>` gives one op in full.
- [The reference](docs/reference.md): the ops by kind, the commands, projects and their `.daedala/` state, environment
  variables, the page modules, plugins, and the physics checks.
- [The changelog](CHANGELOG.md).

## Platforms

- **macOS on Apple Silicon** is where Daedala is developed and tested, GPU solvers included.
- **Linux and Windows** run the CPU parts: building and cooking geometry, fields and the CPU solvers, inspect, test, the
  console and the MCP server. The GPU solvers need a WebGPU adapter through Dawn (Vulkan on Linux, Direct3D 12 on
  Windows) and are untested there so far. Without a GPU, `daedala test` skips the scenes that need one, and
  `daedala doctor` says what is missing and what to do.

CI runs the tests on Ubuntu and macOS without a GPU. Reports of the GPU solvers on other systems are welcome.

## Stability

Daedala is at 0.x: interfaces may change between minor versions, and the [changelog](CHANGELOG.md) says when they do.

- **Stable:** the scene API (`graph` and the builder: `g.<op>`, `g.op`, `g.param`, `g.output`, `g.once`, `g.preset`,
  `g.get`), the ops' settings, `loadGraph`, `cook`, `DaedalaError` and its codes (codes are added, never renamed),
  `definePlugin`, `recordOutput`, the `daedala.json` manifest, and the commands with their `--json` output (fields are
  added, not renamed or removed). These change only in a minor version, with a changelog entry.
- **Experimental:** everything else the package exports, including the page modules (`daedala/solvers/*`,
  `daedala/nodes/*`, `daedala/character/*`, `daedala/collide`, `daedala/walk`, `daedala/pick`, `daedala/sound`,
  `daedala/cache`, `daedala/city`, `daedala/kit`, `daedala/vite`), the registry and GPU helpers, and the console's HTTP
  API. These may change in any release. The page modules' types name every export and its parameters, typed loosely
  (`any`).

Daedala is not published to the npm registry: install it from this repository.

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setting up, running the tests, adding an
op or a solver with its checks, and plugins; much new work fits as a plugin you can publish yourself. Please follow the
[code of conduct](CODE_OF_CONDUCT.md), and report security problems privately as [SECURITY.md](SECURITY.md) describes.

## The name

From Lucretius, *De Rerum Natura*: *daedala tellus*, the inventively made earth. Pronounced DEE-duh-luh.

## Licence

MIT, copyright Metavert LLC: see [LICENSE](LICENSE). Daedala depends on and bundles other open-source components under
their own licences: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
