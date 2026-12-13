// Security checks on a project's files and commands (the outside audit, findings 5, 11, 19 and 20):
// - params: daedala.json's "params" names a file inside the project; one outside it (a path, or a link that leads out)
//   is never read or written.
// - shell: a bake's extra values, page.shot's URL and file, and the job's words for a manifest "cli" reach the command
//   as arguments or environment values, never as shell text; on Windows a command that would need them is refused.
// - globs: matching never backtracks (a glob made to hang a regular expression runs at once); a '{' never closed is a
//   manifest problem, never a crash; '..' with either slash, '\x' and 'C:' leave the project; a base folder that is a
//   symbolic link, or inside .git, .daedala or node_modules, is never walked.
// - jobs: a job's stdout file is a new file with a random name in a private folder, removed afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rejectsWith, tempDir, trusted } from './helpers.js';
import { validateManifest } from '../../src/project/manifest.js';
import { paramsFileFor } from '../../src/project/params.js';
import { showProject } from '../../src/project/show.js';
import { expandGlobs, globMatcher, globProblem } from '../../src/project/glob.js';
import { runBake, shellSpawn } from '../../src/project/bake.js';
import { shotCommand, thumbnailFromPage } from '../../src/project/pageshot.js';
import { Jobs } from '../../src/console/jobs.js';
import { capture } from '../../src/cli/main.js';

process.env.DAEDALA_NO_REGISTER = '1';
const OWN = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const put = (root, files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), text); } return root; };
// a script that writes its arguments (and the shot's environment) as JSON to argv.json in the working folder
const ECHO = "import { writeFileSync } from 'node:fs';\nwriteFileSync('argv.json', JSON.stringify({ argv: process.argv.slice(2), url: process.env.DAEDALA_SHOT_URL ?? null, out: process.env.DAEDALA_SHOT_OUT ?? null }));\n";
const NASTY = ['$(touch pwned-dollar)', '`touch pwned-tick`', "it's; touch pwned-semi", '"quoted" & touch pwned-amp', '%PATH% ^x'];

// ------------------------------------------------------------------ finding 5: params
test('params: a path out of the project, absolute or through a dot folder is a manifest problem', () => {
  for (const p of ['../../.daedala/console.json', '/etc/x.json', '..\\x.json', 'a\\..\\..\\x.json', '\\x.json', 'C:/x.json', '.secret.json', 'conf/.git/x.json', ''])
    assert.ok(validateManifest({ name: 'p', params: p }).some(x => x.path === 'params'), `params ${JSON.stringify(p)} should be refused`);
  for (const p of ['daedala.params.json', 'config/params.json', './p.json'])
    assert.deepEqual(validateManifest({ name: 'p', params: p }), [], `params ${p} is fine`);
});

test('params: a params file outside the project is never read (project show) or written (params set)', async () => {
  const base = tempDir(), dir = join(base, 'proj'), outside = join(base, 'secret');
  put(outside, { 'console.json': JSON.stringify({ token: 'SECRET-TOKEN-VALUE' }) });
  // a path in daedala.json
  put(dir, { 'daedala.json': JSON.stringify({ name: 'p', params: '../secret/console.json' }) });
  assert.ok(!JSON.stringify(showProject(dir)).includes('SECRET-TOKEN-VALUE'), 'project show read a file outside the project');
  // a folder inside the project that is a link to one outside it
  put(dir, { 'daedala.json': JSON.stringify({ name: 'p', params: 'conf/console.json' }) });
  symlinkSync(outside, join(dir, 'conf'));
  assert.ok(!JSON.stringify(showProject(dir)).includes('SECRET-TOKEN-VALUE'), 'project show followed a link out of the project');
  await rejectsWith('bad_params_file', () => paramsFileFor(dir));
  const r = await capture(['params', 'set', 'token=OVERWRITTEN', '--project', dir]);
  assert.notEqual(r.code, 0);
  assert.equal(JSON.parse(readFileSync(join(outside, 'console.json'), 'utf8')).token, 'SECRET-TOKEN-VALUE', 'params set wrote outside the project');
  // the file itself a link out of the project
  const d2 = put(join(base, 'proj2'), { 'daedala.json': JSON.stringify({ name: 'p2' }) });
  symlinkSync(join(outside, 'console.json'), join(d2, 'daedala.params.json'));
  assert.ok(!JSON.stringify(showProject(d2)).includes('SECRET-TOKEN-VALUE'));
  await rejectsWith('bad_params_file', () => paramsFileFor(d2));
  // inside the project: as before
  const d3 = put(join(base, 'proj3'), { 'daedala.json': JSON.stringify({ name: 'p3', params: 'config/params.json' }), 'config/params.json': '{"wind": 3}' });
  assert.equal(paramsFileFor(d3), join(d3, 'config', 'params.json'));
  assert.deepEqual(showProject(d3).params.values, { wind: 3 });
});

