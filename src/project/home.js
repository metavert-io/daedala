// Where Daedala keeps its own state for this user (the project registry): $DAEDALA_HOME, else $XDG_DATA_HOME/daedala when
// XDG_DATA_HOME is set, else ~/.daedala. Tests point DAEDALA_HOME at a temporary folder so the real one is never touched.
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function daedalaHome(env = process.env) {
  if (env.DAEDALA_HOME) return resolve(env.DAEDALA_HOME);
  if (env.XDG_DATA_HOME) return join(resolve(env.XDG_DATA_HOME), 'daedala');
  return join(homedir(), '.daedala');
}

// Daedala's home, made if it is not there, private to this user (0700): it holds the console's token and sessions, the
// trust stores and the registry. A home this user owns that others can read or enter is made private again. Every
// writer into the home calls this first. Returns its path.
export function ensureHome(home = daedalaHome()) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  try { const st = statSync(home); if ((st.mode & 0o077) && (process.getuid === undefined || st.uid === process.getuid())) chmodSync(home, 0o700); } catch { /* best effort */ }
  return home;
}
