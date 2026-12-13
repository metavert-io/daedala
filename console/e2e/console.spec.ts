// The console end to end: projects listed, a graph opened, a node inspected, a param changed and cooked again, and the
// console's own action in Activity; plus sign-in (pairing codes, one-time links), keyboard use, Copy as CLI, the plugin
// and project trust dialogs, and project pages.
import { test, expect, type Page } from '@playwright/test';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
// @ts-expect-error a plain .mjs helper
import { makeFixture } from './fixture.mjs';

test.describe.configure({ mode: 'serial' });
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
let fx: { root: string; home: string; projects: string[] }, server: ChildProcess, base = '', token = '';
const env = () => ({ ...process.env, DAEDALA_HOME: fx.home });

test.beforeAll(async () => {
  fx = makeFixture(join(process.env.DAEDALA_E2E_DIR ?? tmpdir(), `daedala-console-e2e-${process.pid}`));
  server = spawn(process.execPath, [BIN, 'console', '--port', '0'], { env: { ...process.env, DAEDALA_HOME: fx.home }, stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise<number>((res, rej) => { server.stdout!.on('data', d => { const m = /localhost:(\d+)/.exec(String(d)); if (m) res(Number(m[1])); }); server.once('exit', c => rej(new Error(`the console exited with ${c}`))); });
  base = `http://127.0.0.1:${port}`;
  token = JSON.parse(readFileSync(join(fx.home, 'console.json'), 'utf8')).token;
});
test.afterAll(() => { server?.kill('SIGTERM'); });

// a one-time sign-in link from `daedala console url`: its code goes in the fragment of the page to open, which the app
// takes out of the address at once and trades for this browser's session
const signinCode = () => /#signin=([A-Za-z0-9_-]+)/.exec(execFileSync(process.execPath, [BIN, 'console', 'url', '--base', base], { env: env(), encoding: 'utf8' }))![1];
async function signIn(page: Page, next = '/') {
  await page.goto(`${base}${next}#signin=${signinCode()}`);
  await page.waitForURL(u => u.pathname === next.split('?')[0] && !u.hash);
  await page.waitForFunction(() => !!localStorage.getItem('daedala.key'));
}

test('without a session the console shows its sign-in page, which asks for a pairing code', async ({ page }) => {
  await page.goto(base + '/');
  await expect(page.getByRole('heading', { name: 'Sign in to this console' })).toBeVisible();
  await expect(page.getByLabel('Pairing code')).toBeVisible();
  await expect(page.getByText('daedala console pair', { exact: true })).toBeVisible();
  // the old token links sign nobody in, whatever they hold, and say how to sign in now
  for (const t of ['nope', token]) {
    const old = await page.goto(`${base}/login?token=${encodeURIComponent(t)}`);
    expect(old?.status()).toBe(410);
    await expect(page.getByRole('heading', { name: 'Sign-in links have changed' })).toBeVisible();
  }
  // a one-time link works once: opened again, it signs nobody in
  const code = signinCode();
  await page.goto(`${base}/#signin=${code}`);
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  await page.evaluate(() => localStorage.clear());
  await page.context().clearCookies();
  await page.goto(`${base}/catalog#signin=${code}`);
  await expect(page.getByRole('heading', { name: 'Sign in to this console' })).toBeVisible();
  await expect(page.getByText(/expired or was used already/)).toBeVisible();
  // a new link opened in this very tab (only the fragment changes, so the page does not load again): it signs in
  await page.goto(`${base}/catalog#signin=${signinCode()}`);
  await expect(page.getByRole('heading', { name: 'Sign in to this console' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem('daedala.key'))).toBe(true);
  expect(new URL(page.url()).hash).toBe('');
});

test("the session is a cookie and a key: the cookie alone, which every server on this host name gets, opens nothing", async ({ page }) => {
  await signIn(page);
  const r = await page.evaluate(async () => ({
    alone: (await fetch('/api/session')).status,
    keyed: (await fetch('/api/session', { headers: { 'x-daedala-key': localStorage.getItem('daedala.key') ?? '' } })).status,
    thumb: (await fetch('/api/thumb?dir=x')).status,
  }));
  expect(r).toEqual({ alone: 401, keyed: 200, thumb: 404 });
});

test('Projects lists both fixture projects with their state', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  const alpha = page.getByRole('article', { name: 'Alpha hills' }), beta = page.getByRole('article', { name: 'Beta stone' });
  await expect(alpha).toBeVisible(); await expect(beta).toBeVisible();
  // the project's own thumbnail, with its alt text; a project without one gets its initials
  await expect(alpha.getByRole('img', { name: 'Green hills with grey rocks' })).toBeVisible();
  await expect(beta.getByRole('img', { name: 'Beta stone: no thumbnail yet' })).toBeVisible();
  // a git worktree is a branch of the project, collapsed until asked for
  await expect(page.getByRole('article', { name: /alpha/i })).toHaveCount(1);
  await alpha.getByRole('button', { name: /1 other branch/ }).click();
  await expect(alpha.getByRole('link', { name: 'feature' })).toBeVisible();
  await expect(alpha.getByText('2 of 2')).toBeVisible();
  await expect(beta.getByText(/Last bake/)).toBeVisible();
  await expect(alpha.getByText(/kB/)).toBeVisible();
});

test('open a project and see its graph, every node coloured by its state', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Alpha hills' }).first().click();
  await expect(page.getByRole('heading', { name: 'Alpha hills', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'scenes/start.ts' })).toBeVisible();
  await page.getByRole('link', { name: 'Open the graph' }).click();
  const nodes = page.locator('.gnode');
  await expect(nodes).toHaveCount(8);
  await expect(page.getByRole('button', { name: /^rocks, copytopoints \(place\), cached/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^a_hill, assert \(check\), kept in memory only/ })).toBeVisible();
});

test('inspect a node: settings with their schema, docs, output stats, the 3D preview and why it re-cooked', async ({ page }) => {
  await signIn(page, '/p/alpha/graph');
  await page.getByRole('button', { name: /^rocks, copytopoints/ }).first().click();
  const insp = page.getByRole('complementary', { name: 'Node rocks' });
  await expect(insp.getByText('copytopoints v1')).toBeVisible();
  await expect(insp.getByRole('button', { name: /rock$/ })).toBeVisible();   // an input, to jump to
  await insp.getByRole('tab', { name: 'Settings' }).click();
  await expect(insp.getByText('align', { exact: true })).toBeVisible();
  await expect(insp.getByText(/default "none"|enum|string/).first()).toBeVisible();
  await insp.getByRole('tab', { name: 'Output' }).click();
  await expect(insp.getByText('2,580')).toBeVisible();
  await insp.getByRole('tab', { name: '3D' }).click();
  await expect(insp.locator('canvas')).toBeVisible();
  await expect(insp.getByText(/2,580 points, \d[\d,]* triangles/)).toBeVisible();
  await insp.getByRole('tab', { name: 'Docs' }).click();
  await expect(insp.getByText(/copytopoints/).first()).toBeVisible();
});

test('change a param, cook again, and see what re-cooked', async ({ page }) => {
  const alpha = fx.projects[0];
  await signIn(page, '/p/alpha/params');
  const input = page.getByRole('spinbutton', { name: 'rock_radius Value' });
  await expect(input).toHaveValue('0.2');
  await input.fill('0.3');
  await page.getByRole('button', { name: 'Apply and cook' }).click();
  await expect(page.getByText(/Cooked scenes\/start\.ts: \d+ nodes? cooked again/)).toBeVisible();
  expect(JSON.parse(readFileSync(join(alpha, 'daedala.params.json'), 'utf8'))).toEqual({ rock_radius: 0.3 });
  await expect(page.getByText(/rock \d/).first()).toBeVisible();   // the sphere re-cooked
  // the graph now has the new keys cooked
  await page.goto(`${base}/p/alpha/graph`);
  await page.getByRole('button', { name: /^rock, sphere \(\w+\), cached/ }).click();
  await page.getByRole('tab', { name: 'Why' }).click();
  await expect(page.getByText('its settings changed')).toBeVisible();
  await expect(page.getByText('changed: radius')).toBeVisible();
  // the CLI sees the same value
  const out = JSON.parse(execFileSync(process.execPath, [BIN, 'params', '--project', alpha, '--json'], { env: { ...process.env, DAEDALA_HOME: fx.home }, encoding: 'utf8' }));
  expect(out.params[0]).toMatchObject({ name: 'rock_radius', value: 0.3, from: 'file' });
});

test('the console\'s actions show in Activity, tagged console, live', async ({ page }) => {
  await signIn(page, '/p/alpha/activity');
  await expect(page.getByText('Live')).toBeVisible();
  await page.getByRole('button', { name: /^console \d/ }).click();
  await expect(page.locator('.run').first().getByText('console', { exact: true })).toBeVisible();
  await expect(page.locator('.run').first().getByText('cook start', { exact: true })).toBeVisible();
  // a cook from the command line arrives while the page is open
  execFileSync(process.execPath, [BIN, 'cook', join(fx.projects[0], 'scenes', 'start.ts'), '--force', '--json'], { env: { ...process.env, DAEDALA_HOME: fx.home, DAEDALA_SOURCE: 'cli' } });
  await page.getByRole('button', { name: /^cli \d/ }).click();
  await expect(page.locator('.run').first().locator('.when')).toContainText('8 cooked');
});

test('a bake runs as a job with progress, from the project page', async ({ page }) => {
  await signIn(page, '/p/beta');
  await page.getByRole('button', { name: 'Run bake' }).click();
  await expect(page.getByText(/Done in .*: 1 file written/)).toBeVisible();
  await page.getByRole('button', { name: /^Jobs/ }).click();
  await expect(page.getByRole('dialog', { name: 'Jobs' }).getByText(/bake bake --project/)).toBeVisible();
});

test('Copy as CLI puts the command line on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await signIn(page, '/p/alpha/cache');
  const btn = page.getByRole('button', { name: /^Copy as CLI: daedala cache --prune --project .* --stale$/ });
  await btn.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`daedala cache --prune --project ${fx.projects[0]} --stale`);
  await expect(page.getByText('Copied', { exact: true })).toBeVisible();
});

