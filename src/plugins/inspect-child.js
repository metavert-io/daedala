// The inspection process (see inspect.js): load one plugin's entry under Node's permission model and print what it
// contributes as one JSON line. Arguments: <entry file> <plugin folder>.
import { registerHooks } from 'node:module';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { definePlugin, describePlugin, PLUGIN } from './define.js';

const [entry, dir] = process.argv.slice(2);
const say = o => process.stdout.write(JSON.stringify(o) + '\n');
if (!process.permission) { say({ ok: false, error: { code: 'inspect_failed', message: 'not running under the permission model' } }); process.exit(1); }

// as in load.js: the plugin's 'daedala' and 'three' are always the copies next to this file
const SELF = new URL('../index.js', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'daedala' || spec.startsWith('daedala/') || spec === 'three' || spec.startsWith('three/')) return next(spec, { ...ctx, parentURL: SELF });
    return next(spec, ctx);
  },
});

try {
  const mod = await import(pathToFileURL(entry).href);
  const def = mod?.default?.[PLUGIN] ? mod.default : mod?.default ?? mod;
  const plugin = definePlugin(def?.default && !def[PLUGIN] && !def.name ? def.default : def);
  say({ ok: true, plugin: describePlugin(plugin, { base: dirname(entry), root: dir }) });
} catch (e) {
  say({ ok: false, error: typeof e?.toJSON === 'function' ? e.toJSON() : { code: 'plugin_load_failed', message: String(e?.message ?? e), details: { stack: String(e?.stack ?? '').split('\n').slice(0, 4).join('\n') } } });
}
