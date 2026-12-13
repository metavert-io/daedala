// Rigid-body physics: Rapier (npm @dimforge/rapier3d-simd-compat, WebAssembly), loaded on first use. The same package runs in
// a browser, so a scene's rigid bodies can be simulated live in a page as well.
import { DaedalaError } from '../errors.js';

let pending = null;
export function getRapier() {
  if (!pending) pending = (async () => {
    let m;
    try { m = await import('@dimforge/rapier3d-simd-compat'); } catch (e) {
      throw new DaedalaError('physics_unavailable', `Could not load the rigid-body engine: ${e.message}`, { hint: 'Run npm install in the project; the "@dimforge/rapier3d-simd-compat" package provides Rapier.' });
    }
    const R = m.default ?? m;
    await R.init();
    return R;
  })().catch(e => { pending = null; throw e; });
  return pending;
}
