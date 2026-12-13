// The console's API: POST /api/run { argv } mirrors the CLI one to one (the result is the CLI's --json object), jobs
// stream their progress, and a few composites serve the views.
//
// The session is two halves: a cookie the browser keeps (HttpOnly), and a key this app keeps in its own storage and sends
// as the x-daedala-key header. A cookie belongs to a host name, not a port, so every other server on localhost receives
// the console's cookie; the key belongs to this origin alone, and only this app's code adds it. Every request to the API
// goes through apiFetch for that reason (event streams too: EventSource cannot send a header, so streams are read with
// fetch).
export type DaedalaCopy = { dir: string; version: string | null; own: boolean };
export type CliError = { code: string; message: string; hint?: string; node?: string; op?: string; details?: unknown };
export type Envelope<T = any> = { ok: boolean; code: number; result: T & { ok: boolean; error?: CliError }; via: 'in-process' | 'process'; run?: string | null; job?: string; ms: number; daedala: DaedalaCopy; cli: string };
// A project's trust (project/trust.js): what it runs, and whether this machine lets it
export type TrustItem = { kind: string; label: string; value: string };
export type TrustReview = { dir: string; name: string; state: 'untrusted' | 'changed' | 'trusted' | 'builtin'; trusted: boolean; items: TrustItem[]; at?: string; via?: string; changes?: { added: string[]; removed: string[]; changed: string[] } };

export class ApiError extends Error {
  code: string; hint?: string; status: number; details?: any;
  constructor(status: number, code: string, message: string, hint?: string, details?: unknown) { super(message); this.status = status; this.code = code; this.hint = hint; this.details = details; }
}

// ------------------------------------------------------------------ the key
const KEY = 'daedala.key';
export function sessionKey(): string | null { try { return localStorage.getItem(KEY); } catch { return null; } }
export function setSessionKey(k: string | null) { try { if (k) localStorage.setItem(KEY, k); else localStorage.removeItem(KEY); } catch { /* storage off: signed in for this page only */ } }
export const authHeaders = (h: HeadersInit = {}): Record<string, string> => {
  const out: Record<string, string> = {};
  new Headers(h).forEach((v, k) => { out[k] = v; });
  const k = sessionKey();
  if (k) out['x-daedala-key'] = k;
  return out;
};
// fetch() for the API: the cookie, and the key
export const apiFetch = (path: string, init: RequestInit = {}) => fetch(path, { credentials: 'same-origin', ...init, headers: authHeaders(init.headers ?? {}) });

let onSignedOut: () => void = () => {};
export const setSignedOutHandler = (fn: () => void) => { onSignedOut = fn; };
const signedOut = () => { setSessionKey(null); onSignedOut(); };

// A project's code was refused because it is not trusted here: the trust dialog (TrustHost) asks
let onUntrusted: (r: TrustReview) => void = () => {};
export const setUntrustedHandler = (fn: (r: TrustReview) => void) => { onUntrusted = fn; };
export const isUntrusted = (e: unknown): e is ApiError & { details: { trust: TrustReview } } => !!e && typeof e === 'object' && ['project_untrusted', 'project_changed'].includes((e as ApiError).code) && !!(e as ApiError).details?.trust;

// trustDialog: a refusal for trust opens the dialog; signIn: a sign-in attempt, whose 401 (a wrong code) leaves any
// session this browser has alone
type Opts = { trustDialog?: boolean; signIn?: boolean };
async function request<T>(path: string, init: RequestInit = {}, { trustDialog = true, signIn = false }: Opts = {}): Promise<T> {
  const r = await apiFetch(path, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string> ?? {}) } });
  let j: any = null;
  try { j = await r.json(); } catch { /* not JSON */ }
  if (r.status === 401 && !signIn) signedOut();
  if (!r.ok) {
    const e = new ApiError(r.status, j?.error?.code ?? `http_${r.status}`, j?.error?.message ?? r.statusText, j?.error?.hint, j?.error?.details);
    if (trustDialog && isUntrusted(e)) onUntrusted(e.details.trust);
    throw e;
  }
  return j as T;
}

