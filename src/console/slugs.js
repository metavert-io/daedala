// The short names the console uses for projects in its URLs (/p/<slug>, /view/<slug>/): a project's name, or
// name--<hash of its folder> when several registered projects share a name; a git worktree is <main's slug>@<branch>.
// The app computes the same (console/src/lib/projects.ts); `daedala view` prints links with them.
import { listProjects } from '../project/registry.js';

export function slugHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36).slice(0, 5); }
const branchSlug = (b, dir) => (b ?? slugHash(dir)).replace(/[^A-Za-z0-9._-]+/g, '-');

// [{ slug, dir, name, title?, kind?, missing, worktree?: true, main?: dir }] for every registered project and its worktrees
export function projectSlugs(list = listProjects()) {
  const counts = new Map();
  for (const p of list) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  const out = [];
  for (const p of list) {
    const slug = (counts.get(p.name) ?? 0) > 1 ? `${p.name}--${slugHash(p.dir)}` : p.name;
    out.push({ slug, dir: p.dir, name: p.name, ...(p.title ? { title: p.title } : {}), ...(p.kind ? { kind: p.kind } : {}), missing: !!p.missing });
    for (const w of p.worktrees ?? []) out.push({ slug: `${slug}@${branchSlug(w.branch, w.dir)}`, dir: w.dir, name: w.name, ...(w.title ? { title: w.title } : {}), missing: !!w.missing, worktree: true, main: p.dir });
  }
  return out;
}

export const findSlug = (slug, list) => (list ?? projectSlugs()).find(p => p.slug === slug) ?? null;
