import { useState, type FormEvent, type ReactNode } from 'react';
import { runOk } from '../lib/api';
import { invalidate, useQuery } from '../lib/query';
import { runJob, useJobs } from '../lib/jobs';
import type { Project } from '../lib/projects';
import { useConfirm } from '../components/dialog';
import { useToast } from '../lib/toast';
import { cli } from '../lib/cli';
import { plural, short } from '../lib/format';
import { Action, Badge, CopyCli, Empty, ErrorNote, Icon, Spinner } from '../components/ui';

export type PluginRow = { name: string; version: string | null; kind: string; source: string; status: string; description?: string; ops?: string[]; solvers?: string[]; nodes?: string[]; commands?: string[]; presets?: string[]; checks?: number; integrity?: string; codeHash?: string; trusted?: boolean; namespaced?: boolean; error?: { code: string; message: string; hint?: string } };
export type PluginList = { root: string | null; daedala: string; plugins: PluginRow[]; pending: { package: string; version: string; reason: string }[] };
type Contributes = { name: string; version: string; description?: string; requires?: { daedala?: string }; ops: { name: string; callAs?: string; version: number; category: string; summary: string }[]; solvers: { name: string; import: string; file: string }[]; nodes: { name: string; import: string; file: string }[]; commands: { name: string; summary?: string }[]; presets: { name: string; op: string; summary?: string }[]; checks: string[]; warnings?: { path: string; message: string }[] };
type Review = { name: string | null; version: string | null; sourceLabel: string; dir: string; entry: string | null; integrity: string; codeHash: string; files: number; links: { path: string; target: string }[]; dependencies: string[]; contributes: Contributes | null; compatible: boolean; inspectError?: { message: string }; collisions?: { code: string; message: string }[]; changed?: { added: string[]; removed: string[]; changed: string[] } };

const STATUS: Record<string, 'ok' | 'warn' | 'bad' | 'info'> = { ok: 'ok', untrusted: 'warn', changed: 'warn', missing: 'bad', collision: 'bad', incompatible: 'bad', broken: 'bad', 'not added': 'info' };

export const usePlugins = (p: Project) => useQuery<PluginList>(`plugins:${p.dir}`, () => runOk<PluginList>(['plugin', 'list', '--project', p.dir]));

