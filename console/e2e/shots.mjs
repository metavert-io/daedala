// Screenshots of every view at 1440 and 390 px wide, against the fixture projects:
//   node e2e/shots.mjs <out dir> [fixture dir] [--only <prefix>]     (--only catalog: just the shots whose name starts so)
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { makeFixture } from './fixture.mjs';

const argv = process.argv.slice(2), at = argv.indexOf('--only');
const only = at >= 0 ? argv.splice(at, 2)[1] : null, want = name => !only || name.startsWith(only);
const out = argv[0] ?? '/tmp/daedala-console-shots';
const fx = makeFixture(argv[1] ?? '/tmp/daedala-console-shots-fixture');
mkdirSync(out, { recursive: true });
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const server = spawn(process.execPath, [BIN, 'console', '--port', '0'], { env: { ...process.env, DAEDALA_HOME: fx.home }, stdio: ['ignore', 'pipe', 'inherit'] });
const port = await new Promise(res => server.stdout.on('data', d => { const m = /localhost:(\d+)/.exec(String(d)); if (m) res(Number(m[1])); }));
const base = `http://localhost:${port}`;
const views = [
  ['projects', '/'], ['project', '/p/alpha'], ['project-branch', '/p/alpha@feature'],
  ['graph', '/p/alpha/graph?scene=scenes%2Fstart.ts&node=rocks'], ['graph-cost', '/p/alpha/graph?scene=scenes%2Fstart.ts&color=time'],
  ['graph-edit', '/p/alpha/graph?scene=scenes%2Fstart.ts&node=rock#edit'], ['graph-why', '/p/alpha/graph?scene=scenes%2Fstart.ts&node=rocks_are_closed#why'],
  ['graph-compare', '/p/alpha/graph?scene=scenes%2Fstart.ts#compare'], ['graph-replay', '/p/alpha/graph?scene=scenes%2Fstart.ts#replay'],
  ['graph-big', '/p/gamma/graph'], ['graph-preview', '/p/beta/graph?scene=scenes%2Fstone.ts&node=stone#3d'],
  ['activity', '/p/beta/activity'], ['checks', '/p/beta/checks'], ['params', '/p/alpha/params'], ['cache', '/p/alpha/cache'], ['profile', '/p/alpha/profile'],
  ['plugins', '/p/alpha/plugins'], ['doctor', '/p/alpha/doctor'], ['all-activity', '/activity'],
  ['catalog', '/catalog'], ['catalog-search', '/catalog?q=water'], ['catalog-category', '/catalog#category'], ['catalog-entry', '/catalog?e=op%3Ashallow'],
  ['catalog-search-entry', '/catalog?q=shallow&e=op%3Ashallow'],
  ['guide', '/guide'], ['devices', '/devices'],
].filter(([name]) => want(name));
// before the shots: a second version of alpha's graph (a param changed and cooked), so compare and why have something
execFileSync(process.execPath, [BIN, 'params', 'set', 'rock_radius=0.3', '--project', fx.projects[0]], { env: { ...process.env, DAEDALA_HOME: fx.home } });
execFileSync(process.execPath, [BIN, 'cook', join(fx.projects[0], 'scenes', 'start.ts')], { env: { ...process.env, DAEDALA_HOME: fx.home } });
// delta's page builds slowly here, so its progress page can be seen (its build command changed: trusted again)
const delta = fx.projects[3], md = JSON.parse(readFileSync(join(delta, 'daedala.json'), 'utf8'));
md.page.build = 'node -e "setTimeout(() => {}, 5000)" && node build.mjs';
writeFileSync(join(delta, 'daedala.json'), JSON.stringify(md, null, 2) + '\n');
execFileSync(process.execPath, [BIN, 'project', 'trust', delta, '--yes'], { env: { ...process.env, DAEDALA_HOME: fx.home } });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  for (const [w, h, tag] of [[1440, 900, '1440'], [390, 844, '390']]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: tag === '390' ? 2 : 1, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    // the sign-in page, before signing in
    await page.goto(base + '/'); await page.getByLabel('Pairing code').waitFor();
    if (want('sign-in')) { await page.screenshot({ path: join(out, `sign-in-${tag}.png`), fullPage: true, timeout: 60000 }).catch(e => process.stdout.write(`FAILED sign-in-${tag}: ${String(e.message).split('\n')[0]}\n`)); process.stdout.write(`sign-in-${tag} `); }
    // a one-time sign-in link (`daedala console url`): its code in the fragment, traded for this browser's session
    const code = /#signin=([A-Za-z0-9_-]+)/.exec(execFileSync(process.execPath, [BIN, 'console', 'url', '--base', base], { env: { ...process.env, DAEDALA_HOME: fx.home }, encoding: 'utf8' }))[1];
    await page.goto(`${base}/#signin=${code}`);
    await page.waitForFunction(() => !!localStorage.getItem('daedala.key'));
    for (const [name, path] of views) try {
      const [url, step] = path.split('#');
      await page.goto(base + url);
      await page.waitForLoadState('networkidle').catch(() => {});
      if (step === '3d') { await page.getByRole('tab', { name: '3D' }).click(); await page.waitForTimeout(1500); }
      if (step === 'edit') { await page.getByRole('tab', { name: 'Edit' }).click(); await page.getByRole('spinbutton', { name: /rock_radius/ }).fill('0.4'); await page.getByText(/Cooks \d+ nodes? again/).waitFor({ timeout: 30000 }).catch(() => {}); }
      if (step === 'why') { await page.getByRole('tab', { name: 'Why' }).click(); await page.getByRole('button', { name: /Show the path/ }).click().catch(() => {}); }
      if (step === 'compare') { await page.getByRole('button', { name: 'Compare' }).click(); await page.waitForTimeout(1500); }
      if (step === 'replay') { await page.getByRole('button', { name: 'Replay' }).click(); await page.getByRole('list', { name: /The last cook/ }).getByRole('listitem').nth(3).click().catch(() => {}); }
      if (step === 'category') { const g = page.getByRole('group', { name: 'Category' }); const fold = page.getByRole('button', { name: /^Categories/ }); await page.locator('#cat-chips').waitFor({ state: 'attached' }); if (await fold.isVisible()) await fold.click(); await g.getByRole('button', { name: /^simulate\b/ }).click(); }
      if (name === 'projects') await page.getByRole('button', { name: /other branch/ }).first().click().catch(() => {});
      if (name === 'doctor') await page.waitForSelector('text=Overall', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(out, `${name}-${tag}.png`), fullPage: name !== 'guide', timeout: 60000 });
      process.stdout.write(`${name}-${tag} `);
    } catch (e) { process.stdout.write(`\nFAILED ${name}-${tag}: ${String(e.message).split('\n')[0]}\n`); }
    if (only && !want('plugin-review') && !want('project-page')) { await ctx.close(); continue; }
    // the plugin review and the trust dialog
    const src = join(fx.root, 'plugin-src');
    if (tag === '1440') execFileSync(process.execPath, [BIN, 'plugin', 'new', 'ivy', '--dir', src, '--json'], { env: { ...process.env, DAEDALA_HOME: fx.home } });
    await page.goto(`${base}/p/alpha/plugins`);
    await page.getByLabel(/^Source:/).fill(src);
    await page.getByRole('button', { name: 'Review' }).click();
    await page.getByRole('button', { name: 'Trust and add…' }).waitFor({ timeout: 60000 });
    await page.screenshot({ path: join(out, `plugin-review-${tag}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Trust and add…' }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `plugin-trust-dialog-${tag}.png`) });
    await page.keyboard.press('Escape');
    process.stdout.write(`plugin-review-${tag} plugin-trust-dialog-${tag} `);
    // project pages: the project's Page section before a build, the hand-off, the progress page, the page, after
    try {
      if (tag === '390') writeFileSync(join(delta, 'web/src/app.js'), readFileSync(join(delta, 'web/src/app.js'), 'utf8') + '\n// changed\n');
      await page.goto(`${base}/p/delta`); await page.getByRole('heading', { name: 'Page', level: 2 }).waitFor(); await page.waitForTimeout(600);
      await page.screenshot({ path: join(out, `project-page-before-${tag}.png`), fullPage: true }); process.stdout.write(`project-page-before-${tag} `);
      await ctx.route('**/api/view-ticket', r => setTimeout(() => r.continue(), 2500));
      const [tab] = await Promise.all([ctx.waitForEvent('page'), page.getByRole('link', { name: 'View the page' }).first().click()]);
      await tab.getByRole('heading', { name: /Opening the page/ }).waitFor(); await tab.waitForTimeout(300);
      await tab.screenshot({ path: join(out, `open-${tag}.png`) }); process.stdout.write(`open-${tag} `);
      await tab.getByRole('heading', { name: /getting the page ready/ }).waitFor({ timeout: 20000 }); await tab.waitForTimeout(1500);
      await tab.screenshot({ path: join(out, `view-progress-${tag}.png`) }); process.stdout.write(`view-progress-${tag} `);
      await tab.locator('#out').filter({ hasText: /values/ }).waitFor({ timeout: 60000 });
      await tab.screenshot({ path: join(out, `view-page-${tag}.png`) }); process.stdout.write(`view-page-${tag} `);
      const viewUrl = tab.url();
      await tab.close(); await ctx.unroute('**/api/view-ticket');
      await page.goto(`${base}/p/delta`); await page.getByText('Built and up to date.').waitFor({ timeout: 20000 }); await page.waitForTimeout(400);
      await page.screenshot({ path: join(out, `project-page-built-${tag}.png`), fullPage: true }); process.stdout.write(`project-page-built-${tag} `);
      // a browser without a session on the page address
      const anon = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: tag === '390' ? 2 : 1, reducedMotion: 'reduce' });
      const ap = await anon.newPage(); await ap.goto(viewUrl);
      await ap.screenshot({ path: join(out, `view-signed-out-${tag}.png`) }); process.stdout.write(`view-signed-out-${tag} `);
      await anon.close();
    } catch (e) { process.stdout.write(`\nFAILED pages-${tag}: ${String(e.message).split('\n')[0]}\n`); }
    await ctx.close();
  }
} finally { await browser.close(); server.kill('SIGTERM'); }
console.log(`\n${out}`);
