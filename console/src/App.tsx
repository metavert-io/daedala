import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from './lib/router';
import { setSignedOutHandler, signOut } from './lib/api';
import { useProjects, useSession, type Project } from './lib/projects';
import { useJobs, JobsProvider } from './lib/jobs';
import { Toasts } from './lib/toast';
import { ConfirmHost } from './components/dialog';
import { TrustHost } from './components/trust';
import { Icon } from './components/ui';
import { JobTray } from './components/JobTray';
import type { IconName } from './icons/icons';
import { ProjectsView } from './views/Projects';
import { ProjectView } from './views/Project';
import { GraphView } from './views/graph/GraphView';
import { ActivityView } from './views/Activity';
import { ChecksView } from './views/Checks';
import { ParamsView } from './views/Params';
import { CacheView } from './views/Cache';
import { ProfileView } from './views/Profile';
import { PluginsView } from './views/Plugins';
import { DoctorView } from './views/Doctor';
import { SignIn } from './views/SignIn';
import { DevicesView } from './views/Devices';
import { CatalogView } from './views/Catalog';
import { GuideView } from './views/Guide';
import { OpenView } from './views/Open';
import { home } from './lib/format';
import { ErrorBoundary } from './components/ErrorBoundary';

export const SECTIONS: { id: string; label: string; icon: IconName }[] = [
  { id: '', label: 'Overview', icon: 'layout-grid' },
  { id: 'graph', label: 'Graph', icon: 'workflow' },
  { id: 'activity', label: 'Activity', icon: 'activity' },
  { id: 'checks', label: 'Checks', icon: 'list-checks' },
  { id: 'params', label: 'Params', icon: 'sliders-horizontal' },
  { id: 'cache', label: 'Cache', icon: 'database' },
  { id: 'profile', label: 'Profiling', icon: 'gauge' },
  { id: 'plugins', label: 'Plugins', icon: 'puzzle' },
  { id: 'doctor', label: 'Doctor', icon: 'stethoscope' },
];

export function App() {
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => setSignedOutHandler(() => setSignedOut(true)), []);
  const session = useSession();
  const loc = useLocation();
  if (loc.parts[0] === 'guide' && (signedOut || session.error?.code === 'signed_out')) return <Toasts><GuideView standalone /></Toasts>;
  if (signedOut || session.error?.code === 'signed_out') return <Toasts><SignIn onSignedIn={() => location.reload()} /></Toasts>;
  // a project's page: built first when it needs it, then handed over to the page address (/view/<project>/ on the
  // console's own address too)
  if ((loc.parts[0] === 'open' || loc.parts[0] === 'view') && loc.parts[1]) return <Toasts><TrustHost><OpenView slug={loc.parts[1]} /></TrustHost></Toasts>;
  return (
    <Toasts>
      <ConfirmHost>
        <TrustHost>
          <JobsProvider>
            <Shell />
          </JobsProvider>
        </TrustHost>
      </ConfirmHost>
    </Toasts>
  );
}

export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6" fill="var(--surface)" stroke="var(--line-strong)" /><path d="M9 8h7a8 8 0 0 1 0 16H9z" fill="none" stroke="var(--accent)" strokeWidth="3" /><circle cx="16" cy="16" r="2.5" fill="var(--ink)" /></svg>
  );
}

