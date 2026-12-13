# Contributing to Daedala

Thanks for helping. Daedala is young (0.x), so issues that say what you tried and what happened are as useful as code.

## Set up

You need Node 22.18 or later (`node --version`) and git. The GPU parts need a WebGPU adapter: macOS on Apple Silicon is
where they are tested; on other systems the CPU parts run and the GPU tests skip themselves.

```sh
git clone https://github.com/metavert-io/daedala.git
cd daedala
npm ci
npm link            # puts `daedala` on your PATH from this checkout (or run node bin/daedala.js)
daedala doctor      # Node, the GPU and WebGPU, and what to do if something is missing
```

The console's web app has its own dependencies:

```sh
cd console && npm ci
```

## Run the tests

```sh
npm test                     # unit tests, benchmarks with time budgets, and the physics checks
npm run test:unit            # one part at a time
npm run test:bench
npm run test:physics
node --test test/unit/smoke.test.js   # one file
DAEDALA_NO_GPU=1 npm test    # as on a machine without a GPU: GPU tests and scenes are skipped, never failed

cd console
npm run typecheck && npm test && npm run build   # the web app; build writes ../dist/console
```

CI runs the same on Ubuntu and macOS with `DAEDALA_NO_GPU=1` (hosted runners have no GPU to rely on), so please run
the GPU tests yourself when you change a solver, and say in the pull request where you ran them. The benchmarks' time
budgets are set on an Apple Silicon Mac; `DAEDALA_BENCH_SLACK=3` widens them on slower machines (CI does this). Tests never touch your
own `~/.daedala`: they point `DAEDALA_HOME` at a temporary folder.

If you change the console's source, rebuild it (`npm run build` in `console/`) and commit `dist/console` with the change:
it ships in the package. CI fails when it is out of date.

## Add an op

An op is a plain object in `src/ops/`: a name, a version, a category, a one-line summary, its inputs, its settings (the
schema), an example, pitfalls and `cook(ctx, inputs, settings)`, which returns a `Geometry`. `src/ops/check.js` is a
short one to start from.

1. Write the op in the module of its kind, or a new module imported in `src/ops/index.js`.
2. Give every setting a type, a default (or `required: true`), a range where one makes sense, and a `doc` that says what
   it does and in which units. The schema is what checks a scene's settings, what `daedala describe` prints, what agents
   read through MCP, and what the TypeScript types are made from.
3. Run `node scripts/gen-types.mjs` (or `npm run types`) and commit `types/ops.d.ts`. `test/unit/types.test.js` fails
   while it is out of date.
4. Add unit tests in `test/unit/<op>.test.js` (`node:test`): the shapes and counts it makes, its errors for bad
   settings, and known answers where there are any.
5. Bump an op's `version` whenever its output for the same settings changes on purpose: that is what invalidates its
   cache entries.

## Add a solver

Solvers run on the GPU through three.js TSL and WebGPU, in Node (headless, through Dawn) and in browser pages, from the
same module in `src/solvers/`. A page imports it as `daedala/solvers/<name>`, so add its line to `exports` in
`package.json`; an op in `src/ops/` usually drives it for scenes.

- Check it against an answer known beforehand: a closed-form solution, a conserved quantity, a published measurement.
  Physics checks are scenes in `test/physics/` with `g.assert` nodes; `npm run test:physics` runs them. Say where the
  reference comes from in the scene's comments.
- A failure you understand but have not fixed is marked `known: 'YYYY-MM-DD: why'`, never deleted or loosened.
- GPU unit tests skip themselves when there is no adapter: start the file with
  `try { await getGpu(); } catch (e) { reason = ... }` and pass `{ skip: reason ?? false }`, as the existing ones do.
- Performance work gets a benchmark in `test/bench/` with a budget the old code fails.

## Plugins

Much new work fits better as a plugin than in the core: `daedala plugin new <name>` makes one with an op, a page node, a
check scene and a test, and `examples/plugins/contours` is a complete example. Plugins can live in their own
repositories; add yours to [Awesome Daedala](https://github.com/metavert-io/awesome-daedala) so others find it.

## Pull requests

- One change per pull request, with tests. Say what it does, why, and how you checked it (which tests, which machine).
- Keep `npm test` and the console's checks green, `types/ops.d.ts` and `dist/console` up to date.
- Error messages are part of the interface: every failure is a `DaedalaError` with a stable `code`, the node and op, and
  a `hint` that says what to do. Add codes; never rename them.
- Commands keep their `--json` output stable: add fields, do not rename or remove them.
- Document what you add: the op's own docs, and `docs/guide.md` or the README when it changes how people work.
- Write plainly: say what something does, in the words a newcomer would use.

By contributing you agree that your contributions are licensed under the MIT licence, like the rest of Daedala, and you
agree to follow the [code of conduct](CODE_OF_CONDUCT.md).

Security problems go through private vulnerability reporting, not issues or pull requests: see [SECURITY.md](SECURITY.md).
