// The tests' temporary folders, removed when the process that made them ends, whether it finishes, fails, exits early or is
// stopped (SIGINT, SIGTERM, SIGHUP): a run of the unit suite makes about 2,100 of them, some 2 GB. Each name holds its
// process's id, so what a killed process (SIGKILL) left behind goes the next time a test makes a folder in the same place.
// DAEDALA_KEEP_TEMP=1 keeps them all, to look into.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const made = new Map(), keep = process.env.DAEDALA_KEEP_TEMP === '1';   // (path -> the process that made it)
let ready = false;
const remove = p => { try { rmSync(p, { recursive: true, force: true, maxRetries: 2 }); } catch { /* (still in use: the next run's sweep takes it) */ } };
const clear = () => { for (const [p, pid] of made) if (pid === process.pid) remove(p); made.clear(); };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Removes the folders named `<prefix><pid>-...` in dir whose process has ended; the number removed. */
export function sweep(dir, prefix) {
  let n = 0;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const pid = /^(\d+)-[A-Za-z0-9]{6}$/.exec(name.slice(prefix.length))?.[1];
    if (pid && !alive(+pid)) { remove(join(dir, name)); n++; }
  }
  return n;
}

export function tempDirFor(prefix) {
  const dir = tmpdir();
  if (!ready && !keep) {
    ready = true;
    try { sweep(dir, prefix); } catch { /* (a folder that cannot be listed: nothing swept) */ }
    process.on('exit', clear);
    // (cleared, then ended by the same signal, as if it had not been caught)
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, () => { clear(); process.kill(process.pid, s); });
  }
  const p = mkdtempSync(join(dir, `${prefix}${process.pid}-`));
  made.set(p, process.pid); return p;
}
