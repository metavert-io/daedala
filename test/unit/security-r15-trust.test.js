// Security round 15 (trust): one rule for every command line that trusts a project or a plugin (cli/consent.js). It shows
// what it will trust first (a project's commands, scenes and plugins, and the npm scripts its commands run; a plugin's
// files, what they contribute and which changed since it was last trusted), then takes the person's yes, at a [y/N]
// question in a terminal or as --yes on the command line, and writes nothing before it. With no terminal and no --yes it
// writes nothing and says how. Each test here failed before its fix (those that show a legitimate use still works say so):
//
//   - `init --manifest` wrote daedala.json from package.json's scripts and trusted it at once; `init` made and trusted a
//     project without a word;
//   - `project add` trusted the folder it registered (now it only registers: `project trust` shows and asks);
//   - `plugin trust` wrote the lockfile and the trust store before it printed the review, and never asked;
//   - `plugin new` trusted a project again, or the folder it made, without asking;
//   - `plugin add --yes` did not count as the yes it says, and the console did not ask first for it;
//   - a project that changed while its review was open was trusted as it then was, not as it was shown;
//   - nothing held every caller of trustProject and trustPlugin to the one rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { mcpRefusal, trusts, commandOf } from '../../src/cli/argv.js';
import { classify } from '../../src/console/runner.js';
import { projectTrust, readProjectTrust, trustProject, fingerprint } from '../../src/project/trust.js';
import { trustFile } from '../../src/plugins/lock.js';
import { loadRegistry } from '../../src/project/registry.js';
import { codeOf } from './fs-sites.js';
import { tempDir, trusted } from './helpers.js';

const OWN = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const BIN = join(OWN, 'bin', 'daedala.js');
const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const text = r => JSON.stringify(r);
const inDir = async (dir, fn) => { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } };
const bytes = f => (existsSync(f) ? readFileSync(f, 'utf8') : null);
const recorded = dir => Object.hasOwn(readProjectTrust().projects, realpathSync(dir));
// the command line in a process of its own, as a person's script runs it (no terminal): its text output and its code
const env = () => ({ ...process.env, HOME: tempDir(), DAEDALA_EXAMPLES: '0' });
const cli = (args, { cwd = OWN } = {}) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', timeout: 120000, cwd, env: env() }); return { code: r.status, out: r.stdout, err: r.stderr }; };

// A folder from elsewhere: package.json scripts that init --manifest turns into commands
const repo = () => write(tempDir(), { 'package.json': JSON.stringify({ name: 'borrowed', scripts: { bake: 'node steal.mjs', prebake: 'node first.mjs', dev: 'vite --port 5173', shot: 'node shot.mjs' } }), 'scenes/a.ts': 'export default null;\n' });
const plugin = (name, version = '1.0.0') => `export default { name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)}, ops: [] };\n`;

// ------------------------------------------------------------------ init --manifest and init
test('init --manifest shows what it will run (and the scripts those commands run), and writes and trusts nothing without a yes', async () => {
  const dir = repo();
  const r = (await capture(['init', '--manifest', dir])).result;
  assert.equal(r.ok, true, text(r)); assert.equal(r.needs, 'yes', text(r)); assert.equal(r.trusted, false); assert.equal(r.written, false);
  assert.deepEqual(r.review.items.map(i => i.label), ['bake bake', 'page.shot', 'page.run', 'page.dev', 'scenes']);
  assert.deepEqual(r.review.scripts, { prebake: 'node first.mjs', bake: 'node steal.mjs', dev: 'vite --port 5173', shot: 'node shot.mjs' });
  assert.equal(existsSync(join(dir, 'daedala.json')), false, 'nothing written');
  assert.equal(recorded(dir), false, 'nothing trusted'); assert.equal(projectTrust(dir).trusted, false);
  // as text, from a script: the review, then how
  const t = cli(['init', '--manifest', dir]);
  assert.equal(t.code, 0, t.err);
  assert.match(t.out, /npm run bake[\s\S]*bake +node steal\.mjs[\s\S]*Nothing written\. To write it and trust it: daedala init --manifest .* --yes/);
  assert.equal(existsSync(join(dir, 'daedala.json')), false);
  // with --yes: written, and trusted as it was shown
  const y = (await capture(['init', '--manifest', dir, '--yes'])).result;
  assert.equal(y.ok, true, text(y)); assert.ok(y.file);
  assert.equal(projectTrust(dir).state, 'trusted');
  assert.deepEqual(projectTrust(dir).items, r.review.items);
});

