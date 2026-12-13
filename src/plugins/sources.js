// Where plugins come from, and getting their files: git (GitHub or any git URL, checked out at an exact commit into the
// store), npm (an installed package, pinned at its exact version) and a path (a folder elsewhere on this machine).
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { DaedalaError } from '../errors.js';
import { hashPlugin, storeDir, storePathFor } from './lock.js';
import { ensureHome } from '../project/home.js';
import { locateNpm, NPM_NAME, readPackage } from './load.js';

// What git is handed is checked first, so nothing from a spec or a lockfile can become a git option or another transport.
export const GIT_URL = /^(https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|git@[A-Za-z0-9.-]+:)[^\s]+$/;
export const GIT_REF = /^[A-Za-z0-9._][A-Za-z0-9._\/-]*$/;
const NPM_VERSION = /^[A-Za-z0-9.^~<>=*|+ -]+$/;
function checkGit(src) {
  if (!GIT_URL.test(src.url)) throw new DaedalaError('bad_source', `'${src.url}' is not a git URL Daedala fetches (https://, ssh://, git://, file:// or git@host:).`);
  if (src.ref != null && (!GIT_REF.test(src.ref) || src.ref.includes('..'))) throw new DaedalaError('bad_source', `'${src.ref}' is not a branch, tag or commit name.`);
  if (src.subdir && (src.subdir.startsWith('/') || src.subdir.split(/[\\/]/).includes('..'))) throw new DaedalaError('bad_source', `subdir '${src.subdir}' must stay inside the repository.`);
  return src;
}

// A source spec as `plugin add` takes it:
//   ./folder, ../x, /abs, ~/x                                     a path
//   github:owner/repo[#ref], owner/repo[#ref]                      GitHub
//   https://github.com/owner/repo[.git][#ref]                      GitHub
//   https://github.com/owner/repo/tree/<ref>/<subdir>              GitHub, a folder in it
//   git+https://..., git+ssh://..., git@host:o/r.git, file:///x.git, ...[.git][#ref]   any git repository
//   npm:<name>[@version], <name>[@version], @scope/<name>[@version]                    npm
export function parseSource(spec, { cwd = process.cwd(), subdir = '' } = {}) {
  if (typeof spec !== 'string' || !spec) throw new DaedalaError('usage', 'plugin add needs a source: a GitHub URL, an npm name or a path.');
  const [body, ref = null] = spec.split(/#(.*)/s);
  if (/^(\.{1,2}|~)(\/|$)/.test(spec) || isAbsolute(spec)) {
    const p = spec.startsWith('~') ? join(homedir(), spec.slice(1)) : resolve(cwd, spec);
    return { type: 'path', path: p };
  }
  let m;
  if ((m = body.match(/^github:([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(.+))?$/)) || (m = body.match(/^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/))) {
    return checkGit({ type: 'git', url: `https://github.com/${m[1]}/${m[2]}.git`, ref, subdir: m[3] ?? subdir });
  }
  if ((m = body.match(/^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/tree\/([^/]+)(?:\/(.+?))?\/?$/))) {
    return checkGit({ type: 'git', url: `https://github.com/${m[1]}/${m[2]}.git`, ref: ref ?? m[3], subdir: m[4] ?? subdir });
  }
  if (/^git\+/.test(body) || /^git@/.test(body) || /^(ssh|git|file):\/\//.test(body) || /^https?:\/\/.+\.git$/.test(body)) {
    return checkGit({ type: 'git', url: body.replace(/^git\+/, ''), ref, subdir });
  }
  if ((m = body.match(/^([\w.-]+)\/([\w.-]+)$/)) && !existsSync(resolve(cwd, body))) {
    return checkGit({ type: 'git', url: `https://github.com/${m[1]}/${m[2].replace(/\.git$/, '')}.git`, ref, subdir });
  }
  const npm = body.replace(/^npm:/, ''), at = npm.lastIndexOf('@');
  const [name, version] = at > 0 ? [npm.slice(0, at), npm.slice(at + 1)] : [npm, null];
  if (NPM_NAME.test(name) && (version == null || NPM_VERSION.test(version))) return { type: 'npm', package: name, version };
  if (existsSync(resolve(cwd, spec))) return { type: 'path', path: resolve(cwd, spec) };
  throw new DaedalaError('bad_source', `'${spec}' is not a source Daedala can add.`, { hint: 'Give a path (./plugins-elsewhere/x), a GitHub repository (github:owner/repo, https://github.com/owner/repo, #ref for a branch, tag or commit), any git URL (git+https://..., file:///...), or an npm package name.' });
}

// ------------------------------------------------------------------ git
function git(args, opts = {}) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' }, ...opts }).trim();
  } catch (e) {
    const shown = args.filter((a, i) => !['-C', '-c', '--depth'].includes(args[i - 1]) && !a.startsWith('-')).slice(0, 3);
    throw new DaedalaError('git_failed', `git ${shown.join(' ')} failed: ${String(e.stderr || e.message).trim().split('\n').slice(-2).join(' ')}`, { hint: 'Check the URL and the ref (a branch, tag or commit), and that you can reach it (`git ls-remote <url>`).' });
  }
}

