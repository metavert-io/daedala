// Looking at a plugin before trusting it. Saying what a plugin contributes means running its entry module (its ops are
// JavaScript objects), so this runs it in a separate Node process under Node's permission model: it may read only its own
// files (its folder; for a one-file plugin, that one file) and Daedala's (and three's), may not write files, start
// processes or workers, or load native addons, and gets an empty environment (no keys or tokens). The network stays open
// (Node's permission model does not cover it here), and the model is a seatbelt, not a sandbox for hostile code: what it
// stops is a plugin doing harm to this machine merely by being looked at. The review it produces is what `plugin add`
// shows, with INSPECTION_NOTE saying plainly what looking at it did.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAEDALA_ROOT } from './load.js';

export const INSPECTION_NOTE = 'Looking at it ran its top-level code in a separate Node process, with the network open, read access to its own files only (and Daedala\'s), no writes, no new processes and an empty environment.';
const CHILD = fileURLToPath(new URL('./inspect-child.js', import.meta.url));
const safeReal = p => { try { return realpathSync.native(p); } catch { return null; } };

// What the inspection may read: the plugin's folder (a one-file plugin: that file alone, never the folder it sits in),
// Daedala's, and those of Daedala's own dependencies (three).
export function readable(pluginDir) {
  const dirs = new Set();
  const add = p => { if (!p || !existsSync(p)) return; dirs.add(p); try { dirs.add(realpathSync.native(p)); } catch { /* keep the path */ } };
  const isDir = statSync(pluginDir).isDirectory(), own = isDir ? pluginDir : dirname(pluginDir);
  add(pluginDir);
  add(DAEDALA_ROOT);
  // Node reads the package.json files above a module to learn its type: those files (and only those) may be read too;
  // for a one-file plugin, that includes the one beside it
  for (const start of new Set([own, safeReal(own)])) {
    if (start && !isDir) dirs.add(join(start, 'package.json'));
    for (let d = dirname(start); start && d !== dirname(d); d = dirname(d)) dirs.add(join(d, 'package.json'));
    if (start) dirs.add('/package.json');
  }
  for (const dep of ['three']) {
    try {
      let d = dirname(fileURLToPath(import.meta.resolve(dep)));
      while (d !== dirname(d) && !existsSync(join(d, 'package.json'))) d = dirname(d);
      add(d);
    } catch { /* not installed: the plugin may not need it */ }
  }
  return [...dirs];
}

// { ok: true, plugin: <describePlugin>, note } or { ok: false, error: { code, message }, note }: note is INSPECTION_NOTE
// (what looking at it did).
export function inspectPlugin(dir, entry, { timeout = 30000 } = {}) {
  // real paths: resolving a module through a symbolic link (/var -> /private/var) reads outside the allowed folders
  dir = safeReal(dir) ?? dir; entry = safeReal(entry) ?? entry;
  const args = ['--permission', ...readable(dir).map(d => `--allow-fs-read=${d}`), CHILD, entry, dir];
  const r = spawnSync(process.execPath, args, { env: { NODE_NO_WARNINGS: '1' }, encoding: 'utf8', timeout, maxBuffer: 16 << 20 });
  const note = INSPECTION_NOTE;
  if (r.error) return { ok: false, error: { code: 'inspect_failed', message: r.error.code === 'ETIMEDOUT' ? `looking at it took more than ${timeout / 1000} s` : String(r.error.message) }, note };
  const line = String(r.stdout).trim().split('\n').filter(Boolean).pop();
  try {
    const j = JSON.parse(line);
    if (j && typeof j.ok === 'boolean') return { ...j, note };
  } catch { /* fall through */ }
  const err = String(r.stderr).trim().split('\n').filter(l => !/ExperimentalWarning|--trace-warnings/.test(l)).slice(0, 6).join('\n');
  return { ok: false, error: { code: 'inspect_failed', message: err || `the inspection exited with ${r.status}` }, note };
}