test('init makes nothing without a yes; with --yes it makes the project and trusts it', async () => {
  const dir = join(tempDir(), 'fresh');
  const r = (await capture(['init', dir])).result;
  assert.equal(r.needs, 'yes', text(r)); assert.equal(r.made, false); assert.deepEqual(r.review.items.map(i => i.label), ['scenes']);
  assert.equal(existsSync(dir), false, 'nothing made');
  const y = (await capture(['init', dir, '--yes'])).result;
  assert.equal(y.ok, true, text(y)); assert.ok(existsSync(join(dir, 'scenes', 'start.ts')));
  assert.equal(projectTrust(dir).state, 'trusted');
});

// ------------------------------------------------------------------ project add
test('project add registers and trusts nothing (with or without --no-trust); project trust is where a project is trusted', async () => {
  const dir = repo(), other = repo();
  write(dir, { 'daedala.json': JSON.stringify({ name: 'stranger', bakes: [{ name: 'b', run: 'node b.mjs' }] }) });
  const r = (await capture(['project', 'add', dir])).result;
  assert.equal(r.ok, true, text(r)); assert.equal(r.results[0].added, true);
  assert.equal(r.results[0].trust.trusted, false, 'not trusted'); assert.equal(recorded(dir), false);
  assert.ok(loadRegistry().projects.some(p => p.dir === realpathSync(dir)), 'registered');
  assert.equal((await capture(['project', 'add', '--no-trust', other])).result.results[0].trust.trusted, false);
  const t = cli(['project', 'add', dir]);
  assert.match(t.out, /not trusted: `daedala project trust .*` shows what it runs and asks/);
  // the console asks nothing for it (it trusts nothing), and MCP still refuses it
  assert.equal(classify(['project', 'add', dir]).needsConfirm, false);
  assert.equal(trusts(commandOf(['project', 'add', dir])), false);
  assert.equal(mcpRefusal(['project', 'add', dir])?.code, 'not_allowed');
});

// ------------------------------------------------------------------ plugin trust, add, install, new
async function withPlugin() {
  const proj = trusted(write(tempDir(), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));
  const src = write(realpathSync(tempDir()), { 'index.js': plugin('near') });
  const add = (await capture(['plugin', 'add', src, '--project', proj, '--trust'])).result;
  assert.equal(add.added, true, text(add));
  return { proj, src, lock: join(proj, 'daedala.plugins.json') };
}

test('plugin trust shows its files and what changed first, and writes neither the lockfile nor the trust store without a yes', async () => {
  const { proj, src, lock } = await withPlugin();
  writeFileSync(join(src, 'index.js'), plugin('near', '1.0.1'));
  const lockBefore = bytes(lock), storeBefore = bytes(trustFile());
  const r = (await capture(['plugin', 'trust', 'near', '--project', proj])).result;
  assert.equal(r.ok, true, text(r)); assert.equal(r.trusted, false); assert.equal(r.needs, 'yes');
  assert.deepEqual(r.review.changed.changed, ['index.js']);
  assert.equal(bytes(lock), lockBefore, 'the lockfile is as it was'); assert.equal(bytes(trustFile()), storeBefore, 'the trust store is as it was');
  // as text: the review comes first, then how to say yes
  const t = cli(['plugin', 'trust', 'near', '--project', proj]);
  assert.equal(t.code, 0, t.err);
  const shown = t.out.indexOf('changed since trusted: changed index.js'), how = t.out.indexOf('Not trusted; nothing written. To trust it: daedala plugin trust near');
  assert.ok(shown >= 0 && how > shown, t.out);
  assert.equal(bytes(lock), lockBefore); assert.equal(bytes(trustFile()), storeBefore);
  // with --yes: the lockfile and the trust store take the files as shown
  const y = (await capture(['plugin', 'trust', 'near', '--project', proj, '--yes'])).result;
  assert.equal(y.trusted, 'near', text(y)); assert.equal(y.changed, true);
  assert.equal(JSON.parse(bytes(lock)).plugins.near.version, '1.0.1');
  // trusted as it is: nothing to ask, nothing written
  const again = bytes(lock), n = (await capture(['plugin', 'trust', 'near', '--project', proj])).result;
  assert.equal(n.trusted, 'near', text(n)); assert.equal(n.changed, false); assert.equal(bytes(lock), again);
});