test('keyboard: Tab reaches a graph node, Enter opens the inspector, Escape-free close works', async ({ page }) => {
  await signIn(page, '/p/beta/graph');
  await page.locator('.gnode').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('complementary', { name: /^Node / })).toBeVisible();
  await page.getByRole('tab', { name: 'Overview' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Close the inspector' }).click();
  await expect(page.getByRole('complementary', { name: /^Node / })).toHaveCount(0);
});

test('adding a plugin: review first, then a styled dialog that says it runs with full access', async ({ page }) => {
  const dir = join(fx.root, 'plugin-src');
  execFileSync(process.execPath, [BIN, 'plugin', 'new', 'ivy', '--dir', dir, '--json'], { env: { ...process.env, DAEDALA_HOME: fx.home } });
  let dialogs = 0;
  page.on('dialog', d => { dialogs++; d.dismiss(); });
  await signIn(page, '/p/alpha/plugins');
  await page.getByLabel(/^Source:/).fill(dir);
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: /^ivy/ })).toBeVisible();
  await expect(page.getByText(/Hash/)).toBeVisible();
  await page.getByRole('button', { name: 'Trust and add…' }).click();
  const modal = page.getByRole('dialog', { name: /Trust and add ivy/ });
  await expect(modal.getByText(/runs with full access to your files/)).toBeVisible();
  const ok = modal.getByRole('button', { name: 'Trust and add it' });
  await expect(ok).toBeDisabled();
  await modal.getByRole('checkbox').check();
  await ok.click();
  await expect(page.getByText('Added ivy')).toBeVisible();
  await expect(page.locator('li').filter({ hasText: 'ivy' }).getByText('ok', { exact: true })).toBeVisible();
  expect(dialogs).toBe(0);   // never the browser's alert, confirm or prompt
});


