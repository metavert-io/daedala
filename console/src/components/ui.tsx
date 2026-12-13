import { useState, type CSSProperties, type ReactNode } from 'react';
import { ICONS, type IconName } from '../icons/icons';
import { kindIcon } from '../lib/catalog';
import { categoryColor } from '../lib/palette';
import { useToast } from '../lib/toast';
import { plain } from '../lib/errors';

export function Icon({ name, className = '', label, size }: { name: IconName; className?: string; label?: string; size?: number }) {
  return (
    <svg className={`ic ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label} width={size} height={size}
      dangerouslySetInnerHTML={{ __html: ICONS[name] }} />
  );
}

export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* none */ }
    ta.remove();
    return ok;
  }
}

// "Copy as CLI": every action in the console carries the command line it stands for.
export function CopyCli({ text, className = '', label = 'Copy as CLI' }: { text: string; className?: string; label?: string }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  return (
    <button type="button" className={`icon-btn ${done ? 'copied' : ''} ${className}`} title={`${label}: ${text}`} aria-label={`${label}: ${text}`} data-cli={text}
      onClick={async () => { const ok = await copyText(text); setDone(ok); toast(ok ? { kind: 'ok', text: 'Copied', detail: text } : { kind: 'bad', text: 'Could not copy', detail: text }); setTimeout(() => setDone(false), 1400); }}>
      <Icon name={done ? 'check' : 'terminal'} />
    </button>
  );
}

export function Badge({ kind, children, dot = false, mono = false, title }: { kind?: 'ok' | 'warn' | 'bad' | 'info'; children: ReactNode; dot?: boolean; mono?: boolean; title?: string }) {
  return <span className={`badge ${kind ?? ''} ${mono ? 'mono' : ''}`} title={title}>{dot && <i className="dot" />}{children}</span>;
}

// What a catalog entry is, by shape: its kind's icon and name, in the ink colours (colour belongs to the category)
export function KindTag({ kind }: { kind: string }) {
  return <span className="kind-tag"><Icon name={kindIcon(kind)} />{kind}</span>;
}
// A category: a dot in its colour (lib/palette.ts) and its name on a faint tint of it; the name stays in ink.
// colour: the category whose colour it wears, when that differs from the name shown (a preset wears its op's).
export function CategoryTag({ category, colour }: { category: string; colour?: string }) {
  return <span className="cat-tag" style={catStyle(colour ?? category)}><i className="cat-dot" aria-hidden="true" />{category}</span>;
}
export const catStyle = (category: string) => ({ '--cat': categoryColor(category) }) as CSSProperties;

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="muted" role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Icon name="loader-circle" className="spin" />{label}</span>;
}

export type ErrLike = { code?: string; message?: string; hint?: string; node?: string; op?: string; details?: unknown } | null | undefined;
export function ErrorNote({ error, title }: { error: ErrLike; title?: string }) {
  const p = plain(error);
  if (!p || !error) return null;
  return (
    <div className="note bad" role="alert">
      <Icon name="circle-alert" />
      <div className="err">
        {title && <strong>{title}</strong>}
        <span>{error.node ? <><span className="mono">{error.node}</span>{error.op ? <span className="muted"> ({error.op})</span> : null}: </> : null}{p.message}</span>
        {p.hint && <span className="hint">{p.hint}</span>}
        {p.technical && <details><summary className="hint" style={{ cursor: 'pointer' }}>Details</summary><pre className="pre wrap" style={{ marginTop: 6 }}>{p.technical}</pre></details>}
      </div>
    </div>
  );
}

export function Empty({ title, children, icon = 'circle-dashed' }: { title: string; children?: ReactNode; icon?: IconName }) {
  return <div className="empty"><Icon name={icon} className="ic-20" /><h3>{title}</h3>{children}</div>;
}

export function Stat({ k, v, d }: { k: string; v: ReactNode; d?: ReactNode }) {
  return <div className="stat"><div className="k">{k}</div><div className="v">{v}</div>{d !== undefined && <div className="d">{d}</div>}</div>;
}

// A button with the command it runs beside it
export function Action({ children, cli, onClick, kind = 'secondary', icon, disabled, busy, type = 'button', title }: { children: ReactNode; cli: string; onClick?: () => void; kind?: 'primary' | 'secondary' | 'danger'; icon?: IconName; disabled?: boolean; busy?: boolean; type?: 'button' | 'submit'; title?: string }) {
  return (
    <span className="action">
      <button type={type} className={`btn btn--${kind}`} onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined} title={title}>
        {busy ? <Icon name="loader-circle" className="spin" /> : icon ? <Icon name={icon} /> : null}{children}
      </button>
      <CopyCli text={cli} />
    </span>
  );
}

export function Source({ source, agent }: { source: string; agent?: string }) {
  return <span className={`src ${source}`} title={agent ? `${source}, ${agent}` : source}>{source}{agent ? ` · ${agent.split('/')[0]}` : ''}</span>;
}
