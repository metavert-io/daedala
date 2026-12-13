// The browsers signed in to this console: when they signed in and were last seen, from where; sign any of them out.
import { getJson, postJson } from '../lib/api';
import { invalidate, useQuery } from '../lib/query';
import { useSession, type Device } from '../lib/projects';
import { useConfirm } from '../components/dialog';
import { useToast } from '../lib/toast';
import { ago } from '../lib/format';
import { Badge, CopyCli, ErrorNote, Icon, Spinner, Stat } from '../components/ui';

export function DevicesView() {
  const q = useQuery<{ devices: Device[] }>('devices', () => getJson('/api/devices'), { staleMs: 5000 });
  const session = useSession();
  const confirm = useConfirm();
  const toast = useToast();
  const list = q.data?.devices ?? [];
  const revoke = async (d: Device | 'others') => {
    const self = d !== 'others' && d.current;
    const ok = await confirm({
      title: d === 'others' ? 'Revoke every other browser?' : self ? 'Sign out this browser?' : `Revoke ${d.name}?`,
      body: <p>{d === 'others' ? 'Each of them has to pair again to come back.' : self ? 'You will need a new pairing code to come back.' : 'It has to pair again, with a new code, to come back.'}</p>,
      confirm: self ? 'Sign out' : 'Revoke', danger: true, cli: d === 'others' ? 'daedala console devices' : `daedala console revoke ${d.id}`,
    });
    if (!ok) return;
    const r = await postJson<{ revoked: number; signedOut: boolean }>(`/api/devices/${d === 'others' ? 'others' : d.id}/revoke`, {});
    if (r.signedOut) { location.href = '/'; return; }
    toast({ kind: 'ok', text: `Revoked ${r.revoked} browser${r.revoked === 1 ? '' : 's'}` });
    invalidate('devices');
  };
  const s = session.data;
  return (
    <main className="content" id="top">
      <div className="page-head">
        <div><h1>Devices</h1><p className="lead">The browsers signed in to this console. Each signed in with a pairing code or a sign-in link; signing one out ends its session at once.</p></div>
        <div className="actions">{list.length > 1 && <button type="button" className="btn btn--secondary" onClick={() => revoke('others')}><Icon name="log-out" />Revoke the others</button>}<CopyCli text="daedala console devices" /></div>
      </div>
      {s && <div className="stats" style={{ marginBottom: 32 }}>
        <Stat k="Signed in" v={list.length || '…'} d={list.length === 1 ? 'browser' : 'browsers'} />
        <Stat k="Listening" v={s.mode === 'local' ? 'This machine' : 'Network'} d={s.mode === 'local' ? 'localhost only' : `on ${s.listen}`} />
        <Stat k="Public address" v={s.publicUrl ? 'Set' : 'None'} d={s.publicUrl ?? 'no reverse proxy configured'} />
      </div>}
      <ErrorNote error={q.error} />
      {q.loading && <Spinner />}
      {!!list.length && (
        <ul className="list panel">
          {list.map(d => (
            <li key={d.id} className="row" style={{ flexWrap: 'wrap', paddingTop: 12, paddingBottom: 12 }}>
              <Icon name="radio" />
              <div className="grow" style={{ display: 'grid', gap: 2 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><strong>{d.name}</strong>{d.current && <Badge kind="ok">this browser</Badge>}<span className="mono hint">{d.id}</span></div>
                <div className="hint">Signed in {ago(d.created)} with {d.via === 'pair' ? 'a pairing code' : 'a sign-in link'}; last seen {ago(d.lastSeen)}{d.ip ? ` from ${d.ip}` : ''}</div>
              </div>
              <span className="action">
                <button type="button" className="btn btn--danger" onClick={() => revoke(d)} aria-label={d.current ? 'Sign out this browser' : `Revoke ${d.name}`}><Icon name="log-out" />{d.current ? 'Sign out' : 'Revoke'}</button>
                <CopyCli text={`daedala console revoke ${d.id}`} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <section className="section" style={{ marginTop: 40 }} aria-labelledby="add-dev-h">
        <div className="section-head"><h2 id="add-dev-h">Sign in another browser</h2></div>
        <div className="card card-pad" style={{ display: 'grid', gap: 12 }}>
          <p>Open this console's address in it ({location.origin}), then type a pairing code from the machine the console runs on:</p>
          <div className="inline-form"><code style={{ flex: 1 }}>daedala console pair</code><CopyCli text="daedala console pair" label="Copy the command" /></div>
        </div>
      </section>
    </main>
  );
}
