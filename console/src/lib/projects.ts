// The registry as the console shows it: `daedala project list`, with a short slug per project for its URLs. A
// repository's git worktrees come under their main checkout, as branches with slugs of their own (name@branch).
import { runOk, getJson } from './api';
import { useQuery } from './query';

export type Worktree = { dir: string; name: string; title?: string; branch: string | null; missing: boolean; manifest: boolean; registered: boolean };
export type Project = {
  dir: string; name: string; title?: string; added?: string; via?: string; missing: boolean; manifest: boolean; problems?: { path: string; message: string }[]; slug: string;
  git?: { branch: string | null; worktree: boolean; main?: string }; worktrees?: Worktree[];
  variantOf?: string; branch?: string | null;
  kind?: string;   // 'example': one of Daedala's own examples
  trust?: 'trusted' | 'untrusted' | 'changed' | 'builtin';   // whether its code may run here (project/trust.js)
};
export type Session = { userHome?: string; version: string; daedala: { dir: string; version: string }; home: string; pid: number; port: number; mode: 'local' | 'server'; listen: string; publicUrl: string | null; allowHosts: string[]; token: string; device: Device | null; jobs: number;
  view?: { port: number | null; origin: string | null; publicUrl: string | null } };
export type Device = { id: string; name: string; created: string; lastSeen: string; ip: string | null; via: 'pair' | 'link'; current?: boolean };

function hash(s: string) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36).slice(0, 5); }
const branchSlug = (b: string | null, dir: string) => (b ?? hash(dir)).replace(/[^A-Za-z0-9._-]+/g, '-');
export function withSlugs(list: Omit<Project, 'slug'>[]): Project[] {
  const counts = new Map<string, number>();
  for (const p of list) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  const out: Project[] = [];
  for (const p of list) {
    const slug = (counts.get(p.name) ?? 0) > 1 ? `${p.name}--${hash(p.dir)}` : p.name;
    out.push({ ...p, slug });
    for (const w of p.worktrees ?? []) out.push({ dir: w.dir, name: w.name, title: w.title, missing: w.missing, manifest: w.manifest, slug: `${slug}@${branchSlug(w.branch, w.dir)}`, variantOf: slug, branch: w.branch, git: { branch: w.branch, worktree: true, main: p.dir } });
  }
  return out;
}
// every project and branch; the Projects page and the sidebar show the main checkouts (no variantOf)
export function useProjects() {
  return useQuery<Project[]>('projects', async () => withSlugs((await runOk<{ projects: Omit<Project, 'slug'>[] }>(['project', 'list'])).projects));
}
export function useProject(slug: string | undefined) {
  const q = useProjects();
  return { ...q, project: slug ? q.data?.find(p => p.slug === slug) : undefined };
}
export const useSession = () => useQuery<Session>('session', () => getJson<Session>('/api/session'), { staleMs: 60000 });