// ------------------------------------------------------------------ finding 11: shell
test('shell: a bake\'s extra values reach its command as arguments, never as shell text', async () => {
  const dir = put(tempDir(), { 'daedala.json': JSON.stringify({ name: 'b', bakes: [{ name: 'bake', run: 'node echo.mjs' }] }), 'echo.mjs': ECHO });
  const r = await runBake(dir, 'bake', { quiet: true, extraArgs: NASTY });
  assert.equal(r.ok, true, JSON.stringify(r.tail));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8')).argv, NASTY);
  assert.deepEqual(readdirSync(dir).filter(f => f.startsWith('pwned')), []);
  // and none: the command alone
  await runBake(dir, 'bake', { quiet: true });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8')).argv, []);
});

test('shell: on Windows a command that needs values passed to it is refused; one without runs as it is', () => {
  assert.throws(() => shellSpawn('node bake.mjs', ['x'], { platform: 'win32' }), e => e.code === 'shell_args_windows');
  assert.deepEqual(shellSpawn('node bake.mjs', [], { platform: 'win32' }), { file: 'node bake.mjs', args: [], shell: true });
  assert.deepEqual(shellSpawn('node bake.mjs', ['a b'], { platform: 'darwin', label: 'l' }), { file: '/bin/sh', args: ['-c', 'node bake.mjs "$@"', 'l', 'a b'], shell: false });
  assert.throws(() => shotCommand('node shot.mjs <url> <out.png>', { platform: 'win32' }), e => e.code === 'shell_args_windows');
  assert.deepEqual(shotCommand('node shot.mjs', { platform: 'win32' }), { file: 'node shot.mjs', args: [], shell: true });
  assert.deepEqual(shotCommand('node shot.mjs <url> <out.png>', { platform: 'linux' }).args.slice(0, 2), ['-c', 'node shot.mjs "$DAEDALA_SHOT_URL" "$DAEDALA_SHOT_OUT"']);
});

test('shell: page.shot gets its URL and file as values, so a URL with $(...) runs nothing', async () => {
  // a page that answers anything, and a shot command that writes a PNG to its second argument
  const server = createServer((req, res) => res.end('ok'));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const SHOT = "import { writeFileSync } from 'node:fs';\nconst png = Buffer.alloc(33); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(0x0d0a1a0a, 4); png.writeUInt32BE(1280, 16); png.writeUInt32BE(720, 20);\nwriteFileSync(process.argv[3], png);\nwriteFileSync('argv.json', JSON.stringify({ argv: process.argv.slice(2), url: process.env.DAEDALA_SHOT_URL }));\n";
  const dir = trusted(put(tempDir(), { 'daedala.json': JSON.stringify({ name: 's', page: { shot: 'node shot.mjs <url> <out.png>' } }), 'shot.mjs': SHOT }));
  try {
    const url = `http://127.0.0.1:${server.address().port}/$(touch pwned-url)/\`touch pwned-tick\``;
    const r = await thumbnailFromPage(dir, { url });
    assert.equal(r.with, 'page.shot');
    const got = JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8'));
    assert.equal(got.argv[0], url); assert.equal(got.url, url); assert.equal(got.argv[1], join(dir, 'thumbnail.png'));
    assert.deepEqual(readdirSync(dir).filter(f => f.startsWith('pwned')), [], 'the URL ran as shell text');
  } finally { server.close(); }
});

test('shell: a manifest "cli" gets the job\'s words as arguments; on Windows it is refused, not run', async () => {
  const dir = put(tempDir(), { 'echo.mjs': ECHO.replace("'argv.json'", "process.cwd() + '/argv.json'") + "console.log(JSON.stringify({ ok: true }));\n" });
  const jobs = new Jobs();
  const job = jobs.start({ argv: ['graph', ...NASTY], cwd: dir, root: dir, copy: { dir, cli: 'node echo.mjs' }, kind: 'run' });
  await job.done;
  assert.equal(job.state, 'done', JSON.stringify(job.result));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8')).argv, ['graph', ...NASTY, '--json']);
  assert.deepEqual(readdirSync(dir).filter(f => f.startsWith('pwned')), []);
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...was, value: 'win32' });
  let w;
  try { w = jobs.start({ argv: ['graph', 'x'], cwd: dir, root: null, copy: { dir, cli: 'node echo.mjs' }, kind: 'run' }); } finally { Object.defineProperty(process, 'platform', was); }
  await w.done;
  assert.equal(w.state, 'failed'); assert.equal(w.result.error.code, 'shell_args_windows');
});

