// Jobs the console started (cooks, bakes, tests, renders, plugin fetches): their live progress, the tray that lists them,
// cancelling, and what to refresh when one ends.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { cancelJob, getJson, jobEvents, startJob, type JobEvent, type JobView } from './api';
import { invalidate } from './query';
import { useToast } from './toast';

export type LiveJob = JobView & { lines: string[]; log: JobEvent[] };
type StartOpts = { cwd?: string; confirm?: boolean; kind?: string; label?: string; invalidate?: string[]; quiet?: boolean };
type Ctx = { jobs: LiveJob[]; start: (argv: string[], o?: StartOpts) => Promise<LiveJob>; cancel: (id: string) => Promise<void>; get: (id: string | null | undefined) => LiveJob | undefined; tray: boolean; setTray: (v: boolean) => void };
const C = createContext<Ctx>(null as unknown as Ctx);
export const useJobs = () => useContext(C);
export const useJob = (id: string | null | undefined) => useJobs().get(id);
const ENDED = ['done', 'failed', 'cancelled'];

export function JobsProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<LiveJob[]>([]);
  const [tray, setTray] = useState(false);
  const toast = useToast();
  const subs = useRef(new Map<string, () => void>());
  const waiters = useRef(new Map<string, ((j: LiveJob) => void)[]>());
  const opts = useRef(new Map<string, StartOpts>());
  const latest = useRef<LiveJob[]>([]);
  const finished = useRef(new Set<string>());
  latest.current = jobs;

  const patch = useCallback((id: string, fn: (j: LiveJob) => LiveJob) => setJobs(l => l.map(j => (j.id === id ? fn(j) : j))), []);

  // what happens when a job ends, however we learn of it (its event stream, or the poll)
  const finish = useCallback(async (id: string) => {
    if (finished.current.has(id)) return;
    finished.current.add(id);
    subs.current.get(id)?.(); subs.current.delete(id);
    let fresh: LiveJob | undefined;
    try { const v = (await getJson<{ job: JobView }>(`/api/jobs/${id}`)).job; patch(id, j => (fresh = { ...j, ...v })); } catch { /* keep what we have */ }
    fresh ??= latest.current.find(j => j.id === id);
    const o = opts.current.get(id);
    if (o?.invalidate?.length) invalidate(...o.invalidate);
    if (fresh && o && !o.quiet) {
      const err = fresh.result?.error;
      toast(fresh.state === 'done' ? { kind: 'ok', text: `Done: ${fresh.label}` } : fresh.state === 'cancelled' ? { kind: 'info', text: `Cancelled: ${fresh.label}` } : { kind: 'bad', text: `Failed: ${fresh.label}`, detail: err ? `${err.code}: ${err.message}` : undefined });
    }
    for (const w of waiters.current.get(id) ?? []) w(fresh!);
    waiters.current.delete(id);
  }, [patch, toast]);

  // live progress for at most two jobs at a time (a browser allows six connections to a host; the log stream and the
  // API need the rest); the others are polled
  const follow = useCallback((id: string) => {
    if (subs.current.has(id) || finished.current.has(id) || subs.current.size >= 2) return;
    const stop = jobEvents(id, e => {
      patch(id, j => {
        const n: LiveJob = { ...j };
        if (e.type === 'state' && e.state) n.state = e.state;
        if (e.type === 'log') { if (e.progress) n.progress = e.progress; n.log = [...j.log.slice(-400), e]; if (e.event?.run && !n.run) n.run = e.event.run; }
        if (e.type === 'output' && e.line) n.lines = [...j.lines.slice(-200), e.line];
        if (e.type === 'result') { n.result = e.result; n.code = e.code ?? null; n.ms = e.ms ?? null; }
        return n;
      });
    }, () => { subs.current.delete(id); finish(id); });
    subs.current.set(id, stop);
  }, [patch, finish]);

  // jobs started anywhere (another tab, this one before a reload): listed by polling, followed while they run
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { jobs: list } = await getJson<{ jobs: JobView[] }>('/api/jobs');
        setJobs(cur => {
          const byId = new Map(cur.map(j => [j.id, j]));
          return list.map(v => { const had = byId.get(v.id); return had ? { ...had, ...(subs.current.has(v.id) ? { state: had.state, progress: had.progress } : v) } : { ...v, lines: [], log: [] }; });
        });
        for (const v of list) {
          if (!ENDED.includes(v.state)) follow(v.id);
          else if (opts.current.has(v.id) && !finished.current.has(v.id)) finish(v.id);
        }
      } catch { /* signed out, or the console stopped */ }
      t = setTimeout(poll, latest.current.some(j => !ENDED.includes(j.state)) ? 2000 : 8000);
    };
    poll();
    return () => { clearTimeout(t); for (const s of subs.current.values()) s(); subs.current.clear(); };
  }, [follow, finish]);

  const start = useCallback(async (argv: string[], o: StartOpts = {}) => {
    const { job } = await startJob(argv, { cwd: o.cwd, confirm: o.confirm, kind: o.kind, label: o.label });
    const live: LiveJob = { ...job, lines: [], log: [] };
    opts.current.set(job.id, o);
    setJobs(l => [live, ...l.filter(j => j.id !== job.id)]);
    const done = new Promise<LiveJob>(res => waiters.current.set(job.id, [...(waiters.current.get(job.id) ?? []), res]));
    follow(job.id);
    return Object.assign(live, { done }) as LiveJob & { done: Promise<LiveJob> };
  }, [follow]);

  const cancel = useCallback(async (id: string) => { try { await cancelJob(id); patch(id, j => ({ ...j, state: 'cancelling' })); } catch (e) { toast({ kind: 'bad', text: 'Could not cancel', detail: String((e as Error).message) }); } }, [patch, toast]);
  const get = useCallback((id: string | null | undefined) => (id ? jobs.find(j => j.id === id) : undefined), [jobs]);
  return <C.Provider value={{ jobs, start, cancel, get, tray, setTray }}>{children}</C.Provider>;
}

// start a job and wait for it to end
export async function runJob(start: Ctx['start'], argv: string[], o?: StartOpts): Promise<LiveJob> {
  const j = await start(argv, o) as LiveJob & { done: Promise<LiveJob> };
  return j.done;
}