// Check a git source out at its commit (or the commit its ref names now) into the store. The checkout has no .git: just
// the files, hashed by the caller. Returns { commit, dir } (dir: the plugin folder, the subdir when there is one).
export function fetchGit(source) {
  checkGit(source);
  const want = source.commit ?? null;
  if (want && !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(want)) throw new DaedalaError('bad_source', `'${want}' is not a commit id.`);
  if (want) {
    const dir = storePathFor(source.url, want);
    if (existsSync(dir)) return { commit: want, dir: subdirIn(dir, source, want), store: dir };
  }
  const tmpRoot = join(storeDir(), '.tmp');
  ensureHome();
  mkdirSync(tmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(tmpRoot, 'fetch-'));
  try {
    const g = (...a) => git(['-C', tmp, '-c', 'core.hooksPath=/dev/null', '-c', 'advice.detachedHead=false', ...a]);
    git(['init', '-q', tmp]);
    if (want) {
      try { g('fetch', '-q', '--depth', '1', '--no-tags', source.url, want); } catch { g('fetch', '-q', '--no-tags', source.url, '+refs/heads/*:refs/remotes/src/*', '+refs/tags/*:refs/tags/*'); }
      g('checkout', '-q', want);
    } else {
      g('fetch', '-q', '--depth', '1', '--no-tags', source.url, source.ref ?? 'HEAD');
      g('checkout', '-q', 'FETCH_HEAD');
    }
    const commit = g('rev-parse', 'HEAD');
    if (want && commit !== want) throw new DaedalaError('git_failed', `Asked for commit ${want}, got ${commit}.`);
    subdirIn(tmp, source, commit);
    rmSync(join(tmp, '.git'), { recursive: true, force: true });
    const dest = storePathFor(source.url, commit);
    if (!existsSync(dest)) { mkdirSync(dirname(dest), { recursive: true }); renameSync(tmp, dest); }
    return { commit, dir: subdirIn(dest, source, commit), store: dest };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// A git source's subdir inside a checkout: a real folder of the repository, reached through no symbolic link (a link would
// let the pinned commit stand for files elsewhere on this machine). The checkout itself when there is no subdir.
function subdirIn(base, source, commit) {
  if (!source.subdir) return base;
  const bad = why => new DaedalaError('bad_source', `${source.url} at ${String(commit).slice(0, 7)}: subdir '${source.subdir}' ${why}.`, { hint: 'Give a folder of the repository itself, not a link.' });
  let p = base;
  for (const seg of String(source.subdir).split(/[\\/]/).filter(Boolean)) {
    p = join(p, seg);
    let st;
    try { st = lstatSync(p); } catch { throw bad('is not in it'); }
    if (st.isSymbolicLink()) throw bad('passes through a symbolic link');
  }
  const real = realpathSync(p), top = realpathSync(base);
  if (!(real === top || real.startsWith(top + sep))) throw bad('leads out of the repository');
  return p;
}

// Remove a store copy (to fetch it again).
export function dropStore(source) {
  const d = storePathFor(source.url, source.commit);
  if (existsSync(d)) rmSync(d, { recursive: true, force: true });
}

// ------------------------------------------------------------------ npm
// The installed package (installing it with --ignore-scripts when it is not there and install is true: getting the files
// runs none of their code). Returns { dir, version }.
export function ensureNpm(source, root, { install = true } = {}) {
  if (typeof source.package !== 'string' || !NPM_NAME.test(source.package)) throw new DaedalaError('bad_source', `'${String(source.package).slice(0, 100)}' is not an npm package name.`);
  let dir = locateNpm(root, source.package);
  if (!dir || (source.version && readPackage(dir)?.version !== source.version && /^\d/.test(source.version))) {
    if (!install) throw new DaedalaError('plugin_missing', `npm package ${source.package} is not installed in ${root}.`, { hint: `npm install --save-exact --ignore-scripts ${source.package}${source.version ? `@${source.version}` : ''}` });
    try {
      execFileSync('npm', ['install', '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund', `${source.package}@${source.version ?? 'latest'}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    } catch (e) {
      throw new DaedalaError('npm_failed', `npm install ${source.package} failed: ${String(e.stderr || e.message).trim().split('\n').slice(-3).join(' ')}`, { hint: 'Install it yourself (npm install --save-exact --ignore-scripts <name>), then add it again.' });
    }
    dir = locateNpm(root, source.package);
    if (!dir) throw new DaedalaError('npm_failed', `npm installed ${source.package}, but it is not in node_modules.`);
  }
  const version = readPackage(dir)?.version;
  if (source.version && /^\d/.test(source.version) && version !== source.version) throw new DaedalaError('plugin_changed', `${source.package} ${version} is installed, not ${source.version}.`, { hint: `npm install --save-exact ${source.package}@${source.version}` });
  return { dir, version };
}

// Is the package installed in the project as the source asks (any version, or the exact one it names)? Then nothing has
// to be installed to look at it.
export function npmInstalled(source, root) {
  const dir = typeof source.package === 'string' && NPM_NAME.test(source.package) ? locateNpm(root, source.package) : null;
  if (!dir) return null;
  return source.version && /^\d/.test(source.version) && readPackage(dir)?.version !== source.version ? null : dir;
}

// A copy of an npm package to look at before it is trusted: installed (with --ignore-scripts) into a private temporary
// folder, never into the project, whose package.json and node_modules stay as they were until the person trusts it.
// Returns { dir, version, drop() }; drop() deletes the copy.
export function npmReviewCopy(source) {
  if (typeof source.package !== 'string' || !NPM_NAME.test(source.package)) throw new DaedalaError('bad_source', `'${String(source.package).slice(0, 100)}' is not an npm package name.`);
  const tmp = mkdtempSync(join(tmpdir(), 'daedala-npm-review-'));
  const drop = () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* gone */ } };
  try {
    execFileSync('npm', ['install', '--prefix', tmp, '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund', `${source.package}@${source.version ?? 'latest'}`], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (e) {
    drop();
    throw new DaedalaError('npm_failed', `npm install ${source.package} failed: ${String(e.stderr || e.message).trim().split('\n').slice(-3).join(' ')}`, { hint: 'Check the package name and version, and that npm can reach its registry.' });
  }
  const dir = locateNpm(tmp, source.package);
  if (!dir) { drop(); throw new DaedalaError('npm_failed', `npm installed ${source.package}, but it is not in node_modules.`); }
  return { dir, version: readPackage(dir)?.version, drop };
}

// Install the package into the project at the version that was reviewed, then check that what npm put there hashes to
// what was reviewed (else 'plugin_changed': the registry gave something else this time). Returns { dir, version }.
export function installAsReviewed(source, root, { version, integrity }) {
  const n = ensureNpm({ ...source, version }, root);
  const now = hashPlugin(n.dir).integrity;
  if (now !== integrity) throw new DaedalaError('plugin_changed', `The copy of ${source.package} ${version} npm installed in the project is not the one you reviewed (${now} instead of ${integrity}).`, { hint: 'Nothing was trusted. Look at it again: daedala plugin add ' + source.package + '@' + version + '.' });
  return n;
}

// ------------------------------------------------------------------ paths
// A path source as the lockfile keeps it: relative to the project root (so the project can move), absolute if outside the
// project's parent folder.
export function pathForLock(abs, root) {
  const rel = relative(root, abs);
  return rel.startsWith('..' + '/..') || isAbsolute(rel) ? abs : rel || '.';
}

export const isDir = p => { try { return statSync(p).isDirectory(); } catch { return false; } };