export const getJson = <T = any>(path: string, o?: Opts) => request<T>(path, {}, o);
export const postJson = <T = any>(path: string, body: unknown, o?: Opts) => request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) }, o);

// Sign in with a pairing code, or a one-time link's code: the answer holds the key, once
export async function pair(code: string) {
  const r = await postJson<{ ok: true; key: string; device: unknown }>('/api/pair', { code }, { signIn: true });
  setSessionKey(r.key);
  return r;
}
export async function signOut() {
  await postJson('/api/logout', {}).catch(() => {});
  setSessionKey(null);
}
// A one-time sign-in link (`daedala console url`): http://host:port/#signin=<code>. The code is taken out of the address
// at once (so it stays in no history entry) and returned, or null.
export function takeSigninCode(loc: { hash: string; pathname: string; search: string } = location, replace: (url: string) => void = u => history.replaceState(null, '', u)): string | null {
  const m = /^#signin=([A-Za-z0-9_-]{20,128})$/.exec(loc.hash);
  if (!m) return null;
  replace(loc.pathname + loc.search);
  return m[1];
}

// Run a command line; resolves with the envelope even when the command failed (result.ok false, result.error).
export function run<T = any>(argv: string[], opts: { cwd?: string; confirm?: boolean; isolate?: boolean } = {}) {
  return postJson<Envelope<T>>('/api/run', { argv, ...opts });
}
// Run a command line and give its result, throwing the CLI's error when it failed.
export async function runOk<T = any>(argv: string[], opts: { cwd?: string; confirm?: boolean } = {}): Promise<T & { ok: true }> {
  const e = await run<T>(argv, opts);
  if (!e.result?.ok) {
    const err = e.result?.error, a = new ApiError(200, err?.code ?? 'failed', err?.message ?? 'The command failed.', err?.hint, err?.details);
    if (isUntrusted(a)) onUntrusted(a.details.trust);
    throw a;
  }
  return e.result as T & { ok: true };
}

export type JobState = 'queued' | 'running' | 'cancelling' | 'done' | 'failed' | 'cancelled';
export type JobProgress = { cooks: number; nodes: number; done: number; cached: number; failed: number; graph: string | null; node: string | null };
export type JobView = { id: string; argv: string[]; label: string; kind: string; cwd: string | null; root: string | null; daedala: DaedalaCopy | null; state: JobState; created: string; started: string | null; ended: string | null; ms: number | null; pid: number | null; run: string | null; progress: JobProgress; code: number | null; result?: any };
export type JobEvent = { seq: number; t: number; type: 'state' | 'log' | 'output' | 'result'; state?: JobState; event?: LogEvent; progress?: JobProgress; line?: string; result?: any; code?: number; ms?: number };

export const startJob = (argv: string[], opts: { cwd?: string; confirm?: boolean; kind?: string; label?: string } = {}) => postJson<{ ok: true; job: JobView; cli: string }>('/api/jobs', { argv, ...opts });
export const cancelJob = (id: string) => postJson<{ ok: true; cancelled: boolean; job: JobView }>(`/api/jobs/${id}/cancel`, {});

// ------------------------------------------------------------------ server-sent events, read with fetch
export type SseEvent = { event: string; data: string; id?: string };
// Complete events in a text/event-stream buffer, and what is left of it (an event not finished yet). Comments (': ...')
// and 'retry:' lines are skipped; several data lines join with a newline.
export function parseSse(buffer: string): { events: SseEvent[]; rest: string } {
  const text = buffer.replace(/\r\n?/g, '\n'), events: SseEvent[] = [];
  let at = 0, k: number;
  while ((k = text.indexOf('\n\n', at)) >= 0) {
    const block = text.slice(at, k);
    at = k + 2;
    let event = 'message', id: string | undefined;
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const c = line.indexOf(':'), field = c < 0 ? line : line.slice(0, c), value = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '');
      if (field === 'event') event = value; else if (field === 'data') data.push(value); else if (field === 'id') id = value;
    }
    if (data.length) events.push({ event, data: data.join('\n'), ...(id !== undefined ? { id } : {}) });
  }
  return { events, rest: text.slice(at) };
}

