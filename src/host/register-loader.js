// Registers ./loader-hooks.js once per process. loadGraph does this itself; `daedala bake` also starts bake scripts with
// ./loader-import.js (NODE_OPTIONS=--import), so a script that imports a project's .ts scenes works even under node_modules.
import { register } from 'node:module';

const FLAG = Symbol.for('daedala.loaderHooks');
export function registerLoader() {
  if (globalThis[FLAG]) return;
  globalThis[FLAG] = true;
  register(new URL('./loader-hooks.js', import.meta.url));
}
