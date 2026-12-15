// `daedala project thumbnail --from-page`: take the project's thumbnail from its running page, when someone asks for it
// (never on its own). It uses the manifest's page.shot command (`node tools/shot.mjs <url> <out.png>`) when there is one,
// else a headless Chrome; writes the picture into the project and sets daedala.json's "thumbnail" to it.
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';

// a path with links followed as far as it exists (a file not written yet: its folder's real path, and its name)
import { DaedalaError } from '../errors.js';
import { MANIFEST, readManifest, writeManifest } from './manifest.js';
import { imageInfo, THUMB_EXT, THUMB_SIZE, thumbnailSpec } from './thumbnail.js';
import { assertRunnable, requireTrusted } from './trust.js';
import { realish } from './confine.js';
import { boxEnv } from './context.js';

export function findChrome(env = process.env) {
  const c = [env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  for (const base of [join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]) {
    try { for (const d of readdirSync(base).filter(x => x.startsWith('chromium_headless_shell-')).sort().reverse()) for (const s of readdirSync(join(base, d))) c.push(join(base, d, s, 'chrome-headless-shell')); } catch { /* none */ }
  }
  return c.find(p => p && existsSync(p)) ?? null;
}

const run = (cmd, args, { cwd, shell = false, env = process.env, timeoutMs = 120000 }) => new Promise(res => {
  // (through MCP, the server's root goes with it, and Daedala's run context as a preload, so the shot's own code takes the
  // root before it runs: context.js boxEnv)
  const child = spawn(cmd, args, { cwd, shell, env: { ...env, ...boxEnv(env) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', d => { err = (err + d).slice(-4000); });
  child.stdout.on('data', () => {});
  const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  child.on('error', e => { clearTimeout(t); res({ code: 127, err: String(e.message) }); });
  child.on('close', code => { clearTimeout(t); res({ code, err }); });
});

// page.shot as a command for the shell: its <url> and <out> (or <out.png>) stand for "$DAEDALA_SHOT_URL" and
// "$DAEDALA_SHOT_OUT", whose values come in the environment, so a URL or a path is never read as shell text. Windows'
// cmd.exe cannot be given them that way: a shot command with them is refused there. Returns spawn's { file, args, shell }.
export function shotCommand(shot, { platform = process.platform } = {}) {
  const uses = /<url>|<out(?:\.png)?>/.test(shot);
  if (platform === 'win32') {
    if (uses) throw new DaedalaError('shell_args_windows', `The page's shot command (${shot}) needs the URL and the file passed through the shell, which Daedala does not do on Windows.`, { hint: 'Leave "shot" out of daedala.json\'s page to take the picture with Chrome, or use macOS, Linux or WSL.' });
    return { file: shot, args: [], shell: true };
  }
  return { file: '/bin/sh', args: ['-c', shot.replace(/<url>/g, '"$DAEDALA_SHOT_URL"').replace(/<out(?:\.png)?>/g, '"$DAEDALA_SHOT_OUT"'), 'daedala-shot'], shell: false };
}

export async function thumbnailFromPage(root, { url, out, alt } = {}) {
  // the page is the project's (its URL, its code in a browser, its shot command): only a trusted project's, whichever way
  // the picture is taken
  // (on the command line, through MCP and the console; a program that calls this itself still needs the trust)
  if (!assertRunnable(root, { what: 'its page' })) requireTrusted(root, { what: 'its page' });
  const { manifest, raw } = readManifest(root);
  const page = manifest.page ?? {};
  const target = url ?? page.preview ?? page.dev ?? page.url;
  if (!target) throw new DaedalaError('no_page', `${manifest.name}'s daedala.json names no page to take a picture of.`, { hint: 'Give --url <url>, or add "page": { "dev": "http://127.0.0.1:<port>/" } to daedala.json.' });
  let scheme = null;
  try { scheme = new URL(target).protocol; } catch { /* below */ }
  if (scheme !== 'http:' && scheme !== 'https:') throw new DaedalaError('usage', `The page to take a picture of must be an http or https URL, not '${String(target).slice(0, 100)}'.`);
  try {
    const r = await fetch(target, { signal: AbortSignal.timeout(5000) });
    if (r.status >= 500) throw new Error(`it answered ${r.status}`);
  } catch (e) {
    throw new DaedalaError('page_not_running', `The page at ${target} is not answering (${e.message}).`, { hint: page.run ? `Start it first (\`${page.run}\` in ${root}), then try again.` : 'Start the page first, then try again.' });
  }
  const rel = out ?? thumbnailSpec(manifest)?.src ?? 'thumbnail.png';
  if (!THUMB_EXT.includes(extname(rel).toLowerCase())) throw new DaedalaError('usage', `--out ${rel} must be a .png, .jpg or .webp file.`);
  const abs = resolve(root, rel);
  // inside the project once links are followed, a dangling one included (the browser writes the picture there: a link must
  // not send it elsewhere), and not a link itself (the shot writes to the name it is given)
  // and the shot is then taken to that checked place, never to the name again
  if (!abs.startsWith(resolve(root) + sep)) throw new DaedalaError('usage', `--out ${rel} must be inside the project.`);
  let isLink = false;
  try { isLink = lstatSync(abs).isSymbolicLink(); } catch { /* not there yet */ }
  if (isLink) throw new DaedalaError('usage', `--out ${rel} is a symbolic link: the picture is not written through it.`, { hint: 'Delete the link, or name another file.' });
  let at;
  try { at = realish(abs); } catch { at = null; }
  if (!at || !at.startsWith(realish(resolve(root)) + sep)) throw new DaedalaError('usage', `--out ${rel} must be inside the project.`);
  let used;
  if (page.shot) {
    const sh = shotCommand(page.shot);
    const r = await run(sh.file, sh.args, { cwd: root, shell: sh.shell, env: { ...process.env, DAEDALA_SHOT_URL: target, DAEDALA_SHOT_OUT: at } });
    if (r.code !== 0) throw new DaedalaError('shot_failed', `The page's shot command (${page.shot}) failed.`, { hint: r.err.split('\n').filter(Boolean).slice(-3).join(' ') || 'Run it yourself in the project to see why.' });
    used = 'page.shot';
  } else {
    const chrome = findChrome();
    if (!chrome) throw new DaedalaError('no_browser', 'No Chrome or Chromium was found to take the picture with.', { hint: 'Add a "shot" command to daedala.json\'s page, or set CHROME_PATH.' });
    const r = await run(chrome, ['--headless=new', '--hide-scrollbars', '--no-first-run', `--window-size=${THUMB_SIZE.width},${THUMB_SIZE.height}`, '--virtual-time-budget=8000', `--screenshot=${at}`, target], { cwd: root });
    if (r.code !== 0 || !existsSync(at)) throw new DaedalaError('shot_failed', 'The browser could not take the picture.', { hint: r.err.split('\n').filter(Boolean).slice(-2).join(' ') || 'Try the page in a browser.' });
    used = 'chrome';
  }
  const img = imageInfo(at);
  if (!img) throw new DaedalaError('shot_failed', `${rel} is not a picture after the shot.`, { hint: 'Check the shot command writes a PNG, JPEG or WebP to its <out.png> argument.' });
  const prev = thumbnailSpec(manifest);
  const thumbnail = { src: relative(root, abs).split(sep).join('/'), alt: alt ?? prev?.alt ?? `${manifest.title ?? manifest.name}: its page` };
  writeManifest(root, { ...raw, thumbnail });
  return { file: thumbnail.src, url: target, with: used, format: img.format, width: img.width, height: img.height, thumbnail, manifest: join(root, MANIFEST) };
}

