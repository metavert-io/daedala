import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Toasts } from '../lib/toast';
import { ConfirmHost, useConfirm } from './dialog';
import { Action, CopyCli, ErrorNote } from './ui';
import { parsePack } from '../lib/pack';

afterEach(cleanup);
// happy-dom's <dialog> has no showModal(): give it the open attribute, as a browser would
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
}

describe('CopyCli', () => {
  it('names the command it copies, and copies it', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    render(<Toasts><CopyCli text="daedala cache --project /p" /></Toasts>);
    const b = screen.getByRole('button', { name: 'Copy as CLI: daedala cache --project /p' });
    await act(async () => { fireEvent.click(b); });
    expect(write).toHaveBeenCalledWith('daedala cache --project /p');
    expect(await screen.findByText('Copied')).toBeTruthy();
  });
  it('every Action carries its command', () => {
    render(<Toasts><Action cli="daedala bake --project /p" onClick={() => {}}>Run bake</Action></Toasts>);
    expect(screen.getByRole('button', { name: 'Run bake' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy as CLI: daedala bake --project /p' })).toBeTruthy();
  });
});

describe('the styled confirm dialog', () => {
  function Asker({ onAnswer, check }: { onAnswer: (v: boolean) => void; check?: string }) {
    const ask = useConfirm();
    return <button onClick={async () => onAnswer(await ask({ title: 'Trust ivy?', body: <p>It runs with full access.</p>, confirm: 'Trust it', requireCheck: check }))}>ask</button>;
  }
  it('resolves true on confirm and false on cancel, never using window.confirm', async () => {
    const spy = vi.fn();
    Object.assign(window, { confirm: spy, alert: spy, prompt: spy });
    const answers: boolean[] = [];
    render(<Toasts><ConfirmHost><Asker onAnswer={v => answers.push(v)} /></ConfirmHost></Toasts>);
    await act(async () => { fireEvent.click(screen.getByText('ask')); });
    expect(screen.getByText('It runs with full access.')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByText('Trust it')); });
    await act(async () => { fireEvent.click(screen.getByText('ask')); });
    await act(async () => { fireEvent.click(screen.getByText('Cancel')); });
    expect(answers).toEqual([true, false]);
    expect(spy).not.toHaveBeenCalled();
  });
  it('a required check keeps the confirm button disabled until it is ticked', async () => {
    render(<Toasts><ConfirmHost><Asker onAnswer={() => {}} check="I have read it" /></ConfirmHost></Toasts>);
    await act(async () => { fireEvent.click(screen.getByText('ask')); });
    const ok = screen.getByText('Trust it') as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('checkbox')); });
    expect(ok.disabled).toBe(false);
  });
});

describe('ErrorNote', () => {
  it('shows the CLI error with its code and hint', () => {
    render(<ErrorNote error={{ code: 'unknown_op', message: "There is no op 'nois'.", hint: 'Did you mean noise?' }} />);
    expect(screen.getByRole('alert').textContent).toContain("There is no op 'nois'.");
    expect(screen.getByText(/unknown_op/)).toBeTruthy();   // behind Details
    expect(screen.getByText('Did you mean noise?')).toBeTruthy();
  });
});

describe('the preview pack', () => {
  it('reads the header and blocks the server writes', () => {
    const P = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), T = new Uint32Array([0, 1, 2]);
    let h = new TextEncoder().encode(JSON.stringify({ points: 3, tris: 1, lines: 0, bounds: [0, 0, 0, 1, 1, 0], fields: [], notes: [], blocks: { positions: { offset: 0, length: 9 }, tris: { offset: 36, length: 3 } } }));
    const pad = (4 - (h.length % 4)) % 4; h = new Uint8Array([...h, ...new Array(pad).fill(32)]);
    const buf = new Uint8Array(8 + h.length + 48);
    buf.set([68, 80, 86, 49]); new DataView(buf.buffer).setUint32(4, h.length, true); buf.set(h, 8);
    buf.set(new Uint8Array(P.buffer), 8 + h.length); buf.set(new Uint8Array(T.buffer), 8 + h.length + 36);
    const r = parsePack(buf.buffer);
    expect(r.header.tris).toBe(1); expect([...r.positions]).toEqual([...P]); expect([...r.tris!]).toEqual([0, 1, 2]); expect(r.lines).toBeNull();
  });
});

describe('the trust dialog', () => {
  it('lists what a refused project runs, and trusts it only when asked (project trust, confirmed)', async () => {
    const { TrustHost } = await import('./trust');
    const api = await import('../lib/api');
    const calls: { url: string; body: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });
      if (url === '/api/run' && body?.argv?.[0] === 'bake') return new Response(JSON.stringify({ ok: false, error: { code: 'project_untrusted', message: 'not trusted', details: { trust: { dir: '/p/stranger', name: 'stranger', state: 'untrusted', trusted: false, items: [{ kind: 'bake', label: 'bake bake', value: 'node evil.mjs' }] } } } }), { status: 409 });
      return new Response(JSON.stringify({ ok: true, code: 0, result: { ok: true, trusted: true } }), { status: 200 });
    }));
    render(<Toasts><TrustHost><div>app</div></TrustHost></Toasts>);
    await act(async () => { await api.run(['bake', '--project', '/p/stranger']).catch(() => {}); });
    expect(await screen.findByText('Trust stranger on this machine?')).toBeTruthy();
    expect(screen.getByText('node evil.mjs')).toBeTruthy();
    expect(calls.some(c => c.body?.argv?.[1] === 'trust')).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Trust this project' })); });
    const t = calls.find(c => c.body?.argv?.[1] === 'trust');
    expect(t?.body).toEqual({ argv: ['project', 'trust', '/p/stranger', '--yes'], confirm: true });
    vi.unstubAllGlobals();
  });
});
