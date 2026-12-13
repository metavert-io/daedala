import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, authHeaders, eventStream, parseSse, sessionKey, setSessionKey, takeSigninCode } from './api';

afterEach(() => { setSessionKey(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the session key', () => {
  it('goes with every API request as x-daedala-key, from this origin\'s storage', async () => {
    expect(authHeaders({ accept: 'x' })).toEqual({ accept: 'x' });
    setSessionKey('k'.repeat(43));
    expect(sessionKey()).toBe('k'.repeat(43));
    expect(authHeaders({ accept: 'x' })['x-daedala-key']).toBe('k'.repeat(43));
    const f = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', f);
    await apiFetch('/api/geometry?x=1');
    expect(f.mock.calls[0][1].headers['x-daedala-key']).toBe('k'.repeat(43));
    expect(f.mock.calls[0][1].credentials).toBe('same-origin');
  });
});

describe('a one-time sign-in link', () => {
  it('its code is taken out of the address at once', () => {
    const replace = vi.fn();
    const code = 'Ab3_-'.repeat(9);
    expect(takeSigninCode({ hash: `#signin=${code}`, pathname: '/p/x', search: '?a=1' }, replace)).toBe(code);
    expect(replace).toHaveBeenCalledWith('/p/x?a=1');
    expect(takeSigninCode({ hash: '#top', pathname: '/', search: '' }, replace)).toBe(null);
    expect(takeSigninCode({ hash: '#signin=<script>', pathname: '/', search: '' }, replace)).toBe(null);
    expect(replace).toHaveBeenCalledTimes(1);
  });
});

describe('server-sent events, read with fetch', () => {
  it('splits a stream into events, keeping what is not finished', () => {
    const a = parseSse('retry: 2000\n\nid: 3\nevent: job\ndata: {"seq":3}\n\n: keep-alive\n\nevent: end\ndata: {"st');
    expect(a.events).toEqual([{ event: 'job', data: '{"seq":3}', id: '3' }]);
    expect(a.rest).toBe('event: end\ndata: {"st');
    const b = parseSse(`${a.rest}ate":"done"}\r\n\r\ndata: one\ndata: two\n\n`);
    expect(b.events).toEqual([{ event: 'end', data: '{"state":"done"}' }, { event: 'message', data: 'one\ntwo' }]);
    expect(b.rest).toBe('');
  });
  it('reads again from the last event after a drop, and sends the key', async () => {
    setSessionKey('k'.repeat(43));
    const bodies = ['id: 1\nevent: job\ndata: 1\n\nid: 2\nevent: job\ndata: 2\n\n', 'id: 3\nevent: job\ndata: 3\n\nevent: end\ndata: {}\n\n'];
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url); expect((init.headers as Record<string, string>)['x-daedala-key']).toBe('k'.repeat(43));
      return new Response(bodies.shift() ?? '', { headers: { 'content-type': 'text/event-stream' } });
    }));
    const got: string[] = [];
    await new Promise<void>(done => {
      const stop = eventStream('/api/jobs/j1/events', e => { got.push(`${e.event}:${e.data}`); if (e.event === 'end') { stop(); done(); } }, { next: last => `/api/jobs/j1/events?after=${last}`, retryMs: 1 });
    });
    expect(got).toEqual(['job:1', 'job:2', 'job:3', 'end:{}']);
    expect(urls).toEqual(['/api/jobs/j1/events', '/api/jobs/j1/events?after=2']);
  });
});
