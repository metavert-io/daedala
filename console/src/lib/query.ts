// A small cache for the API's answers: one entry per key, shared by every view that asks, refreshed on demand.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

type Entry = { data?: unknown; error?: unknown; promise?: Promise<unknown>; at: number; fn?: () => Promise<unknown>; subs: Set<() => void> };
const cache = new Map<string, Entry>();
const entry = (k: string) => { let e = cache.get(k); if (!e) { e = { at: 0, subs: new Set() }; cache.set(k, e); } return e; };
const notify = (e: Entry) => { for (const s of e.subs) s(); };

function load(key: string, fn: () => Promise<unknown>) {
  const e = entry(key);
  e.fn = fn;
  if (e.promise) return e.promise;
  e.promise = fn().then(d => { e.data = d; e.error = undefined; }, err => { e.error = err; }).finally(() => { e.promise = undefined; e.at = Date.now(); notify(e); });
  notify(e);
  return e.promise;
}

// Refresh every entry whose key starts with one of the prefixes (the views that show it fetch again).
export function invalidate(...prefixes: string[]) {
  for (const [k, e] of cache) if (prefixes.some(p => k.startsWith(p)) && e.fn) { e.at = 0; if (e.subs.size) load(k, e.fn); }
}
export function peek<T>(key: string): T | undefined { return cache.get(key)?.data as T | undefined; }

export function useQuery<T>(key: string | null, fn: () => Promise<T>, { staleMs = 15000, refreshMs }: { staleMs?: number; refreshMs?: number } = {}) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const subscribe = useCallback((cb: () => void) => { if (!key) return () => {}; const e = entry(key); e.subs.add(cb); return () => { e.subs.delete(cb); }; }, [key]);
  const snap = useCallback(() => (key ? cache.get(key) : undefined), [key]);
  const e = useSyncExternalStore(subscribe, snap);
  const [, force] = useState(0);
  useEffect(() => {
    if (!key) return;
    const en = entry(key);
    if (!en.at || Date.now() - en.at > staleMs) load(key, () => fnRef.current()).then(() => force(x => x + 1));
    if (!refreshMs) return;
    const t = setInterval(() => { if (!document.hidden) load(key, () => fnRef.current()); }, refreshMs);
    return () => clearInterval(t);
  }, [key, staleMs, refreshMs]);
  const refresh = useCallback(() => (key ? load(key, () => fnRef.current()) : Promise.resolve()), [key]);
  return { data: e?.data as T | undefined, error: e?.error as (Error & { code?: string; hint?: string }) | undefined, loading: !!e?.promise && e?.data === undefined, refreshing: !!e?.promise, refresh };
}