function Shell() {
  const loc = useLocation();
  const { data: projects } = useProjects();
  const session = useSession();
  const [menu, setMenu] = useState(false);
  const { jobs, tray, setTray } = useJobs();
  const running = jobs.filter(j => ['queued', 'running', 'cancelling'].includes(j.state)).length;
  useEffect(() => setMenu(false), [loc.path]);
  const [first, slug, section = ''] = loc.parts;
  const project = first === 'p' ? projects?.find(p => p.slug === slug) : undefined;
  const sec = SECTIONS.find(s => s.id === section);

  let view: ReactNode;
  if (!first) view = <ProjectsView />;
  else if (first === 'activity') view = <ActivityView />;
  else if (first === 'devices') view = <DevicesView />;
  else if (first === 'catalog') view = <CatalogView />;
  else if (first === 'guide') view = <GuideView />;
  else if (first === 'p' && !projects) view = <main className="content" id="top"><span className="muted">Loading…</span></main>;
  else if (first === 'p' && !project) view = <NotFound what={`No registered project is called ${slug}.`} />;
  else if (project) {
    const V = { '': ProjectView, graph: GraphView, activity: ActivityView, checks: ChecksView, params: ParamsView, cache: CacheView, profile: ProfileView, plugins: PluginsView, doctor: DoctorView }[section as string];
    view = V ? <V project={project} key={project.dir} /> : <NotFound what={`The console has no ${section} view.`} />;
  } else view = <NotFound what="That page is not in the console." />;

  return (
    <div className="shell">
      <a className="skip-link" href="#top">Skip to content</a>
      <aside className={`side ${menu ? 'open' : ''}`} aria-label="Console navigation">
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <Link to="/" className="brand" style={{ flex: 1 }}><Mark /><span>Daedala</span><small>console</small></Link>
          {menu && <button className="icon-btn" onClick={() => setMenu(false)} aria-label="Close the menu"><Icon name="x" /></button>}
        </div>
        <nav aria-label="Console">
          <Link to="/" className="nav-item" aria-current={!first ? 'page' : undefined}><Icon name="layout-grid" />Projects<span className="count">{projects?.filter(p => !p.variantOf).length ?? ''}</span></Link>
          <Link to="/activity" className="nav-item" aria-current={first === 'activity' ? 'page' : undefined}><Icon name="activity" />All activity</Link>
          <Link to="/catalog" className="nav-item" aria-current={first === 'catalog' ? 'page' : undefined}><Icon name="layers" />Catalog</Link>
          <Link to="/guide" className="nav-item" aria-current={first === 'guide' ? 'page' : undefined}><Icon name="file-code" />Guide</Link>
          <Link to="/devices" className="nav-item" aria-current={first === 'devices' ? 'page' : undefined}><Icon name="radio" />Devices</Link>
        </nav>
        {project && <ProjectNav project={project} section={section} />}
        {!!projects?.length && (
          <nav aria-label="Projects">
            <div className="side-label">Projects</div>
            {projects.filter(p => !p.variantOf).slice(0, 12).map(p => (
              <Link key={p.dir} to={`/p/${encodeURIComponent(p.slug)}`} className="nav-item" aria-current={p === project && !section ? 'page' : undefined} title={p.dir}>
                <Icon name={p.missing ? 'circle-alert' : 'folder'} /><span className="trunc">{p.title ?? p.name}</span>
              </Link>
            ))}
          </nav>
        )}
        <div className="side-foot">
          <div className="meta" title={session.data?.daedala.dir}>daedala {session.data?.version ?? ''}<br />{home(session.data?.daedala.dir, session.data?.userHome)}</div>
          <button type="button" className="nav-item" style={{ border: 0, background: 'none', cursor: 'pointer', width: '100%' }} onClick={async () => { await signOut(); location.href = '/'; }}><Icon name="log-out" />Sign out</button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setMenu(true)} aria-label="Open the menu" aria-expanded={menu}><Icon name="menu" /></button>
          <nav className="crumbs" aria-label="Breadcrumb">
            <Link to="/" aria-current={!first ? 'page' : undefined}>Projects</Link>
            {['activity', 'catalog', 'guide', 'devices'].includes(first) && <><Icon name="chevron-right" /><span aria-current="page">{{ activity: 'All activity', catalog: 'Catalog', guide: 'Guide', devices: 'Devices' }[first as 'activity']}</span></>}
            {project && <><Icon name="chevron-right" /><Link to={`/p/${encodeURIComponent(project.slug)}`} aria-current={!section ? 'page' : undefined} className="trunc">{project.title ?? project.name}{project.variantOf ? ` @${project.branch}` : ''}</Link></>}
            {project && sec && section && <><Icon name="chevron-right" /><span aria-current="page">{sec.label}</span></>}
          </nav>
          <div className="grow" />
          <button className="icon-btn jobs-btn icon-btn--line" onClick={() => setTray(!tray)} aria-expanded={tray} aria-label={running ? `Jobs: ${running} running` : 'Jobs'} title="Jobs">
            <Icon name={running ? 'loader-circle' : 'hammer'} className={running ? 'spin' : ''} />{running > 0 && <span className="pip" />}
          </button>
        </header>
        <ErrorBoundary key={loc.path} what={sec?.label ?? ({ activity: 'All activity', catalog: 'The catalog', guide: 'The guide', devices: 'Devices' } as Record<string, string>)[first] ?? (!first ? 'Projects' : 'This view')}>{view}</ErrorBoundary>
      </div>
      {tray && <JobTray onClose={() => setTray(false)} />}
    </div>
  );
}


function ProjectNav({ project, section }: { project: Project; section: string }) {
  const base = `/p/${encodeURIComponent(project.slug)}`;
  return (
    <nav aria-label={`${project.title ?? project.name}`}>
      <div className="side-label"><span className="trunc">{project.title ?? project.name}{project.variantOf ? ` @${project.branch}` : ''}</span></div>
      {SECTIONS.map(s => (
        <Link key={s.id} to={s.id ? `${base}/${s.id}` : base} className="nav-item" aria-current={section === s.id ? 'page' : undefined}><Icon name={s.icon} />{s.label}</Link>
      ))}
    </nav>
  );
}

function NotFound({ what }: { what: string }) {
  return (
    <main className="content" id="top">
      <h1>Not found</h1>
      <p className="muted" style={{ marginTop: 12 }}>{what}</p>
      <p style={{ marginTop: 24 }}><Link to="/" className="btn btn--secondary"><Icon name="arrow-left" />All projects</Link></p>
    </main>
  );
}
