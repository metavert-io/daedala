import { useState, type FormEvent } from 'react';
import { getJson, runOk } from '../lib/api';
import { invalidate, useQuery } from '../lib/query';
import { useProjects, useSession, type Project } from '../lib/projects';
import { runJob, useJobs } from '../lib/jobs';
import { useToast } from '../lib/toast';
import { useConfirm } from '../components/dialog';
import { Link } from '../lib/router';
import { cli } from '../lib/cli';
import { ago, bytes, home, plural } from '../lib/format';
import { Action, Badge, CopyCli, Empty, ErrorNote, Icon } from '../components/ui';
import { openHref, viewClick } from '../lib/page';
import type { TrustReview } from '../lib/api';

export type ProjectShow = {
  name: string; title: string | null; description: string | null; dir: string; manifest: Record<string, any> | null; problems: { path: string; message: string }[] | null; registered: boolean;
  daedala: { want: string | null; have: string; ok: boolean } | null; scenes: string[];
  bakes: { name: string; run: string; doc: string | null; scenes: string[]; outputs: { count: number; bytes: number; newest: string | null; files: { file: string; bytes: number; mtime: string }[] } }[];
  outputs: { count: number; bytes: number; newest: string | null };
  params: { file: string; exists: boolean; values: Record<string, unknown> }; page: Record<string, string>; plugins: unknown[];
  cache: { dir: string; entries: number; bytes: number }; recorded: number; graphs: { graph: string; hash: string; ts: string; nodes: number }[];
  activity: { lastCook: Brief | null; lastBake: Brief | null; lastFailure: Brief | null };
  modules?: string[]; thumbnail: ThumbInfo | null; warnings?: string[];
};
export type Brief = { ts: string; source: string; agent?: string; run: string; graph?: string; bake?: string; ok: boolean; ms: number; error?: { code: string; message: string; hint?: string }; cooked?: number; cached?: number };
export type Card = { card: { dir: string; missing: boolean; checks: { passed: number; failed: number; known: number; total: number; ts: string | null }; cache: { entries: number; bytes: number }; thumb: ThumbInfo | null; page: { built: string | null; stale: boolean; canBuild: boolean; needsBake: boolean } | null }; daedala: { dir: string; version: string | null; own: boolean }; trust: TrustReview | null; cooking: string[] };

export const useShow = (dir: string | undefined, enabled = true) => useQuery<ProjectShow>(dir && enabled ? `show:${dir}` : null, async () => (await runOk<{ project: ProjectShow }>(['project', 'show', dir!])).project);
export const useCard = (dir: string | undefined) => useQuery<Card>(dir ? `card:${dir}` : null, () => getJson<Card>(`/api/project-card?dir=${encodeURIComponent(dir!)}`));

export function ProjectsView() {
  const { data: all, error, loading } = useProjects();
  const mains = all?.filter(p => !p.variantOf);
  // Daedala's own examples come after the person's projects, in a group of their own
  const projects = mains?.filter(p => p.kind !== 'example'), examples = mains?.filter(p => p.kind === 'example') ?? [];
  const session = useSession();
  const homeDir = session.data?.userHome;
  const [adding, setAdding] = useState(false);
  const missing = projects?.filter(p => p.missing).length ?? 0;
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="lead">{projects ? `${plural(projects.length, 'project')} registered${examples.length ? `, and ${plural(examples.length, 'example')} from Daedala` : ''}${missing ? `; ${missing} with a missing folder` : ''}.` : ' '} Cooks and bakes register a project with a daedala.json on their own; discover finds the rest.</p>
        </div>
        <div className="actions">
          <button type="button" className="btn btn--secondary" onClick={() => setAdding(a => !a)} aria-expanded={adding}><Icon name="folder-plus" />Add a folder</button>
        </div>
      </div>
      {adding && <AddFolder onDone={() => setAdding(false)} />}
      <Discover homeDir={homeDir} />
      <ErrorNote error={error} title="Could not read the registry" />
      {loading && <p className="muted">Loading the registry…</p>}
      {projects && !projects.length && !examples.length && (
        <Empty title="No projects yet" icon="folder-search">
          <p>Run Discover to find Daedala projects in ~/Projects and ~/github, or add a folder. <code>daedala init &lt;dir&gt;</code> starts a new one.</p>
        </Empty>
      )}
      {!!projects?.length && <div className="cards" style={{ marginTop: 24 }}>{projects.map(p => <ProjectCard key={p.dir} p={p} homeDir={homeDir} />)}</div>}
      {!!examples.length && (
        <section aria-labelledby="examples-h">
          <div className="group-head"><h2 id="examples-h">Examples</h2><span className="hint">Daedala's own projects, to open, take apart and copy. Viewing one the first time bakes its data and builds its page.</span></div>
          <div className="cards">{examples.map(p => <ProjectCard key={p.dir} p={p} homeDir={homeDir} />)}</div>
        </section>
      )}
    </main>
  );
}

