// /open/<project> (what View opens, in a new tab): the page address serves a trusted project's built page and builds
// nothing itself, so this does what is needed first. It asks the console for a one-time ticket (POST /api/view-ticket);
// when the project is not trusted it shows what trusting it lets run; when the page is out of date it builds it (baking
// first when needed) and shows the build as it goes; then it goes on to the page address with the ticket. All of that
// only when View was clicked in this console (a one-time intent in this origin's storage: lib/page.ts); reached any other
// way (a link from another site, a typed address), it shows where the page stands and waits for its button.
// /view/<project>/ on the console's own address comes here too: pages are never served on the console's origin.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, getJson, isUntrusted, postJson, type TrustReview } from '../lib/api';
import { buildPage, pageState, takeOpenIntent, type PageBuild, type PageInfo, type Ticket } from '../lib/page';
import { useProjects } from '../lib/projects';
import { Mark } from '../App';
import { ErrorNote, Icon, Spinner } from '../components/ui';
import { TrustBody, useTrust } from '../components/trust';

type Phase = { kind: 'confirm'; info: PageInfo | null } | { kind: 'asking' } | { kind: 'building'; build?: PageBuild | null } | { kind: 'failed'; build: PageBuild | null; built: boolean }
  | { kind: 'untrusted'; review: TrustReview } | { kind: 'error'; error: { code?: string; message?: string; hint?: string } };