test('sign in with a pairing code; the browser shows in Devices', async ({ browser }) => {
  const ctx = await browser.newContext(), page = await ctx.newPage();
  await page.goto(base + '/');
  const out = execFileSync(process.execPath, [BIN, 'console', 'pair'], { env: { ...process.env, DAEDALA_HOME: fx.home }, encoding: 'utf8' });
  const code = /Pairing code: (\S+)/.exec(out)![1];
  await page.getByLabel('Pairing code').fill('ABCD-EFGH');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/not right, or it has expired/)).toBeVisible();
  await page.getByLabel('Pairing code').fill(code.toLowerCase());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.goto(base + '/devices');
  await expect(page.getByText('this browser')).toBeVisible();
  await expect(page.getByText(/with a pairing code/).first()).toBeVisible();
  await ctx.close();
});

test('a scene folder with a helper module: the graph offers only real scenes and never crashes', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await signIn(page, '/p/beta/graph');
  await expect(page.locator('.gnode').first()).toBeVisible();
  await expect(page.getByLabel('Scene').locator('option')).toHaveText(['scenes/stone.ts']);
  await page.goto(`${base}/p/beta/graph?scene=scenes%2Fa-helper.ts`);
  await expect(page.getByText(/is not a scene: it has no graph as its default export/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('select a node: its lineage lights up, the rest dims; search jumps to a node', async ({ page }) => {
  await signIn(page, '/p/alpha/graph');
  await page.getByRole('button', { name: /^rock, sphere/ }).click();
  await expect(page.locator('.gnode[data-node="rocks"]')).not.toHaveClass(/dim/);
  await expect(page.locator('.gnode[data-node="rocks_are_closed"]')).not.toHaveClass(/dim/);
  await expect(page.locator('.gnode[data-node="hills"]')).toHaveClass(/dim/);
  await expect(page.locator('.gnode[data-node="spots"]')).toHaveClass(/dim/);
  await page.getByLabel('Find a node').fill('rocks_ar');
  await page.getByLabel('Find a node').press('Enter');
  await expect(page.getByRole('complementary', { name: 'Node rocks_are_closed' })).toBeVisible();
});

test('edit a param on the node: a preview of what re-cooks, then cook; why it cooked again; compare the versions', async ({ page }) => {
  await signIn(page, '/p/alpha/graph?node=rock');
  const insp = page.getByRole('complementary', { name: 'Node rock' });
  await insp.getByRole('tab', { name: 'Edit' }).click();
  await expect(insp.getByText('feeds this node')).toBeVisible();
  await insp.getByRole('spinbutton', { name: /rock_radius/ }).fill('0.35');
  await expect(insp.getByText(/Cooks 3 nodes again: rock, rocks, rocks_are_closed/)).toBeVisible();
  await expect(page.locator('.gnode[data-node="rocks"]')).toHaveClass(/affected/);
  await expect(page.locator('.gnode[data-node="hills"]')).not.toHaveClass(/affected/);
  await insp.getByRole('button', { name: 'Apply and cook' }).click();
  await expect(insp.getByText(/Cooks \d+ nodes? again/)).toHaveCount(0, { timeout: 30000 });
  expect(JSON.parse(readFileSync(join(fx.projects[0], 'daedala.params.json'), 'utf8'))).toEqual({ rock_radius: 0.35 });
  await insp.getByRole('tab', { name: 'Why' }).click();
  await insp.getByRole('button', { name: 'Show the path back to the change' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'cooked again' })).toContainText('changed its settings (radius)');
  await page.getByRole('button', { name: 'Compare' }).click();
  const cmp = page.getByRole('region', { name: 'Compare two versions' });
  await expect(cmp.getByText('radius: 0.3 → 0.35')).toBeVisible();
  await expect(page.locator('.gnode[data-node="rock"]')).toHaveClass(/changed-settings/);
});

test('replay the last cook, node by node', async ({ page }) => {
  await signIn(page, '/p/alpha/graph');
  await page.getByRole('button', { name: 'Replay' }).click();
  const bars = page.getByRole('list', { name: 'The last cook, node by node' }).getByRole('listitem');
  await expect(bars.first()).toBeVisible();
  await bars.first().click();
  await expect(page.locator('.gnode.replay')).toHaveCount(1);
});

test('a big graph (300 nodes): groups collapse, it draws fast, search opens the group', async ({ page }) => {
  await signIn(page, '/');
  const t0 = Date.now();
  await page.goto(`${base}/p/gamma/graph`);
  await expect(page.locator('.gnode.group')).toHaveCount(6);
  expect(Date.now() - t0).toBeLessThan(20000);
  await page.getByLabel('Find a node').fill('house_49');
  await page.getByLabel('Find a node').press('Enter');
  await expect(page.getByRole('complementary', { name: 'Node house_49' })).toBeVisible();
  await expect(page.locator('.gnode.group')).toHaveCount(5);
  await page.getByRole('button', { name: 'Groups' }).click();
  await expect(page.locator('.gnode')).toHaveCount(300);
});

test('the catalog: search, an entry in full with its CLI and MCP snippets', async ({ page }) => {
  await signIn(page, '/catalog');
  await page.getByLabel('Search').fill('shallow water');
  await page.getByRole('listitem').filter({ hasText: /^shallow/ }).first().click();
  const d = page.locator('.catalog-detail');
  await expect(d.getByRole('heading', { name: 'shallow' })).toBeVisible();
  await expect(d.getByText('daedala describe shallow')).toBeVisible();
  await expect(d.getByText('"name":"daedala_describe"')).toBeVisible();
  await expect(d.getByRole('button', { name: /Copy mcp tool call/ })).toBeVisible();
  await page.getByRole('button', { name: /^Solvers/ }).click();
  await expect(page.getByRole('listitem').first()).toContainText('solver');
  // without search words the list is grouped by category; the category chips filter it, several at once, in the URL
  await page.getByLabel('Search').fill('');
  await page.getByRole('button', { name: /^Everything/ }).click();
  const cats = page.getByRole('group', { name: 'Category' });
  await cats.getByRole('button', { name: /^city\b/ }).click();
  await cats.getByRole('button', { name: /^simulate\b/ }).click();
  await expect(page).toHaveURL(/cat=simulate%2Ccity/);
  await expect(page.locator('.cat-group-head')).toHaveText([/^simulate/, /^city/]);
  await expect(cats.getByRole('button', { name: /^simulate\b/ })).toHaveAttribute('aria-pressed', 'true');
  await cats.getByRole('button', { name: /^All/ }).click();
  await expect(page).not.toHaveURL(/cat=/);
});

test('the guide: in the console, searchable, and readable before signing in', async ({ page, browser }) => {
  await signIn(page, '/guide');
  await expect(page.getByRole('heading', { name: '8. The console' })).toBeVisible();
  await page.getByLabel('Search the guide').fill('pairing code');
  await expect(page.getByRole('heading', { name: '8. The console' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '4. Scenes and graphs' })).toHaveCount(0);
  const ctx = await browser.newContext(), anon = await ctx.newPage();
  await anon.goto(base + '/guide');
  await expect(anon.getByRole('heading', { name: '1. What Daedala is' })).toBeVisible();
  expect((await (await anon.request.get(base + '/guide.md')).text()).startsWith('# The Daedala guide')).toBe(true);
  await ctx.close();
});

// ------------------------------------------------------------------ project pages (round 3)
test('an example with a page: View bakes and builds it through the console the first time, then shows it on its own address', async ({ page, context }) => {
  test.setTimeout(90000);
  await signIn(page);
  const examples = page.getByRole('region', { name: 'Examples' });
  await expect(examples.getByRole('heading', { name: 'Examples' })).toBeVisible();
  const delta = examples.getByRole('article', { name: 'Delta page' });
  await expect(delta.getByText('Example', { exact: true })).toBeVisible();
  const view = delta.getByRole('link', { name: 'View the page of Delta page' });
  await expect(view).toHaveText(/Bake and view/);
  const [tab] = await Promise.all([context.waitForEvent('page'), view.click()]);
  // the console bakes and builds it (the page address builds nothing), then hands over to the page address
  await expect(tab.getByRole('heading', { name: 'Delta page: getting the page ready' })).toBeVisible({ timeout: 30000 });
  await expect(tab.getByRole('heading', { name: 'Delta page', exact: true, level: 1 })).toBeVisible({ timeout: 60000 });
  await expect(tab.locator('#out')).toHaveText('ramp: 1024 values');
  const consolePort = new URL(base).port, pagePort = new URL(tab.url()).port;
  expect(pagePort).not.toBe(consolePort);
  expect(new URL(tab.url()).pathname).toBe('/view/delta/');
  // the console shows the build as done, and the project page offers View
  await page.goto(`${base}/p/delta`);
  await expect(page.getByRole('heading', { name: 'Page', level: 2 })).toBeVisible();
  await expect(page.getByText('Built and up to date.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View the page' }).first()).toHaveAttribute('href', '/open/delta');
  await tab.close();
});

test("the page's address: byte ranges and MIME types for its files, and no way into the console's API", async ({ page, context }) => {
  await signIn(page, '/p/delta');
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'View the page' }).first().click()]);
  await expect(tab.locator('#out')).toHaveText('ramp: 1024 values', { timeout: 30000 });
  const r = await tab.evaluate(async consoleBase => {
    const part = await fetch('./data/ramp.bin', { headers: { range: 'bytes=10-13' } });
    const js = await fetch('./assets/app-5f3a9c1d.js');
    let api = 'readable';
    try { const a = await fetch(`${consoleBase}/api/session`, { credentials: 'include' }); api = `status ${a.status}`; } catch { api = 'blocked'; }
    let post = 'sent';
    try { await fetch(`${consoleBase}/api/jobs`, { method: 'POST', credentials: 'include', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body: '{"argv":["version"]}' }); } catch { post = 'blocked'; }
    return { status: part.status, range: part.headers.get('content-range'), bytes: [...new Uint8Array(await part.arrayBuffer())], js: js.headers.get('content-type'), cache: js.headers.get('cache-control'), api, post };
  }, base);
  expect(r.status).toBe(206);
  expect(r.range).toBe('bytes 10-13/1024');
  expect(r.bytes).toEqual([10, 11, 12, 13]);
  expect(r.js).toBe('text/javascript; charset=utf-8');
  expect(r.cache).toContain('immutable');
  expect(r.api).toBe('blocked');   // another origin: the browser will not let the page read the console's answers
  // and the console refused the job the page tried to start (no 'version' job in its list)
  const jobs = await page.evaluate(async () => (await (await fetch('/api/jobs?all=1', { headers: { 'x-daedala-key': localStorage.getItem('daedala.key') ?? '' } })).json()).jobs.map((j: { argv: string[] }) => j.argv.join(' ')));
  expect(jobs).not.toContain('version');
  await tab.close();
});

