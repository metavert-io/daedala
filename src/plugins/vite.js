// daedala/vite: a Vite plugin that lets a page import its project's plugins' page modules.
//
//   // vite.config.js
//   import { defineConfig } from 'vite';
//   import { daedala } from 'daedala/vite';
//   export default defineConfig({ plugins: [daedala()] });
//
//   // in the page
//   import { contourLines } from 'daedala:contours/nodes/contour';   // a plugin's node
//   import { createSWE } from 'daedala:core/solvers/swe';            // the core's, the same as 'daedala/solvers/swe'
//
// It loads the plugins of the project holding Vite's root (or `project`) with the same trust rules as the command line (a
// plugin that is untrusted or changed stops the build with the reason), resolves 'daedala:<plugin>/<solvers|nodes>/<name>'
// to the module's file, lets the dev server read the plugins' folders, and dedupes three and daedala so every module shares
// the page's copies.
import { DAEDALA_ROOT, loadPluginSet } from './load.js';
import '../ops/index.js';   // the core set

export function daedala({ project } = {}) {
  let set = null;
  const load = async start => (set ??= await loadPluginSet(start, { strict: true }));
  return {
    name: 'daedala',
    enforce: 'pre',
    async config(config) {
      const s = await load(project ?? config.root ?? process.cwd());
      const dirs = s.plugins.filter(p => p.info.kind !== 'core').map(p => p.info.root);
      return {
        resolve: { dedupe: ['three', 'daedala'] },
        optimizeDeps: { exclude: ['daedala'] },
        server: { fs: { allow: [...new Set([s.root ?? config.root ?? process.cwd(), DAEDALA_ROOT, ...dirs])] } },
      };
    },
    async resolveId(id) {
      if (!id.startsWith('daedala:')) return null;
      const s = await load(project ?? process.cwd()), spec = id.slice(8);
      const m = s.module(spec) ?? s.module(`core/${spec}`);
      if (m) return m.file;
      const known = [...s.modules.keys()].filter(k => !k.startsWith('core/'));
      throw new Error(`daedala: there is no page module '${spec}'. ${known.length ? `Plugin modules here: ${known.join(', ')}.` : 'No plugin here has page modules.'} The core's: 'daedala:core/solvers/<name>' (or 'daedala/solvers/<name>').`);
    },
  };
}

export default daedala;
