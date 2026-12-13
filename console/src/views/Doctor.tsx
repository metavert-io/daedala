import { useEffect, useState } from 'react';
import { runJob, useJobs } from '../lib/jobs';
import type { Project } from '../lib/projects';
import { cli } from '../lib/cli';
import { Action, Badge, ErrorNote, Icon, Spinner, Stat } from '../components/ui';
import { usePlugins } from './Plugins';

type Doctor = { ok: boolean; node: string; platform: string; webgpu: boolean; gpu?: { vendor?: string; architecture?: string; description?: string; device?: string }; error?: { code: string; message: string; hint?: string } | string; advice?: { reason: string; summary: string; meaning: string; steps: string[] }; nodeCheck?: { ok: boolean; want: string; advice?: string }; plugins: { name: string; version: string; kind: string; status: string; error?: { message: string } }[]; pendingPlugins?: { package: string; version: string; reason: string }[] };
const results = new Map<string, Doctor>();

export function DoctorView({ project: p }: { project: Project }) {
  const { start } = useJobs();
  const [r, setR] = useState<Doctor | null>(() => results.get(p.dir) ?? null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<any>(null);
  const plugins = usePlugins(p);
  const go = async () => {
    setBusy(true); setErr(null);
    const j = await runJob(start, ['doctor'], { cwd: p.dir, kind: 'doctor', quiet: true, label: `doctor in ${p.name}` });
    setBusy(false);
    if (j.result && 'webgpu' in j.result) { results.set(p.dir, j.result); setR(j.result); } else setErr(j.result?.error);
  };
  useEffect(() => { if (!results.has(p.dir)) go(); }, [p.dir]); // eslint-disable-line react-hooks/exhaustive-deps
  const gpuErr = r && typeof r.error === 'object' ? r.error : r?.error ? { code: 'webgpu', message: String(r.error) } : null;
  const mine = plugins.data?.plugins.filter(x => x.kind !== 'core') ?? [];
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div><h1>Doctor</h1><p className="lead">Node, the GPU and WebGPU as Daedala sees them from this project, and every plugin's files checked against their pinned hashes.</p></div>
        <div className="actions"><Action kind="primary" icon="stethoscope" busy={busy} onClick={go} cli={cli(['doctor'], { cwd: p.dir })}>Run the doctor</Action></div>
      </div>
      <ErrorNote error={err} />
      {busy && !r && <Spinner label="Starting the GPU" />}
      {r && <>
        <div className="stats">
          <Stat k="Overall" v={r.ok ? <span className="ok">Healthy</span> : <span className="bad">Needs a look</span>} />
          <Stat k="Node" v={r.node} d={r.platform} />
          <Stat k="WebGPU" v={r.webgpu ? <span className="ok">Yes</span> : <span className="bad">No</span>} d={r.gpu ? [r.gpu.vendor, r.gpu.architecture].filter(Boolean).join(' ') || r.gpu.description || 'the adapter gives no details' : ' '} />
          <Stat k="Plugins" v={`${r.plugins.filter(x => x.status === 'ok').length}/${r.plugins.length}`} d="load and match their pins" />
        </div>
        {r.nodeCheck && !r.nodeCheck.ok && <div className="note warn" style={{ marginTop: 16 }}><Icon name="triangle-alert" /><div>{r.nodeCheck.advice}</div></div>}
        {gpuErr && <div style={{ marginTop: 16 }}><ErrorNote error={gpuErr} title="WebGPU is not available" /></div>}
        {r.advice && <section className="section panel" aria-labelledby="gpu-advice-h"><div className="panel-head"><h2 id="gpu-advice-h">Without a GPU: {r.advice.summary}</h2></div><div className="panel-body"><p className="hint">{r.advice.meaning}</p><ul>{r.advice.steps.map(x => <li key={x}>{x}</li>)}</ul></div></section>}
        {r.gpu && Object.values(r.gpu).some(Boolean) && <section className="section panel" aria-labelledby="gpu-h"><div className="panel-head"><h2 id="gpu-h">GPU</h2></div><div className="panel-body"><dl className="kv">{Object.entries(r.gpu).filter(([, v]) => v).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd className="mono">{String(v)}</dd></div>)}</dl></div></section>}
      </>}
      <section className="section" aria-labelledby="int-h">
        <div className="section-head"><h2 id="int-h">Plugin integrity</h2></div>
        {plugins.loading && <Spinner />}
        {plugins.data && !mine.length && <p className="hint">No plugins besides Daedala's core.</p>}
        {!!mine.length && (
          <div className="panel table-wrap">
            <table className="table">
              <thead><tr><th>Plugin</th><th>State</th><th>Kind</th><th>Pinned hash</th><th>What is wrong</th></tr></thead>
              <tbody>{mine.map(x => (
                <tr key={x.name}><td className="mono">{x.name} <span className="hint">{x.version}</span></td><td><Badge kind={x.status === 'ok' ? 'ok' : ['untrusted', 'changed'].includes(x.status) ? 'warn' : 'bad'}>{x.status}</Badge></td><td className="mono">{x.kind}</td><td className="mono hint">{x.integrity ? `${x.integrity.slice(0, 22)}…` : x.codeHash ? `code ${x.codeHash}` : '–'}</td><td className="hint">{x.error ? <>{x.error.message}{x.error.hint ? ` ${x.error.hint}` : ''}</> : x.status === 'ok' ? 'its files match' : ''}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {!!r?.pendingPlugins?.length && <div className="note warn" style={{ marginTop: 12 }}><Icon name="triangle-alert" /><div>Installed with npm but not added: {r.pendingPlugins.map(x => `${x.package} ${x.version}`).join(', ')}.</div></div>}
      </section>
    </main>
  );
}
