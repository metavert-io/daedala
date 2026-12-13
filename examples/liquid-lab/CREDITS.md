# Credits

No downloaded assets: no photographs, scans, models, recordings or fonts from elsewhere. Every model the page loads is made by
Daedala graphs in `scenes/` (cooked by `node bake.mjs`): the tank, its gate, nozzles and crates and the pier from the modelling
kit (`generate`), the dam's block from `box` and `bevel`, the sea cliff from `generate` and `boolean`, the boulders from the
`stone` op. The water is Daedala's liquid solver, live in the page or played from the bake's caches.

Tiles, concrete, paving, glass, steel, wood, rock and timber are procedural TSL materials in `web/src/look.js`; the sky is
three.js's SkyMesh with Daedala's sky light (`daedala/nodes/sky`). No textures.

Libraries: three.js (MIT), Rapier (Apache-2.0), Vite (MIT).
