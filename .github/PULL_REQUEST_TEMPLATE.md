## What this changes

<!-- What it does and why. Link the issue it fixes, if there is one. -->

## How it was checked

<!-- Which tests you added or ran, and on which machine. Say whether the GPU tests ran (they need a WebGPU adapter). -->

- [ ] `npm test` passes
- [ ] `cd console && npm run typecheck && npm test && npm run build` passes (if the console changed; `dist/console` committed)
- [ ] `node scripts/gen-types.mjs` run and `types/ops.d.ts` committed (if an op's settings changed)
- [ ] New ops and settings have docs, defaults and ranges; an op whose output changed on purpose has a new `version`
- [ ] Docs updated (the op's own docs, `docs/guide.md` or the README) where people need to know
