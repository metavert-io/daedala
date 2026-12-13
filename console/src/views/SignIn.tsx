// The sign-in page of a browser with no session: a pairing code from `daedala console pair` (or the console's own
// terminal), no username or password; or a one-time link from `daedala console url`, which signs in on its own (main.tsx).
import { useRef, useState, type FormEvent } from 'react';
import { ApiError, pair } from '../lib/api';
import { CopyCli, ErrorNote, Icon } from '../components/ui';
import { Mark } from '../App';

const ALPHABET = /[^ABCDEFGHJKMNPQRSTVWXYZ23456789]/g;
const shape = (v: string) => { const c = v.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(ALPHABET, '').slice(0, 8); return c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c; };

// a one-time link that did not sign in (used, or expired): said here (kept for this tab across the reload that follows a
// link opened in a tab already on the console)
type Err = { code?: string; message?: string; hint?: string } | null;
const LINK_ERROR = 'daedala.linkError';
let linkError: Err = (() => { try { const v = sessionStorage.getItem(LINK_ERROR); sessionStorage.removeItem(LINK_ERROR); return v ? JSON.parse(v) : null; } catch { return null; } })();
export const setLinkError = (e: unknown) => {
  const a = e as ApiError;
  linkError = { code: a?.code, message: a?.code === 'bad_code' ? 'That sign-in link has expired or was used already.' : a?.message ?? String(e), hint: 'A link from `daedala console url` works once, within 10 minutes: run it again for a new one, or use a pairing code.' };
  try { sessionStorage.setItem(LINK_ERROR, JSON.stringify(linkError)); } catch { /* this page only */ }
};

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState<Err>(() => { try { sessionStorage.removeItem(LINK_ERROR); } catch { /* none */ } return linkError; });
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (code.replace('-', '').length !== 8) { setErr({ code: 'bad_code', message: 'A pairing code has 8 letters and digits.', hint: 'Type it as the terminal prints it, with or without the dash.' }); return; }
    setBusy(true); setErr(null);
    try { await pair(code); linkError = null; try { sessionStorage.removeItem(LINK_ERROR); } catch { /* none */ } onSignedIn(); }
    catch (x) { const a = x as ApiError; setErr({ code: a.code, message: a.message, hint: a.hint }); setCode(''); input.current?.focus(); }
    finally { setBusy(false); }
  };
  return (
    <main className="content" id="top" style={{ maxWidth: 640, margin: '0 auto', paddingTop: 72 }}>
      <div className="brand" style={{ padding: 0, marginBottom: 32 }}><Mark /><span>Daedala console</span></div>
      <h1>Sign in to this console</h1>
      <p className="lead" style={{ marginTop: 12, fontSize: 17, color: 'var(--soft)' }}>Pair this browser with a code from the machine the console runs on. Run this there, or look at the terminal where the console started:</p>
      <div className="card card-pad" style={{ marginTop: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
        <code style={{ flex: 1, fontSize: 15 }}>daedala console pair</code>
        <CopyCli text="daedala console pair" label="Copy the command" />
      </div>
      <form onSubmit={submit} className="card card-pad" style={{ marginTop: 16, display: 'grid', gap: 12 }}>
        <div className="field">
          <label htmlFor="pair-code">Pairing code</label>
          <div className="inline-form">
            <input id="pair-code" ref={input} className="input mono" style={{ fontSize: 22, letterSpacing: '0.12em', height: 52, maxWidth: 260 }} value={code} onChange={e => setCode(shape(e.target.value))} placeholder="ABCD-EFGH" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} autoFocus inputMode="text" />
            <button type="submit" className="btn btn--primary" style={{ height: 52 }} disabled={busy}>{busy ? <Icon name="loader-circle" className="spin" /> : <Icon name="shield-check" />}Sign in</button>
          </div>
        </div>
        <p className="hint">A code lasts 10 minutes and works once. Signing in remembers this browser; you can sign it out from Devices, or with <code>daedala console revoke</code>.</p>
        <ErrorNote error={err} />
      </form>
      <p className="hint" style={{ marginTop: 20 }}>Or open a one-time sign-in link: <code>daedala console url</code> prints one for each address the console answers on. It works once, within 10 minutes.</p>
      <p style={{ marginTop: 20 }}><a className="link" href="/guide">Read the guide to Daedala</a></p>
    </main>
  );
}
