// Trusting a project: a styled dialog that lists exactly what the project runs (its commands, its scenes, its own
// plugins), says what trusting means, and trusts it on this machine (`daedala project trust <dir>`). The console opens
// it when the server refuses a project's code (409 project_untrusted or project_changed, with the review), and the
// project page's "Review and trust" button opens it. Never the browser's confirm().
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { run, setUntrustedHandler, type TrustReview } from '../lib/api';
import { invalidate } from '../lib/query';
import { cli } from '../lib/cli';
import { Modal } from './dialog';
import { ErrorNote, Icon } from './ui';

type Ask = (r: TrustReview) => Promise<boolean>;
const Ctx = createContext<Ask>(async () => false);
export const useTrust = () => useContext(Ctx);

// what to refresh once a project is trusted: everything the console shows of it
export const refreshTrusted = (dir: string) => invalidate('projects', `page:${dir}`, `card:${dir}`, `show:${dir}`, `plugins:${dir}`, `plugin:${dir}`, `graph:${dir}`, `params:${dir}`, `describe:${dir}`);

export function TrustHost({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ review: TrustReview; resolve: (v: boolean) => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const open = useRef(false);
  // projects whose dialog was put away this visit: a refusal does not ask again (the project page still offers it)
  const declined = useRef(new Set<string>());
  const ask = useCallback<Ask>(review => new Promise(resolve => {
    if (open.current) { resolve(false); return; }
    open.current = true; setErr(null);
    setState({ review, resolve });
  }), []);
  useEffect(() => {
    setUntrustedHandler(r => { if (!declined.current.has(r.dir)) void ask(r); });
    return () => setUntrustedHandler(() => {});
  }, [ask]);
  const done = (v: boolean) => {
    if (!state) return;
    if (!v) declined.current.add(state.review.dir); else declined.current.delete(state.review.dir);
    open.current = false; state.resolve(v); setState(null);
  };
  const trust = async () => {
    if (!state) return;
    setBusy(true); setErr(null);
    try {
      const e = await run<{ trusted: boolean }>(['project', 'trust', state.review.dir, '--yes'], { confirm: true });
      if (!e.result?.ok || !e.result.trusted) { setErr(e.result?.error ?? { code: 'not_trusted', message: 'The project was not trusted.' }); return; }
      refreshTrusted(state.review.dir);
      done(true);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const r = state?.review;
  return (
    <Ctx.Provider value={ask}>
      {children}
      <Modal open={!!state} onClose={() => done(false)} title={r ? `Trust ${r.name} on this machine?` : ''} wide cli={r ? cli(['project', 'trust', r.dir]) : undefined}
        footer={<>
          <button type="button" className="btn btn--secondary" onClick={() => done(false)}>Cancel</button>
          <button type="button" className="btn btn--primary" disabled={busy} onClick={trust}>{busy ? <Icon name="loader-circle" className="spin" /> : <Icon name="shield-check" />}Trust this project</button>
        </>}>
        {r && <TrustBody r={r} />}
        <ErrorNote error={err as never} title="Could not trust it" />
      </Modal>
    </Ctx.Provider>
  );
}

// What a project runs, as a person reads it before trusting it
export function TrustBody({ r }: { r: TrustReview }) {
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {r.state === 'changed'
        ? <p>{r.name} changed since you trusted it{r.at ? ` (${r.at.slice(0, 16).replace('T', ' ')})` : ''}: <strong>{changesText(r.changes)}</strong>. Until you trust it again, nothing of it runs here.</p>
        : <p>{r.name} is not trusted on this machine, so nothing of it runs here: not its scenes, not its own plugins, not the commands in its daedala.json. Trust it only if you know where it comes from.</p>}
      <p className="path mono">{r.dir}</p>
      {r.items.length ? (
        <ul className="list card" aria-label="What it runs">
          {r.items.map(i => (
            <li key={`${i.label}\u0000${i.value}`} className="row" style={{ alignItems: 'baseline' }}>
              <span style={{ minWidth: 140 }}>{i.label}{r.changes && (r.changes.added.includes(i.label) || r.changes.changed.includes(i.label)) ? <span className="warn"> (new)</span> : null}</span>
              <span className="mono grow" style={{ overflowWrap: 'anywhere' }}>{i.value}</span>
            </li>
          ))}
        </ul>
      ) : <p className="hint">It declares no commands, scenes or plugins.</p>}
      <p className="hint">Trusting it lets its scenes, its own plugins and these commands run here with your access to your files. A change to any of them later asks again.</p>
    </div>
  );
}

export const changesText = (c?: TrustReview['changes']) => (c ? (['added', 'removed', 'changed'] as const).map(k => (c[k].length ? `${k} ${c[k].join(', ')}` : '')).filter(Boolean).join('; ') || 'what it runs' : 'what it runs');
