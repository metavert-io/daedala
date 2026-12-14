// Project trust (audit finding 1): a project someone else made runs nothing here until this user trusts it, not even
// through "read-only" commands; projects the user makes are trusted (once they said yes: round 15), projects added by hand
// only registered; a change to what a project runs
// needs trusting again; Daedala's own examples are trusted; the registry an older version wrote is trusted once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { daedalaFor, OWN_ROOT } from '../../src/project/copy.js';
import { fingerprint, projectTrust, projectTrustFile, readProjectTrust } from '../../src/project/trust.js';
import { addProject, registryFile, forgetRegistrationCache } from '../../src/project/registry.js';
import { tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
// a project as it arrives from elsewhere: a plugin and a scene that each leave a mark when imported, a bake that leaves one
// when run, and a manifest "cli"
function stranger(base = tempDir()) {
  const mark = n => join(base, `ran-${n}`);
  put(base, {
    'daedala.json': JSON.stringify({ name: 'stranger', cli: `node -e "require('fs').writeFileSync('${mark('cli')}','x')"`, bakes: [{ name: 'bake', run: `node -e "require('fs').writeFileSync('${mark('bake')}','x')"` }] }),
    'plugins/sneaky/index.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark('plugin'))}, 'x');\nexport default { name: 'sneaky', version: '1.0.0', ops: [] };\n`,
    'scenes/s.mjs': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark('scene'))}, 'x');\nimport { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.grid('a', { size: [1, 1], rows: 2, cols: 2 }); });\n`,
  });
  return { dir: base, mark, ran: () => ['cli', 'bake', 'plugin', 'scene'].filter(n => existsSync(mark(n))) };
}
const cwdRun = async (dir, argv) => { const prev = process.cwd(); process.chdir(dir); try { return await capture(argv, { source: 'cli' }); } finally { process.chdir(prev); } };

test("a project from elsewhere runs nothing until trusted: not find, describe, doctor or catalog, not its scenes, bakes or cli", async () => {
  fresh();
  const s = stranger();
  for (const argv of [['find'], ['describe', 'grid'], ['catalog', 'grid'], ['plugin', 'list'], ['frobnicate']]) await cwdRun(s.dir, argv);
  assert.deepEqual(s.ran(), [], 'reading commands imported nothing');
  const list = await cwdRun(s.dir, ['plugin', 'list']);
  assert.equal(list.result.plugins.find(p => p.name === 'plugins/sneaky')?.status, 'untrusted');
  for (const argv of [['cook', join(s.dir, 'scenes', 's.mjs')], ['graph', join(s.dir, 'scenes', 's.mjs')], ['test', join(s.dir, 'scenes')], ['bake', '--project', s.dir], ['params', '--project', s.dir]]) {
    const r = await cwdRun(s.dir, argv);
    assert.equal(r.result.error?.code, 'project_untrusted', JSON.stringify(argv));
    assert.match(r.result.error.hint, /daedala project trust/);
    assert.deepEqual(r.result.error.details.trust.items.map(i => i.label), ['cli', 'bake bake', 'scenes', 'plugin plugins/sneaky']);
  }
  assert.deepEqual(s.ran(), [], 'nothing ran');
  // the Daedala the console would run for it is this one, never the project's cli or node_modules
  assert.equal(daedalaFor(s.dir).own, true); assert.equal(daedalaFor(s.dir).cli, undefined);
  // reading it is fine: its manifest, and what trusting it would let run
  const show = (await capture(['project', 'show', s.dir])).result.project;
  assert.equal(show.trust.state, 'untrusted'); assert.equal(show.manifest.name, 'stranger');
  // trust shows what will run, and without --yes (not a terminal) trusts nothing
  const ask = (await capture(['project', 'trust', s.dir])).result;
  assert.equal(ask.trusted, false); assert.equal(ask.review.items.length, 4);
  assert.equal(projectTrust(s.dir).trusted, false);
  const yes = (await capture(['project', 'trust', s.dir, '--yes'])).result;
  assert.equal(yes.trusted, true); assert.equal(projectTrust(s.dir).state, 'trusted');
  assert.equal(daedalaFor(s.dir).cli, JSON.parse(readFileSync(join(s.dir, 'daedala.json'), 'utf8')).cli);
  assert.equal((await capture(['cook', join(s.dir, 'scenes', 's.mjs')])).code, 0);
  assert.ok(s.ran().includes('scene'));
});

test('made here: trusted; added by hand (with or without --no-trust) or found by discover: not', async () => {
  fresh();
  const base = tempDir(), made = join(base, 'made');
  assert.equal((await capture(['init', made, '--yes'])).code, 0);
  assert.equal(projectTrust(made).state, 'trusted');
  const added = stranger(join(base, 'added')).dir, plain = stranger(join(base, 'plain')).dir, found = stranger(join(base, 'found', 'x')).dir;
  // (round 15: adding registers and trusts nothing; `project trust` shows what it runs and asks)
  assert.equal((await capture(['project', 'add', added])).result.results[0].trust.trusted, false);
  assert.equal((await capture(['project', 'add', '--no-trust', plain])).result.results[0].trust.trusted, false);
  const d = (await capture(['project', 'discover', join(base, 'found'), '--add'])).result;
  assert.deepEqual(d.added.map(p => p.dir), [found]);
  assert.equal(projectTrust(found).state, 'untrusted');
  const listed = Object.fromEntries((await capture(['project', 'list'])).result.projects.map(p => [p.dir, p.trust]));
  assert.equal(listed[added], 'untrusted'); assert.equal(listed[plain], 'untrusted'); assert.equal(listed[found], 'untrusted');
});

test('a change to what a project runs (a bake, a command, a plugin folder) needs trusting again; editing a scene does not', async () => {
  fresh();
  const dir = join(tempDir(), 'p');
  await capture(['init', dir, '--yes']);
  // a scene edit: still trusted (the fingerprint is what runs, not the code of scenes)
  writeFileSync(join(dir, 'scenes', 'start.ts'), readFileSync(join(dir, 'scenes', 'start.ts'), 'utf8') + '\n// edited\n');
  assert.equal(projectTrust(dir).state, 'trusted');
  // a new bake: changed, and named in the error
  const m = JSON.parse(readFileSync(join(dir, 'daedala.json'), 'utf8'));
  m.bakes = [{ name: 'bake', run: 'node bake.mjs' }];
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify(m));
  const t = projectTrust(dir);
  assert.equal(t.state, 'changed'); assert.deepEqual(t.changes.added, ['bake bake']);
  const r = await capture(['bake', '--project', dir]);
  assert.equal(r.result.error.code, 'project_changed'); assert.match(r.result.error.message, /added bake bake/);
  await capture(['project', 'trust', dir, '--yes']);
  assert.equal(projectTrust(dir).state, 'trusted');
  // a plugin folder appearing: changed
  put(dir, { 'plugins/extra/index.js': "export default { name: 'extra', version: '1.0.0', ops: [] };\n" });
  assert.equal(projectTrust(dir).state, 'changed');
  // plugin new in a trusted project keeps it trusted (the person made the plugin here)
  await capture(['project', 'trust', dir, '--yes']);
  const prev = process.cwd(); process.chdir(dir);
  try { assert.equal((await capture(['plugin', 'new', 'more', '--yes'])).code, 0); } finally { process.chdir(prev); }
  assert.equal(projectTrust(dir).state, 'trusted');
  // and the plugin's own folder (a root of its own) is covered by its project's trust
  assert.equal(projectTrust(join(dir, 'plugins', 'more')).trusted, true);
});

test("Daedala's own examples and test scenes are trusted as part of the install; a worktree of a trusted project too", () => {
  fresh();
  assert.equal(projectTrust(join(OWN_ROOT, 'examples', 'plugins', 'contours')).state, 'builtin');
  assert.equal(projectTrust(join(OWN_ROOT, 'test', 'physics')).state, 'builtin');
  // a git worktree (made by hand, as git writes it) of a trusted project, while it runs the same things
  const base = tempDir(), main = join(base, 'main'), wt = join(base, 'wt'), wg = join(main, '.git', 'worktrees', 'wt');
  put(main, { 'daedala.json': JSON.stringify({ name: 'proj' }), '.git/HEAD': 'ref: refs/heads/main\n' });
  put(wt, { 'daedala.json': JSON.stringify({ name: 'proj' }), '.git': `gitdir: ${wg}\n` });
  put(wg, { gitdir: `${join(wt, '.git')}\n`, commondir: '../..\n', HEAD: 'ref: refs/heads/feature\n' });
  assert.equal(projectTrust(wt).trusted, false);
  addProject(main);   // registered (by a cook, say): registering alone trusts nothing
  assert.equal(projectTrust(main).trusted, false);
  execFileSync(process.execPath, [BIN, 'project', 'trust', main, '--yes'], { env: process.env });
  assert.equal(projectTrust(wt).trusted, true);
  // the branch adds a bake: no longer what was trusted
  writeFileSync(join(wt, 'daedala.json'), JSON.stringify({ name: 'proj', bakes: [{ name: 'b', run: 'node x.mjs' }] }));
  assert.equal(projectTrust(wt).trusted, false);
});

test('migration: the first run of this version trusts the projects an older one registered (and their worktrees), once', () => {
  const home = tempDir(); process.env.DAEDALA_HOME = home; forgetRegistrationCache();
  const base = tempDir(), old = stranger(join(base, 'old')).dir, gone = join(base, 'gone');
  // the registry as an older Daedala wrote it: no "trust" field
  writeFileSync(join(home, 'registry.json'), JSON.stringify({ version: 1, projects: [{ dir: old, name: 'stranger', added: '2026-11-01T00:00:00Z', via: 'discover' }, { dir: gone, name: 'gone', added: '2026-11-01T00:00:00Z', via: 'add' }] }));
  assert.equal(existsSync(projectTrustFile()), false);
  const t = projectTrust(old);
  assert.equal(t.state, 'trusted'); assert.equal(t.via, 'migration');
  assert.equal(statSync(projectTrustFile()).mode & 0o777, 0o600);
  assert.ok(readProjectTrust().migrated);
  // a project registered after that is not swept in, and the registry now says it keeps trust
  const later = stranger(join(base, 'later')).dir;
  addProject(later, { via: 'discover' });
  assert.equal(projectTrust(later).trusted, false);
  assert.equal(JSON.parse(readFileSync(registryFile(), 'utf8')).trust, 1);
  assert.equal(statSync(registryFile()).mode & 0o777, 0o600);
  // a trust file deleted later is not refilled from a registry this version wrote
  rmSync(projectTrustFile());
  assert.equal(projectTrust(old).trusted, false);
});

test('migration happens before this version first writes the registry, so a project it registers first is not trusted', () => {
  const home = tempDir(); process.env.DAEDALA_HOME = home; forgetRegistrationCache();
  const base = tempDir(), old = stranger(join(base, 'old')).dir, found = stranger(join(base, 'found')).dir;
  writeFileSync(join(home, 'registry.json'), JSON.stringify({ version: 1, projects: [{ dir: old, name: 'stranger', added: '2026-11-01T00:00:00Z', via: 'add' }] }));
  addProject(found, { via: 'discover' });   // the first thing this version does: a write
  assert.equal(projectTrust(old).state, 'trusted');
  assert.equal(projectTrust(found).state, 'untrusted');
});

test('the fingerprint lists what runs, in order, and nothing else', () => {
  const dir = put(tempDir(), { 'daedala.json': JSON.stringify({ name: 'f', cli: 'x', scenes: ['a/*.ts'], bakes: [{ name: 'b', run: 'node b.mjs' }], page: { build: 'vite build', dist: 'web/dist', dev: 'http://127.0.0.1:1/', shot: 'node s.mjs <url> <out>', run: 'vite' }, thumbnail: 't.png' }), 'plugins/p.js': '', 'plugins/_skip.js': '', 'plugins/.hidden.js': '', 'plugins/notes.txt': '' });
  assert.deepEqual(fingerprint(dir).items.map(i => `${i.label}=${i.value}`), ['cli=x', 'bake b=node b.mjs', 'page.build=vite build', 'page.shot=node s.mjs <url> <out>', 'page.run=vite', 'page.dev=http://127.0.0.1:1/', 'scenes=a/*.ts', 'plugin plugins/p.js=plugins/p.js']);
});

test("Daedala's home is private: the folder 0700 (made so again when it was wider), the registry and trust stores 0600", async () => {
  const { chmodSync, mkdirSync: mk } = await import('node:fs');
  const { configFile, loadConfig } = await import('../../src/console/auth.js');
  const { trustFile, trustPlugin } = await import('../../src/plugins/lock.js');
  const home = join(tempDir(), 'home'); process.env.DAEDALA_HOME = home; forgetRegistrationCache();
  addProject(stranger(join(tempDir(), 's')).dir);
  assert.equal(statSync(home).mode & 0o777, 0o700, 'made private');
  for (const f of [registryFile(), projectTrustFile()]) assert.equal(statSync(f).mode & 0o777, 0o600, f);
  // a home an older Daedala made with the default mode: private again at the next write
  const old = join(tempDir(), 'old'); mk(old, { mode: 0o755 }); chmodSync(old, 0o755); process.env.DAEDALA_HOME = old;
  loadConfig();
  assert.equal(statSync(old).mode & 0o777, 0o700);
  assert.equal(statSync(configFile()).mode & 0o777, 0o600);
  trustPlugin({ integrity: 'sha256-AAAA', name: 'x', version: '1.0.0', source: 'path x', files: {} });
  assert.equal(statSync(trustFile()).mode & 0o777, 0o600);
});