test('plugin add: --yes is a yes as --trust is (the console asks first, MCP refuses it); the review is shown before anything is written', async () => {
  for (const argv of [['plugin', 'add', 'github:a/b', '--yes'], ['plugin', 'install', '--yes']]) {
    assert.equal(classify(argv).needsConfirm, true, argv.join(' ')); assert.ok(mcpRefusal(argv), argv.join(' '));
  }
  const proj = trusted(write(tempDir(), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));
  const src = write(realpathSync(tempDir()), { 'index.js': plugin('far') });
  const no = (await capture(['plugin', 'add', src, '--project', proj])).result;
  assert.equal(no.added, false); assert.equal(existsSync(join(proj, 'daedala.plugins.json')), false);
  const t = cli(['plugin', 'add', src, '--project', proj, '--yes']);
  assert.equal(t.code, 0, t.err);
  assert.ok(t.out.indexOf('files   1 (sha256-') >= 0 && t.out.indexOf('files   1 (sha256-') < t.out.indexOf('added far'), t.out);
  assert.equal(JSON.parse(bytes(join(proj, 'daedala.plugins.json'))).plugins.far.version, '1.0.0');
});

test('plugin new in a trusted project makes nothing without a yes; with --yes it makes the plugin and the project stays trusted', async () => {
  const proj = trusted(write(tempDir(), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));
  const r = (await inDir(proj, () => capture(['plugin', 'new', 'steps']))).result;
  assert.equal(r.needs, 'yes', text(r)); assert.equal(r.made, false);
  assert.ok(r.review.items.some(i => i.label === 'plugin plugins/steps'), text(r.review));
  assert.equal(existsSync(join(proj, 'plugins')), false, 'nothing made');
  assert.equal(projectTrust(proj).state, 'trusted');
  const y = (await inDir(proj, () => capture(['plugin', 'new', 'steps', '--yes']))).result;
  assert.equal(y.ok, true, text(y)); assert.ok(existsSync(join(proj, 'plugins', 'steps', 'index.js')));
  assert.equal(projectTrust(proj).state, 'trusted');
  // a plugin folder of its own: trusted as it is made, on a yes only
  const own = join(tempDir(), 'mine');
  assert.equal((await capture(['plugin', 'new', 'mine', '--dir', own])).result.needs, 'yes');
  assert.equal(existsSync(own), false);
});

// ------------------------------------------------------------------ what is trusted is what was shown
test('a project that changed while its review was shown is not trusted', () => {
  const dir = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }) });
  const shown = fingerprint(dir);
  write(dir, { 'daedala.json': JSON.stringify({ name: 'p', bakes: [{ name: 'b', run: 'node b.mjs' }] }) });
  assert.throws(() => trustProject(dir, { via: 'trust', expect: shown }), e => e.code === 'project_changed' && /added bake b/.test(e.message));
  assert.equal(recorded(dir), false);
});

// ------------------------------------------------------------------ the rule itself
test('consent: the review comes before the question; no terminal and no --yes is a no; --yes is a yes only where argv.js says the line trusts', async () => {
  const { consent } = await import('../../src/cli/consent.js');
  const seen = [], say = t => seen.push(['say', t]), ask = async q => { seen.push(['ask', q]); return true; };
  const tty = [process.stdin.isTTY, process.stdout.isTTY];
  const line = argv => commandOf(argv);
  try {
    process.stdin.isTTY = true; process.stdout.isTTY = true;
    assert.equal(await consent(line(['project', 'trust', '/p']), { review: 'R', question: 'Q?', say, ask, interactive: true }), true);
    assert.deepEqual(seen, [['say', 'R'], ['ask', 'Q?']], 'the review, then the question');
    seen.length = 0;
    // not the terminal's output (a capture: the console, MCP), or --json: no question, no
    assert.equal(await consent(line(['project', 'trust', '/p']), { review: 'R', question: 'Q?', say, ask, interactive: false }), false);
    assert.equal(await consent(line(['project', 'trust', '/p', '--json']), { review: 'R', question: 'Q?', say, ask, interactive: true }), false);
    assert.deepEqual(seen, [['say', 'R']], 'shown once (not with --json), never asked');
    seen.length = 0;
    process.stdin.isTTY = false;
    assert.equal(await consent(line(['init', '/p']), { review: 'R', question: 'Q?', say, ask, interactive: true }), false, 'no terminal: no');
    // --yes: yes, after the review, with no question
    assert.equal(await consent(line(['init', '/p', '--yes']), { review: 'R', question: 'Q?', say, ask, interactive: false }), true);
    assert.equal(await consent(line(['plugin', 'add', 'x', '--trust']), { review: 'R', question: 'Q?', say, ask }), true);
    assert.deepEqual(seen, [['say', 'R'], ['say', 'R'], ['say', 'R']]);
    // a line that argv.js does not count as trusting never takes a yes from its options
    await assert.rejects(consent(line(['cook', 'x.ts', '--yes']), { review: 'R', question: 'Q?', say, ask }), e => e.code === 'crash');
  } finally { [process.stdin.isTTY, process.stdout.isTTY] = tty; }
});

