# Third-party notices

Daedala itself is released under the MIT licence (see [LICENSE](LICENSE)). It installs, and the console's web app bundles,
the third-party components below. Each licence was read from the component's own package or licence file, at the
version Daedala pins. Their full licence texts ship with them: in `node_modules/<package>/` for the packages Daedala
installs, and in `dist/console/licenses/` for what the console bundles.

## Installed with Daedala (package.json dependencies)

| component | version | licence | copyright | source |
|---|---|---|---|---|
| three.js (`three`) | 0.187.0 | MIT | 2010-2026 three.js authors | https://github.com/mrdoob/three.js |
| Manifold (`manifold-3d`) | 4.0.0 | Apache-2.0 | the Manifold authors (no holder named in its LICENSE) | https://github.com/elalish/manifold |
| Rapier (`@dimforge/rapier3d-simd-compat`) | 0.21.0 | Apache-2.0 | 2020 Dimforge EURL | https://github.com/dimforge/rapier |
| Dawn for Node (`webgpu`) | 0.6.2 | package.json says MIT; its LICENSE.md is BSD-3-Clause | 2017-2025 The Dawn & Tint Authors | https://github.com/dawn-gpu/node-webgpu |

These come with `webgpu`:

| component | version | licence | copyright | source |
|---|---|---|---|---|
| `@webgpu/types` | 0.1.74 | BSD-3-Clause | 2022 WebGPU Developers | https://github.com/gpuweb/types |
| `debug` | 4.4.3 | MIT | 2014-2017 TJ Holowaychuk; 2018-2021 Josh Junon | https://github.com/debug-js/debug |
| `ms` | 2.1.3 | MIT | 2020 Vercel, Inc. | https://github.com/vercel/ms |

Notes:

- `webgpu` ships Dawn, Google's WebGPU implementation, as a prebuilt native module (`dawn.node`) for macOS, Linux and
  Windows. Its package.json gives its licence as MIT; the LICENSE.md it ships is Dawn's BSD-3-Clause licence, which is
  the one that governs the Dawn binary. Daedala uses the package as it is published and does not modify it.
- Manifold and Rapier are WebAssembly builds published by their authors, used unmodified. The Apache-2.0 licence text
  ships in each package's LICENSE file.

## Bundled in the console's web app (dist/console)

`dist/console` is built from `console/` with Vite and contains these, minified:

| component | version | licence | copyright | source |
|---|---|---|---|---|
| React (`react`) | 19.3.1 | MIT | Meta Platforms, Inc. and affiliates | https://github.com/facebook/react |
| React DOM (`react-dom`) | 19.3.1 | MIT | Meta Platforms, Inc. and affiliates | https://github.com/facebook/react |
| `scheduler` (React DOM's) | 0.28.0 | MIT | Meta Platforms, Inc. and affiliates | https://github.com/facebook/react |
| three.js (`three`) | 0.187.0 | MIT | 2010-2026 three.js authors | https://github.com/mrdoob/three.js |
| `@dagrejs/dagre` | 3.1.5 | MIT | 2012-2014 Chris Pettitt | https://github.com/dagrejs/dagre |
| `@dagrejs/graphlib` (dagre's) | 4.1.0 | MIT | 2012-2014 Chris Pettitt | https://github.com/dagrejs/graphlib |
| Lucide icons (56 interface icons, in `console/src/icons`) | from `@iconify-json/lucide` 1.2.100 | ISC (parts MIT, from Feather) | Lucide Contributors 2022; Cole Bemis 2013-2022 | https://github.com/lucide-icons/lucide |
| Instrument Sans (font, in `console/src/fonts`) | | SIL Open Font License 1.1 | 2022 The Instrument Sans Project Authors | https://github.com/Instrument/instrument-sans |
| DM Mono (font, in `console/src/fonts`) | | SIL Open Font License 1.1 | 2020 The DM Mono Project Authors | https://github.com/googlefonts/dm-mono |

The icons' sources, authors and licences, one by one, are in
[console/src/icons/icons-credits.json](console/src/icons/icons-credits.json). The licence texts for the icons and the
fonts are in [console/public/licenses](console/public/licenses), which the build copies to `dist/console/licenses`.

## Code ported from other projects

Parts of Daedala's surf, water-forces, wet-sand and wind-wave solvers are ported from Swash, a real-time ocean, surf and
sand simulation for the browser. Each ported file names what it took, and from which of Swash's files, in its `Origin:`
header. None of Swash's assets (textures, models, plants) is used.

| project | licence | copyright | source |
|---|---|---|---|
| Swash | MIT | 2026 Zicore | https://github.com/Zicore/swash |

Swash's licence:

```text
MIT License

Copyright (c) 2026 Zicore

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Used to build and test, not shipped

The console is built and tested with TypeScript, Vite, Vitest, Testing Library, happy-dom, Playwright and the React and
three.js type packages (`console/package.json` devDependencies). None of them is part of the installed package.

## Examples and data

Daedala ships no third-party textures or models, and one data set:

| data | what | licence | source |
|---|---|---|---|
| The Yale Bright Star Catalogue, 5th revised edition (Hoffleit and Warren 1991) | `src/nodes/stars-bsc.js`: every star's J2000 position, V magnitude and B-V colour, packed by `scripts/stars-bsc.mjs` | public domain (a US government work, from NASA's Astronomical Data Center; catalogue V/50) | https://heasarc.gsfc.nasa.gov/W3Browse/star-catalog/bsc5p.html |

The proper names of the bright stars in it are the IAU's, and the constellation figures are Daedala's own. The example
projects' scenes, data and pictures are made with Daedala and are covered by its MIT licence. The physics checks compare against published results (cited in each
check's comments), not against copied data.