export function OpenView({ slug }: { slug: string }) {
  // clicked View in this console? (read once, then taken out of the address)
  const [intended] = useState(() => {
    const q = new URLSearchParams(location.search), ok = takeOpenIntent(slug, q.get('i'));
    if (q.has('i')) history.replaceState(null, '', location.pathname);
    return ok;
  });
  const [phase, setPhase] = useState<Phase>(intended ? { kind: 'asking' } : { kind: 'confirm', info: null });
  const projects = useProjects();
  const dir = projects.data?.find(p => p.slug === slug)?.dir ?? null;
  const ask = useTrust();
  const gone = useRef(false);
  useEffect(() => () => { gone.current = true; }, []);

  // poll the build until it ends, then ask again
  const follow = useCallback(async (d: string) => {
    for (;;) {
      await new Promise(r => setTimeout(r, 1000));
      if (gone.current) return null;
      let info: PageInfo;
      try { info = await getJson<PageInfo>(`/api/page?dir=${encodeURIComponent(d)}`); } catch { continue; }
      const b = info.build;
      if (b && ['baking', 'building'].includes(b.state)) { setPhase({ kind: 'building', build: b }); continue; }
      if (b?.state === 'failed') { setPhase({ kind: 'failed', build: b, built: !!info.page.built }); return null; }
      return true;
    }
  }, []);

  const go = useCallback(async ({ asIs = false, build = true }: { asIs?: boolean; build?: boolean } = {}) => {
    setPhase({ kind: 'asking' });
    let t: Ticket;
    try { t = await postJson<Ticket>('/api/view-ticket', { slug, ...(asIs ? { asIs: true } : {}) }, { trustDialog: false }); }
    catch (e) {
      if (gone.current) return;
      if (isUntrusted(e)) setPhase({ kind: 'untrusted', review: e.details.trust });
      else { const a = e as ApiError; setPhase({ kind: 'error', error: { code: a.code, message: a.message, hint: a.hint } }); }
      return;
    }
    if (gone.current) return;
    if (t.url) { location.replace(t.url); return; }
    if (!dir) { setPhase({ kind: 'error', error: { code: 'not_registered', message: `No registered project is called ${slug}.` } }); return; }
    // just built, and still out of date (the build touched a file beside dist): open it as it is, never build in a loop
    if (t.needsBuild && build === false && t.build?.state === 'done') { void go({ asIs: true }); return; }
    // a build that failed on the files it has now is not started again until asked
    if (t.needsBuild && t.build?.state === 'failed' && build !== true) { setPhase({ kind: 'failed', build: t.build, built: !!t.page?.built }); return; }
    if (t.needsBuild) {
      setPhase({ kind: 'building', build: null });
      try { await buildPage(dir); } catch (e) {
        if (isUntrusted(e)) setPhase({ kind: 'untrusted', review: e.details.trust });
        else { const a = e as ApiError; setPhase({ kind: 'error', error: { code: a.code, message: a.message, hint: a.hint } }); }
        return;
      }
    } else setPhase({ kind: 'building', build: t.build ?? null });
    if (await follow(dir)) void go({ build: false });
  }, [slug, dir, follow]);

  // once the project list says where the project is: go on at once when View was clicked here; otherwise only read where
  // the page stands (a GET), and wait for the button
  const started = useRef(false);
  useEffect(() => {
    if (started.current || (!projects.data && !projects.error)) return;
    started.current = true;
    if (intended) { void go({ build: true }); return; }
    if (dir) getJson<PageInfo>(`/api/page?dir=${encodeURIComponent(dir)}`).then(info => { if (!gone.current) setPhase(p => (p.kind === 'confirm' ? { kind: 'confirm', info } : p)); }).catch(() => {});
  }, [projects.data, projects.error, go, intended, dir]);

  const trust = async (review: TrustReview) => { if (await ask(review)) void go({ build: true }); };
  const name = projects.data?.find(p => p.slug === slug)?.title ?? slug;
  return (
    <main className="content" id="top" style={{ maxWidth: 680, margin: '0 auto', paddingTop: 72 }}>
      <div className="brand" style={{ padding: 0, marginBottom: 32 }}><Mark /><span>Daedala console</span></div>
      {phase.kind === 'confirm' && (() => {
        const s = phase.info?.page, needs = !!s?.viewable && !!s.canBuild && (!s.built || !!s.stale);
        return <>
          <h1>Open the page of {name}?</h1>
          <p className="lead" style={{ marginTop: 12, fontSize: 17, color: 'var(--soft)' }}>This was not opened with View in this console, so nothing happens until you say so.{needs ? ' Opening it builds the page first' + (s?.needsBake ? ', baking its data before that' : '') + ': its own commands run on this machine.' : ''}</p>
          {s && <p className="hint" style={{ marginTop: 12 }}>{pageState(s, phase.info?.build).text}</p>}
          <p style={{ marginTop: 20, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--primary" onClick={() => void go({ build: true })}><Icon name="external-link" />{needs ? (s?.needsBake ? 'Bake, build and open' : 'Build and open') : 'Open the page'}</button>
            <a className="btn btn--secondary" href={`/p/${encodeURIComponent(slug)}`}>Back to the project</a>
          </p>
        </>;
      })()}
      {phase.kind === 'asking' && <>
        <h1>Opening the page of {name}</h1>
        <p className="lead" style={{ marginTop: 12, fontSize: 17, color: 'var(--soft)' }}>Project pages open on an address of their own, apart from the console, so their scripts can never reach it. This browser gets a session for this page alone.</p>
        <div style={{ marginTop: 20 }}><Spinner label="Opening the page" /></div>
      </>}
      {phase.kind === 'building' && <>
        <h1>{name}: getting the page ready</h1>
        <p className="lead" style={{ marginTop: 12, fontSize: 17, color: 'var(--soft)' }}>{phase.build?.steps?.includes('bake') ? 'Baking its data, then building the page. A first bake can take a few minutes.' : 'Building the page: its files changed since the last build.'} The page opens here when it is ready; the console's job tray shows the same work, and can cancel it.</p>
        <div style={{ marginTop: 20 }} aria-live="polite"><Spinner label={phase.build?.state === 'baking' ? `Baking the data${phase.build.progress?.nodes ? ` (${phase.build.progress.done} of ${phase.build.progress.nodes} nodes)` : ''}` : 'Building the page'} /></div>
        {!!phase.build?.output?.length && <pre className="pre wrap" style={{ marginTop: 16, maxHeight: '40vh', overflow: 'auto' }} aria-label="What it prints">{phase.build.output.slice(-12).join('\n')}</pre>}
      </>}
      {phase.kind === 'failed' && <>
        <h1>{name}: the page could not be built</h1>
        <div style={{ marginTop: 20 }}><ErrorNote error={phase.build?.error ? { code: phase.build.error.code, message: phase.build.error.message, hint: phase.build.error.hint ?? undefined } : { code: 'build_failed', message: 'The build failed.' }} title="The build failed" /></div>
        {!!phase.build?.output?.length && <pre className="pre wrap" style={{ marginTop: 16, maxHeight: '40vh', overflow: 'auto' }} aria-label="What the build printed">{phase.build.output.slice(-20).join('\n')}</pre>}
        <p style={{ marginTop: 20, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn--primary" onClick={() => void go({ build: true })}><Icon name="hammer" />Try again</button>
          {phase.built && <button type="button" className="btn btn--secondary" onClick={() => void go({ asIs: true })}><Icon name="external-link" />Open the last build</button>}
          <a className="btn btn--secondary" href={`/p/${encodeURIComponent(slug)}`}>Back to the project</a>
        </p>
      </>}
      {phase.kind === 'untrusted' && <>
        <h1>{phase.review.name} is not trusted on this machine</h1>
        <div className="card card-pad" style={{ marginTop: 20 }}><TrustBody r={phase.review} /></div>
        <p style={{ marginTop: 20, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn--primary" onClick={() => void trust(phase.review)}><Icon name="shield-check" />Review and trust</button>
          <a className="btn btn--secondary" href={`/p/${encodeURIComponent(slug)}`}>Back to the project</a>
        </p>
      </>}
      {phase.kind === 'error' && <>
        <h1>Could not open the page of {name}</h1>
        <div style={{ marginTop: 20 }}><ErrorNote error={phase.error} title="The page did not open" /></div>
        <p style={{ marginTop: 20 }}><a className="btn btn--secondary" href={`/p/${encodeURIComponent(slug)}`}>Back to the project</a></p>
      </>}
    </main>
  );
}
