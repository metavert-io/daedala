import { useEffect, useRef } from 'react';
import { useJobs, type LiveJob } from '../lib/jobs';
import { ago, ms } from '../lib/format';
import { cli } from '../lib/cli';
import { CopyCli, Icon } from './ui';

export function JobProgress({ job }: { job: LiveJob }) {
  const p = job.progress, active = ['queued', 'running', 'cancelling'].includes(job.state);
  const frac = p.nodes ? Math.min(1, p.done / p.nodes) : 0;
  if (!active) return null;
  return (
    <div>
      <div className={`progress ${!p.nodes ? 'indeterminate' : ''}`} role="progressbar" aria-label={job.label} aria-valuemin={0} aria-valuemax={p.nodes || undefined} aria-valuenow={p.nodes ? p.done : undefined}>
        <span style={{ width: `${(frac * 100).toFixed(1)}%` }} />
      </div>
      <div className="job-meta" style={{ marginTop: 4 }}>
        {job.state === 'queued' ? 'waiting for a free slot' : job.state === 'cancelling' ? 'cancelling…' : p.nodes ? `${p.done} of ${p.nodes} nodes${p.node ? `, last ${p.graph ?? ''} ${p.node}` : ''}` : job.lines.at(-1) ?? 'starting…'}
      </div>
    </div>
  );
}

export function JobLine({ job }: { job: LiveJob }) {
  const { cancel } = useJobs();
  const active = ['queued', 'running', 'cancelling'].includes(job.state);
  const icon = active ? 'loader-circle' : job.state === 'done' ? 'circle-check' : job.state === 'cancelled' ? 'circle-x' : 'circle-alert';
  const cls = active ? '' : job.state === 'done' ? 'ok' : job.state === 'cancelled' ? 'muted' : 'bad';
  return (
    <div className="job">
      <div className="job-top">
        <Icon name={icon} className={`${active ? 'spin' : ''} ${cls}`} />
        <div className="grow">
          <div className="job-label" title={job.label}>{job.label}</div>
          <div className="job-meta">{job.state}{job.ms ? ` in ${ms(job.ms)}` : ''} · {ago(job.started ?? job.created)}{job.result?.error ? ` · ${job.result.error.code}` : ''}</div>
        </div>
        <CopyCli text={job.kind === 'bench' ? 'npm run test:bench' : cli(job.argv)} />
        {active && <button className="btn btn--secondary" onClick={() => cancel(job.id)} disabled={job.state === 'cancelling'}><Icon name="square" />Cancel</button>}
      </div>
      <JobProgress job={job} />
      {!active && job.result?.error && <div className="hint" style={{ overflowWrap: 'anywhere' }}>{job.result.error.message}{job.result.error.hint ? ` ${job.result.error.hint}` : ''}</div>}
    </div>
  );
}

export function JobTray({ onClose }: { onClose: () => void }) {
  const { jobs } = useJobs();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="tray" role="dialog" aria-label="Jobs" tabIndex={-1} ref={ref}>
      <div className="panel-head"><h2>Jobs</h2><button className="icon-btn" onClick={onClose} aria-label="Close the jobs"><Icon name="x" /></button></div>
      {jobs.length ? jobs.slice(0, 30).map(j => <JobLine key={j.id} job={j} />) : <p className="hint" style={{ padding: 16 }}>Cooks, bakes, tests and renders you start here run as jobs: their progress shows here, and you can cancel them.</p>}
    </div>
  );
}