test('a changed page builds again when View opens it; opened directly it is served as built; a browser without a session is sent through the console', async ({ page, context, browser }) => {
  test.setTimeout(60000);
  const delta = fx.projects[3];
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(delta, 'web/src/app.js'), "const v = await (await fetch('./data/values.json')).json();\ndocument.getElementById('out').textContent = `changed: ${v.count}`;\n");
  await signIn(page, '/p/delta');
  await expect(page.getByText(/Out of date \(web\/src\/app\.js changed\)/)).toBeVisible();
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'View the page' }).first().click()]);
  await expect(tab.locator('#out')).toHaveText('changed: 1024', { timeout: 30000 });
  const url = tab.url();
  // changed again, and the page opened directly (a reload): served as it was built, and nothing builds
  writeFileSync(join(delta, 'web/src/app.js'), "document.getElementById('out').textContent = 'again';\n");
  const builds = await page.evaluate(async () => (await (await fetch('/api/jobs?all=1', { headers: { 'x-daedala-key': localStorage.getItem('daedala.key') ?? '' } })).json()).jobs.filter((j: { kind: string }) => j.kind === 'build').length);
  await tab.reload();
  await expect(tab.locator('#out')).toHaveText('changed: 1024');
  await tab.waitForTimeout(500);
  expect(await page.evaluate(async () => (await (await fetch('/api/jobs?all=1', { headers: { 'x-daedala-key': localStorage.getItem('daedala.key') ?? '' } })).json()).jobs.filter((j: { kind: string }) => j.kind === 'build').length)).toBe(builds);
  await tab.close();
  // another browser, never signed in: the page address says where to go
  const other = await browser.newContext();
  const p2 = await other.newPage();
  await p2.goto(url);
  await expect(p2.getByRole('heading', { name: 'Open this page from the console' })).toBeVisible();
  await expect(p2.getByRole('link', { name: 'Open it through the console' })).toHaveAttribute('href', `${base}/open/delta`);
  await p2.getByRole('link', { name: 'Open it through the console' }).click();
  await expect(p2.getByRole('heading', { name: 'Sign in to this console' })).toBeVisible();
  await other.close();
});

