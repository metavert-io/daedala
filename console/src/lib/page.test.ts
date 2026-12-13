import { describe, expect, it } from 'vitest';
import { isBusy, openHref, pageState, type PageBuild, type PageStatus, markOpenIntent, takeOpenIntent } from './page';

const st = (x: Partial<PageStatus>): PageStatus => ({ viewable: true, canBuild: true, built: '2026-12-13T10:00:00Z', stale: false, ...x });
const build = (state: PageBuild['state'], error: PageBuild['error'] = null): PageBuild => ({ state, step: 'build', steps: ['build'], started: '', ended: null, error, job: null, jobs: [], progress: null, output: [] });

describe('a page in a line', () => {
  it('says what opening it will do', () => {
    expect(pageState(st({}))).toEqual({ text: 'Built and up to date.', tone: 'ok' });
    expect(pageState(st({ stale: true, newestFile: 'web/src/main.js' })).text).toBe('Out of date (web/src/main.js changed): View builds it again first.');
    expect(pageState(st({ built: null, needsBake: true })).text).toMatch(/bakes its data, then builds it/);
    expect(pageState(st({ built: null, canBuild: false })).tone).toBe('bad');
    expect(pageState({ viewable: false, message: 'Its daedala.json has no page.dist.' }).text).toBe('Its daedala.json has no page.dist.');
  });
  it('a build under way or failed comes first', () => {
    expect(pageState(st({ stale: true }), build('baking')).text).toMatch(/Baking/);
    expect(pageState(st({}), build('failed', { code: 'build_failed', message: 'The page\'s build (vite) failed.' })).tone).toBe('bad');
    expect(isBusy(build('building'))).toBe(true);
    expect(isBusy(build('done'))).toBe(false);
    expect(isBusy(null)).toBe(false);
  });
  it('opens through the console, which builds it first and hands over a ticket', () => {
    expect(openHref('city@econ')).toBe('/open/city%40econ');
  });
});

describe('opening a page only on purpose (round 3, finding 5)', () => {
  it('a View click leaves a one-time intent; a link from elsewhere has none, and an intent works once, for a minute', () => {
    localStorage.clear();
    expect(takeOpenIntent('city', null)).toBe(false);
    expect(takeOpenIntent('city', 'guess')).toBe(false);
    const n = markOpenIntent('city', 1000);
    expect(openHref('city', n)).toBe(`/open/city?i=${n}`);
    expect(takeOpenIntent('city', n, 2000)).toBe(true);
    expect(takeOpenIntent('city', n, 2000)).toBe(false);
    const late = markOpenIntent('city', 1000);
    expect(takeOpenIntent('city', late, 1000 + 61_000)).toBe(false);
    const other = markOpenIntent('forest', 1000);
    expect(takeOpenIntent('city', other, 2000)).toBe(false);
  });
});
