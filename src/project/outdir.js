// Where an op that writes files (machine, liquid's cache, cache) may write them: a folder its scene named, relative to the
// scene's file (or the working folder), looked at where it really is (confine: links followed) and kept inside the
// scene's project (the folder holding daedala.json above it, else the scene's own folder) and, through MCP, inside the
// server's root. Returns { root (the folder it must stay in), dir (the real path, to write in) }.
import { dirname, isAbsolute, resolve } from 'node:path';
import { confine } from './confine.js';
import { findProjectRoot } from './manifest.js';

export function opBase(ctx) {
  const base = ctx?.graph?.file ? dirname(ctx.graph.file) : process.cwd();
  return { base, root: findProjectRoot(base) ?? base };
}
export function opOutDir(ctx, path, what = 'The output folder') {
  const { base, root } = opBase(ctx), abs = isAbsolute(String(path)) ? String(path) : resolve(base, String(path));
  return { root, dir: confine(root, abs, { what }) };
}
// A name that becomes one segment of a path (a region's, a cache's): letters, digits, '.', '_' and '-', not '.' or '..'.
export const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;
export const isSafeSegment = s => typeof s === 'string' && s.length <= 128 && SAFE_SEGMENT.test(s) && s !== '.' && s !== '..';