function AddFolder({ onDone }: { onDone: () => void }) {
  const [dir, setDir] = useState('');
  const [err, setErr] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!dir.trim()) return;
    setBusy(true); setErr(null);
    try { const r = await runOk<{ results: { added: boolean; project: { name: string } }[] }>(['project', 'add', dir.trim()], { confirm: true }); toast({ kind: 'ok', text: r.results[0].added ? `Added ${r.results[0].project.name}` : `${r.results[0].project.name} was already registered` }); invalidate('projects'); onDone(); }
    catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <form className="card card-pad" style={{ marginBottom: 24, display: 'grid', gap: 12 }} onSubmit={submit}>
      <div className="field">
        <label htmlFor="add-dir">A project folder (with daedala.json, or a package.json that depends on daedala)</label>
        <div className="inline-form">
          <input id="add-dir" className="input mono" value={dir} onChange={e => setDir(e.target.value)} placeholder="/Users/you/Projects/my-scene" autoFocus spellCheck={false} />
          <Action kind="primary" type="submit" icon="plus" busy={busy} cli={cli(['project', 'add', dir.trim() || '<dir>'])}>Add project</Action>
        </div>
      </div>
      <p className="hint">Adding a folder registers it and trusts nothing, like Discover. Before anything of it runs, the console shows what it runs (its scenes, its own plugins and the commands in its daedala.json) and asks you to trust it.</p>
      <ErrorNote error={err} />
    </form>
  );
}