// ------------------------------------------------------------------ finding 20: the job's stdout file
test('jobs: stdout goes to a new file with a random name in a private folder, removed afterwards', async () => {
  // the job looks at the folders it can see while it runs
  const script = `const fs = require('fs'), os = require('os'), path = require('path');
const dirs = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('daedala-job-')).map(n => path.join(os.tmpdir(), n)).filter(d => { try { return fs.readdirSync(d).length; } catch { return false; } });
const me = fs.fstatSync(1).ino;
const seen = dirs.map(d => ({ dir: d, mode: fs.statSync(d).mode & 0o777, files: fs.readdirSync(d).map(f => { const st = fs.statSync(path.join(d, f)); return { name: f, mode: st.mode & 0o777, mine: st.ino === me }; }) }));
const old = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('daedala-console-' + ${process.pid} + '-'));
console.log(JSON.stringify({ ok: true, seen, old }));`;
  const job = new Jobs().start({ argv: ['x'], copy: { dir: OWN }, kind: 'run', exec: { cmd: process.execPath, args: ['-e', script] } });
  await job.done;
  assert.equal(job.state, 'done', JSON.stringify(job.result));
  const { seen, old } = job.result;
  assert.deepEqual(old, [], 'a predictable file in the shared temp folder');
  assert.ok(seen.length >= 1, 'no private folder for the job\'s stdout');
  // this job's own folder: its file is the job's stdout (other processes, other test files' consoles among them, may have
  // job folders of their own in the shared temp folder at the same time)
  const mine = seen.find(s => s.files.length === 1 && s.files[0].mine && /^[0-9a-f]{24}\.out$/.test(s.files[0].name));
  assert.ok(mine, JSON.stringify(seen));
  assert.equal(mine.mode, 0o700); assert.equal(mine.files[0].mode, 0o600);
  assert.ok(!existsSync(mine.dir), 'the folder is removed afterwards');
});

// ------------------------------------------------------------------ finding 19: globs
test('globs: patterns that make a regular expression backtrack match at once', () => {
  const t0 = performance.now();
  assert.equal(globMatcher('a*a*a*a*a*a*a*a*a*a*a*a*b').test('a'.repeat(4000)), false);
  assert.equal(globMatcher('**/**/**/**/**/**/**/**/x').test(`${'d/'.repeat(500)}y`), false);
  assert.equal(globMatcher('**/**/**/**/x').test(`${'d/'.repeat(50)}x`), true);
  assert.ok(performance.now() - t0 < 500, `${(performance.now() - t0).toFixed(0)} ms`);
});

test('globs: a { never closed, too long or too many wildcards is a manifest problem and matches nothing, never a crash', () => {
  const dir = put(tempDir(), { 'scenes/a.ts': '', 'scenes/b.ts': '' });
  assert.deepEqual(expandGlobs(dir, ['scenes/{a,b']).files, []);
  assert.deepEqual(expandGlobs(dir, ['scenes/{a,b}.ts', 'scenes/{x']).files, ['scenes/a.ts', 'scenes/b.ts']);
  for (const g of ['scenes/{a,b', 'x'.repeat(2000), '*'.repeat(80), '{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}/*.ts']) {
    assert.ok(globProblem(g), g.slice(0, 40));
    assert.ok(validateManifest({ name: 'p', scenes: [g] }).some(p => p.path === 'scenes'), g.slice(0, 40));
  }
  assert.equal(globProblem('scenes/**/*.{ts,mjs}'), null);
  assert.equal(globProblem('a}b,c'), null, 'a } or , outside braces is a plain character');
});

test('globs: .. with either slash, a leading slash or backslash and a drive letter leave the project', () => {
  for (const g of ['../x/*.ts', 'a\\..\\..\\x', '\\x\\*.ts', 'C:/x/*.ts', 'c:x', '/abs/**'])
    for (const field of ['scenes', 'outputs']) assert.ok(validateManifest({ name: 'p', [field]: [g] }).some(p => p.path === field), `${field} ${g}`);
  for (const v of ['..\\dist', 'C:/dist', '\\dist']) assert.ok(validateManifest({ name: 'p', page: { dist: v } }).some(p => p.path === 'page.dist'), v);
  assert.deepEqual(validateManifest({ name: 'p', scenes: ['scenes/**/*.ts'], outputs: ['web/public/data/**'], page: { dist: 'web/dist', entry: './index.html' } }), []);
});

test('globs: a base folder that is a symbolic link, or inside .git, .daedala or node_modules, is never walked', () => {
  const dir = put(tempDir(), { '.git/config': '[core]', '.daedala/log.jsonl': '{}', 'real/x.bin': 'x', 'node_modules/m/index.js': '' });
  symlinkSync(join(dir, '.git'), join(dir, 'data'));
  symlinkSync(join(dir, 'real'), join(dir, 'linked'));
  assert.deepEqual(expandGlobs(dir, ['data/**']).files, []);
  assert.deepEqual(expandGlobs(dir, ['linked/**']).files, []);
  assert.deepEqual(expandGlobs(dir, ['.daedala/**', '.git/*', 'node_modules/**']).files, []);
  assert.deepEqual(expandGlobs(dir, ['real/**']).files, ['real/x.bin']);
  assert.deepEqual(expandGlobs(dir, ['**']).files, ['real/x.bin'], 'a walk from the root never follows links or enters the skipped folders');
});