test('a link from elsewhere to /open/<project> builds and opens nothing until its button is pressed', async ({ page }) => {
  test.setTimeout(60000);
  const delta = fx.projects[3];
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(delta, 'web/src/app.js'), "document.getElementById('out').textContent = 'from a link';\n");
  await signIn(page, '/');
  const jobs = async () => page.evaluate(async () => (await (await fetch('/api/jobs?all=1', { headers: { 'x-daedala-key': localStorage.getItem('daedala.key') ?? '' } })).json()).jobs.filter((j: { kind: string }) => j.kind === 'build').length);
  const before = await jobs();
  // what another site can do: send this browser's tab to the console's /open/<project> (with a made-up intent, too)
  await page.goto(`${base}/open/delta?i=0123456789abcdef`);
  await expect(page.getByRole('heading', { name: /Open the page of/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build and open' })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await jobs()).toBe(before);
  expect(new URL(page.url()).origin).toBe(base);
  // the person presses it: it builds, then opens
  await page.getByRole('button', { name: 'Build and open' }).click();
  // (the new text is there: it was built when asked, then opened)
  await expect(page.locator('#out')).toHaveText('from a link', { timeout: 30000 });
});

test('a project from elsewhere: a warning, nothing of it runs, a styled dialog lists what trusting it lets run; trusted, it cooks', async ({ page }) => {
  test.setTimeout(60000);
  let dialogs = 0;
  page.on('dialog', d => { dialogs++; d.dismiss(); });
  await signIn(page);
  await expect(page.getByRole('article', { name: 'Echo from elsewhere' }).getByText('Not trusted')).toBeVisible();
  await page.goto(`${base}/p/echo`);
  await expect(page.getByText('This project is not trusted on this machine.')).toBeVisible();
  // cooking it is refused, and the console asks
  await page.getByRole('button', { name: 'Cook' }).first().click();
  const modal = page.getByRole('dialog', { name: 'Trust echo on this machine?' });
  await expect(modal).toBeVisible();
  await expect(modal.getByText('node bake.mjs')).toBeVisible();
  await expect(modal.getByText('scenes/**/*.ts')).toBeVisible();
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal).toBeHidden();
  await expect(page.getByText('This project is not trusted on this machine.')).toBeVisible();
  // the page's own button: review, then trust
  await page.getByRole('button', { name: 'Review and trust' }).click();
  await expect(modal.getByText('node bake.mjs')).toBeVisible();
  await modal.getByRole('button', { name: 'Trust this project' }).click();
  await expect(modal).toBeHidden();
  await expect(page.getByText('This project is not trusted on this machine.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cook' }).first().click();
  await expect(page.getByText(/Done: daedala cook/)).toBeVisible({ timeout: 30000 });
  // the command line sees the same trust
  const shown = JSON.parse(execFileSync(process.execPath, [BIN, 'project', 'show', fx.projects[4], '--json'], { env: env(), encoding: 'utf8' }));
  expect(shown.project.trust.state).toBe('trusted');
  expect(dialogs).toBe(0);   // never the browser's alert, confirm or prompt
});
