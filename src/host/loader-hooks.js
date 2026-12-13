// Module hooks for loading scenes and the scripts that cook them (registered by ./register-loader.js):
// - 'daedala' resolves to this copy when nothing else provides it (a scene in a scratch folder, a temp file);
// - TypeScript under node_modules loads with its types stripped. Node strips types itself everywhere else but refuses
//   files under node_modules, which is where Daedala's own scenes (the built-in examples, the demo's) and an npm plugin's
//   are once Daedala is installed.
import { readFile } from 'node:fs/promises';
import * as mod from 'node:module';
import { fileURLToPath } from 'node:url';

const SELF = new URL('../index.js', import.meta.url).href;

export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); } catch (e) {
    if (spec === 'daedala' && e && e.code === 'ERR_MODULE_NOT_FOUND') return { url: SELF, shortCircuit: true };
    throw e;
  }
}

export async function load(url, ctx, next) {
  const path = url.replace(/[?#].*$/, '');
  if (!(path.startsWith('file:') && /\/node_modules\//.test(path) && /\.m?ts$/.test(path)) || typeof mod.stripTypeScriptTypes !== 'function') return next(url, ctx);
  const text = await readFile(fileURLToPath(path), 'utf8'), warn = process.emitWarning;
  process.emitWarning = () => {};   // stripTypeScriptTypes is marked experimental and says so on first use
  try { return { format: 'module', source: mod.stripTypeScriptTypes(text, { mode: 'strip' }), shortCircuit: true }; } finally { process.emitWarning = warn; }
}