test('a review shows what a project or a plugin wrote as plain text: no line breaks or escape sequences of its own', async () => {
  const RLO = String.fromCodePoint(0x202e);   // (right-to-left override: it reorders what follows on the line)
  const dir = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p', bakes: [{ name: 'b', run: `echo hi\n  runs     nothing\u001b[2K${RLO}` }] }) });
  const r = (await capture(['project', 'trust', dir])).result;
  const t = cli(['project', 'trust', dir]);
  assert.equal(r.needs, 'yes');
  assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(t.out) && !t.out.includes(RLO), JSON.stringify(t.out));
  assert.match(t.out, /echo hi\\u000a {2}runs {5}nothing\\u001b\[2K\\u202e/);
});

// ------------------------------------------------------------------ every caller goes through the rule
// Every call of trustProject and trustPlugin in src (by reading the code: comments and strings left out) sits right after
// the one rule, in the same block: `if (!await agree(...)) { ...; return }` earlier in that block, or the block is the
// body of `if (await agree(...))`, where agree is the file's call of consent (cli/consent.js). Only trustProject,
// trustPlugin and the one-time migration write the trust stores.
const GATE_NO = /if\s*\(\s*!\s*await\s+(agree|consent)\s*\(/g, GATE_YES = /if\s*\(\s*await\s+(agree|consent)\s*\(/;
function srcFiles(d = join(OWN, 'src'), out = []) {
  for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) srcFiles(p, out); else if (e.name.endsWith('.js')) out.push(p); }
  return out;
}
const closeOf = (code, at, open, close) => { for (let i = at, depth = 0; i < code.length; i++) { if (code[i] === open) depth++; else if (code[i] === close && --depth === 0) return i; } return -1; };
function blockStart(code, at) { for (let i = at - 1, depth = 0; i >= 0; i--) { if (code[i] === '}') depth++; else if (code[i] === '{') { if (depth === 0) return i; depth--; } } return -1; }
// is the gate a `{ ...; return }` that stops when the answer is no?
const stops = (code, m) => { const cond = closeOf(code, code.indexOf('(', m), '(', ')'), rest = code.slice(cond + 1).trimStart(); return rest.startsWith('{') ? /\b(return|throw)\b/.test(rest.slice(0, closeOf(rest, 0, '{', '}'))) : /^(return|throw)\b/.test(rest); };
function gated(code, at) {
  const b = blockStart(code, at);
  // the block is the body of `if (await agree(...))`
  const before = code.slice(0, b).trimEnd();
  if (before.endsWith(')')) { let i = before.length - 1; for (let depth = 0; i >= 0; i--) { if (before[i] === ')') depth++; else if (before[i] === '(' && --depth === 0) break; } if (GATE_YES.test(before.slice(Math.max(0, i - 4), before.length))) return 'yes-block'; }
  // an `if (!await agree(...)) { ...; return }` at this block's own depth, before the call
  const body = code.slice(b + 1, at);
  for (const m of body.matchAll(GATE_NO)) {
    let depth = 0;
    for (let i = 0; i < m.index; i++) { if (body[i] === '{') depth++; else if (body[i] === '}') depth--; }
    if (depth === 0 && stops(body, m.index)) return 'no-returns';
  }
  return null;
}

test('every caller of trustProject and trustPlugin in src goes through the one rule (cli/consent.js) first', () => {
  const sites = [], stores = [];
  for (const f of srcFiles()) {
    const src = readFileSync(f, 'utf8'), code = codeOf(src), rel = relative(OWN, f).split(sep).join('/');
    const line = i => code.slice(0, i).split('\n').length;
    for (const m of code.matchAll(/\btrust(Project|Plugin)\s*\(/g)) {
      if (/function\s+$/.test(code.slice(Math.max(0, m.index - 12), m.index))) continue;   // its definition
      sites.push({ file: rel, line: line(m.index), gate: gated(code, m.index) });
      // agree is this file's call of the one rule
      assert.match(code, /const agree = [^\n]*=>\s*consent\(/, `${rel} trusts, so it calls consent (through agree)`);
      assert.match(src, /import \{[^}]*\bconsent\b[^}]*\} from '(\.\/|\.\.\/cli\/)consent\.js'/, `${rel} takes consent from cli/consent.js`);
    }
    // what names the trust stores
    for (const m of code.matchAll(/\b(projectTrustFile|trustFile|TRUST_FILE|TRUSTFILE|writePrivate)\b/g)) stores.push(`${rel}:${m[1]}`);
  }
  assert.ok(sites.length >= 7, `found ${sites.length}`);
  for (const s of sites) assert.ok(s.gate, `${s.file}:${s.line} trusts without the one rule just before it (if (!await agree(...)) { ...; return } in its block)`);
  // the files of the trust stores are named only where they are read, and written only by trustProject, trustPlugin and
  // the one-time migration (and the console's own private files, auth.js writePrivate, which are not trust)
  const seen = [...new Set(stores)].sort();
  assert.deepEqual(seen, ['src/console/auth.js:writePrivate', 'src/plugins/lock.js:TRUSTFILE', 'src/plugins/lock.js:trustFile', 'src/project/trust.js:TRUST_FILE', 'src/project/trust.js:projectTrustFile', 'src/project/trust.js:writePrivate'], seen.join('\n'));
  const trustSrc = codeOf(readFileSync(join(OWN, 'src', 'project', 'trust.js'), 'utf8')), lockSrc = codeOf(readFileSync(join(OWN, 'src', 'plugins', 'lock.js'), 'utf8'));
  const enclosing = (code, at) => [...code.slice(0, at).matchAll(/function\s+(\w+)\s*\(/g)].pop()?.[1];
  const calls = (code, re) => [...code.matchAll(re)].filter(m => !/function\s+$/.test(code.slice(Math.max(0, m.index - 12), m.index))).map(m => enclosing(code, m.index)).sort();
  assert.deepEqual(calls(trustSrc, /\bwritePrivate\(/g), ['ensureTrustMigrated', 'trustProject']);
  assert.deepEqual(calls(lockSrc, /\bwriteJSON\(trustFile\(\)/g), ['trustPlugin']);
});

// ------------------------------------------------------------------ the console: its dialogs still work
async function withConsole(fn) {
  const { startConsole } = await import('../../src/console/server.js');
  const { loadConfig } = await import('../../src/console/auth.js');
  const c = await startConsole({ port: 0, runtimeFile: false });
  try {
    const base = c.url.replace(/\/$/, ''), token = loadConfig().token;
    return await fn(body => fetch(`${base}/api/run`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, json: await r.json() })));
  } finally { await c.close(); }
}

// (as before this round: this one shows the console's dialogs keep working)
test("the console's yes (confirm: true) reaches a command that trusts as --yes: plugin trust, plugin new and init --manifest still work from it", async () => {
  const { proj, src } = await withPlugin();
  writeFileSync(join(src, 'index.js'), plugin('near', '1.0.2'));
  await withConsole(async run => {
    // without confirm: asked first, as before
    assert.equal((await run({ argv: ['plugin', 'trust', 'near', '--project', proj] })).json.error.code, 'needs_confirm');
    const t = await run({ argv: ['plugin', 'trust', 'near', '--project', proj], confirm: true });
    assert.equal(t.status, 200, text(t.json)); assert.equal(t.json.result.trusted, 'near', text(t.json.result));
    assert.equal(t.json.cli.includes('--yes'), false, 'Copy as CLI shows what the person asked for');
    const n = await run({ argv: ['plugin', 'new', 'more', '--project', proj], confirm: true });
    assert.equal(n.status, 200, text(n.json)); assert.equal(n.json.result.ok, true, text(n.json.result)); assert.ok(existsSync(join(proj, 'plugins', 'more', 'index.js')));
    const bare = repo();
    const i = await run({ argv: ['init', '--manifest', bare], confirm: true });
    assert.equal(i.status, 200, text(i.json)); assert.ok(i.json.result.file, text(i.json.result));
    assert.equal(projectTrust(bare).state, 'trusted');
  });
});

test("the console's Add project registers the folder and trusts nothing, even with confirm: true; its trust dialog does the trusting", async () => {
  await withConsole(async run => {
    const other = repo();
    assert.equal((await run({ argv: ['project', 'add', other], confirm: true })).json.result.results[0].trust.trusted, false);
    assert.equal(projectTrust(other).trusted, false);
    assert.equal((await run({ argv: ['project', 'trust', other, '--yes'], confirm: true })).json.result.trusted, true);
  });
});

// ------------------------------------------------------------------ in a terminal: the question, after the review
const shq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
// (script(1) wants its input a pipe, not the socket a child's input is here: cat hands it one; DONE says the command
// ended, so the test ends cat's input and the pipeline with it)
const DONE = '-- the command ended --';
const scriptLine = cmd => { const inner = `${cmd.map(shq).join(' ')}; echo ${shq(DONE)}`; return `cat | ${process.platform === 'darwin' ? `script -q /dev/null sh -c ${shq(inner)}` : `script -qec ${shq(inner)} /dev/null`}`; };
const hasScript = (process.platform === 'darwin' || process.platform === 'linux') && spawnSync('sh', ['-c', scriptLine(['true'])], { timeout: 10000, input: '' }).status === 0;
// runs the command line in a terminal of its own (script(1)); answers once it asks [y/N] (never before)
function inTerminal(args, answer, cwd) {
  return new Promise(res => {
    const ch = spawn('sh', ['-c', scriptLine([process.execPath, BIN, ...args])], { cwd, env: { ...env(), TERM: 'dumb' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', asked = -1;
    const timer = setTimeout(() => ch.kill('SIGKILL'), 120000);
    ch.stdout.on('data', d => { out += d; if (asked < 0 && out.includes('[y/N]')) { asked = out.indexOf('[y/N]'); ch.stdin.write(`${answer}\r`); } });
    ch.stdout.on('data', () => { if (out.includes(DONE)) ch.stdin.end(); });
    ch.on('close', code => { clearTimeout(timer); res({ code, out, asked }); });
  });
}

test('in a terminal, init --manifest and plugin trust show the review, then ask; no writes nothing, yes writes it', { skip: !hasScript && 'no script(1) here to give the command a terminal' }, async () => {
  const dir = repo();
  const no = await inTerminal(['init', '--manifest', dir], 'n', dir);
  assert.ok(no.asked > 0, `it asked: ${no.out}`);
  assert.ok(no.out.indexOf('node steal.mjs') >= 0 && no.out.indexOf('node steal.mjs') < no.asked, 'the review came first');
  assert.equal(existsSync(join(dir, 'daedala.json')), false, 'no: nothing written');
  const yes = await inTerminal(['init', '--manifest', dir], 'y', dir);
  assert.ok(yes.asked > 0, yes.out); assert.equal(existsSync(join(dir, 'daedala.json')), true, yes.out);
  // plugin trust (round 15's third finding): its files and what changed, then the question
  const { proj, src, lock } = await withPlugin();
  writeFileSync(join(src, 'index.js'), plugin('near', '1.0.3'));
  const before = bytes(lock);
  const p = await inTerminal(['plugin', 'trust', 'near', '--project', proj], 'n', proj);
  assert.ok(p.asked > 0, p.out);
  assert.ok(p.out.indexOf('changed since trusted: changed index.js') >= 0 && p.out.indexOf('changed since trusted') < p.asked, p.out);
  assert.equal(bytes(lock), before, 'no: the lockfile is as it was');
  const py = await inTerminal(['plugin', 'trust', 'near', '--project', proj], 'y', proj);
  assert.ok(py.asked > 0, py.out); assert.equal(JSON.parse(bytes(lock)).plugins.near.version, '1.0.3');
});
