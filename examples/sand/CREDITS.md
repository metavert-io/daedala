# Credits

- **Model.** The figure is made by Daedala in `scenes/figure.ts`: round cones and ellipsoids on a hand-placed skeleton
  (`generate`), joined by two voxel remeshes (`remesh`). No scanned, downloaded or third-party models.
- **Simulation and data.** Every grain's rest position, normal, depth, release time and track is computed by Daedala
  (`sdf`, `generate`, `wrangle`, `mpm`) in this folder's scenes and `bake.mjs`.
- **Textures.** None are files: the sand grains' colours, the rippled floor, the dust and the backdrop are procedural TSL in
  `web/src/main.js`.
- **Libraries.** three.js (MIT), Vite (MIT).
