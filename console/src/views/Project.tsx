import { useState } from 'react';
import { runOk } from '../lib/api';
import { invalidate, useQuery } from '../lib/query';
import { type Project, useSession } from '../lib/projects';
import { runJob, useJobs } from '../lib/jobs';
import { Link } from '../lib/router';
import { cli, quote } from '../lib/cli';
import { useTrust } from '../components/trust';
import type { TrustReview } from '../lib/api';
import { ago, bytes, count, home, ms, plural } from '../lib/format';
import { Action, Badge, CopyCli, Empty, ErrorNote, Icon, Source, Spinner, Stat } from '../components/ui';
import { JobProgress } from '../components/JobTray';
import { Thumb, useCard, useShow, type ProjectShow } from './Projects';
import { useProjects } from '../lib/projects';
import { usePlugins } from './Plugins';
import { buildPage, isBusy, openHref, pageState, usePage, viewClick, type PageInfo } from '../lib/page';
import { useToast } from '../lib/toast';

type OutputFile = { file: string; status: 'ok' | 'changed' | 'missing' | 'modified'; graph: string | string[] | null; nodes: { node: string | null; key: string | null }[]; ts: string; run: string; source: string; agent?: string; bytes: number | null; note?: string };
export const base = (p: Project) => `/p/${encodeURIComponent(p.slug)}`;