export function PluginsView({ project: p }: { project: Project }) {
  const q = usePlugins(p);
  const { start } = useJobs();
  const toast = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const mine = q.data?.plugins.filter(x => x.kind !== 'core') ?? [];
  const core = q.data?.plugins.find(x => x.kind === 'core');
  const refresh = () => invalidate(`plugins:${p.dir}`, `doctor:${p.dir}`);

  const trust = async (row: PluginRow) => {
    let show: any = null;
    try { show = (await runOk<{ plugin: any }>(['plugin', 'show', row.name, '--project', p.dir])).plugin; } catch { /* review with what the list says */ }
    const ok = await confirm({
      title: `Trust ${row.name} as it is now?`, wide: true, confirm: `Trust ${row.name}`, danger: true, cli: cli(['plugin', 'trust', row.name, '--project', p.dir]),
      requireCheck: 'I have read what changed, and its code may run with full access to my files',
      body: <>
        <TrustWarning />
        {show?.changedSinceTrusted ? <ChangedFiles c={show.changedSinceTrusted} /> : <p>{row.error?.message ?? 'Its files are not trusted on this machine yet.'}</p>}
        {show?.contributes && <ContribList d={show.contributes} />}
        {show?.now && <dl className="kv"><dt>Files now</dt><dd>{show.now.files}, <span className="mono">{short(show.now.integrity, 30)}</span></dd>{show.integrity && <><dt>Pinned</dt><dd className="mono">{short(show.integrity, 30)}</dd></>}</dl>}
      </>,
    });
    if (!ok) return;
    const j = await runJob(start, ['plugin', 'trust', row.name, '--project', p.dir], { kind: 'plugin', confirm: true, invalidate: [`plugins:${p.dir}`] });
    if (j.state !== 'done') toast({ kind: 'bad', text: `Could not trust ${row.name}`, detail: j.result?.error?.message });
  };
  const remove = async (row: PluginRow) => {
    const ok = await confirm({ title: `Remove ${row.name}?`, body: <p>It comes out of <code>daedala.plugins.json</code> and daedala.json's plugin list; scenes that use its ops stop loading until it is added again. {row.kind === 'npm' ? 'The npm package stays installed.' : 'Its files stay where they are.'}</p>, confirm: 'Remove the plugin', danger: true, cli: cli(['plugin', 'remove', row.name, '--project', p.dir]) });
    if (!ok) return;
    try { await runOk(['plugin', 'remove', row.name, '--project', p.dir]); toast({ kind: 'ok', text: `Removed ${row.name}` }); refresh(); } catch (e) { toast({ kind: 'bad', text: `Could not remove ${row.name}`, detail: (e as Error).message }); }
  };

  return (
    <main className="content" id="top">
      <div className="page-head">
        <div><h1>Plugins</h1><p className="lead">Ops, solvers, nodes, commands and presets from the project's plugins/ folder, GitHub, npm or a path. Added plugins are pinned and hashed; a plugin whose files changed since you trusted it is refused until you trust it again.</p></div>
        <div className="actions">
          <Action icon="list-checks" busy={testing} onClick={async () => { setTesting(true); await runJob(start, ['plugin', 'test', '--project', p.dir], { kind: 'plugin' }); setTesting(false); }} cli={cli(['plugin', 'test', '--project', p.dir])}>Run plugin checks</Action>
        </div>
      </div>
      <AddPlugin p={p} onAdded={refresh} />
      <ErrorNote error={q.error} />
      {q.loading && <Spinner />}
      {q.data && (
        <section className="section" aria-labelledby="pl-h">
          <div className="section-head"><h2 id="pl-h">This project's plugins</h2><CopyCli text={cli(['plugin', 'list', '--project', p.dir])} /></div>
          {!mine.length ? <Empty title="No plugins">Only Daedala's core{core ? ` (${core.ops?.length ?? 0} ops)` : ''}. Add one above, or start your own with New plugin.</Empty> : (
            <ul className="list panel">
              {mine.map(row => (
                <li key={row.name}>
                  <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start', paddingTop: 12, paddingBottom: 12 }}>
                    <Icon name="puzzle" />
                    <div className="grow" style={{ display: 'grid', gap: 4 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><strong className="mono">{row.name}</strong><span className="hint">{row.version}</span><Badge kind={STATUS[row.status] ?? 'warn'}>{row.status}</Badge><Badge mono>{row.kind}</Badge>{row.namespaced && <Badge>namespaced</Badge>}</div>
                      {row.description && <div className="hint">{row.description}</div>}
                      {row.status === 'ok' ? <div className="hint">{[row.ops?.length && plural(row.ops.length, 'op'), row.nodes?.length && plural(row.nodes.length, 'node'), row.solvers?.length && plural(row.solvers.length, 'solver'), row.commands?.length && plural(row.commands.length, 'command'), row.presets?.length && plural(row.presets.length, 'preset')].filter(Boolean).join(', ') || 'contributes nothing'}{row.source && row.kind !== 'project' ? ` · ${row.source}` : ''}</div> : <div className="bad">{row.error?.message}{row.error?.hint && <span className="hint"> {row.error.hint}</span>}</div>}
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      {(row.status === 'untrusted' || row.status === 'changed') && <Action kind="primary" icon="shield-check" onClick={() => trust(row)} cli={cli(['plugin', 'trust', row.name, '--project', p.dir])}>Review and trust</Action>}
                      <button type="button" className="btn btn--secondary" onClick={() => setOpen(open === row.name ? null : row.name)} aria-expanded={open === row.name}><Icon name="eye" />Details</button>
                      {['git', 'npm', 'path'].includes(row.kind) && <button type="button" className="icon-btn" onClick={() => remove(row)} aria-label={`Remove ${row.name}`} title="Remove"><Icon name="trash-2" /></button>}
                    </div>
                  </div>
                  {open === row.name && <PluginDetails p={p} name={row.name} />}
                </li>
              ))}
            </ul>
          )}
          {!!q.data.pending.length && (
            <div style={{ marginTop: 16 }}>
              <h3 style={{ fontSize: 15, marginBottom: 8 }}>Installed with npm, not added</h3>
              <ul className="list panel">{q.data.pending.map(x => <li key={x.package} className="row"><span className="mono grow">{x.package} {x.version}</span><span className="hint">{x.reason}</span><CopyCli text={cli(['plugin', 'add', x.package, '--project', p.dir])} /></li>)}</ul>
            </div>
          )}
        </section>
      )}
      <NewPlugin p={p} onMade={refresh} />
    </main>
  );
}

function TrustWarning() {
  return <div className="note bad"><Icon name="shield-alert" /><div><strong>A plugin's code runs with full access to your files.</strong> It can read, change and send anything your user account can. Trust it only if you know where it comes from and have read what it adds.</div></div>;
}
function ChangedFiles({ c }: { c: { added: string[]; removed: string[]; changed: string[]; at?: string } }) {
  return (
    <div><h3 style={{ fontSize: 14, marginBottom: 6 }}>Changed since it was trusted{c.at ? ` (${c.at.slice(0, 10)})` : ''}</h3>
      <ul className="mono" style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{c.added.map(f => <li key={`a${f}`} className="ok">+ {f}</li>)}{c.removed.map(f => <li key={`r${f}`} className="bad">− {f}</li>)}{c.changed.map(f => <li key={`c${f}`} className="warn">~ {f}</li>)}</ul>
    </div>
  );
}

export function ContribList({ d }: { d: Contributes }) {
  const sec = (title: string, items: ReactNode[]) => (items.length ? <div><h3 style={{ fontSize: 14, marginBottom: 6 }}>{title} ({items.length})</h3><ul className="list" style={{ fontSize: 13.5 }}>{items.map((x, i) => <li key={i} style={{ padding: '4px 0' }}>{x}</li>)}</ul></div> : null);
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {sec('Ops', d.ops.map(o => <><span className="mono">{o.callAs ?? o.name}</span> <span className="hint">v{o.version}, {o.category}: {o.summary}</span></>))}
      {sec('Solvers', d.solvers.map(m => <><span className="mono">{m.name}</span> <span className="hint">import from '{m.import}' ({m.file})</span></>))}
      {sec('Nodes', d.nodes.map(m => <><span className="mono">{m.name}</span> <span className="hint">import from '{m.import}' ({m.file})</span></>))}
      {sec('Commands', d.commands.map(c => <><span className="mono">{c.name}</span> <span className="hint">{c.summary}</span></>))}
      {sec('Presets', d.presets.map(x => <><span className="mono">{x.name}</span> <span className="hint">({x.op}) {x.summary}</span></>))}
      {sec('Check scenes', d.checks.map(c => <span className="mono">{c}</span>))}
      {sec('Warnings', (d.warnings ?? []).map(w => <span className="warn">{w.path}: {w.message}</span>))}
      {!d.ops.length && !d.solvers.length && !d.nodes.length && !d.commands.length && !d.presets.length && <p className="hint">It contributes nothing.</p>}
    </div>
  );
}

function PluginDetails({ p, name }: { p: Project; name: string }) {
  const q = useQuery<{ plugin: any }>(`plugin:${p.dir}:${name}`, () => runOk(['plugin', 'show', name, '--project', p.dir]));
  const d = q.data?.plugin;
  return (
    <div style={{ padding: '0 16px 16px 48px', display: 'grid', gap: 12 }}>
      <ErrorNote error={q.error} />
      {!d && !q.error && <Spinner />}
      {d && <>
        <dl className="kv">
          <dt>Source</dt><dd className="mono">{d.source}</dd>
          {d.entry && <><dt>Entry</dt><dd className="mono">{d.entry}</dd></>}
          {d.pin && <><dt>Pinned</dt><dd className="mono">{JSON.stringify(d.pin)}</dd></>}
          {d.integrity && <><dt>Integrity</dt><dd className="mono">{d.integrity}</dd></>}
          {d.codeHash && <><dt>Code hash</dt><dd className="mono">{d.codeHash}</dd></>}
          {d.trusted !== undefined && <><dt>Trusted here</dt><dd>{d.trusted ? 'yes' : 'no'}</dd></>}
        </dl>
        {d.changedSinceTrusted && <ChangedFiles c={d.changedSinceTrusted} />}
        {(d.ops || d.contributes) && <ContribList d={d.contributes ?? d} />}
        <CopyCli text={cli(['plugin', 'show', name, '--project', p.dir])} />
      </>}
    </div>
  );
}

function AddPlugin({ p, onAdded }: { p: Project; onAdded: () => void }) {
  const [src, setSrc] = useState('');
  const [namespaced, setNamespaced] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [err, setErr] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const { start } = useJobs();
  const confirm = useConfirm();
  const toast = useToast();
  const argv = ['plugin', 'add', src.trim() || '<source>', '--project', p.dir, ...(namespaced ? ['--namespaced'] : [])];
  const look = async (e: FormEvent) => {
    e.preventDefault(); if (!src.trim()) return;
    setBusy(true); setErr(null); setReview(null);
    const j = await runJob(start, argv, { kind: 'plugin', label: `review plugin ${src.trim()}`, quiet: true });
    setBusy(false);
    if (j.result?.ok && j.result.review) setReview(j.result.review);
    else { setErr(j.result?.error); if (j.result?.error?.details?.contributes) setReview(j.result.error.details); }
  };
  const add = async () => {
    if (!review) return;
    const ok = await confirm({
      title: `Trust and add ${review.name ?? src}?`, wide: true, danger: true, confirm: 'Trust and add it', cli: cli([...argv, '--trust']),
      requireCheck: `I trust ${review.name ?? 'this plugin'} and its source with full access to my files`,
      body: <><TrustWarning /><dl className="kv"><dt>Source</dt><dd className="mono">{review.sourceLabel}</dd><dt>Files</dt><dd>{review.files}, <span className="mono">{review.integrity}</span></dd></dl></>,
    });
    if (!ok) return;
    setBusy(true);
    const j = await runJob(start, [...argv, '--trust'], { kind: 'plugin', confirm: true, label: `add plugin ${review.name ?? src}` });
    setBusy(false);
    if (j.state === 'done') { toast({ kind: 'ok', text: `Added ${review.name}` }); setReview(null); setSrc(''); onAdded(); } else setErr(j.result?.error);
  };
  return (
    <section className="panel" aria-labelledby="add-pl-h">
      <div className="panel-head"><h2 id="add-pl-h">Add a plugin</h2><span className="hint">You see what it adds before anything is trusted.</span></div>
      <form className="panel-body" style={{ display: 'grid', gap: 12 }} onSubmit={look}>
        <div className="field">
          <label htmlFor="pl-src">Source: github:owner/repo#ref, a git or GitHub URL, an npm package, or a path</label>
          <div className="inline-form">
            <input id="pl-src" className="input mono" value={src} onChange={e => setSrc(e.target.value)} placeholder="github:owner/daedala-plugin-ivy" spellCheck={false} />
            <Action kind="primary" type="submit" icon="eye" busy={busy && !review} disabled={!src.trim()} cli={cli(argv)}>Review</Action>
          </div>
        </div>
        <label className="check"><input type="checkbox" checked={namespaced} onChange={e => setNamespaced(e.target.checked)} />Namespaced: its ops only as <code>plugin:op</code></label>
        <ErrorNote error={err} />
      </form>
      {review && (
        <div className="panel-body" style={{ borderTop: '1px solid var(--line)', display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><h3 className="mono">{review.name ?? '?'} {review.version}</h3>{review.compatible ? <Badge kind="ok">compatible</Badge> : <Badge kind="bad">needs another Daedala</Badge>}{!!review.collisions?.length && <Badge kind="bad">name collision</Badge>}</div>
          {review.contributes?.description && <p>{review.contributes.description}</p>}
          <dl className="kv">
            <dt>Source</dt><dd className="mono">{review.sourceLabel}</dd>
            <dt>Files</dt><dd>{review.files} file{review.files === 1 ? '' : 's'}</dd>
            <dt>Hash</dt><dd className="mono">{review.integrity}</dd>
            {review.codeHash && <><dt>Code hash</dt><dd className="mono">{review.codeHash}</dd></>}
            <dt>Folder</dt><dd className="mono">{review.dir}</dd>
            {review.contributes?.requires?.daedala && <><dt>Needs</dt><dd className="mono">daedala {review.contributes.requires.daedala}</dd></>}
            {!!review.dependencies.length && <><dt>Depends on</dt><dd className="mono">{review.dependencies.join(', ')} <span className="hint">(npm: not installed by Daedala)</span></dd></>}
          </dl>
          {!!review.links.length && <div className="note bad"><Icon name="triangle-alert" /><div>Links that point outside it: {review.links.map(l => `${l.path} → ${l.target}`).join(', ')}</div></div>}
          {review.collisions?.map(c => <ErrorNote key={c.message} error={{ code: c.code, message: c.message }} />)}
          {review.changed && <ChangedFiles c={review.changed} />}
          {review.contributes ? <ContribList d={review.contributes} /> : <ErrorNote error={{ code: 'inspect_failed', message: review.inspectError?.message ?? 'Could not look at what it contributes.', hint: 'Read its source before trusting it.' }} />}
          <div className="inline-form">
            <Action kind="primary" icon="shield-check" busy={busy} disabled={!review.compatible || !!review.collisions?.length} onClick={add} cli={cli([...argv, '--trust'])}>Trust and add…</Action>
            <button type="button" className="btn btn--secondary" onClick={() => setReview(null)}>Not now</button>
          </div>
        </div>
      )}
    </section>
  );
}

function NewPlugin({ p, onMade }: { p: Project; onMade: () => void }) {
  const [name, setName] = useState('');
  const [made, setMade] = useState<{ dir: string; files: string[]; next: string[] } | null>(null);
  const [err, setErr] = useState<any>(null);
  const argv = ['plugin', 'new', name.trim() || '<name>', '--project', p.dir];
  // (making a plugin trusts it, as the person asks here: the console's API wants that said, confirm)
  const go = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    try { setMade(await runOk(argv, { confirm: true })); onMade(); } catch (x) { setErr(x); }
  };
  return (
    <section className="section panel" aria-labelledby="new-pl-h">
      <div className="panel-head"><h2 id="new-pl-h">New plugin</h2><span className="hint">An op, a TSL node, a check scene, a unit test and docs, in plugins/&lt;name&gt;.</span></div>
      <form className="panel-body" style={{ display: 'grid', gap: 12 }} onSubmit={go}>
        <div className="field"><label htmlFor="pl-name">Name: lowercase letters, digits and -</label>
          <div className="inline-form"><input id="pl-name" className="input mono" value={name} onChange={e => setName(e.target.value)} placeholder="ivy" pattern="[a-z][a-z0-9-]*" spellCheck={false} /><Action type="submit" icon="plus" disabled={!name.trim()} cli={cli(argv)}>Make it</Action></div>
        </div>
        <ErrorNote error={err} />
        {made && <div className="note ok"><Icon name="circle-check" /><div>Made <span className="mono">{made.dir}</span>: {made.files.join(', ')}. Next: <span className="mono">{made.next.join(' && ')}</span></div></div>}
      </form>
    </section>
  );
}
