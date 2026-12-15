// Where an op that writes files (machine, liquid's cache, cache) may write them: a folder its scene named, relative to the
// scene's file (or the working folder), looked at where it really is (confine: links followed) and kept inside the
// scene's project (the folder holding daedala.json above it, else the scene's own folder) and, through MCP, inside the
// server's root. Returns { root (the folder it must stay in), dir (the real path, to write in) }.
//
// opFile is the same for one file an op reads or writes (load's model, export's .glb): every step of the path looked at
// where it really is, its last one included (a link there is followed to where it leads, which must stay inside too), and
// the real path returned, which the op then opens (openPlainFile) or writes by an exclusive temporary file and a rename
// (writeFileExclusive), never through the path as named again. Whatever reaches the setting (the scene's own text, a param
// from --set or the params file, an agent's `set` through MCP) is held to this, where the op uses it.
//
// scriptFile is for the writers a program calls itself (writeImage, writeVat, writeImpostor): a program that imports Daedala
// chooses its own paths, so the path is used as given, except inside an MCP call, where it must stay inside the server's
// root like everything else Daedala writes for an agent.
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { confine, fileIn, inRealFolder } from './confine.js';
import { runBox } from './context.js';
import { findProjectRoot } from './manifest.js';

export function opBase(ctx) {
  const base = ctx?.graph?.file ? dirname(ctx.graph.file) : process.cwd();
  return { base, root: findProjectRoot(base) ?? base };
}
export function opOutDir(ctx, path, what = 'The output folder') {
  const { base, root } = opBase(ctx), abs = isAbsolute(String(path)) ? String(path) : resolve(base, String(path));
  return { root, dir: confine(root, abs, { what }) };
}
// (the path as named, its `..` left for confine to take where the walk really is, never cut out of the text first; a file
// is strictly inside: never the project folder or the MCP root itself, which a temporary file beside it would leave)
export function opFile(ctx, path, what = 'The file') {
  const { base, root } = opBase(ctx), p = String(path), abs = isAbsolute(p) ? p : `${resolve(base)}${sep}${p}`;
  return { root, file: confine(root, abs, { what, strict: true }) };
}
// opFile for a file an op writes (export's .glb): checked the same way (where it leads, a link at its name included, must
// stay inside), then named in its folder where that really is with its own name never followed, so the rename that writes
// it replaces a link there (one that stays inside) rather than writing through it (confine.js inRealFolder, fileIn).
export function opWriteFile(ctx, path, what = 'The file') {
  const { root } = opFile(ctx, path, what), { base } = opBase(ctx), p = String(path), abs = isAbsolute(p) ? p : `${resolve(base)}${sep}${p}`;
  const at = inRealFolder(abs);
  confine(root, dirname(at), { what });
  return { root, file: fileIn(dirname(at), basename(at), { what, real: true }) };
}
// (a file written: inside an MCP call checked as opWriteFile checks it, against the server's root)
export function scriptFile(file, what = 'The file') {
  const box = runBox(), p = String(file);
  if (!box) return p;
  const abs = isAbsolute(p) ? p : `${process.cwd()}${sep}${p}`;
  confine(box, abs, { what, box, strict: true });
  const at = inRealFolder(abs);
  return fileIn(dirname(at), basename(at), { what, box, real: true });
}
// Did scriptFile confine the paths it returns (through MCP)? They are real paths then, which the writers check again as
// they write (cache/writer.js writeFileExclusive real); a program's own paths are used as it gave them.
export const scriptFileReal = () => !!runBox();
// A name that becomes one segment of a path (a region's, a cache's): letters, digits, '.', '_' and '-', not '.' or '..'.
export const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;
export const isSafeSegment = s => typeof s === 'string' && s.length <= 128 && SAFE_SEGMENT.test(s) && s !== '.' && s !== '..';
