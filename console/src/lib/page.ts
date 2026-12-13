// A project's page, served by the console on its page address (/view/<project>/): where its build stands, building it,
// and the link that opens it (through /open/<project>, which builds it first when it needs it, then hands this browser a
// one-time ticket for that page). The page address itself never builds anything.
import { getJson, postJson, type JobProgress, type TrustReview } from './api';
import { invalidate, peek, useQuery } from './query';
import type { Project } from './projects';

export type PageStatus = {
  viewable: boolean; reason?: string; message?: string; hint?: string; build?: string | null; dist?: string; entry?: string;
  built?: string | null; newest?: string | null; newestFile?: string | null; stale?: boolean; canBuild?: boolean; needsBake?: boolean; bakes?: number;
  outputs?: { declared: number; found: number };
};
export type PageBuild = {
  state: 'baking' | 'building' | 'done' | 'failed'; step: string; steps: string[]; started: string; ended: string | null;
  error: { code: string; message: string; hint?: string | null } | null; job: string | null; jobs: string[]; progress: JobProgress | null; output: string[];
};
export type PageInfo = { ok: true; slug: string | null; page: PageStatus; build: PageBuild | null; url: string | null; served: boolean; trust?: TrustReview };
// what /api/view-ticket answers: a one-time link, or what is needed first
export type Ticket = { ok: true; url?: string; needsBuild?: boolean; building?: boolean; page?: PageStatus; build?: PageBuild | null };

export const pageKey = (dir: string) => `page:${dir}`;
export const isBusy = (b?: PageBuild | null) => !!b && (b.state === 'baking' || b.state === 'building');
export function usePage(p: Pick<Project, 'dir' | 'missing'>) {
  const key = p.missing ? null : pageKey(p.dir);
  const busy = isBusy(key ? peek<PageInfo>(key)?.build : null);
  return useQuery<PageInfo>(key, () => getJson<PageInfo>(`/api/page?dir=${encodeURIComponent(p.dir)}`), { staleMs: 5000, refreshMs: busy ? 1500 : 20000 });
}
export async function buildPage(dir: string, bake?: boolean) {
  const r = await postJson<{ ok: true; build: PageBuild; cli: string }>('/api/page/build', { dir, ...(bake !== undefined ? { bake } : {}) });
  invalidate(pageKey(dir));
  return r;
}
// the console's own address for opening a page: it builds the page first when it needs it, asks for a one-time link and
// goes on to the page address
export const openHref = (slug: string, intent?: string) => `/open/${encodeURIComponent(slug)}${intent ? `?i=${encodeURIComponent(intent)}` : ''}`;

// What says View was clicked in this console, not reached by a link from elsewhere: a one-time nonce in this origin's
// storage (which no other site can write), good for a minute. Without it, /open/<project> builds and opens nothing until
// someone presses its button (a page another site navigates a tab to must not bake, build or sign in to a page).
const INTENT = (slug: string) => `daedala.open.${slug}`;
export function markOpenIntent(slug: string, now = Date.now()): string {
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  const nonce = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  try { localStorage.setItem(INTENT(slug), JSON.stringify({ nonce, exp: now + 60_000 })); } catch { /* storage off: the button asks */ }
  return nonce;
}
export function takeOpenIntent(slug: string, nonce: string | null, now = Date.now()): boolean {
  let v: { nonce?: string; exp?: number } | null = null;
  try { v = JSON.parse(localStorage.getItem(INTENT(slug)) ?? 'null'); localStorage.removeItem(INTENT(slug)); } catch { return false; }
  return !!nonce && !!v && v.nonce === nonce && typeof v.exp === 'number' && v.exp > now;
}
// a View link: the intent is made as it is clicked
export const viewClick = (slug: string) => (e: { currentTarget: HTMLAnchorElement }) => { e.currentTarget.href = openHref(slug, markOpenIntent(slug)); };

// a line for where the page stands
export function pageState(s?: PageStatus, b?: PageBuild | null): { text: string; tone: 'ok' | 'warn' | 'info' | 'bad' | 'muted' } {
  if (!s) return { text: ' ', tone: 'muted' };
  if (!s.viewable) return { text: s.message ?? 'No page to show.', tone: 'muted' };
  if (b?.state === 'baking') return { text: 'Baking its data for the page…', tone: 'info' };
  if (b?.state === 'building') return { text: 'Building the page…', tone: 'info' };
  if (b?.state === 'failed') return { text: b.error?.message ?? 'The last build failed.', tone: 'bad' };
  if (!s.built) return s.canBuild ? { text: s.needsBake ? 'Not built yet: View bakes its data, then builds it (the first time takes a few minutes).' : 'Not built yet: View builds it first.', tone: 'warn' } : { text: 'Not built, and daedala.json has no page.build.', tone: 'bad' };
  if (s.stale) return { text: `Out of date (${s.newestFile ?? 'a file'} changed): View builds it again first.`, tone: 'warn' };
  return { text: 'Built and up to date.', tone: 'ok' };
}