export function ProjectView({ project: p }: { project: Project }) {
  const show = useShow(p.dir, !p.missing);
  const card = useCard(p.dir);
  const session = useSession();
  const s = show.data;
  const homeDir = session.data?.userHome;
  const page = usePage(p);
  const viewable = !!page.data?.page.viewable && !!page.data.url;
  if (p.missing) return <main className="content" id="top"><h1>{p.title ?? p.name}</h1><div style={{ marginTop: 24 }}><ErrorNote error={{ code: 'missing', message: `${p.dir} is gone.`, hint: 'Remove it from the registry on the Projects page, or put the folder back.' }} /></div></main>;
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <h1>{s?.title ?? p.title ?? p.name}</h1>
          {s?.description && <p className="lead">{s.description}</p>}
          <div className="path" style={{ marginTop: 8 }}>{home(p.dir, homeDir)}</div>
          {card.data && s && <p className="hint" style={{ marginTop: 8 }}>Cooks with Daedala {card.data.daedala.version ?? '?'} {card.data.daedala.own ? '(this console\'s copy)' : <>from <span className="mono">{home(card.data.daedala.dir, homeDir)}</span> (the project's node_modules)</>}{s.daedala?.want ? <>; it asks for <span className="mono">{s.daedala.want}</span> {s.daedala.ok ? <span className="ok">(satisfied)</span> : <span className="warn">(not satisfied by {s.daedala.have})</span>}</> : null}.</p>}
        </div>
        <div className="actions">
          {viewable && <a className="btn btn--primary" href={openHref(p.slug)} onClick={viewClick(p.slug)} target="_blank" rel="noopener"><Icon name="external-link" />View the page</a>}
          <Link className={`btn ${viewable ? 'btn--secondary' : 'btn--primary'}`} to={`${base(p)}/graph`}><Icon name="workflow" />Open the graph</Link>
          <CopyCli text={cli(['project', 'show', p.dir])} />
        </div>
      </div>
      {p.variantOf && <VariantNote p={p} />}
      {card.data?.trust && !card.data.trust.trusted && <TrustNote review={card.data.trust} />}
      <ErrorNote error={show.error} title="Could not read the project" />
      {!s && !show.error && <Spinner />}
      {s && <>
        {s.problems && <div style={{ marginBottom: 24 }}><ErrorNote error={{ code: 'bad_manifest', message: s.problems.map(x => `${x.path ? `${x.path}: ` : ''}${x.message}`).join('; '), hint: 'Fix daedala.json; schema/daedala.schema.json describes it.' }} title="daedala.json has problems" /></div>}
        {!s.manifest && <div className="note warn" style={{ marginBottom: 24 }}><Icon name="triangle-alert" /><div>This folder has no daedala.json, so the console knows only its folder. <span className="action"><code>daedala init --manifest {p.dir}</code><CopyCli text={cli(['init', '--manifest', p.dir])} /></span> writes one from its package.json.</div></div>}
        <div className="stats">
          <Stat k="Scenes" v={count(s.scenes.length)} d={`${plural(s.graphs.length, 'graph')} cooked`} />
          <Stat k="Last cook" v={s.activity.lastCook ? ago(s.activity.lastCook.ts) : 'never'} d={s.activity.lastCook ? <span className={s.activity.lastCook.ok ? '' : 'bad'}>{s.activity.lastCook.graph} {s.activity.lastCook.ok ? 'ok' : 'failed'}, {ms(s.activity.lastCook.ms)}</span> : ' '} />
          <Stat k="Checks" v={card.data?.card.checks.total ? `${card.data.card.checks.passed}/${card.data.card.checks.total}` : '–'} d={card.data?.card.checks.failed ? <span className="bad">{card.data.card.checks.failed} failing</span> : card.data?.card.checks.known ? `${card.data.card.checks.known} known failure${card.data.card.checks.known > 1 ? 's' : ''}` : card.data?.card.checks.total ? 'all passing' : 'none run yet'} />
          <Stat k="Cache" v={bytes(s.cache.bytes)} d={plural(s.cache.entries, 'entry', 'entries')} />
          <Stat k="Outputs" v={count(s.outputs.count)} d={`${bytes(s.outputs.bytes)}, ${s.recorded} recorded`} />
        </div>

        {page.data?.page.viewable && <PageSection p={p} info={page.data} />}

        <section className="section" aria-labelledby="scenes-h">
          <div className="section-head"><h2 id="scenes-h">Scenes</h2><span className="hint">{(s.manifest?.scenes ?? []).join(', ')}</span></div>
          {s.scenes.length ? <ul className="list panel">{s.scenes.map(sc => <SceneRow key={sc} p={p} scene={sc} />)}</ul> : <Empty title="No scenes match the manifest's globs" />}
        </section>

        <section className="section" aria-labelledby="bakes-h">
          <div className="section-head"><h2 id="bakes-h">Bakes</h2></div>
          {s.bakes.length ? <div className="grid">{s.bakes.map(b => <BakeCard key={b.name} p={p} bake={b} last={s.activity.lastBake} />)}</div> : <Empty title="No bakes in daedala.json">A bake is a script that writes the page's data: <code>{'"bakes": [{ "name": "bake", "run": "node bake.mjs", "outputs": ["web/public/data/**"] }]'}</code></Empty>}
        </section>

        <Outputs p={p} homeDir={homeDir} />

        <section className="section grid grid-3" aria-label="Params, page and plugins">
          <div className="panel">
            <div className="panel-head"><h3>Params</h3><Link className="text-btn" to={`${base(p)}/params`}>Edit params</Link></div>
            <div className="panel-body">
              <p className="hint">{s.params.file}{s.params.exists ? `: ${plural(Object.keys(s.params.values).length, 'value')} set` : ': none set (the scenes use their defaults)'}</p>
              {s.params.exists && <dl className="kv" style={{ marginTop: 12 }}>{Object.entries(s.params.values).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt className="mono">{k}</dt><dd className="mono">{JSON.stringify(v)}</dd></div>)}</dl>}
            </div>
          </div>
          <div className="panel">
            <div className="panel-head"><h3>Page</h3></div>
            <div className="panel-body">
              {Object.keys(s.page).length ? <dl className="kv">{Object.entries(s.page).map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{/^https?:\/\//.test(v) ? <a className="link mono" href={v} target="_blank" rel="noreferrer noopener">{v}</a> : <span className="action"><span className="mono">{v}</span><CopyCli text={`cd ${quote(p.dir)} && ${v}`} label="Copy the command" /></span>}</dd></div>
              ))}</dl> : <p className="hint">No page in daedala.json.</p>}
            </div>
          </div>
          <PluginsPanel p={p} />
        </section>

        <ThumbnailSection p={p} s={s} />

        <section className="section" aria-labelledby="manifest-h">
          <div className="section-head"><h2 id="manifest-h">daedala.json</h2><CopyCli text={`cat ${quote(`${p.dir}/daedala.json`)}`} label="Copy the command" /></div>
          {s.manifest ? <pre className="pre wrap">{JSON.stringify(s.manifest, null, 2)}</pre> : <p className="hint">None.</p>}
        </section>
      </>}
    </main>
  );
}

function SceneRow({ p, scene }: { p: Project; scene: string }) {
  const { start, jobs } = useJobs();
  const abs = `${p.dir}/${scene}`;
  const running = jobs.find(j => j.argv[0] === 'cook' && j.argv[1] === abs && ['queued', 'running', 'cancelling'].includes(j.state));
  return (
    <li>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Icon name="file-code" />
        <div className="grow"><Link className="link mono" to={`${base(p)}/graph?scene=${encodeURIComponent(scene)}`}>{scene}</Link></div>
        <Action icon="play" busy={!!running} onClick={() => start(['cook', abs], { kind: 'cook', cwd: p.dir, invalidate: [`show:${p.dir}`, `card:${p.dir}`, `graph:${p.dir}`] })} cli={cli(['cook', scene], { cwd: p.dir })}>Cook</Action>
      </div>
      {running && <div style={{ padding: '0 16px 12px' }}><JobProgress job={running} /></div>}
    </li>
  );
}

function BakeCard({ p, bake, last }: { p: Project; bake: ProjectShow['bakes'][number]; last: ProjectShow['activity']['lastBake'] }) {
  const { start, jobs, cancel } = useJobs();
  const argv = ['bake', bake.name, '--project', p.dir];
  const running = jobs.find(j => j.argv[0] === 'bake' && j.argv[1] === bake.name && j.root === p.dir && ['queued', 'running', 'cancelling'].includes(j.state));
  const lastRun = jobs.find(j => j.argv[0] === 'bake' && j.argv[1] === bake.name && j.root === p.dir && !['queued', 'running', 'cancelling'].includes(j.state));
  return (
    <div className="panel">
      <div className="panel-head">
        <h3><span className="mono">{bake.name}</span></h3>
        <div className="actions" style={{ display: 'flex', gap: 8 }}>
          {running ? <button type="button" className="btn btn--secondary" onClick={() => cancel(running.id)}><Icon name="square" />Cancel</button> : null}
          <Action kind="primary" icon="play" busy={!!running} onClick={() => start(argv, { kind: 'bake', invalidate: [`show:${p.dir}`, `card:${p.dir}`, `outputs:${p.dir}`, `graph:${p.dir}`] })} cli={cli(['bake', bake.name, '--project', p.dir])}>Run bake</Action>
        </div>
      </div>
      <div className="panel-body" style={{ display: 'grid', gap: 12 }}>
        {bake.doc && <p>{bake.doc}</p>}
        <dl className="kv">
          <dt>Runs</dt><dd className="mono">{bake.run}</dd>
          <dt>Writes</dt><dd>{bake.outputs.count ? `${plural(bake.outputs.count, 'file')}, ${bytes(bake.outputs.bytes)}${bake.outputs.newest ? `, newest ${ago(bake.outputs.newest)}` : ''}` : 'nothing yet'}</dd>
          {!!bake.scenes.length && <><dt>Scenes</dt><dd className="mono">{bake.scenes.join(', ')}</dd></>}
          {last?.bake === bake.name && <><dt>Last run</dt><dd>{last.ok ? <span className="ok">done</span> : <span className="bad">failed</span>} {ago(last.ts)} in {ms(last.ms)} by <Source source={last.source} agent={last.agent} /></dd></>}
        </dl>
        {running && <JobProgress job={running} />}
        {!running && lastRun && lastRun.state !== 'done' && <ErrorNote error={lastRun.result?.error} title={`The bake ${lastRun.state}`} />}
        {!running && lastRun?.state === 'done' && lastRun.result && <div className="note ok"><Icon name="circle-check" /><div>Done in {ms(lastRun.result.ms)}: {plural(lastRun.result.outputs?.written ?? 0, 'file')} written, {plural(lastRun.result.outputs?.count ?? 0, 'file')} in its outputs ({bytes(lastRun.result.outputs?.bytes)}).</div></div>}
      </div>
    </div>
  );
}

function Outputs({ p, homeDir }: { p: Project; homeDir?: string }) {
  const [verify, setVerify] = useState(false);
  const q = useQuery<{ files: OutputFile[]; unrecorded: string[]; counts: Record<string, number> }>(`outputs:${p.dir}${verify ? ':verify' : ''}`, () => runOk(['outputs', '--project', p.dir, ...(verify ? ['--verify'] : [])]));
  const [all, setAll] = useState(false);
  const files = q.data?.files ?? [];
  const shown = all ? files : files.slice(0, 12);
  return (
    <section className="section" aria-labelledby="outputs-h">
      <div className="section-head">
        <h2 id="outputs-h">Outputs</h2>
        <div className="actions">
          {q.data && <span className="hint">{Object.entries(q.data.counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'none recorded'}{q.data.unrecorded.length ? `; ${q.data.unrecorded.length} not recorded` : ''}</span>}
          <Action icon="shield-check" busy={q.refreshing && verify} onClick={() => { if (verify) q.refresh(); else setVerify(true); }} cli={cli(['outputs', '--verify', '--project', p.dir])}>Verify</Action>
        </div>
      </div>
      <ErrorNote error={q.error} />
      {q.loading && <Spinner />}
      {q.data && !files.length && <Empty title="No outputs recorded yet">Bake scripts record what they write with <code>recordOutput(file, nodes)</code>; export, cache and liquid ops record theirs on their own.</Empty>}
      {!!files.length && (
        <div className="panel table-wrap">
          <table className="table">
            <thead><tr><th>File</th><th>State</th><th>Made by</th><th className="r">Size</th><th>Written</th><th><span className="sr-only">Command</span></th></tr></thead>
            <tbody>{shown.map(f => (
              <tr key={f.file}>
                <td className="mono" style={{ overflowWrap: 'anywhere' }}>{f.file}</td>
                <td><Badge kind={f.status === 'ok' ? 'ok' : f.status === 'missing' || f.status === 'modified' ? 'bad' : 'warn'}>{f.status}</Badge></td>
                <td>{f.note ? <span className="hint">{f.note}</span> : <><span className="mono">{Array.isArray(f.graph) ? f.graph.join(', ') : f.graph ?? '?'}</span> <span className="hint">{f.nodes.map(n => n.node).filter(Boolean).slice(0, 3).join(', ')}{f.nodes.length > 3 ? ` +${f.nodes.length - 3}` : ''}</span></>}</td>
                <td className="r">{bytes(f.bytes)}</td>
                <td><span className="hint">{ago(f.ts)}</span> <Source source={f.source} agent={f.agent} /></td>
                <td><CopyCli text={cli(['outputs', f.file, '--project', p.dir])} /></td>
              </tr>
            ))}</tbody>
          </table>
          {files.length > 12 && <div style={{ padding: '4px 16px' }}><button type="button" className="text-btn" onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${files.length}`}</button></div>}
        </div>
      )}
      {!!q.data?.unrecorded.length && <p className="hint" style={{ marginTop: 8 }}>Not recorded: {q.data.unrecorded.slice(0, 6).map(f => home(f, homeDir)).join(', ')}{q.data.unrecorded.length > 6 ? ', …' : ''}</p>}
    </section>
  );
}

export function refreshProject(p: Project) { invalidate(`show:${p.dir}`, `card:${p.dir}`); }
export { runJob };

function PluginsPanel({ p }: { p: Project }) {
  const q = usePlugins(p);
  const mine = q.data?.plugins.filter(x => x.kind !== 'core') ?? [];
  const bad = mine.filter(x => x.status !== 'ok');
  return (
    <div className="panel">
      <div className="panel-head"><h3>Plugins</h3><Link className="text-btn" to={`${base(p)}/plugins`}>Manage plugins</Link></div>
      <div className="panel-body">
        {q.loading ? <Spinner /> : !mine.length ? <p className="hint">None: Daedala's core ops only.</p> : (
          <ul className="list">{mine.map(x => <li key={x.name} style={{ padding: '6px 0', display: 'flex', gap: 8, alignItems: 'center' }}><span className="mono">{x.name}</span><span className="hint">{x.version}</span><Badge kind={x.status === 'ok' ? 'ok' : 'warn'}>{x.status}</Badge></li>)}</ul>
        )}
        {!!bad.length && <p className="hint" style={{ marginTop: 8 }}>{bad.length} need{bad.length === 1 ? 's' : ''} a look.</p>}
      </div>
    </div>
  );
}

// a project not trusted here (never, or not since it changed): nothing of it runs until the person trusts it
function TrustNote({ review }: { review: TrustReview }) {
  const ask = useTrust();
  return (
    <div className="note warn" style={{ marginBottom: 24 }} role="status">
      <Icon name="shield-alert" />
      <div style={{ display: 'grid', gap: 8 }}>
        <span><strong>{review.state === 'changed' ? 'This project changed since you trusted it.' : 'This project is not trusted on this machine.'}</strong> Nothing of it runs until you trust it: not its scenes, its own plugins or the commands in its daedala.json. You can still read it here.</span>
        <span><button type="button" className="btn btn--secondary" onClick={() => void ask(review)}><Icon name="shield-check" />Review and trust</button></span>
      </div>
    </div>
  );
}

function VariantNote({ p }: { p: Project }) {
  const { data } = useProjects();
  const main = data?.find(x => x.slug === p.variantOf);
  return <div className="note" style={{ marginBottom: 24 }}><Icon name="git-branch" /><div>This is the <strong>{p.branch ?? 'detached'}</strong> branch of {main ? <Link className="link" to={`/p/${encodeURIComponent(main.slug)}`}>{main.title ?? main.name}</Link> : 'another checkout'}: a git worktree beside the main checkout, with its own files, cache and log.</div></div>;
}

function ThumbnailSection({ p, s }: { p: Project; s: ProjectShow }) {
  const { start, jobs } = useJobs();
  const t = s.thumbnail;
  const argv = ['project', 'thumbnail', '--from-page', '--project', p.dir];
  const running = jobs.some(j => j.argv[0] === 'project' && j.argv[1] === 'thumbnail' && j.root === p.dir && ['queued', 'running'].includes(j.state));
  return (
    <section className="section" aria-labelledby="thumb-h">
      <div className="section-head"><h2 id="thumb-h">Thumbnail</h2></div>
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Thumb p={{ dir: p.dir, name: s.name, title: s.title }} thumb={t} large />
        <div style={{ display: 'grid', gap: 12 }}>
          {t ? (
            <dl className="kv">
              <dt>File</dt><dd className="mono">{t.src}</dd>
              {t.exists && <><dt>Picture</dt><dd>{t.format?.toUpperCase()}, {t.width} x {t.height}, {bytes(t.bytes)}</dd></>}
              <dt>Alt text</dt><dd>{t.alt ?? <span className="warn">none</span>}</dd>
            </dl>
          ) : <p>This project has no thumbnail. Add a picture of it to the project (JPEG, PNG or WebP, 1280 x 720) and name it in daedala.json: <code>{'"thumbnail": { "src": "thumbnail.jpg", "alt": "…" }'}</code>.</p>}
          {s.warnings?.map(w => <div key={w} className="note warn"><Icon name="triangle-alert" /><div>{w}</div></div>)}
          <details className="card card-pad">
            <summary style={{ cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="image" />Take it from the project's page</summary>
            <div style={{ display: 'grid', gap: 12, marginTop: 8 }}>
              <p className="hint">Takes a 1280 x 720 picture of the running page ({s.page.preview ?? s.page.dev ?? s.page.url ?? 'no page in daedala.json'}), {s.page.shot ? 'with the page\'s own shot command' : 'with a headless Chrome'}, writes it to {t?.src ?? 'thumbnail.png'} and sets daedala.json's thumbnail. The page must be running.</p>
              <div><Action icon="image" busy={running} disabled={!(s.page.preview || s.page.dev || s.page.url)} onClick={() => start(argv, { kind: 'thumb', label: `thumbnail of ${s.name} from its page`, invalidate: [`show:${p.dir}`, `card:${p.dir}`] })} cli={cli(argv)}>Take the picture</Action></div>
            </div>
          </details>
        </div>
      </div>
    </section>
  );
}

// the project's page: where its build stands, building it now, opening it (on the page address, in a new tab)
function PageSection({ p, info }: { p: Project; info: PageInfo }) {
  const toast = useToast();
  const { get, setTray } = useJobs();
  const [starting, setStarting] = useState(false);
  const st = info.page, b = info.build, busy = isBusy(b), line = pageState(st, b);
  const job = get(b?.job);
  const build = async (bake?: boolean) => {
    setStarting(true);
    try { await buildPage(p.dir, bake); setTray(true); } catch (e) { toast({ kind: 'bad', text: 'Could not build the page', detail: (e as Error).message }); }
    finally { setStarting(false); }
  };
  return (
    <section className="section" aria-labelledby="page-h">
      <div className="section-head"><h2 id="page-h">Page</h2><span className="hint mono">{st.dist}/{st.entry}</span></div>
      <div className="card card-pad page-card">
        <div className="page-state">
          <span className={`dot ${line.tone}`} aria-hidden="true" />
          <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
            <strong>{line.text}</strong>
            <span className="hint">{st.built ? `Last built ${ago(st.built)}` : 'Never built here'}{st.build ? <> with <span className="mono">{st.build}</span></> : null}{st.outputs?.declared ? `; ${plural(st.outputs.found, 'output file')} from its bakes` : ''}.</span>
            {b?.state === 'failed' && b.error?.hint && <span className="hint bad">{b.error.hint}</span>}
          </div>
        </div>
        {busy && job && <JobProgress job={job} />}
        <div className="page-actions">
          {/* View is the page head's first action; here only what stands in its way */}
          {!info.url && <span className="hint">{info.served ? 'This console\'s address for pages is not known here: behind a reverse proxy, give it with --public-view-url.' : 'This console serves no pages (it was started with --no-view).'}</span>}
          {st.canBuild && <Action icon="hammer" busy={busy || starting} disabled={busy} onClick={() => build()} cli={cli(['build-page', p.name])}>{st.built ? 'Build it again' : 'Build it now'}</Action>}
          {st.canBuild && !!st.bakes && <Action icon="database" busy={false} disabled={busy} onClick={() => build(true)} cli={cli(['build-page', p.name, '--bake'])}>Bake, then build</Action>}
          <CopyCli text={cli(['view', p.name])} label="Copy the command that prints its links" />
        </div>
        <p className="hint">Pages open on the console's page address{info.url ? <> (<span className="mono">{new URL(info.url).origin}</span>)</> : null}, apart from the console, so a page's scripts can never use it. View builds an out-of-date page first; the page address itself only serves the last build.</p>
      </div>
    </section>
  );
}
