# Credits

No downloaded assets: no photographs, scans, textures, models or fonts from elsewhere.

- **The sculpture and plinth** are modelled by the Daedala graphs in `scenes/sculpture.ts` (`generate` with the modelling
  kit, voxel and isotropic `remesh`, `occlusion`, `export`).
- **The air** is computed by Daedala's smoke solver (`daedala/solvers/smoke`) in `scenes/tunnel.ts`, recorded by this
  example's `windslices` op (`plugins/windtunnel.js`). The distance field is Daedala's `sdf` op.
- **The page's look** is procedural: the materials are flat colours with Daedala's sky visibility, and the reflections
  come from a few lit panels rendered into an environment map when the page starts. The smoke's colours are computed in
  the shaders.
- **Libraries:** three.js (MIT), Vite (MIT).