// Read an event stream until stop() is called. When it drops, next(lastId) says where to read again (null: stop), after
// retryMs. A 401 signs out; another answer that is not 200 ends it (onFail).
export function eventStream(path: string, on: (e: SseEvent) => void, { next = () => path, retryMs = 2000, onOpen, onDrop, onFail }: { next?: (lastId?: string) => string | null; retryMs?: number; onOpen?: () => void; onDrop?: () => void; onFail?: (status: number) => void } = {}): () => void {
  let stopped = false, ac: AbortController | null = null, lastId: string | undefined;
  const read = async (url: string): Promise<'drop' | 'end'> => {
    ac = new AbortController();
    try {
      const r = await apiFetch(url, { signal: ac.signal, headers: { accept: 'text/event-stream' } });
      if (r.status === 401) { signedOut(); return 'end'; }
      if (!r.ok || !r.body) { if (r.status >= 500) return 'drop'; onFail?.(r.status); return 'end'; }
      onOpen?.();
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done || stopped) break;
        const p = parseSse(buf + dec.decode(value, { stream: true }));
        buf = p.rest;
        for (const e of p.events) { if (e.id !== undefined) lastId = e.id; on(e); if (stopped) return 'end'; }
      }
    } catch { /* dropped, or stopped */ }
    return 'drop';
  };
  (async () => {
    let url: string | null = path;
    while (url && !stopped) {
      if (await read(url) === 'end' || stopped) return;
      onDrop?.();
      url = next(lastId);
      if (url) await new Promise(res => setTimeout(res, retryMs));
    }
  })();
  return () => { stopped = true; ac?.abort(); };
}

// A job's events (replayed, then live) until it ends. Returns a function that stops listening. After a drop it reads
// again from the last event it had.
export function jobEvents(id: string, onEvent: (e: JobEvent) => void, onEnd?: (state: JobState) => void): () => void {
  let ended = false;
  const base = `/api/jobs/${encodeURIComponent(id)}/events`;
  const stop = eventStream(base, e => {
    if (e.event === 'job') { try { onEvent(JSON.parse(e.data)); } catch { /* skip */ } }
    else if (e.event === 'end') { ended = true; let st: JobState = 'done'; try { st = JSON.parse(e.data).state; } catch { /* done */ } onEnd?.(st); stop(); }
  }, { next: last => (ended ? null : `${base}?after=${encodeURIComponent(last ?? '0')}`), onFail: () => { if (!ended) { ended = true; onEnd?.('failed'); } } });
  return stop;
}

export type LogEvent = { ts: string; type: string; run: string; source: string; pid?: number; agent?: string; command?: string; graph?: string; node?: string; op?: string; key?: string; cached?: false | 'memory' | 'disk'; ms?: number; points?: number; prims?: number; bytes?: number; ok?: boolean; known?: string; checks?: { expect: string; ok: boolean }[]; values?: Record<string, unknown>; error?: CliError & { pointer?: string }; cooked?: number; nodes?: number | { node: string; key: string }[]; targets?: string[]; force?: boolean; bake?: string; run_cmd?: string; exit?: number; outputs?: { count: number; bytes: number; written: number }; file?: string; asserts?: { passed: number; failed: number; known: number }; [k: string]: unknown };

// The project logs, live. Returns a function that stops it; onState says whether the stream is connected.
export function logStream(dirs: string[], onEvent: (dir: string, e: LogEvent) => void, onState?: (live: boolean) => void): () => void {
  const q = dirs.map(d => `dir=${encodeURIComponent(d)}`).join('&');
  const stop = eventStream(`/api/log/stream?${q}`, e => {
    if (e.event === 'ready') onState?.(true);
    else if (e.event === 'log') { try { const d = JSON.parse(e.data); onEvent(d.dir, d.event); } catch { /* skip */ } }
  }, { onDrop: () => onState?.(false), onFail: () => onState?.(false) });
  return () => { stop(); onState?.(false); };
}