type Found = { dir: string; name: string; reasons: { why: string; detail: string }[]; manifest: boolean; registered: boolean };
function Discover({ homeDir }: { homeDir?: string }) {
  const { start } = useJobs();
  const toast = useToast();
  const [roots, setRoots] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<{ found: Found[]; roots: string[]; scanned: { dirs: number; ms: number; truncated: string | null } } | null>(null);
  const [err, setErr] = useState<any>(null);
  const argv = ['project', 'discover', ...roots.split(/\s+/).filter(Boolean)];
  const go = async () => {
    setBusy(true); setErr(null);
    const j = await runJob(start, argv, { kind: 'discover', quiet: true });
    setBusy(false);
    if (j.result?.ok) setFound(j.result); else setErr(j.result?.error);
  };
  const add = async (dirs: string[]) => {
    // found, not made here: registered without trust (the project page asks before anything of it runs)
    try { await runOk(['project', 'add', '--no-trust', ...dirs]); toast({ kind: 'ok', text: `Added ${plural(dirs.length, 'project')}` }); invalidate('projects'); setFound(f => f && { ...f, found: f.found.map(x => (dirs.includes(x.dir) ? { ...x, registered: true } : x)) }); }
    catch (x) { setErr(x); }
  };
  const fresh = found?.found.filter(f => !f.registered) ?? [];
  return (
    <section className="panel" aria-labelledby="discover-h" style={{ marginBottom: 8 }}>
      <div className="panel-head">
        <h2 id="discover-h"><span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Icon name="folder-search" />Discover projects</span></h2>
        <div className="inline-form" style={{ flex: '1 1 420px', justifyContent: 'flex-end' }}>
          <label className="hint" htmlFor="roots">Folders to search</label>
          <input id="roots" className="input mono" style={{ maxWidth: 360 }} value={roots} onChange={e => setRoots(e.target.value)} placeholder="~/Projects ~/github (the default)" spellCheck={false} />
          <Action kind="primary" icon="search" busy={busy} onClick={go} cli={cli(argv)}>Discover projects</Action>
        </div>
      </div>
      {(found || err) && (
        <div className="panel-body" style={{ display: 'grid', gap: 12 }}>
          <ErrorNote error={err} />
          {found && <p className="hint">Searched {found.scanned.dirs.toLocaleString()} folders under {found.roots.map(r => home(r, homeDir)).join(', ')} in {(found.scanned.ms / 1000).toFixed(1)} s{found.scanned.truncated ? ` (stopped early: ${found.scanned.truncated})` : ''}. {plural(found.found.length, 'project')} found, {fresh.length} new.</p>}
          {!!fresh.length && (
            <>
              <ul className="list card">
                {fresh.map(f => (
                  <li key={f.dir} className="row">
                    <div className="grow"><div style={{ fontWeight: 500 }}>{f.name}</div><div className="path">{home(f.dir, homeDir)}</div><div className="hint">{f.reasons.map(r => r.detail).join('; ')}</div></div>
                    <Action icon="plus" onClick={() => add([f.dir])} cli={cli(['project', 'add', '--no-trust', f.dir])}>Add</Action>
                  </li>
                ))}
              </ul>
              {fresh.length > 1 && <div><Action kind="primary" icon="plus" onClick={() => add(fresh.map(f => f.dir))} cli={cli([...argv, '--add'])}>Add all {fresh.length}</Action></div>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

// The project's own picture (daedala.json "thumbnail"); without one, its initials on a quiet ground. Nothing is rendered.
export const initials = (name: string) => (name.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
export function Thumb({ p, thumb, large = false }: { p: { dir: string; name: string; title?: string | null }; thumb?: ThumbInfo | null; large?: boolean }) {
  const label = p.title ?? p.name;
  if (thumb?.exists) return <div className={`thumb ${large ? 'large' : ''}`}><img src={`/api/thumb?dir=${encodeURIComponent(p.dir)}&t=${Math.round(thumb.mtime ?? 0)}`} alt={thumb.alt ?? `${label}`} loading="lazy" /></div>;
  return (
    <div className={`thumb empty ${large ? 'large' : ''}`} role="img" aria-label={`${label}: no thumbnail yet`}>
      <div className="ph"><span className="initials" aria-hidden="true">{initials(label)}</span><span className="ph-name" aria-hidden="true">{label}</span></div>
    </div>
  );
}
export type ThumbInfo = { src: string; alt: string | null; exists: boolean; format: string | null; width: number | null; height: number | null; bytes: number | null; mtime: number | null; warnings: string[] };

function ProjectCard({ p, homeDir }: { p: Project; homeDir?: string }) {
  const show = useShow(p.dir, !p.missing);
  const card = useCard(p.dir);
  const confirm = useConfirm();
  const toast = useToast();
  const s = show.data, c = card.data?.card, a = s?.activity;
  const remove = async () => {
    const ok = await confirm({ title: `Remove ${p.name} from the registry?`, body: <p>The console and <code>daedala project list</code> stop listing it. Its folder and files stay as they are; a cook there registers it again.</p>, confirm: 'Remove from the registry', danger: true, cli: cli(['project', 'remove', p.dir]) });
    if (!ok) return;
    try { await runOk(['project', 'remove', p.dir]); toast({ kind: 'ok', text: `Removed ${p.name} from the registry` }); invalidate('projects'); } catch (e) { toast({ kind: 'bad', text: 'Could not remove it', detail: (e as Error).message }); }
  };
  const checks = c?.checks, untrusted = !p.missing && (p.trust === 'untrusted' || p.trust === 'changed');
  return (
    <article className={`pcard ${p.missing ? 'missing' : ''}`} aria-label={p.title ?? p.name}>
      <Thumb p={p} thumb={card.data?.card.thumb} />
      <div className="body">
        <div>
          <h3><Link to={`/p/${encodeURIComponent(p.slug)}`}>{p.title ?? p.name}</Link></h3>
          <div className="path" title={p.dir}>{home(p.dir, homeDir)}</div>
        </div>
        {(p.kind === 'example' || p.missing || !p.manifest || p.problems || untrusted || (s?.daedala && !s.daedala.ok) || card.data?.cooking.length) ? (
          <div className="flags">
            {p.kind === 'example' && <Badge kind="info">Example</Badge>}
            {untrusted && <Badge kind="warn" dot title="Nothing of it runs until you trust it: open it to review what it runs">{p.trust === 'changed' ? 'Changed since trusted' : 'Not trusted'}</Badge>}
            {p.missing && <Badge kind="bad" dot>Folder missing</Badge>}
            {!p.missing && !p.manifest && <Badge kind="warn" dot>No daedala.json</Badge>}
            {p.problems && <Badge kind="bad" dot>Manifest problem</Badge>}
            {s?.daedala && !s.daedala.ok && <Badge kind="warn" title={`wants daedala ${s.daedala.want}, has ${s.daedala.have}`}>Daedala {s.daedala.want}</Badge>}
            {!!card.data?.cooking.length && <Badge kind="info"><Icon name="loader-circle" className="spin" />Running</Badge>}
          </div>
        ) : null}
        {s?.description && <p className="hint" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{s.description}</p>}
        <div className="facts">
          <div className="fact"><div className="k">Last cook</div><div className="v">{a?.lastCook ? <span className={a.lastCook.ok ? '' : 'bad'}>{a.lastCook.ok ? '' : 'failed '}{ago(a.lastCook.ts)}</span> : <span className="muted">never</span>}</div></div>
          <div className="fact"><div className="k">Checks</div><div className="v">{checks?.total ? <span className={checks.failed ? 'bad' : 'ok'} title={`${checks.passed} passing, ${checks.failed} failing, ${checks.known} known failures`}>{checks.passed} of {checks.total}{checks.failed ? `, ${checks.failed} failing` : checks.known ? <span className="muted"> +{checks.known} known</span> : ''}</span> : <span className="muted">none run</span>}</div></div>
          <div className="fact"><div className="k">Cache</div><div className="v">{c ? bytes(c.cache.bytes) : '–'}</div></div>
        </div>
        {a?.lastBake && <div className="hint">Last bake (<span className="mono">{a.lastBake.bake}</span>) {a.lastBake.ok ? 'done' : <span className="bad">failed</span>} {ago(a.lastBake.ts)}, by {a.lastBake.source}{a.lastBake.agent ? ` (${a.lastBake.agent.split('/')[0]})` : ''}</div>}
      </div>
      {!!p.worktrees?.length && <Branches p={p} />}
      <div className="foot">
        <span className="grow hint">{s ? `${plural(s.scenes.length, 'scene')}${s.bakes.length ? `, ${plural(s.bakes.length, 'bake')}` : ''}` : p.missing ? 'not on this machine' : ' '}</span>
        {c?.page && <a className="btn btn--secondary" href={openHref(p.slug)} onClick={viewClick(p.slug)} target="_blank" rel="noopener" title={c.page.built ? (c.page.stale ? 'Out of date: it builds first' : 'Open the page') : c.page.needsBake ? 'Bakes its data and builds the page first' : 'Builds the page first'} aria-label={`View the page of ${p.title ?? p.name}`}><Icon name="external-link" />{c.page.built ? 'View' : c.page.needsBake ? 'Bake and view' : 'Build and view'}</a>}
        <CopyCli text={cli(['project', 'show', p.dir])} />
        <button type="button" className="icon-btn" onClick={remove} aria-label={`Remove ${p.name} from the registry`} title="Remove from the registry"><Icon name="trash-2" /></button>
      </div>
    </article>
  );
}

// a repository's other git worktrees holding this project: other branches of it, collapsed until asked for
function Branches({ p }: { p: Project }) {
  const [open, setOpen] = useState(false);
  const list = p.worktrees ?? [];
  const id = `br-${p.slug.replace(/[^A-Za-z0-9]/g, '')}`;
  return (
    <div className="branches">
      <button type="button" className="text-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />{list.length} other branch{list.length === 1 ? '' : 'es'}{p.git?.branch ? ` (this is ${p.git.branch})` : ''}
      </button>
      {open && (
        <ul className="list" id={id}>
          {list.map(w => (
            <li key={w.dir} className="row" style={{ paddingLeft: 0, paddingRight: 0 }}>
              <Icon name="git-branch" />
              <div className="grow">
                <Link className="link" to={`/p/${encodeURIComponent(`${p.slug}@${(w.branch ?? '').replace(/[^A-Za-z0-9._-]+/g, '-')}`)}`}>{w.branch ?? 'detached'}</Link>
                <div className="path trunc" title={w.dir}>{w.dir}</div>
              </div>
              {w.missing && <Badge kind="bad">gone</Badge>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
